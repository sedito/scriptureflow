// Sermon archive (main process): every recording leaves a "... timeline.json" next to its files
// (see recorder.js). This module lists them as past services and searches them by words in the
// transcript, Bible reference ("Romans 8"), title or preacher.
const fs = require('fs');
const path = require('path');
const RefParser = require('../shared/refparser.js');

const MEDIA_RE = /\.(mp4|mkv|mp3)$/i;

// Bible reference of a slide title such as "Romans 8:28-30 (BSB)".
function refOf(text) {
  const r = RefParser.findReferences(String(text || '').replace(/\([^)]*\)\s*$/, ''), {})[0];
  return r ? { book: r.book, chapter: r.chapter, verse: r.verse, verseEnd: r.verseEnd != null ? r.verseEnd : r.verse, label: r.label } : null;
}

// Compact summary of one timeline document.
function summarize(doc, file) {
  const dir = path.dirname(file);
  const verses = [];
  const seen = new Set();
  const songs = [];
  for (const e of doc.events || []) {
    if (e.type === 'verse') {
      const r = refOf(e.ref || e.title);
      const label = r ? r.label : (e.ref || e.title);
      if (!seen.has(label)) { seen.add(label); verses.push(Object.assign({ t: e.t, label }, r || {})); }
    } else if (e.type === 'song' && e.item && !songs.includes(e.item)) songs.push(e.item);
  }
  // the recording files: prefer the MP4 next to each MKV
  let files = [];
  if (Array.isArray(doc.files)) {
    for (const f of doc.files) {
      const name = typeof f === 'string' ? f : (f.mp4 || f.file);
      if (name) files.push(name);
      if (f && f.srt) files.push(f.srt);
    }
  }
  if (!files.length) {
    const prefix = path.basename(file).replace(/ timeline\.json$/, ' ');
    try { files = fs.readdirSync(dir).filter(n => n.startsWith(prefix) && (MEDIA_RE.test(n) || /\.srt$/i.test(n))); } catch { /* gone */ }
  }
  files = [...new Set(files)].filter(n => fs.existsSync(path.join(dir, n)));
  const transcript = Array.isArray(doc.transcript) ? doc.transcript : [];
  return {
    file, dir,
    started: doc.started || null, ended: doc.ended || null, duration: doc.duration || null,
    title: doc.title || '', preacher: doc.preacher || '', schedule: doc.schedule || '', mode: doc.mode || '',
    error: doc.error || null,
    media: files.filter(n => MEDIA_RE.test(n)).map(n => path.join(dir, n)),
    srt: files.filter(n => /\.srt$/i.test(n)).map(n => path.join(dir, n)),
    verses, songs,
    transcriptLines: transcript.length,
    transcriptWords: transcript.reduce((n, c) => n + String(c.text || '').split(/\s+/).filter(Boolean).length, 0)
  };
}

function overlaps(v, q) {
  if (v.book !== q.book || v.chapter !== q.chapter) return false;
  if (q.verse == null || v.verse == null) return true;            // "Romans 8" matches any verse in it
  const qe = q.verseEnd != null ? q.verseEnd : q.verse;
  return v.verse <= qe && (v.verseEnd != null ? v.verseEnd : v.verse) >= q.verse;
}

