// Bible Manager (main process): every Bible version comes from one of these providers, all with the
// same interface, and the control window asks for them over IPC (bibles:*). The API.Bible key stays
// here: it is read from Settings (encrypted with safeStorage) or from .env, and is never logged or
// sent to a page.
//
//   BibleProvider            interface: listVersions, getBooks, getChapter, getVerses(ref), copyright, isOffline
//   LocalProvider            built-in versions (KJV, WEB, BSB, ASV, YLT) and other Bible files on this PC
//   EbibleProvider           free downloads from eBible.org (USFM, converted and checked against the KJV)
//   ImportProvider           Bible files the church imports (USFM, OSIS, Zefania, ...)
//   ApiBibleProvider         API.Bible, fetched on demand and cached for 30 days (apicache.js)
'use strict';
const fs = require('fs');
const path = require('path');
const { readZip } = require('./zip');
const { convertUsfm, verifyStructure, ENGLISH } = require('./usfm');
const { ApiCache } = require('./apicache');
const { ApiBible } = require('./apibible');
const { readEnvFile } = require('../env');

// ---------------------------------------------------------------- catalogues
const BUILTIN_META = {
  KJV: { language: 'English', credit: 'KJV', licence: 'King James Version (1611/1769). Public domain (outside the UK, where it is under Crown copyright).' },
  WEB: { language: 'English', credit: 'WEB · Public Domain', licence: 'World English Bible. Public domain.' },
  BSB: { language: 'English', credit: 'BSB · Public Domain', licence: 'The Holy Bible, Berean Standard Bible, BSB. Dedicated to the public domain.' },
  ASV: { language: 'English', credit: 'ASV · Public Domain', licence: 'American Standard Version (1901). Public domain.' },
  YLT: { language: 'English', credit: 'YLT · Public Domain', licence: "Young's Literal Translation (1898). Public domain." }
};
const EBIBLE = [
  { id: 'engwebp', abbrev: 'WEB', name: 'World English Bible', language: 'English', credit: 'WEB · Public Domain' },
  { id: 'engbsb', abbrev: 'BSB', name: 'Berean Standard Bible', language: 'English', credit: 'BSB · Public Domain' },
  { id: 'eng-asv', abbrev: 'ASV', name: 'American Standard Version (1901)', language: 'English', credit: 'ASV · Public Domain' },
  { id: 'engylt', abbrev: 'YLT', name: "Young's Literal Translation", language: 'English', credit: 'YLT · Public Domain' },
  { id: 'sna', abbrev: 'SNA', name: 'Open Shona Contemporary Bible (Bhaibheri Dzvene MuChiShona Chanhasi)', language: 'Shona',
    credit: 'Biblica® Open Shona Contemporary Bible™ © Biblica, Inc. CC BY-SA 4.0' },
  { id: 'nde', abbrev: 'NDE', name: 'Open Ndebele Contemporary Bible (IBhayibhili Elingcwele LesiNdebele)', language: 'Ndebele',
    credit: 'Biblica® Open Ndebele Contemporary Bible™ © Biblica, Inc. CC BY-SA 4.0' }
];
const EBIBLE_URL = (id) => `https://ebible.org/Scriptures/${id}_usfm.zip`;

const htmlText = (h) => String(h || '').replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/p>/gi, '\n')
  .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n)).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();

// ---------------------------------------------------------------- the interface
class BibleProvider {
  constructor(id, label) { this.id = id; this.label = label; }
  get isOffline() { return true; }
  async listVersions() { return []; }              // [{abbrev, name, language, source, offline, credit}]
  async getBooks(_abbrev) { return []; }            // [{book, name}]
  async getChapter(abbrev, book, chapter) { return (await this.getVerses(abbrev, { book, chapter })).verses; }
  async getVerses(_abbrev, _ref) { throw new Error('not available'); }   // {verses: [{book, chapter, verse, text}]}
  copyright(_abbrev) { return ''; }
}

