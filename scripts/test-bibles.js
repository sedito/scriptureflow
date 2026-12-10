// Tests for the Bible Manager (main process): API.Bible reference ids, the SQLite cache rules
// (30 days, 500 consecutive verses, monthly calls), the USFM converter and the API.Bible client
// against mocked answers. No network and no real key: the key used here is a made-up string.
// Run with: node scripts/test-bibles.js
const path = require('path');
const fs = require('fs');
const Ids = require('../src/shared/bibleids.js');
const { ApiCache, key, MAX_AGE, MAX_RUN, MONTHLY_LIMIT, DAY } = require('../src/main/bibles/apicache.js');
const { ApiBible, splitVerses } = require('../src/main/bibles/apibible.js');
const { parseBook, convertUsfm, cleanVerse, verifyStructure } = require('../src/main/bibles/usfm.js');
const { readEnvFile } = require('../src/main/env.js');

const kjv = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'resources', 'bible', 'kjv.json'), 'utf8'));
const structure = kjv.books.map(b => b.chapters.map(c => c.length));

let pass = 0, fail = 0;
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  if (!ok || process.env.VERBOSE) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`}`);
}
function throws(name, fn) {
  let threw = false;
  try { fn(); } catch { threw = true; }
  check(name + ' throws', threw, true);
}

// ---------------------------------------------------------------- reference -> API.Bible id
// The 66 USFM / API.Bible book codes, in order (from the USFM 3 book identifiers).
const EXPECTED = 'GEN EXO LEV NUM DEU JOS JDG RUT 1SA 2SA 1KI 2KI 1CH 2CH EZR NEH EST JOB PSA PRO ECC SNG ISA JER LAM EZK DAN HOS JOL AMO OBA JON MIC NAM HAB ZEP HAG ZEC MAL MAT MRK LUK JHN ACT ROM 1CO 2CO GAL EPH PHP COL 1TH 2TH 1TI 2TI TIT PHM HEB JAS 1PE 2PE 1JN 2JN 3JN JUD REV'.split(' ');
check('66 book codes', Ids.CODES.length, 66);
check('book codes in canonical order', Ids.CODES, EXPECTED);
let allBooks = 0;
for (let b = 0; b < 66; b++) {
  const code = EXPECTED[b];
  const chs = structure[b];
  const lastCh = chs.length, lastV = chs[lastCh - 1];
  const ok =
    Ids.bookFromCode(code) === b &&
    Ids.bookFromCode(code.toLowerCase()) === b &&
    Ids.passageId({ book: b, chapter: 1 }) === `${code}.1` &&
    Ids.passageId({ book: b, chapter: 1, verse: 1 }, chs[0]) === `${code}.1.1` &&
    // a range running past the end of the last chapter stops at its last verse
    Ids.passageId({ book: b, chapter: lastCh, verse: 1, verseEnd: 999 }, lastV) === (lastV === 1 ? `${code}.${lastCh}.1` : `${code}.${lastCh}.1-${code}.${lastCh}.${lastV}`) &&
    JSON.stringify(Ids.parseVerseId(`${code}.${lastCh}.${lastV}`)) === JSON.stringify({ book: b, chapter: lastCh, verse: lastV });
  if (ok) allBooks++; else check('book ' + code, false, true);
}
check('all 66 books map both ways (first verse, whole chapter, last chapter end)', allBooks, 66);
const JN = 42;
check('John 3:16', Ids.passageId({ book: JN, chapter: 3, verse: 16 }, 36), 'JHN.3.16');
check('John 3:16-18', Ids.passageId({ book: JN, chapter: 3, verse: 16, verseEnd: 18 }, 36), 'JHN.3.16-JHN.3.18');
check('John 3:16-16 is one verse', Ids.passageId({ book: JN, chapter: 3, verse: 16, verseEnd: 16 }, 36), 'JHN.3.16');
check('John 3:16-99 stops at 3:36', Ids.passageId({ book: JN, chapter: 3, verse: 16, verseEnd: 99 }, 36), 'JHN.3.16-JHN.3.36');
check('John 3 (chapter)', Ids.passageId({ book: JN, chapter: 3 }), 'JHN.3');
check('across chapters', Ids.passageId({ book: JN, chapter: 3, verse: 35, chapterEnd: 4, verseEnd: 2 }), 'JHN.3.35-JHN.4.2');
check('whole chapters', Ids.passageId({ book: 18, chapter: 1, chapterEnd: 2 }), 'PSA.1-PSA.2');
check('Psalm 119:176 (last verse of longest chapter)', Ids.passageId({ book: 18, chapter: 119, verse: 176 }, structure[18][118]), 'PSA.119.176');
check('Jude 1:25 (one-chapter book)', Ids.passageId({ book: 64, chapter: 1, verse: 25 }, 25), 'JUD.1.25');
check('1 John 4:8', Ids.passageId({ book: 61, chapter: 4, verse: 8 }, 21), '1JN.4.8');
check('Song of Songs 2:4', Ids.passageId({ book: 21, chapter: 2, verse: 4 }, 17), 'SNG.2.4');
throws('John 3:37', () => Ids.passageId({ book: JN, chapter: 3, verse: 37 }, 36));
throws('book 66', () => Ids.passageId({ book: 66, chapter: 1, verse: 1 }));
throws('chapter 0', () => Ids.passageId({ book: 0, chapter: 0, verse: 1 }));
check('unknown code', Ids.bookFromCode('XYZ'), -1);
check('parse chapter id', Ids.parseVerseId('rom.8'), { book: 44, chapter: 8, verse: null });
check('parse bad id', Ids.parseVerseId('JOHN 3:16'), null);

