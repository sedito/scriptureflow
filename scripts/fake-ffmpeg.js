// Stand-in for FFmpeg used to test ScriptureFlow's recording pipeline without encoding anything.
// It understands just enough of the arguments the recorder passes: it reads the raw video on
// stdin and the PCM audio from the named pipe, reports -progress, and writes a small JSON
// "recording" in place of each output file. Remux calls copy the file.
//   FAKE_FFMPEG_HW=h264_nvenc       hardware encoder that "works" in the probe (default: none)
//   FAKE_FFMPEG_CRASH_AFTER=<s>     exit with an error after s seconds of recording
// Use with: LW_FFMPEG_CMD='["C:/Program Files/nodejs/node.exe","scripts/fake-ffmpeg.js"]'
const fs = require('fs');
const net = require('net');
const args = process.argv.slice(2);
const after = f => args[args.indexOf(f) + 1];

// encoder probe
if (args.includes('lavfi')) {
  process.exit(after('-c:v') === process.env.FAKE_FFMPEG_HW ? 0 : 1);
}
// remux: ffmpeg -i in.mkv [-i meta] ... -c copy out.mp4
if (args.includes('copy')) {
  const src = after('-i'), dst = args[args.length - 1];
  const meta = args.filter((a, i) => args[i - 1] === '-i')[1];
  const doc = JSON.parse(fs.readFileSync(src, 'utf8'));
  doc.remuxedFrom = src; doc.chapters = meta ? fs.readFileSync(meta, 'utf8') : null;
  fs.writeFileSync(dst, JSON.stringify(doc, null, 1));
  process.exit(0);
}

const inputs = [];
args.forEach((a, i) => { if (a === '-i') inputs.push({ url: args[i + 1], fmt: args[args.lastIndexOf('-f', i)] }); });
const sizeArg = args.includes('-s') ? after('-s').split('x').map(Number) : null;
const fps = +(args[args.lastIndexOf('-r') + 1] || 30);
const frameBytes = sizeArg ? sizeArg[0] * sizeArg[1] * 4 : 0;
const st = { videoBytes: 0, audioBytes: 0, start: Date.now(), videoEnded: !sizeArg, audioEnded: true, args };

let out = args[args.length - 1];
if (args.includes('segment')) out = out.replace('%03d', '001');

function progress(end) {
  const t = (Date.now() - st.start) / 1000;
  const frames = frameBytes ? Math.floor(st.videoBytes / frameBytes) : 0;
  process.stdout.write(`frame=${frames}\nfps=${t > 0 ? (frames / t).toFixed(1) : 0}\ndrop_frames=0\ndup_frames=0\n` +
    `total_size=${st.videoBytes + st.audioBytes}\nout_time_us=${Math.round(t * 1e6)}\nspeed=1.0x\nprogress=${end ? 'end' : 'continue'}\n`);
}
const timer = setInterval(progress, 1000);

function finish() {
  if (!st.videoEnded || !st.audioEnded) return;
  clearInterval(timer);
  progress(true);
  const secs = (Date.now() - st.start) / 1000;
  st.seconds = secs;
  st.frames = frameBytes ? Math.floor(st.videoBytes / frameBytes) : 0;
  st.audioSeconds = st.audioBytes / (48000 * 4);
  fs.writeFileSync(out, JSON.stringify(st, null, 1));
  if (args.includes('-segment_list')) fs.writeFileSync(after('-segment_list'), `${require('path').basename(out)},0.000000,${secs.toFixed(6)}\n`);
  process.exit(0);
}

for (const inp of inputs) {
  if (inp.url === 'pipe:0') {
    process.stdin.on('data', d => { st.videoBytes += d.length; });
    process.stdin.on('end', () => { st.videoEnded = true; finish(); });
  } else if (/^\\\\\.\\pipe\\/.test(inp.url)) {
    st.audioEnded = false;
    const sock = net.connect(inp.url);
    sock.on('data', d => { st.audioBytes += d.length; });
    sock.on('end', () => { st.audioEnded = true; finish(); });
    sock.on('error', e => { process.stderr.write('audio pipe: ' + e.message + '\n'); process.exit(1); });
  }
}
if (process.env.FAKE_FFMPEG_CRASH_AFTER) {
  setTimeout(() => { process.stderr.write('Simulated encoder failure\n'); process.exit(1); }, +process.env.FAKE_FFMPEG_CRASH_AFTER * 1000);
}
