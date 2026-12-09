// Converts Bible files in common formats into ScriptureFlow's format:
//   { translation: 'ABBR', name: 'Full name', books: [ { name, chapters: [ [verse text, ...], ... ] } x66 ] }
// Supported: ScriptureFlow / scrollmapper / thiagobodruk / verse-list JSON, Zefania XML, OpenSong XML,
// OSIS XML, eBible VPL XML/text ("GEN 1:1 text"), CSV/TSV with book/chapter/verse/text columns,
// MyBible (.SQLite3) and OpenLP (.sqlite) databases.
const fs = require('fs');
const path = require('path');

const BOOKS = [
  'Genesis', 'Exodus', 'Leviticus', 'Numbers', 'Deuteronomy', 'Joshua', 'Judges', 'Ruth',
  '1 Samuel', '2 Samuel', '1 Kings', '2 Kings', '1 Chronicles', '2 Chronicles', 'Ezra',
  'Nehemiah', 'Esther', 'Job', 'Psalms', 'Proverbs', 'Ecclesiastes', 'Song of Solomon',
  'Isaiah', 'Jeremiah', 'Lamentations', 'Ezekiel', 'Daniel', 'Hosea', 'Joel', 'Amos',
  'Obadiah', 'Jonah', 'Micah', 'Nahum', 'Habakkuk', 'Zephaniah', 'Haggai', 'Zechariah',
  'Malachi', 'Matthew', 'Mark', 'Luke', 'John', 'Acts', 'Romans', '1 Corinthians',
  '2 Corinthians', 'Galatians', 'Ephesians', 'Philippians', 'Colossians', '1 Thessalonians',
  '2 Thessalonians', '1 Timothy', '2 Timothy', 'Titus', 'Philemon', 'Hebrews', 'James',
  '1 Peter', '2 Peter', '1 John', '2 John', '3 John', 'Jude', 'Revelation'
];

// Extra names and codes (OSIS, Paratext/USFM, eBible VPL, common abbreviations) per book.
const ALIASES = [
  'gen gn ge', 'exo exod ex', 'lev lv le', 'num nm nu nb', 'deu deut dt de', 'jos josh', 'jdg judg jg', 'rut ru rth',
  '1sa 1sam 1sm isamuel firstsamuel 1kingdoms', '2sa 2sam 2sm iisamuel secondsamuel 2kingdoms',
  '1ki 1kgs 1kin ikings firstkings 3kingdoms', '2ki 2kgs 2kin iikings secondkings 4kingdoms',
  '1ch 1chr 1chron ichronicles firstchronicles', '2ch 2chr 2chron iichronicles secondchronicles',
  'ezr ezra', 'neh ne', 'est esth es', 'job jb', 'psa ps psalm pss psalter', 'pro prov pr prv', 'ecc eccl ec qoh qoheleth',
  'sng sol song sos songofsongs songs canticles cant', 'isa is', 'jer je jr', 'lam la', 'ezk eze ezek', 'dan da dn',
  'hos ho', 'jol joe joel jl', 'amo am', 'oba obad ob', 'jon jnh', 'mic mi', 'nam nah na', 'hab', 'zep zeph zp',
  'hag hg', 'zec zech zc', 'mal ml', 'mat matt mt', 'mrk mar mk mr', 'luk lk lu', 'jhn joh jn jo',
  'act ac actsoftheapostles', 'rom ro rm', '1co 1cor icorinthians firstcorinthians', '2co 2cor iicorinthians secondcorinthians',
  'gal ga', 'eph ephes', 'php phi phil pp', 'col', '1th 1thess 1thes ithessalonians firstthessalonians',
  '2th 2thess 2thes iithessalonians secondthessalonians', '1ti 1tim itimothy firsttimothy', '2ti 2tim iitimothy secondtimothy',
  'tit ti', 'phm phlm philem', 'heb he', 'jas jam jm', '1pe 1pet 1pt ipeter firstpeter', '2pe 2pet 2pt iipeter secondpeter',
  '1jn 1jo 1joh ijohn firstjohn', '2jn 2jo 2joh iijohn secondjohn', '3jn 3jo 3joh iiijohn thirdjohn', 'jud jude jd',
  'rev re rv revelations apocalypse revelationofjohn'
];

