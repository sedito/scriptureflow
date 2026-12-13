// Tests for src/main/deepgram.js with a stand-in WebSocket (no network, no real key).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DeepgramService, keyterms, listenUrl } = require('../src/main/deepgram');
const { fakeDeepgram } = require('../src/main/deepgram-fake');

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL', m); } };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-'));
const safeStorage = {   // reversible stand-in for Electron's safeStorage
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from('enc:' + Buffer.from(s).toString('base64')),
  decryptString: (b) => Buffer.from(String(b).slice(4), 'base64').toString()
};

(async () => {
  const kt = keyterms();
  ok(kt.includes('First Corinthians') && kt.includes('Revelation') && kt.includes('verse') && kt.length <= 100, 'keyterms: books spoken as said');
  const u = new URL(listenUrl());
  ok(u.searchParams.get('model') === 'nova-3' && u.searchParams.get('sample_rate') === '16000' && u.searchParams.getAll('keyterm').length === kt.length, 'listen URL');

  const events = [];
  const FakeWS = fakeDeepgram('Turn with me to John chapter three verse sixteen');
  const dg = new DeepgramService({ dataDir: tmp, safeStorage, send: (ch, d) => events.push(d), WebSocketImpl: FakeWS });

  let err = '';
  try { await dg.start(); } catch (e) { err = e.message; }
  ok(/No Deepgram API key/.test(err), 'refuses to start without a key');

  dg.setKey('  secret-key-123  ');
  const raw = fs.readFileSync(path.join(tmp, 'deepgram.key'), 'utf8');
  ok(!raw.includes('secret-key-123') && dg.key() === 'secret-key-123', 'key stored encrypted and trimmed');
  ok(dg.info().keySaved && !('key' in dg.info()), 'info says a key is saved but never contains it');

  await dg.start();
  ok(FakeWS.last.protocols[0] === 'token' && FakeWS.last.protocols[1] === 'secret-key-123', 'authenticates with the token subprotocol');
  ok(dg.info().connected, 'connected');
  for (let i = 0; i < 20; i++) dg.audio(new Int16Array(2048).buffer);
  const finals = events.filter(e => e.type === 'result' && e.isFinal && e.speechFinal);
  ok(events.some(e => e.type === 'result' && !e.isFinal), 'interim results forwarded');
  ok(finals.length === 1 && /John chapter three verse sixteen/.test(finals[0].text), 'final result forwarded');

  dg.stop();
  await new Promise(r => setTimeout(r, 100));
  ok(!events.some(e => e.type === 'closed'), 'stopping on purpose is not reported as a lost connection');
  const month = new Date().toISOString().slice(0, 7);
  ok(Math.abs(dg.usage()[month] - 20 * 2048 / 16000) < 0.2, 'usage counted in seconds of sound: ' + dg.usage()[month]);

  // connection dropped by the other side while listening
  await dg.start();
  FakeWS.last._close(1006, '');
  ok(events.some(e => e.type === 'closed' && /lost/.test(e.reason)), 'a lost connection is reported');

  // a refused key
  const dg2 = new DeepgramService({ dataDir: tmp, safeStorage, send: () => {}, WebSocketImpl: class extends FakeWS {
    constructor(url) { super(url, ['token', '']); }
  } });
  err = '';
  try { await dg2.start(); } catch (e) { err = e.message; }
  ok(/refused the API key/.test(err), 'a refused key is reported: ' + err);

  // test(): the HTTP check
  const dg3 = new DeepgramService({ dataDir: tmp, safeStorage, send: () => {},
    fetch: async (_u, o) => ({ ok: o.headers.Authorization === 'Token good', status: o.headers.Authorization === 'Token good' ? 200 : 401 }) });
  ok((await dg3.test('good')).ok && !(await dg3.test('bad')).ok, 'key test');

  dg.setKey('');
  ok(!dg.info().keySaved, 'key removed');
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`deepgram: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
