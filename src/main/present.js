// PowerPoint (and other office presentations) -> PDF through LibreOffice, when it is installed.
// The control window then draws each PDF page to a picture with pdf.js (src/renderer/present.js).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');

const OFFICE_EXT = ['pptx', 'ppt', 'pps', 'ppsx', 'odp', 'key'];

function findLibreOffice() {
  if (process.env.LW_SOFFICE) return fs.existsSync(process.env.LW_SOFFICE) ? process.env.LW_SOFFICE : null;
  if (process.platform !== 'win32') {
    // macOS/Linux: the binary is just "soffice" (inside LibreOffice.app on macOS), then fall back to PATH.
    const known = [
      '/Applications/LibreOffice.app/Contents/MacOS/soffice',
      '/usr/bin/soffice', '/usr/local/bin/soffice', '/opt/homebrew/bin/soffice', '/snap/bin/libreoffice'
    ];
    for (const f of known) if (fs.existsSync(f)) return f;
    for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
      const f = dir && path.join(dir, 'soffice');
      if (f && fs.existsSync(f)) return f;
    }
    return null;
  }
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')].filter(Boolean);
  const names = ['LibreOffice', 'LibreOffice 7', 'LibreOffice 24', 'LibreOffice 25', 'LibreOffice 26'];
  for (const r of roots) {
    for (const n of names) {
      const f = path.join(r, n, 'program', 'soffice.exe');
      if (fs.existsSync(f)) return f;
    }
    // any "LibreOffice*" folder
    try {
      for (const d of fs.readdirSync(r)) {
        if (!/^libreoffice/i.test(d)) continue;
        const f = path.join(r, d, 'program', 'soffice.exe');
        if (fs.existsSync(f)) return f;
      }
    } catch { /* no access */ }
  }
  // on the PATH
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    const f = path.join(dir, 'soffice.exe');
    if (dir && fs.existsSync(f)) return f;
  }
  return null;
}

// Convert to PDF in a temporary folder. A separate LibreOffice profile keeps this working while the
// user has LibreOffice open, and avoids first-run dialogs.
function convertToPdf(file, { timeoutMs = 180000 } = {}) {
  const soffice = findLibreOffice();
  if (!soffice) {
    const e = new Error('LibreOffice is not installed');
    e.code = 'NO_LIBREOFFICE';
    return Promise.reject(e);
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lw-present-'));
  const profile = pathToFileURL(path.join(tmp, 'profile')).toString();
  return new Promise((resolve, reject) => {
    const p = spawn(soffice, [`-env:UserInstallation=${profile}`, '--headless', '--norestore', '--nologo', '--nodefault',
      '--convert-to', 'pdf', '--outdir', tmp, file], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    p.stderr.on('data', d => { err += d; });
    const timer = setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, timeoutMs);
    p.on('error', (e) => { clearTimeout(timer); reject(new Error('Could not run LibreOffice: ' + e.message)); });
    p.on('exit', (code) => {
      clearTimeout(timer);
      const pdf = path.join(tmp, path.basename(file, path.extname(file)) + '.pdf');
      if (fs.existsSync(pdf)) {
        const data = fs.readFileSync(pdf);
        fs.rm(tmp, { recursive: true, force: true }, () => {});
        resolve(data);
      } else {
        fs.rm(tmp, { recursive: true, force: true }, () => {});
        reject(new Error('LibreOffice could not convert the presentation' + (code ? ` (code ${code})` : '') + (err.trim() ? ': ' + err.trim().split('\n').pop() : '')));
      }
    });
  });
}

module.exports = { findLibreOffice, convertToPdf, OFFICE_EXT };
