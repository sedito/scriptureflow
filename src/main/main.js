// ScriptureFlow - Electron main process
const { app, BrowserWindow, ipcMain, protocol, net, screen, dialog, session, Menu, shell, safeStorage, desktopCapturer } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { Readable } = require('stream');

// ---- start-up log and error message. If ScriptureFlow can't start it says why instead of closing
// silently, and every start is written to %LOCALAPPDATA%\ScriptureFlow\startup.log (kept small).
// That folder is outside the data folder so it works even when the data folder is the problem.
const STARTUP_LOG = path.join(process.env.LOCALAPPDATA || require('os').tmpdir(), 'ScriptureFlow', 'startup.log');
function slog(msg) {
  try {
    fs.mkdirSync(path.dirname(STARTUP_LOG), { recursive: true });
    try { if (fs.statSync(STARTUP_LOG).size > 256 * 1024) fs.renameSync(STARTUP_LOG, STARTUP_LOG + '.old'); } catch { /* no log yet */ }
    fs.appendFileSync(STARTUP_LOG, `${new Date().toISOString()} [${process.pid}] ${msg}\n`);
  } catch { /* nowhere to write */ }
}
let startupFailed = false;
let controlWinShown = false;
function startupError(where, err) {
  const text = (err && (err.stack || err.message)) || String(err);
  slog(`ERROR (${where}): ${text}`);
  if (startupFailed) return;
  startupFailed = true;
  try {
    dialog.showErrorBox('ScriptureFlow could not start',
      `Something went wrong while starting (${where}):\n\n${String((err && err.message) || err).slice(0, 600)}\n\n` +
      `Details are saved in:\n${STARTUP_LOG}\nPlease send that file to whoever looks after ScriptureFlow.`);
  } catch { /* no dialog possible */ }
  app.exit(1);
}
process.on('uncaughtException', (e) => { if (!app.isReady() || !controlWinShown) startupError('main process', e); else slog('uncaught: ' + (e && e.stack || e)); });
process.on('unhandledRejection', (e) => slog('unhandled rejection: ' + (e && e.stack || e)));
slog(`start v${app.getVersion()} · ${process.platform} ${require('os').release()} · ${(require('os').cpus()[0] || {}).model || '?'} · ${process.arch} · ${process.execPath} ${process.argv.slice(1).join(' ')}`);

// Development/testing: run with a separate profile folder.
if (process.env.LW_USERDATA) app.setPath('userData', process.env.LW_USERDATA);
else {
  // ScriptureFlow was called LiveWord: keep using its data folder (songs, settings, media, Bibles)
  const oldData = path.join(app.getPath('appData'), 'LiveWord');
  if (!fs.existsSync(path.join(app.getPath('appData'), 'ScriptureFlow')) && fs.existsSync(oldData)) app.setPath('userData', oldData);
}

slog('data folder: ' + app.getPath('userData'));
const SRC_DIR = path.join(__dirname, '..');                     // .../src
const RES_DIR = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', '..', 'resources');
// Bundled FFmpeg: ffmpeg.exe on Windows, a plain ffmpeg binary on macOS/Linux.
const FFMPEG = path.join(RES_DIR, 'ffmpeg', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
const DATA_DIR = path.join(app.getPath('userData'), 'data');
const MEDIA_DIR = path.join(app.getPath('userData'), 'media');
const USER_BIBLE_DIR = path.join(app.getPath('userData'), 'bibles');
const ORIGIN = 'app://liveword';
const STORE_NAMES = new Set(['songs', 'themes', 'settings', 'schedule-current', 'media']);
const { WhisperService } = require('./whisper');
const whisper = new WhisperService(RES_DIR, path.join(app.getPath('userData'), 'models'), path.join(app.getPath('userData'), 'engines'),
  path.join(path.dirname(STARTUP_LOG), 'whisper-engine.log'));
const { ProfileManager } = require('./profile');
const profiles = new ProfileManager(RES_DIR);
const { AiService, CLAUDE_MODEL } = require('./ai');
const ai = new AiService(DATA_DIR);
const { Recorder } = require('./recorder');
const { Streamer, SERVICES } = require('./streamer');
const { Archive } = require('./archive');
const { Backup, googleDriveFolders } = require('./backup');
const { Updater } = require('./updater');
const { Outputs, allDisplays } = require('./outputs');
const { Remote } = require('./remote');
const { setupBrowser } = require('./browser');
const { setupBibles } = require('./bibles');
// created when the app is ready (they need the Documents path)
let recorder = null, streamer = null, archive = null, backup = null, updater = null;
let bibles = null;          // Bible Manager (src/main/bibles)

let controlWin = null;
let outputs = null;          // projector / stage / stream output windows (outputs.js)
let remote = null;           // phone remote web server (remote.js)
let projectorState = null;   // last state sent to the projector (replayed when it opens)

// The UI is served from app://liveword/ so the speech-model worker can fetch the model same-origin.
protocol.registerSchemesAsPrivileged([{
  scheme: 'app',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true }
}]);

// Only one copy runs at a time (it shares the data folder). A second start brings the running copy to
// the front. The running copy writes a heartbeat file every 2 s; if it is stale (the copy is stuck) or
// the copy never opened its window, the second start says so and offers to close it instead of
// quitting silently. The old LiveWord, which uses the same data folder, writes no heartbeat.
const HEARTBEAT = path.join(app.getPath('userData'), 'running.json');
const isSecondInstance = !app.requestSingleInstanceLock();
if (isSecondInstance) {
  slog('another copy is already running with this data folder');
  const readBeat = () => { try { return JSON.parse(fs.readFileSync(HEARTBEAT, 'utf8')); } catch { return null; } };
  app.whenReady().then(async () => {
    const t0 = Date.now();
    let b = readBeat();
    // give a fresh heartbeat a moment to arrive (the copy may just have started, or be busy)
    while (Date.now() - t0 < 9000) {
      b = readBeat();
      if (b && Date.now() - b.t < 8000 && (b.shown || Date.now() - b.started < 60000)) break;
      await new Promise(r => setTimeout(r, 500));
    }
    slog('running copy: ' + JSON.stringify(b));
    if (!b) return alreadyRunning('It does not answer (it may be stuck, or be the older LiveWord).');
    if (Date.now() - b.t >= 8000) return alreadyRunning('It has stopped responding.');
    if (!b.shown && Date.now() - b.started >= 60000) return alreadyRunning('It started but never opened its window.');
    app.quit();   // it is fine and has been brought to the front
  });
} else {
  const beat = () => {
    try { fs.writeFileSync(HEARTBEAT, JSON.stringify({ pid: process.pid, t: Date.now(), started: beat.started, shown: controlWinShown })); } catch { /* read-only */ }
  };
  beat.started = Date.now();
  beat();
  setInterval(beat, 2000).unref();
  app.on('will-quit', () => { try { fs.unlinkSync(HEARTBEAT); } catch { /* gone */ } });
  app.on('second-instance', () => {
    slog('another start was asked for: showing this window');
    if (controlWin && !controlWin.isDestroyed()) {
      if (!controlWin.isVisible()) controlWin.show();
      if (controlWin.isMinimized()) controlWin.restore();
      controlWin.focus();
    }
  });
}
let askingAlready = false;
async function alreadyRunning(why) {
  if (askingAlready) return;
  askingAlready = true;
  await app.whenReady();
  slog('already running: ' + why);
  // tests: LW_DIALOG_ANSWER=0|1 answers the question without showing it
  const r = process.env.LW_DIALOG_ANSWER ? { response: +process.env.LW_DIALOG_ANSWER } : await dialog.showMessageBox({
    type: 'warning', title: 'ScriptureFlow is already running',
    message: 'ScriptureFlow (or the older LiveWord) is already running on this computer.',
    detail: `${why}\n\nIf you can't see it, choose “Close it and start again”. Anything not saved in that copy is lost; ScriptureFlow saves songs and the schedule as you work.`,
    buttons: ['Close it and start again', 'Cancel'], defaultId: 0, cancelId: 1, noLink: true
  });
  if (r.response !== 0) { app.exit(0); return; }
  try { closeOtherCopies(); } catch (e) { slog('could not close the other copy: ' + e.message); }
  app.relaunch();
  app.exit(0);
}
// end every other ScriptureFlow / LiveWord process tree (or another copy of this very program file)
function closeOtherCopies() {
  // Process enumeration here is Windows-specific; Electron's single-instance lock covers the common
  // case on every platform, so this extra sweep simply does nothing off Windows.
  if (process.platform !== 'win32') return;
  const { execFileSync } = require('child_process');
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId)|$($_.ParentProcessId)|$($_.Name)|$($_.ExecutablePath)" }'],
    { encoding: 'utf8', windowsHide: true, timeout: 20000 });
  const self = process.execPath.toLowerCase();
  const procs = out.split(/\r?\n/).map(l => l.trim().split('|')).filter(p => p.length >= 4 &&
    (/^(scriptureflow|liveword)\.exe$/i.test(p[2]) || p[3].toLowerCase() === self)).map(p => [+p[0], +p[1]]);
  const ids = new Set(procs.map(p => p[0]));
  for (const [pid, parent] of procs) {
    if (pid === process.pid || parent === process.pid || ids.has(parent)) continue;   // ours, or a child of a main process
    slog('closing other copy, process ' + pid);
    try { execFileSync('taskkill.exe', ['/F', '/T', '/PID', String(pid)], { windowsHide: true, timeout: 15000 }); } catch (e) { slog('taskkill: ' + e.message); }
  }
}

