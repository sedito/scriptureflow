// Minimal ZIP reader (stored and deflated entries), enough for eBible.org's USFM downloads.
'use strict';
const zlib = require('zlib');

function readZip(buf) {
  // end of central directory: the last "PK\x05\x06" within the final 64 KB
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a ZIP file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Damaged ZIP file');
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20), size = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    entries.push({ name, method, csize, size, local, encrypted: !!(flags & 1) });
    p += 46 + nlen + xlen + clen;
  }
  const read = (e) => {
    if (e.encrypted) throw new Error(`${e.name} in this ZIP is password protected. Export it from the program it came from without a password (or unzip it first), then import again.`);
    if (buf.readUInt32LE(e.local) !== 0x04034b50) throw new Error('Damaged ZIP entry ' + e.name);
    const start = e.local + 30 + buf.readUInt16LE(e.local + 26) + buf.readUInt16LE(e.local + 28);
    const data = buf.subarray(start, start + e.csize);
    if (e.method === 0) return Buffer.from(data);
    if (e.method === 8) return zlib.inflateRawSync(data);
    throw new Error('Unsupported compression in ' + e.name);
  };
  return { entries: entries.filter(e => !e.name.endsWith('/')), read };
}

module.exports = { readZip };
