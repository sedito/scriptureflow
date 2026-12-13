// Downloads the offline assets ScriptureFlow needs at build time:
//   resources/bible/kjv.json                         (King James Version, public domain)
//   resources/bible/{bsb,web,asv,ylt}.json           (Berean Standard Bible CC0, World English Bible,
//                                                     American Standard Version, Young's Literal: public domain)
//   resources/models/vosk-model-small-en-us.tar.gz   (Vosk English speech model, Apache 2.0)
//   resources/whisper/*, resources/models/ggml-base.en.bin (whisper.cpp + Whisper base.en, MIT)
//   resources/ffmpeg/ffmpeg.exe                       (FFmpeg essentials build by Gyan Doshi, GPLv3; recording)
//   src/vendor/pdfjs/*                                (pdf.js from the pdfjs-dist dev dependency, Apache 2.0; PDF import)
// Run once with:  npm run setup-assets
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const BIBLE_OUT = path.join(ROOT, 'resources', 'bible', 'kjv.json');
const MODEL_OUT = path.join(ROOT, 'resources', 'models', 'vosk-model-small-en-us.tar.gz');

const WHISPER_DIR = path.join(ROOT, 'resources', 'whisper');
const WHISPER_MODEL_OUT = path.join(ROOT, 'resources', 'models', 'ggml-base.en.bin');
// whisper.cpp (MIT): official Windows x64 CPU build and the English base model
const WHISPER_ZIP_URL = 'https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.4/whisper-bin-x64.zip';
const WHISPER_MODEL_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin';
// FFmpeg for the recording module (GPLv3 build with libx264, NVENC, QSV, AMF and LAME)
const FFMPEG_ZIP_URL = 'https://github.com/GyanD/codexffmpeg/releases/download/8.0/ffmpeg-8.0-essentials_build.zip';
const FFMPEG_DIR = path.join(ROOT, 'resources', 'ffmpeg');
const WHISPER_FILES = ['whisper-server.exe', 'whisper.dll', 'ggml.dll', 'ggml-base.dll', 'ggml-cpu.dll'];

// Further public-domain translations, converted with the same importer users get for their own files.
const EXTRA_BIBLES = [
  { abbrev: 'BSB', name: 'Berean Standard Bible', url: 'https://raw.githubusercontent.com/scrollmapper/bible_databases/master/formats/json/BSB.json', file: 'BSB.json' },
  { abbrev: 'WEB', name: 'World English Bible', url: 'https://ebible.org/Scriptures/engwebp_vpl.zip', zip: 'engwebp_vpl.txt' },
  { abbrev: 'ASV', name: 'American Standard Version', url: 'https://raw.githubusercontent.com/scrollmapper/bible_databases/master/formats/json/ASV.json', file: 'ASV.json' },
  { abbrev: 'YLT', name: "Young's Literal Translation", url: 'https://raw.githubusercontent.com/scrollmapper/bible_databases/master/formats/json/YLT.json', file: 'YLT.json' }
];

const KJV_URL = 'https://raw.githubusercontent.com/thiagobodruk/bible/master/json/en_kjv.json';
const MODEL_URL = 'https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-en-us-0.15.tar.gz';

const BOOK_NAMES = [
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

async function download(url) {
  console.log('Downloading ' + url);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

async function setupBible() {
  if (fs.existsSync(BIBLE_OUT)) return console.log('Bible already present: ' + BIBLE_OUT);
  let text = (await download(KJV_URL)).toString('utf8').replace(/^﻿/, '');
  const src = JSON.parse(text);
  if (src.length !== 66) throw new Error('Expected 66 books, got ' + src.length);
  const books = src.map((b, i) => ({
    name: BOOK_NAMES[i],
    chapters: b.chapters.map(ch => ch.map(v =>
      // The source marks translator-supplied words with {braces}; show them as plain text.
      v.replace(/[{}]/g, '').replace(/\s+/g, ' ').trim()))
  }));
  fs.mkdirSync(path.dirname(BIBLE_OUT), { recursive: true });
  fs.writeFileSync(BIBLE_OUT, JSON.stringify({ translation: 'KJV', name: 'King James Version', books }));
  const verses = books.reduce((n, b) => n + b.chapters.reduce((m, c) => m + c.length, 0), 0);
  console.log(`Bible written: ${books.length} books, ${verses} verses`);
}

async function setupModel() {
  if (fs.existsSync(MODEL_OUT)) return console.log('Speech model already present: ' + MODEL_OUT);
  const buf = await download(MODEL_URL);
  fs.mkdirSync(path.dirname(MODEL_OUT), { recursive: true });
  fs.writeFileSync(MODEL_OUT, buf);
  console.log(`Speech model written (${(buf.length / 1048576).toFixed(1)} MB)`);
}

async function setupWhisper() {
  // scripts/build-whisper-vulkan.cmd writes a better processor engine here (processor variants
  // instead of one ggml-cpu.dll, so it also runs without AVX2): never overwrite that one
  const ownBuild = fs.existsSync(WHISPER_DIR) && fs.readdirSync(WHISPER_DIR).some(f => /^ggml-cpu-.+\.dll$/.test(f)) &&
    fs.existsSync(path.join(WHISPER_DIR, 'whisper-server.exe'));
  const have = ownBuild || WHISPER_FILES.every(f => fs.existsSync(path.join(WHISPER_DIR, f)));
  if (have) console.log('Whisper engine already present: ' + WHISPER_DIR);
  else {
    const { execFileSync } = require('child_process');
    const os = require('os');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lw-whisper-'));
    const zip = path.join(tmp, 'whisper.zip');
    fs.writeFileSync(zip, await download(WHISPER_ZIP_URL));
    execFileSync('powershell', ['-NoProfile', '-Command', `Expand-Archive -Force -LiteralPath '${zip}' -DestinationPath '${tmp}'`]);
    const find = (dir, name) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { const r = find(p, name); if (r) return r; } else if (e.name === name) return p;
      }
      return null;
    };
    fs.mkdirSync(WHISPER_DIR, { recursive: true });
    for (const f of WHISPER_FILES) {
      const src = find(tmp, f);
      if (!src) throw new Error('Missing ' + f + ' in whisper.cpp download');
      fs.copyFileSync(src, path.join(WHISPER_DIR, f));
    }
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log('Whisper engine written to ' + WHISPER_DIR);
  }
  if (fs.existsSync(WHISPER_MODEL_OUT)) return console.log('Whisper model already present: ' + WHISPER_MODEL_OUT);
  const buf = await download(WHISPER_MODEL_URL);
  fs.mkdirSync(path.dirname(WHISPER_MODEL_OUT), { recursive: true });
  fs.writeFileSync(WHISPER_MODEL_OUT, buf);
  console.log(`Whisper model written (${(buf.length / 1048576).toFixed(1)} MB)`);
}

