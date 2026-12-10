// Decrypts VideoPsalm .vpc (and password-locked .vps) Bible files.
//
// A .vpc is an ordinary ZIP holding a single entry — "<name>.json" — whose bytes are the Bible as
// relaxed JSON (see bibleimport.js). VideoPsalm encrypts that entry with WinZip AES-256 (method 99,
// AE-1) under a fixed password that the program keeps to itself. The password is not a secret key
// protecting private data: every copy of VideoPsalm uses the same one, and the Bible files are freely
// distributed. VideoPsalm builds it in VideoPsalm.Extension.GetFileName() by AES-decrypting a constant
// baked into VideoPsalm.exe; the recovered result is the fixed ASCII string below (stored as hex so no
// character needs escaping). It decrypts the sample GNT .vpc to bytes identical to VideoPsalm's own
// DotNetZip extraction.
//
// WinZip AES (APPNOTE 6.3 / AE-2 spec, Dr. Brian Gladman's scheme) for one entry:
//   stored bytes = [salt][2-byte password check][AES-CTR ciphertext][10-byte HMAC-SHA1 auth]
//   PBKDF2-HMAC-SHA1(password, salt, 1000, 2*keyLen + 2) -> [AES key][HMAC key][2-byte check]
//   AES-CTR counter is 128-bit LITTLE-ENDIAN, incremented before each block, starting at 1.
//   The decrypted stream is then compressed per the real method in the 0x9901 extra field (8 = deflate).
// Salt / key length follow the strength byte: 1 = 128-bit (8-byte salt), 2 = 192 (12), 3 = 256 (16).
'use strict';
const zlib = require('zlib');
const crypto = require('crypto');

const PASSWORD = Buffer.from(
  '35246C2876615C374E5F3021272C2F3A353F4D302E28645F3C382B3521556D32237E4D407B352332284333' +
  '5D2427667C233A592F7D77472B2D294E743A785E3821592E3545712429273773746B2479295C2E7E54673D263C6C',
  'hex');

// AES-CTR keystream via ECB on the counter block (avoids Node's big-endian CTR counter). One ECB cipher
// serves every block: ECB has no chaining, so successive update() calls each encrypt one counter block.
function aesCtrDecrypt(key, data) {
  const out = Buffer.allocUnsafe(data.length);
  const ctr = Buffer.alloc(16);
  const ecb = crypto.createCipheriv('aes-' + (key.length * 8) + '-ecb', key, null); ecb.setAutoPadding(false);
  for (let off = 0; off < data.length; off += 16) {
    for (let i = 0; i < 16; i++) { ctr[i] = (ctr[i] + 1) & 0xFF; if (ctr[i] !== 0) break; }   // little-endian increment
    const ks = ecb.update(ctr);
    const n = Math.min(16, data.length - off);
    for (let i = 0; i < n; i++) out[off + i] = data[off + i] ^ ks[i];
  }
  return out;
}

// Decrypt one WinZip-AES ZIP entry. `entry` is a zip.js entry ({ local, csize, name }); `buf` is the
// whole .vpc file. Returns the decrypted, decompressed bytes of the entry.
function decryptEntry(buf, entry, password = PASSWORD) {
  const lh = entry.local;
  if (buf.readUInt32LE(lh) !== 0x04034b50) throw new Error('Damaged .vpc entry ' + entry.name);
  const nlen = buf.readUInt16LE(lh + 26), xlen = buf.readUInt16LE(lh + 28);
  const dataStart = lh + 30 + nlen;
  // Find the 0x9901 AES extra field (strength + the real compression method).
  let aes = null;
  for (let p = dataStart, end = dataStart + xlen; p + 4 <= end;) {
    const id = buf.readUInt16LE(p), sz = buf.readUInt16LE(p + 2);
    if (id === 0x9901) aes = { strength: buf[p + 8], method: buf.readUInt16LE(p + 9) };
    p += 4 + sz;
  }
  if (!aes) throw new Error(
    `"${entry.name}" uses a password scheme ScriptureFlow does not support. ` +
    'In VideoPsalm, export this Bible as an uncompressed .json file and import that instead.');

  const saltLen = { 1: 8, 2: 12, 3: 16 }[aes.strength];
  const keyLen = { 1: 16, 2: 24, 3: 32 }[aes.strength];
  if (!saltLen) throw new Error('Unknown AES strength in ' + entry.name);

  const blob = buf.subarray(dataStart + xlen, dataStart + xlen + entry.csize);
  const salt = blob.subarray(0, saltLen);
  const pwCheck = blob.subarray(saltLen, saltLen + 2);
  const authCode = blob.subarray(blob.length - 10);
  const cipher = blob.subarray(saltLen + 2, blob.length - 10);

  const dk = crypto.pbkdf2Sync(password, salt, 1000, keyLen * 2 + 2, 'sha1');
  const aesKey = dk.subarray(0, keyLen);
  const macKey = dk.subarray(keyLen, keyLen * 2);
  if (!dk.subarray(keyLen * 2).equals(pwCheck)) throw new Error('Wrong password for ' + entry.name + ' (file may be from a newer VideoPsalm)');
  const mac = crypto.createHmac('sha1', macKey).update(cipher).digest().subarray(0, 10);
  if (!mac.equals(authCode)) throw new Error('"' + entry.name + '" failed its integrity check (the .vpc may be corrupt)');

  const plain = aesCtrDecrypt(aesKey, cipher);
  if (aes.method === 0) return plain;
  if (aes.method === 8) return zlib.inflateRawSync(plain);
  throw new Error('Unsupported compression (' + aes.method + ') in ' + entry.name);
}

module.exports = { decryptEntry, PASSWORD };
