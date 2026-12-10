// Converts Bible files in common formats into ScriptureFlow's format:
//   { translation: 'ABBR', name: 'Full name', books: [ { name, chapters: [ [verse text, ...], ... ] } x66 ] }
// Supported: ScriptureFlow / scrollmapper / thiagobodruk / verse-list JSON, Zefania XML, OpenSong XML,
// OSIS XML, eBible VPL XML/text ("GEN 1:1 text"), CSV/TSV with book/chapter/verse/text columns,
// MyBible (.SQLite3) and OpenLP (.sqlite) databases, and VideoPsalm Bibles (relaxed JSON with
// Testaments/Books/Chapters/Verses) — as plain/zipped/gzipped .json, or as .vpc/.vps files, which are
// ZIPs with one WinZip-AES-encrypted JSON entry (see bibles/vpc.js). Any of these may also arrive in a ZIP.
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
  constructor() { this.books = BOOKS.map(name => ({ name, chapters: [] })); this.names = BOOKS.map(() => []); this.count = 0; this.unknown = new Set(); }
  // the Bible's own name for a book, kept so references can be typed in its language
  name(i, ...names) { if (i >= 0 && i < 66) names.forEach(n => { if (typeof n === 'string' && n.trim()) this.names[i].push(n.trim()); }); }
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
// Some programs (VideoPsalm among them) write "relaxed" JSON: keys without quotes, line breaks inside
// strings, single-quoted strings, trailing commas. Repair those, then parse as normal JSON.
function parseJson(text) {
  try { return JSON.parse(text); } catch { /* repair below */ }
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'") {                                // a string: copy it, escaping raw control characters
      let j = i + 1, str = '';
      for (; j < text.length && text[j] !== c; j++) {
        const d = text[j];
        if (d === '\\') { const e = text[j + 1]; str += (c === "'" && e === "'") ? "'" : d + (e === undefined ? '' : e); j++; }
        else if (d === '\n') str += '\\n';
        else if (d === '\r') continue;
        else if (d < ' ') str += ' ';
        else if (d === '"') str += '\\"';
        else str += d;
      }
      out += '"' + str + '"'; i = j; continue;
    }
    if (/[A-Za-z_$]/.test(c)) {                                   // a bare word: a key if a colon follows
      let j = i; while (j < text.length && /[\w$]/.test(text[j])) j++;
      const word = text.slice(i, j);
      let k = j; while (k < text.length && /\s/.test(text[k])) k++;
      out += text[k] === ':' ? JSON.stringify(word) : word;
      i = j - 1; continue;
    }
    if (c === ',') {                                              // drop a trailing comma
      let k = i + 1; while (k < text.length && /\s/.test(text[k])) k++;
      if (text[k] === '}' || text[k] === ']') continue;
    }
    if (c === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i++; continue; }   // // comment
    out += c;
  }
  try { return JSON.parse(out); } catch (e) { throw new Error('This file looks like JSON but could not be read (' + e.message + ')'); }
}

// Lower-case every key, so VideoPsalm's {Books, Chapters, Verses, Text, ID} reads like {books, ...}.
function lowerKeys(v) {
  if (Array.isArray(v)) return v.map(lowerKeys);
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k.toLowerCase()] = lowerKeys(v[k]); return o; }
  return v;
}
const pick = (o, ...keys) => { if (o) for (const k of keys) if (o[k] != null && o[k] !== '') return o[k]; return undefined; };
const pickStr = (o, ...keys) => { if (o) for (const k of keys) if (typeof o[k] === 'string' && o[k].trim()) return o[k]; return undefined; };
// a number written for a book, chapter or verse: "3", 3. IDs above 200 are record IDs, not numbers.
const asNum = (v) => (typeof v === 'number' || /^\s*\d+\s*$/.test(v)) ? parseInt(v, 10) : NaN;
function bookFromNumber(n) {
  n = asNum(n);
  if (n >= 1 && n <= 66) return n - 1;
  return n > 66 ? MYBIBLE.indexOf(n) : -1;
}

