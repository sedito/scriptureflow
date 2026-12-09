// Tests for the archive search, the backup queue and the streaming helpers.
// Run with: node scripts/test-services.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { search, summarize, refOf } = require('../src/main/archive.js');
const { Backup, backoffMs } = require('../src/main/backup.js');
const { healthOf, streamUrl, redact, friendlyError } = require('../src/main/streamer.js');
const { isSunday } = require('../src/main/updater.js');

let pass = 0, fail = 0;
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`}`);
}

(async () => {
  // ---------------------------------------------------------------- archive
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lw-test-'));
  const mk = (name, doc) => { const f = path.join(tmp, name + ' timeline.json'); fs.writeFileSync(f, JSON.stringify(doc)); return { summary: summarize(doc, f), doc }; };
  const a = mk('A', {
    title: 'Sunday Service', preacher: 'Pastor Ade Johnson', started: '2026-11-29T09:00:00Z', duration: 5400,
    events: [{ t: 0, type: 'blank', title: 'Blank' }, { t: 600, type: 'verse', title: 'Romans 8:28 (KJV)', ref: 'Romans 8:28 (KJV)' },
      { t: 700, type: 'verse', title: 'Romans 8:31-32 (BSB)', ref: 'Romans 8:31-32 (BSB)' }, { t: 900, type: 'song', item: 'Amazing Grace', title: 'Amazing Grace – Verse 1', text: 'Amazing grace how sweet the sound' }],
    transcript: [{ t: 610, d: 4, text: 'all things work together for good to them that love God' }, { t: 1200, d: 3, text: 'the love of God never fails' }]
  });
  const b = mk('B', {
    title: 'Midweek Bible Study', preacher: 'Deaconess Bola', started: '2026-12-02T18:00:00Z', duration: 3600,
    events: [{ t: 30, type: 'verse', title: 'John 3:16 (KJV)', ref: 'John 3:16 (KJV)' }, { t: 90, type: 'verse', title: 'John 3:16 (KJV)', ref: 'John 3:16 (KJV)' }],
    transcript: [{ t: 40, d: 3, text: 'For God so loved the world that he gave' }]
  });
  const entries = [a, b];
  const titles = r => r.map(x => x.title);
  check('verses are listed once each, with references', a.summary.verses.map(v => v.label), ['Romans 8:28', 'Romans 8:31-32']);
  check('songs listed', a.summary.songs, ['Amazing Grace']);
  check('duplicate verses shown once', b.summary.verses.length, 1);
  check('refOf strips the version', refOf('Romans 8:31-32 (BSB)'), { book: 44, chapter: 8, verse: 31, verseEnd: 32, label: 'Romans 8:31-32' });
  check('empty query lists everything', search(entries, '').length, 2);
  check('chapter search "Romans 8"', titles(search(entries, 'Romans 8')), ['Sunday Service']);
  check('verse search inside a range "Romans 8:32"', titles(search(entries, 'romans 8:32')), ['Sunday Service']);
  check('verse not shown finds nothing', search(entries, 'Romans 9').length, 0);
  check('abbreviated "Jn 3:16"', titles(search(entries, 'Jn 3:16')), ['Midweek Bible Study']);
  check('preacher search', titles(search(entries, 'pastor ade')), ['Sunday Service']);
  check('preacher hit kind', search(entries, 'Bola')[0].hits[0].kind, 'preacher');
  check('transcript phrase search', titles(search(entries, 'never fails')), ['Sunday Service']);
  const hit = search(entries, 'work together for good')[0].hits.find(h => h.kind === 'transcript');
  check('transcript hit carries the time', hit.t, 610);
  check('song words search', titles(search(entries, 'sweet the sound')), ['Sunday Service']);
  check('verse + preacher together', titles(search(entries, 'John 3:16 Bola')), ['Midweek Bible Study']);
  check('verse + wrong preacher', search(entries, 'John 3:16 Ade').length, 0);
  check('nothing matches', search(entries, 'zebra crossing').length, 0);

  // ---------------------------------------------------------------- backup queue
  const data = path.join(tmp, 'data'), media = path.join(tmp, 'media'), bibles = path.join(tmp, 'bibles'), recs = path.join(tmp, 'recs');
  for (const d of [data, media, bibles, path.join(recs, '2026-12-06')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(data, 'songs.json'), '[1,2,3]');
  fs.writeFileSync(path.join(data, 'schedule-current.json'), '{}');
  fs.writeFileSync(path.join(media, 'abc.jpg'), 'jpeg');
  const rec = path.join(recs, '2026-12-06', 'ScriptureFlow 10-00-00 Program 001.mp4');
  fs.writeFileSync(rec, Buffer.alloc(300000, 7));
  const share = path.join(tmp, 'share');                     // not there yet: "offline NAS"
  let busy = false;
  const bk = new Backup({ dataDir: data, mediaDir: media, bibleDir: bibles, recordingsRoot: recs, queueFile: path.join(data, 'backup-queue.json'), isBusy: () => busy });
  bk.kick = () => {};                                         // drive run() by hand in the test
  bk.configure({ enabled: true, folder: share, includeMedia: true });
  bk.enqueueService({ files: [rec] });
  check('service queued: recording + library + schedule + media', bk.queue.map(q => q.rel).sort(), [
    'Library/' + new Date().toISOString().slice(0, 0) + bk.queue.find(q => q.rel.startsWith('Library/')).rel.slice(8, 18) + '/songs.json',
    'Media/abc.jpg', 'Recordings/2026-12-06/ScriptureFlow 10-00-00 Program 001.mp4',
    bk.queue.find(q => q.rel.startsWith('Schedules/')).rel].sort());
  await bk.run();
  check('offline destination: nothing copied, queue kept', [bk.state, bk.queue.length], ['offline', 4]);
  const bk2 = new Backup({ dataDir: data, mediaDir: media, bibleDir: bibles, recordingsRoot: recs, queueFile: path.join(data, 'backup-queue.json'), isBusy: () => busy });
  check('queue survives a restart', bk2.queue.length, 4);
  fs.mkdirSync(share);
  busy = true;
  await bk.run();
  check('waits while recording or streaming', [bk.state, bk.queue.length], ['waiting', 4]);
  busy = false;
  await bk.run();
  const dest = path.join(share, 'ScriptureFlow Backup', 'Recordings', '2026-12-06', 'ScriptureFlow 10-00-00 Program 001.mp4');
  check('back online: everything copied', [bk.state, bk.queue.length, fs.existsSync(dest) && fs.statSync(dest).size], ['idle', 0, 300000]);
  check('no partial files left', fs.readdirSync(path.dirname(dest)).filter(n => n.endsWith('.partial')).length, 0);
  check('media copied', fs.readFileSync(path.join(share, 'ScriptureFlow Backup', 'Media', 'abc.jpg'), 'utf8'), 'jpeg');
  // unchanged files are not copied again
  const mt = fs.statSync(dest).mtimeMs;
  bk.enqueueService({ files: [rec] });
  await bk.run();
  check('unchanged file skipped on the next backup', fs.statSync(dest).mtimeMs, mt);
  check('backoff grows to an hour', [backoffMs(1), backoffMs(3), backoffMs(20)].map(ms => ms / 60000), [1, 4, 60]);
  const off = new Backup({ dataDir: data, mediaDir: media, bibleDir: bibles, recordingsRoot: recs, queueFile: path.join(tmp, 'q2.json') });
  off.kick = () => {};
  off.enqueueService({ files: [rec] });
  check('nothing queued while auto-backup is off', off.queue.length, 0);

  // ---------------------------------------------------------------- streaming helpers
  check('stream url joins server and key', streamUrl('rtmp://a.rtmp.youtube.com/live2/', 'abcd-1234'), 'rtmp://a.rtmp.youtube.com/live2/abcd-1234');
  check('rtmps accepted', streamUrl('rtmps://live-api-s.facebook.com:443/rtmp', 'FB-1'), 'rtmps://live-api-s.facebook.com:443/rtmp/FB-1');
  let err = null; try { streamUrl('http://x', 'k'); } catch (e) { err = e.message; }
  check('non-RTMP server refused', err, 'The server must start with rtmp:// or rtmps://');
  check('key hidden in errors', redact('rtmp://a.rtmp.youtube.com/live2/abcd-1234-efgh: I/O error', 'abcd-1234-efgh'), 'rtmp://a.rtmp.youtube.com/live2/••••: I/O error');
  check('url key hidden even without the key', redact('Failed rtmp://srv/app/secretkey99', ''), 'Failed rtmp://srv/app/••••');
  const s = (at, kb, frames, drop) => ({ at, bytes: kb * 1000 / 8, frames, drop });
  check('healthy stream', healthOf([s(0, 0, 0, 0), s(5000, 22500, 150, 0)], 4500, 1.0, 60000), { kbps: 4500, fps: 30, dropped: 0, level: 'good' });
  check('dropping frames is a warning', healthOf([s(0, 0, 0, 0), s(5000, 22500, 150, 3)], 4500, 1.0, 60000).level, 'warn');
  check('slow upload is bad', healthOf([s(0, 0, 0, 0), s(5000, 9000, 120, 0)], 4500, 0.8, 60000).level, 'bad');
  check('low bitrate on a still slide is fine', healthOf([s(0, 0, 0, 0), s(5000, 7000, 150, 0)], 4500, 0.99, 60000).level, 'good');
  check('dropped connection in words', friendlyError('[out#0/flv @ 0000] Terminating thread with return code -10054 (Error number -10054 occurred) | [out#0/flv @ 0000] Error writing trailer'), 'The connection to the server was lost.');
  check('refused connection in words', friendlyError('rtmp://127.0.0.1:1935/live/••••: Error number -10061 occurred'), 'The server refused the connection. Check the server address.');
  check('first seconds are not judged', healthOf([s(0, 0, 0, 0), s(2000, 2000, 20, 0)], 4500, 0.5, 3000).level, 'good');

  // ---------------------------------------------------------------- updates
  check('Sunday detection', [isSunday(new Date(2026, 11, 6)), isSunday(new Date(2026, 11, 7))], [true, false]);

  // ---------------------------------------------------------------- phone remote
  {
    const { Remote } = require('../src/main/remote');
    const r = new Remote();
    const cmds = [];
    r.on('command', c => cmds.push(c));
    await r.start({ port: 18090, pin: '2468' });
    const B = 'http://127.0.0.1:' + r.status().port;
    const login = (pin) => fetch(B + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin }) });
    check('remote: state needs the PIN', (await fetch(B + '/api/state')).status, 401);
    const ok = await login('2468');
    const cookie = (ok.headers.get('set-cookie') || '').split(';')[0];
    check('remote: right PIN signs in', [ok.status, /^lwr=[a-f0-9]{48}$/.test(cookie)], [200, true]);
    const H = { cookie, 'content-type': 'application/json' };
    check('remote: state with the cookie', (await fetch(B + '/api/state', { headers: H })).status, 200);
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await login('1111')).status);
    check('remote: 5 wrong PINs lock the address', codes, [401, 401, 401, 401, 401, 429]);
    check('remote: the right PIN is locked out too', (await login('2468')).status, 429);
    await fetch(B + '/api/cmd', { method: 'POST', headers: H, body: JSON.stringify({ cmd: 'message', message: 'x'.repeat(500), extra: 1 }) });
    check('remote: commands are cleaned', [cmds.length, cmds[0] && cmds[0].message.length, cmds[0] && 'extra' in cmds[0]], [1, 200, false]);
    check('remote: unknown command refused', (await fetch(B + '/api/cmd', { method: 'POST', headers: H, body: JSON.stringify({ cmd: 'shutdown' }) })).status, 400);
    await r.start({ port: 18090, pin: '1357' });
    check('remote: a new PIN signs every phone out', (await fetch(B + '/api/state', { headers: H })).status, 401);
    r.stop();
  }

  // ---------------------------------------------------------------- motion backgrounds
  {
    const { parseProbe, pickPexelsFile, titleFromUrl, Backgrounds } = require('../src/main/backgrounds');
    const probe = parseProbe('Duration: 00:01:02.50, start: 0\n  Stream #0:0[0x1](und): Video: prores (Standard) (apcn / 0x6E637061), yuv422p10le(progressive), 3840x2160, 30 fps');
    check('backgrounds: FFmpeg header read', probe, { duration: 62.5, codec: 'prores', width: 3840, height: 2160 });
    check('backgrounds: no video stream', parseProbe('Duration: 00:00:03.00\n  Stream #0:0: Audio: aac').codec, null);
    const files = [{ link: '4k', width: 3840, height: 2160 }, { link: '720', width: 1280, height: 720 }, { link: '1080', width: 1920, height: 1080 }, { link: 'webm', width: 1920, height: 1080, file_type: 'video/webm' }];
    check('backgrounds: Pexels 1080p file chosen', pickPexelsFile(files).link, '1080');
    check('backgrounds: next best above 1080p', pickPexelsFile([files[0], files[1], { link: '1440', width: 2560, height: 1440 }]).link, '1440');
    check('backgrounds: names from Pexels addresses', [titleFromUrl('https://www.pexels.com/video/slow-light-rays-856123/', 1), titleFromUrl('https://www.pexels.com/video/856123/', 856123)], ['Slow light rays', 'Pexels video 856123']);
    const bgDir = path.join(tmp, 'bg');
    const b = new Backgrounds({ dataDir: bgDir, mediaDir: bgDir, origin: 'app://x', ffmpeg: path.join(bgDir, 'none.exe'), safeStorage: { isEncryptionAvailable: () => false } });
    let e1 = null; try { await b.pexelsSearch('x', 1); } catch (e) { e1 = e.message; }
    check('backgrounds: search needs a key', e1, 'NO_KEY');
    let e2 = null; try { await b.pexelsDownload(123, 'Worship'); } catch (e) { e2 = e.message; }
    check('backgrounds: download only from search results', e2, 'Search again, then download');
    b.items.push({ id: 'builtin-x', builtin: 'x', name: 'X', folder: 'Built-in', file: 'x.mp4' }, { id: 'u1', name: 'Mine', folder: 'Worship', file: 'u1.mp4' });
    let e3 = null; try { b.remove('builtin-x'); } catch (e) { e3 = e.message; }
    check('backgrounds: built-ins can not be deleted', !!e3, true);
    b.update('u1', { folder: 'Seasonal', name: '  Advent  ' });
    check('backgrounds: move and rename', [b.items[1].folder, b.items[1].name], ['Seasonal', 'Advent']);
    let e4 = null; try { b.update('u1', { folder: 'Nope' }); } catch (e) { e4 = e.message; }
    check('backgrounds: unknown folder refused', e4, 'Unknown folder');
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
