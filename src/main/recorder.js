// ScriptureFlow recording module (main process).
//
// Video frames come from hidden offscreen windows that render exactly what should be recorded
// (camera + lower third for Program; clean camera and slides for ISO). Their frames are piped
// as raw BGRA into a separate FFmpeg process per file. Audio is captured in the control window
// (the mixer input), sent here as 48 kHz stereo PCM, and fed to FFmpeg through a named pipe.
//
// FFmpeg runs as its own process: if it fails, only the recording stops. The projector, the
// control window and verse detection keep running; the control window shows an error banner.
const { BrowserWindow } = require('electron');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SAMPLE_RATE = 48000;
const HW_ENCODERS = ['h264_nvenc', 'h264_qsv', 'h264_amf'];
const ENCODER_NAMES = {
  h264_nvenc: 'NVIDIA NVENC', h264_qsv: 'Intel Quick Sync', h264_amf: 'AMD AMF', libx264: 'x264 (CPU, veryfast)'
};
const MIN_FREE_BYTES = { video: 2 * 1024 ** 3, audio: 300 * 1024 ** 2 };
const STOP_FREE_BYTES = 400 * 1024 ** 2;          // stop cleanly before the disk is full

// ------------------------------------------------------------------ pure helpers (unit-tested)

function pad(n, w) { return String(n).padStart(w || 2, '0'); }

function dayFolder(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function timeStamp(d) { return `${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`; }

// cbr: constant bitrate for streaming (what YouTube/Facebook expect); otherwise capped VBR for files
function encoderArgs(encoder, fps, mbps, cbr) {
  const b = Math.max(0.5, +mbps || 8);
  const k = v => Math.round(v * 1000) + 'k';
  const rate = ['-b:v', k(b), '-maxrate', k(cbr ? b : b * 1.5), '-bufsize', k(b * 2), '-g', String(fps * 2)];
  switch (encoder) {
    case 'h264_nvenc': return ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', cbr ? 'cbr' : 'vbr', ...rate, '-pix_fmt', 'yuv420p'];
    case 'h264_qsv': return ['-c:v', 'h264_qsv', '-preset', 'veryfast', ...rate, '-pix_fmt', 'nv12'];
    case 'h264_amf': return ['-c:v', 'h264_amf', '-quality', 'speed', '-rc', cbr ? 'cbr' : 'vbr_peak', ...rate, '-pix_fmt', 'yuv420p'];
    default: return ['-c:v', 'libx264', '-preset', 'veryfast', ...rate, ...(cbr ? ['-x264-params', 'nal-hrd=cbr'] : []), '-pix_fmt', 'yuv420p'];
  }
}

// FFmpeg arguments for one output file or stream.
// job: {video: {width, height, inWidth, inHeight, fps} | null, audioPipe: string | null, avOffsetMs,
//       encoder, mbps, splitSeconds, outBase (path without extension), segmentList,
//       rtmpUrl (stream instead of a file), silentAudio (add a silent track: streams need audio), audioKbps}
function buildArgs(job) {
  const a = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-progress', 'pipe:1', '-nostats', '-y'];
  const inputs = [];
  if (job.audioPipe) {
    // audio first: FFmpeg opens it, then waits for the first samples before reading video,
    // so both inputs start together
    if (job.avOffsetMs) a.push('-itsoffset', (job.avOffsetMs / 1000).toFixed(3));
    a.push('-thread_queue_size', '4096', '-probesize', '32', '-analyzeduration', '0',
      '-f', 's16le', '-ar', String(SAMPLE_RATE), '-ac', '2', '-i', job.audioPipe);
    inputs.push('a');
  }
  const v = job.video;
  if (v) {
    a.push('-thread_queue_size', '64', '-probesize', '32', '-analyzeduration', '0',
      '-f', 'rawvideo', '-pix_fmt', 'bgra', '-s', `${v.inWidth}x${v.inHeight}`, '-framerate', String(v.fps),
      '-use_wallclock_as_timestamps', '1', '-i', 'pipe:0');
    inputs.push('v');
  }
  if (!job.audioPipe && job.silentAudio) {
    a.push('-f', 'lavfi', '-i', `anullsrc=r=${SAMPLE_RATE}:cl=stereo`);
    inputs.push('a');
  }
  if (v) a.push('-map', `${inputs.indexOf('v')}:v`);
  if (inputs.includes('a')) a.push('-map', `${inputs.indexOf('a')}:a`);
  if (v) {
    const filters = [];
    const dw = v.inWidth - v.width, dh = v.inHeight - v.height;
    if (dw >= 0 && dh >= 0 && dw <= 8 && dh <= 8 && (dw || dh)) {
      // a few extra pixels from window rounding on a scaled display: trim them (the stage is centred)
      filters.push(`crop=${v.width}:${v.height}`);
    } else if (dw || dh) {
      // never stretch: fit inside the frame and pad with black
      filters.push(`scale=${v.width}:${v.height}:force_original_aspect_ratio=decrease:flags=bilinear`,
        `pad=${v.width}:${v.height}:(ow-iw)/2:(oh-ih)/2:black`);
    }
    if (filters.length) a.push('-vf', filters.join(','));
    a.push('-fps_mode', 'cfr', '-r', String(v.fps), ...encoderArgs(job.encoder, v.fps, job.mbps, !!job.rtmpUrl));
    a.push('-c:a', 'aac', '-b:a', (job.audioKbps || 192) + 'k');
  } else {
    a.push('-c:a', 'libmp3lame', '-b:a', '192k');
  }
  if (job.rtmpUrl) {
    if (!inputs.includes('a') || !v) throw new Error('A stream needs video and audio');
    a.push('-shortest', '-f', 'flv', '-flvflags', 'no_duration_filesize', job.rtmpUrl);
    return a;
  }
  const ext = v ? 'mkv' : 'mp3';
  const format = v ? 'matroska' : 'mp3';
  if (job.splitSeconds) {
    if (v) a.push('-force_key_frames', `expr:gte(t,n_forced*${job.splitSeconds})`);
    a.push('-f', 'segment', '-segment_time', String(job.splitSeconds), '-segment_format', format,
      '-reset_timestamps', '1', '-segment_start_number', '1');
    if (job.segmentList) a.push('-segment_list', job.segmentList, '-segment_list_type', 'csv');
    a.push(`${job.outBase} %03d.${ext}`);
  } else {
    a.push('-f', format, `${job.outBase}.${ext}`);
  }
  return a;
}

// What the output shows, as a timeline entry (null when nothing worth logging changed).
function describeState(st) {
  if (!st) return { type: 'blank', title: 'Blank' };
  if (st.panic) return { type: 'panic', title: 'Panic (' + (st.panic.mode === 'logo' ? 'logo' : 'black') + ')' };
  if (st.black) return { type: 'black', title: 'Black' };
  const s = st.clear ? null : st.slide;
  const item = st.item || null;
  if (!s) return { type: 'blank', title: st.clear ? 'Clear' : 'Blank' };
  const base = { item: item ? item.title : undefined, slide: st.index != null ? st.index + 1 : undefined };
  if (s.media) {
    const m = s.media;
    const name = m.label || m.name || (m.url ? decodeURIComponent(String(m.url).split('/').pop()) : '') || m.kind;
    return Object.assign(base, { type: m.kind === 'camera' ? 'camera' : m.kind, title: name });
  }
  const text = Array.isArray(s.verses) && s.verses.length
    ? s.verses.map(v => v.text).join(' ') : String(s.text || '');
  if (s.ref || (item && item.type === 'scripture')) {
    return Object.assign(base, { type: 'verse', title: s.ref || (item && item.title) || 'Scripture', ref: s.ref, text: text.slice(0, 500) });
  }
  const label = s.label ? s.label : (st.index != null ? 'Slide ' + (st.index + 1) : '');
  const title = item && item.title ? (label ? `${item.title} – ${label}` : item.title) : (label || text.split('\n')[0].slice(0, 60));
  return Object.assign(base, { type: item && item.type === 'song' ? 'song' : 'slide', title, label: s.label || undefined, text: text.slice(0, 500) });
}

// Chapters for one file covering [from, to) seconds of the recording.
function chaptersFor(events, from, to) {
  const list = events.filter(e => e.type !== 'alert');
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const start = list[i].t, end = i + 1 < list.length ? list[i + 1].t : Infinity;
    if (end <= from || start >= to) continue;
    const s = Math.max(start, from), e = Math.min(end, to);
    if (e - s < 2) continue;                                   // skip flashes shorter than 2 s
    const prev = out[out.length - 1];
    if (prev && prev.title === list[i].title) { prev.end = e - from; continue; }
    out.push({ start: s - from, end: e - from, title: list[i].title });
  }
  // contiguous: a skipped flash belongs to the chapter before it, the first starts at 0
  for (let i = 0; i < out.length; i++) out[i].end = i + 1 < out.length ? out[i + 1].start : to - from;
  if (out.length) out[0].start = 0;
  return out;
}

