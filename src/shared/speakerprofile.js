/*
 * ScriptureFlow speaker profiles.
 *
 * A speaker profile tunes detection to one preacher from data gathered off their past services:
 * a Whisper prompt, hot-words, ASR corrections, lead-in / continuation / version-switch phrases,
 * a verse-frequency prior and a blacklist of prayer formulas that must never auto-display.
 *
 * Nothing here is specific to any one preacher: everything comes from the raw data passed in, so a
 * new preacher is added by dropping a folder of the same files (see profiles/<id>/). The core
 * detection code calls these helpers and holds no hard-coded speaker data.
 *
 * Works in the browser (window.LWProfile) and in Node (module.exports) so it can be unit-tested and
 * reused by the evaluation harness.
 *
 *   createProfile(raw)  -> a Profile (see below). raw = {meta, whisperPrompt, hotwords,
 *                          corrections, triggers, priors} (the parsed contents of a profile folder).
 */
(function (root, factory) {
  const RefParser = typeof module === 'object' && module.exports ? require('./refparser.js') : root.RefParser;
  const api = factory(RefParser);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LWProfile = api;
})(typeof self !== 'undefined' ? self : this, function (RefParser) {
  'use strict';

  const BOOKS = RefParser.BOOKS;
  const BOOK_INDEX = new Map(BOOKS.map((n, i) => [n.toLowerCase(), i]));
  const bookIndex = (name) => BOOK_INDEX.has(String(name).toLowerCase()) ? BOOK_INDEX.get(String(name).toLowerCase()) : -1;

  const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // Whisper's own tokenizer isn't available here, so estimate: BPE tends to run ~1.35 tokens per
  // word for ordinary English, a little more with punctuation. Deliberately an over-estimate so the
  // real prompt stays safely under the model's limit.
  function approxTokens(text) {
    const words = String(text || '').trim().split(/\s+/).filter(Boolean).length;
    const puncts = (String(text || '').match(/[.,:;"'\-]/g) || []).length;
    return Math.ceil(words * 1.35 + puncts * 0.4);
  }

  // ------------------------------------------------------------------ normalisation
  // Caption / ASR artefacts that get in the way of the parser, rewritten before parsing. These are
  // generic speech-to-text problems (the specific book spellings come from the profile's alias list,
  // fed to the parser separately); this step only cleans text.
  const FILLER_WORDS = /\b(?:uh-huh|mhm|mm-hmm|mm|hmm|um|uh|erm|eh)\b/gi;
  function makeNormaliser(corrections) {
    corrections = corrections || {};
    // Extra whole-word rewrites a profile may list (spoken -> canonical), e.g. "philippines".
    const wordFixes = [];
    const extra = corrections.extra_aliases_to_support || {};
    // (alias handling is done through the parser; nothing to add here for book names)
    return function normalise(text) {
      let t = ' ' + String(text == null ? '' : text) + ' ';
      t = t.replace(/\[[^\]]*\]/g, ' ');                 // [Music], [Applause], [inaudible]
      t = t.replace(/>>/g, ' ');                          // caption speaker-change marker
      t = t.replace(/\bver(?:se|s)?(\d+)\b/gi, ' verse $1 '); // glued "verse4" / "vers1" / "ver1"
      t = t.replace(/\bchapter(\d+)\b/gi, ' chapter $1 '); // glued "chapter3"
      t = t.replace(FILLER_WORDS, ' ');                   // backchannel / hesitation between words
      for (const [re, to] of wordFixes) t = t.replace(re, to);
      return t.replace(/\s+/g, ' ').trim();
    };
  }

  // ------------------------------------------------------------------ book aliases for the parser
  // Collect the spoken book-name variants seen in the corpus so the parser recognises them. Returns
  // [{name, book, aliases:[...]}] the caller feeds to RefParser.setProfileAliases.
  function aliasEntries(corrections) {
    corrections = corrections || {};
    const byBook = new Map();
    const add = (name, alias) => {
      const bi = bookIndex(name);
      if (bi < 0) return;
      const a = String(alias || '').toLowerCase().trim();
      if (!a || /^\d+$/.test(a)) return;
      if (!byBook.has(bi)) byBook.set(bi, new Set());
      byBook.get(bi).add(a);
    };
    const seen = corrections.book_aliases_seen || {};
    for (const name of Object.keys(seen)) for (const alias of Object.keys(seen[name])) add(name, alias);
    const extra = corrections.extra_aliases_to_support || {};
    for (const name of Object.keys(extra)) for (const alias of extra[name]) add(name, alias);
    return [...byBook.entries()].map(([book, set]) => ({ book, name: BOOKS[book], aliases: [...set] }));
  }

  // ------------------------------------------------------------------ trigger phrases
  function phraseRegex(phrases) {
    const list = (phrases || []).map(p => (typeof p === 'string' ? p : p.phrase)).filter(Boolean);
    if (!list.length) return null;
    // longest first so the alternation prefers the most specific match
    list.sort((a, b) => b.length - a.length);
    return new RegExp('(?:' + list.map(escapeRe).join('|') + ')', 'i');
  }

  function makeTriggers(triggers) {
    triggers = triggers || {};
    const intro = (triggers.reference_intro_measured || []).map(e => e.phrase);
    const cues = triggers.reading_cues || [];
    const quoteIntro = Object.keys(triggers.quote_intro_corpus_counts || {});
    // The hand-off pattern uses a literal "<name>" placeholder: turn it into a matcher for one or two
    // name words (and tolerate it being absent, e.g. "sister, please read").
    let handoff = null;
    if (triggers.reader_handoff && triggers.reader_handoff.pattern) {
      const src = triggers.reader_handoff.pattern.replace(/<name>/g, "[a-z'.-]+(?:\\s+[a-z'.-]+)?");
      try { handoff = new RegExp(src, 'i'); } catch { handoff = null; }
    }
    return {
      referenceIntro: phraseRegex(intro.concat(cues)),
      readingCue: phraseRegex(cues),
      quoteIntro: phraseRegex(quoteIntro),
      readerHandoff: handoff
    };
  }

  // ------------------------------------------------------------------ verse priors
  function makePriors(priors) {
    priors = priors || {};
    const verseMap = new Map();     // "Book C:V" -> prior (0..1)
    const chapterMap = new Map();   // "Book C"   -> normalised weight (0..1)
    const verseList = [];
    (priors.verses || []).forEach(v => {
      const label = `${v.book} ${v.chapter}:${v.verse}`;
      verseMap.set(label, v.prior || 0);
      const bi = bookIndex(v.book);
      if (bi >= 0) verseList.push({ book: bi, bookName: v.book, chapter: v.chapter, verse: v.verse, label, prior: v.prior || 0 });
    });
    const chapters = priors.chapters || [];
    const maxCh = chapters.reduce((m, c) => Math.max(m, c.sermons || c.mentions || 0), 0) || 1;
    chapters.forEach(c => chapterMap.set(`${c.book} ${c.chapter}`, (c.sermons || c.mentions || 0) / maxCh));
    return {
      verseMap, chapterMap, verseList,
      priorOf: (label) => verseMap.get(label) || 0,
      chapterPriorOf: (label) => chapterMap.get(label) || 0,
      topVerses: (n) => verseList.slice(0, n || verseList.length)
    };
  }

  // ------------------------------------------------------------------ formula blacklist
  function makeBlacklist(triggers) {
    const f = (triggers && triggers.false_trigger_formulas) || {};
    const verses = new Set(f.verses || []);
    const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    const phrases = (f.phrases || []).map(norm).filter(Boolean);
    return {
      verses,
      phrases,
      // A reference whose verse is a known formula verse: only ever shown if the reference is spoken.
      isFormulaVerse: (label) => verses.has(label),
      // Does the text contain a prayer/deliverance formula (so a bare text match must be ignored)?
      matchesFormula: (text) => { const t = norm(text); return phrases.some(p => t.includes(p)); }
    };
  }

  // ------------------------------------------------------------------ profile
  function createProfile(raw) {
    raw = raw || {};
    const meta = raw.meta || {};
    const corrections = raw.corrections || {};
    const triggers = raw.triggers || {};
    const normalise = makeNormaliser(corrections);
    const aliases = aliasEntries(corrections);
    const trig = makeTriggers(triggers);
    const priors = makePriors(raw.priors || {});
    const blacklist = makeBlacklist(triggers);
    const basePrompt = String(raw.whisperPrompt || '').replace(/\s+/g, ' ').trim();
    const hotwords = String(raw.hotwords || '').replace(/\s+/g, ' ').trim();

    // Build the Whisper initial_prompt: the profile prompt, then the last displayed reference, then a
    // rolling tail of what was just transcribed. Kept under `budget` estimated tokens by trimming the
    // rolling tail first, then the reference, never the profile prompt.
    function buildWhisperPrompt(opts) {
      opts = opts || {};
      const budget = opts.budget || 220;
      const ref = opts.lastRef ? String(opts.lastRef).trim() : '';
      let rolling = String(opts.rolling || '').replace(/\s+/g, ' ').trim();
      const join = (parts) => parts.filter(Boolean).join(' ');
      let prompt = join([basePrompt, ref, rolling]);
      if (approxTokens(prompt) <= budget) return prompt;
      // trim rolling words from the front until it fits
      let words = rolling.split(/\s+/).filter(Boolean);
      while (words.length && approxTokens(join([basePrompt, ref, words.join(' ')])) > budget) words.shift();
      rolling = words.join(' ');
      prompt = join([basePrompt, ref, rolling]);
      if (approxTokens(prompt) <= budget) return prompt;
      // still too long: drop the reference, then (last resort) truncate the base prompt
      prompt = basePrompt;
      if (approxTokens(prompt) <= budget) return prompt;
      let bw = basePrompt.split(/\s+/);
      while (bw.length && approxTokens(bw.join(' ')) > budget) bw.pop();
      return bw.join(' ');
    }

    return {
      id: meta.id || 'profile',
      name: meta.name || meta.speaker || 'Speaker profile',
      meta,
      normalise,
      aliases,
      triggers: trig,
      priors,
      blacklist,
      basePrompt,
      hotwords,
      buildWhisperPrompt,
      approxTokens,
      // convenience predicates over a window of recent text
      hasReferenceIntro: (text) => !!(trig.referenceIntro && trig.referenceIntro.test(text || '')),
      hasReadingCue: (text) => !!(trig.readingCue && trig.readingCue.test(text || '')),
      hasReaderHandoff: (text) => !!(trig.readerHandoff && trig.readerHandoff.test(text || ''))
    };
  }

  return { createProfile, approxTokens, aliasEntries };
});