const norm = s => String(s || '').toLowerCase().replace(/^the\s+/, '').replace(/[^a-z0-9]/g, '');
const LOOKUP = new Map();
BOOKS.forEach((b, i) => {
  LOOKUP.set(norm(b), i);
  ALIASES[i].split(' ').forEach(a => { if (!LOOKUP.has(a)) LOOKUP.set(a, i); });
});
['first', 'second', 'third'].forEach((w, n) => {
  BOOKS.forEach((b, i) => { if (b.startsWith(n + 1 + ' ')) LOOKUP.set(norm(w + b.slice(2)), i); });
});
// MyBible book numbers (10 = Genesis ... 730 = Revelation)
const MYBIBLE = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 190, 220, 230, 240, 250, 260,
  290, 300, 310, 330, 340, 350, 360, 370, 380, 390, 400, 410, 420, 430, 440, 450, 460, 470, 480, 490, 500, 510, 520,
  530, 540, 550, 560, 570, 580, 590, 600, 610, 620, 630, 640, 650, 660, 670, 680, 690, 700, 710, 720, 730];

function bookIndex(name) {
  if (name == null) return -1;
  const k = norm(name);
  if (LOOKUP.has(k)) return LOOKUP.get(k);
  // "1 Kings (3 Kingdoms)", "Psalms of David", "The Gospel according to Matthew"
  const m = /according\s+to\s+(?:st\.?\s*)?(\w+)/i.exec(name);
  if (m && LOOKUP.has(norm(m[1]))) return LOOKUP.get(norm(m[1]));
  for (const [key, i] of LOOKUP) if (key.length >= 4 && k.startsWith(key)) return i;
  return -1;
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decode(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENT[e.toLowerCase()] !== undefined ? ENT[e.toLowerCase()] : m;
  });
}

