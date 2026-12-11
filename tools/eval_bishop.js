#!/usr/bin/env node
/*
 * ScriptureFlow — Bishop detection evaluation harness.
 *
 * Measures how well the real detection code catches Bishop Simeon's spoken references, scored
 * against the 20 held-out sermons in bishop_data/eval_set.json.
 *
 * Two modes:
 *   captions (default) — replays the YouTube caption transcripts (the silver-standard truth source)
 *       through the real RefParser + the active speaker profile and its continuation state machine.
 *       Needs no download and runs in seconds. Measures reference recall / precision (parser,
 *       normaliser, aliases, continuation). It does NOT exercise Whisper, so it reports no ASR latency
 *       (the caption timestamps are also the truth, so detection offset is ~0 by construction).
 *   audio — downloads each sermon's audio with yt-dlp, decodes it with the bundled ffmpeg, and runs
 *       the real WhisperService + PhraseSegmenter + RefParser at faster-than-real-time. Measures
 *       recall, precision AND true latency. Needs yt-dlp on PATH; audio is cached, git-ignored.
 *
 * Usage:
 *   node tools/eval_bishop.js [--mode captions|audio] [--profile bishop_simeon|off]
 *        [--transcripts "D:\\01 - Services (Part 1)"] [--report bishop_data/reports/baseline.md]
 *        [--label "baseline"] [--limit N] [--window 45] [--quotes]
 *
 * Scoring: a hit is the same book and chapter (and the same verse when the truth gives one) within
 * ±window seconds of the caption timestamp. Repeats of the same reference within 90 s count once.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const RefParser = require(path.join(ROOT, 'src/shared/refparser.js'));
const LWFollow = require(path.join(ROOT, 'src/shared/follow.js'));
const Profiles = require(path.join(ROOT, 'src/main/profile.js'));

// ---------------------------------------------------------------- args
function parseArgs(argv) {
  const a = { mode: 'captions', profile: 'bishop_simeon', report: '', label: '', limit: 0, window: 45, quotes: false,
    transcripts: process.env.BISHOP_TRANSCRIPTS || 'D:\\01 - Services (Part 1)',
    cache: path.join(ROOT, 'bishop_data', 'cache') };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    switch (k) {
      case '--mode': a.mode = v; i++; break;
      case '--profile': a.profile = v; i++; break;
      case '--transcripts': a.transcripts = v; i++; break;
      case '--report': a.report = v; i++; break;
      case '--label': a.label = v; i++; break;
      case '--limit': a.limit = +v || 0; i++; break;
      case '--window': a.window = +v || 45; i++; break;
      case '--cache': a.cache = v; i++; break;
      case '--quotes': a.quotes = true; break;
      case '--help': case '-h': a.help = true; break;
    }
  }
  return a;
}

// ---------------------------------------------------------------- truth
function refToParts(refStr) {
  const r = RefParser.findReferences(String(refStr), {})[0];   // typed parse, no bible validation
  if (!r) return null;
  return { book: r.book, chapter: r.chapter, verse: r.verse, verseEnd: r.verseEnd };
}

function loadEval() {
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'bishop_data', 'eval_set.json'), 'utf8'));
  return (data.sermons || []).map(s => {
    const truth = [];
    for (const r of s.references || []) {
      const p = refToParts(r.ref);
      if (!p) continue;
      truth.push(Object.assign({ t: r.t, ref: r.ref, as_captioned: r.as_captioned, context: r.context, hit: false }, p));
    }
    return { file: s.file, type: s.service_type, url: s.youtube_url, duration: s.duration_min, truth };
  });
}

// ---------------------------------------------------------------- transcripts (captions mode)
function tsToSeconds(str) {
  const parts = String(str).split(':').map(n => parseInt(n, 10));
  if (parts.some(isNaN)) return null;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

// Parse a service .md into [{t, text}] segments.
function parseTranscript(file) {
  const txt = fs.readFileSync(file, 'utf8');
  const segs = [];
  // Minutes can exceed 99 on marathon services ("[225:15]"), and some use h:mm:ss.
  const re = /\[(\d{1,4}(?::\d{2}){1,2})\]/g;
  let m, last = null;
  const marks = [];
  while ((m = re.exec(txt))) marks.push({ sec: tsToSeconds(m[1]), idx: m.index, end: re.lastIndex });
  for (let i = 0; i < marks.length; i++) {
    const body = txt.slice(marks[i].end, i + 1 < marks.length ? marks[i + 1].idx : txt.length).replace(/\s+/g, ' ').trim();
    if (body) segs.push({ t: marks[i].sec, text: body });
  }
  return segs;
}

function findTranscript(dir, evalFile) {
  const direct = path.join(dir, evalFile);
  if (fs.existsSync(direct)) return direct;
  // match on the numeric prefix (001..) if the exact name differs
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => f.endsWith('.md')); } catch { return null; }
  const prefix = (evalFile.match(/^\d+/) || [])[0];
  const hit = files.find(f => f === evalFile) || (prefix && files.find(f => f.startsWith(prefix + '-')));
  return hit ? path.join(dir, hit) : null;
}

// ---------------------------------------------------------------- the detector (text pieces -> detections)
// Mirrors the renderer's reference path: normalise (profile) -> RefParser with a rolling 3-minute
// context -> optional quote search. Produces [{book,chapter,verse,verseEnd,t,label,kind,heard}].
function makeDetector(profile, opts) {
  opts = opts || {};
  const CONTEXT_MS = 3 * 60 * 1000;
  let context = null;              // {book, chapter, tms}
  let armed = 0;                   // clock(ms) until which an intro has us "armed"
  const out = [];
  let quoteIndex = null;
  if (opts.quotes && opts.bible) {
    quoteIndex = new LWFollow.QuoteIndex(opts.bible);
  }
  const seenRecently = new Map();  // label -> last clock ms (90 s dedupe)

  function push(det, clockMs) {
    const key = `${det.book}|${det.chapter}|${det.verse == null ? '' : det.verse}`;
    const prev = seenRecently.get(key);
    if (prev != null && clockMs - prev < 90000) { seenRecently.set(key, clockMs); return; }
    seenRecently.set(key, clockMs);
    out.push(det);
  }

  function feed(text, clockMs) {
    const clean = profile ? profile.normalise(text) : text;
    if (profile && profile.hasReferenceIntro(clean)) armed = clockMs + 10000;
    const chapterOnlyOk = armed > clockMs;      // a scripture lead-in is active
    const ctx = context && clockMs - context.tms < CONTEXT_MS ? { book: context.book, chapter: context.chapter } : null;
    const refs = RefParser.findReferences(clean, { bible: opts.bible, speech: true, context: ctx, chapterOnlyOk });
    for (const r of refs) {
      const kind = r.chapterOnly ? 'chapter' : r.fromContext ? 'command' : 'ref';
      push({ book: r.book, chapter: r.chapter, verse: r.verse, verseEnd: r.verseEnd, t: clockMs / 1000,
        label: r.label, kind, heard: clean }, clockMs);
      context = { book: r.book, chapter: r.chapter, tms: clockMs };
    }
    // quote matching (suggestions) — optional, scored separately
    if (quoteIndex && LWFollow.words(clean).length >= 6) {
      if (!(profile && profile.blacklist.matchesFormula(clean))) {
        const hits = quoteIndex.search(clean, 3);
        for (let h of hits) {
          let score = h.score;
          if (profile) {
            const label = RefParser.formatRef(h.book, h.chapter, h.verse);
            if (profile.blacklist.isFormulaVerse(label)) continue;        // never from text alone
            score = score * (1 + 0.5 * profile.priors.priorOf(label));    // prior re-rank only
          }
          if (score >= 0.75) {
            push({ book: h.book, chapter: h.chapter, verse: h.verse, verseEnd: null, t: clockMs / 1000,
              label: RefParser.formatRef(h.book, h.chapter, h.verse), kind: 'quote', heard: clean }, clockMs);
            break;
          }
        }
      }
    }
  }
  return { feed, detections: out };
}

// ---------------------------------------------------------------- scoring
function withinVerse(det, truth) {
  if (det.book !== truth.book || det.chapter !== truth.chapter) return false;
  if (truth.verse == null || det.verse == null) return true;              // chapter-only on either side
  if (det.verse === truth.verse) return true;
  const de = det.verseEnd || det.verse, te = truth.verseEnd || truth.verse;
  return det.verse <= te && de >= truth.verse;                            // overlapping ranges
}

function score(truth, detections, windowSec, kinds) {
  const dets = detections.filter(d => kinds.has(d.kind));
  for (const t of truth) t.hit = false;
  // recall: each truth hit by any detection in window
  for (const t of truth) {
    for (const d of dets) {
      if (Math.abs(d.t - t.t) <= windowSec && withinVerse(d, t)) { t.hit = true; break; }
    }
  }
  // precision: each detection that matches any truth
  const fp = [];
  let tp = 0;
  for (const d of dets) {
    const ok = truth.some(t => Math.abs(d.t - t.t) <= windowSec && withinVerse(d, t));
    if (ok) tp++; else fp.push(d);
  }
  const hit = truth.filter(t => t.hit).length;
  return { truth: truth.length, hit, dets: dets.length, tp, fp,
    recall: truth.length ? hit / truth.length : 0,
    precision: dets.length ? tp / dets.length : 0,
    misses: truth.filter(t => !t.hit) };
}

// ---------------------------------------------------------------- audio mode helpers
function have(cmd) { try { const r = spawnSync(cmd, ['--version'], { encoding: 'utf8' }); return r.status === 0 || !!r.stdout; } catch { return false; } }

// ---------------------------------------------------------------- report
function pct(x) { return (100 * x).toFixed(1) + '%'; }
function median(arr) { if (!arr.length) return 0; const s = [...arr].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
function p90(arr) { if (!arr.length) return 0; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(0.9 * s.length))]; }

function buildReport(a, results, profileName, bibleName) {
  const L = [];
  const date = new Date().toISOString().slice(0, 16).replace('T', ' ');
  L.push(`# Bishop detection — ${a.label || a.mode} (${a.mode} mode)`);
  L.push('');
  L.push(`- Generated: ${date}`);
  L.push(`- Profile: **${profileName}**`);
  L.push(`- Mode: ${a.mode}${a.mode === 'captions' ? ' (caption replay — reference recall/precision; no ASR latency)' : ' (audio + Whisper)'}`);
  L.push(`- Scoring window: ±${a.window}s · Bible: ${bibleName}${a.quotes ? ' · quote matching on' : ''}`);
  L.push('');

  // overall
  const sum = (sel) => results.reduce((o, r) => { const s = sel(r); o.truth += s.truth; o.hit += s.hit; o.dets += s.dets; o.tp += s.tp; o.fpc += s.fp.length; return o; }, { truth: 0, hit: 0, dets: 0, tp: 0, fpc: 0 });
  const ex = sum(r => r.exact);
  L.push('## Overall (exact references: spoken refs + continuations)');
  L.push('');
  L.push(`- **Recall ${pct(ex.truth ? ex.hit / ex.truth : 0)}** (${ex.hit}/${ex.truth} truth references caught)`);
  L.push(`- **Precision ${pct(ex.dets ? ex.tp / ex.dets : 0)}** (${ex.tp}/${ex.dets} detections matched; precision is a lower bound — captions miss real refs)`);
  if (a.mode === 'audio') {
    const lat = results.flatMap(r => r.latencies || []);
    L.push(`- **Latency**: median ${median(lat).toFixed(1)}s, 90th pct ${p90(lat).toFixed(1)}s (detection time after the truth timestamp)`);
  }
  if (a.quotes) {
    const q = sum(r => r.withQuotes);
    L.push(`- With quote matching: recall ${pct(q.truth ? q.hit / q.truth : 0)} (${q.hit}/${q.truth}), precision ${pct(q.dets ? q.tp / q.dets : 0)}`);
  }
  L.push('');

  // by service type
  L.push('## By service type');
  L.push('');
  L.push('| Service type | Sermons | Truth | Recall | Precision |');
  L.push('|---|--:|--:|--:|--:|');
  const byType = {};
  for (const r of results) { (byType[r.type] = byType[r.type] || []).push(r); }
  for (const type of Object.keys(byType).sort()) {
    const rs = byType[type];
    const s = rs.reduce((o, r) => { o.truth += r.exact.truth; o.hit += r.exact.hit; o.dets += r.exact.dets; o.tp += r.exact.tp; return o; }, { truth: 0, hit: 0, dets: 0, tp: 0 });
    L.push(`| ${type} | ${rs.length} | ${s.truth} | ${pct(s.truth ? s.hit / s.truth : 0)} | ${pct(s.dets ? s.tp / s.dets : 0)} |`);
  }
  L.push('');

  // per sermon
  L.push('## Per sermon');
  L.push('');
  L.push('| Sermon | Type | Truth | Hit | Recall | Dets | Prec |');
  L.push('|---|---|--:|--:|--:|--:|--:|');
  for (const r of results) {
    L.push(`| ${r.file.replace(/\.md$/, '')} | ${r.type} | ${r.exact.truth} | ${r.exact.hit} | ${pct(r.exact.recall)} | ${r.exact.dets} | ${pct(r.exact.precision)} |`);
  }
  L.push('');

  // misses (hand-check)
  L.push('## Misses (truth references not caught) — hand-check against the audio');
  L.push('');
  let anyMiss = false;
  for (const r of results) {
    if (!r.exact.misses.length) continue;
    anyMiss = true;
    L.push(`### ${r.file.replace(/\.md$/, '')}`);
    for (const m of r.exact.misses) {
      L.push(`- \`${m.ref}\` @ ${fmtTime(m.t)} — heard as *"${m.as_captioned}"* — …${(m.context || '').slice(0, 120).replace(/\s+/g, ' ')}…`);
    }
    L.push('');
  }
  if (!anyMiss) L.push('_None._\n');

  // false positives
  L.push('## False positives (detections with no matching truth) — some are real refs the captions missed');
  L.push('');
  let anyFp = false;
  for (const r of results) {
    if (!r.exact.fp.length) continue;
    anyFp = true;
    L.push(`### ${r.file.replace(/\.md$/, '')}`);
    for (const d of r.exact.fp.slice(0, 40)) {
      L.push(`- \`${d.label}\` (${d.kind}) @ ${fmtTime(d.t)} — …${String(d.heard || '').slice(0, 120).replace(/\s+/g, ' ')}…`);
    }
    L.push('');
  }
  if (!anyFp) L.push('_None._\n');

  return L.join('\n');
}
function fmtTime(sec) { sec = Math.round(sec); const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60; const p = n => String(n).padStart(2, '0'); return (h ? h + ':' : '') + p(m) + ':' + p(s); }

// ---------------------------------------------------------------- bibles
function loadBible(abbrev) {
  const p = path.join(ROOT, 'resources', 'bible', abbrev.toLowerCase() + '.json');
  try {
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    // resources/bible format: {translation, books:[{name, chapters:[[verse,...]]}]}
    return raw;
  } catch { return null; }
}

// ---------------------------------------------------------------- main
async function main() {
  const a = parseArgs(process.argv);
  if (a.help) { console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0]); return; }

  // profile
  let profile = null, profileName = 'none (baseline)';
  if (a.profile && a.profile !== 'off') {
    profile = Profiles.load(Profiles.profilesDir(null), a.profile);
    if (!profile) { console.error(`Profile "${a.profile}" not found; running with none.`); }
    else { profileName = profile.name; RefParser.setProfileAliases(profile.aliases); }
  }
  if (!profile) RefParser.setProfileAliases([]);

  const bible = loadBible('KJV');
  const bibleName = bible ? (bible.translation || 'KJV') : 'none';

  let sermons = loadEval();
  if (a.limit) sermons = sermons.slice(0, a.limit);

  const results = [];
  if (a.mode === 'captions') {
    if (!fs.existsSync(a.transcripts)) {
      console.error(`Transcript folder not found: ${a.transcripts}\nPass --transcripts "<dir>" or set BISHOP_TRANSCRIPTS.`);
      process.exit(2);
    }
    for (const s of sermons) {
      const file = findTranscript(a.transcripts, s.file);
      if (!file) { console.error(`! transcript missing for ${s.file}`); continue; }
      const segs = parseTranscript(file);
      const det = makeDetector(profile, { bible, quotes: a.quotes });
      for (const seg of segs) det.feed(seg.text, seg.t * 1000);
      const exact = score(s.truth, det.detections, a.window, new Set(['ref', 'command', 'chapter']));
      const withQuotes = score(s.truth.map(t => Object.assign({}, t, { hit: false })), det.detections, a.window, new Set(['ref', 'command', 'chapter', 'quote']));
      results.push({ file: s.file, type: s.type, exact, withQuotes, segs: segs.length });
      console.log(`${s.file.replace(/\.md$/, '').padEnd(42)} recall ${pct(exact.recall).padStart(6)} prec ${pct(exact.precision).padStart(6)} (${exact.hit}/${exact.truth}, ${exact.dets} dets)`);
    }
  } else if (a.mode === 'audio') {
    await runAudio(a, sermons, profile, bible, results);
  } else {
    console.error('Unknown mode: ' + a.mode); process.exit(2);
  }

  if (!results.length) { console.error('No sermons scored.'); process.exit(1); }

  const report = buildReport(a, results, profileName, bibleName);
  if (a.report) {
    fs.mkdirSync(path.dirname(a.report), { recursive: true });
    fs.writeFileSync(a.report, report);
    console.log(`\nReport written to ${a.report}`);
  }
  // headline to stdout
  const ex = results.reduce((o, r) => { o.truth += r.exact.truth; o.hit += r.exact.hit; o.dets += r.exact.dets; o.tp += r.exact.tp; return o; }, { truth: 0, hit: 0, dets: 0, tp: 0 });
  console.log(`\n== ${a.label || a.mode} == recall ${pct(ex.truth ? ex.hit / ex.truth : 0)} (${ex.hit}/${ex.truth})  precision ${pct(ex.dets ? ex.tp / ex.dets : 0)} (${ex.tp}/${ex.dets})`);
}

// ---------------------------------------------------------------- audio mode (needs yt-dlp; runs the real ASR pipeline)
async function runAudio(a, sermons, profile, bible, results) {
  const ffmpeg = path.join(ROOT, 'resources', 'ffmpeg', 'ffmpeg.exe');
  const ytdlp = process.env.YTDLP || 'yt-dlp';
  if (!have(ytdlp)) {
    console.error('audio mode needs yt-dlp on PATH (or set YTDLP=path\\to\\yt-dlp.exe). Install it, then re-run.\n' +
      'Falling back is not possible: audio mode downloads each sermon. Use --mode captions to measure without audio.');
    process.exit(3);
  }
  const { WhisperService } = require(path.join(ROOT, 'src/main/whisper.js'));
  const { PhraseSegmenter } = require(path.join(ROOT, 'src/shared/segmenter.js'));
  const whisper = new WhisperService(path.join(ROOT, 'resources'));
  if (!whisper.available) { console.error('whisper-server.exe / model not found under resources/.'); process.exit(3); }
  fs.mkdirSync(a.cache, { recursive: true });
  await whisper.start();
  for (const s of sermons) {
    const id = (s.file.match(/^\d+/) || ['x'])[0];
    const wav = path.join(a.cache, `${id}.wav`);
    if (!fs.existsSync(wav)) {
      const m4a = path.join(a.cache, `${id}.m4a`);
      if (!fs.existsSync(m4a)) {
        console.log(`downloading ${s.file} …`);
        const r = spawnSync(ytdlp, ['-x', '--audio-format', 'm4a', '-o', m4a, s.url], { stdio: 'inherit' });
        if (r.status !== 0) { console.error(`! download failed for ${s.file}`); continue; }
      }
      console.log(`decoding ${id} to 16 kHz mono …`);
      spawnSync(ffmpeg, ['-y', '-i', m4a, '-ac', '1', '-ar', '16000', '-f', 'wav', wav], { stdio: 'ignore' });
    }
    const pcm = readWavMono16(wav);
    const det = makeDetector(profile, { bible, quotes: a.quotes });
    const latencies = [];
    let clockMs = 0;
    const seg = new PhraseSegmenter(async (samples, continuing) => {
      // clockMs tracks audio position of the END of this phrase
      const text = await transcribePhrase(whisper, samples, profile, det);
      if (text) det.feed(text, clockMs);
    });
    // feed audio in 2048-sample hops, advancing the clock
    const HOP = 2048;
    for (let i = 0; i + HOP <= pcm.length; i += HOP) { seg.push(floatSlice(pcm, i, HOP)); clockMs = (i / 16000) * 1000; }
    seg.flush();
    // align detections to truth; latency = det.t - truth.t for hits
    const exact = score(s.truth, det.detections, a.window, new Set(['ref', 'command', 'chapter']));
    for (const t of s.truth) if (t.hit) {
      const d = det.detections.find(d => Math.abs(d.t - t.t) <= a.window && withinVerse(d, t));
      if (d) latencies.push(Math.max(0, d.t - t.t));
    }
    const withQuotes = score(s.truth.map(t => Object.assign({}, t, { hit: false })), det.detections, a.window, new Set(['ref', 'command', 'chapter', 'quote']));
    results.push({ file: s.file, type: s.type, exact, withQuotes, latencies });
    console.log(`${s.file.padEnd(42)} recall ${pct(exact.recall)} prec ${pct(exact.precision)}`);
  }
  whisper.stop();
}

function transcribePhrase(whisper, samples, profile, det) {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, samples[i] * 32767));
  const rolling = det.recentText ? det.recentText() : '';
  const prompt = profile ? profile.buildWhisperPrompt({ rolling, budget: 220 }) : '';
  return whisper.transcribe(pcm, prompt);
}
function floatSlice(f32, i, n) { return f32.subarray(i, i + n); }
function readWavMono16(file) {
  const buf = fs.readFileSync(file);
  // find 'data' chunk
  let p = 12;
  while (p + 8 <= buf.length) {
    const id = buf.toString('ascii', p, p + 4), size = buf.readUInt32LE(p + 4);
    if (id === 'data') { const n = Math.floor(size / 2); const out = new Float32Array(n); for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(p + 8 + i * 2) / 32768; return out; }
    p += 8 + size + (size & 1);
  }
  return new Float32Array(0);
}

main().catch(e => { console.error(e); process.exit(1); });