// ---------------------------------------------------------------- protocol
function safeJoin(base, rel) {
  const full = path.normalize(path.join(base, rel));
  if (full !== base && !full.startsWith(base + path.sep)) return null;
  return full;
}

function resolveAppPath(pathname) {
  const rel = decodeURIComponent(pathname).replace(/^\/+/, '');
  if (rel === 'vendor/vosk.js') return require.resolve('vosk-browser/dist/vosk.js');
  if (rel.startsWith('models/')) return safeJoin(path.join(RES_DIR, 'models'), rel.slice(7));
  if (rel.startsWith('bible/')) return safeJoin(path.join(RES_DIR, 'bible'), rel.slice(6));
  if (rel.startsWith('media/')) return safeJoin(MEDIA_DIR, rel.slice(6));
  if (rel.startsWith('userbible/')) return safeJoin(USER_BIBLE_DIR, rel.slice(10));
  if (rel.startsWith('bench/') && process.env.LW_BENCH) return safeJoin(path.resolve(process.env.LW_BENCH), rel.slice(6));
  return safeJoin(SRC_DIR, rel);
}

const RANGE_TYPES = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.ogv': 'video/ogg', '.avi': 'video/x-msvideo', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav',
  '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac' };
// a 206 answer with the asked bytes of the file; null if the file is missing (the normal path answers 404)
function rangeResponse(file, header) {
  let size;
  try { const st = fs.statSync(file); if (!st.isFile()) return null; size = st.size; } catch { return null; }
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  let start, end;
  if (m && m[1] !== '') { start = +m[1]; end = m[2] !== '' ? Math.min(+m[2], size - 1) : size - 1; }
  else if (m && m[2] !== '') { start = Math.max(0, size - +m[2]); end = size - 1; }   // the last N bytes
  if (!m || start === undefined || start >= size || end < start) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  }
  const body = Readable.toWeb(fs.createReadStream(file, { start, end }));
  return new Response(body, { status: 206, headers: {
    'Content-Type': RANGE_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes'
  } });
}

function registerAppProtocol() {
  protocol.handle('app', async (request) => {
    const url = new URL(request.url);
    const file = resolveAppPath(url.pathname);
    if (!file) return new Response('Forbidden', { status: 403 });
    // videos and sound ask for parts of the file ("Range: bytes=…"): answer them, so the player can
    // jump (the progress bar under Live). net.fetch on a file: URL ignores Range.
    const range = request.headers.get('range');
    if (range) {
      const part = rangeResponse(file, range);
      if (part) return part;
    }
    try {
      const res = await net.fetch(pathToFileURL(file).toString(), { headers: request.headers });
      return res;
    } catch (e) {
      return new Response('Not found', { status: 404 });
    }
  });
}

// ---------------------------------------------------------------- storage
function storePath(name) { return path.join(DATA_DIR, name + '.json'); }

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  fs.renameSync(tmp, file);
}

ipcMain.handle('store:load', (_e, name) => {
  if (!STORE_NAMES.has(name)) throw new Error('Unknown store ' + name);
  return readJson(storePath(name), null);
});

ipcMain.handle('store:save', (_e, name, data) => {
  if (!STORE_NAMES.has(name)) throw new Error('Unknown store ' + name);
  writeJsonAtomic(storePath(name), data);
  return true;
});

function recordingsRoot() {
  const docs = app.getPath('documents');
  const now = path.join(docs, 'ScriptureFlow', 'Recordings'), old = path.join(docs, 'LiveWord', 'Recordings');
  return !fs.existsSync(now) && fs.existsSync(old) ? old : now;
}

// ---------------------------------------------------------------- files & dialogs
const SCHEDULE_FILTER = [{ name: 'ScriptureFlow Schedule', extensions: ['lwschedule'] }];

ipcMain.handle('schedule:saveAs', async (_e, schedule, currentPath) => {
  let file = currentPath;
  if (!file) {
    const r = await dialog.showSaveDialog(controlWin, {
      title: 'Save Schedule', filters: SCHEDULE_FILTER,
      defaultPath: (schedule.name || 'Service') + '.lwschedule'
    });
    if (r.canceled || !r.filePath) return null;
    file = r.filePath;
  }
  writeJsonAtomic(file, { format: 'liveword-schedule', version: 1, ...schedule });
  return file;
});

ipcMain.handle('schedule:open', async () => {
  const r = await dialog.showOpenDialog(controlWin, { title: 'Open Schedule', filters: SCHEDULE_FILTER, properties: ['openFile'] });
  if (r.canceled || !r.filePaths[0]) return null;
  const data = readJson(r.filePaths[0], null);
  if (!data || data.format !== 'liveword-schedule') throw new Error('Not a ScriptureFlow schedule file');
  return { path: r.filePaths[0], schedule: data };
});

ipcMain.handle('songs:importText', async () => {
  const r = await dialog.showOpenDialog(controlWin, {
    title: 'Import Songs (plain text)', properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Text files', extensions: ['txt'] }]
  });
  if (r.canceled) return [];
  return r.filePaths.map(f => ({ name: path.basename(f, path.extname(f)), text: fs.readFileSync(f, 'utf8').replace(/^﻿/, '') }));
});