// Strip footnotes, cross references, Strong's numbers and markup from verse text.
function cleanText(t) {
  return decode(String(t == null ? '' : t)
    .replace(/<(note|f|n|x|rf|S|m|fn|ref|reference)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ''))
    .replace(/[¶\u200b]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim();
}

function attr(tag, name) {
  const m = new RegExp('\\b' + name + '\\s*=\\s*("([^"]*)"|\'([^\']*)\')', 'i').exec(tag);
  return m ? decode(m[2] !== undefined ? m[2] : m[3]) : null;
}

class Builder {
  constructor() { this.books = BOOKS.map(name => ({ name, chapters: [] })); this.count = 0; this.unknown = new Set(); }
  add(book, chapter, verse, text) {
    const b = typeof book === 'number' ? book : bookIndex(book);
    if (b < 0 || b > 65) { if (book != null) this.unknown.add(String(book)); return; }
    chapter = parseInt(chapter, 10); verse = parseInt(verse, 10);
    if (!(chapter > 0) || !(verse > 0) || chapter > 200 || verse > 200) return;
    text = cleanText(text);
    if (!text) return;
    const chs = this.books[b].chapters;
    while (chs.length < chapter) chs.push([]);
    const ch = chs[chapter - 1];
    while (ch.length < verse) ch.push('');
    if (!ch[verse - 1]) this.count++;
    ch[verse - 1] = ch[verse - 1] ? ch[verse - 1] + ' ' + text : text;
  }
}

// ---------------------------------------------------------------- format readers
function fromJson(data, b, meta) {
  if (Array.isArray(data) && data.length && Array.isArray(data[0].chapters)) data = { books: data };   // thiagobodruk
  if (data && Array.isArray(data.books)) {
    meta.name = meta.name || data.name || data.translation;
    const byOrder = data.books.length === 66;
    data.books.forEach((bk, i) => {
      let idx = bookIndex(bk.name || bk.book || bk.abbrev);
      if (idx < 0 && byOrder) idx = i;
      (bk.chapters || []).forEach((ch, ci) => {
        const vs = Array.isArray(ch) ? ch : (ch.verses || []);
        const cn = Array.isArray(ch) ? ci + 1 : (ch.chapter || ci + 1);
        vs.forEach((v, vi) => {
          if (typeof v === 'string') b.add(idx < 0 ? bk.name : idx, cn, vi + 1, v);
          else b.add(idx < 0 ? bk.name : idx, v.chapter || cn, v.verse || v.number || vi + 1, v.text);
        });
      });
    });
    return;
  }
  // flat verse list: [{book_name|book, chapter, verse, text}] or {verses: [...]}
  const list = Array.isArray(data) ? data : (data && (data.verses || data.data)) || [];
  if (data && data.metadata) meta.name = meta.name || data.metadata.name;
  list.forEach(v => {
    let bk = v.book_name || v.bookName || v.book;
    if (typeof bk === 'number' || /^\d+$/.test(bk)) bk = parseInt(bk, 10) - 1;
    b.add(bk, v.chapter, v.verse, v.text);
  });
}

function fromXml(xml, b, meta) {
  if (/<XMLBIBLE/i.test(xml)) {                                   // Zefania
    meta.name = meta.name || attr(/<XMLBIBLE[^>]*>/i.exec(xml)[0], 'biblename');
    const t = /<title>([\s\S]*?)<\/title>/i.exec(xml); if (t && !meta.name) meta.name = cleanText(t[1]);
    const bookRe = /<BIBLEBOOK\b([^>]*)>([\s\S]*?)<\/BIBLEBOOK>/gi;
    let m;
    while ((m = bookRe.exec(xml))) {
      const num = parseInt(attr(m[1], 'bnumber'), 10);
      const idx = num >= 1 && num <= 66 ? num - 1 : bookIndex(attr(m[1], 'bname'));
      const chRe = /<CHAPTER\b([^>]*)>([\s\S]*?)<\/CHAPTER>/gi;
      let c;
      while ((c = chRe.exec(m[2]))) {
        const cn = attr(c[1], 'cnumber');
        const vRe = /<VERS\b([^>]*)>([\s\S]*?)<\/VERS>/gi;
        let v;
        while ((v = vRe.exec(c[2]))) b.add(idx, cn, attr(v[1], 'vnumber'), v[2]);
      }
    }
    return;
  }
  if (/<osis[\s>]/i.test(xml) || /osisID=/.test(xml)) {             // OSIS
    const t = /<title>([\s\S]*?)<\/title>/i.exec(xml); if (t) meta.name = meta.name || cleanText(t[1]);
    const w = /<work\b[^>]*osisWork="([^"]+)"/i.exec(xml); if (w) meta.abbrev = meta.abbrev || w[1];
    if (/<verse\b[^>]*\bsID=/i.test(xml)) {                          // milestone verses
      const re = /<verse\b([^>]*?)\bsID="([^"]+)"[^>]*\/>([\s\S]*?)<verse\b[^>]*\beID="\2"[^>]*\/>/g;
      let m;
      while ((m = re.exec(xml))) {
        const id = attr(m[1], 'osisID') || m[2];
        const p = id.split(' ')[0].split('.');
        b.add(p[0], p[1], p[2], m[3]);
      }
    } else {
      const re = /<verse\b([^>]*)>([\s\S]*?)<\/verse>/g;
      let m;
      while ((m = re.exec(xml))) {
        const id = attr(m[1], 'osisID'); if (!id) continue;
        const p = id.split(' ')[0].split('.');
        b.add(p[0], p[1], p[2], m[2]);
      }
    }
    return;
  }
  if (/<v\b[^>]*\bb="/i.test(xml)) {                                // eBible VPL XML
    const re = /<v\b([^>]*)>([\s\S]*?)<\/v>/gi;
    let m;
    while ((m = re.exec(xml))) b.add(attr(m[1], 'b'), attr(m[1], 'c'), attr(m[1], 'v'), m[2]);
    return;
  }
  if (/<bible[\s>]/i.test(xml) && /<b\s+n=/i.test(xml)) {           // OpenSong
    const bookRe = /<b\s+([^>]*)>([\s\S]*?)<\/b>/gi;
    let m, order = 0;
    while ((m = bookRe.exec(xml))) {
      let idx = bookIndex(attr(m[1], 'n'));
      if (idx < 0) idx = order;
      order++;
      const chRe = /<c\s+([^>]*)>([\s\S]*?)<\/c>/gi;
      let c;
      while ((c = chRe.exec(m[2]))) {
        const vRe = /<v\s+([^>]*)>([\s\S]*?)<\/v>/gi;
        let v;
        while ((v = vRe.exec(c[2]))) {
          const vn = String(attr(v[1], 'n')).split('-')[0];
          b.add(idx, attr(c[1], 'n'), vn, v[2]);
        }
      }
    }
    return;
  }
  throw new Error('Unrecognised XML Bible format');
}

