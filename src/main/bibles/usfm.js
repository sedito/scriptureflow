// USFM -> ScriptureFlow Bible ({translation, name, books: [{name, chapters: [[text]]}]}), plus the
// book names the Bible itself uses (\h, \toc1, \toc2, \toc3) so references spoken or typed in that
// language are recognised ("Johani 3:16", "VaRoma 8:28").
'use strict';
const { CODES, bookFromCode } = require('../../shared/bibleids');

const ENGLISH = [
  'Genesis', 'Exodus', 'Leviticus', 'Numbers', 'Deuteronomy', 'Joshua', 'Judges', 'Ruth', '1 Samuel', '2 Samuel',
  '1 Kings', '2 Kings', '1 Chronicles', '2 Chronicles', 'Ezra', 'Nehemiah', 'Esther', 'Job', 'Psalms', 'Proverbs',
  'Ecclesiastes', 'Song of Solomon', 'Isaiah', 'Jeremiah', 'Lamentations', 'Ezekiel', 'Daniel', 'Hosea', 'Joel', 'Amos',
  'Obadiah', 'Jonah', 'Micah', 'Nahum', 'Habakkuk', 'Zephaniah', 'Haggai', 'Zechariah', 'Malachi', 'Matthew', 'Mark',
  'Luke', 'John', 'Acts', 'Romans', '1 Corinthians', '2 Corinthians', 'Galatians', 'Ephesians', 'Philippians',
  'Colossians', '1 Thessalonians', '2 Thessalonians', '1 Timothy', '2 Timothy', 'Titus', 'Philemon', 'Hebrews', 'James',
  '1 Peter', '2 Peter', '1 John', '2 John', '3 John', 'Jude', 'Revelation'
];

// verse text without footnotes, cross references, Strong's numbers and character markers
function cleanVerse(t) {
  return String(t)
    .replace(/\\(f|fe|x|ef|ex)\s[\s\S]*?\\\1\*/g, ' ')            // footnotes, cross references
    .replace(/\\(fig|rq)\s[\s\S]*?\\\1\*/g, ' ')                  // figures, inline references
    .replace(/\\\+?w\s+([^|\\]*?)(\|[^\\]*?)?\\\+?w\*/g, '$1')      // \w word|strong="H123"\w*
    .replace(/\\\+?[a-z]+\d*\*/g, '')                              // closing markers (\add*, \nd*, \wj*)
    .replace(/\\\+?[a-z]+\d*\s?/g, '')                             // opening / paragraph markers
    .replace(/[¶\u200b]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?»”’)])/g, '$1')
    .trim();
}

// one USFM book file -> {book, names, chapters}
function parseBook(text) {
  text = String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const id = /\\id\s+([1-3A-Z]{3})/.exec(text);
  const book = id ? bookFromCode(id[1]) : -1;
  if (book < 0) return null;
  const names = [];
  for (const m of text.matchAll(/^\\(h|toc1|toc2|toc3)\s+(.+)$/gm)) {
    const n = m[2].replace(/\\[a-z0-9]+\*?/g, '').trim();
    if (n && !names.includes(n)) names.push(n);
  }
  const chapters = [];
  let chapter = 0, verse = 0, buf = '';
  const flush = () => {
    if (chapter > 0 && verse > 0) {
      const t = cleanVerse(buf);
      if (t) {
        const ch = chapters[chapter - 1] || (chapters[chapter - 1] = []);
        while (ch.length < verse) ch.push('');
        ch[verse - 1] = ch[verse - 1] ? ch[verse - 1] + ' ' + t : t;
      }
    }
    buf = '';
  };
  // section headings, titles and other non-verse paragraphs are not verse text
  const SKIP = /^\\(s\d?|ms\d?|mr|r|d|sp|mt\d?|mte\d?|toc\d|h|id|ide|rem|sts|is\d?|ip|io\d?|iot|imt\d?|cl|cd|qa)\b/;
  for (const raw of text.split('\n')) {
    let line = raw.trim();
    if (!line) continue;
    const c = /^\\c\s+(\d+)/.exec(line);
    if (c) { flush(); chapter = +c[1]; verse = 0; continue; }
    if (SKIP.test(line)) continue;
    // a line may hold several verses: split on \v markers
    const parts = line.split(/(?=\\v\s+\d)/);
    for (const part of parts) {
      const v = /^\\v\s+(\d+)(?:[-‐]\d+)?\s*/.exec(part);
      if (v) { flush(); verse = +v[1]; buf = part.slice(v[0].length); }
      else buf += ' ' + part;
    }
  }
  flush();
  for (let i = 0; i < chapters.length; i++) if (!chapters[i]) chapters[i] = [];
  return { book, names, chapters };
}

// files: [{name, text}] (the .usfm/.sfm files of a Bible) -> Bible
function convertUsfm(files, meta) {
  const books = ENGLISH.map(name => ({ name, chapters: [] }));
  const bookNames = ENGLISH.map(() => []);
  let verses = 0;
  for (const f of files) {
    const b = parseBook(f.text);
    if (!b) continue;
    books[b.book].chapters = b.chapters;
    bookNames[b.book] = b.names;
    b.chapters.forEach(ch => ch.forEach(t => { if (t) verses++; }));
  }
  const present = books.filter(b => b.chapters.length).length;
  if (!present || verses < 20) throw new Error('No Bible verses found in the USFM files');
  return {
    translation: String(meta.abbrev || '').toUpperCase(), name: meta.name || meta.abbrev || 'Bible',
    books, bookNames, verses, booksPresent: present
  };
}

// Compare chapter and verse counts with the KJV's (versification differences are normal: a few
// verses may be numbered differently, missing books are not).
function verifyStructure(bible, kjv) {
  let missingVerses = 0, extraVerses = 0;
  const missingBooks = [], details = [];
  bible.books.forEach((b, i) => {
    const k = kjv.books[i];
    if (!b.chapters.length) { missingBooks.push(ENGLISH[i]); return; }
    k.chapters.forEach((kch, c) => {
      const ch = b.chapters[c] || [];
      const have = ch.filter(Boolean).length;
      if (have < kch.length) { missingVerses += kch.length - have; if (details.length < 20) details.push(`${CODES[i]} ${c + 1}: ${have}/${kch.length}`); }
      if (ch.length > kch.length) extraVerses += ch.length - kch.length;
    });
    if (b.chapters.length > k.chapters.length) extraVerses += b.chapters.slice(k.chapters.length).reduce((n, ch) => n + ch.length, 0);
  });
  return { missingBooks, missingVerses, extraVerses, details, ok: !missingBooks.length && missingVerses < 50 };
}

module.exports = { parseBook, convertUsfm, cleanVerse, verifyStructure, ENGLISH };
