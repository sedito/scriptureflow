// Tests for the scripture reference parser. Run: npm test
const path = require('path');
const fs = require('fs');
const P = require('../src/shared/refparser.js');

const biblePath = path.join(__dirname, '..', 'resources', 'bible', 'kjv.json');
const bible = fs.existsSync(biblePath) ? JSON.parse(fs.readFileSync(biblePath, 'utf8')) : null;
if (!bible) console.warn('(kjv.json missing - validation tests use no Bible data)');

let pass = 0, fail = 0;
function check(input, expected, opts) {
  const refs = P.findReferences(input, Object.assign({ bible }, opts || {}));
  const got = refs.map(r => r.label);
  const ok = JSON.stringify(got) === JSON.stringify(expected);
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${JSON.stringify(input)} -> ${JSON.stringify(got)}${ok ? '' : '  expected ' + JSON.stringify(expected)}`);
}
const S = { speech: true };

// --- spoken forms (as Vosk transcribes them) ---
check('john three sixteen', ['John 3:16'], S);
check('john chapter three verse sixteen', ['John 3:16'], S);
check('first corinthians thirteen four to seven', ['1 Corinthians 13:4-7'], S);
check('turn with me to first corinthians chapter thirteen verses four through seven', ['1 Corinthians 13:4-7'], S);
check('romans eight twenty eight', ['Romans 8:28'], S);
check('psalm twenty three', ['Psalm 23'], S);
check('psalms one hundred and nineteen verse one hundred and five', ['Psalm 119:105'], S);
check('psalm one nineteen', ['Psalm 119'], S);
check('second timothy three sixteen and seventeen', ['2 Timothy 3:16-17'], S);
check('the book of acts chapter two verse thirty eight', ['Acts 2:38'], S);
check('genesis chapter one', ['Genesis 1'], S);
check('revelations twenty one four', ['Revelation 21:4'], S);
check('jude verse twenty four', ['Jude 1:24'], S);
check('philippians four thirteen and romans eight twenty eight', ['Philippians 4:13', 'Romans 8:28'], S);
check('john chapter three verse to', ['John 3:2'], S);
check('first john one nine', ['1 John 1:9'], S);
check('isaiah fifty three five', ['Isaiah 53:5'], S);
check('hebrews eleven verse one', ['Hebrews 11:1'], S);
check('ephesians two eight to nine', ['Ephesians 2:8-9'], S);
check('second chronicles seven fourteen', ['2 Chronicles 7:14'], S);
check('song of solomon two four', ['Song of Solomon 2:4'], S);

// --- real mishearings from the Vosk small model ---
check('and romans a twenty eight is a wonderful promise', ['Romans 8:28'], S);
check('look also adverse thirty one', ['Romans 8:31'], Object.assign({ context: { book: 44, chapter: 8 } }, S));
check('read versus four to six', ['John 3:4-6'], Object.assign({ context: { book: 42, chapter: 3 } }, S));
check('john to the store', [], S);
check('romans a', [], S);

// --- speech-to-text number formats and accent effects (Whisper / Nigerian English) ---
check('The Bible says in Romans 828, all things work together', ['Romans 8:28'], S);
check('Jeremiah 2911, for I know the thoughts', ['Jeremiah 29:11'], S);
check('Let us read from 1 Corinthians 13-4 to 7.', ['1 Corinthians 13:4-7'], S);
check('Please turn your Bibles to John chapter 3 verse 60.', ['John 3:16'], S);
check('Open with me to Philippians chapter 4 verse 30.', ['Philippians 4:13'], S);
check('Efficient chapter 2 verses 8 to 9.', ['Ephesians 2:8-9'], S);
check('Look at Second Timothy 3, 16 and 17.', ['2 Timothy 3:16-17'], S);
check('turn to matthew chapter six vest thirty three', ['Matthew 6:33'], S);
check('galicians five twenty two the fruit of the spirit', ['Galatians 5:22'], S);
check('Psalm 119 verse 105', ['Psalm 119:105'], S);
check('Psalm 23, the Lord is my shepherd', ['Psalm 23'], S);
check('John 3 verse 36', ['John 3:36'], S);
check('we had 828 people', [], S);
check('Ephesians chapter 2 verses 8-9.', ['Ephesians 2:8-9'], S);
check('Eph 2 vv. 8-9', ['Ephesians 2:8-9']);
check('let us also read Isaiah 4, 31, they that wait upon the Lord', ['Isaiah 40:31'], S);
check('John 3:16', ['John 3:16'], S);

// --- follow-ups using context ---
check('and look at verse seventeen', ['John 3:17'], Object.assign({ context: { book: 42, chapter: 3 } }, S));
check('verses eighteen to twenty', ['John 3:18-20'], Object.assign({ context: { book: 42, chapter: 3 } }, S));

// --- things that must NOT be detected from speech ---
check('mark two things down', [], S);
check('it is three of us', [], S);
check('i am one of them', [], S);
check('john went to the store', [], S);
check('the acts of kindness', [], S);
check('john ninety nine one', [], S); // invalid chapter
check('john three', [], S);          // too ambiguous without "chapter"

// --- typed input ---
check('John 3:16', ['John 3:16']);
check('Jn 3:16-18', ['John 3:16-18']);
check('1 Cor 13:4-7', ['1 Corinthians 13:4-7']);
check('1cor 13', ['1 Corinthians 13']);
check('Ps 23', ['Psalm 23']);
check('gen 1 1', ['Genesis 1:1']);
check('Rev 22:21', ['Revelation 22:21']);
check('II Kings 2:11', ['2 Kings 2:11']);
check('1 Sam 3:10', ['1 Samuel 3:10']);
check('John 3:99', []);
check('John 3:35-99', ['John 3:35-36']);

// speech-engine misspellings (Whisper): nearest book name, only with a chapter and verse after it
check('Provabs 3 vs 5 & 6', ['Proverbs 3:5-6'], S);
check('Philippines 4 13', ['Philippians 4:13'], S);
check('Jon 3 16', ['John 3:16'], S);
check('Deutronomy 6 5', ['Deuteronomy 6:5'], S);
check('Galations chapter five verse twenty two', ['Galatians 5:22'], S);
check('Ecclesiates 3 1', ['Ecclesiastes 3:1'], S);
check('Zachariah 4 6', ['Zechariah 4:6'], S);
check('point number 3 is 5 things', [], S);
check('my romance 3 5', [], S);
check('Deutronomy chapter 6', [], S);
check('Provabs 3 5', [], {});
check('Let us read from 1 Corinthians 13, 4-7.', ['1 Corinthians 13:4-7'], S);
check('1 Corinthians 13 4-7', ['1 Corinthians 13:4-7']);
check('Ephesians 2v8-9', ['Ephesians 2:8-9'], S);
// Deepgram's smart formatting writes numbers as digits
check('turn to John 3 16 for God so loved', ['John 3:16'], S);
check('1st Corinthians 13 4 to 7 love is patient', ['1 Corinthians 13:4-7'], S);
check('2nd Timothy 3:16-17', ['2 Timothy 3:16-17'], S);
check('First John 1 9 if we confess', ['1 John 1:9'], S);
check('Let us read from First Corinthians thirteen:four-seven', ['1 Corinthians 13:4-7'], S);
check('John three:sixteen', ['John 3:16'], S);
check('Romans eight twenty-eight', ['Romans 8:28'], S);
check('Psalm twenty-three verse one', ['Psalm 23:1'], S);
check('Romans 8 28-30', ['Romans 8:28-30']);           // typed text is never guessed

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