// ---------------------------------------------------------------- cache: 30 days, 500 verses, usage
let clock = Date.UTC(2026, 0, 10, 12);
const now = () => clock;
const cache = new ApiCache(':memory:', structure, { now });
const vs = (b, c, from, to, tag) => { const o = []; for (let v = from; v <= to; v++) o.push({ book: b, chapter: c, verse: v, text: (tag || 't') + v }); return o; };
check('constants', [MAX_AGE, MAX_RUN, MONTHLY_LIMIT], [30 * DAY, 500, 5000]);

cache.put('NIV', vs(JN, 3, 16, 18));
check('cached 3 verses', cache.count('NIV'), 3);
check('get cached', [...cache.get('NIV', vs(JN, 3, 16, 17)).values()], ['t16', 't17']);
clock += 29 * DAY;
check('still fresh at 29 days', cache.get('NIV', vs(JN, 3, 16, 16)).size, 1);
check('purge at 29 days deletes nothing', cache.purgeExpired(), 0);
clock += 1 * DAY + 1;
check('not served after 30 days', cache.get('NIV', vs(JN, 3, 16, 16)).size, 0);
check('purge after 30 days deletes them', cache.purgeExpired(), 3);
check('cache empty', cache.count('NIV'), 0);
cache.put('NIV', vs(JN, 3, 16, 16, 'new'));
check('refreshed verse has a new date', cache.get('NIV', vs(JN, 3, 16, 16)).get(key(JN, 3, 16)), 'new16');
cache.clear('NIV');

// next-verse order follows the KJV numbering across chapters and books
check('next key in chapter', cache.nextKey(key(JN, 3, 35)), key(JN, 3, 36));
check('next key across chapter', cache.nextKey(key(JN, 3, 36)), key(JN, 4, 1));
check('next key across book', cache.nextKey(key(0, 50, 26)), key(1, 1, 1));
check('after Revelation 22:21', cache.nextKey(key(65, 22, 21)), -1);

// a run of 500 is allowed; the 501st consecutive verse removes the oldest fetched
const gen = []; for (let c = 1; c <= 50; c++) gen.push(...vs(0, c, 1, structure[0][c - 1]));  // Genesis: 1533 verses
clock += DAY;
cache.put('ESV', gen.slice(0, 300));
clock += 1000;
cache.put('ESV', gen.slice(300, 500));
check('500 consecutive verses kept', [cache.count('ESV'), cache.runs('ESV').map(r => r.length)], [500, [500]]);
clock += 1000;
const deleted = cache.put('ESV', gen.slice(500, 501));
check('501st verse deletes one', [deleted, cache.count('ESV')], [1, 500]);
check('the oldest-fetched verse (Gen 1:1) went', cache.get('ESV', [gen[0]]).size, 0);
check('the new verse stays', cache.get('ESV', [gen[500]]).size, 1);
check('no run longer than 500', Math.max(...cache.runs('ESV').map(r => r.length)) <= 500, true);
clock += 1000;
cache.put('ESV', gen.slice(501, 700));
check('every run still 500 or less after 200 more', Math.max(...cache.runs('ESV').map(r => r.length)) <= 500, true);
check('the 200 new verses are all kept', cache.get('ESV', gen.slice(501, 700)).size, 199);
// a gap splits runs: two runs of 400 with a gap are fine
cache.clear('ESV');
cache.put('ESV', gen.slice(0, 400));
cache.put('ESV', gen.slice(401, 801));
check('two runs of 400 separated by a gap', cache.runs('ESV').map(r => r.length), [400, 400]);
// filling the gap would make 801: verses are deleted until each run is 500 or less
cache.put('ESV', gen.slice(400, 401));
check('filling the gap trims back to runs of 500 or less', cache.runs('ESV').every(r => r.length <= 500), true);
// one request longer than 500 cannot be kept whole either
const other = new ApiCache(':memory:', structure, { now });
other.put('MSG', gen.slice(0, 600));
check('a single 600-verse put keeps only 500', other.count('MSG'), 500);
// Bibles are counted separately
check('other Bible untouched', cache.count('MSG'), 0);

