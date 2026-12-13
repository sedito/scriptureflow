// Song import from other church presentation programs. Every parser returns plain songs:
//   {title, author, copyright, ccli, lyrics, source}
// where lyrics are ScriptureFlow's own format: blocks separated by a blank line, an optional first
// line such as "[Verse 1]" naming the block.
//
// Supported:
//   EasyWorship 6/7 song database (Songs.db + SongWords.db) and EasyWorship schedules (.ewsx)
//   OpenLP song database (songs.sqlite), OpenLP service files (.osz) and OpenLyrics XML (.xml)
//   ProPresenter 4-6 (.pro4/.pro5/.pro6, XML) and ProPresenter 7 (.pro, binary)
//   plain text (.txt), with optional "Title:", "Author:", "Copyright:", "CCLI:" header lines
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

// ------------------------------------------------------------------ zip (.ewsx, .osz)
function readZip(buf) {
  let e = buf.length - 22;
  const stop = Math.max(0, buf.length - 22 - 65535);
  while (e >= stop && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < stop) throw new Error('Not a zip file');
  const count = buf.readUInt16LE(e + 10);
  let p = buf.readUInt32LE(e + 16);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Damaged zip file');
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20), size = buf.readUInt32LE(p + 24);
    const n = buf.readUInt16LE(p + 28), x = buf.readUInt16LE(p + 30), c = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.toString(flags & 0x800 ? 'utf8' : 'latin1', p + 46, p + 46 + n);
    entries.push({ name, method, compSize, size, off });
    p += 46 + n + x + c;
  }
  const read = (entry) => {
    const o = entry.off;
    const start = o + 30 + buf.readUInt16LE(o + 26) + buf.readUInt16LE(o + 28);
    const data = buf.subarray(start, start + entry.compSize);
    if (entry.method === 0) return Buffer.from(data);
    if (entry.method === 8) return zlib.inflateRawSync(data);
    throw new Error('Unsupported zip compression in ' + entry.name);
  };
  return { entries, read, find: (re) => entries.find(en => re.test(en.name)) };
}

// ------------------------------------------------------------------ RTF -> text
const RTF_SKIP = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'header', 'footer', 'headerl', 'headerr',
  'footerl', 'footerr', 'footnote', 'fldinst', 'object', 'expandedcolortbl', 'listtable', 'listoverridetable', 'generator',
  'themedata', 'colorschememapping', 'latentstyles', 'datastore', 'xmlnstbl', 'rsidtbl', 'mmathPr', 'pgdsctbl', 'filetbl',
  'revtbl', 'nonshppict', 'shpinst', 'bkmkstart', 'bkmkend']);
const RTF_CHARS = { emdash: '—', endash: '–', lquote: '‘', rquote: '’', ldblquote: '“', rdblquote: '”', bullet: '•', emspace: ' ', enspace: ' ', qmspace: ' ' };
let cp1252 = null;

