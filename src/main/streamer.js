// ScriptureFlow live streaming (main process): sends the Program picture (camera + lower third,
// plus live captions) and the mixer audio over RTMP/RTMPS with a separate FFmpeg process.
// It runs independently of recording: each has its own hidden page and FFmpeg, so a network
// problem on the stream never touches the recording, and the other way round.
const { safeStorage } = require('electron');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const { FrameSource, FfmpegJob } = require('./recorder');

const SERVICES = {
  youtube: { name: 'YouTube', server: 'rtmp://a.rtmp.youtube.com/live2' },
  facebook: { name: 'Facebook', server: 'rtmps://live-api-s.facebook.com:443/rtmp' },
  restream: { name: 'Restream', server: 'rtmp://live.restream.io/live' },
  custom: { name: 'Custom server', server: '' }
};
const RETRY_DELAYS = [2, 4, 8, 15, 30];          // seconds between reconnect attempts

// Health from the last few seconds of FFmpeg progress.
// samples: [{at (ms), bytes, frames, drop}], target kbps, speed
function healthOf(samples, targetKbps, speed, sinceMs) {
  if (samples.length < 2) return { kbps: 0, fps: 0, dropped: 0, level: 'starting' };
  const a = samples[0], b = samples[samples.length - 1];
  const dt = (b.at - a.at) / 1000 || 1;
  const kbps = Math.round((b.bytes - a.bytes) * 8 / 1000 / dt);
  const fps = +((b.frames - a.frames) / dt).toFixed(1);
  const newDrops = b.drop - a.drop;
  // The input runs in real time, so when the upload can't keep up FFmpeg falls behind: speed
  // drops below 1x. The bitrate alone says little: a still slide needs far less than the target.
  let level = 'good';
  const warm = sinceMs > 8000;                    // the first seconds are always uneven
  if (warm && (speed < 0.9 || newDrops > 5)) level = 'bad';
  else if (warm && (speed < 0.97 || newDrops > 0)) level = 'warn';
  return { kbps, fps, dropped: b.drop, level };
}

// FFmpeg's network errors in words a volunteer can act on.
function friendlyError(raw) {
  const s = String(raw || '');
  if (/-10061|refused/i.test(s)) return 'The server refused the connection. Check the server address.';
  if (/-11001|resolve|getaddrinfo|No such host/i.test(s)) return 'The server could not be found. Check the internet connection and the server address.';
  if (/-10060|-138\b|timed? ?out/i.test(s)) return 'The server did not answer. Check the internet connection.';
  if (/Server returned 4\d\d|Unauthorized|Forbidden|NetStream\.Publish\.(BadName|Denied)/i.test(s)) return 'The server rejected the stream. Check the stream key.';
  if (/-10054|-10053|-32\b|Broken pipe|reset|End of file|connection closed/i.test(s)) return 'The connection to the server was lost.';
  if (/-10051|-10065|unreachable/i.test(s)) return 'No network connection.';
  const last = s.split(' | ').pop().replace(/^\[[^\]]*\]\s*/, '');
  return last.length > 160 ? last.slice(0, 157) + '…' : last;
}

function streamUrl(server, key) {
  const s = String(server || '').trim();
  if (!/^rtmps?:\/\/[^\s/]+/i.test(s)) throw new Error('The server must start with rtmp:// or rtmps://');
  const k = String(key || '').trim();
  return k ? s.replace(/\/+$/, '') + '/' + k : s;
}