function fromJson(data, b, meta) {
  data = lowerKeys(data);
  // VideoPsalm nests books under testaments: {testaments: [{books: [...]}, {books: [...]}]}. Flatten to
  // one books array (OT then NT = canonical order). VideoPsalm book ids are 0-based (Genesis = 0), so
  // shift them to the 1-based numbers bookFromNumber expects; chapter/verse ids are already 1-based.
  if (data && !Array.isArray(data) && !Array.isArray(data.books) && Array.isArray(data.testaments)) {
    const books = [];
    data.testaments.forEach(t => { if (t && Array.isArray(t.books)) t.books.forEach(bk => {
      if (bk && /^\d+$/.test('' + bk.id)) bk.id = parseInt(bk.id, 10) + 1;
      books.push(bk);
    }); });
    data.books = books;
  }
  if (Array.isArray(data) && data.length && data[0] && Array.isArray(data[0].chapters)) data = { books: data };   // thiagobodruk
  if (data && !Array.isArray(data) && !Array.isArray(data.books)) {                                              // {bible: {books}}
    const inner = pick(data, 'bible', 'data', 'content');
    if (inner && Array.isArray(inner.books)) { meta.name = meta.name || pickStr(data, 'name', 'title', 'text'); data = inner; }
  }
  if (data && Array.isArray(data.books)) {
    meta.name = meta.name || pickStr(data, 'name', 'title', 'text', 'description') ||
      (typeof data.translation === 'string' && data.translation.length > 8 ? data.translation : '');
    meta.abbrev = meta.abbrev || pickStr(data, 'abbreviation', 'abbrev', 'shortname', 'short', 'code') ||
      (typeof data.translation === 'string' && /^[A-Za-z0-9]{2,8}$/.test(data.translation) ? data.translation : '');
    const byOrder = data.books.length === 66;
    data.books.forEach((bk, i) => {
      if (!bk) return;
      const nm = pickStr(bk, 'name', 'book', 'text', 'longname', 'long_name', 'title', 'bname');
      const ab = pickStr(bk, 'abbreviation', 'abbrev', 'shortname', 'short_name', 'short');
      let idx = bookIndex(nm);
      if (idx < 0) idx = bookIndex(ab);
      if (idx < 0) idx = bookFromNumber(pick(bk, 'booknumber', 'book_number', 'bnumber', 'number', 'nr', 'id', 'book'));
      if (idx < 0 && byOrder) idx = i;
      // a name in another language (VaRoma, Johani) is kept for typing references; its short form too,
      // unless that short form already means a book in English
      if (nm && bookIndex(nm) < 0) b.name(idx, nm, ab && bookIndex(ab) < 0 ? ab : null);
      const target = idx < 0 ? (nm || ab) : idx;
      (Array.isArray(bk.chapters) ? bk.chapters : []).forEach((ch, ci) => {
        const vs = Array.isArray(ch) ? ch : (ch && (ch.verses || ch.verse));
        let cn = Array.isArray(ch) ? NaN : asNum(pick(ch, 'chapter', 'number', 'cnumber', 'nr', 'id'));
        if (!(cn >= 1 && cn <= 200)) cn = ci + 1;
        (Array.isArray(vs) ? vs : []).forEach((v, vi) => {
          if (typeof v === 'string') return b.add(target, cn, vi + 1, v);
          if (!v) return;
          let vn = asNum(pick(v, 'verse', 'number', 'vnumber', 'nr', 'id'));
          if (!(vn >= 1 && vn <= 200)) vn = vi + 1;
          const c2 = asNum(v.chapter);
          b.add(target, c2 >= 1 ? c2 : cn, vn, pick(v, 'text', 'content', 'value', 't'));
        });
      });
    });
    return;
  }
  // flat verse list: [{book_name|book, chapter, verse, text}] or {verses: [...]}
  const list = Array.isArray(data) ? data : (data && (data.verses || data.data)) || [];
  if (data && data.metadata) meta.name = meta.name || data.metadata.name;
  list.forEach(v => {
    if (!v) return;
    let bk = v.book_name || v.bookname || v.book;
    if (typeof bk === 'number' || /^\d+$/.test(bk)) bk = bookFromNumber(bk);
    b.add(bk, v.chapter, v.verse, pick(v, 'text', 'content'));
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

function fromUsfm(file, ext, zip) {
  const { convertUsfm } = require('./bibles/usfm');
  let files = null;
  if (zip) {
    files = zip.entries.filter(e => /\.(usfm|sfm|ptx)$/i.test(e.name)).map(e => ({ name: e.name, text: zip.read(e).toString('utf8') }));
    if (!files.length) return null;
  } else if (ext === '.usfm' || ext === '.sfm' || /^\uFEFF?\\id\s/.test(fs.readFileSync(file, 'utf8').slice(0, 20))) {
    files = [{ name: path.basename(file), text: fs.readFileSync(file, 'utf8') }];
  }
  if (!files) return null;
  const base = path.basename(file, ext);
  const abbrev = (guessAbbrev(base) || base.slice(0, 6)).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const bible = convertUsfm(files, { abbrev, name: base });
  return {
    name: base, abbrev, verses: bible.verses, booksPresent: bible.booksPresent,
    missing: bible.books.filter(x => !x.chapters.length).map(x => x.name), books: bible.books, bookNames: bible.bookNames
  };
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

// Decode a file's bytes (UTF-8, UTF-16 with or without a BOM) and read it by its content.
function parseBuffer(buf, b, meta) {
  if (buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b) buf = require('zlib').gunzipSync(buf);     // gzip
  if (buf.subarray(0, 15).toString('latin1') === 'SQLite format 3') {
    const tmp = path.join(require('os').tmpdir(), 'sf-bible-' + process.pid + '-' + Date.now() + '.db');
    fs.writeFileSync(tmp, buf);
    try { return fromSqlite(tmp, b, meta); } finally { try { fs.unlinkSync(tmp); } catch { /* ignore */ } }
  }
  let text;
  if (buf[0] === 0xff && buf[1] === 0xfe) text = buf.toString('utf16le');
  else if (buf[0] === 0xfe && buf[1] === 0xff) text = Buffer.from(buf).swap16().toString('utf16le');
  else if (buf.length > 3 && buf[1] === 0 && buf[3] === 0) text = buf.toString('utf16le');              // UTF-16 without BOM
  else text = buf.toString('utf8');
  const t = text.replace(/^﻿/, '').trimStart();
  if (t[0] === '{' || t[0] === '[') return fromJson(parseJson(t), b, meta);
  if (t[0] === '<') return fromXml(t, b, meta);
  return fromText(t, b);
}

function isZip(buf) { return buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50; }

function parseBibleFile(file) {
  const meta = { name: '', abbrev: '' };
  const b = new Builder();
  const ext = path.extname(file).toLowerCase();
  const base = path.basename(file, ext);
  const buf = fs.readFileSync(file);
  if (isZip(buf)) {
    const { readZip } = require('./bibles/zip');
    const zip = readZip(buf);
    // USFM: a ZIP of book files, as eBible.org and Paratext give them
    const usfm = fromUsfm(file, ext, zip);
    if (usfm) return usfm;
    // otherwise the Bible file inside (VideoPsalm .vps files are a ZIP holding one JSON file)
    const inner = zip.entries.filter(e => !/(^|\/)(__MACOSX|\.)/.test(e.name) && !/\.(png|jpe?g|gif|txt\.md|md|pdf|html?|css|js)$/i.test(e.name))
      .sort((x, y) => y.size - x.size)[0];
    if (!inner) throw new Error('This ZIP has no Bible file in it');
    if (inner.encrypted && /\.(vpc|vps)$/i.test(ext)) {
      parseBuffer(require('./bibles/vpc').decryptEntry(buf, inner), b, meta);   // VideoPsalm's WinZip-AES password
    } else if (inner.encrypted) {
      throw new Error(`"${inner.name}" in this ZIP is password protected. Export it without a password (or unzip it first), then import again.`);
    } else {
      parseBuffer(zip.read(inner), b, meta);
    }
  } else {
    const usfm = fromUsfm(file, ext);
    if (usfm) return usfm;
    parseBuffer(buf, b, meta);
  }
  meta.name = cleanText(meta.name || '').replace(/^[A-Z0-9]{2,8}\s*:\s*/, '') || base;
  meta.abbrev = (meta.abbrev || guessAbbrev(base) || guessAbbrev(meta.name) || base.slice(0, 6)).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const present = b.books.filter(x => x.chapters.length).length;
  if (b.count < 500 || present < 1) throw new Error('No Bible verses found in this file' + (b.unknown.size ? ` (unknown books: ${[...b.unknown].slice(0, 5).join(', ')})` : ''));
  const hasLocal = b.names.some(n => n.length);
  return {
    name: meta.name, abbrev: meta.abbrev, verses: b.count, booksPresent: present,
    missing: b.books.filter(x => !x.chapters.length).map(x => x.name),
    books: b.books, bookNames: hasLocal ? b.names : undefined
  };
}

module.exports = { parseBibleFile, parseJson, bookIndex, cleanText, BOOKS };