function norm(s) { return String(s || '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); }

// entries: [{summary, doc}] -> matching summaries with what matched and where
function search(entries, query) {
  const q = String(query || '').trim();
  if (!q) return entries.map(e => Object.assign({}, e.summary, { hits: [] }));
  const refs = RefParser.findReferences(q, {}).map(r => ({ book: r.book, chapter: r.chapter, verse: r.verse, verseEnd: r.verseEnd, label: r.label }));
  // the other words of the query ("Romans 8 Pastor Ade" -> "pastor", "ade"): drop the tokens
  // that make up each reference (it reports where it ends; its length is that of its label)
  const toks = RefParser.tokenize(q);
  const drop = new Set();
  RefParser.findReferences(q, {}).forEach(r => {
    const len = RefParser.tokenize(r.label).length;
    for (let i = Math.max(0, r.tokenEnd - len); i < r.tokenEnd; i++) drop.add(i);
  });
  const words = toks.filter((t, i) => !drop.has(i) && !/^(chapter|verse|verses|v|ch|:|-)$/.test(t))
    .map(norm).filter(w => w.length > 1);
  const out = [];
  for (const { summary: s, doc } of entries) {
    const hits = [];
    for (const r of refs) {
      const v = s.verses.find(x => x.book != null && overlaps(x, r));
      if (v) hits.push({ kind: 'verse', label: v.label, t: v.t });
    }
    if (refs.length && !hits.length) continue;                    // asked for a verse this service didn't show
    if (words.length) {
      const phrase = words.join(' ');
      const meta = norm([s.title, s.preacher, s.schedule].join(' '));
      if (words.every(w => norm(s.preacher).includes(w))) hits.push({ kind: 'preacher', label: s.preacher });
      else if (words.every(w => meta.includes(w))) hits.push({ kind: 'title', label: s.title || s.schedule });
      // transcript: the whole phrase first, else all the words within one line
      const lines = Array.isArray(doc.transcript) ? doc.transcript : [];
      let line = lines.find(c => norm(c.text).includes(phrase)) || lines.find(c => words.every(w => norm(c.text).includes(w)));
      if (line) hits.push({ kind: 'transcript', label: snippet(line.text, words[0]), t: line.t });
      const ev = (doc.events || []).find(e => (e.type === 'song' || e.type === 'slide') && words.every(w => norm(e.title + ' ' + (e.text || '')).includes(w)));
      if (ev) hits.push({ kind: 'slide', label: ev.title, t: ev.t });
      if (!hits.some(h => h.kind !== 'verse')) continue;
    }
    out.push(Object.assign({}, s, { hits }));
  }
  // services where the preacher/title matched first, then the most hits, then newest
  const rank = h => h.some(x => x.kind === 'preacher' || x.kind === 'title') ? 2 : h.some(x => x.kind === 'verse') ? 1 : 0;
  return out.sort((a, b) => rank(b.hits) - rank(a.hits) || b.hits.length - a.hits.length || String(b.started).localeCompare(String(a.started)));
}

function snippet(text, word) {
  const t = String(text || '');
  const i = word ? t.toLowerCase().indexOf(word.toLowerCase()) : -1;
  if (i < 0 || t.length <= 140) return t.slice(0, 140);
  const a = Math.max(0, i - 60);
  return (a ? '…' : '') + t.slice(a, a + 140) + (a + 140 < t.length ? '…' : '');
}

class Archive {
  constructor(rootDir) {
    this.rootDir = rootDir;
    this.cache = new Map();    // file -> {mtime, doc, summary}
  }

  timelineFiles() {
    const out = [];
    let days = [];
    try { days = fs.readdirSync(this.rootDir, { withFileTypes: true }).filter(d => d.isDirectory()); } catch { return out; }
    for (const d of days) {
      const dir = path.join(this.rootDir, d.name);
      try { for (const f of fs.readdirSync(dir)) if (/ timeline\.json$/.test(f)) out.push(path.join(dir, f)); } catch { /* unreadable */ }
    }
    return out;
  }

  load(file) {
    let st;
    try { st = fs.statSync(file); } catch { this.cache.delete(file); return null; }
    const c = this.cache.get(file);
    if (c && c.mtime === st.mtimeMs) return c;
    try {
      const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
      const e = { mtime: st.mtimeMs, doc, summary: summarize(doc, file) };
      this.cache.set(file, e);
      return e;
    } catch { return null; }
  }

  entries() { return this.timelineFiles().map(f => this.load(f)).filter(Boolean); }

  list(query) { return search(this.entries(), query); }

  get(file) {
    const e = this.inside(file) && this.load(file);
    return e ? Object.assign({}, e.summary, { transcript: e.doc.transcript || [], events: e.doc.events || [] }) : null;
  }

  update(file, fields) {
    if (!this.inside(file)) throw new Error('Not an archive file');
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const k of ['title', 'preacher']) if (fields && typeof fields[k] === 'string') doc[k] = fields[k].slice(0, 200);
    fs.writeFileSync(file + '.tmp', JSON.stringify(doc, null, 2));
    fs.renameSync(file + '.tmp', file);
    return this.get(file);
  }

  inside(file) {
    const full = path.resolve(String(file || ''));
    return full.startsWith(path.resolve(this.rootDir) + path.sep) && /\.(json|mp4|mkv|mp3|srt)$/i.test(full);
  }
}

module.exports = { Archive, summarize, search, refOf, overlaps };