ipcMain.handle('songs:export', async (_e, songs) => {
  const r = await dialog.showSaveDialog(controlWin, {
    title: 'Export Song Library', defaultPath: 'ScriptureFlow Songs.json',
    filters: [{ name: 'JSON', extensions: ['json'] }]
  });
  if (r.canceled || !r.filePath) return null;
  writeJsonAtomic(r.filePath, { format: 'liveword-songs', version: 1, songs });
  return r.filePath;
});

ipcMain.handle('songs:importLibrary', async () => {
  const r = await dialog.showOpenDialog(controlWin, {
    title: 'Import Song Library', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }]
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const data = readJson(r.filePaths[0], null);
  if (!data || data.format !== 'liveword-songs' || !Array.isArray(data.songs)) throw new Error('Not a ScriptureFlow song library');
  return data.songs;
});

// Copy picked images/videos into the app's media folder and return their app:// URLs.
const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'];
const VIDEO_EXT = ['mp4', 'webm', 'mov', 'm4v', 'mkv', 'ogv'];

// Content hash from the size and the first and last 4 MB, so large videos import quickly.
function quickHash(file) {
  const st = fs.statSync(file);
  const h = crypto.createHash('sha1').update(String(st.size));
  const fd = fs.openSync(file, 'r');
  try {
    const CH = 4 * 1024 * 1024;
    const buf = Buffer.alloc(Math.min(CH, st.size));
    fs.readSync(fd, buf, 0, buf.length, 0); h.update(buf);
    if (st.size > CH) { fs.readSync(fd, buf, 0, buf.length, Math.max(CH, st.size - CH)); h.update(buf); }
  } finally { fs.closeSync(fd); }
  return h.digest('hex').slice(0, 16);
}

async function importMediaFile(src) {
  const ext = path.extname(src).toLowerCase();
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  const name = quickHash(src) + ext;
  const dest = path.join(MEDIA_DIR, name);
  if (!fs.existsSync(dest)) await fs.promises.copyFile(src, dest);
  const isVideo = VIDEO_EXT.includes(ext.slice(1));
  return { url: `${ORIGIN}/media/${name}`, type: isVideo ? 'video' : 'image', name: path.basename(src, path.extname(src)) };
}

ipcMain.handle('media:pick', async () => {
  const r = await dialog.showOpenDialog(controlWin, {
    title: 'Choose Background', properties: ['openFile'],
    filters: [{ name: 'Images & Videos', extensions: [...IMAGE_EXT, ...VIDEO_EXT] }]
  });
  if (r.canceled || !r.filePaths[0]) return null;
  return importMediaFile(r.filePaths[0]);
});

ipcMain.handle('media:import', async (_e, kind) => {
  const isVideo = kind === 'video';
  const r = await dialog.showOpenDialog(controlWin, {
    title: isVideo ? 'Import Videos' : 'Import Photos', properties: ['openFile', 'multiSelections'],
    filters: [isVideo ? { name: 'Videos', extensions: VIDEO_EXT } : { name: 'Images', extensions: IMAGE_EXT }]
  });
  if (r.canceled) return [];
  const out = [];
  for (const f of r.filePaths) out.push(await importMediaFile(f));
  return out;
});

// Show a media file in the system file manager. url is the app URL stored on the item
// (…/media/<name>); only files inside MEDIA_DIR are revealed.
ipcMain.handle('media:reveal', (_e, url) => {
  let rel;
  try { rel = new URL(url, ORIGIN).pathname; } catch { rel = String(url || ''); }
  rel = decodeURIComponent(rel).replace(/^\/+/, '');
  if (!rel.startsWith('media/')) return false;
  const full = safeJoin(MEDIA_DIR, rel.slice(6));
  if (!full || !fs.existsSync(full)) return false;
  shell.showItemInFolder(full);
  return true;
});

// ---------------------------------------------------------------- song import (other programs)
ipcMain.handle('songs:importFiles', async () => {
  const { parseFile, EXTENSIONS } = require('./songimport');
  // testing aid: LW_TEST_SONG_FILES='["a.pro6","b.osz"]' skips the file dialog
  const r = process.env.LW_TEST_SONG_FILES ? { canceled: false, filePaths: JSON.parse(process.env.LW_TEST_SONG_FILES) } : await dialog.showOpenDialog(controlWin, {
    title: 'Import Songs', properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Song files', extensions: EXTENSIONS },
      { name: 'EasyWorship (Songs.db, .ewsx)', extensions: ['db', 'ewsx'] },
      { name: 'OpenLP (songs.sqlite, .osz, OpenLyrics .xml)', extensions: ['sqlite', 'osz', 'xml'] },
      { name: 'ProPresenter (.pro, .pro6)', extensions: ['pro', 'pro6', 'pro5', 'pro4'] },
      { name: 'Text (.txt)', extensions: ['txt'] },
      { name: 'All files', extensions: ['*'] }
    ]
  });
  if (r.canceled) return null;
  const songs = [], errors = [];
  for (const f of r.filePaths) {
    try {
      const list = parseFile(f);
      for (const x of list) songs.push(Object.assign(x, { file: path.basename(f) }));
      if (!list.length) errors.push({ file: path.basename(f), error: 'No songs found' });
    } catch (e) {
      errors.push({ file: path.basename(f), error: e.message });
    }
  }
  return { songs, errors };
});

// one-click EasyWorship import. With no argument it auto-detects installed libraries and returns
// the candidates; given chosen candidates it parses them into the same { songs, errors } shape.
ipcMain.handle('songs:easyworship', async (_e, chosen) => {
  const { findEasyWorshipDatabases, parseEasyWorshipDb } = require('./songimport');
  if (!Array.isArray(chosen)) return { candidates: findEasyWorshipDatabases() };
  const songs = [], errors = [];
  for (const c of chosen) {
    if (!c || typeof c.songsFile !== 'string') continue;
    const label = c.label || path.basename(path.dirname(c.songsFile));
    try {
      const list = parseEasyWorshipDb(c.songsFile);
      for (const x of list) songs.push(Object.assign(x, { file: label }));
      if (!list.length) errors.push({ file: label, error: 'No songs found' });
    } catch (e) {
      errors.push({ file: label, error: e.message });
    }
  }
  return { songs, errors };
});

