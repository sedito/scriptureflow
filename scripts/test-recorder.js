// Tests for the recording module's pure helpers (src/main/recorder.js): FFmpeg arguments,
// timeline entries, chapters and segment lists. Does not run FFmpeg.
// Run with: node scripts/test-recorder.js
const R = require('../src/main/recorder.js');
let pass = 0, fail = 0;
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`}`);
}
const after = (args, flag) => args[args.indexOf(flag) + 1];

// ---- program, audio + video, split
const prog = R.buildArgs({
  video: { width: 1920, height: 1080, inWidth: 1920, inHeight: 1080, fps: 30 }, audioPipe: '\\\\.\\pipe\\x',
  avOffsetMs: 120, encoder: 'h264_nvenc', mbps: 8, splitSeconds: 1800, outBase: 'C:\\Rec\\ScriptureFlow 10-00-00 Program', segmentList: 'C:\\t\\s.csv'
});
check('audio input comes first', prog.indexOf('s16le') < prog.indexOf('rawvideo'), true);
check('A/V offset applied to audio input', after(prog, '-itsoffset'), '0.120');
check('itsoffset precedes the audio -i', prog.indexOf('-itsoffset') < prog.indexOf('s16le'), true);
check('video uses wall-clock timestamps', after(prog, '-use_wallclock_as_timestamps'), '1');
check('maps video from input 1, audio from 0', [prog[prog.indexOf('-map') + 1], prog[prog.lastIndexOf('-map') + 1]], ['1:v', '0:a']);
check('nvenc encoder', after(prog, '-c:v'), 'h264_nvenc');
check('constant frame rate output', [after(prog, '-fps_mode'), after(prog, '-r')], ['cfr', '30']);
check('segment muxer every 30 min', [after(prog, '-f') === 's16le', prog.includes('segment'), after(prog, '-segment_time'), after(prog, '-segment_format')], [true, true, '1800', 'matroska']);
check('keyframes forced at split points', after(prog, '-force_key_frames'), 'expr:gte(t,n_forced*1800)');
check('numbered MKV output', prog[prog.length - 1], 'C:\\Rec\\ScriptureFlow 10-00-00 Program %03d.mkv');
check('no scale filter when sizes match', prog.includes('-vf'), false);

// ---- no audio, no split, HiDPI frames scaled
const iso = R.buildArgs({ video: { width: 1920, height: 1080, inWidth: 2400, inHeight: 1350, fps: 25 }, audioPipe: null, encoder: 'libx264', mbps: 6, splitSeconds: 0, outBase: 'D:\\x Slides ISO' });
const crop = R.buildArgs({ video: { width: 1920, height: 1080, inWidth: 1920, inHeight: 1084, fps: 30 }, audioPipe: null, encoder: 'libx264', mbps: 8, outBase: 'x' });
check('rounding pixels are cropped, not rescaled', after(crop, '-vf'), 'crop=1920:1080');
check('video-only maps input 0', after(iso, '-map'), '0:v');
check('no audio codec mapping', iso.includes('0:a'), false);
check('mismatched frames are fitted and padded, never stretched', after(iso, '-vf'), 'scale=1920:1080:force_original_aspect_ratio=decrease:flags=bilinear,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:black');
check('x264 veryfast', [after(iso, '-c:v'), after(iso, '-preset')], ['libx264', 'veryfast']);
check('single MKV output', iso.slice(-3), ['-f', 'matroska', 'D:\\x Slides ISO.mkv']);
check('GOP is 2 s', after(iso, '-g'), '50');

// ---- audio only
const aud = R.buildArgs({ video: null, audioPipe: 'P', encoder: null, splitSeconds: 1800, outBase: 'E:\\a Audio' });
check('audio-only MP3', after(aud, '-c:a'), 'libmp3lame');
check('audio-only split as mp3 segments', [after(aud, '-segment_format'), aud[aud.length - 1]], ['mp3', 'E:\\a Audio %03d.mp3']);
check('no keyframe forcing without video', aud.includes('-force_key_frames'), false);

// ---- encoders
check('qsv pixel format', after(R.encoderArgs('h264_qsv', 30, 8), '-pix_fmt'), 'nv12');
check('amf encoder', after(R.encoderArgs('h264_amf', 30, 8), '-c:v'), 'h264_amf');
check('bitrate and maxrate', [after(R.encoderArgs('libx264', 30, 10), '-b:v'), after(R.encoderArgs('libx264', 30, 10), '-maxrate')], ['10000k', '15000k']);
check('stream encoders use constant bitrate', [after(R.encoderArgs('h264_amf', 30, 4.5, true), '-rc'), after(R.encoderArgs('h264_amf', 30, 4.5, true), '-maxrate')], ['cbr', '4500k']);
check('x264 CBR for streaming', after(R.encoderArgs('libx264', 30, 4.5, true), '-x264-params'), 'nal-hrd=cbr');

// ---- streaming
const rtmp = R.buildArgs({ video: { width: 1280, height: 720, inWidth: 1280, inHeight: 720, fps: 30 }, audioPipe: null, silentAudio: true,
  encoder: 'h264_nvenc', mbps: 3, rtmpUrl: 'rtmp://a.rtmp.youtube.com/live2/KEY', audioKbps: 160 });