function splitCsv(line, sep) {
  if (sep === '\t') return line.split('\t');
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === sep) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

function fromText(text, b) {
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  // "GEN 1:1 text" / "Genesis 1:1 text" / "1 John 3:16 text"
  const vpl = /^\s*((?:[1-3]\s*)?[A-Za-z][A-Za-z .]*?)\s+(\d+)\s*:\s*(\d+)\s+(.*)$/;
  const vplHits = lines.slice(0, 50).filter(l => vpl.test(l)).length;
  if (vplHits >= 25) {
    lines.forEach(l => { const m = vpl.exec(l); if (m) b.add(m[1], m[2], m[3], m[4]); });
    return;
  }
  // CSV / TSV with a header row naming book, chapter, verse and text columns
  const sep = (lines[0].match(/\t/g) || []).length >= 3 ? '\t' : ',';
  const head = splitCsv(lines[0], sep).map(h => h.trim().toLowerCase().replace(/[^a-z]/g, ''));
  const col = (...names) => head.findIndex(h => names.includes(h));
  let cb = col('book', 'bookname', 'b', 'booknumber', 'bookid'), cc = col('chapter', 'c', 'ch'), cv = col('verse', 'v', 'vs'), ct = col('text', 't', 'versetext', 'content');
  let start = 1;
  if (cb < 0 || cc < 0 || cv < 0 || ct < 0) {
    // no header: assume book, chapter, verse, text
    const first = splitCsv(lines[0], sep);
    if (first.length < 4 || !/^\d+$/.test(first[1].trim()) || !/^\d+$/.test(first[2].trim())) throw new Error('Unrecognised text Bible format');
    cb = 0; cc = 1; cv = 2; ct = 3; start = 0;
  }
  const nameCol = col('bookname');
  if (nameCol >= 0) cb = nameCol;
  for (let i = start; i < lines.length; i++) {
    const f = splitCsv(lines[i], sep);
    let bk = f[cb] && f[cb].trim();
    if (/^\d+$/.test(bk)) bk = parseInt(bk, 10) - 1;
    const lastCol = start === 0 ? 3 : head.length - 1;
    const txt = ct === lastCol ? f.slice(ct).join(sep) : f[ct];
    b.add(bk, f[cc], f[cv], txt);
  }
}

