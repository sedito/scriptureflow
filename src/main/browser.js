// The Browser tab: a web page inside the control window (<webview>) for finding songs, pictures and
// videos quickly. It runs in its own session ('persist:sfbrowser'), sandboxed, with no access to the
// app: no preload, no Node, no camera or microphone. Right-click a picture or video to add it to the
// Media library, or selected text to start a new song. Only pictures and videos can be downloaded,
// and only into the Media library.
'use strict';
const { app, session, Menu, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

const PARTITION = 'persist:sfbrowser';
const MIME_EXT = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/x-m4v': 'm4v', 'video/ogg': 'ogv'
};

function setupBrowser({ getControlWin, importMediaFile, IMAGE_EXT, VIDEO_EXT }) {
  const send = (ch, data) => { const w = getControlWin(); if (w && !w.isDestroyed()) w.webContents.send(ch, data); };
  const ses = session.fromPartition(PARTITION);
  // look like ordinary Chrome (some sites refuse unknown browsers)
  ses.setUserAgent(ses.getUserAgent().replace(/\s?Electron\/\S+/i, '').replace(/\s?(ScriptureFlow|scriptureflow|LiveWord|liveword)\/\S+/g, ''));
  // web pages get nothing: no camera, microphone, location, notifications... (full-screen video is fine)
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'fullscreen'));
  ses.setPermissionCheckHandler((_wc, permission) => permission === 'fullscreen');

  // downloads: pictures and videos go into the Media library; anything else is refused
  const dlDir = path.join(os.tmpdir(), 'scriptureflow-downloads');
  ses.on('will-download', (_e, item) => {
    const mime = (item.getMimeType() || '').split(';')[0].trim().toLowerCase();
    let name = item.getFilename() || 'download';
    let ext = path.extname(name).slice(1).toLowerCase();
    if (!IMAGE_EXT.includes(ext) && !VIDEO_EXT.includes(ext)) {
      ext = MIME_EXT[mime] || '';
      if (ext) name = (path.basename(name, path.extname(name)) || 'download') + '.' + ext;
    }
    if (!ext || (!IMAGE_EXT.includes(ext) && !VIDEO_EXT.includes(ext))) {
      item.cancel();
      send('browser:status', { error: 'Only pictures and videos can be added to the Media library' + (name ? ' (“' + name + '” is neither)' : '') + '.' });
      return;
    }
    fs.mkdirSync(dlDir, { recursive: true });
    const file = path.join(dlDir, Date.now() + '-' + name.replace(/[\\/:*?"<>|]+/g, '_').slice(-120));
    item.setSavePath(file);
    send('browser:status', { text: 'Downloading “' + name + '”…' });
    item.on('updated', (_ev, state) => {
      const total = item.getTotalBytes(), got = item.getReceivedBytes();
      if (state === 'progressing' && total) send('browser:status', { text: `Downloading “${name}” ${Math.round(got / total * 100)}%` });
    });
    item.once('done', async (_ev, state) => {
      if (state !== 'completed') { send('browser:status', { error: 'The download of “' + name + '” did not finish.' }); return; }
      try {
        const m = await importMediaFile(file);
        m.name = path.basename(name, path.extname(name)).replace(/[-_]+/g, ' ').trim() || m.name;
        send('browser:media', m);
      } catch (e) { send('browser:status', { error: 'Could not add “' + name + '”: ' + e.message }); }
      fs.promises.unlink(file).catch(() => {});
    });
  });

  app.on('web-contents-created', (_e, contents) => {
    // only the control window may hold a web view, and only this locked-down kind
    contents.on('will-attach-webview', (ev, prefs, params) => {
      const w = getControlWin();
      if (!w || contents !== w.webContents || params.partition !== PARTITION || !/^(https?:|about:blank)/.test(params.src || 'about:blank')) {
        ev.preventDefault(); return;
      }
      delete prefs.preload;
      Object.assign(prefs, { nodeIntegration: false, nodeIntegrationInSubFrames: false, contextIsolation: true, sandbox: true, webSecurity: true, javascript: true });
    });
    if (contents.getType() !== 'webview') return;
    const guest = contents;
    // pop-ups open in the same view; only web addresses
    guest.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) guest.loadURL(url); return { action: 'deny' }; });
    guest.on('will-navigate', (ev, url) => { if (!/^(https?:|about:blank)/i.test(url)) ev.preventDefault(); });
    // F12 (panic) works while the page has the keyboard
    guest.on('before-input-event', (ev, input) => {
      if (input.type === 'keyDown' && input.key === 'F12') { ev.preventDefault(); send('projector:key', { key: 'F12' }); }
    });
    guest.on('context-menu', (_ev, p) => {
      const items = [];
      const httpish = (u) => /^(https?:|data:image\/)/i.test(u || '');
      const isMediaLink = (u) => { try { const e = path.extname(new URL(u).pathname).slice(1).toLowerCase(); return IMAGE_EXT.includes(e) || VIDEO_EXT.includes(e); } catch { return false; } };
      if (p.mediaType === 'image' && httpish(p.srcURL)) items.push({ label: 'Add picture to Media', click: () => guest.downloadURL(p.srcURL) });
      if (p.mediaType === 'video') {
        if (/^https?:/i.test(p.srcURL)) items.push({ label: 'Add video to Media', click: () => guest.downloadURL(p.srcURL) });
        else items.push({ label: 'This video is streamed and can’t be downloaded', enabled: false });
      }
      if (p.linkURL && isMediaLink(p.linkURL)) items.push({ label: 'Add linked picture/video to Media', click: () => guest.downloadURL(p.linkURL) });
      const sel = (p.selectionText || '').trim();
      if (sel) {
        if (items.length) items.push({ type: 'separator' });
        items.push({ label: 'New song from selected text', click: () => send('browser:song', { text: p.selectionText, title: guest.getTitle() }) });
        items.push({ label: 'Copy', click: () => clipboard.writeText(p.selectionText) });
      }
      if (p.isEditable) {
        if (items.length) items.push({ type: 'separator' });
        items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' });
      }
      if (p.linkURL && /^https?:/i.test(p.linkURL)) {
        if (items.length) items.push({ type: 'separator' });
        items.push({ label: 'Copy link address', click: () => clipboard.writeText(p.linkURL) });
      }
      if (items.length) items.push({ type: 'separator' });
      items.push({ label: 'Back', enabled: guest.navigationHistory.canGoBack(), click: () => guest.navigationHistory.goBack() },
        { label: 'Forward', enabled: guest.navigationHistory.canGoForward(), click: () => guest.navigationHistory.goForward() },
        { label: 'Reload', click: () => guest.reload() });
      Menu.buildFromTemplate(items).popup();
    });
  });
}

module.exports = { setupBrowser, PARTITION };