function rtfToText(rtf) {
  rtf = String(rtf || '');
  if (!/^\s*\{\\rtf/.test(rtf)) return rtf;
  cp1252 = cp1252 || new TextDecoder('windows-1252');
  let out = '';
  const stack = [];
  let skip = false, uc = 1, toSkip = 0;
  let i = 0;
  const emit = (s) => {
    if (toSkip > 0) { toSkip--; return; }     // characters standing in for a \u value
    if (!skip) out += s;
  };
  while (i < rtf.length) {
    const ch = rtf[i];
    if (ch === '{') { stack.push({ skip, uc }); i++; toSkip = 0; continue; }
    if (ch === '}') { const s = stack.pop(); if (s) { skip = s.skip; uc = s.uc; } i++; toSkip = 0; continue; }
    if (ch === '\r' || ch === '\n') { i++; continue; }
    if (ch !== '\\') { emit(ch); i++; continue; }
    const nx = rtf[i + 1];
    if (nx === '\\' || nx === '{' || nx === '}') { emit(nx); i += 2; continue; }
    if (nx === "'") { emit(cp1252.decode(Buffer.from([parseInt(rtf.substr(i + 2, 2), 16) || 32]))); i += 4; continue; }
    if (nx === '*') { skip = true; i += 2; continue; }
    if (nx === '~') { emit(' '); i += 2; continue; }
    if (nx === '-') { i += 2; continue; }
    if (nx === '_') { emit('-'); i += 2; continue; }
    if (nx === '\n' || nx === '\r') { if (!skip) out += '\n'; i += 2; continue; }
    const m = /^([a-zA-Z]+)(-?\d+)? ?/.exec(rtf.slice(i + 1, i + 40));
    if (!m) { i += 2; continue; }
    i += 1 + m[0].length;
    const word = m[1], num = m[2] != null ? parseInt(m[2], 10) : null;
    toSkip = 0;
    if (word === 'par' || word === 'line' || word === 'sect' || word === 'row') { if (!skip) out += '\n'; }
    else if (word === 'tab' || word === 'cell') { if (!skip) out += ' '; }
    else if (word === 'u' && num != null) { if (!skip) out += String.fromCharCode(num < 0 ? num + 65536 : num); toSkip = uc; }
    else if (word === 'uc' && num != null) uc = num;
    else if (RTF_CHARS[word]) { if (!skip) out += RTF_CHARS[word]; }
    else if (RTF_SKIP.has(word)) skip = true;
  }
  return out.replace(/ /g, ' ').split('\n').map(l => l.replace(/[ \t]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const LINE_SEPS = new RegExp('[' + String.fromCharCode(0x2028, 0x2029) + ']', 'g');

// ------------------------------------------------------------------ helpers
const xmlUnescape = (s) => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&amp;/g, '&');
const attr = (tag, name) => { const m = new RegExp('\\b' + name + '="([^"]*)"').exec(tag); return m ? xmlUnescape(m[1]) : ''; };

// Section names from other programs' tags: v1 -> Verse 1, c -> Chorus, b2 -> Bridge 2 ...
const TAGS = { v: 'Verse', c: 'Chorus', b: 'Bridge', p: 'Pre-Chorus', i: 'Intro', e: 'Ending', o: 'Other', t: 'Tag' };
function sectionName(tag) {
  const m = /^([a-z])[a-z]*\s*(\d*)([a-z]?)$/i.exec(String(tag || '').trim());
  if (!m || !TAGS[m[1].toLowerCase()]) return String(tag || '').trim();
  return TAGS[m[1].toLowerCase()] + (m[2] ? ' ' + m[2] : '');
}

// blocks [{label, text}] -> ScriptureFlow lyrics
function blocksToLyrics(blocks) {
  return blocks.map(b => {
    const text = String(b.text || '').replace(/\r/g, '').split('\n').map(l => l.trim()).join('\n').replace(/\n{2,}/g, '\n').trim();
    if (!text) return '';
    return (b.label ? `[${b.label}]\n` : '') + text;
  }).filter(Boolean).join('\n\n');
}

function song(o, source) {
  return {
    title: String(o.title || '').trim() || 'Untitled', author: String(o.author || '').trim(),
    copyright: String(o.copyright || '').trim(), ccli: String(o.ccli || '').trim(),
    lyrics: String(o.lyrics || '').trim(), source
  };
}

function openSqlite(file) {
  const { DatabaseSync } = require('node:sqlite');
  return new DatabaseSync(file, { readOnly: true });
}

function tablesOf(db) {
  const out = {};
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()) {
    out[name.toLowerCase()] = { name, cols: db.prepare(`PRAGMA table_info("${name.replace(/"/g, '""')}")`).all().map(c => c.name) };
  }
  return out;
}
const colOf = (t, ...names) => t.cols.find(c => names.includes(c.toLowerCase()));
const q = (s) => '"' + String(s).replace(/"/g, '""') + '"';

// ------------------------------------------------------------------ plain text
function parseText(name, text) {
  const lines = String(text).replace(/^﻿/, '').replace(/\r/g, '').split('\n');
  const meta = { title: name, author: '', copyright: '', ccli: '' };
  while (lines.length && /^(title|author|copyright|ccli)\s*:/i.test(lines[0])) {
    const [k, ...v] = lines.shift().split(':');
    meta[k.trim().toLowerCase()] = v.join(':').trim();
  }
  return [song(Object.assign(meta, { lyrics: lines.join('\n').trim() }), 'Text')];
}

// ------------------------------------------------------------------ OpenLP
// OpenLP's own lyrics XML: <song><lyrics><verse type="v" label="1"><![CDATA[...]]></verse>...
function openlpLyrics(xml, verseOrder) {
  const verses = [];
  const re = /<verse\b([^>]*)>([\s\S]*?)<\/verse>/g;
  let m;
  while ((m = re.exec(xml))) {
    const type = attr(m[1], 'type') || 'v', label = attr(m[1], 'label') || '';
    const text = xmlUnescape(m[2]).replace(/\{\/?[a-z0-9]+\}/gi, '').replace(/\[---\]/g, '').replace(/\[br\]/g, '\n');
    verses.push({ tag: (type[0] + label).toLowerCase(), label: sectionName(type[0] + label), text });
  }
  const order = String(verseOrder || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (order.length) {
    const used = order.map(t => verses.find(v => v.tag === t)).filter(Boolean);
    if (used.length) return blocksToLyrics(used);
  }
  return blocksToLyrics(verses);
}

// OpenLyrics (openlyrics.org): <song><properties><titles><title>..</title>..<lyrics><verse name="v1"><lines>..<br/>..</lines>
function parseOpenLyrics(xml) {
  const props = /<properties>([\s\S]*?)<\/properties>/.exec(xml);
  const p = props ? props[1] : '';
  const title = (/<title\b[^>]*>([\s\S]*?)<\/title>/.exec(p) || [])[1];
  const authors = [...p.matchAll(/<author\b[^>]*>([\s\S]*?)<\/author>/g)].map(a => xmlUnescape(a[1]).trim());
  const copyright = (/<copyright>([\s\S]*?)<\/copyright>/.exec(p) || [])[1];
  const ccli = (/<ccliNo>([\s\S]*?)<\/ccliNo>/.exec(p) || [])[1];
  const verseOrder = (/<verseOrder>([\s\S]*?)<\/verseOrder>/.exec(p) || [])[1];
  const verses = [];
  for (const v of xml.matchAll(/<verse\b([^>]*)>([\s\S]*?)<\/verse>/g)) {
    const name = attr(v[1], 'name');
    const lines = [...v[2].matchAll(/<lines\b[^>]*>([\s\S]*?)<\/lines>/g)].map(l =>
      xmlUnescape(l[1].replace(/<br\s*\/?>/g, '\n').replace(/<comment>[\s\S]*?<\/comment>/g, '').replace(/<[^>]+>/g, '')));
    verses.push({ tag: name.toLowerCase(), label: sectionName(name), text: lines.join('\n') });
  }
  let used = verses;
  const order = String(verseOrder || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (order.length) { const o = order.map(t => verses.find(v => v.tag === t)).filter(Boolean); if (o.length) used = o; }
  return song({ title: xmlUnescape(title || ''), author: authors.join(', '), copyright: xmlUnescape(copyright || ''), ccli: xmlUnescape(ccli || ''), lyrics: blocksToLyrics(used) }, 'OpenLyrics');
}

function parseOpenLPDb(file) {
  const db = openSqlite(file);
  try {
    const t = tablesOf(db);
    if (!t.songs || !colOf(t.songs, 'lyrics')) throw new Error('Not an OpenLP song database (no songs table)');
    const cols = t.songs.cols.map(c => c.toLowerCase());
    const pick = (c) => cols.includes(c) ? c : 'NULL';
    const rows = db.prepare(`SELECT id, title, lyrics, ${pick('verse_order')} AS verse_order, ${pick('copyright')} AS copyright, ${pick('ccli_number')} AS ccli FROM songs`).all();
    let authorsOf = () => '';
    if (t.authors && t.authors_songs) {
      const st = db.prepare('SELECT a.display_name AS n FROM authors a JOIN authors_songs s ON s.author_id = a.id WHERE s.song_id = ?');
      authorsOf = (id) => st.all(id).map(r => r.n).filter(Boolean).join(', ');
    }
    return rows.map(r => song({
      title: r.title, author: authorsOf(r.id), copyright: r.copyright, ccli: r.ccli,
      lyrics: /<song|<verse/.test(r.lyrics || '') ? openlpLyrics(r.lyrics, r.verse_order) : r.lyrics
    }, 'OpenLP'));
  } finally { db.close(); }
}

// .osz: a zip holding service_data.osj (JSON). Song items carry their slides and the song XML.
function parseOsz(buf) {
  const zip = readZip(buf);
  const entry = zip.find(/\.osj$/i);
  if (!entry) {
    if (zip.find(/\.osd$/i)) throw new Error('This is an old OpenLP 1.x/2.0 service file. Open it in a newer OpenLP and save it again.');
    throw new Error('No service data found in the .osz file');
  }
  const data = JSON.parse(zip.read(entry).toString('utf8').replace(/^﻿/, ''));
  const out = [];
  for (const it of Array.isArray(data) ? data : []) {
    const si = it && it.serviceitem;
    if (!si || !si.header || si.header.name !== 'songs') continue;
    const h = si.header;
    const xml = h.xml_version || '';
    if (/openlyrics/i.test(xml)) {
      const s = parseOpenLyrics(xml);
      if (s.lyrics) { out.push(Object.assign(s, { source: 'OpenLP service' })); continue; }
    }
    if (/<song\b/.test(xml) && /<lyrics>/.test(xml)) {
      out.push(song({ title: h.title, author: (h.data && h.data.authors) || '', lyrics: openlpLyrics(xml) }, 'OpenLP service'));
      continue;
    }
    const blocks = (si.data || []).map(d => ({ label: sectionName(d.verseTag || ''), text: d.raw_slide || d.title || '' }));
    out.push(song({ title: h.title, author: (h.data && h.data.authors) || '', lyrics: blocksToLyrics(blocks) }, 'OpenLP service'));
  }
  return out;
}

// ------------------------------------------------------------------ EasyWorship
// EasyWorship 6/7: Songs.db (table song) + SongWords.db (table word: song_id, words as RTF)
function parseEasyWorshipDb(file) {
  const dir = path.dirname(file);
  const base = path.basename(file).toLowerCase();
  const songsFile = base === 'songwords.db' ? path.join(dir, 'Songs.db') : file;
  const wordsFile = [path.join(dir, 'SongWords.db'), path.join(dir, 'songwords.db')].find(f => fs.existsSync(f));
  const db = openSqlite(songsFile);
  try {
    const t = tablesOf(db);
    if (!t.song) throw new Error('Not an EasyWorship song database (choose Songs.db in the EasyWorship Databases\\Data folder)');
    const cols = t.song.cols.map(c => c.toLowerCase());
    const pick = (c) => cols.includes(c) ? c : 'NULL';
    const rows = db.prepare(`SELECT rowid AS id, title, ${pick('author')} AS author, ${pick('copyright')} AS copyright, ${pick('reference_number')} AS ccli FROM song`).all();
    let wordsOf = () => '';
    let wdb = null;
    if (t.word) {
      const st = db.prepare('SELECT words FROM word WHERE song_id = ?');
      wordsOf = (id) => (st.get(id) || {}).words || '';
    } else if (wordsFile) {
      wdb = openSqlite(wordsFile);
      const st = wdb.prepare('SELECT words FROM word WHERE song_id = ?');
      wordsOf = (id) => (st.get(id) || {}).words || '';
    } else throw new Error('SongWords.db was not found next to Songs.db');
    try {
      return rows.map(r => song({ title: r.title, author: r.author, copyright: r.copyright, ccli: r.ccli, lyrics: ewLyrics(rtfToText(wordsOf(r.id))) }, 'EasyWorship'));
    } finally { if (wdb) wdb.close(); }
  } finally { db.close(); }
}

// EasyWorship writes section names as their own line ("Verse 1", "Chorus") before the words.
function ewLyrics(text) {
  const SEC = /^(verse|chorus|refrain|bridge|pre-?chorus|tag|intro|outro|ending|interlude|vamp)\s*\d*$/i;
  return String(text).split(/\n\s*\n/).map(b => {
    const lines = b.trim().split('\n');
    if (lines.length > 1 && SEC.test(lines[0].trim())) return `[${lines[0].trim()}]\n` + lines.slice(1).join('\n');
    return b.trim();
  }).filter(Boolean).join('\n\n');
}

// .ewsx (EasyWorship 7 schedule): a zip holding an SQLite database. Its layout differs between
// versions, so the tables are found by their columns: a table with titles (presentations/songs)
// and a table with RTF slide text that points at it directly or through a slide table.
function parseEwsx(buf) {
  const zip = readZip(buf);
  const entry = zip.entries.find(e => /\.db$/i.test(e.name)) || zip.entries.find(e => e.size > 0 && /main/i.test(e.name));
  if (!entry) throw new Error('No schedule database found in the .ewsx file');
  const tmp = path.join(os.tmpdir(), `lw-ewsx-${process.pid}-${Date.now()}.db`);
  fs.writeFileSync(tmp, zip.read(entry));
  try { return ewsxFromDb(tmp); } finally { try { fs.unlinkSync(tmp); } catch { /* ignore */ } }
}

function ewsxFromDb(file) {
  const db = openSqlite(file);
  try {
    const t = tablesOf(db);
    if (t.song && t.word) return parseEasyWorshipDbHandle(db);
    // the table holding RTF
    let textTable = null, textCol = null;
    for (const tb of Object.values(t)) {
      for (const c of tb.cols) {
        let row;
        try { row = db.prepare(`SELECT ${q(c)} AS v FROM ${q(tb.name)} WHERE typeof(${q(c)}) IN ('text','blob') AND CAST(${q(c)} AS TEXT) LIKE '{\\rtf%' LIMIT 1`).get(); } catch { row = null; }
        if (row) { textTable = tb; textCol = c; break; }
      }
      if (textTable) break;
    }
    if (!textTable) throw new Error('No song words found in this schedule');
    const titled = Object.values(t).filter(tb => colOf(tb, 'title') && tb !== textTable);
    const idCol = (tb) => colOf(tb, tb.name.toLowerCase() + '_id', 'id') || 'rowid';
    const linkCol = (from, to) => colOf(from, to.name.toLowerCase() + '_id', to.name.toLowerCase().replace(/s$/, '') + '_id');
    const orderCol = (tb) => colOf(tb, 'order_index', 'sort_order', 'order', 'slide_order', 'display_order', 'position') || 'rowid';
    const typeFilter = (tb) => { const c = colOf(tb, 'presentation_type', 'type', 'kind'); return c ? c : null; };
    const results = [];
    for (const parent of titled) {
      // direct: text table -> parent
      let sql = null;
      const direct = linkCol(textTable, parent);
      if (direct) {
        sql = `SELECT CAST(x.${q(textCol)} AS TEXT) AS rtf FROM ${q(textTable.name)} x WHERE x.${q(direct)} = ? ORDER BY x.${q(orderCol(textTable))}`;
      } else {
        // through a middle table (e.g. element -> slide -> presentation)
        for (const mid of Object.values(t)) {
          if (mid === textTable || mid === parent) continue;
          const a = linkCol(textTable, mid), b = linkCol(mid, parent);
          if (a && b) {
            sql = `SELECT CAST(x.${q(textCol)} AS TEXT) AS rtf FROM ${q(textTable.name)} x JOIN ${q(mid.name)} m ON x.${q(a)} = m.${q(idCol(mid))} WHERE m.${q(b)} = ? ORDER BY m.${q(orderCol(mid))}, x.${q(orderCol(textTable))}`;
            break;
          }
        }
      }
      if (!sql) continue;
      const st = db.prepare(sql);
      const tf = typeFilter(parent);
      const pick = (c) => colOf(parent, c) ? q(colOf(parent, c)) : 'NULL';
      const rows = db.prepare(`SELECT ${q(idCol(parent))} AS id, ${q(colOf(parent, 'title'))} AS title, ${pick('author')} AS author, ${pick('copyright')} AS copyright, ${pick('reference_number')} AS ccli${tf ? ', ' + q(tf) + ' AS kind' : ''} FROM ${q(parent.name)}`).all();
      for (const r of rows) {
        if (tf && r.kind != null && !/song|^1$/i.test(String(r.kind))) continue;
        const parts = st.all(r.id).map(x => rtfToText(x.rtf)).filter(Boolean);
        if (!parts.length) continue;
        results.push(song({ title: r.title, author: r.author, copyright: r.copyright, ccli: r.ccli, lyrics: ewLyrics(parts.join('\n\n')) }, 'EasyWorship schedule'));
      }
      if (results.length) break;
    }
    if (!results.length) throw new Error('No songs found in this schedule');
    return results;
  } finally { db.close(); }
}

function parseEasyWorshipDbHandle(db) {
  const rows = db.prepare('SELECT s.rowid AS id, s.title AS title, w.words AS words FROM song s LEFT JOIN word w ON w.song_id = s.rowid').all();
  return rows.map(r => song({ title: r.title, lyrics: ewLyrics(rtfToText(r.words || '')) }, 'EasyWorship schedule'));
}

// Find installed EasyWorship song libraries (Windows). EasyWorship nests its data as
//   ...\Softouch\EasyWorship\<profile>\<version>\Databases\Data\Songs.db (+ SongWords.db)
// and keeps dated backups under ...\Databases\Archive\. We return each live Songs.db that has a
// sibling SongWords.db, skip the Archive backups, and skip the dead 2009-era file that is not
// SQLite. Each result carries a friendly label and the song count, newest/largest first.
function easyWorshipLabel(songsFile) {
  const parts = songsFile.split(/[\\/]/);
  const lower = parts.map(p => p.toLowerCase());
  const ew = lower.lastIndexOf('easyworship');
  const dbIdx = lower.indexOf('databases', ew + 1);
  const segs = (ew >= 0 && dbIdx > ew ? parts.slice(ew + 1, dbIdx) : []).filter(Boolean);
  return segs.length ? segs.join(' · ') : 'EasyWorship';
}

function easyWorshipLibraryInfo(songsFile) {
  let db = null;
  try {
    db = openSqlite(songsFile);
    const t = tablesOf(db);
    if (!t.song) return null;
    let count = 0;
    try { count = db.prepare('SELECT count(*) AS c FROM song').get().c; } catch { /* ignore */ }
    let mtime = 0;
    try { mtime = fs.statSync(songsFile).mtimeMs; } catch { /* ignore */ }
    return { songsFile, label: easyWorshipLabel(songsFile), count, mtime };
  } catch { return null; } finally { if (db) try { db.close(); } catch { /* ignore */ } }
}

function findEasyWorshipDatabases() {
  if (process.platform !== 'win32') return [];
  const roots = [];
  const addRoot = (p) => { if (p && !roots.includes(p)) roots.push(p); };
  if (process.env.PUBLIC) addRoot(path.join(process.env.PUBLIC, 'Documents', 'Softouch', 'EasyWorship'));
  addRoot('C:\\Users\\Public\\Documents\\Softouch\\EasyWorship');
  if (process.env.USERPROFILE) addRoot(path.join(process.env.USERPROFILE, 'Documents', 'Softouch', 'EasyWorship'));
  const out = [], seen = new Set();
  const walk = (dir, depth) => {
    if (depth > 6) return;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    const songs = ents.find(e => e.isFile() && e.name.toLowerCase() === 'songs.db');
    const words = ents.find(e => e.isFile() && e.name.toLowerCase() === 'songwords.db');
    if (songs && words) {
      const file = path.join(dir, songs.name), key = file.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        const info = easyWorshipLibraryInfo(file);
        if (info && info.count > 0) out.push(info);
      }
    }
    for (const e of ents) {
      if (!e.isDirectory() || /^archive$/i.test(e.name)) continue;   // Archive holds dated backups
      walk(path.join(dir, e.name), depth + 1);
    }
  };
  for (const r of roots) walk(r, 0);
  return out.sort((a, b) => b.count - a.count || b.mtime - a.mtime);
}

// ------------------------------------------------------------------ ProPresenter
// 4-6: XML. Groups (RVSlideGrouping name="Verse 1") hold slides; each text element carries its
// words as base64 PlainText (6) or RTFData (4-6).
function parsePro6(xml, name) {
  const root = /<RVPresentationDocument\b[^>]*>/.exec(xml);
  if (!root) throw new Error('Not a ProPresenter 4-6 document');
  const title = attr(root[0], 'CCLISongTitle') || name;
  const author = attr(root[0], 'CCLIAuthor') || attr(root[0], 'author');
  const year = attr(root[0], 'CCLICopyrightYear'), holder = attr(root[0], 'CCLIPublisher') || attr(root[0], 'CCLICopyrightInfo');
  const ccli = attr(root[0], 'CCLISongNumber');
  const blocks = [];
  const groupRe = /<RVSlideGrouping\b([^>]*)>([\s\S]*?)<\/RVSlideGrouping>/g;
  let g;
  const textOf = (slideXml) => {
    const parts = [];
    for (const te of slideXml.matchAll(/<RVTextElement\b([^>]*?)(?:\/>|>([\s\S]*?)<\/RVTextElement>)/g)) {
      const inner = te[2] || '';
      const plain = /rvXMLIvarName="PlainText"[^>]*>([^<]*)</.exec(inner);
      const rtf = /rvXMLIvarName="RTFData"[^>]*>([^<]*)</.exec(inner) || /\bRTFData="([^"]*)"/.exec(te[1]);
      let s = '';
      if (plain && plain[1].trim()) s = Buffer.from(plain[1].trim(), 'base64').toString('utf8');
      else if (rtf && rtf[1].trim()) s = rtfToText(Buffer.from(rtf[1].trim(), 'base64').toString('latin1'));
      s = s.replace(/\r\n?/g, '\n').replace(LINE_SEPS, '\n').trim();
      if (s) parts.push(s);
    }
    return parts.join('\n');
  };
  const anyGroups = /<RVSlideGrouping\b/.test(xml);
  if (anyGroups) {
    while ((g = groupRe.exec(xml))) {
      const label = attr(g[1], 'name');
      for (const sl of g[2].matchAll(/<RVDisplaySlide\b([^>]*)>([\s\S]*?)<\/RVDisplaySlide>/g)) {
        if (attr(sl[1], 'enabled') === 'false') continue;
        const text = textOf(sl[2]);
        if (text) blocks.push({ label, text });
      }
    }
  } else {
    for (const sl of xml.matchAll(/<RVDisplaySlide\b([^>]*)>([\s\S]*?)<\/RVDisplaySlide>/g)) {
      const text = textOf(sl[2]);
      if (text) blocks.push({ label: '', text });
    }
  }
  return [song({ title, author, ccli, copyright: [year, holder].filter(Boolean).join(' '), lyrics: blocksToLyrics(blocks) }, 'ProPresenter')];
}

// 7: protocol buffers without a published schema here, so the file is walked generically: every
// RTF blob is a slide's text, in file order; short strings just before a run of slides that look
// like section names ("Verse 1", "Chorus") label them.
function protoWalk(buf, visit, depth) {
  let p = 0;
  const readVarint = () => {
    let v = 0, shift = 0, b;
    do {
      if (p >= buf.length) throw new Error('eof');
      b = buf[p++];
      v += (b & 0x7f) * Math.pow(2, shift);
      shift += 7;
    } while (b & 0x80 && shift < 70);
    return v;
  };
  while (p < buf.length) {
    const key = readVarint();
    const wt = key % 8, field = Math.floor(key / 8);
    if (field === 0) throw new Error('bad field');
    if (wt === 0) readVarint();
    else if (wt === 1) p += 8;
    else if (wt === 5) p += 4;
    else if (wt === 2) {
      const len = readVarint();
      if (p + len > buf.length) throw new Error('bad length');
      const sub = buf.subarray(p, p + len);
      p += len;
      if (sub.length > 5 && sub[0] === 0x7b && sub.subarray(0, 5).toString('latin1') === '{\\rtf') { visit({ kind: 'rtf', field, data: sub }); continue; }
      let nested = false;
      if (depth < 24 && sub.length >= 2) {
        try { protoWalk(sub, () => {}, 99); nested = true; } catch { nested = false; }
      }
      if (nested && !isPlainText(sub)) protoWalk(sub, visit, depth + 1);
      else if (isMostlyText(sub)) visit({ kind: 'string', field, data: sub.toString('utf8') });
    } else throw new Error('bad wire type');
    if (p > buf.length) throw new Error('overrun');
  }
}

function isPlainText(b) {
  for (const c of b) if (c < 32 && c !== 10 && c !== 13 && c !== 9) return false;
  return true;
}

function isMostlyText(b) {
  if (!b.length || b.length > 2000) return false;
  let ok = 0;
  for (const c of b) if (c >= 32 || c === 10 || c === 13 || c === 9) ok++;
  return ok / b.length > 0.97 && !/[\x00-\x08]/.test(b.toString('latin1'));
}

function parsePro7(buf, name) {
  const items = [];
  try { protoWalk(buf, (x) => items.push(x), 0); } catch (e) { if (!items.length) throw new Error('Not a ProPresenter 7 file'); }
  const SEC = /^(verse|chorus|refrain|bridge|pre-?chorus|tag|intro|outro|ending|interlude|vamp|turnaround)(\s*\d+)?$/i;
  const labels = items.filter(x => x.kind === 'string' && SEC.test(x.data.trim()));
  const blocks = [];
  let label = '';
  for (const x of items) {
    if (x.kind === 'string' && SEC.test(x.data.trim())) { label = x.data.trim(); continue; }
    if (x.kind !== 'rtf') continue;
    const text = rtfToText(x.data.toString('latin1'));
    if (text) blocks.push({ label: labels.length ? label : '', text });
  }
  if (!blocks.length) throw new Error('No slide text found in this ProPresenter file');
  // a presentation repeats each slide's text in several places; keep the first copy of each run
  const dedup = blocks.filter((b, i) => i === 0 || b.text !== blocks[i - 1].text);
  return [song({ title: name, lyrics: blocksToLyrics(dedup) }, 'ProPresenter 7')];
}

// ------------------------------------------------------------------ entry point
const EXTENSIONS = ['txt', 'ewsx', 'db', 'sqlite', 'osz', 'xml', 'pro', 'pro6', 'pro5', 'pro4'];

function parseFile(file) {
  const ext = path.extname(file).slice(1).toLowerCase();
  const name = path.basename(file, path.extname(file));
  const buf = fs.readFileSync(file);
  const head = buf.subarray(0, 16).toString('latin1');
  if (ext === 'txt') return parseText(name, buf.toString('utf8'));
  if (head.startsWith('SQLite format 3')) {
    const t = (() => { const db = openSqlite(file); try { return tablesOf(db); } finally { db.close(); } })();
    if (t.songs && t.songs.cols.some(c => c.toLowerCase() === 'lyrics')) return parseOpenLPDb(file);
    if (t.song || t.word) return parseEasyWorshipDb(file);
    return ewsxFromDb(file);
  }
  if (head.startsWith('PK')) {
    if (ext === 'osz') return parseOsz(buf);
    if (ext === 'ewsx') return parseEwsx(buf);
    try { return parseOsz(buf); } catch { return parseEwsx(buf); }
  }
  const text = buf.toString('utf8');
  if (/<RVPresentationDocument\b/.test(text.slice(0, 4000))) return parsePro6(text, name);
  if (/openlyrics/i.test(text.slice(0, 2000)) || (/<song\b/.test(text) && /<lyrics>/.test(text) && /<verse\b[^>]*name=/.test(text))) return [parseOpenLyrics(text)];
  if (ext === 'pro') return parsePro7(buf, name);
  if (ext === 'xml' || ext === 'pro6' || ext === 'pro5' || ext === 'pro4') throw new Error('Unknown XML song format');
  throw new Error('Unknown song file format');
}

// Songs already in the library: same title (ignoring case and punctuation) and the same first words.
const norm = (s) => String(s || '').toLowerCase().replace(/\[[^\]]*\]/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
const firstWords = (s) => norm(s.lyrics).split(' ').filter(Boolean).slice(0, 12).join(' ');
function songKey(s) { return norm(s.title) + '|' + firstWords(s); }
function findDuplicate(s, library) {
  const t = norm(s.title), w = firstWords(s);
  return (t && library.find(x => norm(x.title) === t)) ||
    (w.split(' ').length >= 6 && library.find(x => firstWords(x) === w)) || null;
}

module.exports = {
  parseFile, parseText, parseOpenLPDb, parseOsz, parseOpenLyrics, openlpLyrics, parseEasyWorshipDb, parseEwsx, ewsxFromDb,
  parsePro6, parsePro7, rtfToText, readZip, sectionName, findDuplicate, songKey, EXTENSIONS, findEasyWorshipDatabases
};
