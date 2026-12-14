// Runs whisper.cpp's whisper-server.exe in the background and transcribes audio phrases with it.
// The server keeps the model in memory, so each phrase only costs the inference time.
//
// Three builds of the engine, tried in this order:
//  - NVIDIA (CUDA): optional, downloaded on request from the official whisper.cpp release into the data
//    folder (it is ~1.2 GB unpacked, too big to ship with every copy). Fastest on NVIDIA cards.
//  - resources/whisper-gpu (Vulkan: AMD, NVIDIA and Intel/AMD built-in graphics,
//    see scripts/build-whisper-vulkan.cmd).
//  - resources/whisper (processor only).
// A build that can't start, or that finds no graphics card, is skipped for the rest of the session.
// The base.en model ships with the app; larger models are downloaded on request into the data folder.
const { spawn } = require('child_process');
const net = require('net');
const os = require('os');
const fs = require('fs');
const path = require('path');

// Executables and the engines that back them are per-platform: Windows ships whisper-server.exe with
// its DLLs; macOS/Linux ship whisper-server with its dylibs/.so. Only the suffix differs here.
const EXE = process.platform === 'win32' ? '.exe' : '';

const BOOKS = require('../shared/refparser.js').BOOKS;
// Priming Whisper with the book names greatly improves how it spells them.
// the version names help it write "NIV" rather than "and I V" when the preacher asks for a translation
// No example reference at the end: larger models then leave out a verse they think was already said
// ("John chapter three verse sixteen" came out as "John 3.").
const BASE_PROMPT = 'A sermon with Bible readings from ' + BOOKS.join(', ') + ' in the KJV, NKJV, NIV, ESV, NLT and AMP.';

const HF = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/';
// The official CUDA 12.4 build (needs an NVIDIA driver from 2023 or later). Only the server and the
// libraries it loads are fetched from the ZIP.
const CUDA = {
  url: 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-win-cuda-12.4.0-x64.zip',
  want: /^Release\/(whisper-server\.exe|whisper\.dll|ggml\.dll|ggml-base\.dll|ggml-cpu-[\w]+\.dll|ggml-cuda\.dll|cublas64_12\.dll|cublasLt64_12\.dll|cudart64_12\.dll)$/,
  mb: 710
};
const { installFromRemoteZip } = require('./zipremote');
// id -> model file. Sizes in MB. 'gpu' marks models that are only quick enough on a graphics card.
const MODELS = [
  { id: 'base.en', file: 'ggml-base.en.bin', mb: 142, builtin: true, label: 'Base (fast, built in)' },
  { id: 'small.en', file: 'ggml-small.en-q5_1.bin', mb: 181, label: 'Small (more accurate)' },
  { id: 'medium.en', file: 'ggml-medium.en-q5_0.bin', mb: 514, gpu: true, label: 'Medium (accurate, needs a graphics card)' },
  { id: 'large-v3-turbo', file: 'ggml-large-v3-turbo-q5_0.bin', mb: 547, gpu: true, label: 'Large v3 Turbo (most accurate, needs a graphics card)' }
];

// Windows crash codes a whisper-server can end with, in words
function exitReason(code) {
  const u = (Number(code) >>> 0);
  if (u === 0xC000001D) return 'the processor lacks an instruction this engine uses';
  if (u === 0xC0000135 || u === 0xC0000139) return 'a file the engine needs is missing (DLL not found)';
  if (u === 0xC0000005) return 'the engine crashed (access violation, often the graphics driver)';
  if (u === 0xC0000409) return 'the engine stopped itself on an internal error';
  if (u === 0xC0000017) return 'not enough memory';
  return !code ? '' : 'exit code 0x' + u.toString(16).toUpperCase();
}

class WhisperService {
  constructor(resDir, modelsDir, enginesDir, logFile) {
    this.logFile = logFile || null;   // the last engine start's output, for help with problems
    this.resDir = resDir;
    this.modelsDir = modelsDir || path.join(resDir, 'models');
    this.cpuExe = path.join(resDir, 'whisper', 'whisper-server' + EXE);
    this.gpuExe = path.join(resDir, 'whisper-gpu', 'whisper-server' + EXE);
    this.cudaDir = path.join(enginesDir || path.join(this.modelsDir, '..', 'engines'), 'whisper-cuda');
    this.cudaExe = path.join(this.cudaDir, 'whisper-server' + EXE);
    this.cudaDownload = null;   // fraction while the NVIDIA engine downloads
    this.device = 'auto';   // 'auto' | 'gpu' | 'cpu'
    this.modelId = 'base.en';
    this.proc = null;
    this.port = null;
    this.ready = null;      // promise while starting / running
    this.log = [];
    this.running = null;    // {gpu: bool, gpuName, model} of the running engine
    this.downloads = new Map();
  }

