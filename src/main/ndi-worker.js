// NDI sender, run as an Electron utility process (src/main/ndi.js starts it), so that a problem in
// the native NDI library can never take the main process or the outputs down with it.
// It loads Processing.NDI.Lib.x64.dll from the NDI Runtime (installed with the free NDI Tools)
// through koffi and sends the BGRA frames it is given.
//
// messages in:  {type:'init', dll, name, alpha, fake}  {type:'frame', width, height, stride, fps, data}  {type:'stop'}
// messages out: {type:'ready'}  {type:'error', message}  {type:'stats', connections, frames}
'use strict';

const port = process.parentPort;
let sender = null, api = null, frames = 0, fake = false, alpha = true;
let statsTimer = null;

function fourcc(s) { return s.charCodeAt(0) | (s.charCodeAt(1) << 8) | (s.charCodeAt(2) << 16) | (s.charCodeAt(3) << 24); }

function init(msg) {
  fake = !!msg.fake;
  alpha = msg.alpha !== false;
  if (fake) { port.postMessage({ type: 'ready', fake: true }); startStats(); return; }
  const koffi = require('koffi');
  const lib = koffi.load(msg.dll);
  const Create = koffi.struct('NDIlib_send_create_t', {
    p_ndi_name: 'const char *', p_groups: 'const char *', clock_video: 'bool', clock_audio: 'bool'
  });
  const Frame = koffi.struct('NDIlib_video_frame_v2_t', {
    xres: 'int', yres: 'int', FourCC: 'int', frame_rate_N: 'int', frame_rate_D: 'int',
    picture_aspect_ratio: 'float', frame_format_type: 'int', timecode: 'int64_t',
    p_data: 'uint8_t *', line_stride_in_bytes: 'int', p_metadata: 'const char *', timestamp: 'int64_t'
  });
  api = {
    initialize: lib.func('bool NDIlib_initialize()'),
    destroy: lib.func('void NDIlib_destroy()'),
    create: lib.func('void *NDIlib_send_create(const NDIlib_send_create_t *settings)'),
    send: lib.func('void NDIlib_send_send_video_v2(void *instance, const NDIlib_video_frame_v2_t *frame)'),
    free: lib.func('void NDIlib_send_destroy(void *instance)'),
    connections: lib.func('int NDIlib_send_get_no_connections(void *instance, uint32_t timeout_ms)')
  };
  if (!api.initialize()) throw new Error('This processor is not supported by NDI');
  // clock_video off: frames go out as they come (the page only paints when something changes)
  sender = api.create({ p_ndi_name: msg.name || 'ScriptureFlow', p_groups: null, clock_video: false, clock_audio: false });
  if (!sender) throw new Error('Could not create the NDI sender');
  port.postMessage({ type: 'ready' });
  startStats();
}

function startStats() {
  clearInterval(statsTimer);
  statsTimer = setInterval(() => {
    let connections = 0;
    try { if (sender) connections = api.connections(sender, 0); } catch { /* ignore */ }
    port.postMessage({ type: 'stats', connections, frames });
  }, 2000);
}

function sendFrame(msg) {
  frames++;
  if (fake) {
    // test mode: report the first pixel so the caller can check transparency
    if (frames === 1 || frames % 30 === 0) port.postMessage({ type: 'probe', width: msg.width, height: msg.height, first: Array.from(msg.data.subarray(0, 4)) });
    return;
  }
  if (!sender) return;
  const data = Buffer.isBuffer(msg.data) ? msg.data : Buffer.from(msg.data);
  api.send(sender, {
    xres: msg.width, yres: msg.height, FourCC: fourcc(alpha ? 'BGRA' : 'BGRX'),
    frame_rate_N: (msg.fps || 30) * 1000, frame_rate_D: 1000, picture_aspect_ratio: msg.width / msg.height,
    frame_format_type: 1,                         // progressive
    timecode: 0x7fffffffffffffffn,                // let NDI make the timecode
    p_data: data, line_stride_in_bytes: msg.stride || msg.width * 4, p_metadata: null, timestamp: 0n
  });
}

function stop() {
  clearInterval(statsTimer);
  try { if (sender) api.free(sender); } catch { /* ignore */ }
  sender = null;
  try { if (api) api.destroy(); } catch { /* ignore */ }
  process.exit(0);
}

port.on('message', (e) => {
  const msg = e.data || {};
  try {
    if (msg.type === 'init') init(msg);
    else if (msg.type === 'frame') sendFrame(msg);
    else if (msg.type === 'stop') stop();
  } catch (err) {
    port.postMessage({ type: 'error', message: err && err.message ? err.message : String(err) });
  }
});