// ---------------------------------------------------------------- presentations (PowerPoint, PDF)
// PDF bytes go to the control window, which draws each page with pdf.js; the pictures come back
// here and are stored with the media.
ipcMain.handle('present:check', () => {
  const { findLibreOffice } = require('./present');
  return { libreOffice: findLibreOffice() };
});
ipcMain.handle('present:pick', async () => {
  const { OFFICE_EXT, convertToPdf } = require('./present');
  // testing aid: LW_TEST_PRESENT_FILE=<path> skips the file dialog
  const r = process.env.LW_TEST_PRESENT_FILE ? { canceled: false, filePaths: [process.env.LW_TEST_PRESENT_FILE] } : await dialog.showOpenDialog(controlWin, {
    title: 'Import PowerPoint or PDF', properties: ['openFile'],
    filters: [{ name: 'Presentations and PDF', extensions: ['pdf', ...OFFICE_EXT] }, { name: 'PDF', extensions: ['pdf'] },
      { name: 'PowerPoint', extensions: OFFICE_EXT }]
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const file = r.filePaths[0];
  const name = path.basename(file, path.extname(file));
  if (/\.pdf$/i.test(file)) return { name, pdf: fs.readFileSync(file) };
  try {
    return { name, pdf: await convertToPdf(file), converted: true };
  } catch (e) {
    if (e.code === 'NO_LIBREOFFICE') return { name, error: 'NO_LIBREOFFICE' };
    throw e;
  }
});
ipcMain.handle('present:savePage', (_e, id, index, png) => {
  if (!/^[a-z0-9-]{4,40}$/i.test(String(id))) throw new Error('Bad presentation id');
  const dir = path.join(MEDIA_DIR, 'presentations', id);
  fs.mkdirSync(dir, { recursive: true });
  const name = `page-${String(index + 1).padStart(3, '0')}.png`;
  fs.writeFileSync(path.join(dir, name), Buffer.from(png));
  return `${ORIGIN}/media/presentations/${id}/${name}`;
});

// ---------------------------------------------------------------- motion backgrounds library
let backgrounds = null;
function bgList() {
  const l = backgrounds.list();
  // is Chromium decoding video on the graphics card? ('enabled' = hardware)
  try { l.videoDecode = app.getGPUFeatureStatus().video_decode; } catch { l.videoDecode = 'unknown'; }
  return l;
}
function setupBackgrounds() {
  const { Backgrounds } = require('./backgrounds');
  backgrounds = new Backgrounds({
    dataDir: DATA_DIR, mediaDir: MEDIA_DIR, origin: ORIGIN, ffmpeg: FFMPEG,
    BrowserWindow, safeStorage, bggenUrl: ORIGIN + '/bggen/bggen.html'
  });
  backgrounds.on('changed', () => toControl('bg:changed', bgList()));
}
// the built-in loops are made once, in the background, but never while recording or streaming
function makeBuiltinBackgrounds() {
  const busy = (recorder && ['starting', 'recording', 'stopping'].includes(recorder.status().state)) ||
    (streamer && !['idle', 'error', 'ended'].includes(streamer.status().state));
  if (busy) return setTimeout(makeBuiltinBackgrounds, 60000).unref();
  backgrounds.ensureBuiltins().catch(e => console.error('backgrounds', e));
}
const isFile = (p) => typeof p === 'string' && p.length < 1024 && fs.existsSync(p) && fs.statSync(p).isFile();
ipcMain.handle('bg:list', () => bgList());
ipcMain.handle('bg:import', (_e, paths, folder) => backgrounds.importFiles((Array.isArray(paths) ? paths : []).filter(isFile).slice(0, 100), folder));
ipcMain.handle('bg:importDialog', async (_e, folder) => {
  const r = await dialog.showOpenDialog(controlWin, {
    title: 'Import Motion Backgrounds', properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Videos (MP4, MOV)', extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv'] }]
  });
  if (r.canceled || !r.filePaths.length) return null;
  return backgrounds.importFiles(r.filePaths, folder);
});
ipcMain.handle('bg:update', (_e, id, patch) => backgrounds.update(String(id), patch || {}));
ipcMain.handle('bg:remove', (_e, id) => backgrounds.remove(String(id)));
ipcMain.handle('bg:builtins', (_e, force) => { backgrounds.ensureBuiltins({ force: !!force }); return true; });
ipcMain.handle('pexels:setKey', (_e, key) => backgrounds.setKey(key));
ipcMain.handle('pexels:search', (_e, q, page) => backgrounds.pexelsSearch(q, page));
ipcMain.handle('pexels:download', (_e, id, folder) => backgrounds.pexelsDownload(id, folder).then(x => x && x.id));

// ---------------------------------------------------------------- phone remote
function setupRemote() {
  remote = new Remote();
  remote.on('command', (c) => { if (controlWin && !controlWin.isDestroyed()) controlWin.webContents.send('remote:command', c); });
  remote.on('phones', () => { if (controlWin && !controlWin.isDestroyed()) controlWin.webContents.send('remote:status', remote.status()); });
  // pictures for the phones: the whole control window, or the projector output
  remote.capture = async (kind) => {
    let win = null;
    if (kind === 'output') {
      const w = outputs && outputs.windows.find(x => x.kind === 'projector' && !x.win.isDestroyed());
      win = w && w.win;
    } else win = controlWin;
    if (!win || win.isDestroyed() || win.isMinimized()) return null;
    let img = await win.webContents.capturePage();
    if (img.isEmpty()) return null;
    const max = kind === 'output' ? 960 : 1400;
    if (img.getSize().width > max) img = img.resize({ width: max, quality: 'good' });
    return img.toJPEG(kind === 'output' ? 70 : 65);
  };
}
ipcMain.handle('remote:configure', async (_e, cfg) => {
  cfg = cfg || {};
  if (!cfg.enabled) { await remote.stop(); return remote.status(); }
  return remote.start({ port: +cfg.port || 8090, pin: String(cfg.pin || '') });
});
ipcMain.handle('remote:status', () => remote.status());
ipcMain.handle('remote:qr', (_e, url) => remote.qr(String(url)));

// ---------------------------------------------------------------- Bible versions
// Built-in versions live in resources/bible, imported ones in userData/bibles. Each file starts with
// {"translation":"ABBR","name":"Full name", ...} so the list only reads the first bytes.
function bibleHeader(file) {
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(600);
  const n = fs.readSync(fd, buf, 0, 600, 0);
  fs.closeSync(fd);
  const head = buf.toString('utf8', 0, n);
  const t = /"translation"\s*:\s*"([^"]*)"/.exec(head), nm = /"name"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(head);
  return { abbrev: t ? t[1] : path.basename(file, '.json').toUpperCase(), name: nm ? JSON.parse('"' + nm[1] + '"') : '' };
}

function listBibles() {
  const out = [];
  const scan = (dir, builtin) => {
    if (!fs.existsSync(dir)) return;
    for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort()) {
      try {
        const h = bibleHeader(path.join(dir, f));
        if (out.some(b => b.abbrev === h.abbrev)) continue;
        out.push({ ...h, builtin, file: f, path: path.join(dir, f), url: `${ORIGIN}/${builtin ? 'bible' : 'userbible'}/${encodeURIComponent(f)}` });
      } catch { /* unreadable file */ }
    }
  };
  // a downloaded copy (e.g. WEB updated from eBible.org) takes the place of the built-in one
  scan(USER_BIBLE_DIR, false);
  scan(path.join(RES_DIR, 'bible'), true);
  // KJV first, then alphabetical
  return out.sort((a, b) => (a.abbrev === 'KJV' ? -1 : b.abbrev === 'KJV' ? 1 : a.abbrev.localeCompare(b.abbrev)));
}

const pendingBibles = new Map();   // token -> parsed Bible waiting for the operator to confirm

ipcMain.handle('bible:list', () => listBibles());