check('stream without audio input gets a silent track', rtmp.includes('anullsrc=r=48000:cl=stereo'), true);
check('stream maps video 0 and silent audio 1', [rtmp[rtmp.indexOf('-map') + 1], rtmp[rtmp.lastIndexOf('-map') + 1]], ['0:v', '1:a']);
check('stream output is FLV to the RTMP url', rtmp.slice(-5), ['-f', 'flv', '-flvflags', 'no_duration_filesize', 'rtmp://a.rtmp.youtube.com/live2/KEY']);
check('stream url last', rtmp[rtmp.length - 1], 'rtmp://a.rtmp.youtube.com/live2/KEY');
check('stream audio bitrate', after(rtmp, '-b:a'), '160k');
check('stream nvenc CBR', after(rtmp, '-rc'), 'cbr');

// ---- captions / SRT
check('srt time format', R.srtTime(3725.5), '01:02:05,500');
const caps = [{ t: 1, d: 2, text: 'For God so loved the world' }, { t: 2.5, d: 3, text: 'that he gave his only begotten son that whosoever believeth in him should not perish but have everlasting life' }, { t: 1805, d: 2, text: 'second file' }];
const srt = R.srtFor(caps, 0, 1800);
check('srt cues trimmed so they do not overlap', srt.split('\n').slice(0, 4), ['1', '00:00:01,000 --> 00:00:02,450', 'For God so loved the world', '']);
check('long caption becomes two-line cues of at most 42 characters', srt.split('\n').slice(4), [
  '2', '00:00:02,500 --> 00:00:04,619', 'that he gave his only begotten son that', 'whosoever believeth in him should not', '',
  '3', '00:00:04,619 --> 00:00:05,500', 'perish but have everlasting life', '']);
check('srt for the second file is relative to it', R.srtFor(caps, 1800, 3600).split('\n').slice(0, 3), ['1', '00:00:05,000 --> 00:00:07,000', 'second file']);
check('caption timing from whisper phrase length and latency', R.captionTiming(20000, 10000, { text: 'x', durMs: 3000, latencyMs: 1000 }), { t: 6, d: 3 });
check('caption timing estimated from words', R.captionTiming(20000, 10000, { text: 'one two three four five' }), { t: 8.1, d: 1.9 });

// ---- timeline entries
const verse = { slide: { verses: [{ n: 16, text: 'For God so loved the world' }], ref: 'John 3:16 (KJV)' }, item: { title: 'John 3:16', type: 'scripture' }, index: 0 };
check('verse entry', R.describeState(verse), { item: 'John 3:16', slide: 1, type: 'verse', title: 'John 3:16 (KJV)', ref: 'John 3:16 (KJV)', text: 'For God so loved the world' });
const song = { slide: { text: 'Amazing grace!\nHow sweet', label: 'Verse 1' }, item: { title: 'Amazing Grace', type: 'song' }, index: 0 };
check('song entry title', R.describeState(song).title, 'Amazing Grace – Verse 1');
check('black', R.describeState(Object.assign({}, verse, { black: true })).type, 'black');
check('clear', R.describeState(Object.assign({}, verse, { clear: true })).title, 'Clear');
check('media entry', R.describeState({ slide: { media: { kind: 'video', url: 'app://liveword/media/Welcome%20Loop.mp4' } }, item: { title: 'Welcome', type: 'media' }, index: 0 }).title, 'Welcome Loop.mp4');

// ---- chapters
const ev = [
  { t: 0, type: 'blank', title: 'Blank' }, { t: 10, type: 'song', title: 'Amazing Grace – Verse 1' },
  { t: 11, type: 'song', title: 'Amazing Grace – Verse 2' }, { t: 40, type: 'alert', title: 'Alert' },
  { t: 60, type: 'verse', title: 'John 3:16 (KJV)' }, { t: 1900, type: 'verse', title: 'John 3:17 (KJV)' }
];
check('chapters skip short flashes and alerts, with no gaps', R.chaptersFor(ev, 0, 1800).map(c => [c.start, c.end, c.title]),
  [[0, 11, 'Blank'], [11, 60, 'Amazing Grace – Verse 2'], [60, 1800, 'John 3:16 (KJV)']]);
check('chapters in the second file are relative to it', R.chaptersFor(ev, 1800, 2400).map(c => [c.start, c.end, c.title]),
  [[0, 100, 'John 3:16 (KJV)'], [100, 600, 'John 3:17 (KJV)']]);
check('flashes at the end are absorbed', R.chaptersFor([{ t: 0, title: 'A' }, { t: 3, title: 'B' }, { t: 4.5, title: 'C' }, { t: 6, title: 'D' }], 0, 7.5).map(c => [c.start, c.end, c.title]), [[0, 7.5, 'A']]);
check('ffmetadata escapes', R.ffmetadata('a=b', [{ start: 1, end: 2.5, title: 'x;y' }]),
  ';FFMETADATA1\ntitle=a\\=b\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=1000\nEND=2500\ntitle=x\\;y\n');
check('segment list csv', R.parseSegmentList('ScriptureFlow 10-00-00 Program 001.mkv,0.000000,1800.033333\r\n"a,b 002.mkv",1800.033333,1900.5\n'),
  [{ file: 'ScriptureFlow 10-00-00 Program 001.mkv', start: 0, end: 1800.033333 }, { file: 'a,b 002.mkv', start: 1800.033333, end: 1900.5 }]);
check('day folder', R.dayFolder(new Date(2026, 11, 5, 9, 3, 7)), '2026-12-05');
check('time stamp', R.timeStamp(new Date(2026, 11, 5, 9, 3, 7)), '09-03-07');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
