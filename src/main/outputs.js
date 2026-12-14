// Output windows. Each connected display can have a role:
//   projector  the slides full screen (the congregation's screens; several displays may share it)
//   stage      the confidence monitor: current and next slide, clock, sermon timer, booth message
//   none
// plus the Stream output: the lower third on green or transparent, as a window for OBS/vMix
// window capture and/or as an NDI source (sent from a separate process, see ndi.js).
'use strict';
const path = require('path');
const fs = require('fs');
const { EventEmitter } = require('events');
const { BrowserWindow, screen, utilityProcess } = require('electron');
const { FrameSource } = require('./recorder');

const NDI_DLL = 'Processing.NDI.Lib.x64.dll';

// Where the NDI Runtime (installed with NDI Tools) keeps its library.
function findNdiLibrary() {
  if (process.env.LW_NDI_DLL) return fs.existsSync(process.env.LW_NDI_DLL) ? process.env.LW_NDI_DLL : null;
  const dirs = [];
  for (const v of ['NDI_RUNTIME_DIR_V6', 'NDI_RUNTIME_DIR_V5', 'NDI_RUNTIME_DIR_V4', 'NDI_RUNTIME_DIR_V3']) if (process.env[v]) dirs.push(process.env[v]);
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  for (const d of ['NDI\\NDI 6 Runtime\\v6', 'NDI\\NDI 5 Runtime\\v5', 'NDI\\NDI 6 Tools\\Runtime', 'NDI\\NDI 5 Tools\\Runtime',
    'NDI\\NDI 6 SDK\\Bin\\x64', 'NDI\\NDI 5 SDK\\Bin\\x64', 'NewTek\\NDI 4 Runtime\\v4']) dirs.push(path.join(pf, d));
  for (const d of dirs) {
    const f = path.join(d, NDI_DLL);
    if (fs.existsSync(f)) return f;
  }
  return null;
}

// The connected displays. Testing aid: LW_FAKE_DISPLAYS=n adds n pretend displays (use with
// LW_OFFSCREEN_OUTPUTS so their windows don't cover the real screen).
function allDisplays() {
  const list = screen.getAllDisplays();
  const n = +process.env.LW_FAKE_DISPLAYS || 0;
  const p = screen.getPrimaryDisplay();
  for (let i = 0; i < n; i++) list.push(Object.assign({}, p, { id: 900001 + i, label: 'Test display ' + (i + 2), internal: false }));
  return list;
}

class Outputs extends EventEmitter {
  // opts: {origin, preload, onKey(key), isControl(win)}
  constructor(opts) {
    super();
    this.opts = opts;
    this.windows = [];            // [{kind, displayId, win}]
    this.isOpenFlag = false;
    this.config = null;           // last open() config
    this.state = null;            // last projector state
    this.stageState = null;       // last stage state
    this.stream = { window: false, ndi: false, background: 'green', ndiName: 'ScriptureFlow', size: '1920x1080', ndiContent: 'full' };
    this.streamWin = null;
    this.ndi = { state: 'off', error: null, connections: 0, frames: 0, dll: null };
    this.ndiProc = null; this.ndiSource = null; this.ndiTimer = null;
  }

  // ------------------------------------------------------------------ displays
  static roleList(roles, fallbackDisplayId) {
    const displays = allDisplays();
    const primary = screen.getPrimaryDisplay();
    const out = [];
    for (const d of displays) {
      const r = roles && roles[String(d.id)];
      if (r === 'projector' || r === 'stage') out.push({ kind: r, display: d });
    }
    if (!out.some(o => o.kind === 'projector') && !(roles && Object.values(roles).includes('none') && out.length)) {
      // nothing assigned yet: the chosen (or the first secondary) display is the projector
      const d = displays.find(x => x.id === fallbackDisplayId && !out.some(o => o.display.id === x.id)) ||
        displays.find(x => x.id !== primary.id && !out.some(o => o.display.id === x.id)) || (out.length ? null : primary);
      if (d) out.unshift({ kind: 'projector', display: d });
    }
    return out;
  }

