// Deepgram live speech-to-text (cloud, optional). The renderer sends 16 kHz mono PCM; this streams it
// to Deepgram over a WebSocket and sends the transcripts back.
//
// The API key stays in the main process: it is stored encrypted with safeStorage in the data folder
// (deepgram.key) and is never logged, never sent to the renderer and never written anywhere else.
// Audio is only sent while Verse Detection is listening with the Deepgram engine chosen.
'use strict';
const fs = require('fs');
const path = require('path');
const { BOOKS } = require('../shared/refparser.js');

const LISTEN_URL = 'wss://api.deepgram.com/v1/listen';
const MODEL = 'nova-3';
const RATE = 16000;

// Keyterm prompting: Deepgram spells these as given. The Bible books (with the spoken forms of the
// numbered ones) and the words around a reference.
function keyterms(extra) {
  const spoken = { '1': 'First', '2': 'Second', '3': 'Third' };
  const books = BOOKS.map(b => b.replace(/^([123]) /, (_m, n) => spoken[n] + ' '));
  return [...new Set(books.concat(['chapter', 'verse', 'verses'], extra || []))].slice(0, 100);
}

function listenUrl(extra) {
  const q = new URLSearchParams({
    model: MODEL, language: 'en', encoding: 'linear16', sample_rate: String(RATE), channels: '1',
    interim_results: 'true', smart_format: 'true', endpointing: '400', utterance_end_ms: '1200'
  });
  for (const k of keyterms(extra)) q.append('keyterm', k);
  return LISTEN_URL + '?' + q.toString();
}

class DeepgramService {
  // o: {dataDir, safeStorage, send(channel, data), WebSocketImpl?, fetch?}
  constructor(o) {
    this.o = o;
    this.keyFile = path.join(o.dataDir, 'deepgram.key');
    this.usageFile = path.join(o.dataDir, 'deepgram-usage.json');
    this.ws = null;
    this.keepAlive = null;
    this.sentBytes = 0;
  }

  key() {
    if (!fs.existsSync(this.keyFile)) return '';
    try { return this.o.safeStorage.decryptString(fs.readFileSync(this.keyFile)); } catch { return ''; }
  }
  hasKey() { return !!this.key(); }

  setKey(key) {
    key = String(key || '').trim();
    if (!key) { try { fs.unlinkSync(this.keyFile); } catch { /* none */ } return this.info(); }
    if (!this.o.safeStorage.isEncryptionAvailable()) throw new Error('Secure storage is not available on this computer');
    fs.mkdirSync(path.dirname(this.keyFile), { recursive: true });
    fs.writeFileSync(this.keyFile, this.o.safeStorage.encryptString(key));
    return this.info();
  }

  // Check a key (the given one, or the saved one) against Deepgram. Returns {ok, message}.
  async test(key) {
    key = String(key || '').trim() || this.key();
    if (!key) return { ok: false, message: 'No Deepgram API key saved' };
    try {
      const r = await (this.o.fetch || fetch)('https://api.deepgram.com/v1/projects', { headers: { Authorization: 'Token ' + key } });
      if (r.ok) return { ok: true, message: 'The key works' };
      if (r.status === 401 || r.status === 403) return { ok: false, message: 'Deepgram refused this key' };
      return { ok: false, message: 'Deepgram answered HTTP ' + r.status };
    } catch (e) { return { ok: false, message: 'Could not reach Deepgram (' + (e.cause && e.cause.code || e.message) + ')' }; }
  }

  usage() {
    let u = {};
    try { u = JSON.parse(fs.readFileSync(this.usageFile, 'utf8')); } catch { /* none yet */ }
    return u;
  }
  addUsage(seconds) {
    if (!seconds) return;
    const u = this.usage(), m = new Date().toISOString().slice(0, 7);
    u[m] = Math.round(((u[m] || 0) + seconds) * 10) / 10;
    for (const k of Object.keys(u).sort().slice(0, -12)) delete u[k];
    try { fs.writeFileSync(this.usageFile, JSON.stringify(u)); } catch { /* read-only */ }
  }

  info() {
    const m = new Date().toISOString().slice(0, 7);
    return { keySaved: fs.existsSync(this.keyFile), connected: !!(this.ws && this.ws.readyState === 1), model: MODEL,
      monthSeconds: Math.round((this.usage()[m] || 0) + this.sentBytes / 2 / RATE) };
  }

  // Open the stream. Resolves when Deepgram has accepted it; rejects with a readable message.
  start(o) {
    this.stop();
    const key = this.key();
    if (!key) return Promise.reject(new Error('No Deepgram API key saved (Verse Detection → Deepgram key)'));
    const WS = this.o.WebSocketImpl || WebSocket;
    return new Promise((resolve, reject) => {
      let opened = false;
      const ws = new WS(listenUrl(o && o.keyterms), ['token', key]);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      this.sentBytes = 0;
      const timer = setTimeout(() => { if (!opened) { try { ws.close(); } catch { } reject(new Error('Deepgram did not answer in time')); } }, 10000);
      ws.onopen = () => {
        opened = true; clearTimeout(timer);
        // without audio Deepgram closes the stream after ~10 s: keep it open while nobody speaks
        this.keepAlive = setInterval(() => { if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'KeepAlive' })); }, 5000);
        resolve(true);
      };
      ws.onmessage = (ev) => {
        let m;
        try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8')); } catch { return; }
        if (m.type === 'Results') {
          const alt = m.channel && m.channel.alternatives && m.channel.alternatives[0];
          this.o.send('deepgram:event', { type: 'result', text: (alt && alt.transcript) || '', isFinal: !!m.is_final,
            speechFinal: !!m.speech_final, start: m.start, duration: m.duration });
        } else if (m.type === 'UtteranceEnd') {
          this.o.send('deepgram:event', { type: 'utteranceEnd' });
        }
      };
      ws.onerror = () => { /* the close event that follows says why */ };
      ws.onclose = (ev) => {
        clearTimeout(timer);
        if (this.ws === ws) { this.ws = null; clearInterval(this.keepAlive); this.keepAlive = null; }
        this.addUsage(this.sentBytes / 2 / RATE);
        this.sentBytes = 0;
        const why = ev.code === 1008 || /auth|credential|401/i.test(ev.reason || '') ? 'Deepgram refused the API key'
          : ev.reason || (ev.code === 1006 ? 'the connection was lost' : 'closed (' + ev.code + ')');
        if (!opened) reject(new Error('Could not connect to Deepgram: ' + why));
        else if (!ws.stoppedByUs) this.o.send('deepgram:event', { type: 'closed', reason: why });
      };
    });
  }

  // pcm: ArrayBuffer / Buffer of 16-bit samples at 16 kHz
  audio(pcm) {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return;
    const buf = Buffer.from(pcm);
    this.sentBytes += buf.length;
    ws.send(buf);
  }

  stop() {
    const ws = this.ws;
    if (!ws) return;
    ws.stoppedByUs = true;
    clearInterval(this.keepAlive); this.keepAlive = null;
    try { if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'CloseStream' })); } catch { }
    // let Deepgram send the last words, then close
    setTimeout(() => { try { ws.close(); } catch { } }, 1500).unref();
    this.ws = null;
  }
}

module.exports = { DeepgramService, keyterms, listenUrl, MODEL };
