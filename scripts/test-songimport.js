// Tests for song import (src/main/songimport.js). Sample files for each format are built here.
// Run with: node scripts/test-songimport.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const S = require('../src/main/songimport.js');

let pass = 0, fail = 0;
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`}`);
}

// a stored (uncompressed) zip
function zip(files) {
  const parts = [], central = [];
  let off = 0;
  for (const [name, data] of Object.entries(files)) {
    const nb = Buffer.from(name, 'utf8'), d = Buffer.from(data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x800, 6);
    h.writeUInt32LE(d.length, 18); h.writeUInt32LE(d.length, 22); h.writeUInt16LE(nb.length, 26);
    parts.push(h, nb, d);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x800, 8);
    c.writeUInt32LE(d.length, 20); c.writeUInt32LE(d.length, 24); c.writeUInt16LE(nb.length, 28); c.writeUInt32LE(off, 42);
    central.push(c, nb);
    off += 30 + nb.length + d.length;
  }
  const cd = Buffer.concat(central);
  const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(Object.keys(files).length, 8); e.writeUInt16LE(Object.keys(files).length, 10);
  e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, e]);
}

// protobuf encoding for the ProPresenter 7 sample
const varint = (n) => { const b = []; while (n > 127) { b.push((n & 127) | 128); n >>>= 7; } b.push(n); return Buffer.from(b); };
const fld = (f, v) => Buffer.isBuffer(v) || typeof v === 'string'
  ? Buffer.concat([varint(f * 8 + 2), varint(Buffer.byteLength(v)), Buffer.from(v)])
  : Buffer.concat([varint(f * 8), varint(v)]);
const msg = (...parts) => Buffer.concat(parts);