  open(config) {
    this.config = config || {};
    this.closeWindows();
    const primary = screen.getPrimaryDisplay();
    const list = Outputs.roleList(this.config.roles, this.config.displayId);
    const result = [];
    let windowedUsed = false;
    for (const { kind, display } of list) {
      // "windowed output" turns the first projector into a normal 1280x720 window (OBS window capture,
      // testing on one screen)
      const windowed = kind === 'projector' && !!this.config.windowed && !windowedUsed;
      if (windowed) windowedUsed = true;
      const win = this.createWindow(kind, display, windowed);
      this.windows.push({ kind, displayId: display.id, win });
      result.push({ kind, displayId: display.id, onPrimary: display.id === primary.id, windowed });
    }
    this.isOpenFlag = true;
    this.emitStatus();
    return { open: true, outputs: result, onPrimary: result.some(r => r.onPrimary && !r.windowed) };
  }

  createWindow(kind, display, windowed) {
    let b = display.bounds;
    // testing aid: LW_OFFSCREEN_OUTPUTS=1 puts every output in a 1280x720 window off the screen
    const offscreen = !!process.env.LW_OFFSCREEN_OUTPUTS;
    if (offscreen) { b = { x: -6000 + this.windows.length * 1400, y: 0, width: 1280, height: 720 }; windowed = false; }
    const win = new BrowserWindow({
      x: windowed ? b.x + 60 : b.x, y: windowed ? b.y + 60 : b.y,
      width: windowed ? 1280 : b.width, height: windowed ? 720 : b.height,
      frame: windowed, fullscreen: false, resizable: windowed, movable: windowed, skipTaskbar: !windowed,
      show: false, title: kind === 'stage' ? 'ScriptureFlow Stage Display' : 'ScriptureFlow Output',
      backgroundColor: '#000000', autoHideMenuBar: true,
      webPreferences: { preload: this.opts.preload, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
    });
    win.setMenu(null);
    if (offscreen) win.setBounds(b);
    else if (!windowed) {
      win.setBounds(b);
      win.setFullScreen(true);
      if (display.id !== screen.getPrimaryDisplay().id) win.setAlwaysOnTop(true, 'screen-saver');
    }
    const url = kind === 'stage' ? `${this.opts.origin}/stage/stage.html` : `${this.opts.origin}/projector/projector.html`;
    win.loadURL(url);
    // a crashed output page comes straight back, showing the last state
    win.webContents.on('render-process-gone', (_e, d) => {
      if (d.reason === 'clean-exit') return;
      setTimeout(() => { if (!win.isDestroyed()) win.loadURL(url); }, 300);
    });
    win.webContents.on('did-finish-load', () => this.replay(win, kind));
    win.once('ready-to-show', () => { win.showInactive(); this.emit('shown'); });
    win.on('closed', () => {
      const i = this.windows.findIndex(w => w.win === win);
      if (i >= 0) this.windows.splice(i, 1);
      // the operator closed the last physical output (e.g. the windowed one)
      if (this.isOpenFlag && !this.windows.length && !this._closing) { this.isOpenFlag = false; this.emitStatus(); }
    });
    return win;
  }

  replay(win, kind) {
    if (win.isDestroyed()) return;
    if (kind === 'stage') { if (this.stageState) win.webContents.send('stage:state', this.stageState); }
    else if (this.state) win.webContents.send('projector:state', this.state);
  }

  closeWindows() {
    this._closing = true;
    for (const w of this.windows.splice(0)) if (!w.win.isDestroyed()) w.win.destroy();
    this._closing = false;
  }

  close() {
    this.closeWindows();
    this.isOpenFlag = false;
    this.emitStatus();
    return { open: false };
  }

  // displays were plugged in or out: reopen with the same roles
  displaysChanged() {
    if (this.isOpenFlag) this.open(this.config);
  }

  // ------------------------------------------------------------------ state
  sendState(state) {
    this.state = state;
    for (const w of this.windows) if (w.kind === 'projector' && !w.win.isDestroyed()) w.win.webContents.send('projector:state', state);
    if (this.streamWin && !this.streamWin.isDestroyed()) this.streamWin.webContents.send('projector:state', state);
    if (this.ndiSource) this.ndiSource.send(state);
  }

  sendStage(st) {
    this.stageState = st;
    for (const w of this.windows) if (w.kind === 'stage' && !w.win.isDestroyed()) w.win.webContents.send('stage:state', st);
  }

  ownsWindow(wc) {
    return this.windows.some(w => !w.win.isDestroyed() && w.win.webContents === wc) ||
      (this.streamWin && !this.streamWin.isDestroyed() && this.streamWin.webContents === wc);
  }

  // ------------------------------------------------------------------ stream output (window + NDI)
  setStream(cfg) {
    const prev = this.stream;
    this.stream = Object.assign({}, this.stream, cfg || {});
    const s = this.stream;
    const look = (x) => [x.background, x.size, x.ndiContent].join('|');
    // window for OBS/vMix window capture
    if (!s.window || prev.size !== s.size) this.closeStreamWindow();
    if (s.window && !this.streamWin) this.openStreamWindow();
    // NDI
    if (!s.ndi || look(prev) !== look(s) || prev.ndiName !== s.ndiName) this.stopNdi();
    if (s.ndi && !this.ndiProc) this.startNdi();
    this.emitStatus();
    return this.status();
  }

  openStreamWindow() {
    const s = this.stream;
    const [w, h] = s.size.split('x').map(Number);
    const win = new BrowserWindow({
      width: Math.round(w / 1.5), height: Math.round(h / 1.5), useContentSize: true,
      title: 'ScriptureFlow Stream Output', backgroundColor: '#00b140', autoHideMenuBar: true,
      show: false,
      webPreferences: { preload: this.opts.preload, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
    });
    win.setMenu(null);
    if (process.env.LW_OFFSCREEN_OUTPUTS) win.setBounds({ x: -9000, y: 0, width: Math.round(w / 1.5), height: Math.round(h / 1.5) });
    // window capture has no alpha channel: the window always uses the key colour (transparency is for NDI)
    const url = `${this.opts.origin}/projector/projector.html?view=stream&bg=green`;
    win.loadURL(url);
    win.webContents.on('render-process-gone', (_e, d) => {
      if (d.reason !== 'clean-exit') setTimeout(() => { if (!win.isDestroyed()) win.loadURL(url); }, 300);
    });
    win.webContents.on('did-finish-load', () => { if (this.state && !win.isDestroyed()) win.webContents.send('projector:state', this.state); });
    win.once('ready-to-show', () => win.showInactive());
    win.on('closed', () => {
      if (this.streamWin === win) {
        this.streamWin = null;
        if (this.stream.window) { this.stream.window = false; this.emitStatus(); }
      }
    });
    this.streamWin = win;
  }

  closeStreamWindow() {
    const w = this.streamWin;
    this.streamWin = null;
    if (w && !w.isDestroyed()) w.destroy();
  }

  setNdi(patch) {
    Object.assign(this.ndi, patch);
    this.emitStatus();
  }

  startNdi() {
    const fake = !!process.env.LW_NDI_FAKE;
    const dll = fake ? null : findNdiLibrary();
    if (!fake && !dll) {
      this.setNdi({ state: 'error', dll: null, error: 'The NDI Runtime is not installed. Install the free NDI Tools from ndi.video, then turn NDI on again.' });
      return;
    }
    const s = this.stream;
    const [w, h] = s.size.split('x').map(Number);
    const full = s.ndiContent !== 'lowerthird';
    const alpha = !full && s.background === 'transparent';
    this.setNdi({ state: 'starting', error: null, dll, connections: 0, frames: 0 });
    let proc;
    try {
      proc = utilityProcess.fork(path.join(__dirname, 'ndi-worker.js'), [], { serviceName: 'ScriptureFlow NDI', stdio: 'pipe' });
    } catch (e) {
      this.setNdi({ state: 'error', error: 'Could not start the NDI sender: ' + e.message });
      return;
    }
    this.ndiProc = proc;
    proc.on('message', (m) => {
      if (proc !== this.ndiProc) return;
      if (m.type === 'ready') { this.setNdi({ state: 'on' }); this.startNdiSource(w, h, alpha, full); }
      else if (m.type === 'error') { this.stopNdi(); this.setNdi({ state: 'error', error: 'NDI: ' + m.message }); }
      else if (m.type === 'stats') { this.ndi.connections = m.connections; this.ndi.frames = m.frames; this.emitStatus(); }
      else if (m.type === 'probe') { this.ndi.probe = m; }
    });
    proc.on('exit', (code) => {
      if (proc !== this.ndiProc) return;
      this.ndiProc = null;
      this.stopNdiSource();
      // a crash of the NDI process leaves everything else running; say so and offer to turn it on again
      this.setNdi({ state: 'error', error: `The NDI sender stopped (code ${code}). Turn NDI off and on to restart it.` });
    });
    proc.postMessage({ type: 'init', dll, name: s.ndiName || 'ScriptureFlow', alpha, fake });
  }

  // full: exactly what the projector shows (role program, no camera); otherwise the lower third on green
  // or on nothing (transparent)
  startNdiSource(w, h, alpha, full) {
    const src = full
      ? new FrameSource('program', { width: w, height: h, fps: 30, origin: this.opts.origin, preload: this.opts.preload })
      : new FrameSource('overlay', {
        width: w, height: h, fps: 30, origin: this.opts.origin, preload: this.opts.preload,
        transparent: alpha, query: { bg: alpha ? 'transparent' : 'green' }
      });
    this.ndiSource = src;
    let lastSent = 0;
    const push = () => {
      if (!this.ndiProc || !src.latest || src !== this.ndiSource) return;
      lastSent = Date.now();
      // the offscreen page can come out a few pixels taller (1920x1084): send exactly the chosen size
      const fw = Math.min(src.size.width, w), fh = Math.min(src.size.height, h);
      try { this.ndiProc.postMessage({ type: 'frame', width: fw, height: fh, stride: src.size.width * 4, fps: 30, data: src.latest }); } catch { /* process gone */ }
    };
    src.onFrame = push;
    src.onFail = (msg) => this.setNdi({ error: msg });
    // receivers keep the last frame, but resend once a second so a newly connected one gets a picture
    this.ndiTimer = setInterval(() => { if (Date.now() - lastSent > 900) push(); }, 1000);
    src.win.webContents.once('did-finish-load', () => { if (this.state) src.send(this.state); });
  }

  stopNdiSource() {
    clearInterval(this.ndiTimer); this.ndiTimer = null;
    if (this.ndiSource) { this.ndiSource.destroy(); this.ndiSource = null; }
  }

  stopNdi() {
    this.stopNdiSource();
    const p = this.ndiProc;
    this.ndiProc = null;
    if (p) { try { p.postMessage({ type: 'stop' }); } catch { /* gone */ } setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, 1500); }
    if (this.ndi.state !== 'error') this.setNdi({ state: 'off', connections: 0 });
  }

  // ------------------------------------------------------------------ status
  status() {
    return {
      open: this.isOpenFlag,
      outputs: this.windows.filter(w => !w.win.isDestroyed()).map(w => ({ kind: w.kind, displayId: w.displayId })),
      stream: Object.assign({}, this.stream, { windowOpen: !!this.streamWin }),
      ndi: { state: this.ndi.state, error: this.ndi.error, connections: this.ndi.connections, frames: this.ndi.frames, probe: this.ndi.probe || null, found: !!findNdiLibrary() || !!process.env.LW_NDI_FAKE }
    };
  }

  emitStatus() { this.emit('status', this.status()); }

  shutdown() {
    this.closeWindows();
    this.closeStreamWindow();
    this.stopNdi();
  }
}

module.exports = { Outputs, findNdiLibrary, allDisplays };
