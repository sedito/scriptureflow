// Auto-backup (main process): after each service, copy the recordings, the schedules and the
// library (songs, themes, settings, media, imported Bibles) to a chosen folder: a NAS or network
// share, or the Google Drive folder made by Google Drive for desktop (which uploads it).
// Copies wait in a queue saved on disk, so nothing is lost when the destination is offline or
// ScriptureFlow is closed: the queue is retried until every file has arrived.
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BASE = 'ScriptureFlow Backup';
const OLD_BASE = 'LiveWord Backup';      // the app's old name: a backup made then carries on there
const OFFLINE_RETRY_MS = 60 * 1000;
const BUSY_RETRY_MS = 30 * 1000;

function pad(n) { return String(n).padStart(2, '0'); }
function day(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }

// Folders made by Google Drive for desktop ("G:\My Drive", or the older mirrored folder).
function googleDriveFolders() {
  const out = [];
  for (let c = 68; c <= 90; c++) {                     // D: .. Z:
    const p = String.fromCharCode(c) + ':\\My Drive';
    try { if (fs.statSync(p).isDirectory()) out.push(p); } catch { /* not there */ }
  }
  const home = os.homedir();
  for (const p of [path.join(home, 'My Drive'), path.join(home, 'Google Drive', 'My Drive'), path.join(home, 'Google Drive')]) {
    try { if (fs.statSync(p).isDirectory() && !out.includes(p)) out.push(p); } catch { /* not there */ }
  }
  return out;
}

// Next attempt after n failures of one file: 1, 2, 4 … 60 minutes.
function backoffMs(attempts) { return Math.min(60, 2 ** Math.max(0, attempts - 1)) * 60 * 1000; }

class Backup extends EventEmitter {
  constructor(opts) {
    super();
    this.dataDir = opts.dataDir;
    this.mediaDir = opts.mediaDir;
    this.bibleDir = opts.bibleDir;
    this.recordingsRoot = opts.recordingsRoot;
    this.queueFile = opts.queueFile;
    this.isBusy = opts.isBusy || (() => false);
    this.config = { enabled: false, target: 'folder', folder: '', includeMedia: true };
    this.queue = [];
    this.state = 'idle';
    this.lastSuccess = null;
    this.lastError = null;
    this.current = null;
    try {
      const saved = JSON.parse(fs.readFileSync(this.queueFile, 'utf8'));
      this.queue = Array.isArray(saved.queue) ? saved.queue : [];
      this.lastSuccess = saved.lastSuccess || null;
    } catch { /* first run */ }
  }

  configure(cfg) {
    this.config = Object.assign({}, this.config, cfg || {});
    this.kick(500);
    return this.status();
  }

  destRoot() {
    const f = String(this.config.folder || '').trim();
    if (!f) return null;
    return !fs.existsSync(path.join(f, BASE)) && fs.existsSync(path.join(f, OLD_BASE)) ? path.join(f, OLD_BASE) : path.join(f, BASE);
  }

