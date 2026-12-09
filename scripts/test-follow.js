// Tests for follow mode (src/shared/follow.js): voice commands, chapter wrap, read-along and quote search.
// Run with: node scripts/test-follow.js
const path = require('path');
const fs = require('fs');
const F = require('../src/shared/follow.js');
const R = require('../src/shared/refparser.js');

const bible = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'resources', 'bible', 'kjv.json'), 'utf8'));
let pass = 0, fail = 0;
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`}`);
}
const label = p => p ? R.formatRef(p.book, p.chapter, p.verse) : null;
const kjv = (b, c, v) => bible.books[b].chapters[c - 1][v - 1];

// ---- commands
const cmd = t => F.parseCommand(t);
check('next verse', cmd('Next verse please'), { type: 'next' });
check('following verse', cmd('and the following verse says'), { type: 'next' });
check('read on', cmd('Read on.'), { type: 'next' });
check('continue alone', cmd('Continue.'), { type: 'next' });
check('continue in sentence is not a command', cmd('let us continue to pray for our nation'), null);
check('previous verse', cmd('look at the previous verse'), { type: 'prev' });
check('go back alone', cmd('Go back.'), { type: 'prev' });
check('go back in sentence is not a command', cmd('they wanted to go back to Egypt'), null);
check('skip to verse N', cmd('skip to verse twenty one'), { type: 'verse', n: 21 });
check('verse number N', cmd("let's go to verse number five"), { type: 'verse', n: 5 });
check('verse digits', cmd('verse 18'), { type: 'verse', n: 18 });
check('chapter+verse is a reference, not a command', cmd('chapter 3 verse 16'), null);
check('next chapter', cmd('next chapter'), { type: 'nextChapter' });
check('plain sentence', cmd('God is good all the time'), null);

// ---- stepping and wrapping
const step = (p, c) => label(F.step(bible, p, c));
check('John 3:16 +1', step({ book: 42, chapter: 3, verse: 16 }, { type: 'next' }), 'John 3:17');
check('John 3:36 +1 wraps to 4:1', step({ book: 42, chapter: 3, verse: 36 }, { type: 'next' }), 'John 4:1');
check('John 4:1 -1 wraps to 3:36', step({ book: 42, chapter: 4, verse: 1 }, { type: 'prev' }), 'John 3:36');
check('Malachi 4:6 +1 wraps to Matthew 1:1', step({ book: 38, chapter: 4, verse: 6 }, { type: 'next' }), 'Matthew 1:1');
check('Matthew 1:1 -1 wraps to Malachi 4:6', step({ book: 39, chapter: 1, verse: 1 }, { type: 'prev' }), 'Malachi 4:6');
check('verse N in chapter', step({ book: 42, chapter: 3, verse: 16 }, { type: 'verse', n: 3 }), 'John 3:3');
check('verse N beyond chapter', step({ book: 42, chapter: 3, verse: 16 }, { type: 'verse', n: 40 }), null);
check('next chapter', step({ book: 42, chapter: 3, verse: 16 }, { type: 'nextChapter' }), 'John 4:1');
check('Revelation 22:21 +1 has nowhere to go', step({ book: 65, chapter: 22, verse: 21 }, { type: 'next' }), null);

