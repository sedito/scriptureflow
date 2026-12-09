// Hidden offscreen page whose frames are recorded or streamed (see src/main/recorder.js).
//   role=program : the camera full frame with the live slide as a lower third over it
//                  (no camera chosen: exactly what the projector shows)
//   role=stream  : the same as program, plus live captions from the speech engine
//   role=slides  : the slides without any camera (ISO), full screen or as a lower third on the key colour
//   role=camera  : the clean camera picture (ISO)
//   role=overlay : the Stream output for NDI: the lower third on green or (bg=transparent) on nothing
(function () {
  const q = new URLSearchParams(location.search);
  const role = q.get('role') || 'program';
  const cam = q.get('cam') || '';
  const camLabel = q.get('camLabel') || '';
  const iso = q.get('iso') || 'full';
  const out = document.getElementById('out');

  if (role === 'camera') {
    const video = document.createElement('video');
    video.muted = true; video.autoplay = true; video.playsInline = true;
    out.appendChild(video);
    LWRender.acquireCamera(cam, camLabel).then(s => { video.srcObject = s; video.play().catch(() => {}); }, err => {
      out.innerHTML = '<div style="color:#bbb;font:600 48px Segoe UI;display:flex;height:100%;align-items:center;justify-content:center">Camera unavailable' +
        (err && err.name ? ' (' + err.name + ')' : '') + '</div>';
    });
    return;
  }

  const live = role === 'program' || role === 'stream';
  const overlay = role === 'overlay';
  const clearBg = q.get('bg') === 'transparent';
  if (overlay && clearBg) { document.documentElement.style.background = 'transparent'; document.body.style.background = 'transparent'; out.style.background = 'transparent'; }
  const stage = new LWRender.Stage(out, { transitions: true, playVideo: true, playMedia: true, audio: false, liveCamera: live, errorText: false });
  let current = null;

  function view(st) {
    st = Object.assign({}, st || {});
    st.sermonTimer = null;      // the preacher's timer is never recorded or streamed
    if (overlay) {
      // same rules as the Stream output window (projector.js view=stream)
      st.mode = 'lowerthird';
      st.lowerThird = Object.assign({}, st.lowerThird || {}, { background: clearBg ? 'transparent' : 'chroma' });
      if (st.panic && st.panic.mode !== 'logo') { st.panic = null; st.clear = true; st.alert = null; }
      if (st.slide && st.slide.media) st.slide = null;
      return st;
    }
    if (live) {
      if (cam || camLabel) {
        st.mode = 'lowerthird';
        st.lowerThird = Object.assign({}, st.lowerThird || {}, { background: 'camera', cameraId: cam, cameraLabel: camLabel });
        // full-screen black hides the words only; the camera keeps rolling
      }
      return st;
    }
    // slides ISO: never show a camera
    if (iso === 'lowerthird') {
      st.mode = 'lowerthird';
      st.lowerThird = Object.assign({}, st.lowerThird || {}, { background: 'chroma' });
    } else {
      st.mode = 'full';
      if (st.theme && st.theme.bgType === 'camera') st.theme = Object.assign({}, st.theme, { bgType: 'color', bgColor: '#000000' });
    }
    if (st.slide && st.slide.media && st.slide.media.kind === 'camera') st.slide = null;
    return st;
  }

  function show(s) { current = s; stage.update(view(s)); placeCaptions(); }
  let got = false;
  window.lw.onProjectorState(s => { got = true; show(s); });
  window.lw.getProjectorState().then(s => { if (!got) show(s); });

  if (role !== 'stream') return;

  // ------------------------------------------------------------------ live captions (stream only)
  // Roll-up style: new words join at the bottom line, older ones scroll off the top.
  const box = document.createElement('div');
  box.id = 'captions';
  const line = document.createElement('div');       // block, centred
  const text = document.createElement('span');      // inline: one client rect per line
  line.appendChild(text);
  box.appendChild(line);
  document.body.appendChild(box);
  let style = { enabled: false, position: 'bottom', fontSize: 44, lines: 2 };
  let words = [];
  let hideTimer = null;

  function scale() { return Math.min(innerWidth / LWRender.W, innerHeight / LWRender.H); }

  function placeCaptions() {
    const k = scale();
    const fs = style.fontSize * k;
    Object.assign(box.style, {
      fontSize: fs + 'px', lineHeight: '1.3',
      left: '8%', right: '8%'
    });
    const panic = current && current.panic;
    box.style.visibility = style.enabled && words.length && !panic ? 'visible' : 'hidden';
    if (style.position === 'top') { box.style.top = (40 * k) + 'px'; box.style.bottom = 'auto'; return; }
    // keep clear of the lower third and of a bottom alert crawl
    let bottom = 50 * k;
    const bar = out.querySelector('.lw-lt');
    const ltbar = out.querySelector('.lw-ltbar');
    if (bar && ltbar && getComputedStyle(bar).display !== 'none' && ltbar.style.visibility !== 'hidden') {
      const r = ltbar.getBoundingClientRect();
      if (r.height) bottom = Math.max(bottom, innerHeight - r.top + 16 * k);
    }
    const alert = out.querySelector('.lw-alert');
    if (alert && alert.style.display !== 'none' && alert.style.bottom === '0px') {
      bottom = Math.max(bottom, alert.getBoundingClientRect().height + 16 * k);
    }
    box.style.bottom = bottom + 'px'; box.style.top = 'auto';
  }

  window.lw.onCaptionStyle(s => { style = Object.assign(style, s || {}); if (!style.enabled) words = []; render(); });
  window.lw.onCaptionLine(c => {
    if (!style.enabled || !c || !c.text) return;
    words = words.concat(String(c.text).trim().split(/\s+/)).slice(-60);
    render();
    clearTimeout(hideTimer);
    // clear the captions once the preacher stops talking
    hideTimer = setTimeout(() => { words = []; render(); }, Math.max(4000, (style.holdSeconds || 7) * 1000));
  });

  function render() {
    placeCaptions();
    // show whole lines only: drop the oldest words until the text fits the chosen number of lines
    const lines = Math.max(1, Math.min(3, style.lines || 2));
    let shown = words.slice();
    text.textContent = shown.join(' ');
    while (shown.length > 1 && text.getClientRects().length > lines) {
      shown = shown.slice(1);
      text.textContent = shown.join(' ');
    }
  }
  new ResizeObserver(render).observe(document.body);
  setInterval(placeCaptions, 500);   // follow the lower third as it changes
})();