// Bible files (JSON) on this PC: built-in, downloaded and imported
class LocalProvider extends BibleProvider {
  constructor(reg, id, label, sources) { super(id, label); this.reg = reg; this.sources = sources; }
  own(v) { return this.sources.includes(v.source); }
  async listVersions() { return this.reg.localVersions().filter(v => this.own(v)); }
  load(abbrev) {
    const v = this.reg.localVersions().find(x => x.abbrev === abbrev);
    if (!v) throw new Error('Bible version ' + abbrev + ' is not installed');
    const c = this.reg.fileCache;
    if (c.abbrev !== abbrev || c.file !== v.path) { c.abbrev = abbrev; c.file = v.path; c.data = JSON.parse(fs.readFileSync(v.path, 'utf8')); }
    return c.data;
  }
  async getBooks(abbrev) {
    const d = this.load(abbrev), names = (this.reg.meta[abbrev] || {}).bookNames || [];
    return d.books.map((b, i) => ({ book: i, name: (names[i] && names[i][0]) || b.name, chapters: b.chapters.length })).filter(b => b.chapters);
  }
  async getVerses(abbrev, ref) {
    const d = this.load(abbrev);
    const ch = (d.books[ref.book] && d.books[ref.book].chapters[ref.chapter - 1]) || [];
    const first = ref.verse || 1, last = ref.verse ? (ref.verseEnd || ref.verse) : ch.length;
    const verses = [];
    for (let v = first; v <= last && v <= ch.length; v++) if (ch[v - 1]) verses.push({ book: ref.book, chapter: ref.chapter, verse: v, text: ch[v - 1] });
    return { verses, fromCache: false };
  }
  copyright(abbrev) { return this.reg.creditOf(abbrev); }
}

class EbibleProvider extends LocalProvider {
  constructor(reg) { super(reg, 'ebible', 'Download free (eBible.org)', ['ebible']); }
  catalog() {
    const local = this.reg.localVersions();
    return EBIBLE.map(e => {
      const have = local.find(v => v.abbrev === e.abbrev);
      return Object.assign({}, e, {
        installed: !!have, builtin: !!(have && have.source === 'builtin'), fromEbible: !!(have && have.source === 'ebible'),
        installedAt: have && (this.reg.meta[e.abbrev] || {}).installedAt || null
      });
    });
  }
  // download, convert, check, install; progress(text)
  async install(id, progress) {
    const e = EBIBLE.find(x => x.id === id);
    if (!e) throw new Error('Unknown eBible.org Bible');
    progress('Downloading ' + e.name + '…');
    let buf;
    try {
      const r = await this.reg.fetch(EBIBLE_URL(e.id), { signal: AbortSignal.timeout(120000) });
      if (!r.ok) throw new Error('eBible.org answered ' + r.status);
      buf = Buffer.from(await r.arrayBuffer());
    } catch (err) { throw new Error('Download failed: ' + err.message + '. Is the internet connected?'); }
    progress('Converting…');
    const zip = readZip(buf);
    const files = zip.entries.filter(x => /\.(usfm|sfm)$/i.test(x.name)).map(x => ({ name: x.name, text: zip.read(x).toString('utf8') }));
    const bible = convertUsfm(files, { abbrev: e.abbrev, name: e.name });
    const check = verifyStructure(bible, this.reg.kjv());
    if (!check.ok && check.missingBooks.length > 27) throw new Error('This download is incomplete (' + check.missingBooks.length + ' books missing).');
    const copr = zip.entries.find(x => /^copr\.html?$/i.test(path.basename(x.name)));
    const licence = copr ? htmlText(zip.read(copr).toString('utf8')) : e.credit;
    this.reg.writeBible(e.abbrev, e.name, bible.books);
    this.reg.setMeta(e.abbrev, {
      source: 'ebible', ebibleId: e.id, language: e.language, credit: e.credit, licence: licence.slice(0, 4000),
      bookNames: this.reg.localNames(bible.bookNames), verify: check, installedAt: Date.now(), verses: bible.verses
    });
    progress('');
    return { abbrev: e.abbrev, verses: bible.verses, verify: check };
  }
}

class ImportProvider extends LocalProvider {
  constructor(reg) { super(reg, 'imported', 'Imported', ['imported']); }
}