const RTF1 = '{\\rtf1\\ansi\\ansicpg1252\\cocoartf2580{\\fonttbl\\f0\\fswiss\\fcharset0 Helvetica;}{\\colortbl;\\red255\\green255\\blue255;}\\pard\\qc\\f0\\fs80 \\cf1 Amazing grace how sweet the sound\\\nThat saved a wretch like me}';
const RTF2 = '{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}\\f0 I once was lost but now am found\\par Was blind but now I see}';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lw-songs-'));
try {
  // ------------------------------------------------ RTF
  check('rtf: lines, escapes, unicode', S.rtfToText('{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}{\\*\\generator Msftedit;}\\f0 Je\\\'e9sus \\u8217?s love\\par Line two\\line three}'), 'Jeésus ’s love\nLine two\nthree');
  check('rtf: plain text passes through', S.rtfToText('plain'), 'plain');
  check('section tags', ['v1', 'c', 'b2', 'p', 'Chorus 2'].map(S.sectionName), ['Verse 1', 'Chorus', 'Bridge 2', 'Pre-Chorus', 'Chorus 2']);

  // ------------------------------------------------ text
  const t = S.parseText('Fallback', 'Title: Holy Ground\r\nAuthor: G. Davis\r\nCCLI: 123\r\n\r\n[Verse 1]\r\nWe are standing\r\non holy ground');
  check('text: header lines', [t[0].title, t[0].author, t[0].ccli], ['Holy Ground', 'G. Davis', '123']);
  check('text: lyrics kept', t[0].lyrics, '[Verse 1]\nWe are standing\non holy ground');

  // ------------------------------------------------ OpenLP database
  const olp = path.join(tmp, 'songs.sqlite');
  let db = new DatabaseSync(olp);
  db.exec(`CREATE TABLE songs (id INTEGER PRIMARY KEY, title TEXT, alternate_title TEXT, lyrics TEXT, verse_order TEXT, copyright TEXT, ccli_number TEXT);
    CREATE TABLE authors (id INTEGER PRIMARY KEY, first_name TEXT, last_name TEXT, display_name TEXT);
    CREATE TABLE authors_songs (author_id INTEGER, song_id INTEGER, author_type TEXT);`);
  db.prepare('INSERT INTO songs VALUES (1, ?, NULL, ?, ?, ?, ?)').run('10,000 Reasons',
    `<?xml version='1.0' encoding='UTF-8'?>\n<song version="1.0"><lyrics><verse type="c" label="1"><![CDATA[Bless the Lord O my soul\nO my soul]]></verse><verse type="v" label="1"><![CDATA[The sun comes up {st}it's a new day{/st} dawning]]></verse></lyrics></song>`,
    'c1 v1 c1', '2011 sixsteps Music', '6016351');
  db.prepare("INSERT INTO authors VALUES (1, 'Matt', 'Redman', 'Matt Redman'), (2, 'Jonas', 'Myrin', 'Jonas Myrin')").run();
  db.prepare('INSERT INTO authors_songs VALUES (1, 1, NULL), (2, 1, NULL)').run();
  db.close();
  const o = S.parseFile(olp);
  check('openlp: one song with authors', [o.length, o[0].title, o[0].author, o[0].ccli], [1, '10,000 Reasons', 'Matt Redman, Jonas Myrin', '6016351']);
  check('openlp: verse order and formatting tags', o[0].lyrics, "[Chorus 1]\nBless the Lord O my soul\nO my soul\n\n[Verse 1]\nThe sun comes up it's a new day dawning\n\n[Chorus 1]\nBless the Lord O my soul\nO my soul");

  // ------------------------------------------------ OpenLP service (.osz)
  const osj = JSON.stringify([
    { openlp_core: { 'lite-service': false, service_theme: '' } },
    { serviceitem: { header: { name: 'songs', title: 'How Great Thou Art', data: { title: 'how great thou art', authors: 'Carl Boberg' }, xml_version: null },
      data: [{ title: 'O Lord my God', raw_slide: 'O Lord my God when I in awesome wonder\nConsider all the worlds', verseTag: 'V1' },
        { title: 'Then sings', raw_slide: 'Then sings my soul\nmy Saviour God to Thee', verseTag: 'C1' }] } },
    { serviceitem: { header: { name: 'bibles', title: 'John 3:16' }, data: [] } },
    { serviceitem: { header: { name: 'songs', title: 'Open Song', xml_version: '<?xml version="1.0"?><song xmlns="http://openlyrics.info/namespace/2009/song" version="0.8"><properties><titles><title>Here I Am to Worship</title></titles><authors><author>Tim Hughes</author></authors><ccliNo>3266032</ccliNo></properties><lyrics><verse name="v1"><lines>Light of the world<br/>You stepped down into darkness</lines></verse><verse name="c1"><lines>Here I am to worship</lines></verse></lyrics></song>' }, data: [] } }
  ]);
  const osz = path.join(tmp, 'Sunday.osz');
  fs.writeFileSync(osz, zip({ 'service_data.osj': osj }));
  const sv = S.parseFile(osz);
  check('osz: only the songs', sv.map(x => x.title), ['How Great Thou Art', 'Here I Am to Worship']);
  check('osz: slides with section names', sv[0].lyrics, '[Verse 1]\nO Lord my God when I in awesome wonder\nConsider all the worlds\n\n[Chorus 1]\nThen sings my soul\nmy Saviour God to Thee');
  check('osz: OpenLyrics song', [sv[1].author, sv[1].ccli, sv[1].lyrics], ['Tim Hughes', '3266032', '[Verse 1]\nLight of the world\nYou stepped down into darkness\n\n[Chorus 1]\nHere I am to worship']);

  // ------------------------------------------------ EasyWorship 6/7 database
  const ewDir = path.join(tmp, 'ew'); fs.mkdirSync(ewDir);
  db = new DatabaseSync(path.join(ewDir, 'Songs.db'));
  db.exec('CREATE TABLE song (rowid INTEGER PRIMARY KEY, song_item_uid TEXT, title TEXT, author TEXT, copyright TEXT, administrator TEXT, reference_number TEXT)');
  db.prepare("INSERT INTO song (rowid, title, author, copyright, reference_number) VALUES (1, 'Amazing Grace', 'John Newton', 'Public Domain', '22025'), (2, 'Empty', '', '', '')").run();
  db.close();
  db = new DatabaseSync(path.join(ewDir, 'SongWords.db'));
  db.exec('CREATE TABLE word (rowid INTEGER PRIMARY KEY, song_id INTEGER, words TEXT)');
  db.prepare('INSERT INTO word (song_id, words) VALUES (1, ?)').run('{\\rtf1\\ansi\\deff0\\sdeasyworship2{\\fonttbl{\\f0 Tahoma;}}{\\colortbl ;}\\pard Verse 1\\par Amazing grace how sweet the sound\\par That saved a wretch like me\\par\\par Chorus\\par My chains are gone\\par}');
  db.close();
  const ew = S.parseFile(path.join(ewDir, 'Songs.db'));
  check('easyworship db: songs, authors, ccli', ew.map(x => [x.title, x.author, x.ccli]), [['Amazing Grace', 'John Newton', '22025'], ['Empty', '', '']]);
  check('easyworship db: RTF words with sections', ew[0].lyrics, '[Verse 1]\nAmazing grace how sweet the sound\nThat saved a wretch like me\n\n[Chorus]\nMy chains are gone');

  // ------------------------------------------------ EasyWorship schedule (.ewsx)
  const mainDb = path.join(tmp, 'main.db');
  db = new DatabaseSync(mainDb);
  db.exec(`CREATE TABLE presentation (presentation_id INTEGER PRIMARY KEY, title TEXT, author TEXT, copyright TEXT, presentation_type TEXT);
    CREATE TABLE slide (slide_id INTEGER PRIMARY KEY, presentation_id INTEGER, order_index INTEGER, title TEXT);
    CREATE TABLE element (element_id INTEGER PRIMARY KEY, slide_id INTEGER, rtf TEXT);`);
  db.prepare("INSERT INTO presentation VALUES (1, 'Great Is Thy Faithfulness', 'Thomas Chisholm', '1923', 'song'), (2, 'Welcome', '', '', 'presentation')").run();
  db.prepare("INSERT INTO slide VALUES (10, 1, 2, 'Chorus'), (11, 1, 1, 'Verse 1'), (12, 2, 1, 'x')").run();
  db.prepare('INSERT INTO element VALUES (100, 10, ?), (101, 11, ?), (102, 12, ?)').run(
    '{\\rtf1 Chorus\\par Great is Thy faithfulness}', '{\\rtf1 Verse 1\\par Great is Thy faithfulness O God my Father}', '{\\rtf1 Welcome to church}');
  db.close();
  const ewsx = path.join(tmp, 'Service.ewsx');
  fs.writeFileSync(ewsx, zip({ 'main.db': fs.readFileSync(mainDb), 'resources/bg.jpg': 'jpg' }));
  const es = S.parseFile(ewsx);
  check('ewsx: songs only, slide order', [es.length, es[0].title, es[0].author], [1, 'Great Is Thy Faithfulness', 'Thomas Chisholm']);
  check('ewsx: lyrics', es[0].lyrics, '[Verse 1]\nGreat is Thy faithfulness O God my Father\n\n[Chorus]\nGreat is Thy faithfulness');

  // ------------------------------------------------ ProPresenter 6
  const b64 = (s) => Buffer.from(s).toString('base64');
  const pro6 = `<?xml version="1.0" encoding="utf-8"?>
<RVPresentationDocument height="1080" width="1920" CCLISongTitle="Amazing Grace" CCLIAuthor="John Newton" CCLICopyrightYear="1779" CCLIPublisher="Public Domain" CCLISongNumber="22025" versionNumber="600">
  <array rvXMLIvarName="groups">
    <RVSlideGrouping name="Verse 1" uuid="A" color="1 1 1 1">
      <array rvXMLIvarName="slides">
        <RVDisplaySlide backgroundColor="0 0 0 1" enabled="true" uuid="S1"><array rvXMLIvarName="displayElements">
          <RVTextElement displayName="Default" uuid="T1"><NSString rvXMLIvarName="PlainText">${b64('Amazing grace how sweet the sound\nThat saved a wretch like me')}</NSString><NSString rvXMLIvarName="RTFData">${b64(RTF1)}</NSString></RVTextElement>
        </array></RVDisplaySlide>
        <RVDisplaySlide enabled="true" uuid="S2"><array rvXMLIvarName="displayElements">
          <RVTextElement uuid="T2"><NSString rvXMLIvarName="RTFData">${b64(RTF2)}</NSString></RVTextElement>
        </array></RVDisplaySlide>
      </array>
    </RVSlideGrouping>
    <RVSlideGrouping name="Chorus" uuid="B"><array rvXMLIvarName="slides">
      <RVDisplaySlide enabled="false" uuid="S3"><array rvXMLIvarName="displayElements"><RVTextElement uuid="T3"><NSString rvXMLIvarName="PlainText">${b64('hidden slide')}</NSString></RVTextElement></array></RVDisplaySlide>
      <RVDisplaySlide enabled="true" uuid="S4"><array rvXMLIvarName="displayElements"><RVTextElement uuid="T4"><NSString rvXMLIvarName="PlainText">${b64('My chains are gone')}</NSString></RVTextElement></array></RVDisplaySlide>
    </array></RVSlideGrouping>
  </array>
</RVPresentationDocument>`;
  fs.writeFileSync(path.join(tmp, 'Amazing.pro6'), pro6);
  const p6 = S.parseFile(path.join(tmp, 'Amazing.pro6'));
  check('pro6: CCLI fields', [p6[0].title, p6[0].author, p6[0].ccli, p6[0].copyright], ['Amazing Grace', 'John Newton', '22025', '1779 Public Domain']);
  check('pro6: groups, plain text and RTF, disabled slide skipped', p6[0].lyrics,
    '[Verse 1]\nAmazing grace how sweet the sound\nThat saved a wretch like me\n\n[Verse 1]\nI once was lost but now am found\nWas blind but now I see\n\n[Chorus]\nMy chains are gone');

  // ------------------------------------------------ ProPresenter 7
  const uuid = (s) => msg(fld(1, s));
  const textEl = (rtf) => msg(fld(1, uuid('E')), fld(2, 'Text'), fld(13, msg(fld(3, Buffer.from(rtf, 'latin1')))));
  const slide = (rtf) => msg(fld(1, uuid('C' + rtf.length)), fld(10, msg(fld(2, msg(fld(1, msg(fld(1, textEl(rtf)))))))));
  const pres = msg(
    fld(1, msg(fld(1, 2))), fld(2, uuid('P')), fld(3, 'Amazing Grace'),
    fld(12, msg(fld(1, msg(fld(1, uuid('G1')), fld(2, 'Verse 1'))), fld(2, uuid('C1')))),
    fld(13, slide(RTF1)), fld(13, slide(RTF2)),
    fld(12, msg(fld(1, msg(fld(1, uuid('G2')), fld(2, 'Chorus'))), fld(2, uuid('C3')))),
    fld(13, slide("{\\rtf1\\ansi My chains are gone\\par I\\u8217\\'92ve been set free}")));
  fs.writeFileSync(path.join(tmp, 'Amazing Grace.pro'), pres);
  const p7 = S.parseFile(path.join(tmp, 'Amazing Grace.pro'));
  check('pro7: title from the file name', p7[0].title, 'Amazing Grace');
  check('pro7: RTF slides with group names', p7[0].lyrics,
    '[Verse 1]\nAmazing grace how sweet the sound\nThat saved a wretch like me\n\n[Verse 1]\nI once was lost but now am found\nWas blind but now I see\n\n[Chorus]\nMy chains are gone\nI’ve been set free');

  // ------------------------------------------------ errors and duplicates
  fs.writeFileSync(path.join(tmp, 'junk.pro'), Buffer.from([0xff, 0xff, 0xff, 0x07, 0x00]));
  let err = null; try { S.parseFile(path.join(tmp, 'junk.pro')); } catch (e) { err = e.message; }
  check('junk file gives a message', err, 'Not a ProPresenter 7 file');
  const lib = [{ title: 'Amazing Grace!', lyrics: '[Verse 1]\nAmazing grace how sweet the sound' }, { title: 'Other', lyrics: 'x' }];
  check('duplicate by title', !!S.findDuplicate({ title: 'amazing grace', lyrics: 'different words' }, lib), true);
  check('duplicate by words with another title', !!S.findDuplicate({ title: 'Grace (Amazing)', lyrics: 'Amazing grace how sweet the sound' }, lib), true);
  check('new song is not a duplicate', S.findDuplicate({ title: 'New Song', lyrics: 'fresh words' }, lib), null);
} finally {
  // SONG_FIXTURE_DIR=<folder> keeps the sample files (for trying the import dialog)
  if (process.env.SONG_FIXTURE_DIR) fs.cpSync(tmp, process.env.SONG_FIXTURE_DIR, { recursive: true });
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
