/*
 * ScriptureFlow scripture reference parser.
 * Finds Bible references in typed text ("Jn 3:16-18") and in speech transcripts
 * ("john chapter three verse sixteen", "first corinthians thirteen four to seven").
 * Works in the browser (window.RefParser) and in Node (module.exports).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RefParser = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Canonical book names in order (index matches the Bible data).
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

  // Extra names per book: spoken variants, common mishearings and typed abbreviations.
  const ALIASES = {
    'Genesis': ['gen', 'gn'],
    'Exodus': ['exod', 'ex', 'exo'],
    'Leviticus': ['lev', 'lv'],
    'Numbers': ['num', 'nu'],
    'Deuteronomy': ['deut', 'dt', 'deu'],
    'Joshua': ['josh', 'jos'],
    'Judges': ['judg', 'jdg'],
    'Ruth': ['rth', 'ru'],
    'Ezra': ['ezr'],
    'Nehemiah': ['neh'],
    'Esther': ['est', 'esth'],
    'Psalms': ['psalm', 'ps', 'psa', 'pss', 'psalter', 'sams', 'salms'],
    'Proverbs': ['prov', 'pro', 'prv', 'proverb'],
    'Ecclesiastes': ['eccl', 'ecc', 'eccles', 'qoh'],
    'Song of Solomon': ['song of songs', 'songs of solomon', 'song', 'songs', 'sos', 'canticles'],
    'Isaiah': ['isa', 'is'],
    'Jeremiah': ['jer', 'jeremy'],
    'Lamentations': ['lam', 'lamentation'],
    'Ezekiel': ['ezek', 'eze', 'ezekial'],
    'Daniel': ['dan', 'dn'],
    'Hosea': ['hos'],
    'Joel': ['jl'],
    'Amos': ['am'],
    'Obadiah': ['obad', 'ob'],
    'Jonah': ['jon', 'jnh'],
    'Micah': ['mic'],
    'Nahum': ['nah'],
    'Habakkuk': ['hab', 'habakuk'],
    'Zephaniah': ['zeph', 'zep'],
    'Haggai': ['hag'],
    'Zechariah': ['zech', 'zec', 'zachariah'],
    'Malachi': ['mal'],
    'Matthew': ['matt', 'mt', 'mat', 'mathew'],
    'Mark': ['mk', 'mrk', 'marc'],
    'Luke': ['lk', 'luk'],
    'John': ['jn', 'jhn', 'joh'],
    'Acts': ['act', 'acts of the apostles', 'the acts'],
    'Romans': ['rom', 'ro', 'roman'],
    'Galatians': ['gal', 'galatian'],
    'Ephesians': ['eph', 'ephes', 'ephesian'],
    'Philippians': ['phil', 'php', 'philipians', 'phillipians', 'philippian'],
    'Colossians': ['col', 'colossian'],
    'Titus': ['tit'],
    'Philemon': ['phlm', 'philem', 'phm'],
    'Hebrews': ['heb', 'hebrew'],
    'James': ['jas', 'jm'],
    'Jude': ['jud'],
    'Revelation': ['rev', 'revelations', 'apocalypse', 'the revelation']
  };

  // Numbered books: base names (with spoken/typed variants) and the prefixes for 1/2/3.
  const NUMBERED = {
    'Samuel': ['samuel', 'sam', 'sa', 'sm'],
    'Kings': ['kings', 'king', 'kgs', 'ki'],
    'Chronicles': ['chronicles', 'chronicle', 'chron', 'chr', 'ch'],
    'Corinthians': ['corinthians', 'corinthian', 'cor', 'co'],
    'Thessalonians': ['thessalonians', 'thessalonian', 'thess', 'th'],
    'Timothy': ['timothy', 'tim', 'ti'],
    'Peter': ['peter', 'pet', 'pt'],
    'John': ['john', 'jn', 'jhn']
  };
  const ORDINAL_PREFIX = {
    1: ['1', '1st', 'first', 'one', 'i'],
    2: ['2', '2nd', 'second', 'two', 'ii'],
    3: ['3', '3rd', 'third', 'three', 'iii']
  };

  // Books whose names are also everyday words or common first names. Detected from speech
  // only when followed by an explicit chapter AND verse (never "chapter only").
  const AMBIGUOUS = new Set(['Mark', 'Job', 'Acts', 'Numbers', 'Judges', 'Ruth', 'James', 'John',
    'Daniel', 'Amos', 'Joel', 'Jude', 'Titus', 'Song of Solomon', 'Luke', 'Matthew', 'Kings']);

  // ---------- alias table: phrase (array of tokens) -> book index ----------
  // Aliases a speech recogniser would actually produce. Everything else in ALIASES is a typed
  // abbreviation ("is", "am", "jn") and is ignored for speech to avoid false hits.
  const SPOKEN_ALIASES = new Set(['psalm', 'psalter', 'sams', 'salms', 'proverb', 'song of songs',
    'songs of solomon', 'song', 'songs', 'canticles', 'jeremy', 'lamentation', 'ezekial', 'habakuk',
    'zachariah', 'mathew', 'marc', 'acts of the apostles', 'the acts', 'roman', 'galatian',
    'ephesian', 'philipians', 'phillipians', 'philippian', 'colossian', 'hebrew', 'revelations',
    'apocalypse', 'the revelation', 'act']);
  const aliasList = [];
  function addAlias(phrase, bookIndex, typedOnly) {
    aliasList.push({ tokens: phrase.toLowerCase().split(/\s+/), book: bookIndex, typedOnly: !!typedOnly });
  }
  BOOKS.forEach((name, i) => {
    const m = name.match(/^(\d) (.+)$/);
    if (m) {
      const n = +m[1];
      for (const pre of ORDINAL_PREFIX[n]) {
        const typedPre = /^i+$/.test(pre);   // roman numerals are typed, never spoken
        for (const base of NUMBERED[m[2]]) {
          const typedBase = base.length <= 4 && base !== 'king' && base !== 'john';
          addAlias(pre + ' ' + base, i, typedPre || typedBase);
        }
        addAlias(pre + ' book of ' + NUMBERED[m[2]][0], i);
      }
      addAlias('the ' + ['', 'first', 'second', 'third'][n] + ' book of ' + NUMBERED[m[2]][0], i);
      addAlias(NUMBERED[m[2]][0] + ' ' + ['', 'one', 'two', 'three'][n], i); // "corinthians one" handled carefully below
    } else {
      addAlias(name, i);
      (ALIASES[name] || []).forEach(a => addAlias(a, i, !SPOKEN_ALIASES.has(a)));
      addAlias('the book of ' + name, i);
    }
  });
  // "corinthians one" style aliases are too ambiguous with "corinthians [chapter] one"; drop them.
  for (let k = aliasList.length - 1; k >= 0; k--) {
    const t = aliasList[k].tokens;
    if (t.length === 2 && ['one', 'two', 'three'].includes(t[1])) aliasList.splice(k, 1);
  }
  // Longest phrases first so "first corinthians" beats "first".
  aliasList.sort((a, b) => b.tokens.length - a.tokens.length);

  // ---------- number words ----------
  const UNITS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
  const TEENS = { ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
    sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
  const TENS = { twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
  const ORDINALS = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8,
    ninth: 9, tenth: 10, eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15,
    sixteenth: 16, seventeenth: 17, eighteenth: 18, nineteenth: 19, twentieth: 20 };
  // Speech-recognition homophones accepted where a number is expected.
  const HOMOPHONES = { to: 2, too: 2, for: 4, fore: 4, won: 1, ate: 8, a: 8, tree: 3, free: 3, sex: 6, nein: 9, niner: 9, tin: 10 };
  // Whole-word mishearings seen from small speech models, rewritten before parsing.
  const SPEECH_FIXES = { adverse: ['at', 'verse'], averse: ['a', 'verse'], versus: ['verses'],
    hebrew: ['hebrews'], fillipians: ['philippians'], filipinos: ['philippians'], filipino: ['philippians'],
    colossi: ['colossians'], galatia: ['galatians'], ephesus: ['ephesians'], thessaloniki: ['thessalonians'],
    psalmist: ['psalms'], palms: ['psalms'], palm: ['psalm'],
    // heard with West African (and other) accents
    efficient: ['ephesians'], efficiency: ['ephesians'], effusions: ['ephesians'], ephesian: ['ephesians'],
    galicians: ['galatians'], galician: ['galatians'], collisions: ['colossians'], phillipians: ['philippians'],
    vest: ['verse'], vests: ['verses'], vestu: ['verse', 'two'], vesto: ['verse', 'two'], reverse: ['verse'], vices: ['verses'], vase: ['verse'], vs: ['verses'],
    jon: ['john'], philippines: ['philippians'] };

  // Parse a number starting at tokens[i]. Returns {value, next} or null.
  // allowHomophones: treat "to"/"for" as 2/4 (only where a number is mandatory).
  function parseNumber(tokens, i, allowHomophones) {
    let t = tokens[i];
    if (t == null) return null;
    if (/^\d+$/.test(t)) return { value: parseInt(t, 10), next: i + 1 };
    let total = 0, j = i, matched = false;
    // hundreds: "one hundred (and) nineteen", "a hundred and fifty"
    if ((UNITS[t] != null || t === 'a') && tokens[j + 1] === 'hundred') {
      total = (t === 'a' ? 1 : UNITS[t]) * 100; j += 2; matched = true;
      if (tokens[j] === 'and') j++;
      t = tokens[j];
    } else if (t === 'hundred') {
      total = 100; j += 1; matched = true;
      if (tokens[j] === 'and') j++;
      t = tokens[j];
    }
    if (t != null && TEENS[t] != null) { total += TEENS[t]; j++; matched = true; }
    else if (t != null && TENS[t] != null) {
      total += TENS[t]; j++; matched = true;
      const u = tokens[j];
      if (u != null && UNITS[u] != null && UNITS[u] > 0) { total += UNITS[u]; j++; }
    } else if (t != null && UNITS[t] != null) { total += UNITS[t]; j++; matched = true; }
    else if (!matched && ORDINALS[t] != null) { total = ORDINALS[t]; j++; matched = true; }
    else if (!matched && allowHomophones && HOMOPHONES[t] != null) { total = HOMOPHONES[t]; j++; matched = true; }
    else if (matched && tokens[j - 1] === 'and') { j--; } // "one hundred and" followed by non-number
    if (!matched) return null;
    return { value: total, next: j };
  }

  // ---------- text normalisation ----------
  // number words or digits, for "thirteen:four-seven" (Deepgram writes number words joined like this)
  const NUM = '(?:\\d+|' + Object.keys(UNITS).concat(Object.keys(TEENS), Object.keys(TENS)).join('|') + ')';
  const NUM_COLON = new RegExp('\\b(' + NUM + ')\\s*:\\s*(' + NUM + ')\\b', 'g');
  const NUM_DASH = new RegExp('\\b(' + NUM + ')\\s*-\\s*(' + NUM + ')\\b', 'g');
  function tokenize(text) {
    return String(text)
      .toLowerCase()
      .normalize('NFD').replace(/[̀-ͯ]/g, '')   // "Génesis" -> "genesis"
      .replace(/[–—]/g, '-')
      .replace(/&/g, ' and ')                          // "verses 5 & 6"
      // "thirteen:four-seven" -> "thirteen : four to seven"; "twenty-eight" stays one number
      .replace(NUM_COLON, (m, a, b) => /\d/.test(a) && /\d/.test(b) ? m : a + ' : ' + b)
      .replace(NUM_DASH, (m, a, b) => (/\d/.test(a) && /\d/.test(b)) ? m : (TENS[a] != null && UNITS[b] != null) ? a + ' ' + b : a + ' to ' + b)

      .replace(/(\d)\s*[:.]\s*(\d+)\s*-\s*(\d)/g, '$1 : $2 to $3') // 3:16-18
      .replace(/(\d)\s*v\s*(\d+)\s*-\s*(\d)/g, '$1 : $2 to $3') // "2v8-9" (Whisper's short form)
      .replace(/(\d)\s*v\s*(\d)/g, '$1 : $2')                 // "2v8"
      .replace(/(\d)\s*,?\s+(\d+)\s*-\s*(\d)/g, '$1 : $2 to $3') // "13 4-7" / "13, 4-7": chapter, then a verse range
      .replace(/\b(verses?|vv?|vs)\.?\s+(\d+)\s*-\s*(\d)/g, '$1 $2 to $3') // verses 8-9
      .replace(/(\d)\s*[:.]\s*(\d)/g, '$1 : $2')      // 3:16 / 3.16
      .replace(/(\d)\s*-\s*(\d)/g, '$1 : $2')           // "13-4" (speech-to-text style chapter-verse)
      .replace(/(\d)(st|nd|rd|th)\b/g, '$1')            // 1st -> 1 (prefix handled by alias table too)
      .replace(/(\d)([a-z])/g, '$1 $2')                 // 1cor -> 1 cor
      .replace(/[^a-z0-9:\s']/g, ' ')
      .replace(/'s\b/g, '')
      .split(/\s+/)
      .filter(Boolean)
      .flatMap(t => SPEECH_FIXES[t] || [t])
      // "verse verse 16" (a word repeated across a speech-engine cut): drop repeated words
      .filter((t, i, a) => i === 0 || t !== a[i - 1] || /^\d+$/.test(t) || UNITS[t] != null || TEENS[t] != null || TENS[t] != null);
  }

  function matchBook(tokens, i, speech) {
    for (const a of aliasList) {
      if (speech && a.typedOnly) continue;
      let ok = true;
      for (let k = 0; k < a.tokens.length; k++) {
        if (tokens[i + k] !== a.tokens[k]) { ok = false; break; }
      }
      if (ok) return { book: a.book, next: i + a.tokens.length };
    }
    return speech ? fuzzyBook(tokens, i) : null;
  }

  // A spoken book name that the speech engine spelled slightly wrong ("Provabs", "Galations",
  // "Deutronomy"): the nearest book name, one letter off (two for long names). Only taken when a
  // chapter AND a verse follow, so everyday words ("number 3") never become references.
  const FUZZY_STOP = new Set(['number', 'numbers', 'romance', 'genius', 'james', 'jobs', 'matters', 'marks', 'judge', 'judges', 'acts', 'action', 'rooms', 'hebrew', 'exodus', 'revolution', 'eccles', 'lamentation', 'chronicle', 'daniels', 'johns']);
  function editDistance(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    let prev = Array.from({ length: b.length + 1 }, (_, k) => k);
    for (let x = 1; x <= a.length; x++) {
      const cur = [x];
      let rowMin = x;
      for (let y = 1; y <= b.length; y++) {
        cur[y] = Math.min(prev[y] + 1, cur[y - 1] + 1, prev[y - 1] + (a[x - 1] === b[y - 1] ? 0 : 1));
        if (cur[y] < rowMin) rowMin = cur[y];
      }
      if (rowMin > max) return max + 1;
      prev = cur;
    }
    return prev[b.length];
  }
  function fuzzyBook(tokens, i) {
    const t = tokens[i];
    if (!t || t.length < 5 || !/^[a-z]+$/.test(t) || FUZZY_STOP.has(t)) return null;
    // a chapter and a verse must follow: "provabs 3 5", "provabs 3 verse 5", "provabs 3 : 5"
    let j = i + 1;
    if (CHAPTER_WORDS.has(tokens[j])) j++;
    const ch = parseNumber(tokens, j, false);
    if (!ch) return null;
    let k = ch.next;
    if (tokens[k] === ':' || VERSE_WORDS.has(tokens[k])) k++;
    if (!parseNumber(tokens, k, false)) return null;
    const max = t.length >= 7 ? 2 : 1;
    let best = null, bestD = max + 1, tie = false;
    for (const a of aliasList) {
      if (a.typedOnly || a.tokens.length !== 1 || a.tokens[0].length < 4) continue;
      const d = editDistance(t, a.tokens[0], max);
      if (d < bestD) { bestD = d; best = a; tie = false; }
      else if (d === bestD && best && best.book !== a.book) tie = true;
    }
    return best && !tie && bestD <= max ? { book: best.book, next: i + 1 } : null;
  }

  // Book names in other languages, taken from installed Bibles ("Johani", "VaRoma", "Mabasa"):
  // setLocalBookNames([[names of Genesis], ..., [names of Revelation]]) replaces the previous set.
  // Names of three letters or fewer are abbreviations and are matched in typed text only.
  let localAliases = [];
  function setLocalBookNames(lists) {
    for (const a of localAliases) { const k = aliasList.indexOf(a); if (k >= 0) aliasList.splice(k, 1); }
    localAliases = [];
    const known = new Set(aliasList.map(a => a.tokens.join(' ')));
    (lists || []).forEach((names, book) => {
      for (const n of names || []) {
        const tokens = tokenize(n).filter(t => t !== ':');
        const phrase = tokens.join(' ');
        if (!tokens.length || known.has(phrase) || /^\d+$/.test(phrase)) continue;
        known.add(phrase);
        const a = { tokens, book, typedOnly: phrase.replace(/\s/g, '').length <= 3, local: true };
        aliasList.push(a); localAliases.push(a);
      }
    });
    aliasList.sort((a, b) => b.tokens.length - a.tokens.length);
    return localAliases.length;
  }

  // Speaker-profile aliases: extra spoken book-name variants gathered from one preacher's past
  // services (e.g. "philippines" -> Philippians). Kept separate so a profile can be swapped or
  // turned off without disturbing the built-in tables. Marked spoken-eligible.
  let profileAliases = [];
  function setProfileAliases(entries) {
    for (const a of profileAliases) { const k = aliasList.indexOf(a); if (k >= 0) aliasList.splice(k, 1); }
    profileAliases = [];
    const known = new Set(aliasList.map(a => a.tokens.join(' ')));
    (entries || []).forEach(e => {
      if (e.book == null || e.book < 0 || e.book >= BOOKS.length) return;
      for (const name of e.aliases || []) {
        const tokens = tokenize(name).filter(t => t !== ':');
        const phrase = tokens.join(' ');
        if (!tokens.length || known.has(phrase) || /^\d+$/.test(phrase)) continue;
        known.add(phrase);
        const a = { tokens, book: e.book, typedOnly: false, profile: true };
        aliasList.push(a); profileAliases.push(a);
      }
    });
    aliasList.sort((a, b) => b.tokens.length - a.tokens.length);
    return profileAliases.length;
  }

  // with Shona (chitsauko, ndima) and Ndebele (isahluko, ivesi) words
  const CHAPTER_WORDS = new Set(['chapter', 'chapters', 'chap', 'ch', 'chitsauko', 'zvitsauko', 'isahluko', 'izahluko']);
  const VERSE_WORDS = new Set(['verse', 'verses', 'vs', 'v', 'vv', 'vers', 'ndima', 'ivesi', 'amavesi']);
  const RANGE_WORDS = new Set(['kusvika', 'to', 'through', 'thru', 'till', 'until', 'unto', 'and', 'dash']);
  const FILLER = new Set(['and', 'at', 'in', 'from', 'of', 'the']);

  // Parse "<chapter> [verse] <verse> [to <verse>]" after a book name.
  function parseLocation(tokens, i) {
    let j = i, explicitChapter = false, explicitVerse = false;
    if (CHAPTER_WORDS.has(tokens[j])) { explicitChapter = true; j++; }
    let ch = parseNumber(tokens, j, explicitChapter);
    let homophoneChapter = false;
    if (!ch) {
      // "romans a twenty eight": accept a misheard chapter only when a verse number follows
      ch = parseNumber(tokens, j, true);
      if (!ch) return null;
      homophoneChapter = true;
    }
    j = ch.next;
    const res = { chapter: ch.value, verse: null, verseEnd: null, explicitChapter, explicitVerse: false, next: j };

    // separator between chapter and verse
    let k = j;
    if (tokens[k] === ':') k++;
    else {
      if (tokens[k] === 'and' || tokens[k] === 'at' || tokens[k] === 'from') k++;
      if (VERSE_WORDS.has(tokens[k])) { explicitVerse = true; k++; }
    }
    const v = parseNumber(tokens, k, explicitVerse || tokens[j] === ':');
    if (v) {
      // A number straight after the chapter is the verse (spoken style "john three sixteen").
      res.verse = v.value;
      res.explicitVerse = explicitVerse || tokens[j] === ':';
      res.next = v.next;
      withRange(tokens, res);
    } else if (homophoneChapter) return null;
    return res;
  }

  // Extend a location with "to seven" / "through verse nine" / "and seventeen" if present.
  function withRange(tokens, loc) {
    if (RANGE_WORDS.has(tokens[loc.next])) {
      let r = loc.next + 1;
      if (VERSE_WORDS.has(tokens[r])) r++;
      const e = parseNumber(tokens, r, false);
      if (e && e.value > loc.verse) { loc.verseEnd = e.value; loc.next = e.next; }
    }
    return loc;
  }
  const SINGLE_CHAPTER = new Set([30, 56, 62, 63, 64]); // Obadiah, Philemon, 2 John, 3 John, Jude

  /**
   * Find all references in text.
   * opts.bible   — {books:[{chapters:[[...verses]]}]} used to validate (optional)
   * opts.speech  — stricter rules for spoken input (default false)
   * opts.context — {book, chapter} of the last reference, enables "verse seventeen" follow-ups
   * Returns [{book, bookName, chapter, verse, verseEnd, label, fromContext}]
   */
  function findReferences(text, opts) {
    opts = opts || {};
    const tokens = tokenize(text);
    const out = [];
    let i = 0;
    while (i < tokens.length) {
      const b = matchBook(tokens, i, opts.speech);
      if (b) {
        let j = b.next;
        // skip filler like "john in chapter three"
        if (FILLER.has(tokens[j]) && (CHAPTER_WORDS.has(tokens[j + 1]) || parseNumber(tokens, j + 1, false))) j++;
        let loc;
        if (SINGLE_CHAPTER.has(b.book) && VERSE_WORDS.has(tokens[j])) {
          // "jude verse twenty four" -> Jude 1:24
          const v = parseNumber(tokens, j + 1, true);
          loc = v && withRange(tokens, { chapter: 1, verse: v.value, verseEnd: null, explicitChapter: true, explicitVerse: true, next: v.next });
        } else loc = parseLocation(tokens, j);
        if (loc) {
          const ref = buildRef(b.book, loc, opts);
          if (ref) { out.push(ref); i = loc.next; continue; }
        }
        i = b.next;
        continue;
      }
      // Follow-up references using context: "verse seventeen", "verses four to six", "chapter five verse two"
      if (opts.context && (VERSE_WORDS.has(tokens[i]) || CHAPTER_WORDS.has(tokens[i]))) {
        const ctx = opts.context;
        if (CHAPTER_WORDS.has(tokens[i])) {
          const loc = parseLocation(tokens, i);
          if (loc && loc.verse != null && loc.explicitVerse) {
            const ref = buildRef(ctx.book, loc, opts, true);
            if (ref) { out.push(ref); i = loc.next; continue; }
          }
        } else {
          const v = parseNumber(tokens, i + 1, true);
          if (v) {
            const loc = withRange(tokens, { chapter: ctx.chapter, verse: v.value, verseEnd: null, explicitChapter: true, explicitVerse: true, next: v.next });
            const ref = buildRef(ctx.book, loc, opts, true);
            if (ref) { out.push(ref); i = loc.next; continue; }
          }
        }
      }
      i++;
    }
    return out;
  }

  function buildRef(book, loc, opts, fromContext) {
    const bookName = BOOKS[book];
    loc = Object.assign({}, loc);
    let { chapter, verse, verseEnd } = loc;
    const singleChapter = ['Obadiah', 'Philemon', '2 John', '3 John', 'Jude'].includes(bookName);
    const bible = opts.bible;

    if (bible && bible.books[book] && verse == null && chapter >= 10 && chapter > bible.books[book].chapters.length) {
      // Speech-to-text often writes "Romans 8:28" as "Romans 828" or "John 316": split the digits.
      const split = splitRunTogether(bible.books[book], chapter);
      if (split) { chapter = split.chapter; verse = split.verse; loc = Object.assign({}, loc, { explicitVerse: true }); }
    }

    if (verse == null) {
      // chapter-only reference
      if (singleChapter && bible) {
        // "Jude 3" means verse 3
        verse = chapter; chapter = 1;
      } else if (opts.speech) {
        // Spoken chapter-only refs need "chapter" (or are Psalms): avoids "mark two things" etc.
        // opts.chapterOnlyOk relaxes this when a scripture lead-in ("in the book of …") has armed the
        // detector, so "the book of Genesis 15" is caught as a chapter-only suggestion.
        if (!(loc.explicitChapter || bookName === 'Psalms' || opts.chapterOnlyOk)) return null;
        if (AMBIGUOUS.has(bookName) && !loc.explicitChapter && !opts.chapterOnlyOk) return null;
      }
    } else if (opts.speech && AMBIGUOUS.has(bookName) && !loc.explicitChapter && !loc.explicitVerse) {
      // "john three sixteen" is fine, but guard against small-number noise like "mark one one"
      if (chapter === 0 || verse === 0) return null;
    }

    if (bible) {
      const bk = bible.books[book];
      if (!bk) return null;
      // Psalm 119 spoken as "psalm one nineteen" -> chapter 1 verse 19 (invalid) -> try 119
      if (bookName === 'Psalms' && chapter < 10 && verse != null && verse >= 10 && verse < 100 &&
          (!bk.chapters[chapter - 1] || verse > bk.chapters[chapter - 1].length)) {
        const combined = chapter * 100 + verse;
        if (combined <= bk.chapters.length) { chapter = combined; verse = null; verseEnd = null; }
      }
      if (!bk.chapters[chapter - 1]) chapter = teenFix(chapter, n => !!bk.chapters[n - 1]);
      // "Isaiah 4, 31": a dropped "-ty" (forty -> four). If the verse can't exist, try chapter x10.
      if (verse != null && chapter >= 2 && chapter <= 9 && bk.chapters[chapter - 1] &&
          verse > bk.chapters[chapter - 1].length && bk.chapters[chapter * 10 - 1] &&
          verse <= bk.chapters[chapter * 10 - 1].length) chapter = chapter * 10;
      const ch = bk.chapters[chapter - 1];
      if (!ch) return null;
      if (verse != null) {
        // Accents often make "sixteen" sound like "sixty": if verse 60 doesn't exist, try 16.
        if (verse > ch.length) verse = teenFix(verse, n => n <= ch.length);
        if (verseEnd != null && verseEnd > ch.length) {
          const fixed = teenFix(verseEnd, n => n <= ch.length && n > verse);
          verseEnd = fixed > ch.length ? ch.length : fixed;
        }
        if (verse < 1 || verse > ch.length) return null;
        if (verseEnd != null) verseEnd = Math.min(verseEnd, ch.length);
      }
    } else if (chapter < 1 || (verse != null && verse < 1)) return null;

    if (verseEnd === verse) verseEnd = null;
    return {
      book, bookName, chapter, verse, verseEnd, fromContext: !!fromContext, chapterOnly: verse == null,
      tokenEnd: loc.next, label: formatRef(book, chapter, verse, verseEnd)
    };
  }

  // 30..90 -> 13..19 when the -ty value is impossible but the -teen value is valid.
  function teenFix(n, valid) {
    if (n >= 30 && n <= 90 && n % 10 === 0) {
      const teen = 10 + n / 10;
      if (valid(teen)) return teen;
    }
    return n;
  }

  // "828" -> 8:28, "2911" -> 29:11, "316" -> 3:16, "1195" -> 119:5 (first valid split wins)
  function splitRunTogether(bk, n) {
    const s = String(n);
    for (const vd of [2, 1, 3]) {
      if (s.length <= vd) continue;
      const vs = s.slice(-vd);
      if (vs[0] === '0') continue;
      const chapter = parseInt(s.slice(0, -vd), 10), verse = parseInt(vs, 10);
      const ch = bk.chapters[chapter - 1];
      if (ch && verse >= 1 && verse <= ch.length) return { chapter, verse };
    }
    return null;
  }

  function formatRef(book, chapter, verse, verseEnd) {
    // "Psalm 23" reads better than "Psalms 23" for a single psalm
    let s = (book === 18 ? 'Psalm' : BOOKS[book]) + ' ' + chapter;
    if (verse != null) s += ':' + verse + (verseEnd != null && verseEnd !== verse ? '-' + verseEnd : '');
    return s;
  }

  // True if a token could extend a reference ("to", "verse", "seventeen"...). Used to decide
  // whether a reference at the end of a partial transcript is finished being spoken.
  function isContinuationToken(t) {
    if (t == null) return true;
    return t === ':' || t === 'hundred' || RANGE_WORDS.has(t) || VERSE_WORDS.has(t) ||
      CHAPTER_WORDS.has(t) || parseNumber([t], 0, true) != null;
  }

  return { BOOKS, findReferences, formatRef, tokenize, parseNumber, isContinuationToken, setLocalBookNames, setProfileAliases };
});
