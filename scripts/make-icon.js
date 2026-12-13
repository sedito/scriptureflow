// Makes the app icon from build/logo.svg (an open Bible, a cross of light and the "flow"):
//   build/icon.png (256x256), build/icon.ico (16-256 px) and src/renderer/logo.svg (the toolbar logo).
// Runs inside Electron, which draws the SVG: npm run icon  (= electron scripts/make-icon.js)
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow } = require('electron');

const ROOT = path.join(__dirname, '..');
const SVG = path.join(ROOT, 'build', 'logo.svg');
const SIZES = [16, 24, 32, 48, 64, 128, 256];

// ICO with PNG images (Windows Vista and later)
function ico(pngs) {
  const head = Buffer.alloc(6);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  const dir = Buffer.alloc(16 * pngs.length);
  let offset = 6 + dir.length;
  pngs.forEach(({ size, data }, i) => {
    const o = i * 16;
    dir[o] = size >= 256 ? 0 : size; dir[o + 1] = size >= 256 ? 0 : size;
    dir[o + 2] = 0; dir[o + 3] = 0;
    dir.writeUInt16LE(1, o + 4); dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(data.length, o + 8); dir.writeUInt32LE(offset, o + 12);
    offset += data.length;
  });
  return Buffer.concat([head, dir, ...pngs.map(p => p.data)]);
}

app.whenReady().then(async () => {
  try {
    const svg = fs.readFileSync(SVG, 'utf8');
    const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
    await win.loadURL('data:text/html,<canvas></canvas>');
    const out = await win.webContents.executeJavaScript(`(async () => {
      const img = new Image();
      img.src = 'data:image/svg+xml;base64,' + ${JSON.stringify(Buffer.from(svg).toString('base64'))};
      await img.decode();
      const res = {};
      for (const s of ${JSON.stringify(SIZES)}) {
        const c = document.createElement('canvas'); c.width = c.height = s;
        const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
        g.drawImage(img, 0, 0, s, s);
        res[s] = c.toDataURL('image/png').split(',')[1];
      }
      return res;
    })()`);
    const pngs = SIZES.map(size => ({ size, data: Buffer.from(out[size], 'base64') }));
    fs.writeFileSync(path.join(ROOT, 'build', 'icon.png'), pngs.find(p => p.size === 256).data);
    fs.writeFileSync(path.join(ROOT, 'build', 'icon.ico'), ico(pngs));
    fs.copyFileSync(SVG, path.join(ROOT, 'src', 'renderer', 'logo.svg'));
    console.log('icon written: build/icon.png, build/icon.ico (' + SIZES.join(', ') + ' px), src/renderer/logo.svg');
  } catch (e) { console.error(e); process.exitCode = 1; }
  app.quit();
});
