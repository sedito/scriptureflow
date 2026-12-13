// SQLite cache for verses fetched from API.Bible, with the API.Bible terms enforced here:
//  - a cached verse is used for at most 30 days (fetched_at), then deleted (or fetched again);
//  - never more than 500 consecutive verses of one API Bible are kept: past that, the verses
//    fetched longest ago are deleted until every run is 500 or shorter;
//  - a monthly count of API calls (warning at 80% of the plan's 5,000).
'use strict';
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');

const DAY = 24 * 3600 * 1000;
const MAX_AGE = 30 * DAY;
const MAX_RUN = 500;
const MONTHLY_LIMIT = 5000;

const key = (b, c, v) => b * 1000000 + c * 1000 + v;
const unkey = (k) => ({ book: Math.floor(k / 1000000), chapter: Math.floor(k / 1000) % 1000, verse: k % 1000 });

class ApiCache {
  // file: SQLite path (':memory:' in tests); structure: KJV chapter lengths [[n per chapter] x66]
  // A cache that can't be opened never stops ScriptureFlow from starting: the folder is created if
  // missing (first start on a new PC), a damaged file is moved aside, and as a last resort the
  // cache lives in memory for this session. this.problem says what happened.
  constructor(file, structure, opts) {
    this.structure = structure;
    this.now = (opts && opts.now) || (() => Date.now());
    this.maxRun = (opts && opts.maxRun) || MAX_RUN;
    this.problem = '';
    const open = (f) => {
      const db = new DatabaseSync(f);
      try {
        db.exec(`
          CREATE TABLE IF NOT EXISTS verses (bible TEXT NOT NULL, k INTEGER NOT NULL, text TEXT NOT NULL,
            fetched_at INTEGER NOT NULL, PRIMARY KEY (bible, k));
          CREATE TABLE IF NOT EXISTS usage (month TEXT PRIMARY KEY, calls INTEGER NOT NULL);`);
      } catch (e) { try { db.close(); } catch { /* already closed */ } throw e; }
      return db;
    };
    if (file === ':memory:') { this.db = open(file); return; }
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch { /* reported by open() below */ }
    try { this.db = open(file); return; } catch (e) { this.problem = e.message; }
    try {
      if (fs.existsSync(file)) {
        fs.renameSync(file, file + '.broken-' + Date.now());
        this.db = open(file);
        this.problem += ' (the damaged cache was set aside and a new one started)';
        return;
      }
    } catch (e) { this.problem += '; ' + e.message; }
    this.db = open(':memory:');
    this.problem += ' (verses fetched from API.Bible are kept only until ScriptureFlow closes)';
  }

  close() { this.db.close(); }

  // the verse after (b, c, v) in the KJV numbering, as a key
  nextKey(k) {
    const { book, chapter, verse } = unkey(k);
    const chs = this.structure[book] || [];
    if (verse < (chs[chapter - 1] || 0)) return key(book, chapter, verse + 1);
    if (chapter < chs.length) return key(book, chapter + 1, 1);
    if (book < 65) return key(book + 1, 1, 1);
    return -1;
  }

  purgeExpired() {
    const r = this.db.prepare('DELETE FROM verses WHERE fetched_at < ?').run(this.now() - MAX_AGE);
    return Number(r.changes || 0);
  }

  // verses: [{book, chapter, verse, text}]
  put(bible, verses) {
    const t = this.now();
    const ins = this.db.prepare('INSERT OR REPLACE INTO verses (bible, k, text, fetched_at) VALUES (?, ?, ?, ?)');
    this.db.exec('BEGIN');
    try { for (const v of verses) ins.run(bible, key(v.book, v.chapter, v.verse), v.text, t); this.db.exec('COMMIT'); }
    catch (e) { this.db.exec('ROLLBACK'); throw e; }
    return this.enforceRuns(bible, new Set(verses.map(v => key(v.book, v.chapter, v.verse))));
  }

  // runs of consecutive cached verses: [[k, k, ...], ...]
  runs(bible) {
    const ks = this.db.prepare('SELECT k FROM verses WHERE bible = ? ORDER BY k').all(bible).map(r => Number(r.k));
    const out = [];
    let cur = [];
    for (const k of ks) {
      if (cur.length && this.nextKey(cur[cur.length - 1]) !== k) { out.push(cur); cur = []; }
      cur.push(k);
    }
    if (cur.length) out.push(cur);
    return out;
  }

  // keep every run at 500 or fewer: delete the verses fetched longest ago (never the ones just added)
  enforceRuns(bible, keep) {
    let deleted = 0;
    const age = this.db.prepare('SELECT fetched_at FROM verses WHERE bible = ? AND k = ?');
    const del = this.db.prepare('DELETE FROM verses WHERE bible = ? AND k = ?');
    for (;;) {
      const long = this.runs(bible).find(r => r.length > this.maxRun);
      if (!long) return deleted;
      let victim = null, oldest = Infinity;
      for (const k of long) {
        if (keep && keep.has(k)) continue;
        const a = Number(age.get(bible, k).fetched_at);
        if (a < oldest) { oldest = a; victim = k; }
      }
      // only new verses left in the run: trim from its start (the request itself was too long)
      if (victim == null) victim = long[0];
      del.run(bible, victim);
      deleted++;
    }
  }

  // fresh cached text for the wanted verses: Map key -> text
  get(bible, wanted) {
    const minAge = this.now() - MAX_AGE;
    const q = this.db.prepare('SELECT text, fetched_at FROM verses WHERE bible = ? AND k = ?');
    const out = new Map();
    for (const w of wanted) {
      const k = key(w.book, w.chapter, w.verse);
      const r = q.get(bible, k);
      if (r && Number(r.fetched_at) >= minAge) out.set(k, r.text);
    }
    return out;
  }

  count(bible) {
    return Number(this.db.prepare('SELECT COUNT(*) n FROM verses' + (bible ? ' WHERE bible = ?' : '')).get(...(bible ? [bible] : [])).n);
  }

  clear(bible) { this.db.prepare('DELETE FROM verses WHERE bible = ?').run(bible); }

  // ---- monthly API calls
  month() { const d = new Date(this.now()); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); }
  addCall() {
    const m = this.month();
    this.db.prepare('INSERT INTO usage (month, calls) VALUES (?, 1) ON CONFLICT(month) DO UPDATE SET calls = calls + 1').run(m);
    return this.usage();
  }
  usage() {
    const m = this.month();
    const r = this.db.prepare('SELECT calls FROM usage WHERE month = ?').get(m);
    const calls = r ? Number(r.calls) : 0;
    return { month: m, calls, limit: MONTHLY_LIMIT, warn: calls >= MONTHLY_LIMIT * 0.8 };
  }
}

module.exports = { ApiCache, key, unkey, MAX_AGE, MAX_RUN, MONTHLY_LIMIT, DAY };