function ffmetadata(title, chapters) {
  const esc = s => String(s).replace(/[=;#\\\n]/g, c => '\\' + c);
  let t = ';FFMETADATA1\ntitle=' + esc(title) + '\n';
  for (const c of chapters) {
    t += `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${Math.round(c.start * 1000)}\nEND=${Math.round(c.end * 1000)}\ntitle=${esc(c.title)}\n`;
  }
  return t;
}

// SubRip subtitles for captions inside [from, to) seconds of the recording.
// captions: [{t: start seconds, d: duration seconds, text}]
function srtTime(sec) {
  const ms = Math.max(0, Math.round(sec * 1000));
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}

function srtFor(captions, from, to) {
  const list = captions.filter(c => c.t + c.d > from && c.t < to).sort((a, b) => a.t - b.t);
  const cues = [];
  list.forEach((c, i) => {
    const next = list[i + 1];
    const start = Math.max(c.t, from) - from;
    let end = Math.min(c.t + c.d, to) - from;
    if (next) end = Math.min(end, next.t - from - 0.05);
    end = Math.max(end, start + 0.5);
    // lines of at most ~42 characters, two lines per cue (broadcast style); a long phrase becomes
    // several cues, each timed by its share of the text
    const lines = [''];
    for (const w of String(c.text).trim().split(/\s+/)) {
      const l = lines.length - 1;
      if (lines[l] && (lines[l] + ' ' + w).length > 42) lines.push(w); else lines[l] = lines[l] ? lines[l] + ' ' + w : w;
    }
    const groups = [];
    for (let k = 0; k < lines.length; k += 2) groups.push(lines.slice(k, k + 2));
    const total = groups.reduce((n, g) => n + g.join(' ').length, 0) || 1;
    let t = start;
    groups.forEach((g, k) => {
      const t2 = k === groups.length - 1 ? end : t + (end - start) * g.join(' ').length / total;
      cues.push({ start: t, end: t2, text: g.join('\n') });
      t = t2;
    });
  });
  return cues.map((q, i) => `${i + 1}\n${srtTime(q.start)} --> ${srtTime(q.end)}\n${q.text}\n`).join('\n');
}

// When a caption was spoken, in recording seconds. Whisper reports a phrase after it ends:
// durMs is the length of the audio, latencyMs the time recognition took.
function captionTiming(nowMs, startedAt, c) {
  const words = String(c.text || '').trim().split(/\s+/).filter(Boolean).length;
  const d = c.durMs ? c.durMs / 1000 : Math.max(1.2, words * 0.38);
  const end = (nowMs - startedAt - (c.latencyMs || 0)) / 1000;
  return { t: +Math.max(0, end - d).toFixed(3), d: +d.toFixed(3) };
}

function parseSegmentList(text) {
  // csv lines: filename,start,end
  return String(text || '').split(/\r?\n/).filter(Boolean).map(line => {
    const m = /^(.*),([\d.]+),([\d.]+)$/.exec(line.trim());
    return m ? { file: m[1].replace(/^"|"$/g, ''), start: +m[2], end: +m[3] } : null;
  }).filter(Boolean);
}

// ------------------------------------------------------------------ frame source (offscreen window)
class FrameSource {
  // role: 'program' | 'slides' | 'camera'
  constructor(role, opts) {
    this.role = role;
    this.latest = null;        // Buffer (BGRA)
    this.size = null;
    this.seq = 0;
    this.failed = null;
    const q = new URLSearchParams(Object.assign({
      role, cam: opts.cameraId || '', camLabel: opts.cameraLabel || '', iso: opts.isoSlides || 'full'
    }, opts.query || {}));
    this.win = new BrowserWindow({
      // Windows clamps windows to the screen, so render a half-size page at 2x pixel density
      // (960x540 -> 1920x1080 frames), whatever the display's own scaling is.
      show: false, width: opts.width / 2, height: opts.height / 2, useContentSize: true,
      frame: false, thickFrame: false, skipTaskbar: true,
      // transparent: frames keep their alpha channel (the NDI overlay)
      transparent: !!opts.transparent, backgroundColor: opts.transparent ? '#00000000' : '#000000',
      webPreferences: {
        offscreen: { deviceScaleFactor: 2 }, preload: opts.preload, contextIsolation: true, nodeIntegration: false,
        backgroundThrottling: false
      }
    });
    this.win.setContentSize(opts.width / 2, opts.height / 2);
    this.win.webContents.setFrameRate(opts.fps);
    this.win.webContents.setAudioMuted(true);
    this.firstFrame = new Promise((resolve) => { this._resolveFirst = resolve; });
    this.win.webContents.on('paint', (_e, _dirty, image) => {
      try {
        const size = image.getSize();
        if (!size.width || !size.height) return;
        this.latest = image.toBitmap();
        this.size = size;
        this.seq++;
        if (this._resolveFirst) { this._resolveFirst(size); this._resolveFirst = null; }
        if (this.onFrame) this.onFrame();
      } catch { /* window closing */ }
    });
    this.win.webContents.on('render-process-gone', (_e, d) => {
      this.failed = `${role} renderer stopped (${d.reason})`;
      if (this.onFail) this.onFail(this.failed);
    });
    this.win.loadURL(`${opts.origin}/recorder/recorder.html?${q}`);
  }

  send(state) {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send('projector:state', state);
  }

  destroy() {
    this.onFrame = null; this.onFail = null;
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
    this.latest = null;
  }
}

// ------------------------------------------------------------------ one FFmpeg process
let pipeCounter = 0;

class FfmpegJob extends EventEmitter {
  // spec: {name, kind:'program'|'camera'|'slides'|'audio', ffmpeg, source (FrameSource|null), audio (bool),
  //        fps, width, height, encoder, mbps, avOffsetMs, splitSeconds, outBase}
  constructor(spec) {
    super();
    this.spec = spec;
    this.stats = { fps: 0, drop: 0, dup: 0, speed: 0, size: 0, outTime: 0, skipped: 0 };
    this.stderr = [];
    this.exited = false;
    this.stopping = false;
    this.videoOpen = !spec.audio;         // with audio, video waits for the first samples
    this.audioSock = null;
    this.server = null;
    this.segmentList = spec.splitSeconds ? path.join(os.tmpdir(), `liveword-seg-${process.pid}-${++pipeCounter}.csv`) : null;
  }

  async start() {
    const s = this.spec;
    let audioPipe = null;
    if (s.audio) {
      audioPipe = `\\\\.\\pipe\\liveword-rec-${process.pid}-${++pipeCounter}`;
      this.server = net.createServer(sock => {
        if (this.audioSock) { sock.destroy(); return; }
        this.audioSock = sock;
        sock.on('error', () => { /* FFmpeg exit reports the problem */ });
        this.emit('audio-connected');
      });
      await new Promise((resolve, reject) => { this.server.once('error', reject); this.server.listen(audioPipe, resolve); });
    }
    let video = null;
    if (s.source) {
      const size = s.source.size;
      video = { width: s.width, height: s.height, inWidth: size.width, inHeight: size.height, fps: s.fps };
      this.inSize = size;
      this.frameBytes = size.width * size.height * 4;
    }
    this.args = buildArgs({
      video, audioPipe, avOffsetMs: s.avOffsetMs, encoder: s.encoder, mbps: s.mbps,
      splitSeconds: s.splitSeconds, outBase: s.outBase, segmentList: this.segmentList,
      rtmpUrl: s.rtmpUrl, silentAudio: s.silentAudio, audioKbps: s.audioKbps
    });
    this.proc = spawn(s.ffmpeg, [...(s.prefix || []), ...this.args], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc.on('error', err => this.finish(null, err.message));
    this.proc.on('exit', (code, signal) => this.finish(code, signal ? 'stopped by ' + signal : null));
    this.proc.stdin.on('error', () => { /* broken pipe: FFmpeg exit reports the problem */ });
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', d => {
      for (const line of d.split(/\r?\n/)) if (line.trim()) this.stderr.push(line.trim());
      if (this.stderr.length > 30) this.stderr.splice(0, this.stderr.length - 30);
    });
    this.proc.stdout.setEncoding('utf8');
    let buf = '';
    this.proc.stdout.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        const m = /^(\w+)=(.*)$/.exec(line);
        if (!m) continue;
        const [, k, v] = m;
        if (k === 'fps') this.stats.fps = +v || 0;
        else if (k === 'drop_frames') this.stats.drop = +v || 0;
        else if (k === 'dup_frames') this.stats.dup = +v || 0;
        else if (k === 'total_size') this.stats.size = +v || 0;
        else if (k === 'out_time_us') this.stats.outTime = (+v || 0) / 1e6;
        else if (k === 'speed') this.stats.speed = parseFloat(v) || 0;
        else if (k === 'bitrate') this.stats.kbps = parseFloat(v) || 0;
        else if (k === 'progress') this.emit('progress', this.stats);
      }
    });
    if (s.source) {
      s.source.onFrame = () => this.pushFrame(false);
      // keep frames flowing while the picture is still (offscreen windows only paint on change)
      this.heartbeat = setInterval(() => { if (Date.now() - (this.lastWrite || 0) > 180) this.pushFrame(true); }, 100);
    }
    return this;
  }

  // Raw PCM (Int16 stereo interleaved) from the control window.
  writeAudio(buf) {
    const sock = this.audioSock;
    if (!sock || sock.destroyed || this.stopping) return;
    if (sock.writableLength > 4 * 1024 * 1024) return;        // FFmpeg stalled; the exit/stall check handles it
    sock.write(buf);
    if (!this.videoOpen) { this.videoOpen = true; this.emit('started'); }
  }

  pushFrame(heartbeat) {
    const src = this.spec.source;
    if (!this.videoOpen || this.exited || this.stopping || !src || !src.latest) return;
    const now = Date.now();
    if (!heartbeat && now - (this.lastWrite || 0) < 1000 / this.spec.fps * 0.75) return;   // cap at the frame rate
    if (src.size.width !== this.inSize.width || src.size.height !== this.inSize.height) { this.stats.skipped++; return; }
    const stdin = this.proc.stdin;
    if (stdin.destroyed || stdin.writableLength > this.frameBytes * 2) { this.stats.skipped++; return; }
    this.lastWrite = now;
    stdin.write(src.latest);
  }

  finish(code, err) {
    if (this.exited) return;
    this.exited = true;
    clearInterval(this.heartbeat);
    if (this.spec.source) this.spec.source.onFrame = null;
    if (this.server) { try { this.server.close(); } catch { /* closed */ } }
    if (this.audioSock) this.audioSock.destroy();
    this.exitCode = code;
    const ok = code === 0 || (this.stopping && code !== null && !err);
    this.error = ok ? null : (err || this.stderr.slice(-3).join(' | ') || `FFmpeg exited with code ${code}`);
    this.emit('exit', this);
  }

  // Graceful stop: end the inputs so FFmpeg finishes the file, then kill if it hangs.
  stop(timeoutMs) {
    if (this.exited) return Promise.resolve();
    this.stopping = true;
    clearInterval(this.heartbeat);
    return new Promise(resolve => {
      this.once('exit', resolve);
      try { this.proc.stdin.end(); } catch { /* gone */ }
      if (this.audioSock) this.audioSock.end();
      else if (this.server) this.server.close();
      setTimeout(() => { if (!this.exited) { try { this.proc.kill(); } catch { /* gone */ } } }, timeoutMs || 15000);
    });
  }

  kill() {
    this.stopping = true;
    if (!this.exited) { try { this.proc.kill(); } catch { /* gone */ } }
  }
}