class ApiBibleProvider extends BibleProvider {
  constructor(reg) { super('api', 'API.Bible'); this.reg = reg; }
  get isOffline() { return false; }
  entries() { return this.reg.config.apiBibles || []; }
  async listVersions() {
    return this.entries().map(b => ({ abbrev: b.abbrev, name: b.name, language: b.language || 'Other', source: 'api', offline: false, credit: b.credit || b.abbrev, apiId: b.id }));
  }
  entry(abbrev) { const b = this.entries().find(x => x.abbrev === abbrev); if (!b) throw new Error(abbrev + ' is not an API.Bible version'); return b; }
  async getBooks(abbrev) { return this.reg.api.getBooks(this.entry(abbrev).id); }
  async getVerses(abbrev, ref) {
    const b = this.entry(abbrev);
    const r = await this.reg.api.getVerses(b.id, b.id, ref);
    if (r.copyright && !b.credit) { b.credit = r.copyright; this.reg.saveConfig(); }
    return r;
  }
  copyright(abbrev) { try { return this.entry(abbrev).credit || abbrev; } catch { return ''; } }
}

// ---------------------------------------------------------------- registry
class BibleRegistry {
  constructor(o) {
    this.o = o;                         // {dataDir, userBibleDir, resDir, safeStorage, appDir, listLocalFiles, writeJsonAtomic, fetch}
    this.fetch = o.fetch;
    this.metaFile = path.join(o.dataDir, 'bibles-meta.json');
    this.configFile = path.join(o.dataDir, 'bibles-config.json');
    this.keyFile = path.join(o.dataDir, 'apibible.key');
    this.meta = this.readJson(this.metaFile) || {};
    this.config = Object.assign({ apiBase: '', apiBibles: [], favourites: [] }, this.readJson(this.configFile) || {});
    this.fileCache = {};
    this._kjv = null;
    this.env = o.envFile ? readEnvFile(o.envFile) : {};
    this.cache = new ApiCache(path.join(o.dataDir, 'apibible-cache.sqlite'), this.structure());
    this.usageWarned = '';
    this.api = new ApiBible({
      getConfig: () => this.apiConfig(), cache: this.cache, structure: this.structure(), fetchImpl: o.fetch,
      onUsage: (u) => { if (u.warn && this.usageWarned !== u.month) { this.usageWarned = u.month; o.notify && o.notify('bibles:usage', u); } }
    });
    this.providers = {
      local: new LocalProvider(this, 'local', 'Installed (offline)', ['builtin', 'local']),
      ebible: new EbibleProvider(this), imported: new ImportProvider(this),
      api: new ApiBibleProvider(this)
    };
  }

  readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } }
  saveMeta() { this.o.writeJsonAtomic(this.metaFile, this.meta); }
  saveConfig() { this.o.writeJsonAtomic(this.configFile, this.config); }
  setMeta(abbrev, m) { this.meta[abbrev] = Object.assign({}, this.meta[abbrev] || {}, m); this.saveMeta(); }

  kjv() { if (!this._kjv) this._kjv = JSON.parse(fs.readFileSync(path.join(this.o.resDir, 'bible', 'kjv.json'), 'utf8')); return this._kjv; }
  structure() { if (!this._struct) this._struct = this.kjv().books.map(b => b.chapters.map(c => c.length)); return this._struct; }

  // book names that differ from the English ones (for references in that language)
  localNames(bookNames) {
    return (bookNames || []).map((names, i) => {
      const eng = ENGLISH[i].toLowerCase().replace(/\s+/g, '');
      const seen = new Set();
      return (names || []).filter(n => {
        const k = n.toLowerCase().replace(/\s+/g, '');
        if (k === eng || seen.has(k) || n.length < 3) return false;
        seen.add(k); return true;
      });
    });
  }

  writeBible(abbrev, name, books) {
    fs.mkdirSync(this.o.userBibleDir, { recursive: true });
    this.o.writeJsonAtomic(path.join(this.o.userBibleDir, abbrev.toLowerCase() + '.json'), { translation: abbrev, name, books: books.map(b => ({ name: b.name, chapters: b.chapters })) });
  }

  localVersions() {
    return this.o.listLocalFiles().map(f => {
      const m = this.meta[f.abbrev] || {};
      const bm = f.builtin ? BUILTIN_META[f.abbrev] || {} : {};
      const source = f.builtin ? 'builtin' : (m.source || 'imported');
      return {
        abbrev: f.abbrev, name: f.name, url: f.url, path: f.path, source, offline: true,
        language: m.language || bm.language || 'Other', credit: m.credit || bm.credit || f.abbrev,
        licensed: !!m.licensed, bookNames: m.bookNames || null, verify: m.verify || null, ebibleId: m.ebibleId || null
      };
    });
  }

  creditOf(abbrev) {
    const v = this.localVersions().find(x => x.abbrev === abbrev);
    if (v) return v.credit;
    const a = (this.config.apiBibles || []).find(x => x.abbrev === abbrev);
    return a ? (a.credit || a.abbrev) : abbrev;
  }

  async versions() {
    const fav = new Set(this.config.favourites || []);
    const out = [];
    for (const p of Object.values(this.providers)) {
      for (const v of await p.listVersions()) {
        if (out.some(x => x.abbrev === v.abbrev)) continue;
        out.push(Object.assign({ provider: p.id }, v, { favourite: fav.has(v.abbrev) }));
      }
    }
    return out;
  }

  providerOf(abbrev) {
    if (this.localVersions().some(v => v.abbrev === abbrev)) return this.providers.local;
    if ((this.config.apiBibles || []).some(b => b.abbrev === abbrev)) return this.providers.api;
    throw new Error('Unknown Bible version ' + abbrev);
  }

  // ---- API.Bible settings: Settings (encrypted) first, then .env
  apiConfig() {
    let key = '', base = '', source = '';
    if (fs.existsSync(this.keyFile)) {
      try { key = this.o.safeStorage.decryptString(fs.readFileSync(this.keyFile)); source = 'settings'; } catch { key = ''; }
    }
    base = this.config.apiBase || '';
    if (!key && this.env.APIBIBLE_API_KEY) { key = this.env.APIBIBLE_API_KEY; source = '.env'; }
    if (!base && this.env.APIBIBLE_BASE_URL) base = this.env.APIBIBLE_BASE_URL;
    if (!base && key) base = 'https://rest.api.bible/v1';
    return key ? { key, base, source } : null;
  }
  apiStatus() {
    const c = this.apiConfig();
    return {
      configured: !!c, keySource: c ? c.source : '', base: c ? c.base : (this.config.apiBase || this.env.APIBIBLE_BASE_URL || ''),
      keySaved: fs.existsSync(this.keyFile), envKey: !!this.env.APIBIBLE_API_KEY, usage: this.cache.usage(),
      bibles: (this.config.apiBibles || []).map(b => ({ ...b, cached: this.cache.count(b.id) }))
    };
  }
  setApiConfig({ base, key, clearKey }) {
    if (base !== undefined) this.config.apiBase = String(base || '').trim().replace(/\/+$/, '');
    if (clearKey) { try { fs.unlinkSync(this.keyFile); } catch { /* none */ } }
    else if (key) {
      if (!this.o.safeStorage.isEncryptionAvailable()) throw new Error('Secure storage is not available on this computer');
      fs.mkdirSync(path.dirname(this.keyFile), { recursive: true });
      fs.writeFileSync(this.keyFile, this.o.safeStorage.encryptString(String(key).trim()));
    }
    this.saveConfig();
    return this.apiStatus();
  }
  async apiAdd(id) {
    const all = await this.api.listBibles();
    const b = all.find(x => x.id === id);
    if (!b) throw new Error('That Bible is not available to this key');
    let abbrev = String(b.abbreviation || b.name).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) || 'API';
    const taken = (a) => this.localVersions().some(v => v.abbrev === a) || (this.config.apiBibles || []).some(x => x.abbrev === a && x.id !== id);
    if (taken(abbrev)) abbrev = (abbrev.slice(0, 7) + 'API');
    let credit = b.abbreviation;
    try { const info = await this.api.bibleInfo(id); if (info.copyright) credit = info.copyright; } catch { /* keep the short name */ }
    this.config.apiBibles = (this.config.apiBibles || []).filter(x => x.id !== id);
    this.config.apiBibles.push({ id, abbrev, name: b.name, language: b.language || 'Other', credit });
    this.saveConfig();
    return { abbrev };
  }

  async remove(abbrev) {
    const api = (this.config.apiBibles || []).find(b => b.abbrev === abbrev);
    if (api) {
      this.cache.clear(api.id);
      this.config.apiBibles = this.config.apiBibles.filter(b => b.abbrev !== abbrev);
      this.saveConfig();
      return true;
    }
    const v = this.localVersions().find(x => x.abbrev === abbrev);
    if (!v || v.source === 'builtin') throw new Error('Built-in versions cannot be removed');
    fs.unlinkSync(v.path);
    delete this.meta[abbrev]; this.saveMeta();
    this.fileCache = {};
    return true;
  }

  setFavourite(abbrev, on) {
    const s = new Set(this.config.favourites || []);
    if (on) s.add(abbrev); else s.delete(abbrev);
    this.config.favourites = [...s];
    this.saveConfig();
  }

  async passage(abbrev, ref) { return this.providerOf(abbrev).getVerses(abbrev, ref); }

  // passages in the schedule: fetch API ones now, so Sunday works if the internet drops
  async prefetch(items) {
    const out = { fetched: 0, cached: 0, failed: 0, errors: [] };
    for (const it of (items || []).slice(0, 100)) {
      let p;
      try { p = this.providerOf(it.version); } catch { continue; }
      if (p.id !== 'api') continue;
      try {
        const r = await p.getVerses(it.version, it);
        if (r.fromCache) out.cached++; else out.fetched++;
      } catch (e) { out.failed++; if (out.errors.length < 3) out.errors.push(e.message); }
    }
    return out;
  }

  async about() {
    const vs = await this.versions();
    return vs.map(v => {
      const m = this.meta[v.abbrev] || {};
      const bm = BUILTIN_META[v.abbrev] || {};
      return { abbrev: v.abbrev, name: v.name, language: v.language, source: v.source, credit: v.credit,
        licence: m.licence || (v.source === 'builtin' ? bm.licence : '') || (v.source === 'api' ? v.credit : '') || '',
        licensed: !!m.licensed };
    });
  }
}

