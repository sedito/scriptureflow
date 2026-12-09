// Phone remote: a small web server on the church network. A phone opens http://<this PC>:8090,
// enters the 4-digit PIN, and sees what the host sees: the live output, the host screen, Preview and
// Live with their slides, the schedule, with next/previous, Go Live, Black, Clear, a stage message and
// the sermon timer. Commands go to the control window, which does the real work.
'use strict';
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const PAGE_DIR = path.join(__dirname, '..', 'remote');
const FILES = { '/': 'remote.html', '/remote.js': 'remote.js', '/remote.css': 'remote.css' };
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const COMMANDS = new Set(['next', 'prev', 'black', 'clear', 'item', 'message', 'clearMessage', 'timer', 'goto', 'golive', 'previewGoto']);

// Network addresses a phone could reach, Wi-Fi first. Virtual adapters (Hyper-V, VirtualBox,
// VPNs) are listed last since phones can't reach them.
function lanAddresses() {
  const out = [];
  const VIRTUAL = /vEthernet|virtual|vmware|hyper-v|loopback|bluetooth|docker|wsl|tailscale|zerotier|vpn|tap|tun/i;
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal || a.address.startsWith('169.254.')) continue;
      const wifi = /wi-?fi|wireless|wlan/i.test(name);
      out.push({ name, address: a.address, wifi, virtual: VIRTUAL.test(name) });
    }
  }
  const rank = (x) => (x.virtual ? 2 : 0) + (x.wifi ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b));
}

class Remote extends EventEmitter {
  constructor() {
    super();
    this.server = null;
    this.port = 0;
    this.pin = '';
    this.tokens = new Set();
    this.failures = new Map();      // ip -> {count, until}
    this.clients = new Set();       // open event streams
    this.view = { stage: null, output: null };
    this.error = null;
    this.capture = null;            // async (kind: 'host'|'output') -> JPEG Buffer | null, set by main.js
    this.shots = new Map();         // kind -> {time, promise}: one capture serves every phone for a moment
  }

  // ------------------------------------------------------------------ lifecycle
  async start({ port, pin }) {
    if (!/^\d{4}$/.test(String(pin || ''))) throw new Error('The PIN must be 4 digits');
    if (this.server && this.pin !== String(pin)) this.tokens.clear();     // new PIN: every phone signs in again
    this.pin = String(pin);
    if (this.server && this.port === port) return this.status();
    await this.stop();
    const base = port || 8090;
    let lastErr = null;
    for (let p = base; p < base + 10; p++) {
      try { await this.listen(p); this.port = p; this.error = null; return this.status(); } catch (e) { lastErr = e; }
    }
    this.error = 'Could not start the remote server: ' + (lastErr ? lastErr.message : 'no free port');
    throw new Error(this.error);
  }

