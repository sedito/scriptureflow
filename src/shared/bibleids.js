/*
 * ScriptureFlow book codes: one table for USFM files, eBible.org downloads and API.Bible.
 * Index 0..65 matches RefParser.BOOKS (Genesis..Revelation).
 *
 *   CODES[i]                         -> 'GEN' ... 'REV'
 *   bookFromCode('JHN')              -> 42
 *   passageId(ref, chapterLength)    -> 'JHN.3.16-JHN.3.18' (API.Bible passage id)
 *   parseVerseId('JHN.3.16')         -> {book: 42, chapter: 3, verse: 16}
 *
 * ref: {book, chapter, verse?, verseEnd?, chapterEnd?}. A chapter on its own is 'JHN.3'; a verse
 * range is clamped to the end of the chapter when chapterLength is known.
 * Works in the browser (window.BibleIds) and in Node (module.exports).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BibleIds = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const CODES = [
    'GEN', 'EXO', 'LEV', 'NUM', 'DEU', 'JOS', 'JDG', 'RUT', '1SA', '2SA', '1KI', '2KI', '1CH', '2CH', 'EZR',
    'NEH', 'EST', 'JOB', 'PSA', 'PRO', 'ECC', 'SNG', 'ISA', 'JER', 'LAM', 'EZK', 'DAN', 'HOS', 'JOL', 'AMO',
    'OBA', 'JON', 'MIC', 'NAM', 'HAB', 'ZEP', 'HAG', 'ZEC', 'MAL', 'MAT', 'MRK', 'LUK', 'JHN', 'ACT', 'ROM', '1CO',
    '2CO', 'GAL', 'EPH', 'PHP', 'COL', '1TH', '2TH', '1TI', '2TI', 'TIT', 'PHM', 'HEB', 'JAS', '1PE', '2PE', '1JN',
    '2JN', '3JN', 'JUD', 'REV'
  ];
  const INDEX = new Map(CODES.map((c, i) => [c, i]));

  function bookFromCode(code) {
    const i = INDEX.get(String(code || '').trim().toUpperCase());
    return i === undefined ? -1 : i;
  }

  function check(ref) {
    if (!ref || !(ref.book >= 0 && ref.book <= 65) || !Number.isInteger(ref.book)) throw new Error('Unknown book');
    if (!(ref.chapter >= 1) || !Number.isInteger(ref.chapter)) throw new Error('Bad chapter');
  }

  function passageId(ref, chapterLength) {
    check(ref);
    const code = CODES[ref.book];
    const c = ref.chapter;
    if (ref.chapterEnd && ref.chapterEnd > c) {
      // across chapters: JHN.3.16-JHN.4.2 (whole chapters: JHN.3-JHN.4)
      if (!ref.verse) return `${code}.${c}-${code}.${ref.chapterEnd}`;
      return `${code}.${c}.${ref.verse}-${code}.${ref.chapterEnd}.${ref.verseEnd || 1}`;
    }
    if (!ref.verse) return `${code}.${c}`;
    if (chapterLength && ref.verse > chapterLength) throw new Error(`${code} ${c} has only ${chapterLength} verses`);
    let end = ref.verseEnd && ref.verseEnd > ref.verse ? ref.verseEnd : null;
    if (end && chapterLength && end > chapterLength) end = chapterLength;     // "John 3:16-99" stops at 3:36
    if (!end || end === ref.verse) return `${code}.${c}.${ref.verse}`;
    return `${code}.${c}.${ref.verse}-${code}.${c}.${end}`;
  }

  function parseVerseId(id) {
    const m = /^([1-3]?[A-Z]{2,3})\.(\d+)(?:\.(\d+))?$/.exec(String(id || '').trim().toUpperCase());
    if (!m) return null;
    const book = bookFromCode(m[1]);
    if (book < 0) return null;
    return { book, chapter: +m[2], verse: m[3] ? +m[3] : null };
  }

  return { CODES, bookFromCode, passageId, parseVerseId };
});
