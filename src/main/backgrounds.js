// Motion backgrounds library: video loops in folders (Worship, Sermon, Countdown, Seasonal, plus
// the built-ins), imported by drag-and-drop or downloaded from Pexels, each with a thumbnail made
// by FFmpeg. Files that Chromium can play (H.264, VP8/9, AV1) are only remuxed (audio dropped, the
// index moved to the front for quick starts); others (ProRes, HEVC, …) are converted to H.264.
// The six built-in loops are drawn by src/bggen in a hidden window and encoded here.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');

const FOLDERS = ['Worship', 'Sermon', 'Countdown', 'Seasonal'];
const BUILTIN = 'Built-in';
const VIDEO_EXT = ['mp4', 'mov', 'm4v', 'webm', 'mkv'];
const PLAYABLE = new Set(['h264', 'vp8', 'vp9', 'av1']);
const PEXELS_API = 'https://api.pexels.com';

function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 1));
  fs.renameSync(file + '.tmp', file);
}
const newId = () => crypto.randomBytes(6).toString('hex');

// "Duration: 00:01:02.50" and "Stream #0:0(und): Video: h264 (High) (avc1 / …), yuv420p, 1920x1080"
function parseProbe(text) {
  const d = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
  const v = /Stream #\d+:\d+[^:]*: Video: ([a-z0-9_]+)[^\n]*?, (\d{2,5})x(\d{2,5})/i.exec(text);
  return {
    duration: d ? (+d[1]) * 3600 + (+d[2]) * 60 + parseFloat(d[3]) : 0,
    codec: v ? v[1].toLowerCase() : null,
    width: v ? +v[2] : 0,
    height: v ? +v[3] : 0
  };
}

// https://www.pexels.com/video/slow-light-rays-856123/ -> "Slow light rays"
function titleFromUrl(u, id) {
  const m = /\/video\/([a-z0-9-]*[a-z][a-z0-9-]*?)-\d+\/?$/i.exec(String(u || ''));
  const t = m ? m[1].replace(/-/g, ' ').trim() : '';
  return t ? t[0].toUpperCase() + t.slice(1) : 'Pexels video ' + id;
}

// the Pexels file closest to 1080p (landscape), preferring exactly 1920×1080
function pickPexelsFile(files) {
  const mp4 = (files || []).filter(f => f && f.link && /mp4/i.test(f.file_type || 'mp4') && f.width && f.height);
  if (!mp4.length) return null;
  const score = (f) => {
    const h = Math.min(f.width, f.height);
    if (h === 1080) return 0;
    if (h > 1080) return 1 + (h - 1080) / 1000;        // larger than needed: a slower download
    return 10 + (1080 - h) / 100;                      // smaller: softer picture
  };
  return mp4.slice().sort((a, b) => score(a) - score(b))[0];
}

class Backgrounds extends EventEmitter {
  // opts: dataDir, mediaDir, origin, ffmpeg (path), BrowserWindow, safeStorage, bggenUrl
  constructor(opts) {
    super();
    this.o = opts;
    this.dir = path.join(opts.mediaDir, 'backgrounds');
    this.file = path.join(opts.dataDir, 'backgrounds.json');
    this.keyFile = path.join(opts.dataDir, 'pexels-key.bin');
    this.items = readJson(this.file, []);
    this.jobs = new Map();          // id -> {id, label, progress 0..1, state, error}
    this.builtin = { state: 'idle', done: 0, total: 0, current: '' };
  }

  // ---------------------------------------------------------------- library
  url(name) { return `${this.o.origin}/media/backgrounds/${encodeURIComponent(name)}`; }
  list() {
    return {
      folders: FOLDERS, builtinFolder: BUILTIN,
      items: this.items.map(x => Object.assign({}, x, { url: this.url(x.file), thumb: x.thumbFile ? this.url(x.thumbFile) : null })),
      jobs: [...this.jobs.values()], builtin: this.builtin,
      pexelsKey: this.hasKey()
    };
  }
  save() { writeJson(this.file, this.items); this.changed(); }
  changed() {
    clearTimeout(this._t);
    this._t = setTimeout(() => this.emit('changed', this.list()), 60);
  }
  job(label) {
    const j = { id: newId(), label, progress: 0, state: 'working', error: null };
    this.jobs.set(j.id, j);
    this.changed();
    return j;
  }
  endJob(j, error) {
    j.state = error ? 'error' : 'done'; j.error = error || null; j.progress = 1;
    this.changed();
    // finished jobs disappear after a while; failed ones stay a little longer
    setTimeout(() => { this.jobs.delete(j.id); this.changed(); }, error ? 20000 : 4000).unref();
  }

