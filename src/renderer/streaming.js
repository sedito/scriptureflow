// Livestreaming, control-window side: the Stream tab, the toolbar Go Live button with its health
// readout, stream keys (saved encrypted by the main process) and the live-caption settings.
// The stream itself runs in its own FFmpeg process (src/main/streamer.js).
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const esc = (s) => LWRender.esc(s);

  const DEFAULTS = {
    service: 'youtube', servers: {}, quality: '1280x720@30:4500',
    captions: { enabled: true, position: 'bottom', fontSize: 44, lines: 2 }
  };
  const ACTIVE = new Set(['connecting', 'live', 'reconnecting', 'stopping']);
  let app = null, C = null, services = {}, keys = {};
  let status = { state: 'idle' };
  let timer = null;

  const fmt = (sec) => {
    sec = Math.max(0, Math.floor(sec)); const p = n => String(n).padStart(2, '0');
    return `${p(Math.floor(sec / 3600))}:${p(Math.floor(sec / 60) % 60)}:${p(sec % 60)}`;
  };
  const mbps = (k) => (k / 1000).toFixed(k >= 10000 ? 0 : 1) + ' Mbps';

  function server() {
    const id = C.service;
    return (C.servers[id] != null && C.servers[id] !== '' ? C.servers[id] : (services[id] ? services[id].server : '')) || '';
  }

  function captionStyle() { return Object.assign({}, C.captions); }

  // ------------------------------------------------------------------ start / end
  async function start(skipConfirm) {
    if (ACTIVE.has(status.state)) return;
    const svc = services[C.service] || { name: 'server' };
    if (!keys[C.service] && C.service !== 'custom') {
      app.toast(`Save your ${svc.name} stream key in the Stream tab first`, 'error');
      openTab(); return;
    }
    if (!/^rtmps?:\/\//i.test(server())) { app.toast('Enter the RTMP server address in the Stream tab', 'error'); openTab(); return; }
    if (!skipConfirm) {
      const ok = await app.confirmBox(`Go live on ${svc.name} now? Viewers will see the Program picture and hear the sound chosen in the Record tab.`, 'Go Live');
      if (!ok) return;
    }
    const rec = LWRecording.settings();
    const [size, rest] = C.quality.split('@');
    const [w, h] = size.split('x').map(Number);
    const [fps, kbps] = rest.split(':').map(Number);
    const withAudio = await LWRecording.useAudio('stream', true);
    if (!withAudio) {
      const ok = await app.confirmBox(`The sound could not be opened (${LWRecording.audioError() || 'no source chosen'}). Stream with silence?`, 'Stream without sound');
      if (!ok) return;
    }
    hideBanner();
    status = { state: 'connecting' }; render();
    const r = await window.lw.streamStart({
      destId: C.service, destName: svc.name, server: server(), needsKey: C.service !== 'custom',
      width: w, height: h, fps, kbps, audioKbps: 160, audio: withAudio, avOffsetMs: +rec.avOffsetMs || 0,
      cameraId: rec.cameraId, cameraLabel: rec.cameraLabel, captions: captionStyle()
    });
    if (!r.ok) {
      LWRecording.useAudio('stream', false);
      status = { state: 'error', error: r.error }; render();
    }
  }

  async function stop() {
    if (!ACTIVE.has(status.state) || status.state === 'stopping') return;
    const ok = await app.confirmBox('End the livestream?', 'End Stream');
    if (!ok) return;
    await window.lw.streamStop();
    LWRecording.useAudio('stream', false);
  }

  function toggle() { if (ACTIVE.has(status.state)) stop(); else start(); }

  function openTab() { const b = document.querySelector('#tabs button[data-tab=stream]'); if (b) b.click(); }

  // ------------------------------------------------------------------ status
  let banner = null;
  function showBanner(msg) {
    if (!banner) {
      banner = document.createElement('div');
      banner.className = 'rec-banner stream-banner';
      banner.innerHTML = '<span class="rec-banner-icon">⚠</span><span class="rec-banner-text"></span>' +
        '<span class="rec-banner-note">Recording, the output and verse detection are not affected.</span><div class="tb-spacer"></div>' +
        '<button class="primary" data-a="retry">Try again</button><button data-a="settings">Stream settings</button><button data-a="dismiss">Dismiss</button>';
      $('#rec-banner').after(banner);
      banner.querySelector('[data-a=retry]').onclick = () => { hideBanner(); start(true); };
      banner.querySelector('[data-a=settings]').onclick = () => { hideBanner(); openTab(); };
      banner.querySelector('[data-a=dismiss]').onclick = hideBanner;
    }
    banner.querySelector('.rec-banner-text').textContent = 'Livestream stopped: ' + msg;
    banner.hidden = false;
  }
  function hideBanner() { if (banner) banner.hidden = true; }

  function onStatus(st) {
    const was = status.state;
    status = st;
    if (!ACTIVE.has(st.state)) LWRecording.useAudio('stream', false);
    if (st.state === 'error' && st.error && was !== 'error') showBanner(st.error);
    render();
  }

  function render() {
    const st = status, h = st.health || {};
    const active = ACTIVE.has(st.state);
    const label = { connecting: 'Connecting…', live: 'End Stream', reconnecting: 'End Stream', stopping: 'Ending…' }[st.state] || 'Go Live';
    $('#stream-label').textContent = st.state === 'live' ? 'LIVE' : st.state === 'reconnecting' ? 'Reconnecting' : label === 'End Stream' ? 'LIVE' : label;
    $('#stream-big-label').textContent = label;
    ['#btn-stream', '#btn-stream-big'].forEach(s => {
      $(s).classList.toggle('on', active);
      $(s).dataset.level = st.state === 'live' ? (h.level || 'good') : st.state === 'reconnecting' ? 'bad' : '';
    });
    $('#btn-stream-big').disabled = st.state === 'stopping';
    $('#stream-tab-dot').hidden = st.state !== 'live' && st.state !== 'reconnecting';
    // toolbar health: bitrate with a coloured dot
    const health = $('#stream-health');
    health.hidden = !active;
    health.className = 'stream-health ' + (st.state === 'live' ? (h.level || 'starting') : st.state === 'reconnecting' ? 'bad' : 'starting');
    health.textContent = st.state === 'live' ? `${mbps(h.kbps || 0)}${h.dropped ? ' · ' + h.dropped + ' dropped' : ''}`
      : st.state === 'reconnecting' ? `retry in ${st.retryIn != null ? st.retryIn : '…'} s` : '';
    health.title = st.state === 'live' ? `Bitrate ${h.kbps} kbps (target ${h.targetKbps}), ${h.fps} fps, speed ${h.speed}x, ${h.dropped} frames dropped` : '';
    $('#stream-kbps').textContent = active && h.kbps ? `${mbps(h.kbps)} / ${mbps(h.targetKbps || 0)}` : '–';
    $('#stream-fps').textContent = active && h.fps ? h.fps + ' fps' : '–';
    $('#stream-drops').textContent = active ? String(h.dropped || 0) : '–';
    $('#stream-drops').classList.toggle('warn', (h.dropped || 0) > 0);
    if (st.encoder) $('#stream-encoder').textContent = st.encoder;
    const msg = {
      idle: 'Not streaming', connecting: 'Connecting to ' + (st.destination || 'the server') + '…',
      live: `Live on ${st.destination || ''}` + (h.level === 'bad' ? ' · ⚠ the connection is struggling' : h.level === 'warn' ? ' · connection uneven' : ' · healthy'),
      reconnecting: `Connection lost: reconnecting in ${st.retryIn != null ? st.retryIn : '…'} s (attempt ${st.attempts})`,
      stopping: 'Ending the stream…', error: 'Stopped: ' + (st.error || '')
    }[st.state] || st.state;
    $('#stream-message').textContent = msg;
    $('#stream-message').title = st.detail || '';
    $('#stream-message').className = 'detect-status' + (st.state === 'error' || st.state === 'reconnecting' ? ' error' : st.state === 'live' ? ' listening' : '');
    clearInterval(timer);
    const tick = () => { $('#stream-time').textContent = fmt(st.liveSince ? (Date.now() - st.liveSince) / 1000 : 0); };
    tick();
    if (st.liveSince) timer = setInterval(tick, 500);
    $('#stream-time').classList.toggle('live', st.state === 'live');
  }

  function renderOptions() {
    $('#sel-stream-service').value = C.service;
    $('#stream-server').value = server();
    $('#stream-server').disabled = C.service !== 'custom' && !C.editServer;
    $('#stream-keystate').textContent = keys[C.service] ? '(a key is saved)' : '(no key saved)';
    $('#sel-stream-quality').value = C.quality;
    $('#chk-captions').checked = !!C.captions.enabled;
    $('#sel-cap-pos').value = C.captions.position;
    $('#cap-size').value = C.captions.fontSize;
    $('#sel-cap-lines').value = String(C.captions.lines);
  }

  function saveCaptions() {
    app.saveSettings();
    window.lw.setCaptionStyle(captionStyle());
  }

  // ------------------------------------------------------------------ wiring
  async function init(ctx) {
    document.getElementById('chk-stream-desktop').onchange = (e) => LWRecording.setDesktopAudio(e.target.checked);
    app = ctx;
    const s = app.settings();
    C = s.stream = Object.assign({}, DEFAULTS, s.stream || {});
    C.servers = Object.assign({}, C.servers || {});
    C.captions = Object.assign({}, DEFAULTS.captions, C.captions || {});
    const info = await window.lw.streamInfo();
    services = info.services; keys = info.keys;
    renderOptions();
    onStatus(info.status);
    window.lw.onStreamStatus(onStatus);

    $('#btn-stream').onclick = toggle;
    $('#btn-stream-big').onclick = toggle;
    $('#sel-stream-service').onchange = (e) => { C.service = e.target.value; app.saveSettings(); renderOptions(); };
    // a long press-free way to edit a preset server: double-click the box
    $('#stream-server').ondblclick = () => { C.editServer = true; renderOptions(); $('#stream-server').focus(); };
    $('#stream-server').onchange = (e) => { C.servers[C.service] = e.target.value.trim(); app.saveSettings(); };
    $('#btn-stream-key-save').onclick = async () => {
      const k = $('#stream-key').value.trim();
      if (!k) return app.toast('Paste the stream key first');
      try { keys = await window.lw.streamSetKey(C.service, k); $('#stream-key').value = ''; renderOptions(); app.toast('Stream key saved', 'ok'); }
      catch (e) { app.toast(e.message, 'error'); }
    };
    $('#btn-stream-key-clear').onclick = async () => { keys = await window.lw.streamSetKey(C.service, ''); renderOptions(); app.toast('Stream key removed'); };
    $('#sel-stream-quality').onchange = (e) => { C.quality = e.target.value; app.saveSettings(); };
    $('#chk-captions').onchange = (e) => { C.captions.enabled = e.target.checked; saveCaptions(); };
    $('#sel-cap-pos').onchange = (e) => { C.captions.position = e.target.value; saveCaptions(); };
    $('#cap-size').onchange = (e) => { C.captions.fontSize = Math.max(24, Math.min(90, +e.target.value || 44)); saveCaptions(); renderOptions(); };
    $('#sel-cap-lines').onchange = (e) => { C.captions.lines = +e.target.value || 2; saveCaptions(); };
  }

  window.LWStreaming = { init, start, stop, status: () => status };
})();