ipcMain.handle('bible:import', async () => {
  const r = await dialog.showOpenDialog(controlWin, {
    title: 'Import Bible versions', properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Bible files', extensions: ['vpc', 'vps', 'usfm', 'sfm', 'zip', 'xml', 'xmm', 'osis', 'zef', 'json', 'txt', 'csv', 'tsv', 'sqlite3', 'sqlite', 'db', 'SQLite3'] },
      { name: 'All files', extensions: ['*'] }
    ]
  });
  if (r.canceled || !r.filePaths.length) return null;
  const { parseBibleFile } = require('./bibleimport');
  const items = r.filePaths.map(fp => {
    const file = path.basename(fp);
    try {
      const parsed = parseBibleFile(fp);
      const token = crypto.randomBytes(8).toString('hex');
      pendingBibles.set(token, parsed);
      return { token, name: parsed.name, abbrev: parsed.abbrev, verses: parsed.verses, booksPresent: parsed.booksPresent, missing: parsed.missing, file };
    } catch (e) { return { file, error: e.message }; }
  });
  return { items };
});

ipcMain.handle('bible:install', (_e, token, abbrev, name, overwrite, extra) => {
  const parsed = pendingBibles.get(token);
  if (!parsed) throw new Error('Import expired, please choose the file again');
  abbrev = String(abbrev || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
  if (!abbrev) throw new Error('Enter a short name such as NIV');
  const existing = listBibles().find(b => b.abbrev === abbrev);
  if (existing && existing.builtin) throw new Error(`${abbrev} is a built-in version; choose another short name`);
  if (existing && !overwrite) return { exists: true };
  fs.mkdirSync(USER_BIBLE_DIR, { recursive: true });
  const file = path.join(USER_BIBLE_DIR, abbrev.toLowerCase() + '.json');
  writeJsonAtomic(file, { translation: abbrev, name: String(name || abbrev).slice(0, 120), books: parsed.books.map(b => ({ name: b.name, chapters: b.chapters })) });
  pendingBibles.delete(token);
  // licence statement, language, credit line and the Bible's own book names (USFM)
  extra = extra || {};
  if (bibles) bibles.setMeta(abbrev, {
    source: 'imported', licensed: !!extra.licensed, language: String(extra.language || 'Other').slice(0, 40),
    credit: String(extra.credit || abbrev).slice(0, 200), licence: String(extra.licence || '').slice(0, 4000),
    bookNames: parsed.bookNames ? bibles.localNames(parsed.bookNames) : null, installedAt: Date.now()
  });
  return { ok: true, abbrev };
});

ipcMain.handle('bible:remove', (_e, abbrev) => bibles.remove(String(abbrev)));

ipcMain.handle('app:info', () => ({
  version: app.getVersion(), dataDir: DATA_DIR, packaged: app.isPackaged,
  modelUrl: `${ORIGIN}/models/vosk-model-small-en-us.tar.gz`,
  modelPresent: fs.existsSync(path.join(RES_DIR, 'models', 'vosk-model-small-en-us.tar.gz')),
  biblePresent: fs.existsSync(path.join(RES_DIR, 'bible', 'kjv.json')),
  whisperPresent: whisper.available
}));

// ---------------------------------------------------------------- recording (FFmpeg in a child process)
function setupRecorder() {
  // LW_FFMPEG_CMD='["node.exe","scripts/fake-ffmpeg.js"]' swaps in a stand-in for testing
  const cmd = process.env.LW_FFMPEG_CMD ? JSON.parse(process.env.LW_FFMPEG_CMD) : [FFMPEG];
  recorder = new Recorder({
    ffmpegPath: cmd[0], ffmpegPrefix: cmd.slice(1),
    preload: path.join(__dirname, 'preload.js'),
    origin: ORIGIN,
    appVersion: app.getVersion(),
    // Documents\ScriptureFlow\Recordings\YYYY-MM-DD, or the old Documents\LiveWord folder if it has recordings
    // (LW_RECORDINGS_DIR overrides it for testing)
    rootDir: process.env.LW_RECORDINGS_DIR || recordingsRoot()
  });
  recorder.lastState = projectorState;
  recorder.on('status', st => toControl('rec:status', st));
  setInterval(() => { if (recorder) recorder.idleTick(); }, 2000).unref();

  streamer = new Streamer({
    recorder, preload: path.join(__dirname, 'preload.js'), origin: ORIGIN,
    keyFile: path.join(DATA_DIR, 'stream-keys.json')
  });
  streamer.lastState = projectorState;
  streamer.on('status', st => toControl('stream:status', st));

  archive = new Archive(recorder.rootDir);

  backup = new Backup({
    dataDir: DATA_DIR, mediaDir: MEDIA_DIR, bibleDir: USER_BIBLE_DIR, recordingsRoot: recorder.rootDir,
    queueFile: path.join(DATA_DIR, 'backup-queue.json'), isBusy
  });
  backup.on('status', st => toControl('backup:status', st));
  // after each service: queue its files, the schedules and the library for backup
  recorder.on('finished', ({ files }) => {
    const sched = readJson(storePath('schedule-current'), null);
    backup.enqueueService({ files, schedulePath: sched && sched.path && fs.existsSync(sched.path) ? sched.path : null });
  });

  updater = new Updater({ isBusy });
  updater.on('status', st => toControl('update:status', st));

  const settings = readJson(storePath('settings'), {}) || {};
  backup.configure(settings.backup || {});
  updater.configure(settings.updates || {});
}

function isBusy() {
  return (recorder && ['starting', 'settling', 'recording', 'stopping'].includes(recorder.state)) ||
    (streamer && streamer.state !== 'idle' && streamer.state !== 'error');
}

function toControl(channel, data) {
  if (controlWin && !controlWin.isDestroyed()) controlWin.webContents.send(channel, data);
}

// ---- streaming
ipcMain.handle('stream:info', () => ({ status: streamer.status(), keys: streamer.hasKeys(), services: SERVICES }));
ipcMain.handle('stream:setKey', (_e, id, key) => { streamer.setKey(String(id), key); return streamer.hasKeys(); });
ipcMain.handle('stream:start', async (_e, opts) => {
  try { return { ok: true, status: await streamer.start(opts || {}) }; }
  catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('stream:stop', async () => ({ ok: true, status: await streamer.stop() }));

// ---- live captions from the speech engine
ipcMain.on('captions:line', (_e, c) => {
  try { recorder.addCaption(c); } catch { /* ignore */ }
  try { streamer.caption(c); } catch { /* ignore */ }
});
ipcMain.on('captions:style', (_e, s) => { try { streamer.setCaptionStyle(s); } catch { /* ignore */ } });

// ---- sermon archive
ipcMain.handle('archive:list', (_e, query) => archive.list(query));
ipcMain.handle('archive:get', (_e, file) => archive.get(file));
ipcMain.handle('archive:update', (_e, file, fields) => archive.update(file, fields));
ipcMain.handle('archive:open', (_e, file) => {
  if (!archive.inside(file) || !fs.existsSync(file)) return 'Not found';
  return shell.openPath(path.resolve(file));
});

// ---- backup
ipcMain.handle('backup:status', () => backup.status());
ipcMain.handle('backup:configure', (_e, cfg) => backup.configure(cfg));
ipcMain.handle('backup:now', () => {
  const sched = readJson(storePath('schedule-current'), null);
  return backup.backupNow(sched && sched.path && fs.existsSync(sched.path) ? sched.path : null);
});
ipcMain.handle('backup:pickFolder', async () => {
  const r = await dialog.showOpenDialog(controlWin, { title: 'Choose the backup folder (a NAS, network share or Google Drive folder)', properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('backup:driveFolders', () => googleDriveFolders());

// ---- crash recovery: the control window saves its state every few seconds; a normal close marks it clean
const SESSION_FILE = () => path.join(DATA_DIR, 'session.json');
ipcMain.handle('session:load', () => {
  const s = readJson(SESSION_FILE(), null);
  return s ? { session: s, crashed: s.clean === false } : { session: null, crashed: false };
});
ipcMain.on('session:save', (_e, s) => {
  if (!s || typeof s !== 'object') return;
  try { writeJsonAtomic(SESSION_FILE(), Object.assign({}, s, { clean: false, savedAt: Date.now() })); } catch { /* next time */ }
});
function markSessionClean() {
  const s = readJson(SESSION_FILE(), null);
  if (s) { try { writeJsonAtomic(SESSION_FILE(), Object.assign(s, { clean: true })); } catch { /* ignore */ } }
}

// ---- updates
ipcMain.handle('update:configure', (_e, cfg) => updater.configure(cfg));
ipcMain.handle('update:check', () => updater.check(true));
ipcMain.handle('update:install', () => { updater.install(); return true; });
ipcMain.handle('rec:info', () => ({ available: recorder.available(), status: recorder.status(), rootDir: recorder.rootDir }));
ipcMain.handle('rec:encoder', () => recorder.detectEncoder());
ipcMain.handle('rec:disk', (_e, opts) => recorder.diskInfo(opts || {}));
ipcMain.handle('rec:start', async (_e, opts) => {
  try { return { ok: true, status: await recorder.start(opts || {}) }; }
  catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('rec:stop', async () => {
  try { return { ok: true, status: await recorder.stop() }; }
  catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.on('rec:audio', (_e, buf) => {
  // the mixer audio feeds both the recording and the stream
  if (recorder) { try { recorder.writeAudio(buf); } catch { /* recorder reports */ } }
  if (streamer) { try { streamer.writeAudio(Buffer.from(buf)); } catch { /* streamer reports */ } }
});
ipcMain.handle('rec:openFolder', (_e, which) => {
  const dir = which === 'root' ? recorder.rootDir : (recorder.dir || recorder.folderFor());
  fs.mkdirSync(dir, { recursive: true });
  return shell.openPath(dir);
});
ipcMain.handle('rec:showFile', (_e, file) => {
  // only files inside the recordings folder
  const full = path.resolve(String(file || ''));
  if (full.startsWith(path.resolve(recorder.rootDir) + path.sep) && fs.existsSync(full)) shell.showItemInFolder(full);
});

// ---------------------------------------------------------------- whisper speech engine
ipcMain.handle('whisper:start', async () => { await whisper.start(); return true; });
ipcMain.handle('whisper:stop', () => { whisper.stop(); return true; });
ipcMain.handle('whisper:transcribe', (_e, pcm, prompt) => whisper.transcribe(pcm, prompt));
// graphics card or processor, and which model (larger ones are downloaded when chosen)
ipcMain.handle('whisper:info', () => whisper.info());
ipcMain.handle('whisper:configure', (_e, o) => whisper.configure(o));
ipcMain.handle('whisper:download', (_e, id) => whisper.download(String(id), (u, o) => net.fetch(u, o), (mid, f) => {
  if (controlWin && !controlWin.isDestroyed()) controlWin.webContents.send('whisper:progress', { id: mid, fraction: f });
}));
ipcMain.handle('whisper:removeModel', (_e, id) => whisper.removeModel(String(id)));
ipcMain.handle('whisper:downloadCuda', () => whisper.downloadCuda((u, o) => net.fetch(u, o), (f) => {
  if (controlWin && !controlWin.isDestroyed()) controlWin.webContents.send('whisper:progress', { id: 'engine-cuda', fraction: f });
}));
ipcMain.handle('whisper:removeCuda', () => whisper.removeCuda());

// ---------------------------------------------------------------- Deepgram (cloud speech, optional)
// The key goes renderer -> main when typed in, and is never sent back.
const { DeepgramService } = require('./deepgram');
const deepgram = new DeepgramService({
  dataDir: DATA_DIR, safeStorage,
  send: (ch, data) => { if (controlWin && !controlWin.isDestroyed()) controlWin.webContents.send(ch, data); },
  // tests: LW_DEEPGRAM_FAKE="John chapter three verse sixteen" answers with that text instead of Deepgram
  WebSocketImpl: process.env.LW_DEEPGRAM_FAKE ? require('./deepgram-fake').fakeDeepgram(process.env.LW_DEEPGRAM_FAKE) : undefined
});
ipcMain.handle('deepgram:info', () => deepgram.info());
ipcMain.handle('deepgram:setKey', (_e, key) => deepgram.setKey(key));
ipcMain.handle('deepgram:test', (_e, key) => deepgram.test(key));
ipcMain.handle('deepgram:start', (_e, o) => deepgram.start(o));
ipcMain.handle('deepgram:stop', () => { deepgram.stop(); return true; });
ipcMain.on('deepgram:audio', (_e, pcm) => deepgram.audio(pcm));

// ---------------------------------------------------------------- detection log
// Every phrase the speech engine heard, with the references found, one file per day (kept 30 days),
// so missed verses can be looked at after a service. Stays on this computer.
const DETECT_LOG_DIR = path.join(DATA_DIR, 'detection-log');
const dayName = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;   // local date
let detectLogPruned = false;
ipcMain.handle('detectlog:add', (_e, entry) => {
  if (!entry || typeof entry !== 'object') return false;
  fs.mkdirSync(DETECT_LOG_DIR, { recursive: true });
  const line = JSON.stringify({
    t: Date.now(), text: String(entry.text || '').slice(0, 2000), refs: (Array.isArray(entry.refs) ? entry.refs : []).slice(0, 20).map(String),
    ms: Math.round(+entry.ms || 0), dur: Math.round(+entry.dur || 0),
    engine: String(entry.engine || (whisper.running ? `${whisper.running.modelId} · ${whisper.running.gpu ? `${whisper.running.gpuName} (${whisper.running.backend})` : 'processor'}` : '')).slice(0, 80)
  });
  fs.appendFileSync(path.join(DETECT_LOG_DIR, dayName(new Date()) + '.jsonl'), line + '\n');
  if (!detectLogPruned) {
    detectLogPruned = true;
    const cutoff = dayName(new Date(Date.now() - 30 * 86400000));
    for (const f of fs.readdirSync(DETECT_LOG_DIR)) if (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) && f.slice(0, 10) < cutoff) { try { fs.unlinkSync(path.join(DETECT_LOG_DIR, f)); } catch { /* in use */ } }
  }
  return true;
});
ipcMain.handle('detectlog:days', () => {
  try { return fs.readdirSync(DETECT_LOG_DIR).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).map(f => f.slice(0, 10)).sort().reverse(); } catch { return []; }
});
ipcMain.handle('detectlog:read', (_e, day) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day))) return [];
  try {
    return fs.readFileSync(path.join(DETECT_LOG_DIR, day + '.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
});
ipcMain.handle('detectlog:open', () => { fs.mkdirSync(DETECT_LOG_DIR, { recursive: true }); return shell.openPath(DETECT_LOG_DIR); });
app.on('will-quit', () => { whisper.stop(); try { deepgram.stop(); } catch { /* not started */ } });

// ---------------------------------------------------------------- speaker profiles
// The renderer builds a LWProfile from the raw files; here we only read them from disk.
ipcMain.handle('profile:list', () => profiles.list().map(p => ({ id: p.id, name: p.name })));
ipcMain.handle('profile:get', (_e, id) => profiles.rawFor(id));

// ---------------------------------------------------------------- optional AI verse finder
ipcMain.handle('ai:status', () => ({ hasKey: ai.hasKey(), model: CLAUDE_MODEL }));
ipcMain.handle('ai:setKey', (_e, key) => ai.setKey(key));
ipcMain.handle('ai:find', (_e, opts) => ai.find(opts || {}));
ipcMain.handle('ai:ollamaModels', (_e, url) => ai.ollamaModels(url));

ipcMain.handle('app:openDataFolder', () => shell.openPath(app.getPath('userData')));

// ---------------------------------------------------------------- displays
function listDisplays() {
  const primary = screen.getPrimaryDisplay();
  return allDisplays().map((d, i) => ({
    id: d.id,
    label: `${i + 1}: ${d.label || 'Display'} (${d.size.width}×${d.size.height})${d.id === primary.id ? ' – primary' : ''}`,
    primary: d.id === primary.id,
    bounds: d.bounds
  }));
}

ipcMain.handle('displays:list', () => listDisplays());

// ---------------------------------------------------------------- outputs (projector, stage, stream)
function setupOutputs() {
  outputs = new Outputs({ origin: ORIGIN, preload: path.join(__dirname, 'preload.js') });
  outputs.on('status', (st) => {
    if (controlWin && !controlWin.isDestroyed()) {
      controlWin.webContents.send('outputs:status', st);
      controlWin.webContents.send('projector:status', { open: st.open });
    }
  });
  outputs.on('shown', () => { if (controlWin && !controlWin.isDestroyed()) controlWin.focus(); });
}

// opts: {roles: {displayId: 'projector'|'stage'|'none'}, displayId (fallback projector), windowed}
ipcMain.handle('projector:open', (_e, opts) => outputs.open(opts || {}));
ipcMain.handle('projector:close', () => outputs.close());
ipcMain.handle('outputs:status', () => outputs.status());
ipcMain.handle('outputs:stream', (_e, cfg) => outputs.setStream(cfg || {}));
// Windows Firewall: other devices need to connect in for the NDI picture and the phone remote
ipcMain.handle('firewall:check', () => require('./firewall').check(process.execPath));
ipcMain.handle('firewall:allow', async () => {
  try { return await require('./firewall').allow(process.execPath); }
  catch (e) { slog('firewall allow: ' + e.message); return Object.assign(await require('./firewall').check(process.execPath), { declined: true }); }
});
ipcMain.on('projector:state', (_e, state) => {
  projectorState = state;
  try { outputs.sendState(state); } catch (e) { console.error('outputs', e); }
  if (recorder) { try { recorder.stateChanged(state); } catch (e) { console.error('recorder', e); } }
  if (streamer) { try { streamer.stateChanged(state); } catch (e) { console.error('streamer', e); } }
  if (remote) { try { remote.setOutput(state); } catch (e) { console.error('remote', e); } }
});
// the stage display (confidence monitor): current/next slide, timer, message
ipcMain.on('stage:state', (_e, st) => {
  try { outputs.sendStage(st); } catch (e) { console.error('outputs', e); }
  if (remote) { try { remote.setStage(st); } catch (e) { console.error('remote', e); } }
});
ipcMain.handle('stage:getState', () => outputs && outputs.stageState);
// a media file that failed to load on an output: tell the operator, the output keeps running
ipcMain.on('output:mediaError', (_e, info) => {
  if (controlWin && !controlWin.isDestroyed()) controlWin.webContents.send('output:mediaError', info);
});
ipcMain.handle('projector:getState', () => projectorState);
// keys pressed while the output window has focus are forwarded to the control window
ipcMain.on('projector:key', (_e, key) => {   // from projector, stage and stream windows
  if (controlWin && !controlWin.isDestroyed()) controlWin.webContents.send('projector:key', key);
});

// ---------------------------------------------------------------- control window
function createControlWindow() {
  const settings = readJson(storePath('settings'), {}) || {};
  const wb = settings.windowBounds;
  controlWin = new BrowserWindow({
    width: wb?.width || 1440,
    height: wb?.height || 900,
    x: wb?.x, y: wb?.y,
    minWidth: 1100,
    minHeight: 700,
    title: 'ScriptureFlow',
    backgroundColor: '#15171c',
    show: false,
    icon: app.isPackaged ? undefined : path.join(__dirname, '..', '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,             // the Browser tab (locked down in browser.js)
      backgroundThrottling: false   // keep speech recognition running when minimised
    }
  });
  controlWin.setMenu(null);
  if (settings.windowMaximized !== false) controlWin.maximize();
  controlWin.loadURL(`${ORIGIN}/renderer/index.html`);
  controlWin.once('ready-to-show', () => { controlWin.show(); controlWinShown = true; slog('window shown'); });
  // the page never finished loading: show the window anyway (it may show the error) and note it
  setTimeout(() => {
    if (controlWin && !controlWin.isDestroyed() && !controlWin.isVisible()) { slog('page did not load within 20 s: showing the window anyway'); controlWin.show(); controlWinShown = true; }
  }, 20000).unref();
  controlWin.webContents.on('did-fail-load', (_e, code, desc, url) => slog(`page failed to load: ${code} ${desc} ${url}`));
  // if the page crashes, reload it: it reopens the schedule on the same slide (crash recovery)
  controlWin.webContents.on('render-process-gone', (_e, d) => {
    slog('page process ended: ' + d.reason + ' ' + (d.exitCode || ''));
    if (d.reason === 'clean-exit') return;
    setTimeout(() => { if (controlWin && !controlWin.isDestroyed()) controlWin.loadURL(`${ORIGIN}/renderer/index.html`); }, 500);
  });

  controlWin.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    // F12 is the panic key (handled in the page); developer tools are Ctrl+Shift+I
    if (input.control && input.shift && input.key.toLowerCase() === 'i') {
      controlWin.webContents.toggleDevTools(); event.preventDefault();
    } else if (input.control && input.key.toLowerCase() === 'r' && !app.isPackaged) {
      controlWin.webContents.reload(); event.preventDefault();
    }
  });

  controlWin.on('close', () => {
    markSessionClean();
    // remember window placement
    try {
      const s = readJson(storePath('settings'), {}) || {};
      s.windowMaximized = controlWin.isMaximized();
      if (!controlWin.isMaximized()) s.windowBounds = controlWin.getBounds();
      writeJsonAtomic(storePath('settings'), s);
    } catch { /* ignore */ }
  });
  controlWin.on('closed', () => {
    controlWin = null;
    if (outputs) outputs.shutdown();
    if (remote) remote.stop();
    if (backgrounds) backgrounds.stop();
    // finish any recording (closes its hidden windows), then quit
    const done = () => app.quit();
    Promise.all([recorder && recorder.shutdown(), streamer && streamer.shutdown()]).then(done, done);
  });

  // Open external links in the default browser, never inside the app.
  controlWin.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

function setupPermissions() {
  const ses = session.defaultSession;
  const allowed = new Set(['media', 'audioCapture', 'mediaKeySystem', 'display-capture']);   // display-capture: desktop audio
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const fromApp = (details.requestingUrl || wc.getURL()).startsWith(ORIGIN);
    callback(fromApp && allowed.has(permission));
  });
  ses.setPermissionCheckHandler((wc, permission, origin) => {
    return (origin || '').startsWith(ORIGIN) && allowed.has(permission);
  });
  // Desktop audio: the control window asks for the screen with sound and gets the sound of
  // everything playing on this computer (Windows loopback). The picture is a requirement of the
  // API only; the window stops that track at once. No picker is shown, and only the app may ask.
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const fromApp = controlWin && !controlWin.isDestroyed() && request.frame && request.frame === controlWin.webContents.mainFrame;
      if (!fromApp || !request.audioRequested) return callback({});
      const [src] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
      if (!src) return callback({});
      callback({ video: src, audio: 'loopback' });
    } catch {
      callback({});
    }
  }, { useSystemPicker: false });
}

app.on('child-process-gone', (_e, d) => slog(`${d.type} process ended: ${d.reason} ${d.exitCode || ''}`));
app.whenReady().then(() => {
  if (isSecondInstance) return;
  slog('ready');
  try { startApp(); } catch (e) { startupError('start-up', e); }
});
function startApp() {
  if (process.env.LW_FAIL_START) throw new Error('Test start-up failure');   // tests only
  // first start on a new PC: make the data folders before anything opens files in them
  for (const d of [DATA_DIR, MEDIA_DIR, USER_BIBLE_DIR]) {
    try { fs.mkdirSync(d, { recursive: true }); } catch (e) { slog('could not create ' + d + ': ' + e.message); }
  }
  // Windows/Linux: no menu bar (the app drives everything from its own UI). macOS always shows a menu
  // bar for the focused app, and an empty one disables the standard Cmd+C/V/X/A and Cmd+Q shortcuts, so
  // give it a minimal standard menu built from roles.
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: 'appMenu' },
      { role: 'editMenu' },
      { label: 'View', submenu: [{ role: 'togglefullscreen' }, { role: 'toggleDevTools' }] },
      { role: 'windowMenu' }
    ]));
  } else {
    Menu.setApplicationMenu(null);
  }
  registerAppProtocol();
  setupPermissions();
  setupRecorder();
  setupOutputs();
  setupRemote();
  setupBackgrounds();
  setupBrowser({ getControlWin: () => controlWin, importMediaFile, IMAGE_EXT, VIDEO_EXT });
  bibles = setupBibles({
    ipcMain, dataDir: DATA_DIR, userBibleDir: USER_BIBLE_DIR, resDir: RES_DIR, safeStorage, writeJsonAtomic,
    listLocalFiles: listBibles, fetch: (u, o) => net.fetch(u, o),
    // development: API.Bible settings may come from .env (never packaged; Settings override it)
    envFile: app.isPackaged ? null : path.join(__dirname, '..', '..', '.env'),
    notify: (ch, data) => { if (controlWin && !controlWin.isDestroyed()) controlWin.webContents.send(ch, data); }
  });
  if (bibles.cache && bibles.cache.problem) slog('Bible cache: ' + bibles.cache.problem);
  // make the built-in motion backgrounds a little after start-up (tests: only with LW_BGGEN=1)
  if (!process.env.LW_SCREENSHOT || process.env.LW_BGGEN) setTimeout(makeBuiltinBackgrounds, process.env.LW_BGGEN ? 500 : 8000).unref();
  createControlWindow();

  const notifyDisplays = () => {
    if (controlWin) controlWin.webContents.send('displays:changed', listDisplays());
    clearTimeout(notifyDisplays.t);
    notifyDisplays.t = setTimeout(() => outputs.displaysChanged(), 1500);   // reopen with the same roles
  };
  screen.on('display-added', notifyDisplays);
  screen.on('display-removed', notifyDisplays);
  screen.on('display-metrics-changed', notifyDisplays);

  if (process.env.LW_SELFTEST) runSelfTest(process.env.LW_SELFTEST);
  if (process.env.LW_SCREENSHOT) runScreenshot(process.env.LW_SCREENSHOT);
  if (process.env.LW_BENCH) runBench(process.env.LW_BENCH);
}