// ------------------------------------------------------------------ recorder
class Recorder extends EventEmitter {
  constructor(opts) {
    super();
    this.ffmpeg = opts.ffmpegPath;
    this.prefix = opts.ffmpegPrefix || [];     // development: run a stand-in script instead of FFmpeg
    this.preload = opts.preload;
    this.origin = opts.origin;
    this.appVersion = opts.appVersion;
    this.rootDir = opts.rootDir;
    this.state = 'idle';
    this.jobs = [];
    this.sources = [];
    this.events = [];
    this.lastState = null;
    this.lastFiles = [];
    this.encoderCache = null;
    this.cpuPrev = os.cpus();
    this.cpu = 0;
  }

  available() { return fs.existsSync(this.ffmpeg); }

  run(args, timeoutMs) {
    return new Promise(resolve => {
      let err = '';
      let p;
      try { p = spawn(this.ffmpeg, [...this.prefix, ...args], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }); }
      catch (e) { resolve({ code: -1, err: e.message }); return; }
      p.stderr.on('data', d => { err += d; if (err.length > 4000) err = err.slice(-4000); });
      const t = setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, timeoutMs || 20000);
      p.on('error', e => { clearTimeout(t); resolve({ code: -1, err: e.message }); });
      p.on('exit', code => { clearTimeout(t); resolve({ code, err }); });
    });
  }

  // First hardware H.264 encoder that actually works on this PC, else libx264.
  async detectEncoder(force) {
    if (this.encoderCache && !force) return this.encoderCache;
    if (!this.available()) return { encoder: null, name: 'FFmpeg missing', tried: [] };
    const tried = [];
    for (const enc of HW_ENCODERS) {
      const r = await this.run(['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=black:s=1280x720:r=30:d=0.5',
        '-frames:v', '10', ...encoderArgs(enc, 30, 4), '-f', 'null', '-'], 15000);
      tried.push({ encoder: enc, ok: r.code === 0 });
      if (r.code === 0) { this.encoderCache = { encoder: enc, name: ENCODER_NAMES[enc], tried }; return this.encoderCache; }
    }
    this.encoderCache = { encoder: 'libx264', name: ENCODER_NAMES.libx264, tried };
    return this.encoderCache;
  }

  folderFor(d) { return path.join(this.rootDir, dayFolder(d || new Date())); }

  async diskInfo(opts) {
    const dir = this.folderFor();
    let probe = dir;
    while (!fs.existsSync(probe) && path.dirname(probe) !== probe) probe = path.dirname(probe);
    let free = null;
    try { const s = await fs.promises.statfs(probe); free = s.bavail * s.bsize; } catch { /* unknown */ }
    if (process.env.LW_FAKE_FREE_GB) free = +process.env.LW_FAKE_FREE_GB * 1024 ** 3;     // testing aid: pretend the drive is this full
    const perHour = this.bytesPerHour(opts || {});
    return { dir, free, perHour, hours: free != null && perHour ? free / perHour : null };
  }

  bytesPerHour(o) {
    const audio = 192000 / 8 * 3600;
    if (o.mode === 'audio') return audio;
    const files = o.mode === 'iso' ? 2 : 1;
    const video = (+o.mbps || 8) * 1e6 / 8 * 3600;
    // the MP4 remux briefly needs the same space again
    return (video + audio) * files * (o.remux ? 2 : 1);
  }

  sampleCpu() {
    const now = os.cpus();
    let idle = 0, total = 0;
    now.forEach((c, i) => {
      const p = this.cpuPrev[i] ? this.cpuPrev[i].times : { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 };
      const t = c.times;
      const dt = (t.user - p.user) + (t.nice - p.nice) + (t.sys - p.sys) + (t.idle - p.idle) + (t.irq - p.irq);
      total += dt; idle += t.idle - p.idle;
    });
    this.cpuPrev = now;
    this.cpu = total > 0 ? Math.round(100 * (1 - idle / total)) : 0;
    return this.cpu;
  }

  status() {
    return {
      state: this.state, mode: this.opts ? this.opts.mode : null, startedAt: this.startedAt || null,
      elapsed: this.startedAt && this.state === 'recording' ? (Date.now() - this.startedAt) / 1000 : 0,
      encoder: this.encoderName || null, error: this.error || null, message: this.message || null,
      dir: this.dir || null, files: this.lastFiles, cpu: this.cpu, free: this.free != null ? this.free : null,
      jobs: this.jobs.map(j => ({ kind: j.spec.kind, ...j.stats })),
      timeline: this.timelinePath || null
    };
  }

  emitStatus() { this.emit('status', this.status()); }

  // opts: {mode:'program'|'iso'|'audio', cameraId, cameraLabel, width, height, fps, mbps, split, splitMinutes,
  //        remux, deleteMkv, avOffsetMs, audio (bool: audio is being sent), isoSlides}
  async start(opts) {
    if (this.state === 'starting' || this.state === 'recording' || this.state === 'stopping') throw new Error('Already recording');
    if (!this.available()) throw new Error('FFmpeg is missing from this installation');
    this.opts = Object.assign({ mode: 'program', width: 1920, height: 1080, fps: 30, mbps: 8, split: true, splitMinutes: 30, remux: true }, opts);
    const o = this.opts;
    if (o.mode === 'audio' && !o.audio) throw new Error('Audio-only recording needs an audio input');
    const disk = await this.diskInfo(o);
    const need = o.mode === 'audio' ? MIN_FREE_BYTES.audio : MIN_FREE_BYTES.video;
    if (disk.free != null && disk.free < need) {
      throw new Error(`Not enough disk space: ${(disk.free / 1024 ** 3).toFixed(1)} GB free, at least ${(need / 1024 ** 3).toFixed(1)} GB needed`);
    }
    this.state = 'starting'; this.error = null; this.message = 'Starting…'; this.lastFiles = [];
    this.emitStatus();
    try {
      await this.startJobs(o, false);
    } catch (e) {
      await this.teardown();
      this.state = 'error'; this.error = e.message; this.message = null;
      this.emitStatus();
      throw e;
    }
    return this.status();
  }

  async startJobs(o, forceX264) {
    const enc = o.mode === 'audio' ? { encoder: null, name: 'MP3' } : (forceX264 ? { encoder: 'libx264', name: ENCODER_NAMES.libx264 } : await this.detectEncoder());
    this.encoderName = enc.name;
    const now = new Date();
    this.dir = this.folderFor(now);
    fs.mkdirSync(this.dir, { recursive: true });
    const base = path.join(this.dir, 'ScriptureFlow ' + timeStamp(now));
    this.base = base;
    this.timelinePath = base + ' timeline.json';
    this.startedWall = now;
    const splitSeconds = o.split ? Math.max(60, Math.round((+o.splitMinutes || 30) * 60)) : 0;
    this.splitSeconds = splitSeconds;

    // frame sources
    const srcOpts = { preload: this.preload, origin: this.origin, width: o.width, height: o.height, fps: o.fps, cameraId: o.cameraId, cameraLabel: o.cameraLabel, isoSlides: o.isoSlides };
    const roles = o.mode === 'program' ? ['program'] : o.mode === 'iso' ? ['camera', 'slides'] : [];
    this.sources = roles.map(r => new FrameSource(r, srcOpts));
    this.sources.forEach(s => { s.onFail = msg => this.fail(msg); if (this.lastState) s.send(this.lastState); });
    const timeout = (ms, what) => new Promise((_, rej) => setTimeout(() => rej(new Error(what)), ms));
    await Promise.race([Promise.all(this.sources.map(s => s.firstFrame)), timeout(15000, 'The recording page did not start')]);

    const names = { program: 'Program', camera: 'Camera ISO', slides: 'Slides ISO', audio: 'Audio' };
    const specs = o.mode === 'audio'
      ? [{ kind: 'audio', source: null }]
      : this.sources.map(s => ({ kind: s.role, source: s }));
    this.jobs = specs.map(sp => new FfmpegJob({
      kind: sp.kind, source: sp.source, audio: !!o.audio, ffmpeg: this.ffmpeg, prefix: this.prefix, fps: o.fps, width: o.width, height: o.height,
      encoder: enc.encoder, mbps: o.mbps, avOffsetMs: +o.avOffsetMs || 0, splitSeconds, outBase: `${base} ${names[sp.kind]}`
    }));
    for (const j of this.jobs) {
      await j.start();
      j.on('exit', job => { if (!job.stopping && this.state !== 'stopping') this.onJobDied(job); });
    }
    // all jobs are running once their inputs are open (audio flowing, or immediately without audio)
    await Promise.race([
      Promise.all(this.jobs.map(j => j.videoOpen ? null : new Promise(r => j.once('started', r)))),
      timeout(12000, o.audio ? 'No audio reached the recorder: check the audio input' : 'FFmpeg did not start'),
      new Promise((_, rej) => this.jobs.forEach(j => j.once('exit', jj => rej(new Error(jj.error || 'FFmpeg stopped')))))
    ]);
    this.startedAt = Date.now();
    this.events = [];
    this.captions = [];
    this.addEvent(this.lastState, true);
    // a hardware encoder that starts but can't take this format fails within a second or two
    this.state = 'settling';
    await new Promise(r => setTimeout(r, 1500));
    const dead = this.jobs.find(j => j.exited);
    if (dead) {
      if (enc.encoder && enc.encoder !== 'libx264' && !forceX264) {
        await this.teardown();
        for (const f of this.collectFiles()) { try { fs.unlinkSync(f); } catch { /* in use */ } }
        try { fs.unlinkSync(this.timelinePath); } catch { /* none */ }
        await new Promise(r => setTimeout(r, 1000));          // new file names (they include the time)
        this.encoderCache = { encoder: 'libx264', name: ENCODER_NAMES.libx264, tried: [] };
        return this.startJobs(o, true);
      }
      throw new Error(dead.error || 'FFmpeg stopped');
    }
    this.state = 'recording'; this.message = null;
    this.writeTimeline();
    this.statTimer = setInterval(() => this.tick(), 1000);
    this.emitStatus();
  }

  async tick() {
    this.sampleCpu();
    try { const s = await fs.promises.statfs(this.dir); this.free = s.bavail * s.bsize; } catch { /* ignore */ }
    if (this.state === 'recording' && this.free != null && this.free < STOP_FREE_BYTES) {
      this.message = null;
      await this.stop({ reason: 'The disk is almost full, so the recording was stopped.' });
      return;
    }
    this.emitStatus();
  }

  // Idle CPU reading for the UI.
  idleTick() { this.sampleCpu(); if (this.state !== 'recording') this.emitStatus(); }

  writeAudio(buf) {
    if (!this.jobs.length) return;
    const b = Buffer.from(buf);
    for (const j of this.jobs) j.writeAudio(b);
  }

  // Called whenever the live output changes (same state the projector gets).
  stateChanged(state) {
    this.lastState = state;
    for (const s of this.sources) s.send(state);
    if (this.state === 'recording' || this.state === 'settling') this.addEvent(state, false);
  }

  addEvent(state, force) {
    if (!this.startedAt) return;
    const t = +((Date.now() - this.startedAt) / 1000).toFixed(3);
    const d = describeState(state);
    const key = JSON.stringify(d);
    if (!force && key === this.lastEventKey) {
      // alerts are logged separately
    } else {
      this.lastEventKey = key;
      this.events.push(Object.assign({ t, time: new Date().toISOString() }, d));
    }
    const alert = state && state.alert && state.alert.text ? state.alert.text : null;
    if (alert && alert !== this.lastAlert) this.events.push({ t, time: new Date().toISOString(), type: 'alert', title: 'Alert', text: alert });
    this.lastAlert = alert;
    if (!force) this.writeTimeline();
  }

  timelineDoc(extra) {
    const splitS = this.splitSeconds || null;
    return Object.assign({
      app: 'ScriptureFlow ' + this.appVersion,
      title: this.opts.title || '',
      preacher: this.opts.preacher || '',
      schedule: this.opts.schedule || '',
      started: this.startedWall ? this.startedWall.toISOString() : null,
      mode: this.opts.mode,
      encoder: this.encoderName,
      fps: this.opts.mode === 'audio' ? undefined : this.opts.fps,
      resolution: this.opts.mode === 'audio' ? undefined : `${this.opts.width}x${this.opts.height}`,
      avOffsetMs: +this.opts.avOffsetMs || 0,
      splitSeconds: splitS,
      note: 't is seconds from the start of the recording. With split files, segment/segmentT give the file number and the time within that file.',
      events: this.events.map(e => {
        if (!splitS) return e;
        const seg = Math.floor(e.t / splitS);
        return Object.assign({}, e, { segment: seg + 1, segmentT: +(e.t - seg * splitS).toFixed(3) });
      }),
      // caption lines from the speech engine (t = start, d = duration, in seconds)
      transcript: this.captions || []
    }, extra || {});
  }

  writeTimeline(extra) {
    if (!this.timelinePath) return;
    try {
      const tmp = this.timelinePath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.timelineDoc(extra), null, 2));
      fs.renameSync(tmp, this.timelinePath);
    } catch { /* disk problem: the recording itself reports it */ }
  }

  // A finished line of speech from the control window (for the .srt and the archive transcript).
  addCaption(c) {
    if (!this.startedAt || !(this.state === 'recording' || this.state === 'settling')) return;
    const text = String(c && c.text || '').trim();
    if (!text) return;
    this.captions.push(Object.assign(captionTiming(Date.now(), this.startedAt, c), { text }));
    clearTimeout(this._capTimer);
    this._capTimer = setTimeout(() => this.writeTimeline(), 2000);   // don't rewrite the file for every line
  }

  // one .srt per media file (same name, so players pick it up)
  writeSrts(fileInfo) {
    const out = [];
    if (!this.captions || !this.captions.length) return out;
    const done = new Set();
    for (const fi of fileInfo) {
      const base = fi.file.replace(/\.(mkv|mp4|mp3)$/i, '');
      if (done.has(base)) continue;
      done.add(base);
      const text = srtFor(this.captions, fi.start, fi.end);
      if (!text) continue;
      const p = path.join(this.dir, base + '.srt');
      // UTF-8 with BOM and Windows line ends: what most players and editors expect
      try { fs.writeFileSync(p, '﻿' + text.replace(/\n/g, '\r\n')); out.push(p); } catch { /* disk */ }
    }
    return out;
  }

  onJobDied(job) {
    this.fail(`FFmpeg stopped (${job.spec.kind}): ${job.error || 'unknown error'}`);
  }

  // Something broke: stop every job, keep what was written, report.
  async fail(msg) {
    if (this.state === 'error' || this.state === 'idle') return;
    if (this.state === 'starting' || this.state === 'settling') return;   // start() reports it
    this.state = 'stopping';
    this.emitStatus();
    clearInterval(this.statTimer);
    await Promise.all(this.jobs.map(j => j.stop(5000)));
    const files = this.collectFiles();
    const duration = (Date.now() - this.startedAt) / 1000;
    const srts = this.writeSrts(files.map((f, i) => ({ file: path.basename(f), start: this.splitSeconds ? i * this.splitSeconds : 0, end: this.splitSeconds ? (i + 1) * this.splitSeconds : duration })));
    this.writeTimeline({ ended: new Date().toISOString(), duration, error: msg, files: files.map(f => path.basename(f)) });
    await this.teardown();
    this.lastFiles = files.concat(srts);
    this.emit('finished', { dir: this.dir, files: this.lastFiles.concat(this.timelinePath), timeline: this.timelinePath, error: msg });
    this.state = 'error'; this.error = msg; this.message = null; this.startedAt = null;
    this.emitStatus();
  }

  collectFiles() {
    if (!this.base) return [];
    const prefix = path.basename(this.base) + ' ';
    try {
      return fs.readdirSync(this.dir).filter(f => f.startsWith(prefix) && /\.(mkv|mp3|mp4)$/i.test(f)).map(f => path.join(this.dir, f)).sort();
    } catch { return []; }
  }

  async stop(o) {
    o = o || {};
    if (this.state !== 'recording' && this.state !== 'settling') return this.status();
    this.state = 'stopping'; this.message = 'Finishing files…';
    this.emitStatus();
    clearInterval(this.statTimer);
    const duration = (Date.now() - this.startedAt) / 1000;
    const jobs = this.jobs;
    await Promise.all(jobs.map(j => j.stop(15000)));
    const failed = jobs.find(j => j.error);
    const segLists = jobs.map(j => {
      if (!j.segmentList) return null;
      try { const l = parseSegmentList(fs.readFileSync(j.segmentList, 'utf8')); fs.unlinkSync(j.segmentList); return l; } catch { return null; }
    });
    await this.teardown();
    let files = this.collectFiles();
    // chapters + MP4 remux
    const fileInfo = [];
    for (const f of files) {
      const name = path.basename(f);
      let start = 0, end = duration;
      const seg = segLists.flat().find(s => s && path.basename(s.file) === name);
      if (seg) { start = seg.start; end = seg.end; } else {
        const m = / (\d{3})\.\w+$/.exec(name);
        if (m && this.splitSeconds) { start = (+m[1] - 1) * this.splitSeconds; end = Math.min(duration, start + this.splitSeconds); }
      }
      fileInfo.push({ file: name, start: +start.toFixed(3), end: +end.toFixed(3) });
    }
    if (this.opts.remux && !o.noRemux && this.opts.mode !== 'audio') {
      for (let i = 0; i < fileInfo.length; i++) {
        const fi = fileInfo[i];
        if (!/\.mkv$/i.test(fi.file)) continue;
        this.message = `Converting to MP4 (${i + 1}/${fileInfo.length})…`;
        this.emitStatus();
        const src = path.join(this.dir, fi.file);
        const dst = src.replace(/\.mkv$/i, '.mp4');
        const chapters = chaptersFor(this.events, fi.start, fi.end);
        const meta = path.join(os.tmpdir(), `liveword-meta-${process.pid}-${i}.txt`);
        const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', src];
        if (chapters.length) {
          fs.writeFileSync(meta, ffmetadata(fi.file.replace(/\.mkv$/i, ''), chapters));
          args.push('-i', meta, '-map_metadata', '1', '-map_chapters', '1');
        }
        args.push('-map', '0', '-c', 'copy', '-movflags', '+faststart', dst);
        const r = await this.run(args, 30 * 60 * 1000);
        try { fs.unlinkSync(meta); } catch { /* none */ }
        if (r.code === 0 && fs.existsSync(dst) && fs.statSync(dst).size > 0) {
          fi.mp4 = path.basename(dst);
          fi.chapters = chapters.length;
          if (this.opts.deleteMkv) { try { fs.unlinkSync(src); fi.mkvDeleted = true; } catch { /* in use */ } }
        } else {
          fi.remuxError = (r.err || '').trim().split('\n').pop() || 'remux failed';
          try { fs.unlinkSync(dst); } catch { /* none */ }
        }
      }
    }
    const srts = this.writeSrts(fileInfo);
    fileInfo.forEach(fi => { const b = fi.file.replace(/\.\w+$/, '') + '.srt'; if (srts.some(p => path.basename(p) === b)) fi.srt = b; });
    this.writeTimeline({ ended: new Date().toISOString(), duration: +duration.toFixed(3), files: fileInfo, error: failed ? failed.error : undefined });
    this.lastFiles = this.collectFiles().concat(srts, this.timelinePath);
    this.emit('finished', { dir: this.dir, files: this.lastFiles.slice(), timeline: this.timelinePath });
    this.startedAt = null;
    if (failed && !o.reason) { this.state = 'error'; this.error = `FFmpeg stopped (${failed.spec.kind}): ${failed.error}`; }
    else if (o.reason) { this.state = 'error'; this.error = o.reason; }
    else { this.state = 'idle'; this.error = null; }
    const remuxErr = fileInfo.find(f => f.remuxError);
    this.message = remuxErr ? `Saved, but MP4 conversion failed for ${remuxErr.file} (the MKV is kept)` : 'Saved';
    this.emitStatus();
    return this.status();
  }

  async teardown() {
    clearInterval(this.statTimer);
    for (const j of this.jobs) j.kill();
    this.jobs = [];
    for (const s of this.sources) s.destroy();
    this.sources = [];
  }

  // App is closing: finish files quickly, skip the MP4 conversion.
  async shutdown() {
    if (this.state === 'recording' || this.state === 'settling') await this.stop({ noRemux: true });
    await this.teardown();
  }
}

module.exports = { Recorder, FrameSource, FfmpegJob, buildArgs, srtFor, srtTime, captionTiming, encoderArgs, describeState, chaptersFor, ffmetadata, parseSegmentList, dayFolder, timeStamp, ENCODER_NAMES };