// ---- read-along: preacher reads John 3:16 then starts 3:17 (in a modern paraphrase-ish accent transcript)
const spoken = F.words('For God so loved the world that he gave his only begotten son that whosoever believeth in him should not perish but have everlasting life. For God sent not his son into the world to condemn the world');
const s16 = F.readAlongScore(spoken, kjv(42, 3, 16)), s17 = F.readAlongScore(spoken, kjv(42, 3, 17));
check('read-along: 3:17 beats 3:16 once its words are read', s17 >= 0.6 && s17 > s16, true);
const early = F.words('For God so loved the world that he gave his only begotten son that whosoever believeth in him');
check('read-along: still on 3:16 mid-verse', F.readAlongScore(early, kjv(42, 3, 17)) < 0.6 && F.readAlongScore(early, kjv(42, 3, 16)) >= 0.6, true);
const modern = F.words('for God did not send his son into the world to condemn the world');
check('read-along: modern wording of 3:17 still matches KJV', F.readAlongScore(modern, kjv(42, 3, 17)) >= 0.6, true);
check('read-along: commentary does not match', F.readAlongScore(F.words('so church I want you to understand that the love of God is real today'), kjv(42, 3, 17)) < 0.6, true);
check('thee/thou spelling', F.readAlongScore(F.words('the Lord bless you and keep you'), kjv(3, 6, 24)) >= 0.6, true);

// ---- quote search
console.time('index');
const idx = new F.QuoteIndex(bible);
console.timeEnd('index');
const top = t => { const r = idx.search(t, 1)[0]; return r ? label(r) : null; };
check('quote: Philippians 4:13', top('I can do all things through Christ which strengtheneth me'), 'Philippians 4:13');
check('quote: modern Philippians 4:13', top('I can do all things through Christ who gives me strength'), 'Philippians 4:13');
check('quote: Jeremiah 29:11', top('for I know the thoughts that I think toward you saith the Lord thoughts of peace'), 'Jeremiah 29:11');
check('quote: Psalm 23:1', top('the Lord is my shepherd I shall not want'), 'Psalm 23:1');
check('quote: Romans 8:28', top('and we know that all things work together for good to them that love God'), 'Romans 8:28');
check('quote: Proverbs 3:5 inside commentary', top('my brother trust in the Lord with all thine heart and lean not unto thine own understanding amen'), 'Proverbs 3:5');
check('quote: ordinary sentence finds nothing strong', (idx.search('please turn off your phones and greet your neighbour this morning', 1)[0] || { score: 0 }).score < 0.75, true);
console.time('search');
for (let i = 0; i < 50; i++) idx.search('the Lord is my shepherd I shall not want he maketh me to lie down');
console.timeEnd('search');

// ---- Bible version by voice
const BIBLES = [{ abbrev: 'KJV', name: 'King James Version' }, { abbrev: 'WEB', name: 'World English Bible' }, { abbrev: 'BSB', name: 'Berean Standard Bible' },
  { abbrev: 'ASV', name: 'American Standard Version' }, { abbrev: 'YLT', name: "Young's Literal Translation" }, { abbrev: 'NIV84', name: 'New International Version 1984' }];
const ver = t => { const v = F.parseVersion(t, BIBLES); return v ? v.abbrev + (v.installed ? '' : '?') : null; };
check('version: switch to the NIV (installed as NIV84)', ver('Switch to the NIV'), 'NIV84');
check('version: spelled letters', ver('switch to N.I.V. please'), 'NIV84');
check('version: spoken letters', ver('change it to n i v'), 'NIV84');
check('version: King James', ver('read it in the King James'), 'KJV');
check('version: K-J-V', ver('Show it in the K-J-V'), 'KJV');
check('version: New King James is not King James', ver('John 3:16 from the New King James Version'), 'NKJV?');
check('version: with a reference, not installed', ver('John 3:16 in the ESV'), 'ESV?');
check('version: full name', ver('I want the new international version'), 'NIV84');
check('version: World English Bible', ver('read it in the World English Bible'), 'WEB');
check("version: Young's Literal", ver("in Young's Literal"), 'YLT');
check('version: Amplified after read', ver('let us read from the amplified'), 'AMP?');
check('version: the message of the cross is not a version', ver('the message of the cross'), null);
check('version: a great message', ver('that was a great message'), null);
check('version: Message translation', ver('go to the message translation'), 'MSG?');
check("version: read God's word is not a version", ver("let us read God's word"), null);
check('version: a list is ignored', ver('the KJV and the NIV both say'), null);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
