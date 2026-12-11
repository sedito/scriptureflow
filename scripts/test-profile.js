// Tests for speaker profiles: the ASR normaliser, profile book aliases, chapter-only arming, the
// continuation state machine and the formula blacklist. Also a data-driven regression over real
// Bishop captions from bishop_data/all_references.csv (rows NOT in the eval set). Run: npm test
const path = require('path');
const fs = require('fs');
const P = require('../src/shared/refparser.js');
const Profiles = require('../src/main/profile.js');

const ROOT = path.join(__dirname, '..');
const biblePath = path.join(ROOT, 'resources', 'bible', 'kjv.json');
const bible = fs.existsSync(biblePath) ? JSON.parse(fs.readFileSync(biblePath, 'utf8')) : null;

let pass = 0, fail = 0;
function ok(name, cond) { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`); }
function eq(name, got, want) { ok(`${name} -> ${JSON.stringify(got)}${got === want || JSON.stringify(got) === JSON.stringify(want) ? '' : ' expected ' + JSON.stringify(want)}`, JSON.stringify(got) === JSON.stringify(want)); }

const profile = Profiles.load(Profiles.profilesDir(null), 'bishop_simeon');
if (!profile) { console.error('bishop_simeon profile not found'); process.exit(1); }

// ---------------------------------------------------------------- normaliser
const n = profile.normalise;
eq('normalise: drop "um" between book and number', n('In the book of Exodus um chapter 23 verse 20'), 'In the book of Exodus chapter 23 verse 20');
eq('normalise: glued verse token', n('the book of Revelations 12 verse11'), 'the book of Revelations 12 verse 11');
eq('normalise: glued "vers1"', n('read vers1 and ver2'), 'read verse 1 and verse 2');
eq('normalise: glued chapter', n('Psalm chapter3 verse 5'), 'Psalm chapter 3 verse 5');
eq('normalise: strip >> and brackets', n('>> Amen. [Music] from verse 16'), 'Amen. from verse 16');
eq('normalise: backchannel removed', n('uh-huh go to mhm verse five'), 'go to verse five');

// ---------------------------------------------------------------- profile aliases (fed to the parser)
P.setProfileAliases(profile.aliases);
const S = { bible, speech: true };
eq('alias: "philippines" -> Philippians', P.findReferences('philippines four thirteen', S).map(r => r.label), ['Philippians 4:13']);
eq('alias: "second king" singular', P.findReferences('second king four verse eight', S).map(r => r.label), ['2 Kings 4:8']);

// ---------------------------------------------------------------- chapter-only arming
eq('chapter-only rejected when not armed', P.findReferences('in the book of genesis fifteen', S).map(r => r.label), []);
eq('chapter-only accepted when armed', P.findReferences('in the book of genesis fifteen', Object.assign({ chapterOnlyOk: true }, S)).map(r => r.label), ['Genesis 15']);
ok('armed chapter-only sets chapterOnly flag', P.findReferences('book of ezekiel thirty seven', Object.assign({ chapterOnlyOk: true }, S))[0].chapterOnly === true);
// ambiguous books still need the explicit word unless armed
eq('ambiguous "mark two" rejected unarmed', P.findReferences('mark two', S).map(r => r.label), []);

// ---------------------------------------------------------------- continuation state machine
const ctx = { book: 47, chapter: 5 };   // Galatians 5 (26 verses) — the real "Galatians 5 from verse 16 to 22"
eq('continuation: "from verse 16 to 22"', P.findReferences('okay from verse 16 to 22', Object.assign({ context: ctx }, S)).map(r => r.label), ['Galatians 5:16-22']);
eq('continuation: bare "verse 11"', P.findReferences('it reads verse 11', Object.assign({ context: ctx }, S)).map(r => r.label), ['Galatians 5:11']);
ok('continuation marks fromContext', P.findReferences('verse 11', Object.assign({ context: ctx }, S))[0].fromContext === true);

// ---------------------------------------------------------------- formula blacklist
ok('blacklist verse Acts 2:38', profile.blacklist.isFormulaVerse('Acts 2:38'));
ok('blacklist verse not Luke 1:45', !profile.blacklist.isFormulaVerse('Luke 1:45'));
ok('blacklist phrase matched', profile.blacklist.matchesFormula('we come in the name of Jesus Christ of Nazareth tonight'));
ok('blacklist phrase not a reading', !profile.blacklist.matchesFormula('the bible says in the book of John'));

// ---------------------------------------------------------------- priors
ok('prior Luke 1:45 is high', profile.priors.priorOf('Luke 1:45') >= 0.9);
ok('prior unknown verse is 0', profile.priors.priorOf('Obadiah 1:1') === 0);
ok('topVerses returns ranked list', profile.priors.topVerses(5).length === 5 && profile.priors.topVerses(5)[0].label === 'Luke 1:45');

// ---------------------------------------------------------------- whisper prompt budget
const wp = profile.buildWhisperPrompt({ rolling: 'word '.repeat(200), lastRef: 'Psalms 91:1', budget: 220 });
ok('whisper prompt within budget', profile.approxTokens(wp) <= 220);
ok('whisper prompt keeps the base + reference', wp.includes('Bishop Joshua Simeon') && wp.includes('Psalms 91:1'));

// ---------------------------------------------------------------- data-driven: real captions (non-eval rows)
function parseCsvLine(line) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur); return out;
}
const csvPath = path.join(ROOT, 'bishop_data', 'all_references.csv');
if (fs.existsSync(csvPath) && bible) {
  const lines = fs.readFileSync(csvPath, 'utf8').split(/\r?\n/).filter(Boolean);
  const header = parseCsvLine(lines[0]);
  const col = Object.fromEntries(header.map((h, i) => [h, i]));
  const bookIdx = name => P.BOOKS.indexOf(name);
  let total = 0, good = 0; const misses = [];
  for (let i = 1; i < lines.length && total < 200; i++) {
    const f = parseCsvLine(lines[i]);
    if (f[col.in_eval_set] === 'True') continue;                 // never test on eval rows
    const asCap = f[col.as_captioned] || '';
    const book = f[col.book], chapter = +f[col.chapter], vs = f[col.verse_start] ? +f[col.verse_start] : null;
    // standalone-parseable rows only: skip bare continuations ("verse 11", "from verse ...")
    if (!/[a-z]{3,}/i.test(asCap) || /^\s*(verse|verses|from|chapter|next|go to|look at)\b/i.test(asCap)) continue;
    if (bookIdx(book) < 0) continue;
    total++;
    const refs = P.findReferences(profile.normalise(asCap), { bible, speech: true, chapterOnlyOk: true });
    const want = { book: bookIdx(book), chapter, verse: vs };
    const hit = refs.some(r => r.book === want.book && r.chapter === want.chapter && (vs == null || r.verse === vs || (r.verse != null && r.verseEnd != null && vs >= r.verse && vs <= r.verseEnd)));
    if (hit) good++; else if (misses.length < 12) misses.push(`${asCap}  => want ${book} ${chapter}${vs ? ':' + vs : ''}, got ${JSON.stringify(refs.map(r => r.label))}`);
  }
  const acc = total ? good / total : 0;
  console.log(`\nall_references.csv (non-eval): ${good}/${total} parsed correctly = ${(100 * acc).toFixed(1)}%`);
  if (misses.length) console.log('  sample misses:\n   - ' + misses.join('\n   - '));
  ok(`CSV regression accuracy >= 90% (got ${(100 * acc).toFixed(1)}%)`, acc >= 0.90);
} else {
  console.log('(all_references.csv or kjv.json missing - skipping data-driven table)');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
