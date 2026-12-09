/*
 * ScriptureFlow follow mode: the pure logic behind voice commands, read-along tracking and quote search.
 * Works in the browser (window.LWFollow) and in Node (module.exports) so it can be unit-tested.
 *
 *   parseCommand(text)               -> {type:'next'|'prev'|'verse'|'nextChapter'|'prevChapter', n?} | null
 *   step(bible, pos, cmd)            -> new {book, chapter, verse} (wraps at chapter and book ends) | null
 *   readAlongScore(window, verse)    -> 0..1, how well the last spoken words follow the verse text
 *   new QuoteIndex(bible).search(s)  -> [{book, chapter, verse, score, matched}] best first
 *   parseVersion(text, bibles)       -> {abbrev, installed, heard} | null: a Bible version asked for by voice
 */
(function (root, factory) {
  const RefParser = typeof module === 'object' && module.exports ? require('./refparser.js') : root.RefParser;
  const api = factory(RefParser);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LWFollow = api;
})(typeof self !== 'undefined' ? self : this, function (RefParser) {
  'use strict';

  // ------------------------------------------------------------------ word normalisation
  // Old and modern English, and speech-to-text spelling, should compare equal:
  // "thou lovest" ~ "you love", "believeth" ~ "believes", "hath" ~ "has".
  const ARCHAIC = {
    thee: 'you', thou: 'you', ye: 'you', thy: 'your', thine: 'your', yourself: 'you', yourselves: 'you',
    hath: 'have', has: 'have', hast: 'have', had: 'have', doth: 'do', dost: 'do', does: 'do', did: 'do',
    art: 'are', is: 'are', was: 'are', were: 'are', be: 'are', been: 'are', wast: 'are', shalt: 'shall', wilt: 'will',
    saith: 'say', said: 'say', says: 'say', unto: 'to', upon: 'on', spake: 'speak', spoke: 'speak',
    cometh: 'come', came: 'come', goeth: 'go', went: 'go', gave: 'give', given: 'give', gavest: 'give',
    knoweth: 'know', knew: 'know', known: 'know', begotten: 'beget', born: 'beget', amongst: 'among',
    whosoever: 'whoever', whomsoever: 'whoever', whatsoever: 'whatever', shew: 'show', shewed: 'show'
  };
  const STOP = new Set(['the', 'a', 'an', 'and', 'of', 'to', 'in', 'that', 'for', 'it', 'on', 'are', 'you', 'your',
    'he', 'him', 'his', 'i', 'me', 'my', 'we', 'us', 'our', 'they', 'them', 'their', 'with', 'not', 'but', 'by', 'as',
    'at', 'or', 'so', 'this', 'which', 'from', 'have', 'do', 'shall', 'will', 'all', 'no', 'unto', 'into', 'there',
    'then', 'when', 'what', 'who', 'say', 'come', 'go', 'let', 'o', 'oh', 'also', 'even', 'if', 'out', 'up']);

  function stem(w) {
    if (ARCHAIC[w]) return ARCHAIC[w];
    if (w.length > 5 && /eth$/.test(w)) w = w.slice(0, -3);          // loveth -> lov
    else if (w.length > 5 && /est$/.test(w)) w = w.slice(0, -3);     // lovest -> lov
    else if (w.length > 4 && /ing$/.test(w)) w = w.slice(0, -3);
    else if (w.length > 4 && /ed$/.test(w)) w = w.slice(0, -2);
    else if (w.length > 4 && /ies$/.test(w)) w = w.slice(0, -3) + 'y';
    else if (w.length > 3 && /[^s]s$/.test(w)) w = w.slice(0, -1);
    if (w.length > 4 && /e$/.test(w)) w = w.slice(0, -1);            // love/lov, believe/believ
    return w;
  }

  function words(text) {
    return String(text || '').toLowerCase()
      .replace(/[’']/g, '').replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/).filter(Boolean).map(stem);
  }

  // Equal after normalisation, or one letter apart for longer words (speech-to-text misspellings).
  function same(a, b) {
    if (a === b) return true;
    if (a.length < 5 || b.length < 5 || Math.abs(a.length - b.length) > 1) return false;
    let i = 0, j = 0, edits = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { i++; j++; continue; }
      if (++edits > 1) return false;
      if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
    }
    return edits + (a.length - i) + (b.length - j) <= 1;
  }

  // Longest common subsequence of two word lists, with fuzzy word equality.
  // Returns {len, content}: matched words, and matched words that aren't stop words.
  function lcs(a, b) {
    const m = a.length, n = b.length;
    if (!m || !n) return { len: 0, content: 0 };
    let prev = new Array(n + 1).fill(null).map(() => [0, 0]);
    for (let i = 1; i <= m; i++) {
      const cur = [[0, 0]];
      for (let j = 1; j <= n; j++) {
        if (same(a[i - 1], b[j - 1])) {
          const p = prev[j - 1];
          cur[j] = [p[0] + 1, p[1] + (STOP.has(a[i - 1]) ? 0 : 1)];
        } else {
          const u = prev[j], l = cur[j - 1];
          cur[j] = u[0] > l[0] || (u[0] === l[0] && u[1] >= l[1]) ? u : l;
        }
      }
      prev = cur;
    }
    return { len: prev[n][0], content: prev[n][1] };
  }

  // ------------------------------------------------------------------ voice commands
  const NEXT = /\b(next verse|following verse|the verse after|read on|keep reading|continue reading|go on reading|carry on reading|next one)\b/;
  const PREV = /\b(previous verse|verse before|last verse|go back (a|one) verse|back one verse|go back one)\b/;
  const NEXT_CH = /\b(next chapter|following chapter)\b/;
  const PREV_CH = /\b(previous chapter|last chapter|chapter before)\b/;
  // only taken as a command when said on its own ("Continue." / "Go back."), not inside a sentence
  const SHORT_NEXT = /^(and )?(continue|continue please|next|read on|go on|moving on|lets continue)$/;
  const SHORT_PREV = /^(go back|back|go back please)$/;

  function parseCommand(text) {
    const t = ' ' + String(text || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
    const bare = t.trim();
    // "verse 18" / "skip to verse eighteen" / "verse number five"
    const tokens = RefParser.tokenize(text);
    for (let i = 0; i < tokens.length; i++) {
      if (!/^(verse|verses|vs|verse's)$/.test(tokens[i])) continue;
      let k = i + 1;
      if (tokens[k] === 'number') k++;
      const num = RefParser.parseNumber(tokens, k, false);
      if (num && num.value > 0 && num.value < 180) {
        const before = tokens.slice(Math.max(0, i - 3), i).join(' ');
        // "in chapter 3 verse 16" is a reference, not a command; the parser handles those
        if (/chapter|\d/.test(before)) continue;
        return { type: 'verse', n: num.value };
      }
    }
    if (NEXT_CH.test(t)) return { type: 'nextChapter' };
    if (PREV_CH.test(t)) return { type: 'prevChapter' };
    if (PREV.test(t) || SHORT_PREV.test(bare)) return { type: 'prev' };
    if (NEXT.test(t) || SHORT_NEXT.test(bare)) return { type: 'next' };
    return null;
  }

  // Move within the Bible. pos: {book, chapter, verse}. Wraps at chapter and book ends.
  function step(bible, pos, cmd) {
    if (!bible || !pos || !cmd) return null;
    const ch = (b, c) => bible.books[b] && bible.books[b].chapters[c - 1];
    let { book, chapter, verse } = pos;
    verse = verse || 1;
    if (cmd.type === 'verse') {
      const c = ch(book, chapter);
      return c && cmd.n <= c.length ? { book, chapter, verse: cmd.n } : null;
    }
    if (cmd.type === 'next') {
      if (ch(book, chapter) && verse < ch(book, chapter).length) return { book, chapter, verse: verse + 1 };
      return step(bible, pos, { type: 'nextChapter' });
    }
    if (cmd.type === 'prev') {
      if (verse > 1) return { book, chapter, verse: verse - 1 };
      if (chapter > 1) return { book, chapter: chapter - 1, verse: ch(book, chapter - 1).length };
      if (book > 0) { const last = bible.books[book - 1].chapters.length; return { book: book - 1, chapter: last, verse: ch(book - 1, last).length }; }
      return null;
    }
    if (cmd.type === 'nextChapter') {
      if (ch(book, chapter + 1)) return { book, chapter: chapter + 1, verse: 1 };
      if (book < bible.books.length - 1) return { book: book + 1, chapter: 1, verse: 1 };
      return null;
    }
    if (cmd.type === 'prevChapter') {
      if (chapter > 1) return { book, chapter: chapter - 1, verse: 1 };
      if (book > 0) return { book: book - 1, chapter: bible.books[book - 1].chapters.length, verse: 1 };
      return null;
    }
    return null;
  }

  // ------------------------------------------------------------------ read-along
  // How well do the most recent spoken words follow this verse? Compares the last n spoken words
  // (n = verse length, 4..12) with the verse in order. 1 = the speaker just read it word for word.
  function readAlongScore(spokenWords, verseText) {
    const v = Array.isArray(verseText) ? verseText : words(verseText);
    if (!v.length || !spokenWords.length) return 0;
    const n = Math.min(spokenWords.length, Math.max(4, Math.min(12, v.length)));
    const tail = spokenWords.slice(-n);
    const r = lcs(tail, v);
    // very short verses ("Jesus wept") need every word; otherwise a few content words are required
    if (v.length < 4 && r.len < v.length) return 0;
    if (r.content < Math.min(2, v.filter(w => !STOP.has(w)).length)) return 0;
    return r.len / Math.min(n, v.length);
  }

  // ------------------------------------------------------------------ quote search
  // Inverted index of content-word stems -> verse ids, ranked by IDF, then confirmed with an
  // in-order fuzzy match.
  class QuoteIndex {
    constructor(bible) {
      this.bible = bible;
      this.refs = [];           // id -> [book, chapter, verse]
      this.words = [];          // id -> stemmed words
      this.postings = new Map();
      bible.books.forEach((b, bi) => b.chapters.forEach((c, ci) => c.forEach((text, vi) => {
        if (!text) return;
        const id = this.refs.length;
        const w = words(text);
        this.refs.push([bi, ci + 1, vi + 1]);
        this.words.push(w);
        for (const s of new Set(w)) {
          if (STOP.has(s) || s.length < 3) continue;
          let p = this.postings.get(s);
          if (!p) this.postings.set(s, p = []);
          p.push(id);
        }
      })));
      this.N = this.refs.length;
    }

    search(text, limit) {
      const q = words(text);
      const keys = [...new Set(q.filter(w => !STOP.has(w) && w.length >= 3))];
      if (keys.length < 3) return [];
      const score = new Map();
      for (const k of keys) {
        let p = this.postings.get(k);
        if (!p) {
          // tolerate one misheard letter in rarer words
          for (const [key, list] of this.postings) if (key.length >= 5 && same(key, k)) { p = list; break; }
        }
        if (!p || p.length > this.N / 8) continue;                 // too common to help
        const idf = Math.log(this.N / p.length);
        for (const id of p) score.set(id, (score.get(id) || 0) + idf);
      }
      const cands = [...score.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40);
      const out = [];
      for (const [id] of cands) {
        const v = this.words[id];
        const r = lcs(q, v);
        const s = r.len / Math.min(q.length, v.length);
        if (r.len >= 6 && r.content >= 3) out.push({ book: this.refs[id][0], chapter: this.refs[id][1], verse: this.refs[id][2], score: +s.toFixed(3), matched: r.len });
      }
      return out.sort((a, b) => b.score - a.score || b.matched - a.matched).slice(0, limit || 3);
    }
  }


  // ------------------------------------------------------------------ Bible version by voice
  // "switch to the NIV", "read it in the New King James", "John 3:16 in the ESV", "N.I.V.",
  // "the Amplified version". strict: only with "version/translation/bible" after it or a switch
  // word before it (they are also ordinary words: "the message", "God's word", "good news").
  const VERSION_TABLE = [
    ['KJV', ['king james', 'authorized version', 'authorised version', 'kjv']],
    ['NKJV', ['new king james', 'nkjv']],
    ['NIV', ['new international', 'niv']],
    ['ESV', ['english standard', 'esv']],
    ['NLT', ['new living', 'nlt'], 1],
    ['NASB', ['new american standard', 'nasb']],
    ['AMP', ['amplified'], 1],
    ['AMPC', ['amplified classic', 'ampc']],
    ['MSG', ['message', 'msg'], 1],
    ['WEB', ['world english', 'web'], 1],
    ['BSB', ['berean', 'bsb']],
    ['ASV', ['american standard', 'asv'], 1],
    ['YLT', ['youngs literal', 'young literal', 'ylt']],
    ['CSB', ['christian standard', 'csb']],
    ['HCSB', ['holman', 'hcsb']],
    ['GNT', ['good news', 'gnt'], 1],
    ['GW', ['gods word'], 2],
    ['TPT', ['passion', 'tpt'], 1],
    ['NRSV', ['new revised standard', 'nrsv']],
    ['RSV', ['revised standard', 'rsv']],
    ['NET', ['net bible'], 1],
    ['CEV', ['contemporary english', 'cev']],
    ['DARBY', ['darby']],
    ['NCV', ['new century', 'ncv']],
    ['ERV', ['easy to read', 'erv'], 1],
  ];
  const SWITCH_WORDS = new Set(['switch', 'switching', 'change', 'changing', 'use', 'using', 'turn', 'move', 'put', 'show', 'give', 'open', 'go']);
  const AFTER_WORDS = new Set(['version', 'translation', 'bible']);

  function versionTokens(text) {
    const t = String(text || '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
    return t ? t.split(' ') : [];
  }

  // bibles: the installed versions [{abbrev, name}]. Returns {abbrev, installed, heard} or null.
  function parseVersion(text, bibles) {
    bibles = bibles || [];
    const table = VERSION_TABLE.map(([a, names, strict]) => ({ abbrev: a, names: names.map(n => n.split(' ')), strict: strict || 0 }));
    // installed versions that are not in the table are known by their short name
    bibles.forEach(b => {
      const a = String(b.abbrev || '').toUpperCase();
      if (a.length >= 3 && /^[A-Z]+[0-9]*$/.test(a) && !table.some(e => e.abbrev === a)) table.push({ abbrev: a, names: [[a.toLowerCase()]], strict: 0 });
    });
    const acronyms = new Set();
    table.forEach(e => e.names.forEach(n => { if (n.length === 1 && n[0] === e.abbrev.toLowerCase()) acronyms.add(n[0]); }));
    // spelled-out letters ("n i v", "N.I.V.", "K-J-V") become one word
    const raw = versionTokens(text), tok = [];
    for (let i = 0; i < raw.length;) {
      if (raw[i].length === 1 && /[a-z]/.test(raw[i])) {
        let j = i;
        while (j < raw.length && raw[j].length === 1 && /[a-z]/.test(raw[j])) j++;
        let done = false;
        for (let s = i; s < j - 1 && !done; s++) {
          const w = raw.slice(s, j).join('');
          if (acronyms.has(w)) { tok.push(...raw.slice(i, s), w); done = true; }
        }
        if (!done) tok.push(...raw.slice(i, j));
        i = j;
      } else tok.push(raw[i++]);
    }
    const hits = [];
    table.forEach(e => e.names.forEach(n => {
      for (let i = 0; i + n.length <= tok.length; i++) {
        if (n.some((w, k) => tok[i + k] !== w)) continue;
        const end = i + n.length;
        const after = AFTER_WORDS.has(tok[end]) || (tok[end] === 'classic' && AFTER_WORDS.has(tok[end + 1]));
        const before = tok.slice(Math.max(0, i - 4), i).some(w => SWITCH_WORDS.has(w)) ||
          (/^(in|from|into)$/.test(tok[i - 1] === 'the' ? tok[i - 2] : tok[i - 1]) && tok.slice(Math.max(0, i - 6), i).some(w => /^read/.test(w)));
        const ok = e.strict === 2 ? (tok[end] === 'translation' || tok[end] === 'version') : e.strict ? after || before : true;
        if (ok) hits.push({ abbrev: e.abbrev, start: i, end });
      }
    }));
    // "new king james" contains "king james": keep the longer
    const kept = hits.filter(h => !hits.some(o => o !== h && o.start <= h.start && o.end >= h.end && o.end - o.start > h.end - h.start));
    const found = [...new Set(kept.map(h => h.abbrev))];
    if (found.length !== 1) return null;      // none, or a list of versions
    const want = found[0];
    const words = (VERSION_TABLE.find(e => e[0] === want) || [0, []])[1].filter(n => n.length > 4);
    const inst = bibles.find(b => String(b.abbrev).toUpperCase() === want) ||
      bibles.find(b => String(b.abbrev).toUpperCase().replace(/[0-9]+$/, '') === want) ||
      bibles.find(b => { const nm = versionTokens(b.name).join(' '); return nm && words.some(w => nm.includes(w)); });
    const h = kept[0];
    return { abbrev: inst ? inst.abbrev : want, installed: !!inst, heard: tok.slice(h.start, h.end).join(' ') };
  }

  return { words, stem, same, lcs, parseCommand, step, readAlongScore, QuoteIndex, STOP, parseVersion };
});