  modelPath(id) {
    const m = MODELS.find(x => x.id === id) || MODELS[0];
    if (m.builtin) return path.join(this.resDir, 'models', m.file);
    return path.join(this.modelsDir, m.file);
  }
  get model() {
    const p = this.modelPath(this.modelId);
    return fs.existsSync(p) ? p : this.modelPath('base.en');   // a model not downloaded yet: the built-in one
  }
  // The engine build to start now: {kind: 'cuda'|'vulkan'|'cpu', exe}, or null when none is left.
  build() {
    if (this.device !== 'cpu') {
      if (!this.cudaFailed && fs.existsSync(this.cudaExe)) return { kind: 'cuda', exe: this.cudaExe };
      if (!this.gpuFailed && fs.existsSync(this.gpuExe)) return { kind: 'vulkan', exe: this.gpuExe };
      // also with 'gpu': listening on the processor beats not listening at all (the settings warn)
    }
    return fs.existsSync(this.cpuExe) ? { kind: 'cpu', exe: this.cpuExe } : null;
  }
  get exe() { const b = this.build(); return b ? b.exe : this.cpuExe; }
  useGpu() { const b = this.build(); return !!b && b.kind !== 'cpu'; }
  get available() { return [this.cpuExe, this.gpuExe, this.cudaExe].some(f => fs.existsSync(f)) && fs.existsSync(this.model); }

  // settings: {device, model}. A change restarts the engine at the next phrase.
  configure(o) {
    o = o || {};
    const device = ['auto', 'gpu', 'cpu'].includes(o.device) ? o.device : this.device;
    const model = MODELS.some(m => m.id === o.model) ? o.model : this.modelId;
    if (device !== this.device) { this.gpuFailed = this.cudaFailed = false; this.gpuError = ''; }
    if (device === this.device && model === this.modelId) return this.info();
    this.device = device; this.modelId = model;
    const wasRunning = !!this.proc;
    this.stop();
    if (wasRunning) this.start().catch(() => {});
    return this.info();
  }

  info() {
    return {
      device: this.device, model: this.modelId, gpuBuild: fs.existsSync(this.gpuExe), gpuFailed: !!this.gpuFailed,
      gpuError: this.gpuError || '', logFile: this.logFile || '',
      cuda: { installed: fs.existsSync(this.cudaExe), failed: !!this.cudaFailed, downloading: this.cudaDownload, mb: CUDA.mb },
      running: this.running,
      models: MODELS.map(m => ({ id: m.id, label: m.label, mb: m.mb, gpu: !!m.gpu, builtin: !!m.builtin,
        installed: fs.existsSync(this.modelPath(m.id)), downloading: this.downloads.has(m.id) ? this.downloads.get(m.id) : null }))
    };
  }

