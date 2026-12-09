// Output window: renders whatever the control window sends.
//   projector.html                         the projector (full screen or lower third, as chosen)
//   projector.html?view=stream&bg=green    the Stream output: always the lower third, on the key
//                                          colour or (bg=transparent) on nothing, for OBS/vMix
(function () {
  const q = new URLSearchParams(location.search);
  const streamView = q.get('view') === 'stream';
  const clearBg = q.get('bg') === 'transparent';
  const stage = new LWRender.Stage(document.getElementById('out'), {
    transitions: true, playVideo: true, playMedia: true, audio: !streamView, errorText: false,
    onMediaError: (info) => window.lw.reportMediaError(Object.assign({ output: streamView ? 'stream' : 'projector' }, info))
  });
  let last = null;
  if (streamView) document.title = 'ScriptureFlow Stream Output';

  function view(state) {
    if (!streamView || !state) return state;
    const st = Object.assign({}, state);
    st.sermonTimer = null;      // the preacher's timer is for the room, not the stream
    st.mode = 'lowerthird';
    st.lowerThird = Object.assign({}, st.lowerThird || {}, { background: clearBg ? 'transparent' : 'chroma' });
    // panic over a camera feed: hide the overlay (show the logo if one is set) rather than black out the picture
    if (st.panic && st.panic.mode !== 'logo') { st.panic = null; st.clear = true; st.alert = null; }
    // photos and videos belong on the projector, not over the camera
    if (st.slide && st.slide.media) st.slide = null;
    return st;
  }

  function show(state) {
    last = state;
    const st = view(state) || { black: false, slide: null };
    stage.update(st);
    // keep the window background matching the chroma colour in lower-third mode so letterbox
    // bars key out too
    const lt = st.lowerThird || {};
    const bg = st.mode === 'lowerthird' && lt.background !== 'camera'
      ? (clearBg && streamView ? 'transparent' : (lt.chroma || LWRender.DEFAULT_LOWER_THIRD.chroma)) : '#000';
    document.body.style.background = bg;
    document.getElementById('out').style.background = bg;
  }

  window.lw.onProjectorState(show);
  window.lw.getProjectorState().then(s => { if (!last) show(s); });

  // Forward operator keys if this window has focus.
  window.addEventListener('keydown', (e) => {
    window.lw.sendProjectorKey({ key: e.key, ctrl: e.ctrlKey, shift: e.shiftKey });
    e.preventDefault();
  });
})();