async function setupFfmpeg() {
  const exe = path.join(FFMPEG_DIR, 'ffmpeg.exe');
  if (fs.existsSync(exe)) return console.log('FFmpeg already present: ' + exe);
  const { execFileSync } = require('child_process');
  const os = require('os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lw-ffmpeg-'));
  const zip = path.join(tmp, 'ffmpeg.zip');
  fs.writeFileSync(zip, await download(FFMPEG_ZIP_URL));
  execFileSync('powershell', ['-NoProfile', '-Command', `Expand-Archive -Force -LiteralPath '${zip}' -DestinationPath '${tmp}'`]);
  const find = (dir, name) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { const r = find(p, name); if (r) return r; } else if (e.name === name) return p;
    }
    return null;
  };
  const src = find(tmp, 'ffmpeg.exe');
  if (!src) throw new Error('ffmpeg.exe missing from the FFmpeg download');
  fs.mkdirSync(FFMPEG_DIR, { recursive: true });
  fs.copyFileSync(src, exe);
  const lic = find(tmp, 'LICENSE') || find(tmp, 'LICENSE.txt');
  if (lic) fs.copyFileSync(lic, path.join(FFMPEG_DIR, 'LICENSE.txt'));
  fs.writeFileSync(path.join(FFMPEG_DIR, 'README.txt'),
    'FFmpeg essentials build by Gyan Doshi (https://www.gyan.dev/ffmpeg/builds/), licensed under the GNU GPL v3.\n' +
    'Downloaded from ' + FFMPEG_ZIP_URL + '\nSource code: https://ffmpeg.org/download.html\n' +
    'ScriptureFlow runs it as a separate program to record video and audio.\n');
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('FFmpeg written to ' + FFMPEG_DIR);
}

async function setupExtraBibles() {
  const { parseBibleFile } = require('../src/main/bibleimport');
  const { execFileSync } = require('child_process');
  const os = require('os');
  for (const v of EXTRA_BIBLES) {
    const out = path.join(ROOT, 'resources', 'bible', v.abbrev.toLowerCase() + '.json');
    if (fs.existsSync(out)) { console.log(v.abbrev + ' already present'); continue; }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lw-bible-'));
    let src;
    if (v.zip) {
      const zip = path.join(tmp, 'b.zip');
      fs.writeFileSync(zip, await download(v.url));
      execFileSync('powershell', ['-NoProfile', '-Command', `Expand-Archive -Force -LiteralPath '${zip}' -DestinationPath '${tmp}'`]);
      src = path.join(tmp, v.zip);
    } else {
      src = path.join(tmp, v.file);
      fs.writeFileSync(src, await download(v.url));
    }
    const r = parseBibleFile(src);
    if (r.booksPresent !== 66) throw new Error(`${v.abbrev}: expected 66 books, got ${r.booksPresent}`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify({ translation: v.abbrev, name: v.name, books: r.books.map(b => ({ name: b.name, chapters: b.chapters })) }));
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log(`${v.abbrev} written: ${r.verses} verses`);
  }
}

// pdf.js for PowerPoint/PDF import: copied from node_modules so the app ships only the two files it uses
function setupPdfJs() {
  const from = path.join(ROOT, 'node_modules', 'pdfjs-dist', 'legacy', 'build');
  const to = path.join(ROOT, 'src', 'vendor', 'pdfjs');
  if (!fs.existsSync(from)) { console.log('pdf.js: pdfjs-dist not installed (npm install), keeping src/vendor/pdfjs'); return; }
  fs.mkdirSync(to, { recursive: true });
  for (const f of ['pdf.min.mjs', 'pdf.worker.min.mjs']) fs.copyFileSync(path.join(from, f), path.join(to, f));
  const lic = path.join(ROOT, 'node_modules', 'pdfjs-dist', 'LICENSE');
  if (fs.existsSync(lic)) fs.copyFileSync(lic, path.join(to, 'LICENSE'));
  console.log('pdf.js: copied to src/vendor/pdfjs');
}

setupPdfJs();
Promise.all([setupBible().then(setupExtraBibles), setupModel(), setupWhisper(), setupFfmpeg()]).catch(err => {
  console.error(err);
  process.exit(1);
});
