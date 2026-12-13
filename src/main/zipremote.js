// Installs chosen files out of a large ZIP on a web server without downloading the whole archive:
// it reads the ZIP's table of contents with HTTP range requests, then fetches and unpacks only the
// entries asked for. Used for the NVIDIA (CUDA) whisper.cpp engine, whose release ZIP also holds
// many tools the app does not need.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');

async function range(fetchImpl, url, a, b) {
  const r = await fetchImpl(url, { headers: { Range: `bytes=${a}-${b}` } });
  if (r.status !== 206) throw new Error(r.ok ? 'The download server does not support partial downloads' : 'Download failed (HTTP ' + r.status + ')');
  return r;
}
const bytes = async (r) => Buffer.from(await r.arrayBuffer());

// List the entries of a remote ZIP: [{name, method, csize, size, crc, local}]
async function listRemoteZip(fetchImpl, url) {
  const first = await range(fetchImpl, url, 0, 0);
  const total = +String(first.headers.get('content-range') || '').split('/')[1];
  await first.arrayBuffer();
  if (!total) throw new Error('Could not read the download size');
  const tailStart = Math.max(0, total - 65557);
  const tail = await bytes(await range(fetchImpl, url, tailStart, total - 1));
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('The download is not a ZIP file');
  const count = tail.readUInt16LE(eocd + 10), size = tail.readUInt32LE(eocd + 12), off = tail.readUInt32LE(eocd + 16);
  if (count === 0xffff || off === 0xffffffff) throw new Error('ZIP64 archives are not supported');
  const cd = await bytes(await range(fetchImpl, url, off, off + size - 1));
  const entries = [];
  for (let p = 0, n = 0; n < count; n++) {
    if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error('Damaged ZIP table of contents');
    const nlen = cd.readUInt16LE(p + 28), xlen = cd.readUInt16LE(p + 30), clen = cd.readUInt16LE(p + 32);
    entries.push({
      name: cd.toString('utf8', p + 46, p + 46 + nlen), method: cd.readUInt16LE(p + 10), crc: cd.readUInt32LE(p + 16),
      csize: cd.readUInt32LE(p + 20), size: cd.readUInt32LE(p + 24), local: cd.readUInt32LE(p + 42), flags: cd.readUInt16LE(p + 8)
    });
    p += 46 + nlen + xlen + clen;
  }
  return entries;
}

// Fetch the entries whose name matches `want` into destDir (flat, by file name). The files are
// unpacked into destDir + '.part' first and moved into place only when every one checked out.
// onProgress(fraction) counts compressed bytes.
async function installFromRemoteZip(fetchImpl, url, want, destDir, onProgress) {
  const entries = (await listRemoteZip(fetchImpl, url)).filter(e => want.test(e.name) && !e.name.endsWith('/'));
  if (!entries.length) throw new Error('The download does not contain the expected files');
  const total = entries.reduce((n, e) => n + e.csize, 0);
  let done = 0, last = 0;
  const tmp = destDir + '.part';
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  try {
    for (const e of entries) {
      if (e.flags & 1) throw new Error(e.name + ' is encrypted');
      if (e.method !== 8 && e.method !== 0) throw new Error('Unsupported compression in ' + e.name);
      const head = await bytes(await range(fetchImpl, url, e.local, e.local + 29));
      if (head.readUInt32LE(0) !== 0x04034b50) throw new Error('Damaged ZIP entry ' + e.name);
      const start = e.local + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
      const out = path.join(tmp, path.basename(e.name));
      let crc = 0, size = 0;
      const count = new Transform({ transform(chunk, _enc, cb) {
        done += chunk.length;
        const f = done / total;
        if (onProgress && f - last >= 0.005) { last = f; onProgress(f); }
        cb(null, chunk);
      } });
      const check = new Transform({ transform(chunk, _enc, cb) {
        size += chunk.length;
        if (zlib.crc32) crc = zlib.crc32(chunk, crc);
        cb(null, chunk);
      } });
      const body = e.csize ? Readable.fromWeb((await range(fetchImpl, url, start, start + e.csize - 1)).body) : Readable.from([]);
      const stages = [body, count];
      if (e.method === 8) stages.push(zlib.createInflateRaw());
      await pipeline(...stages, check, fs.createWriteStream(out));
      if (size !== e.size || (zlib.crc32 && (crc >>> 0) !== (e.crc >>> 0))) throw new Error(path.basename(e.name) + ' did not download correctly');
    }
    fs.rmSync(destDir, { recursive: true, force: true });
    fs.renameSync(tmp, destDir);
    onProgress && onProgress(1);
    return entries.map(e => path.basename(e.name));
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
}

module.exports = { listRemoteZip, installFromRemoteZip };