// LW_SCREENSHOT=<folder> electron .  -> saves screenshots of the control and output windows.
// LW_SCRIPT=<js> runs in the control window first (to set up a scene).
function runScreenshot(dir) {
  controlWin.webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 3) console.log('[renderer error]', e.message); });
  controlWin.webContents.once('did-finish-load', async () => {
    try {
      await controlWin.webContents.executeJavaScript('window.LWReady');
      if (process.env.LW_SCRIPT) await controlWin.webContents.executeJavaScript(process.env.LW_SCRIPT);
      await new Promise(r => setTimeout(r, 2500));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'control.png'), (await controlWin.webContents.capturePage()).toPNG());
      const done = new Set();
      for (const w of outputs.windows) {
        const name = w.kind === 'stage' ? 'stage.png' : 'output.png';
        if (w.win.isDestroyed() || done.has(name)) continue;
        done.add(name);
        fs.writeFileSync(path.join(dir, name), (await w.win.webContents.capturePage()).toPNG());
      }
      if (outputs.streamWin && !outputs.streamWin.isDestroyed()) {
        fs.writeFileSync(path.join(dir, 'stream-output.png'), (await outputs.streamWin.webContents.capturePage()).toPNG());
      }
      console.log('SCREENSHOTS SAVED ' + dir);
    } catch (e) { console.log('SCREENSHOT ERROR ' + e.message); }
    app.exit(0);
  });
}