// Hide the stream key in anything shown or logged.
function redact(text, key) {
  let t = String(text || '');
  if (key) t = t.split(key).join('••••');
  return t.replace(/(rtmps?:\/\/[^\s'"]+\/)([^\s/'"]{6,})/gi, '$1••••');
}

class Streamer extends EventEmitter {
  constructor(opts) {
    super();
    this.recorder = opts.recorder;
    this.preload = opts.preload;
    this.origin = opts.origin;
    this.keyFile = opts.keyFile;
    this.state = 'idle';
    this.source = null;
    this.job = null;
    this.lastState = null;
    this.samples = [];
    this.captionStyle = null;
  }

  // ---- stream keys, encrypted with Windows DPAPI; never sent back to the page
  readKeys() { try { return JSON.parse(fs.readFileSync(this.keyFile, 'utf8')); } catch { return {}; } }
  hasKeys() { const k = this.readKeys(); return Object.fromEntries(Object.keys(k).map(id => [id, true])); }
  setKey(id, key) {
    const keys = this.readKeys();
    key = String(key || '').trim();
    if (!key) delete keys[id];
    else {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure storage is not available on this computer');
      keys[id] = safeStorage.encryptString(key).toString('base64');
    }
    fs.mkdirSync(path.dirname(this.keyFile), { recursive: true });
    fs.writeFileSync(this.keyFile, JSON.stringify(keys));
    return !!key;
  }
  getKey(id) {
    const k = this.readKeys()[id];
    return k ? safeStorage.decryptString(Buffer.from(k, 'base64')) : '';
  }

  status() {
    const j = this.job;
    const h = healthOf(this.samples, this.opts ? this.opts.kbps : 0, j ? j.stats.speed : 0, this.liveSince ? Date.now() - this.liveSince : 0);
    return {
      state: this.state, destination: this.opts ? this.opts.destName : null,
      since: this.since || null, liveSince: this.liveSince || null, attempts: this.attempts || 0,
      retryIn: this.retryAt ? Math.max(0, Math.round((this.retryAt - Date.now()) / 1000)) : null,
      encoder: this.encoderName || null, error: this.error || null, detail: this.detail || null,
      health: Object.assign(h, { speed: j ? j.stats.speed : 0, skipped: j ? j.stats.skipped : 0, targetKbps: this.opts ? this.opts.kbps : 0 })
    };
  }
  emitStatus() { this.emit('status', this.status()); }

  // opts: {destId, destName, server, width, height, fps, kbps, audioKbps, audio, cameraId, cameraLabel, captions}
  async start(opts) {
    if (this.state !== 'idle' && this.state !== 'error') throw new Error('Already streaming');
    if (!this.recorder.available()) throw new Error('FFmpeg is missing from this installation');
    const key = this.getKey(opts.destId);
    const url = streamUrl(opts.server, key);
    if (!key && opts.needsKey !== false) throw new Error('No stream key saved for ' + (opts.destName || 'this destination'));
    this.opts = Object.assign({ width: 1280, height: 720, fps: 30, kbps: 4500, audioKbps: 160 }, opts);
    this.key = key; this.url = url;
    this.error = null; this.detail = null; this.attempts = 0; this.since = Date.now(); this.liveSince = null; this.userStopped = false;
    this.captionStyle = opts.captions || this.captionStyle;
    this.state = 'connecting'; this.emitStatus();
    try {
      const enc = await this.recorder.detectEncoder();
      this.encoder = enc.encoder; this.encoderName = enc.name;
      this.source = new FrameSource('stream', {
        preload: this.preload, origin: this.origin, width: this.opts.width, height: this.opts.height, fps: this.opts.fps,
        cameraId: opts.cameraId, cameraLabel: opts.cameraLabel
      });
      this.source.onFail = msg => this.fatal(msg);
      if (this.lastState) this.source.send(this.lastState);
      this.source.win.webContents.once('did-finish-load', () => this.sendCaptionStyle());
      await Promise.race([this.source.firstFrame, new Promise((_, rej) => setTimeout(() => rej(new Error('The stream page did not start')), 15000))]);
      await this.spawn();
    } catch (e) {
      this.cleanup();
      this.state = 'error'; this.error = redact(e.message, key);
      this.emitStatus();
      throw new Error(this.error);
    }
    this.timer = setInterval(() => this.tick(), 1000);
    return this.status();
  }

  async spawn() {
    const o = this.opts;
    const job = new FfmpegJob({
      kind: 'stream', source: this.source, audio: !!o.audio, silentAudio: !o.audio, ffmpeg: this.recorder.ffmpeg, prefix: this.recorder.prefix,
      fps: o.fps, width: o.width, height: o.height, encoder: this.encoder, mbps: o.kbps / 1000, audioKbps: o.audioKbps,
      avOffsetMs: +o.avOffsetMs || 0, rtmpUrl: this.url
    });
    this.job = job;
    this.samples = [];
    job.on('progress', st => {
      this.samples.push({ at: Date.now(), bytes: st.size, frames: Math.round(st.outTime * o.fps), drop: st.drop + st.skipped });
      while (this.samples.length > 6) this.samples.shift();
      if (st.size > 0 && st.outTime > 0.5 && this.state !== 'live') {
        this.state = 'live'; this.liveSince = this.liveSince || Date.now(); this.attempts = 0; this.error = null;
        this.emitStatus();
      }
    });
    job.on('exit', j => this.onExit(j));
    await job.start();
  }

  onExit(job) {
    if (job !== this.job) return;
    if (this.userStopped) return;
    this.detail = redact(job.error || '', this.key);
    const msg = friendlyError(this.detail || 'connection closed');
    const wasLive = !!this.liveSince;
    this.job = null;
    if (!wasLive && this.attempts === 0) {
      // never connected: most likely a wrong key or server, or no internet. Say so; don't loop.
      this.fatal('Could not connect: ' + msg);
      return;
    }
    // dropped mid-service: keep the page running and reconnect with growing pauses
    const delay = RETRY_DELAYS[Math.min(this.attempts, RETRY_DELAYS.length - 1)];
    this.attempts++;
    this.state = 'reconnecting'; this.error = msg; this.retryAt = Date.now() + delay * 1000;
    this.emitStatus();
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(async () => {
      this.retryAt = null;
      if (this.userStopped || !this.source) return;
      try { await this.spawn(); this.emitStatus(); } catch (e) { this.onExit({ error: e.message }); }
    }, delay * 1000);
  }

  tick() { if (this.state !== 'idle') this.emitStatus(); }

  fatal(msg) {
    if (this.state === 'idle') return;
    this.userStopped = true;
    if (this.job) this.job.kill();
    this.cleanup();
    this.state = 'error'; this.error = redact(msg, this.key);
    this.emitStatus();
  }

  cleanup() {
    clearInterval(this.timer); clearTimeout(this.retryTimer);
    this.retryAt = null;
    if (this.source) { this.source.destroy(); this.source = null; }
    this.job = null;
  }

  async stop() {
    if (this.state === 'idle') return this.status();
    this.userStopped = true;
    this.state = 'stopping'; this.emitStatus();
    clearTimeout(this.retryTimer);
    if (this.job) await this.job.stop(8000);
    this.cleanup();
    this.state = 'idle'; this.error = null; this.liveSince = null; this.since = null; this.samples = [];
    this.emitStatus();
    return this.status();
  }

  writeAudio(buf) { if (this.job) this.job.writeAudio(buf); }

  stateChanged(state) {
    this.lastState = state;
    if (this.source) this.source.send(state);
  }

  // captions: {text} lines from the speech engine; style: {enabled, position, fontSize, lines}
  caption(c) {
    if (this.source && this.source.win && !this.source.win.isDestroyed()) this.source.win.webContents.send('captions:line', c);
  }
  setCaptionStyle(style) { this.captionStyle = style; this.sendCaptionStyle(); }
  sendCaptionStyle() {
    if (this.source && this.source.win && !this.source.win.isDestroyed() && this.captionStyle) {
      this.source.win.webContents.send('captions:style', this.captionStyle);
    }
  }

  async shutdown() { if (this.state !== 'idle') await this.stop(); }
}

module.exports = { Streamer, SERVICES, healthOf, streamUrl, redact, friendlyError };
