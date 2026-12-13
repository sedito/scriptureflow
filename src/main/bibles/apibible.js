// API.Bible client (main process only: the key never reaches a web page and is never logged).
// Passages come from the SQLite cache when it has them (30 days); otherwise one call to
// GET {base}/bibles/{id}/passages/{passageId}. Verse numbers are requested so a range can be split into
// verses (and are removed from the text).
'use strict';
const { passageId, CODES } = require('../../shared/bibleids');
const { key } = require('./apicache');

class ApiError extends Error {
  constructor(code, message, status) { super(message); this.code = code; this.status = status || 0; }
}

function describe(status) {
  if (status === 401) return new ApiError('invalid-key', 'API.Bible refused the key (401): check the API key.', 401);
  if (status === 403) return new ApiError('not-on-plan', 'This Bible is not on your API.Bible plan (403).', 403);
  if (status === 404) return new ApiError('not-found', 'API.Bible could not find that Bible or passage (404).', 404);
  if (status === 429) return new ApiError('limit', 'API.Bible usage limit reached (429). Using saved verses where possible.', 429);
  return new ApiError('http', 'API.Bible answered ' + status + '.', status);
}

// "  [16] For God so loved … [17] For God sent …" -> [{verse: 16, text}, {verse: 17, text}]
function splitVerses(content, firstVerse) {
  const s = String(content || '').replace(/¶/g, ' ');
  const parts = s.split(/\[(\d+)\]/);
  const out = [];
  if (parts.length === 1) {
    const t = s.replace(/\s+/g, ' ').trim();
    if (t) out.push({ verse: firstVerse || 1, text: t });
    return out;
  }
  for (let i = 1; i < parts.length; i += 2) {
    const t = parts[i + 1].replace(/\s+/g, ' ').trim();
    if (t) out.push({ verse: +parts[i], text: t });
  }
  return out;
}

class ApiBible {
  // getConfig() -> {base, key} or null; cache: ApiCache; structure: KJV chapter lengths
  constructor({ getConfig, cache, structure, fetchImpl, onUsage }) {
    this.getConfig = getConfig;
    this.cache = cache;
    this.structure = structure;
    this.fetch = fetchImpl || ((u, o) => fetch(u, o));
    this.onUsage = onUsage || (() => {});
  }

  async request(path) {
    const cfg = this.getConfig();
    if (!cfg || !cfg.key || !cfg.base) throw new ApiError('no-key', 'API.Bible is not set up: enter the address and key in Settings → Bibles.');
    const url = cfg.base.replace(/\/+$/, '') + path;
    let res;
    try {
      res = await this.fetch(url, { headers: { 'api-key': cfg.key, accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
    } catch (e) {
      throw new ApiError('network', 'No connection to API.Bible (' + (e && e.name === 'TimeoutError' ? 'timed out' : 'network error') + ').');
    }
    this.onUsage(this.cache.addCall());       // every call that reached API.Bible counts
    if (!res.ok) throw describe(res.status);
    try { return await res.json(); } catch { throw new ApiError('http', 'API.Bible sent an unreadable answer.'); }
  }

  async test() {
    try {
      const j = await this.request('/bibles');
      return { ok: true, bibles: (j.data || []).length, message: `Connected: ${(j.data || []).length} Bibles available to this key.` };
    } catch (e) {
      return { ok: false, code: e.code || 'error', status: e.status || 0, message: e.message };
    }
  }

  async listBibles() {
    const j = await this.request('/bibles');
    return (j.data || []).map(b => ({
      id: b.id, abbreviation: b.abbreviationLocal || b.abbreviation || '', name: b.nameLocal || b.name || '',
      language: (b.language && (b.language.nameLocal || b.language.name)) || '', languageId: (b.language && b.language.id) || '',
      description: b.descriptionLocal || b.description || ''
    }));
  }

  async bibleInfo(id) {
    const j = await this.request('/bibles/' + encodeURIComponent(id));
    const d = j.data || {};
    return { copyright: String(d.copyright || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(), info: d.info || '' };
  }

  async getBooks(id) {
    const j = await this.request('/bibles/' + encodeURIComponent(id) + '/books');
    return (j.data || []).map(b => ({ id: b.id, name: b.nameLong || b.name }));
  }

  // ref: {book, chapter, verse?, verseEnd?} -> {verses: [{book, chapter, verse, text}], fromCache, stale, copyright}
  async getVerses(bibleKey, apiId, ref) {
    const chLen = (this.structure[ref.book] || [])[ref.chapter - 1] || 0;
    const first = ref.verse || 1, last = ref.verse ? Math.min(ref.verseEnd || ref.verse, chLen || 999) : chLen;
    if (last - first + 1 > 500) throw new ApiError('too-long', 'That passage is too long to fetch from API.Bible (500 verses at most).');
    const wanted = [];
    for (let v = first; v <= last; v++) wanted.push({ book: ref.book, chapter: ref.chapter, verse: v });
    this.cache.purgeExpired();
    const have = this.cache.get(bibleKey, wanted);
    const fromCache = () => wanted.filter(w => have.has(key(w.book, w.chapter, w.verse)))
      .map(w => ({ ...w, text: have.get(key(w.book, w.chapter, w.verse)) }));
    if (wanted.length && have.size === wanted.length) return { verses: fromCache(), fromCache: true, stale: false };
    const pid = passageId({ book: ref.book, chapter: ref.chapter, verse: ref.verse, verseEnd: ref.verseEnd }, chLen);
    let j;
    try {
      j = await this.request(`/bibles/${encodeURIComponent(apiId)}/passages/${encodeURIComponent(pid)}` +
        '?content-type=text&include-verse-numbers=true&include-titles=false&include-notes=false&include-chapter-numbers=false');
    } catch (e) {
      // no internet or over the limit: whatever is still cached
      if (have.size && (e.code === 'network' || e.code === 'limit')) return { verses: fromCache(), fromCache: true, stale: true, partial: true, error: e.message };
      throw e;
    }
    const d = j.data || {};
    const verses = splitVerses(d.content, first)
      .filter(v => v.verse >= first && v.verse <= last)
      .map(v => ({ book: ref.book, chapter: ref.chapter, verse: v.verse, text: v.text }));
    if (verses.length) this.cache.put(bibleKey, verses);
    return { verses, fromCache: false, stale: false, copyright: String(d.copyright || '').trim(), passageId: pid };
  }
}

module.exports = { ApiBible, ApiError, splitVerses, CODES };