function fromSqlite(file, b, meta) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name.toLowerCase()));
    if (tables.has('verses') && tables.has('info')) {                      // MyBible
      try {
        const info = Object.fromEntries(db.prepare('SELECT name, value FROM info').all().map(r => [r.name, r.value]));
        meta.name = meta.name || info.description;
      } catch { /* optional */ }
      const names = new Map();
      if (tables.has('books') || tables.has('books_all')) {
        for (const r of db.prepare(`SELECT * FROM ${tables.has('books') ? 'books' : 'books_all'}`).all()) {
          let i = bookIndex(r.long_name);
          if (i < 0) i = bookIndex(r.short_name);
          if (i >= 0) names.set(r.book_number, i);
        }
      }
      for (const r of db.prepare('SELECT book_number, chapter, verse, text FROM verses').iterate()) {
        let i = MYBIBLE.indexOf(r.book_number);
        if (names.has(r.book_number) && i < 0) i = names.get(r.book_number);
        if (i >= 0) b.add(i, r.chapter, r.verse, r.text);
      }
      return;
    }
    if (tables.has('verse') && tables.has('book')) {                         // OpenLP
      try { const n = db.prepare("SELECT value FROM metadata WHERE key='name'").get(); if (n) meta.name = meta.name || n.value; } catch { /* optional */ }
      const books = new Map();
      for (const r of db.prepare('SELECT * FROM book').all()) {
        const i = r.book_reference_id >= 1 && r.book_reference_id <= 66 ? r.book_reference_id - 1 : bookIndex(r.name);
        books.set(r.id, i);
      }
      for (const r of db.prepare('SELECT book_id, chapter, verse, text FROM verse').iterate()) {
        const i = books.get(r.book_id);
        if (i >= 0) b.add(i, r.chapter, r.verse, r.text);
      }
      return;
    }
    throw new Error('Unrecognised Bible database (expected a MyBible or OpenLP module)');
  } finally { db.close(); }
}

// ---------------------------------------------------------------- entry point
function guessAbbrev(s) {
  if (!s) return '';
  const head = /^([A-Z0-9]{2,8})\s*[:\-–(]/.exec(s);          // "BSB: Berean Standard Bible"
  if (head) return head[1];
  const paren = /\(([A-Z0-9]{2,8})\)/.exec(s);                // "New Version (NV)"
  if (paren) return paren[1];
  const word = /^[A-Za-z0-9]{2,8}$/.exec(s.trim());
  if (word) return word[0].toUpperCase();
  const initials = s.split(/\s+/).filter(w => /^[A-Z]/.test(w)).map(w => w[0]).join('');
  return initials.length >= 2 && initials.length <= 6 ? initials : '';
}

function parseBibleFile(file) {
  const meta = { name: '', abbrev: '' };
  const b = new Builder();
  const ext = path.extname(file).toLowerCase();
  const head = Buffer.alloc(16);
  const fd = fs.openSync(file, 'r'); fs.readSync(fd, head, 0, 16, 0); fs.closeSync(fd);
  if (head.toString('latin1').startsWith('SQLite format 3')) fromSqlite(file, b, meta);
  else {
    let text = fs.readFileSync(file);
    text = (text[0] === 0xff && text[1] === 0xfe) ? text.toString('utf16le') : text.toString('utf8');
    text = text.replace(/^\uFEFF/, '');
    const t = text.trimStart();
    if (t[0] === '{' || t[0] === '[') fromJson(JSON.parse(t), b, meta);
    else if (t[0] === '<') fromXml(t, b, meta);
    else fromText(t, b);
  }
  const base = path.basename(file, ext);
  meta.name = cleanText(meta.name || '').replace(/^[A-Z0-9]{2,8}\s*:\s*/, '') || base;
  meta.abbrev = (meta.abbrev || guessAbbrev(base) || guessAbbrev(meta.name) || base.slice(0, 6)).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const present = b.books.filter(x => x.chapters.length).length;
  if (b.count < 500 || present < 1) throw new Error('No Bible verses found in this file' + (b.unknown.size ? ` (unknown books: ${[...b.unknown].slice(0, 5).join(', ')})` : ''));
  return {
    name: meta.name, abbrev: meta.abbrev, verses: b.count, booksPresent: present,
    missing: b.books.filter(x => !x.chapters.length).map(x => x.name),
    books: b.books
  };
}

module.exports = { parseBibleFile, bookIndex, cleanText, BOOKS };
