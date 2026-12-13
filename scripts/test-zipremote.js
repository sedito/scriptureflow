// Tests for src/main/zipremote.js: installing chosen files out of a remote ZIP with range requests.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { listRemoteZip, installFromRemoteZip } = require('../src/main/zipremote');

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL', m); } };

// a small ZIP: deflated and stored entries
function makeZip(files) {
  const locals = [], centrals = [];
  let off = 0;
  for (const [name, data, store] of files) {
    const comp = store ? data : zlib.deflateRawSync(data);
    const n = Buffer.from(name), crc = zlib.crc32(data);
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt16LE(store ? 0 : 8, 8);
    l.writeUInt32LE(crc, 14); l.writeUInt32LE(comp.length, 18); l.writeUInt32LE(data.length, 22); l.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 6); c.writeUInt16LE(store ? 0 : 8, 10);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
    locals.push(l, n, comp); centrals.push(c, n);
    off += 30 + n.length + comp.length;
  }
  const cd = Buffer.concat(centrals), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10);
  e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, e]);
}

// fake fetch serving a buffer with Range support
function fakeFetch(buf, opts = {}) {
  const calls = [];
  const f = async (url, init) => {
    const h = (init && init.headers && init.headers.Range) || '';
    calls.push(h);
    const m = /bytes=(\d+)-(\d+)/.exec(h);
    if (!m || opts.noRange) return new Response(buf, { status: 200 });
    const a = +m[1], b = Math.min(+m[2], buf.length - 1);
    let part = buf.subarray(a, b + 1);
    if (opts.corrupt && a > 40 && part.length > 100) { part = Buffer.from(part); part[50] ^= 0xff; }
    return new Response(part, { status: 206, headers: { 'content-range': `bytes ${a}-${b}/${buf.length}` } });
  };
  f.calls = calls;
  return f;
}

(async () => {
  const big = Buffer.alloc(300000); for (let i = 0; i < big.length; i++) big[i] = (i * 7919) % 251;
  const zip = makeZip([
    ['Release/whisper-server.exe', Buffer.from('server'.repeat(500))],
    ['Release/main.exe', Buffer.from('unwanted'.repeat(5000))],
    ['Release/ggml-cuda.dll', big],
    ['Release/cudart64_12.dll', Buffer.from('stored file'), true],
    ['Release/', Buffer.alloc(0), true]
  ]);
  const want = /^Release\/(whisper-server\.exe|ggml-cuda\.dll|cudart64_12\.dll)$/;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zr-'));

  const list = await listRemoteZip(fakeFetch(zip), 'x');
  ok(list.length === 5 && list[2].size === big.length, 'lists the entries');

  const dest = path.join(tmp, 'engine');
  const ticks = [];
  const ff = fakeFetch(zip);
  const got = await installFromRemoteZip(ff, 'x', want, dest, (f) => ticks.push(f));
  ok(got.length === 3, 'installs only the wanted files');
  ok(fs.readFileSync(path.join(dest, 'ggml-cuda.dll')).equals(big), 'deflated file unpacked intact');
  ok(fs.readFileSync(path.join(dest, 'cudart64_12.dll'), 'utf8') === 'stored file', 'stored file copied');
  ok(!fs.existsSync(path.join(dest, 'main.exe')), 'unwanted file not fetched');
  ok(ticks[ticks.length - 1] === 1 && ticks.every((t, i) => !i || t >= ticks[i - 1]), 'progress rises to 1');
  ok(!ff.calls.some(c => !c), 'every request is a range request');
  ok(!fs.existsSync(dest + '.part'), 'no leftover .part folder');

  const dest2 = path.join(tmp, 'bad');
  let err = '';
  try { await installFromRemoteZip(fakeFetch(zip, { corrupt: true }), 'x', want, dest2); } catch (e) { err = e.message; }
  ok(/did not download correctly|invalid|incorrect/i.test(err), 'corrupt data is refused: ' + err);
  ok(!fs.existsSync(dest2) && !fs.existsSync(dest2 + '.part'), 'nothing left behind after a failure');

  err = '';
  try { await installFromRemoteZip(fakeFetch(zip, { noRange: true }), 'x', want, path.join(tmp, 'nr')); } catch (e) { err = e.message; }
  ok(/partial downloads/.test(err), 'a server without range support is reported');

  err = '';
  try { await installFromRemoteZip(fakeFetch(zip), 'x', /nothing/, path.join(tmp, 'none')); } catch (e) { err = e.message; }
  ok(/expected files/.test(err), 'missing files are reported');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`zipremote: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