  status() {
    return {
      state: this.config.enabled || this.forceRun ? this.state : 'disabled', dest: this.destRoot(),
      pending: this.queue.length, pendingBytes: this.queue.reduce((n, q) => n + (q.size || 0), 0),
      current: this.current, lastSuccess: this.lastSuccess, lastError: this.lastError,
      nextTry: this.nextTry || null
    };
  }
  emitStatus() { this.emit('status', this.status()); }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.queueFile), { recursive: true });
      fs.writeFileSync(this.queueFile + '.tmp', JSON.stringify({ queue: this.queue, lastSuccess: this.lastSuccess }));
      fs.renameSync(this.queueFile + '.tmp', this.queueFile);
    } catch { /* retried with the next change */ }
  }

  add(src, rel) {
    let st;
    try { st = fs.statSync(src); } catch { return; }
    if (!st.isFile()) return;
    rel = rel.split(path.sep).join('/');
    this.queue = this.queue.filter(q => q.rel !== rel);    // a newer copy of the same file replaces it
    this.queue.push({ src, rel, size: st.size, added: Date.now(), attempts: 0 });
  }

  addFolder(dir, relBase, filter) {
    let names = [];
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of names) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) this.addFolder(p, relBase + '/' + e.name, filter);
      else if (!filter || filter(e.name)) this.add(p, relBase + '/' + e.name);
    }
  }

  // After a service: its recording files, and a dated snapshot of the schedules and library.
  // files: absolute paths inside the recordings folder; schedulePath: the saved .lwschedule, if any
  enqueueService({ files, schedulePath }) {
    if (!this.config.enabled) return this.status();
    for (const f of files || []) {
      const rel = path.relative(this.recordingsRoot, f);
      if (rel && !rel.startsWith('..')) this.add(f, 'Recordings/' + rel);
    }
    this.enqueueLibrary(schedulePath);
    return this.status();
  }

  enqueueLibrary(schedulePath) {
    const snap = 'Library/' + day(new Date());
    for (const n of ['songs.json', 'themes.json', 'media.json', 'settings.json']) this.add(path.join(this.dataDir, n), `${snap}/${n}`);
    this.add(path.join(this.dataDir, 'schedule-current.json'), `Schedules/${day(new Date())} current schedule.json`);
    if (schedulePath) this.add(schedulePath, 'Schedules/' + path.basename(schedulePath));
    this.addFolder(this.bibleDir, 'Library/bibles');
    if (this.config.includeMedia) this.addFolder(this.mediaDir, 'Media', n => !/^selftest\./.test(n));
    this.save();
    this.kick(1000);
  }

  backupNow(schedulePath) {
    if (!this.config.folder) throw new Error('Choose a backup folder first');
    // everything recorded so far, then the library
    this.forceRun = true;            // runs even when automatic backup is off
    this.addFolder(this.recordingsRoot, 'Recordings', n => !/\.(tmp|partial)$/.test(n));
    this.enqueueLibrary(schedulePath);
    return this.status();
  }

  kick(ms) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.run(), ms || 0);
  }

  async run() {
    if (this.running) return;
    const on = this.config.enabled || this.forceRun;
    if (!on || !this.queue.length) { this.state = 'idle'; this.nextTry = null; this.forceRun = false; this.emitStatus(); return; }
    this.running = true;
    try {
      if (this.isBusy()) {
        // don't compete with a recording or a stream for the disk and network
        this.state = 'waiting'; this.nextTry = Date.now() + BUSY_RETRY_MS; this.emitStatus();
        this.kick(BUSY_RETRY_MS); return;
      }
      const folder = String(this.config.folder || '').trim();
      try {
        // the chosen folder itself must exist (a share that is offline won't); ScriptureFlow only creates its own folder inside
        await fs.promises.access(folder, fs.constants.W_OK);
        await fs.promises.mkdir(this.destRoot(), { recursive: true });
      } catch (e) {
        this.state = 'offline'; this.lastError = `Backup folder not reachable: ${folder || '(none chosen)'}`;
        this.nextTry = Date.now() + OFFLINE_RETRY_MS; this.emitStatus();
        this.kick(OFFLINE_RETRY_MS); return;
      }
      this.state = 'copying'; this.nextTry = null;
      const now = Date.now();
      let copied = 0;
      for (const item of this.queue.slice()) {
        if (item.retryAt && item.retryAt > now) continue;
        if (this.isBusy()) break;
        this.current = item.rel; this.emitStatus();
        try {
          await this.copy(item);
          this.queue = this.queue.filter(q => q !== item);
          copied++;
          this.lastSuccess = Date.now();
        } catch (e) {
          item.attempts = (item.attempts || 0) + 1;
          item.lastError = e.message;
          item.retryAt = Date.now() + backoffMs(item.attempts);
          this.lastError = `${item.rel}: ${e.message}`;
          if (e.code === 'ENOENT' && !fs.existsSync(item.src)) this.queue = this.queue.filter(q => q !== item);   // source deleted
          // the share went away mid-copy: stop and treat as offline
          try { await fs.promises.access(folder); } catch { break; }
        }
        this.save();
      }
      this.current = null;
      if (copied && !this.queue.length) this.lastError = null;
      this.save();
      if (this.queue.length) {
        const soonest = Math.min(...this.queue.map(q => q.retryAt || 0));
        const wait = Math.max(5000, Math.min(OFFLINE_RETRY_MS, soonest - Date.now()));
        this.state = this.lastError ? 'retrying' : 'copying';
        this.nextTry = Date.now() + wait;
        this.kick(wait);
      } else {
        this.state = 'idle'; this.nextTry = null; this.forceRun = false;
      }
      this.emitStatus();
    } finally {
      this.running = false;
    }
  }

  async copy(item) {
    const dest = path.join(this.destRoot(), ...item.rel.split('/'));
    const st = await fs.promises.stat(item.src);
    try {
      const d = await fs.promises.stat(dest);
      if (d.size === st.size && d.mtimeMs >= st.mtimeMs - 2000) return;    // already there
    } catch { /* not yet */ }
    await fs.promises.mkdir(path.dirname(dest), { recursive: true });
    const tmp = dest + '.partial';
    await fs.promises.copyFile(item.src, tmp);
    const t = await fs.promises.stat(tmp);
    if (t.size !== st.size) { await fs.promises.unlink(tmp).catch(() => {}); throw new Error('size mismatch after copy'); }
    await fs.promises.rm(dest, { force: true });
    await fs.promises.rename(tmp, dest);
    await fs.promises.utimes(dest, st.atime, st.mtime).catch(() => {});
  }
}

module.exports = { Backup, googleDriveFolders, backoffMs, BASE };