  // Download a model into the data folder. onProgress(fraction).
  async download(id, fetchImpl, onProgress) {
    const m = MODELS.find(x => x.id === id);
    if (!m || m.builtin) throw new Error('Unknown model');
    const dest = this.modelPath(id);
    if (fs.existsSync(dest)) return true;
    if (this.downloads.has(id)) throw new Error('Already downloading');
    this.downloads.set(id, 0);
    const tmp = dest + '.part';
    try {
      fs.mkdirSync(this.modelsDir, { recursive: true });
      const r = await fetchImpl(HF + m.file);
      if (!r.ok) throw new Error('Download failed (HTTP ' + r.status + ')');
      const total = +r.headers.get('content-length') || m.mb * 1048576;
      const out = fs.createWriteStream(tmp);
      let got = 0, last = 0;
      const reader = r.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        got += value.length;
        if (!out.write(Buffer.from(value))) await new Promise(res => out.once('drain', res));
        const f = Math.min(1, got / total);
        this.downloads.set(id, f);
        if (f - last >= 0.01) { last = f; onProgress && onProgress(id, f); }
      }
      await new Promise((res, rej) => out.end(err => err ? rej(err) : res()));
      if (got < m.mb * 1048576 * 0.9) throw new Error('Download incomplete');
      fs.renameSync(tmp, dest);
      onProgress && onProgress(id, 1);
      // the engine was waiting on the built-in model for this one: switch now
      if (this.modelId === id && this.proc) { this.stop(); this.start().catch(() => {}); }
      return true;
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch { /* none */ }
      throw e;
    } finally { this.downloads.delete(id); }
  }

  // Download the NVIDIA (CUDA) engine into the data folder. onProgress(fraction).
  async downloadCuda(fetchImpl, onProgress) {
    // The official CUDA engine is a Windows x64 build; there is no such download for macOS/Linux.
    if (process.platform !== 'win32') throw new Error('The NVIDIA engine is only available on Windows');
    if (fs.existsSync(this.cudaExe)) return true;
    if (this.cudaDownload != null) throw new Error('Already downloading');
    this.cudaDownload = 0;
    try {
      fs.mkdirSync(path.dirname(this.cudaDir), { recursive: true });
      await installFromRemoteZip(fetchImpl, CUDA.url, CUDA.want, this.cudaDir, (f) => { this.cudaDownload = f; onProgress && onProgress(f); });
      if (!fs.existsSync(this.cudaExe)) throw new Error('The NVIDIA engine download is incomplete');
      this.cudaFailed = false;
      // switch a running engine over at once
      if (this.proc && this.device !== 'cpu') { this.stop(); this.start().catch(() => {}); }
      return true;
    } finally { this.cudaDownload = null; }
  }

  removeCuda() {
    if (this.running && this.running.backend === 'CUDA') this.stop();
    fs.rmSync(this.cudaDir, { recursive: true, force: true });
    this.cudaFailed = false;
    return true;
  }

  removeModel(id) {
    const m = MODELS.find(x => x.id === id);
    if (!m || m.builtin) return false;
    if (this.modelId === id) { this.stop(); }
    try { fs.unlinkSync(this.modelPath(id)); } catch { /* gone */ }
    return true;
  }

  freePort() {
    return new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
      srv.on('error', reject);
    });
  }

  start() {
    if (this.ready) return this.ready;
    if (!this.available) return Promise.reject(new Error('Whisper engine files are missing'));
    // Try the builds in order; one that can't start or finds no graphics card (old driver, no NVIDIA
    // card, no Vulkan) is marked failed and the next one is tried.
    this.ready = (async () => {
      let err;
      for (let b = this.build(); b; b = this.build()) {
        try { return await this.launch(b); }
        catch (e) {
          err = e;
          if (b.kind === 'cuda') this.cudaFailed = true;
          else if (b.kind === 'vulkan') { this.gpuFailed = true; this.gpuError = e.reason || e.message; }
          else break;
        }
      }
      throw err || new Error('No graphics card engine works here: choose “Automatic” or “Processor only”');
    })();
    this.ready.catch(() => { this.ready = null; });
    return this.ready;
  }

  launch(b) {
    b = b || this.build() || { kind: 'cpu', exe: this.cpuExe };
    return (async () => {
      this.port = await this.freePort();
      const threads = Math.max(2, Math.min(8, Math.floor(os.cpus().length / 2)));
      this.log = [];
      const exe = b.exe, model = this.model, gpu = b.kind !== 'cpu';
      this.running = null;
      this.proc = spawn(exe, [
        '-m', model, '--host', '127.0.0.1', '--port', String(this.port),
        '-t', String(threads), '-l', 'en', '-nt', '--prompt', BASE_PROMPT
      ], { cwd: path.dirname(exe), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      const keep = (d) => { this.log.push(String(d)); if (this.log.length > 50) this.log.shift(); };
      this.proc.stdout.on('data', keep);
      this.proc.stderr.on('data', keep);
      const proc = this.proc;
      let exited = false, exitCode = null;
      const saveLog = (note) => {
        if (!this.logFile) return;
        try {
          fs.mkdirSync(path.dirname(this.logFile), { recursive: true });
          fs.writeFileSync(this.logFile, `${new Date().toISOString()} ${b.kind} engine ${exe}\nmodel ${model}\nprocessor ${(os.cpus()[0] || {}).model || '?'}\n${note}\n\n${this.log.join('')}`);
        } catch { /* nowhere to write */ }
      };
      proc.on('exit', (code) => {
        exited = true; exitCode = code;
        if (this.proc === proc) { this.proc = null; this.ready = null; }
        saveLog('ended: ' + (exitReason(code) || 'normally'));
      });
      // wait until the HTTP server answers
      const t0 = Date.now();
      while (Date.now() - t0 < 60000) {
        if (exited) {
          const why = exitReason(exitCode);
          const e = new Error(`The ${b.kind === 'cpu' ? 'processor' : b.kind === 'cuda' ? 'NVIDIA' : 'graphics card'} speech engine stopped${why ? ': ' + why : ''}.` +
            (this.logFile ? ' Details: ' + this.logFile : ''));
          e.reason = why || 'it stopped while starting';
          throw e;
        }
        try {
          const r = await fetch(`http://127.0.0.1:${this.port}/`);
          if (r.ok) {
            // which graphics chip it uses ("ggml_vulkan: 0 = AMD Radeon RX 570 Series (...)",
            // "Device 0: NVIDIA GeForce RTX 2060, compute capability 7.5"); none: the processor
            const txt = this.log.join('');
            let name = b.kind === 'cuda' ? (/Device \d+: ([^,\n]+), compute capability/.exec(txt) || [])[1]
              : (/ggml_vulkan: \d+ = ([^\n|]+)/.exec(txt) || [])[1];
            if (name) name = name.replace(/\((TM|R)\)/gi, '').replace(/\s*\([^)]*driver[^)]*\)/i, '').replace(/\s+/g, ' ').trim();
            const onGpu = gpu && !!name;
            // a graphics build that found no card would quietly run on the processor: try the next build
            if (b.kind === 'cuda' && !onGpu) { this.stop(); throw new Error('No NVIDIA graphics card found'); }
            saveLog('running' + (onGpu ? ' on ' + name : ' on the processor'));
            this.running = { gpu: onGpu, gpuName: onGpu ? name : '', backend: onGpu ? (b.kind === 'cuda' ? 'CUDA' : 'Vulkan') : '',
              model: path.basename(model), modelId: MODELS.find(m => path.basename(model) === m.file)?.id || 'base.en' };
            return true;
          }
        } catch { /* not up yet */ }
        await new Promise(r => setTimeout(r, 200));
      }
      this.stop();
      throw new Error('Whisper engine did not start in time');
    })();
  }

  stop() {
    if (this.proc) { try { this.proc.kill(); } catch { } }
    this.proc = null;
    this.ready = null;
    this.running = null;
  }

  // pcm: Int16Array samples at 16 kHz mono. Returns the transcribed text.
  async transcribe(pcm, prompt) {
    await this.start();
    const wav = toWav(pcm, 16000);
    const form = new FormData();
    form.append('file', new Blob([wav], { type: 'audio/wav' }), 'phrase.wav');
    form.append('response_format', 'json');
    form.append('temperature', '0');
    // The caller (renderer) builds the full prompt when a speaker profile is active: a profile prompt
    // plus rolling context, already budgeted. With no profile, fall back to the generic base prompt.
    form.append('prompt', prompt || BASE_PROMPT);
    const r = await fetch(`http://127.0.0.1:${this.port}/inference`, { method: 'POST', body: form });
    if (!r.ok) throw new Error('Whisper HTTP ' + r.status);
    const j = await r.json();
    if (j.error) throw new Error(j.error);
    return cleanText(j.text || '');
  }
}

// Remove non-speech annotations and prompt echoes that Whisper sometimes produces.
function cleanText(text) {
  text = text.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, ' ').replace(/\s+/g, ' ').trim();
  // On silence Whisper may repeat the prompt (a list of book names); drop that.
  const bookHits = BOOKS.filter(b => text.includes(b)).length;
  if (bookHits >= 6) return '';
  if (/^(thank you|thanks for watching|you|bye)[.!]?$/i.test(text)) return '';
  return text;
}

function toWav(pcm, rate) {
  const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

module.exports = { WhisperService, cleanText, MODELS, CUDA, exitReason };