app.on('window-all-closed', () => app.quit());

// ---------------------------------------------------------------- self test (development aid)
// LW_SELFTEST=<path to wav> electron .   -> runs the audio file through speech recognition
// and verse detection, prints the result and exits.
function runSelfTest(wavPath) {
  const wavName = 'selftest' + path.extname(wavPath);
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  fs.copyFileSync(wavPath, path.join(MEDIA_DIR, wavName));
  controlWin.webContents.on('console-message', (e) => {
    if (e.message) console.log('[renderer]', e.message);
  });
  controlWin.webContents.once('did-finish-load', async () => {
    try {
      const result = await controlWin.webContents.executeJavaScript(`window.LWReady.then(() => window.LWDetect.selfTest('${ORIGIN}/media/${wavName}'))`);
      console.log('SELFTEST RESULT ' + JSON.stringify(result, null, 2));
    } catch (e) {
      console.log('SELFTEST ERROR ' + e.message);
    }
    app.exit(0);
  });
}

// LW_BENCH=<folder of audio clips> electron .  -> transcribes each clip and prints JSON results.
function runBench(dir) {
  const files = fs.readdirSync(dir).filter(f => /\.(wav|mp3)$/i.test(f)).sort();
  controlWin.webContents.once('did-finish-load', async () => {
    try {
      const urls = files.map(f => `${ORIGIN}/bench/${encodeURIComponent(f)}`);
      const result = await controlWin.webContents.executeJavaScript(
        `window.LWReady.then(() => { window.LWDetect.configure({ engine: ${JSON.stringify(process.env.LW_ENGINE || 'whisper')} }); return window.LWDetect.bench(${JSON.stringify(urls)}); })`);
      console.log('BENCH ' + JSON.stringify(result.map((r, i) => ({ file: files[i], ...r }))));
    } catch (e) { console.log('BENCH ERROR ' + e.message); }
    app.exit(0);
  });
}