  listen(port) {
    return new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => this.handle(req, res).catch(err => {
        try { this.json(res, 500, { error: err.message }); } catch { /* closed */ }
      }));
      srv.once('error', reject);
      srv.listen(port, '0.0.0.0', () => { srv.removeListener('error', reject); srv.on('error', (e) => { this.error = e.message; }); this.server = srv; resolve(); });
    });
  }

  async stop() {
    for (const c of this.clients) { try { c.end(); } catch { /* ignore */ } }
    this.clients.clear();
    const srv = this.server;
    this.server = null;
    if (srv) await new Promise(r => { srv.close(() => r()); setTimeout(r, 500); });
  }

  status() {
    const addrs = lanAddresses();
    return {
      running: !!this.server, port: this.port, error: this.error, phones: this.clients.size,
      addresses: addrs.map(a => Object.assign({}, a, { url: `http://${a.address}:${this.port}/` }))
    };
  }

  async qr(url) {
    const QR = require('qrcode');
    return QR.toDataURL(url, { margin: 1, width: 360, errorCorrectionLevel: 'M' });
  }

  // ------------------------------------------------------------------ state from the control window
  setStage(st) { this.view.stage = st; this.broadcast(); }
  setOutput(st) {
    const o = { black: !!(st && st.black), clear: !!(st && st.clear), panic: !!(st && st.panic) };
    if (JSON.stringify(o) === JSON.stringify(this.view.output)) return;
    this.view.output = o; this.broadcast();
  }

  snapshot() {
    const s = this.view.stage || {};
    return {
      schedule: s.schedule || [], liveItemId: s.liveItemId || null, scheduleName: s.scheduleName || '',
      current: s.current || null, next: s.next || null, message: s.message || '', timer: s.timer || null,
      live: s.live || null, preview: s.preview || null,
      output: this.view.output || { black: false, clear: false, panic: false }, now: Date.now()
    };
  }

  broadcast() {
    if (!this.clients.size) return;
    clearTimeout(this._bt);
    // several changes in a row (e.g. a slide and its state) go out as one update
    this._bt = setTimeout(() => {
      const data = 'data: ' + JSON.stringify(this.snapshot()) + '\n\n';
      for (const c of this.clients) { try { c.write(data); } catch { /* closed */ } }
    }, 40);
  }

  // ------------------------------------------------------------------ http
  json(res, code, obj, headers) {
    res.writeHead(code, Object.assign({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, headers || {}));
    res.end(JSON.stringify(obj));
  }

  authed(req) {
    const m = /(?:^|;\s*)lwr=([a-f0-9]{48})/.exec(req.headers.cookie || '');
    return !!(m && this.tokens.has(m[1]));
  }

  body(req) {
    return new Promise((resolve, reject) => {
      let data = '';
      req.setEncoding('utf8');
      req.on('data', d => { data += d; if (data.length > 10000) { reject(new Error('Too large')); req.destroy(); } });
      req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('Bad request')); } });
    });
  }

  async handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const ip = req.socket.remoteAddress || '';
    if (req.method === 'GET' && FILES[url.pathname]) {
      const file = path.join(PAGE_DIR, FILES[url.pathname]);
      res.writeHead(200, {
        'Content-Type': TYPES[path.extname(file)], 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data: blob:; connect-src 'self'",
        'Referrer-Policy': 'no-referrer'
      });
      return fs.createReadStream(file).pipe(res);
    }
    if (url.pathname === '/api/login' && req.method === 'POST') {
      const f = this.failures.get(ip);
      if (f && f.until > Date.now()) return this.json(res, 429, { error: `Too many wrong PINs. Try again in ${Math.ceil((f.until - Date.now()) / 1000)} s.` });
      const { pin } = await this.body(req);
      const ok = typeof pin === 'string' && pin.length === 4 &&
        crypto.timingSafeEqual(Buffer.from(pin.padEnd(4)), Buffer.from(this.pin.padEnd(4)));
      if (!ok) {
        const n = (!f || (f.until && f.until <= Date.now()) ? 0 : f.count) + 1;
        this.failures.set(ip, { count: n, until: n >= 5 ? Date.now() + 60000 : 0 });
        return this.json(res, 401, { error: 'Wrong PIN' });
      }
      this.failures.delete(ip);
      const token = crypto.randomBytes(24).toString('hex');
      this.tokens.add(token);
      return this.json(res, 200, { ok: true }, { 'Set-Cookie': `lwr=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200` });
    }
    if (!url.pathname.startsWith('/api/')) { res.writeHead(404); return res.end('Not found'); }
    if (!this.authed(req)) return this.json(res, 401, { error: 'PIN needed' });
    if (url.pathname === '/api/state') return this.json(res, 200, this.snapshot());
    // a picture of the host's screen or of the live output (what the congregation sees)
    if (url.pathname === '/api/screen' && req.method === 'GET') {
      const kind = url.searchParams.get('k') === 'output' ? 'output' : 'host';
      let shot = this.shots.get(kind);
      if (!shot || Date.now() - shot.time > 400) {
        shot = { time: Date.now(), promise: this.capture ? Promise.resolve(this.capture(kind)).catch(() => null) : Promise.resolve(null) };
        this.shots.set(kind, shot);
      }
      const jpg = await shot.promise;
      if (!jpg || !jpg.length) { res.writeHead(204, { 'Cache-Control': 'no-store' }); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store', 'Content-Length': jpg.length });
      return res.end(jpg);
    }
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write('retry: 2000\n\ndata: ' + JSON.stringify(this.snapshot()) + '\n\n');
      this.clients.add(res);
      this.emit('phones', this.clients.size);
      const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* closed */ } }, 20000);
      req.on('close', () => { clearInterval(ping); this.clients.delete(res); this.emit('phones', this.clients.size); });
      return;
    }
    if (url.pathname === '/api/cmd' && req.method === 'POST') {
      const cmd = await this.body(req);
      if (!cmd || !COMMANDS.has(cmd.cmd)) return this.json(res, 400, { error: 'Unknown command' });
      const clean = { cmd: cmd.cmd };
      if (cmd.id != null) clean.id = String(cmd.id).slice(0, 64);
      if (cmd.message != null) clean.message = String(cmd.message).slice(0, 200);
      if (cmd.action != null) clean.action = String(cmd.action).slice(0, 20);
      if (cmd.index != null) clean.index = Math.max(0, Math.min(10000, Math.floor(+cmd.index) || 0));
      this.emit('command', clean);
      return this.json(res, 200, { ok: true });
    }
    if (url.pathname === '/api/logout' && req.method === 'POST') {
      const m = /(?:^|;\s*)lwr=([a-f0-9]{48})/.exec(req.headers.cookie || '');
      if (m) this.tokens.delete(m[1]);
      return this.json(res, 200, { ok: true }, { 'Set-Cookie': 'lwr=; Path=/; Max-Age=0' });
    }
    return this.json(res, 404, { error: 'Not found' });
  }
}

module.exports = { Remote, lanAddresses };