  update(id, patch) {
    const x = this.items.find(i => i.id === id);
    if (!x) throw new Error('Background not found');
    if (patch.name != null) x.name = String(patch.name).trim().slice(0, 80) || x.name;
    if (patch.folder != null && !x.builtin) {
      if (!FOLDERS.includes(patch.folder)) throw new Error('Unknown folder');
      x.folder = patch.folder;
    }
    this.save();
    return true;
  }

  remove(id) {
    const x = this.items.find(i => i.id === id);
    if (!x) return false;
    if (x.builtin) throw new Error('Built-in backgrounds can’t be deleted');
    this.items = this.items.filter(i => i.id !== id);
    for (const f of [x.file, x.thumbFile]) if (f) fs.rm(path.join(this.dir, f), { force: true }, () => {});
    this.save();
    return true;
  }

  // ---------------------------------------------------------------- FFmpeg helpers
  run(args, onLine) {
    return new Promise((resolve, reject) => {
      let p;
      try { p = spawn(this.o.ffmpeg, ['-hide_banner', ...args], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }); } catch (e) { return reject(e); }
      try { os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* not allowed */ }
      let err = '';
      p.stderr.on('data', (d) => {
        const s = d.toString();
        err = (err + s).slice(-6000);
        if (onLine) onLine(s);
      });
      p.on('error', reject);
      p.on('close', (code) => resolve({ code, err }));
    });
  }

  async probe(file) {
    const r = await this.run(['-i', file]);          // exits 1 ("no output file"), the header is what we want
    return parseProbe(r.err);
  }

  async thumbnail(file, out, duration) {
    const at = Math.min(2, Math.max(0, (duration || 0) / 3));
    const r = await this.run(['-y', '-ss', at.toFixed(2), '-i', file, '-frames:v', '1', '-vf', 'scale=384:-2', '-q:v', '4', out]);
    if (r.code !== 0 || !fs.existsSync(out)) throw new Error('Could not make a thumbnail');
  }

  // copy (remux) or convert one video into the library
  async addFile(src, { folder, name, source, move, label }) {
    if (!fs.existsSync(this.o.ffmpeg)) throw new Error('FFmpeg is missing from this installation');
    const ext = path.extname(src).slice(1).toLowerCase();
    if (!VIDEO_EXT.includes(ext)) throw new Error('Not a video file (use MP4 or MOV)');
    fs.mkdirSync(this.dir, { recursive: true });
    const j = this.job(label || 'Adding ' + path.basename(src));
    try {
      const info = await this.probe(src);
      if (!info.codec) throw new Error('No video found in this file');
      const id = newId();
      const keep = PLAYABLE.has(info.codec);
      const outName = id + (info.codec === 'h264' || !keep ? '.mp4' : '.webm');
      const out = path.join(this.dir, outName);
      const tmp = out + '.part' + path.extname(out);
      const progress = (s) => {
        const m = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(s);
        if (m && info.duration) { j.progress = Math.min(0.95, ((+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3])) / info.duration); this.changed(); }
      };
      let args;
      if (keep) {
        // already playable: copy the picture, drop the sound, index at the front
        args = ['-y', '-i', src, '-map', '0:v:0', '-c:v', 'copy', '-an'];
        if (outName.endsWith('.mp4')) args.push('-movflags', '+faststart');
        args.push(tmp);
        j.label = (label || 'Adding ' + path.basename(src));
      } else {
        // ProRes, HEVC, DNxHD, MPEG-2 …: H.264 at up to 1080p
        j.label = 'Converting ' + path.basename(src) + ' (' + info.codec + ' → H.264)';
        args = ['-y', '-i', src, '-map', '0:v:0', '-vf', "scale='min(1920,iw)':-2:flags=lanczos,format=yuv420p",
          '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-g', '60', '-an', '-movflags', '+faststart', tmp];
      }
      this.changed();
      const r = await this.run(args, progress);
      if (r.code !== 0 || !fs.existsSync(tmp)) {
        fs.rmSync(tmp, { force: true });
        throw new Error('FFmpeg could not read this video' + (r.err ? ': ' + r.err.trim().split('\n').pop().slice(0, 160) : ''));
      }
      fs.renameSync(tmp, out);
      const thumbFile = id + '.jpg';
      await this.thumbnail(out, path.join(this.dir, thumbFile), info.duration);
      if (move) fs.rm(src, { force: true }, () => {});
      const item = {
        id, name: (name || path.basename(src, path.extname(src))).slice(0, 80), folder: FOLDERS.includes(folder) ? folder : FOLDERS[0],
        file: outName, thumbFile, duration: Math.round(info.duration * 10) / 10, width: info.width, height: info.height,
        codec: keep ? info.codec : 'h264', converted: !keep, size: fs.statSync(out).size, added: Date.now()
      };
      if (source) item.source = source;
      this.items.push(item);
      this.save();
      this.endJob(j);
      return item;
    } catch (e) {
      this.endJob(j, e.message);
      throw e;
    }
  }

  async importFiles(paths, folder) {
    const added = [], errors = [];
    for (const p of paths || []) {
      try { added.push(await this.addFile(p, { folder })); } catch (e) { errors.push({ file: path.basename(p), error: e.message }); }
    }
    return { added: added.length, errors };
  }

  // ---------------------------------------------------------------- Pexels (the user's own free key)
  hasKey() { return fs.existsSync(this.keyFile) || !!process.env.LW_PEXELS_KEY; }
  setKey(key) {
    key = String(key || '').trim();
    if (!key) { fs.rmSync(this.keyFile, { force: true }); this.changed(); return false; }
    if (!this.o.safeStorage.isEncryptionAvailable()) throw new Error('Secure storage is not available on this computer');
    fs.mkdirSync(path.dirname(this.keyFile), { recursive: true });
    fs.writeFileSync(this.keyFile, this.o.safeStorage.encryptString(key));
    this.changed();
    return true;
  }
  key() {
    if (process.env.LW_PEXELS_KEY) return process.env.LW_PEXELS_KEY;      // testing aid
    if (!fs.existsSync(this.keyFile)) return '';
    return this.o.safeStorage.decryptString(fs.readFileSync(this.keyFile));
  }
  apiBase() { return process.env.LW_PEXELS_BASE || PEXELS_API; }   // testing aid: a stand-in server

  async pexelsSearch(query, page) {
    const key = this.key();
    if (!key) throw new Error('NO_KEY');
    query = String(query || '').trim().slice(0, 100) || 'worship background';
    const u = new URL('/videos/search', this.apiBase());
    u.searchParams.set('query', query);
    u.searchParams.set('orientation', 'landscape');
    u.searchParams.set('per_page', '24');
    u.searchParams.set('page', String(Math.max(1, Math.min(100, +page || 1))));
    let res;
    try { res = await fetch(u, { headers: { Authorization: key }, signal: AbortSignal.timeout(15000) }); } catch (e) { throw new Error('Pexels could not be reached. Check the internet connection.'); }
    if (res.status === 401 || res.status === 403) throw new Error('Pexels refused the API key. Check it in ☰ Menu → Settings.');
    if (res.status === 429) throw new Error('Too many Pexels searches for now (the free limit is 200 an hour). Try again later.');
    if (!res.ok) throw new Error('Pexels answered ' + res.status);
    const data = await res.json();
    const have = new Set(this.items.filter(i => i.source && i.source.site === 'Pexels').map(i => String(i.source.id)));
    const out = {
      page: data.page || 1, total: data.total_results || 0, more: !!data.next_page,
      videos: (data.videos || []).map(v => {
        const f = pickPexelsFile(v.video_files);
        return f && {
          id: v.id, url: v.url, image: v.image, title: titleFromUrl(v.url, v.id), duration: v.duration, width: f.width, height: f.height,
          user: { name: (v.user && v.user.name) || 'Unknown', url: (v.user && v.user.url) || '' },
          file: { link: f.link, width: f.width, height: f.height, size: f.size || 0 },
          inLibrary: have.has(String(v.id))
        };
      }).filter(Boolean)
    };
    // downloads take an id from these results only, never an address from the page
    this.found = this.found || new Map();
    for (const v of out.videos) this.found.set(String(v.id), v);
    return out;
  }

  async pexelsDownload(id, folder) {
    const v = this.found && this.found.get(String(id));
    if (!v) throw new Error('Search again, then download');
    const name = (v.title || ('Pexels ' + v.id)).slice(0, 80);
    const j = this.job('Downloading ' + name + ' (' + v.file.width + '×' + v.file.height + ')');
    const tmp = path.join(os.tmpdir(), 'liveword-pexels-' + newId() + '.mp4');
    try {
      const res = await fetch(v.file.link, { signal: AbortSignal.timeout(10 * 60000) });
      if (!res.ok) throw new Error('Download failed (' + res.status + ')');
      const total = +res.headers.get('content-length') || v.file.size || 0;
      const out = fs.createWriteStream(tmp);
      let got = 0;
      for await (const chunk of res.body) {
        got += chunk.length;
        if (!out.write(chunk)) await new Promise(r => out.once('drain', r));
        if (total) { j.progress = Math.min(0.9, got / total * 0.9); this.changed(); }
      }
      await new Promise((r, rej) => out.end(e => e ? rej(e) : r()));
      this.endJob(j);
    } catch (e) {
      fs.rm(tmp, { force: true }, () => {});
      this.endJob(j, e.message);
      throw e;
    }
    return this.addFile(tmp, {
      folder, name, move: true, label: 'Adding ' + name,
      source: { site: 'Pexels', id: v.id, url: v.url, author: v.user && v.user.name, authorUrl: v.user && v.user.url }
    });
  }

  // ---------------------------------------------------------------- built-in loops
  // Draws each loop frame by frame in a hidden window and pipes the JPEGs into FFmpeg.
  // LW_BGGEN_FAST=1 makes small 2-second versions (tests).
  async ensureBuiltins({ force } = {}) {
    if (this.builtin.state === 'working') return;
    if (!fs.existsSync(this.o.ffmpeg)) return;
    const fast = !!process.env.LW_BGGEN_FAST;
    let win = null;
    try {
      win = new this.o.BrowserWindow({ show: false, width: 320, height: 180, webPreferences: { backgroundThrottling: false, sandbox: true, contextIsolation: true } });
      await win.loadURL(this.o.bggenUrl);
      const loops = await win.webContents.executeJavaScript('LWBgGen.LOOPS');
      const missing = loops.filter(L => force || !this.items.some(i => i.builtin === L.key && fs.existsSync(path.join(this.dir, i.file))));
      if (!missing.length) return;
      fs.mkdirSync(this.dir, { recursive: true });
      Object.assign(this.builtin, { state: 'working', done: 0, total: missing.length, current: '' });
      this.changed();
      for (const L of missing) {
        this.builtin.current = L.name;
        this.changed();
        const w = fast ? 640 : 1920, h = fast ? 360 : 1080, fps = 30;
        const n = (fast ? 2 : L.seconds) * fps;
        const file = 'builtin-' + L.key + '.mp4', thumbFile = 'builtin-' + L.key + '.jpg';
        const out = path.join(this.dir, file), tmp = out + '.part.mp4';
        const p = spawn(this.o.ffmpeg, ['-hide_banner', '-y', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', '-',
          '-c:v', 'libx264', '-preset', fast ? 'veryfast' : 'slow', '-crf', String(L.crf), '-pix_fmt', 'yuv420p', '-g', String(fps * 2),
          '-movflags', '+faststart', '-an', tmp], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
        try { os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* not allowed */ }
        let err = '';
        p.stderr.on('data', d => { err = (err + d).slice(-3000); });
        const done = new Promise(r => p.on('close', r));
        p.stdin.on('error', () => {});
        for (let i = 0; i < n; i++) {
          if (this._stop) break;
          const url = await win.webContents.executeJavaScript(`LWBgGen.frame(${JSON.stringify(L.key)}, ${i}, ${n}, ${w}, ${h}, 0.93)`);
          const buf = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
          if (!p.stdin.write(buf)) await new Promise(r => p.stdin.once('drain', r));
          if (i % 15 === 0) { this.builtin.progress = (this.builtin.done + i / n) / this.builtin.total; this.changed(); }
        }
        p.stdin.end();
        const code = await done;
        if (this._stop) { fs.rmSync(tmp, { force: true }); break; }
        if (code !== 0) { fs.rmSync(tmp, { force: true }); throw new Error('FFmpeg failed on ' + L.name + ': ' + err.trim().split('\n').pop()); }
        fs.renameSync(tmp, out);
        await this.thumbnail(out, path.join(this.dir, thumbFile), 1);
        this.items = this.items.filter(i => i.builtin !== L.key);
        this.items.push({ id: 'builtin-' + L.key, builtin: L.key, name: L.name, folder: BUILTIN, file, thumbFile, duration: n / fps, width: w, height: h, codec: 'h264', size: fs.statSync(out).size, added: Date.now() });
        this.builtin.done++;
        this.save();
      }
      Object.assign(this.builtin, { state: 'done', current: '', progress: 1 });
    } catch (e) {
      Object.assign(this.builtin, { state: 'error', error: e.message });
      console.error('backgrounds', e);
    } finally {
      if (win && !win.isDestroyed()) win.destroy();
      this.changed();
    }
  }

  stop() { this._stop = true; }
}

module.exports = { Backgrounds, FOLDERS, BUILTIN, parseProbe, pickPexelsFile, titleFromUrl, VIDEO_EXT };