// monthly calls
clock = Date.UTC(2026, 4, 1, 8);
check('usage starts at 0', cache.usage(), { month: '2026-05', calls: 0, limit: 5000, warn: false });
for (let i = 0; i < 3999; i++) cache.addCall();
check('3999 calls: no warning', cache.usage().warn, false);
check('4000th call (80%) warns', cache.addCall().warn, true);
clock = Date.UTC(2026, 5, 1, 8);
check('new month resets', cache.usage().calls, 0);

// ---------------------------------------------------------------- API.Bible client (mocked)
check('split verse numbers', splitVerses('  [16] For God so loved the world, [17] For God sent not ¶ his Son ', 16),
  [{ verse: 16, text: 'For God so loved the world,' }, { verse: 17, text: 'For God sent not his Son' }]);
check('no verse numbers: one verse', splitVerses(' Jesus wept. ', 35), [{ verse: 35, text: 'Jesus wept.' }]);
check('empty content', splitVerses('', 1), []);

const FAKE_KEY = 'test-key-not-real-0000';
function mockFetch(routes) {
  const calls = [];
  const f = async (url, opts) => {
    calls.push({ url, headers: opts.headers });
    for (const [re, ans] of routes) {
      if (re.test(url)) {
        if (ans === 'network') throw new TypeError('fetch failed');
        const a = typeof ans === 'function' ? ans(url) : ans;
        return { ok: a.status === 200, status: a.status, json: async () => a.body };
      }
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  f.calls = calls;
  return f;
}
const JN316 = '[16] For God so loved the world, that he gave his only Son. ';
const JN31618 = '[16] For God so loved the world. [17] For God did not send his Son. [18] Whoever believes in him. ';

(async () => {
  const c2 = new ApiCache(':memory:', structure, { now: () => Date.UTC(2026, 6, 1) });
  let usageSeen = null;
  const okFetch = mockFetch([
    [/\/bibles$/, { status: 200, body: { data: [{ id: 'abc123', abbreviation: 'TST', name: 'Test Bible', language: { name: 'English', id: 'eng' } }, { id: 'def', abbreviation: 'TS2', name: 'Two', language: { name: 'Shona' } }] } }],
    [/\/bibles\/abc123\/passages\/JHN\.3\.16-JHN\.3\.18\?/, { status: 200, body: { data: { content: JN31618, copyright: 'Test copyright' } } }],
    [/\/bibles\/abc123\/passages\/JHN\.3\.16\?/, { status: 200, body: { data: { content: JN316, copyright: 'Test copyright' } } }],
    [/\/bibles\/abc123$/, { status: 200, body: { data: { copyright: '<p>© Test</p>' } } }]
  ]);
  const api = new ApiBible({ getConfig: () => ({ base: 'https://api.example.test/v1/', key: FAKE_KEY }), cache: c2, structure, fetchImpl: okFetch, onUsage: u => { usageSeen = u; } });

  const t = await api.test();
  check('test connection OK', [t.ok, t.bibles], [true, 2]);
  check('GET {base}/bibles (no double slash)', okFetch.calls[0].url, 'https://api.example.test/v1/bibles');
  check('api-key header sent', okFetch.calls[0].headers['api-key'], FAKE_KEY);
  check('call counted', usageSeen && usageSeen.calls, 1);
  const list = await api.listBibles();
  check('list Bibles', list.map(b => [b.id, b.abbreviation, b.language]), [['abc123', 'TST', 'English'], ['def', 'TS2', 'Shona']]);
  check('copyright without HTML', (await api.bibleInfo('abc123')).copyright, '© Test');

  const r1 = await api.getVerses('API:abc123', 'abc123', { book: JN, chapter: 3, verse: 16 });
  const passageUrl = okFetch.calls[okFetch.calls.length - 1].url;
  check('passage url', passageUrl.split('?')[0], 'https://api.example.test/v1/bibles/abc123/passages/JHN.3.16');
  check('content-type=text', /content-type=text/.test(passageUrl), true);
  check('John 3:16 text', r1.verses.map(v => v.text), ['For God so loved the world, that he gave his only Son.']);
  check('fetched, not cached', [r1.fromCache, r1.copyright], [false, 'Test copyright']);
  const n = okFetch.calls.length;
  const r2 = await api.getVerses('API:abc123', 'abc123', { book: JN, chapter: 3, verse: 16 });
  check('second time from the cache, no call', [r2.fromCache, okFetch.calls.length], [true, n]);
  const r3 = await api.getVerses('API:abc123', 'abc123', { book: JN, chapter: 3, verse: 16, verseEnd: 18 });
  check('range split into verses', r3.verses.map(v => v.verse), [16, 17, 18]);
  check('the key never appears in a result', JSON.stringify([t, list, r1, r2, r3]).includes(FAKE_KEY), false);
  let tooLong = null;
  try { await api.getVerses('API:abc123', 'abc123', { book: 18, chapter: 119, verse: 1, verseEnd: 176 }); } catch (e) { tooLong = e.code; }
  check('a 176-verse chapter is allowed (only >500 is refused)', tooLong === 'too-long', false);

  // errors: 401, 403, 429 with and without cache, network, no key
  const status = (s) => new ApiBible({ getConfig: () => ({ base: 'https://x.test/v1', key: FAKE_KEY }), cache: c2, structure, fetchImpl: mockFetch([[/./, { status: s, body: {} }]]) });
  check('401 invalid key', [(await status(401).test()).code, (await status(401).test()).status], ['invalid-key', 401]);
  check('403 not on plan', (await status(403).test()).code, 'not-on-plan');
  const net = new ApiBible({ getConfig: () => ({ base: 'https://x.test/v1', key: FAKE_KEY }), cache: c2, structure, fetchImpl: mockFetch([[/./, 'network']]) });
  const nt = await net.test();
  check('network error', nt.code, 'network');
  check('error message has no key', nt.message.includes(FAKE_KEY), false);
  const before = c2.usage().calls;
  await net.test();
  check('a call that never reached API.Bible is not counted', c2.usage().calls, before);
  const off = await net.getVerses('API:abc123', 'abc123', { book: JN, chapter: 3, verse: 16, verseEnd: 20 });
  check('offline: falls back to cached verses', [off.stale, off.partial, off.verses.map(v => v.verse)], [true, true, [16, 17, 18]]);
  const lim = await status(429).getVerses('API:abc123', 'abc123', { book: JN, chapter: 3, verse: 17, verseEnd: 19 });
  check('429: falls back to cached verses', [lim.stale, lim.verses.map(v => v.verse)], [true, [17, 18]]);
  let noCache = null;
  try { await net.getVerses('API:abc123', 'abc123', { book: 0, chapter: 1, verse: 1 }); } catch (e) { noCache = e.code; }
  check('offline and nothing cached: error', noCache, 'network');
  const nokey = new ApiBible({ getConfig: () => ({ base: 'https://x.test/v1', key: '' }), cache: c2, structure, fetchImpl: okFetch });
  check('no key set up', (await nokey.test()).code, 'no-key');

  // ---------------------------------------------------------------- USFM converter
  check('clean footnote and strong', cleanVerse('In the \\w beginning|strong="H7225"\\w* God\\f + \\fr 1:1 \\ft Or, at first\\f* created \\nd LORD\\nd* .'), 'In the beginning God created LORD.');
  check('clean cross reference', cleanVerse('Jesus wept\\x - \\xo 11:35 \\xt Lk 19:41\\x*.'), 'Jesus wept.');
  const JHN = [
    '﻿\\id JHN Test Shona',
    '\\h Johani', '\\toc1 Evhangeri yaJohani', '\\toc2 Johani', '\\toc3 Joh',
    '\\mt1 Johani',
    '\\c 1', '\\s1 Chiziviso', '\\p', '\\v 1 Pakutanga paiva neShoko,', 'uye Shoko raiva naMwari.', '\\v 2 Iye aiva', '\\q1 naMwari \\add pakutanga\\add*.',
    '\\c 3', '\\p \\v 16 Nokuti Mwari akada nyika \\wj kwazvo\\wj* \\v 17 Nokuti Mwari haana kutuma\\f + \\ft note\\f* Mwanakomana.',
    '\\v 18-19 Joined verses.'
  ].join('\r\n');
  const book = parseBook(JHN);
  check('book id', book.book, JN);
  check('local book names', book.names, ['Johani', 'Evhangeri yaJohani', 'Joh']);
  check('verse across lines', book.chapters[0][0], 'Pakutanga paiva neShoko, uye Shoko raiva naMwari.');
  check('poetry and \\add', book.chapters[0][1], 'Iye aiva naMwari pakutanga.');
  check('heading is not verse text', book.chapters[0].join(' ').includes('Chiziviso'), false);
  check('two verses on one line', [book.chapters[2][15], book.chapters[2][16]], ['Nokuti Mwari akada nyika kwazvo', 'Nokuti Mwari haana kutuma Mwanakomana.']);
  check('verse bridge 18-19 stored at 18', book.chapters[2][17], 'Joined verses.');
  check('missing chapter 2 is empty', book.chapters[1], []);
  check('not USFM', parseBook('hello'), null);
  const many = []; for (let v = 1; v <= 25; v++) many.push(`\\v ${v} Verse ${v}.`);
  const conv = convertUsfm([{ name: '44JHN.usfm', text: JHN }, { name: '66JUD.usfm', text: '\\id JUD\n\\h Judha\n\\c 1\n\\p ' + many.join(' ') }], { abbrev: 'sna', name: 'Shona Test' });
  check('converted', [conv.translation, conv.name, conv.booksPresent, conv.verses], ['SNA', 'Shona Test', 2, 30]);
  check('66 book slots in order', [conv.books.length, conv.books[42].name, conv.books[64].chapters[0].length], [66, 'John', 25]);
  check('book names kept per book', [conv.bookNames[42][0], conv.bookNames[64][0], conv.bookNames[0].length], ['Johani', 'Judha', 0]);
  const ver = verifyStructure(conv, kjv);
  check('verify: missing books reported', [ver.ok, ver.missingBooks.length], [false, 64]);
  const full = { books: kjv.books.map(b => ({ name: b.name, chapters: b.chapters.map(c => c.slice()) })) };
  check('verify: KJV against itself is ok', verifyStructure(full, kjv), { missingBooks: [], missingVerses: 0, extraVerses: 0, details: [], ok: true });
  full.books[42].chapters[2].length = 30;
  const v2 = verifyStructure(full, kjv);
  check('verify: 6 missing verses reported', [v2.ok, v2.missingVerses, v2.details], [true, 6, ['JHN 3: 30/36']]);
  let empty = null;
  try { convertUsfm([{ name: 'x', text: 'nothing' }], { abbrev: 'x' }); } catch (e) { empty = e.message; }
  check('no verses: error', !!empty, true);

  // ---------------------------------------------------------------- book names in other languages
  const R = require('../src/shared/refparser.js');
  const names = conv.bookNames.map(() => []);
  names[42] = ['Johani', 'Evhangeri yaJohani', 'Joh']; names[44] = ['VaRoma']; names[43] = ['Mabasa'];
  check('local names added', R.setLocalBookNames(names) > 0, true);
  const fr = (t, o) => R.findReferences(t, Object.assign({ bible: kjv }, o || {})).map(r => R.formatRef(r.book, r.chapter, r.verse, r.verseEnd));
  check('Johani 3:16', fr('Johani 3:16'), ['John 3:16']);
  check('VaRoma 8:28', fr('VaRoma 8:28'), ['Romans 8:28']);
  check('Shona chapter/verse words', fr('verenga Johani chitsauko 3 ndima 16 kusvika 18'), ['John 3:16-18']);
  check('spoken Shona book name', fr('johani chapter three verse sixteen', { speech: true }), ['John 3:16']);
  check('short local abbreviation typed only', fr('joh three sixteen', { speech: true }), []);
  check('accents ignored', fr('Génesis 1:1'), ['Genesis 1:1']);
  R.setLocalBookNames([]);
  check('names removed again', fr('Johani 3:16'), []);
  check('English still works', fr('Romans 8:28'), ['Romans 8:28']);

  // ---------------------------------------------------------------- .env reader
  const envFile = path.join(require('os').tmpdir(), 'sf-test-' + process.pid + '.env');
  fs.writeFileSync(envFile, '﻿# comment\r\nAPIBIBLE_BASE_URL=https://rest.api.bible/v1\r\nAPIBIBLE_API_KEY="abc def"\r\n\r\nBAD LINE\r\n');
  const env = readEnvFile(envFile);
  fs.unlinkSync(envFile);
  check('.env with BOM, CRLF and quotes', [env.APIBIBLE_BASE_URL, env.APIBIBLE_API_KEY], ['https://rest.api.bible/v1', 'abc def']);
  check('.env missing file', readEnvFile(envFile + '.none'), {});

  // ---------------------------------------------------------------- Bible file import: VideoPsalm (.vps)
  const zlib = require('zlib');
  const { parseBibleFile, parseJson } = require('../src/main/bibleimport.js');
  const tmp = (name, data) => { const f = path.join(require('os').tmpdir(), `sf-test-${process.pid}-${name}`); fs.writeFileSync(f, data); return f; };
  const importFile = (name, data) => { const f = tmp(name, data); try { return parseBibleFile(f); } finally { fs.unlinkSync(f); } };
  const importError = (name, data) => { try { importFile(name, data); return ''; } catch (e) { return e.message; } };
  // a ZIP with one entry, deflated; flags = 1 marks it password protected
  function zipOf(name, data, flags = 0) {
    const comp = zlib.deflateRawSync(data), nm = Buffer.from(name);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(flags, 6); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nm.length, 26);
    const cen = Buffer.alloc(46); cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(flags, 8); cen.writeUInt16LE(8, 10);
    cen.writeUInt32LE(comp.length, 20); cen.writeUInt32LE(data.length, 24); cen.writeUInt16LE(nm.length, 28); cen.writeUInt32LE(0, 42);
    const cdOff = 30 + nm.length + comp.length;
    const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
    end.writeUInt32LE(46 + nm.length, 12); end.writeUInt32LE(cdOff, 16);
    return Buffer.concat([local, nm, comp, cen, nm, end]);
  }
  // VideoPsalm-style relaxed JSON: unquoted capitalised keys, a raw line break inside a verse, trailing commas
  function videoPsalm(books, opts = {}) {
    let out = '{Guid:"b3f0",Text:"King James Version",Abbreviation:"KJV",Books:[\r\n';
    books.forEach(bk => {
      out += `{${bk.num ? `BookNumber:${bk.num},` : ''}Text:${JSON.stringify(bk.name)},Abbreviation:${JSON.stringify(bk.name.slice(0, 3))},Chapters:[`;
      bk.chapters.forEach((ch, ci) => {
        out += `{ID:${ci + 1},Verses:[`;
        ch.forEach((v, vi) => { out += `{ID:${opts.recordIds ? 100000 + vi : vi + 1},Text:${JSON.stringify(v).replace(/^"For God so loved the world, /, '"For God so loved the world,\r\n')}},`; });
        out += ']},';
      });
      out += ']},\r\n';
    });
    return out + ']}';
  }
  const kjvVps = Buffer.from(videoPsalm(kjv.books.map(b => ({ name: b.name, chapters: b.chapters }))), 'utf8');
  const verseCount = kjv.books.reduce((n, b) => n + b.chapters.reduce((m, c) => m + c.filter(Boolean).length, 0), 0);
  const j316 = kjv.books[42].chapters[2][15];
  const plain = importFile('kjv.vps', kjvVps);
  check('vps: relaxed JSON is repaired', !!plain, true);
  check('vps: every verse read', plain.verses, verseCount);
  check('vps: 66 books', plain.booksPresent, 66);
  check('vps: name and abbreviation from the file', [plain.name, plain.abbrev], ['King James Version', 'KJV']);
  check('vps: line break inside a verse kept as a space', plain.books[42].chapters[2][15], j316);
  check('vps: English names give no local names', plain.bookNames, undefined);
  check('vps zipped', importFile('kjvz.vps', zipOf('kjv.json', kjvVps)).verses, verseCount);
  check('vps gzipped', importFile('kjvg.vps', zlib.gzipSync(kjvVps)).verses, verseCount);
  check('vps UTF-16 with BOM', importFile('kjv16.vps', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(kjvVps.toString('utf8'), 'utf16le')])).verses, verseCount);
  check('vps UTF-8 with BOM', importFile('kjvbom.vps', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), kjvVps])).verses, verseCount);
  check('vps password-protected ZIP: clear error', /password/.test(importError('kjvp.vps', zipOf('kjv.json', kjvVps, 1))), true);
  check('vpc (VideoPsalm, locked): explains how to export', /uncompressed \.json/.test(importError('gnt.vpc', zipOf('GNT.json', kjvVps, 1))), true);
  // record IDs (not verse numbers) fall back to the verse's position
  const rec = importFile('rec.vps', Buffer.from(videoPsalm(kjv.books.map(b => ({ name: b.name, chapters: b.chapters })), { recordIds: true })));
  check('vps record IDs: John 3:16 by position', rec.books[42].chapters[2][15], j316);
  // a Shona Bible with some books: names it does not know are placed by BookNumber, and kept for references
  const sna = importFile('sna.vps', Buffer.from(videoPsalm([
    { name: 'Genesisi', num: 1, chapters: kjv.books[0].chapters },
    { name: 'Mateo', num: 40, chapters: kjv.books[39].chapters },
    { name: 'Johani', num: 43, chapters: kjv.books[42].chapters }
  ])));
  check('vps Shona: books placed by number', [0, 39, 42].map(i => sna.books[i].chapters.length), [50, 28, 21]);
  check('vps Shona: John 3:16', sna.books[42].chapters[2][15], j316);
  check('vps Shona: local book names kept', [sna.bookNames[42].includes('Johani'), sna.bookNames[39].includes('Mateo')], [true, true]);
  check('vps Shona: missing books listed', sna.missing.length, 63);
  check('relaxed JSON details', parseJson("{a:1, b:'x\\'y', c:[1,2,], d:\"two\nlines\", // note\n e:true,}"), { a: 1, b: "x'y", c: [1, 2], d: 'two\nlines', e: true });
  check('vps: not a Bible gives a clear error', /No Bible verses/.test(importError('empty.vps', Buffer.from('{Text:"x",Books:[]}'))), true);

  // ---------------------------------------------------------------- VideoPsalm .vpc (WinZip-AES round-trip)
  // Encrypt a Bible the way VideoPsalm does (one WinZip AES-256 entry under its fixed password), then import
  // it, to exercise the real decryptor (bibles/vpc.js) and the Testaments flattening. A fixed salt keeps the
  // bytes deterministic. aesCtr is the same little-endian CTR as decryption, which is symmetric.
  const crypto = require('crypto');
  const { PASSWORD } = require('../src/main/bibles/vpc.js');
  function aesCtr(key, data) {
    const out = Buffer.allocUnsafe(data.length), ctr = Buffer.alloc(16);
    const ecb = crypto.createCipheriv('aes-' + key.length * 8 + '-ecb', key, null); ecb.setAutoPadding(false);
    for (let off = 0; off < data.length; off += 16) {
      for (let i = 0; i < 16; i++) { ctr[i] = (ctr[i] + 1) & 0xFF; if (ctr[i] !== 0) break; }
      const ks = ecb.update(ctr), n = Math.min(16, data.length - off);
      for (let i = 0; i < n; i++) out[off + i] = data[off + i] ^ ks[i];
    }
    return out;
  }
  function vpcOf(name, data) {                                   // one WinZip-AES-256 entry, as VideoPsalm writes
    const comp = zlib.deflateRawSync(data), salt = Buffer.alloc(16, 0x42);
    const dk = crypto.pbkdf2Sync(PASSWORD, salt, 1000, 66, 'sha1');
    const cipher = aesCtr(dk.subarray(0, 32), comp);
    const auth = crypto.createHmac('sha1', dk.subarray(32, 64)).update(cipher).digest().subarray(0, 10);
    const blob = Buffer.concat([salt, dk.subarray(64), cipher, auth]), nm = Buffer.from(name);
    const extra = Buffer.alloc(11); extra.writeUInt16LE(0x9901, 0); extra.writeUInt16LE(7, 2);            // 0x9901 AES record
    extra.writeUInt16LE(1, 4); extra.write('AE', 6, 'latin1'); extra[8] = 3; extra.writeUInt16LE(8, 9);   // AE-1, AES-256, deflate
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(1, 6); local.writeUInt16LE(99, 8);
    local.writeUInt32LE(blob.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nm.length, 26); local.writeUInt16LE(extra.length, 28);
    const cen = Buffer.alloc(46); cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(1, 8); cen.writeUInt16LE(99, 10);
    cen.writeUInt32LE(blob.length, 20); cen.writeUInt32LE(data.length, 24); cen.writeUInt16LE(nm.length, 28); cen.writeUInt16LE(extra.length, 30); cen.writeUInt32LE(0, 42);
    const cdOff = 30 + nm.length + extra.length + blob.length;
    const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
    end.writeUInt32LE(46 + nm.length + extra.length, 12); end.writeUInt32LE(cdOff, 16);
    return Buffer.concat([local, nm, extra, blob, cen, nm, extra, end]);
  }
  // VideoPsalm's real shape: books nested under two Testaments, book ids 0-based (global), chapter/verse ids
  // default to 1 (so the first of each omits its id). opts.foreign renames a book (by global index) so its
  // name and abbreviation will not resolve and it must be placed by id; opts.gap drops one verse number.
  function videoPsalmVpc(books, opts = {}) {
    const emit = (bk, gi) => {
      const nm = (opts.foreign && opts.foreign[gi]) || bk.name;
      let s = '{' + (gi ? `ID:${gi},` : '') + `Text:${JSON.stringify(nm)},Abbreviation:${JSON.stringify(nm.slice(0, 3))},Chapters:[`;
      bk.chapters.forEach((ch, ci) => {
        s += '{' + (ci ? `ID:${ci + 1},` : '') + 'Verses:[';
        ch.forEach((v, vi) => {
          if (opts.gap && opts.gap.book === gi && opts.gap.chapter === ci && opts.gap.verse === vi + 1) return;
          s += '{' + (vi ? `ID:${vi + 1},` : '') + `Text:${JSON.stringify(v)}},`;
        });
        s += ']},';
      });
      return s + ']}';
    };
    const ot = books.slice(0, 39).map((bk, i) => emit(bk, i)).join(',\r\n');
    const nt = books.slice(39).map((bk, i) => emit(bk, i + 39)).join(',\r\n');
    return `{Guid:"b3f0",Text:"King James Version",Abbreviation:"KJV",IsCompressed:1,Testaments:[{Books:[${ot}]},{Books:[${nt}]}]}`;
  }
  const kjvBooks = kjv.books.map(b => ({ name: b.name, chapters: b.chapters }));
  const vpcBible = Buffer.from(videoPsalmVpc(kjvBooks), 'utf8');
  const vpc = importFile('kjv.vpc', vpcOf('KJV.json', vpcBible));
  check('vpc: decrypts WinZip-AES and reads every verse', vpc.verses, verseCount);
  check('vpc: 66 books across two testaments', vpc.booksPresent, 66);
  check('vpc: name and abbreviation from the file', [vpc.name, vpc.abbrev], ['King James Version', 'KJV']);
  check('vpc: John 3:16 (NT testament; first verse omits its id)', vpc.books[42].chapters[2][15], j316);
  check('vpc: same password decrypts a second file', importFile('kjv2.vpc', vpcOf('KJV.json', vpcBible)).verses, verseCount);
  // a tampered ciphertext byte is caught by the entry's HMAC
  const bad = vpcOf('KJV.json', vpcBible); bad[30 + bad.readUInt16LE(26) + bad.readUInt16LE(28) + 20] ^= 0xff;
  check('vpc: corrupt file is rejected', /integrity|corrupt|password/i.test(importError('bad.vpc', bad)), true);
  // a book whose name/abbreviation are not English must be placed by its 0-based id, not collide with Genesis
  const foreign = importFile('fgn.vpc', vpcOf('KJV.json', Buffer.from(videoPsalmVpc(kjvBooks, { foreign: { 1: 'Ekisodo' } }))));
  check('vpc: 0-based book id places Exodus at index 1', [foreign.books[0].chapters.length, foreign.books[1].chapters.length], [50, 40]);
  check('vpc: unknown book name kept for references', foreign.bookNames[1].includes('Ekisodo'), true);
  // a dropped verse number leaves an empty slot and the next verse keeps its number (versification gap)
  const gap = importFile('gap.vpc', vpcOf('KJV.json', Buffer.from(videoPsalmVpc(kjvBooks, { gap: { book: 0, chapter: 0, verse: 4 } }))));
  check('vpc: versification gap leaves verse 4 empty', gap.books[0].chapters[0][3], '');
  check('vpc: verse after a gap keeps its number', gap.books[0].chapters[0][4], kjv.books[0].chapters[0][4]);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
