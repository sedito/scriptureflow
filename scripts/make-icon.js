// Generates build/icon.png (256x256) and build/icon.ico without external tools.
// The icon: a gold four-point sparkle on a deep blue/purple rounded square.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function png(size, pixel) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x, y);
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = a;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))
  ]);
}

const mix = (a, b, t) => a + (b - a) * t;

function render(size) {
  const SS = 4; // supersampling
  return png(size, (px, py) => {
    let acc = [0, 0, 0, 0];
    for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
      const x = (px + (sx + 0.5) / SS) / size, y = (py + (sy + 0.5) / SS) / size; // 0..1
      // rounded square
      const r = 0.2, m = 0.03;
      const dx = Math.max(m + r - x, 0, x - (1 - m - r)), dy = Math.max(m + r - y, 0, y - (1 - m - r));
      if (dx * dx + dy * dy > r * r) continue;
      const t = (x + y) / 2;
      let col = [mix(14, 74, t), mix(34, 22, t), mix(92, 110, t)];
      // glow
      const cx = x - 0.5, cy = y - 0.5, d = Math.sqrt(cx * cx + cy * cy);
      const glow = Math.max(0, 1 - d / 0.45) * 0.35;
      col = col.map((c, i) => mix(c, [255, 214, 102][i], glow));
      // sparkle (astroid): |x|^p + |y|^p <= R^p
      const p = 0.55, R = 0.36;
      if (Math.pow(Math.abs(cx), p) + Math.pow(Math.abs(cy), p) <= Math.pow(R, p)) {
        const k = Math.min(1, d / R);
        col = [mix(255, 245, k), mix(244, 190, k), mix(214, 70, k)];
      }
      acc[0] += col[0]; acc[1] += col[1]; acc[2] += col[2]; acc[3] += 255;
    }
    const n = SS * SS;
    const a = acc[3] / n;
    if (!a) return [0, 0, 0, 0];
    return [acc[0] / (acc[3] / 255), acc[1] / (acc[3] / 255), acc[2] / (acc[3] / 255), a].map(Math.round);
  });
}

// ICO containing PNG-compressed images (supported since Windows Vista)
function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(images.length, 4);
  const dir = Buffer.alloc(16 * images.length);
  let offset = 6 + dir.length;
  images.forEach(({ size, data }, i) => {
    const o = i * 16;
    dir[o] = size >= 256 ? 0 : size; dir[o + 1] = size >= 256 ? 0 : size;
    dir[o + 2] = 0; dir[o + 3] = 0;
    dir.writeUInt16LE(1, o + 4); dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(data.length, o + 8); dir.writeUInt32LE(offset, o + 12);
    offset += data.length;
  });
  return Buffer.concat([header, dir, ...images.map(i => i.data)]);
}

const out = path.join(__dirname, '..', 'build');
fs.mkdirSync(out, { recursive: true });
const sizes = [16, 24, 32, 48, 64, 128, 256];
const images = sizes.map(size => ({ size, data: render(size) }));
fs.writeFileSync(path.join(out, 'icon.png'), images[images.length - 1].data);
fs.writeFileSync(path.join(out, 'icon.ico'), ico(images));
console.log('Wrote build/icon.png and build/icon.ico');
