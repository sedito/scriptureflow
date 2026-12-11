// Runs whisper.cpp's whisper-server.exe in the background and transcribes audio phrases with it.
// The server keeps the model in memory, so each phrase only costs the inference time.
const { spawn } = require('child_process');
const net = require('net');
const os = require('os');
const fs = require('fs');
const path = require('path');

const BOOKS = require('../shared/refparser.js').BOOKS;
// Priming Whisper with the book names greatly improves how it spells them.
// the version names help it write "NIV" rather than "and I V" when the preacher asks for a translation
const BASE_PROMPT = 'A sermon with Bible readings from ' + BOOKS.join(', ') + ' in the KJV, NKJV, NIV, ESV, NLT and AMP. John 3:16.';

class WhisperService {
  constructor(resDir) {
    this.exe = path.join(resDir, 'whisper', 'whisper-server.exe');
    this.model = path.join(resDir, 'models', 'ggml-base.en.bin');
    this.proc = null;
    this.port = null;
    this.ready = null;      // promise while starting / running
    this.log = [];
  }

  get available() { return fs.existsSync(this.exe) && fs.existsSync(this.model); }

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
    this.ready = (async () => {
      this.port = await this.freePort();
      const threads = Math.max(2, Math.min(8, Math.floor(os.cpus().length / 2)));
      this.log = [];
      this.proc = spawn(this.exe, [
        '-m', this.model, '--host', '127.0.0.1', '--port', String(this.port),
        '-t', String(threads), '-l', 'en', '-nt', '--prompt', BASE_PROMPT
      ], { cwd: path.dirname(this.exe), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      const keep = (d) => { this.log.push(String(d)); if (this.log.length > 50) this.log.shift(); };
      this.proc.stdout.on('data', keep);
      this.proc.stderr.on('data', keep);
      const proc = this.proc;
      let exited = false;
      proc.on('exit', () => { exited = true; if (this.proc === proc) { this.proc = null; this.ready = null; } });
      // wait until the HTTP server answers
      const t0 = Date.now();
      while (Date.now() - t0 < 60000) {
        if (exited) throw new Error('Whisper engine stopped: ' + this.log.join('').slice(-300));
        try {
          const r = await fetch(`http://127.0.0.1:${this.port}/`);
          if (r.ok) return true;
        } catch { /* not up yet */ }
        await new Promise(r => setTimeout(r, 200));
      }
      this.stop();
      throw new Error('Whisper engine did not start in time');
    })();
    this.ready.catch(() => { this.ready = null; });
    return this.ready;
  }

  stop() {
    if (this.proc) { try { this.proc.kill(); } catch { } }
    this.proc = null;
    this.ready = null;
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

module.exports = { WhisperService, cleanText };
