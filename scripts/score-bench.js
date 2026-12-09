// Scores LW_BENCH output against expected references.  node scripts/score-bench.js <bench.json> <sentences.json>
const fs = require('fs');
const [benchFile, sentFile] = process.argv.slice(2);
const bench = JSON.parse(fs.readFileSync(benchFile, 'utf8').split('BENCH ')[1]);
const sentences = JSON.parse(fs.readFileSync(sentFile, 'utf8'));
let ok = 0;
for (const r of bench) {
  const idx = +r.file.match(/_(\d+)\./)[1];
  const expected = sentences[idx][1];
  const got = r.refs.map(x => x.replace('(partial) ', ''));
  const hit = got.includes(expected);
  if (hit) ok++;
  console.log(`${hit ? 'OK  ' : 'MISS'} ${r.file.padEnd(28)} want ${expected.padEnd(22)} got ${JSON.stringify(got)}  heard: "${r.transcripts.join(' | ')}"`);
}
console.log(`\nScore: ${ok}/${bench.length}`);