// ---------------------------------------------------------------- IPC
function setupBibles(o) {
  const reg = new BibleRegistry(o);
  const { ipcMain } = o;
  const h = (ch, fn) => ipcMain.handle(ch, async (_e, ...a) => fn(...a));
  h('bibles:versions', () => reg.versions());
  h('bibles:passage', (abbrev, ref) => reg.passage(String(abbrev), ref));
  h('bibles:prefetch', (items) => reg.prefetch(items));
  h('bibles:favourite', (abbrev, on) => reg.setFavourite(String(abbrev), !!on));
  h('bibles:remove', (abbrev) => reg.remove(String(abbrev)));
  h('bibles:about', () => reg.about());
  h('bibles:ebibleCatalog', () => reg.providers.ebible.catalog());
  h('bibles:ebibleInstall', (id) => reg.providers.ebible.install(String(id), (text) => o.notify && o.notify('bibles:progress', { text })));
  h('bibles:apiStatus', () => reg.apiStatus());
  h('bibles:apiSetConfig', (c) => reg.setApiConfig(c || {}));
  h('bibles:apiTest', () => reg.api.test());
  h('bibles:apiList', () => reg.api.listBibles());
  h('bibles:apiAdd', (id) => reg.apiAdd(String(id)));
  h('bibles:setImportMeta', (abbrev, m) => reg.setMeta(String(abbrev), {
    source: 'imported', licensed: !!(m && m.licensed), language: String((m && m.language) || 'Other').slice(0, 40),
    credit: String((m && m.credit) || abbrev).slice(0, 200), bookNames: m && m.bookNames ? reg.localNames(m.bookNames) : undefined
  }));
  return reg;
}

module.exports = { setupBibles, BibleRegistry, BibleProvider, LocalProvider, EbibleProvider, ImportProvider, ApiBibleProvider, EBIBLE, BUILTIN_META };
