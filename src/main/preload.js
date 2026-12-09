// Bridge between the sandboxed pages and the main process.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('lw', {
  // storage
  load: (name) => ipcRenderer.invoke('store:load', name),
  save: (name, data) => ipcRenderer.invoke('store:save', name, data),
  // files
  saveSchedule: (schedule, path) => ipcRenderer.invoke('schedule:saveAs', schedule, path),
  openSchedule: () => ipcRenderer.invoke('schedule:open'),
  importSongText: () => ipcRenderer.invoke('songs:importText'),
  exportSongs: (songs) => ipcRenderer.invoke('songs:export', songs),
  importSongLibrary: () => ipcRenderer.invoke('songs:importLibrary'),
  pickMedia: () => ipcRenderer.invoke('media:pick'),
  importMedia: (kind) => ipcRenderer.invoke('media:import', kind),
  appInfo: () => ipcRenderer.invoke('app:info'),
  listBibles: () => ipcRenderer.invoke('bible:list'),
  importBible: () => ipcRenderer.invoke('bible:import'),
  installBible: (token, abbrev, name, overwrite) => ipcRenderer.invoke('bible:install', token, abbrev, name, overwrite),
  removeBible: (abbrev) => ipcRenderer.invoke('bible:remove', abbrev),
  openDataFolder: () => ipcRenderer.invoke('app:openDataFolder'),
  // optional AI verse finder (Claude API or local Ollama)
  aiStatus: () => ipcRenderer.invoke('ai:status'),
  aiSetKey: (key) => ipcRenderer.invoke('ai:setKey', key),
  aiFind: (opts) => ipcRenderer.invoke('ai:find', opts),
  aiOllamaModels: (url) => ipcRenderer.invoke('ai:ollamaModels', url),
  // whisper speech engine
  whisperStart: () => ipcRenderer.invoke('whisper:start'),
  whisperStop: () => ipcRenderer.invoke('whisper:stop'),
  whisperTranscribe: (pcm, prompt) => ipcRenderer.invoke('whisper:transcribe', pcm, prompt),
  // displays & projector
  listDisplays: () => ipcRenderer.invoke('displays:list'),
  onDisplaysChanged: (cb) => ipcRenderer.on('displays:changed', (_e, d) => cb(d)),
  openProjector: (opts) => ipcRenderer.invoke('projector:open', opts),
  closeProjector: () => ipcRenderer.invoke('projector:close'),
  onProjectorStatus: (cb) => ipcRenderer.on('projector:status', (_e, s) => cb(s)),
  sendProjectorState: (state) => ipcRenderer.send('projector:state', state),
  getProjectorState: () => ipcRenderer.invoke('projector:getState'),
  onProjectorState: (cb) => ipcRenderer.on('projector:state', (_e, s) => cb(s)),
  // recording
  recInfo: () => ipcRenderer.invoke('rec:info'),
  recEncoder: () => ipcRenderer.invoke('rec:encoder'),
  recDisk: (opts) => ipcRenderer.invoke('rec:disk', opts),
  recStart: (opts) => ipcRenderer.invoke('rec:start', opts),
  recStop: () => ipcRenderer.invoke('rec:stop'),
  recAudio: (buf) => ipcRenderer.send('rec:audio', buf),
  recOpenFolder: (which) => ipcRenderer.invoke('rec:openFolder', which),
  recShowFile: (file) => ipcRenderer.invoke('rec:showFile', file),
  onRecStatus: (cb) => ipcRenderer.on('rec:status', (_e, s) => cb(s)),
  // streaming
  streamInfo: () => ipcRenderer.invoke('stream:info'),
  streamSetKey: (id, key) => ipcRenderer.invoke('stream:setKey', id, key),
  streamStart: (opts) => ipcRenderer.invoke('stream:start', opts),
  streamStop: () => ipcRenderer.invoke('stream:stop'),
  onStreamStatus: (cb) => ipcRenderer.on('stream:status', (_e, s) => cb(s)),
  // captions: lines from the speech engine (control window) -> stream page, recording .srt
  sendCaption: (c) => ipcRenderer.send('captions:line', c),
  setCaptionStyle: (s) => ipcRenderer.send('captions:style', s),
  onCaptionLine: (cb) => ipcRenderer.on('captions:line', (_e, c) => cb(c)),
  onCaptionStyle: (cb) => ipcRenderer.on('captions:style', (_e, s) => cb(s)),
  // archive of past services
  archiveList: (query) => ipcRenderer.invoke('archive:list', query),
  archiveGet: (file) => ipcRenderer.invoke('archive:get', file),
  archiveUpdate: (file, fields) => ipcRenderer.invoke('archive:update', file, fields),
  archiveOpen: (file) => ipcRenderer.invoke('archive:open', file),
  // backup
  backupStatus: () => ipcRenderer.invoke('backup:status'),
  backupConfigure: (cfg) => ipcRenderer.invoke('backup:configure', cfg),
  backupNow: () => ipcRenderer.invoke('backup:now'),
  backupPickFolder: () => ipcRenderer.invoke('backup:pickFolder'),
  backupDriveFolders: () => ipcRenderer.invoke('backup:driveFolders'),
  onBackupStatus: (cb) => ipcRenderer.on('backup:status', (_e, s) => cb(s)),
  // crash recovery + updates
  sessionLoad: () => ipcRenderer.invoke('session:load'),
  sessionSave: (s) => ipcRenderer.send('session:save', s),
  updateConfigure: (cfg) => ipcRenderer.invoke('update:configure', cfg),
  updateCheck: () => ipcRenderer.invoke('update:check'),
  updateInstall: () => ipcRenderer.invoke('update:install'),
  onUpdateStatus: (cb) => ipcRenderer.on('update:status', (_e, s) => cb(s)),
  // outputs: display roles, stage display, stream output (window + NDI)
  outputsStatus: () => ipcRenderer.invoke('outputs:status'),
  setStreamOutput: (cfg) => ipcRenderer.invoke('outputs:stream', cfg),
  onOutputsStatus: (cb) => ipcRenderer.on('outputs:status', (_e, s) => cb(s)),
  sendStageState: (st) => ipcRenderer.send('stage:state', st),
  getStageState: () => ipcRenderer.invoke('stage:getState'),
  onStageState: (cb) => ipcRenderer.on('stage:state', (_e, s) => cb(s)),
  reportMediaError: (info) => ipcRenderer.send('output:mediaError', info),
  onMediaError: (cb) => ipcRenderer.on('output:mediaError', (_e, i) => cb(i)),
  // song import from other programs
  importSongFiles: () => ipcRenderer.invoke('songs:importFiles'),
  // PowerPoint / PDF
  presentCheck: () => ipcRenderer.invoke('present:check'),
  presentPick: () => ipcRenderer.invoke('present:pick'),
  presentSavePage: (id, index, png) => ipcRenderer.invoke('present:savePage', id, index, png),
  // phone remote
  remoteConfigure: (cfg) => ipcRenderer.invoke('remote:configure', cfg),
  // motion backgrounds
  bgList: () => ipcRenderer.invoke('bg:list'),
  bgImport: (paths, folder) => ipcRenderer.invoke('bg:import', paths, folder),
  bgImportDialog: (folder) => ipcRenderer.invoke('bg:importDialog', folder),
  bgUpdate: (id, patch) => ipcRenderer.invoke('bg:update', id, patch),
  bgRemove: (id) => ipcRenderer.invoke('bg:remove', id),
  bgBuiltins: (force) => ipcRenderer.invoke('bg:builtins', force),
  onBgChanged: (cb) => ipcRenderer.on('bg:changed', (_e, l) => cb(l)),
  pexelsSetKey: (key) => ipcRenderer.invoke('pexels:setKey', key),
  pexelsSearch: (q, page) => ipcRenderer.invoke('pexels:search', q, page),
  pexelsDownload: (id, folder) => ipcRenderer.invoke('pexels:download', id, folder),
  // the path of a file dropped on the window
  pathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch { return ''; } },
  remoteStatus: () => ipcRenderer.invoke('remote:status'),
  remoteQr: (url) => ipcRenderer.invoke('remote:qr', url),
  onRemoteCommand: (cb) => ipcRenderer.on('remote:command', (_e, c) => cb(c)),
  onBrowserMedia: (cb) => ipcRenderer.on('browser:media', (_e, m) => cb(m)),
  onBrowserSong: (cb) => ipcRenderer.on('browser:song', (_e, s) => cb(s)),
  onBrowserStatus: (cb) => ipcRenderer.on('browser:status', (_e, s) => cb(s)),
  onRemoteStatus: (cb) => ipcRenderer.on('remote:status', (_e, s) => cb(s)),
  sendProjectorKey: (key) => ipcRenderer.send('projector:key', key),
  onProjectorKey: (cb) => ipcRenderer.on('projector:key', (_e, k) => cb(k))
});
