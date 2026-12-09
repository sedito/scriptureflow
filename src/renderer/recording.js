// Recording module, control-window side: the Record tab, the toolbar Record button and timer,
// audio capture from the mixer input (sent to the main process for FFmpeg), level meters and
// the error banner. The recording itself runs in FFmpeg child processes (src/main/recorder.js).
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));

  const DEFAULTS = {
    mode: 'program', cameraId: '', cameraLabel: '', quality: '1920x1080@30', mbps: 8,
    split: true, remux: true, deleteMkv: false, isoSlides: 'full', avOffsetMs: 0, audioDeviceId: '',
    micGain: 1, desktopAudio: false, desktopGain: 1
  };
  const HINTS = {
    program: 'One file: the camera with the live slide as a lower third over it. With no camera chosen, it records the output exactly as shown.',
    iso: 'Two files: the clean camera, and the slides on their own, for editing later. Both carry the sound.',
    audio: 'An MP3 of the audio input.'
  };
  const ACTIVE = new Set(['starting', 'settling', 'recording', 'stopping']);

  let app = null, R = null;
  let status = { state: 'idle' };
  let tabActive = false;
  let camView = null;
  let timer = null;
  // audio.users: who needs the samples sent to the main process ('rec', 'stream')
  // The mix: the audio input (mixer, interface or mic) and/or the desktop sound, each with a volume.
  const audio = { ctx: null, streams: [], node: null, key: null, starting: null, users: new Set(), error: null,
    micGain: null, deskGain: null, micAn: null, deskAn: null };
  function setUse(name, on) { if (on) audio.users.add(name); else audio.users.delete(name); syncAudio(); }

  function fmtTime(sec) {
    sec = Math.max(0, Math.floor(sec));
    const p = n => String(n).padStart(2, '0');
    return `${p(Math.floor(sec / 3600))}:${p(Math.floor(sec / 60) % 60)}:${p(sec % 60)}`;
  }
  const gb = b => (b / 1024 ** 3).toFixed(1) + ' GB';
  const save = () => app.saveSettings();

  function recOpts() {
    const [size, fps] = R.quality.split('@');
    const [w, h] = size.split('x').map(Number);
    return {
      mode: R.mode, cameraId: R.cameraId, cameraLabel: R.cameraLabel, width: w, height: h, fps: +fps || 30,
      mbps: +R.mbps || 8, split: !!R.split, splitMinutes: +R.splitMinutes || 30, remux: !!R.remux, deleteMkv: !!R.deleteMkv,
      isoSlides: R.isoSlides, avOffsetMs: +R.avOffsetMs || 0
    };
  }

  function audioDevice() {
    if (R.audioDeviceId === 'none') return null;
    if (R.audioDeviceId) return R.audioDeviceId;
    const det = app.micDeviceId();
    return det === 'none' ? null : det || '';
  }
  // is any sound source chosen?
  const hasSound = () => audioDevice() !== null || !!R.desktopAudio;
  const mixKey = () => audioDevice() + '|' + (R.desktopAudio ? 'desk' : '');

  // the sound of everything playing on this computer (the main process answers with Windows loopback)
  async function desktopStream() {
    const s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    s.getVideoTracks().forEach(t => { t.stop(); s.removeTrack(t); });
    if (!s.getAudioTracks().length) throw new Error('Windows gave no desktop sound');
    return s;
  }

  // ------------------------------------------------------------------ audio capture + meters
  async function ensureAudio() {
    if (!hasSound()) { stopAudio(); return false; }
    const key = mixKey();
    if (audio.ctx && audio.key === key) return true;
    if (audio.starting) { await audio.starting; return ensureAudio(); }
    stopAudio();
    audio.starting = (async () => {
      const dev = audioDevice();
      const streams = [], errors = [];
      try {
        // open each source; one failing still leaves the other
        let mic = null, desk = null;
        if (dev !== null) {
          try {
            mic = await navigator.mediaDevices.getUserMedia({
              audio: {
                deviceId: dev ? { exact: dev } : undefined,
                echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 }
              }
            });
            streams.push(mic);
          } catch (e) { errors.push('Audio input: ' + (e.message || e.name)); }
        }
        if (R.desktopAudio) {
          try { desk = await desktopStream(); streams.push(desk); } catch (e) { errors.push('Desktop audio: ' + (e.message || e.name)); }
        }
        if (!streams.length) throw new Error(errors.join(' · ') || 'no sound source');
        const ctx = new AudioContext({ sampleRate: 48000 });
        await ctx.audioWorklet.addModule('rec-worklet.js');
        const node = new AudioWorkletNode(ctx, 'rec-tap', { numberOfInputs: 1, numberOfOutputs: 0, channelCountMode: 'explicit', channelCount: 2 });
        // each source: volume, then a level meter, then into the recorder tap (inputs add up)
        const chain = (stream, gainValue) => {
          const g = ctx.createGain(); g.gain.value = gainValue;
          const an = ctx.createAnalyser(); an.fftSize = 1024;
          ctx.createMediaStreamSource(stream).connect(g);
          g.connect(an); g.connect(node);
          return { g, an };
        };
        const m = mic ? chain(mic, +R.micGain || 0) : null;
        const d = desk ? chain(desk, +R.desktopGain || 0) : null;
        const buf = new Float32Array(1024);
        const peak = (an) => { if (!an) return 0; an.getFloatTimeDomainData(buf); let p = 0; for (const v of buf) { const a = v < 0 ? -v : v; if (a > p) p = a; } return p; };
        node.port.onmessage = (e) => {
          const { pcm, peakL, peakR } = e.data;
          showLevels(peakL, peakR, peak(audio.micAn), peak(audio.deskAn));
          if (audio.users.size) window.lw.recAudio(pcm);
        };
        Object.assign(audio, {
          ctx, streams, node, key, error: errors.length ? errors.join(' · ') : null,
          micGain: m && m.g, deskGain: d && d.g, micAn: m && m.an, deskAn: d && d.an
        });
        const lost = (what) => () => { if (audio.streams === streams) { audio.error = what + ' disconnected'; renderStatus(); } };
        if (mic) mic.getAudioTracks().forEach(t => { t.onended = lost('Audio input'); });
        if (desk) desk.getAudioTracks().forEach(t => { t.onended = lost('Desktop audio'); });
        renderSources();
        return true;
      } catch (e) {
        streams.forEach(s => s.getTracks().forEach(t => t.stop()));
        audio.error = e.message || e.name;
        stopAudio();
        return false;
      } finally {
        audio.starting = null;
      }
    })();
    return audio.starting;
  }

  function stopAudio() {
    if (audio.node) { audio.node.port.onmessage = null; try { audio.node.disconnect(); } catch { /* gone */ } }
    if (audio.ctx) audio.ctx.close().catch(() => {});
    audio.streams.forEach(s => s.getTracks().forEach(t => { t.onended = null; t.stop(); }));
    Object.assign(audio, { ctx: null, streams: [], node: null, key: null, micGain: null, deskGain: null, micAn: null, deskAn: null });
    showLevels(0, 0, 0, 0);
  }

  // a source was switched: reopen the mix (while recording or streaming this drops a moment of sound)
  function reopen() { save(); renderSources(); if (audio.users.size) ensureAudio(); else { stopAudio(); syncAudio(); } }
  function setDesktopAudio(on) { R.desktopAudio = !!on; reopen(); }

  // volume changes apply at once, without reopening the devices
  function setGain(which, v) {
    const g = which === 'mic' ? audio.micGain : audio.deskGain;
    if (g && audio.ctx) g.gain.setTargetAtTime(v, audio.ctx.currentTime, 0.03);
  }

  function renderSources() {
    if (!R) return;
    const pctTxt = v => Math.round((+v || 0) * 100) + '%';
    $('#rec-mic-gain').value = R.micGain; $('#rec-mic-gainv').textContent = pctTxt(R.micGain);
    $('#rec-desk-gain').value = R.desktopGain; $('#rec-desk-gainv').textContent = pctTxt(R.desktopGain);
    $('#chk-rec-desktop').checked = !!R.desktopAudio;
    const sd = document.getElementById('chk-stream-desktop');     // the same switch in the Stream tab
    if (sd) sd.checked = !!R.desktopAudio;
    $('#rec-mic-gain').closest('.rec-src').classList.toggle('off', audioDevice() === null);
    $('#rec-desk-row').classList.toggle('off', !R.desktopAudio);
    $('#rec-desk-gain').disabled = !R.desktopAudio;
    $('#rec-mic-gain').disabled = audioDevice() === null;
    $('#rec-desk-hint').hidden = !R.desktopAudio;
  }

  // keep capturing while the tab is open (meters) or while recording
  function syncAudio() {
    if (tabActive || ACTIVE.has(status.state) || audio.users.size) ensureAudio();
    else stopAudio();
  }

  let peakHold = 0;
  function showLevels(l, r, mic, desk) {
    const pct = v => v > 0 ? Math.max(0, Math.min(100, (20 * Math.log10(v) + 60) / 60 * 100)) : 0;
    $('#rec-mic-level').style.width = pct(mic || 0) + '%';
    $('#rec-desk-level').style.width = pct(desk || 0) + '%';
    $('#rec-level-l').style.width = pct(l) + '%';
    $('#rec-level-r').style.width = pct(r) + '%';
    // the small meter in the toolbar (shown while recording)
    $('#rec-mini-l').style.height = pct(l) + '%';
    $('#rec-mini-r').style.height = pct(r) + '%';
    const p = Math.max(l, r);
    peakHold = Math.max(p, peakHold * 0.92);
    $('#rec-db').textContent = peakHold > 0.0005 ? (20 * Math.log10(peakHold)).toFixed(0) + ' dB' : '– dB';
    $('#rec-db').classList.toggle('clip', peakHold > 0.97);
    $('#rec-stats').classList.toggle('clip', peakHold > 0.97);
  }

  // ------------------------------------------------------------------ devices
  async function refreshDevices() {
    let cams = [];
    try { cams = await LWRender.listCameras(); } catch { /* none */ }
    const cs = $('#sel-rec-cam');
    cs.innerHTML = '<option value="">No camera (record the output as shown)</option>' +
      cams.map(c => `<option value="${LWRender.esc(c.id)}">${LWRender.esc(c.label)}</option>`).join('');
    // match by id, else by name (ids change when a capture card moves port)
    const byId = cams.find(c => c.id === R.cameraId) || cams.find(c => c.label && c.label === R.cameraLabel);
    cs.value = byId ? byId.id : '';
    if (byId && byId.id !== R.cameraId) { R.cameraId = byId.id; save(); }

    let mics = [];
    try { mics = await LWDetect.listMics(); } catch { /* none */ }
    const as = $('#sel-rec-audio');
    as.innerHTML = '<option value="">Same as Verse Detection</option>' +
      mics.map(m => `<option value="${LWRender.esc(m.id)}">${LWRender.esc(m.label)}</option>`).join('') +
      '<option value="none">None</option>';
    as.value = R.audioDeviceId === 'none' || mics.some(m => m.id === R.audioDeviceId) ? R.audioDeviceId : '';
    showCamera();
    renderSources();
  }

  function showCamera() {
    if (camView) { camView.release(); camView = null; }
    const tile = $('#rec-cam-tile');
    tile.innerHTML = '';
    if (!R.cameraId && !R.cameraLabel) { tile.innerHTML = '<div class="rec-cam-empty">No camera</div>'; return; }
    if (!tabActive) return;
    camView = LWRender.cameraVideo(R.cameraId, R.cameraLabel, 'contain');
    tile.appendChild(camView.el);
  }

  function applyLowerThirdCamera() {
    const s = app.settings();
    const lt = s.lowerThird = Object.assign({}, s.lowerThird || {});
    if ($('#chk-lt-camera').checked && (R.cameraId || R.cameraLabel)) {
      Object.assign(lt, { background: 'camera', cameraId: R.cameraId, cameraLabel: R.cameraLabel });
    } else {
      lt.background = 'chroma';
    }
    save();
    app.pushOutput();
    app.refreshPanes();
  }

  // ------------------------------------------------------------------ start / stop
  async function start() {
    if (ACTIVE.has(status.state)) return;
    const opts = recOpts();
    if (opts.mode === 'iso' && !opts.cameraId && !opts.cameraLabel) { app.toast('ISO recording needs a camera: choose one in the Record tab', 'error'); return; }
    let disk = null;
    try { disk = await window.lw.recDisk(opts); } catch { /* checked again in main */ }
    // warn when the drive has under 20 GB free, or room for less than 2 hours at these settings
    const LOW_DISK = 20 * 1024 ** 3;      // the same "GB" the message shows
    if (disk && disk.free != null && (disk.free < LOW_DISK || (disk.hours != null && disk.hours < 2))) {
      const left = disk.hours == null ? '' : ` That is about ${disk.hours < 1 ? Math.round(disk.hours * 60) + ' minutes' : disk.hours.toFixed(1) + ' hours'} of recording at these settings.`;
      const ok = await app.confirmBox(`Low disk space: only ${gb(disk.free)} free on the recordings drive${disk.dir ? ' (' + disk.dir + ')' : ''}, less than the recommended 20 GB.${left} Free up space or choose another folder in the Record tab. Start anyway?`, 'Start recording');
      if (!ok) return;
    }
    let withAudio = false;
    if (hasSound()) {
      withAudio = await ensureAudio();
      if (!withAudio) {
        if (opts.mode === 'audio') { app.toast('Sound unavailable: ' + (audio.error || 'no device'), 'error'); return; }
        const ok = await app.confirmBox(`The sound could not be opened (${audio.error || 'no device'}). Record without sound?`, 'Record without sound');
        if (!ok) return;
      } else if (audio.error) {
        // one of two sources failed
        const ok = await app.confirmBox(`${audio.error}. Record with the other sound only?`, 'Start recording');
        if (!ok) return;
      }
    } else if (opts.mode === 'audio') {
      app.toast('Choose an audio input or turn on Desktop audio for audio-only recording', 'error'); return;
    }
    opts.audio = withAudio;
    opts.title = R.title || ''; opts.preacher = R.preacher || ''; opts.schedule = app.scheduleName ? app.scheduleName() : '';
    setUse('rec', withAudio);
    hideBanner();
    status = { state: 'starting', message: 'Starting…' };
    renderStatus();
    const r = await window.lw.recStart(opts);
    if (!r.ok) {
      setUse('rec', false);
      status = Object.assign({}, status, { state: 'error', error: r.error });
      renderStatus();
    }
  }

  async function stop() {
    if (!ACTIVE.has(status.state) || status.state === 'stopping') return;
    const r = await window.lw.recStop();
    setUse('rec', false);
    if (!r.ok) app.toast('Stop failed: ' + r.error, 'error');
  }

  function toggle() { if (ACTIVE.has(status.state)) stop(); else start(); }

  // ------------------------------------------------------------------ status display
  function onStatus(st) {
    status = st;
    if (!ACTIVE.has(st.state)) audio.users.delete('rec');
    renderStatus();
    syncAudio();
  }

  function elapsed() { return status.startedAt && status.state === 'recording' ? (Date.now() - status.startedAt) / 1000 : 0; }

  function tickTimer() {
    const t = fmtTime(elapsed());
    $('#rec-timer').textContent = t;
    $('#rec-time').textContent = t;
  }

  function hideBanner() { $('#rec-banner').hidden = true; }

  function renderStatus() {
    const st = status;
    const active = ACTIVE.has(st.state);
    const rec = st.state === 'recording';
    $('#btn-rec').classList.toggle('on', active);
    $('#rec-label').textContent = active ? (st.state === 'stopping' ? 'Saving…' : st.state === 'recording' ? 'Stop' : 'Starting…') : 'Record';
    $('#btn-rec-big').classList.toggle('on', active);
    $('#rec-big-label').textContent = active ? (st.state === 'stopping' ? 'Saving…' : st.state === 'recording' ? 'Stop Recording' : 'Starting…') : 'Start Recording';
    $('#btn-rec-big').disabled = st.state === 'stopping' || st.state === 'starting' || st.state === 'settling';
    $('#rec-timer').hidden = !active;
    $('#rec-stats').hidden = !active;
    $('#rec-stats').classList.toggle('noaudio', !audio.users.has('rec'));
    $('#rec-cpu-mini').textContent = 'CPU ' + (st.cpu != null && rec ? st.cpu + '%' : '–');
    $('#rec-cpu-mini').className = 'rec-cpu-mini' + (rec && st.cpu > 95 ? ' bad' : rec && st.cpu > 85 ? ' warn' : '');
    $('#rec-timer').classList.toggle('live', rec);
    $('#rec-time').classList.toggle('live', rec);
    $('#record-dot').hidden = !rec;
    clearInterval(timer);
    if (rec) timer = setInterval(tickTimer, 500);
    tickTimer();

    if (st.encoder) $('#rec-encoder').textContent = st.encoder;
    $('#rec-cpu').textContent = st.cpu != null ? st.cpu + ' %' : '–';
    $('#rec-cpu').classList.toggle('warn', st.cpu > 85);
    if (st.free != null) $('#rec-disk').textContent = gb(st.free) + ' free';
    const jobs = st.jobs || [];
    $('#rec-frames').textContent = rec && jobs.length && st.mode !== 'audio'
      ? jobs.map(j => `${Math.round(j.fps)} fps` + (j.drop + j.skipped ? `, ${j.drop + j.skipped} dropped` : '')).join(' · ')
      : '–';
    let msg = st.message || '';
    if (st.state === 'recording') msg = `Recording ${{ program: 'Program', iso: 'ISO (camera + slides)', audio: 'audio only' }[st.mode] || ''}` + (audio.error ? ` · ⚠ ${audio.error}` : '');
    else if (st.state === 'error') msg = 'Recording stopped';
    else if (!msg) msg = 'Ready';
    $('#rec-message').textContent = msg;
    $('#rec-message').className = 'detect-status' + (st.state === 'error' ? ' error' : rec ? ' listening' : '');

    if (st.state === 'error' && st.error) {
      $('#rec-banner-text').textContent = 'Recording stopped: ' + st.error;
      $('#rec-banner').hidden = false;
    }
    const files = st.files || [];
    $('#rec-files').innerHTML = files.map(f => `<li title="Show in folder" data-f="${LWRender.esc(f)}">${LWRender.esc(f.split(/[\\/]/).pop())}</li>`).join('');
    $$('#rec-files li').forEach(li => li.onclick = () => window.lw.recShowFile(li.dataset.f));
    if (st.dir) $('#rec-folder').textContent = st.dir;
  }

  function renderOptions() {
    $$('#seg-rec-mode button').forEach(b => b.classList.toggle('active', b.dataset.rmode === R.mode));
    $('#rec-mode-hint').textContent = HINTS[R.mode];
    $$('.col-rec-opts [data-video]').forEach(el => el.hidden = R.mode === 'audio');
    $$('.col-rec-opts [data-iso]').forEach(el => el.hidden = R.mode !== 'iso');
    $('#sel-rec-quality').value = R.quality;
    $('#rec-mbps').value = R.mbps;
    $('#sel-rec-iso').value = R.isoSlides;
    $('#rec-offset').value = R.avOffsetMs;
    $('#rec-title').value = R.title || '';
    $('#rec-preacher').value = R.preacher || '';
    $('#chk-rec-split').checked = !!R.split;
    $('#chk-rec-remux').checked = !!R.remux;
    $('#chk-rec-delmkv').checked = !!R.deleteMkv;
    $('#chk-rec-delmkv').disabled = !R.remux;
    const lt = app.settings().lowerThird || {};
    $('#chk-lt-camera').checked = lt.background === 'camera';
  }

  // ------------------------------------------------------------------ wiring
  async function init(ctx) {
    app = ctx;
    const s = app.settings();
    R = s.recording = Object.assign({}, DEFAULTS, s.recording || {});
    renderOptions();

    $('#btn-rec').onclick = toggle;
    $('#btn-rec-big').onclick = toggle;
    $('#btn-rec-restart').onclick = () => { hideBanner(); start(); };
    $('#btn-rec-dismiss').onclick = hideBanner;
    $('#btn-rec-folder').onclick = () => window.lw.recOpenFolder();
    $('#btn-rec-open').onclick = () => window.lw.recOpenFolder();
    $('#btn-rec-cam-refresh').onclick = refreshDevices;
    $$('#seg-rec-mode button').forEach(b => b.onclick = () => {
      if (ACTIVE.has(status.state)) { app.toast('Stop the recording to change the mode', 'error'); return; }
      R.mode = b.dataset.rmode; save(); renderOptions();
    });
    const bind = (sel, key, conv) => { $(sel).onchange = (e) => { R[key] = conv(e.target); save(); renderOptions(); }; };
    bind('#sel-rec-quality', 'quality', t => t.value);
    bind('#rec-mbps', 'mbps', t => Math.max(2, Math.min(50, +t.value || 8)));
    bind('#sel-rec-iso', 'isoSlides', t => t.value);
    bind('#rec-title', 'title', t => t.value.trim());
    bind('#rec-preacher', 'preacher', t => t.value.trim());
    window.lw.archiveList('').then(list => {
      const names = [...new Set(list.map(x => x.preacher).filter(Boolean))];
      $('#rec-preacher-list').innerHTML = names.map(n => `<option value="${LWRender.esc(n)}">`).join('');
    }).catch(() => {});
    bind('#rec-offset', 'avOffsetMs', t => Math.max(-2000, Math.min(2000, Math.round(+t.value || 0))));
    bind('#chk-rec-split', 'split', t => t.checked);
    bind('#chk-rec-remux', 'remux', t => t.checked);
    bind('#chk-rec-delmkv', 'deleteMkv', t => t.checked);
    $('#sel-rec-cam').onchange = (e) => {
      const opt = e.target.selectedOptions[0];
      R.cameraId = e.target.value; R.cameraLabel = e.target.value ? opt.textContent : '';
      save(); showCamera();
      if ($('#chk-lt-camera').checked) applyLowerThirdCamera();
    };
    $('#chk-lt-camera').onchange = () => {
      if ($('#chk-lt-camera').checked && !R.cameraId && !R.cameraLabel) {
        app.toast('Choose a camera first', 'error'); $('#chk-lt-camera').checked = false; return;
      }
      applyLowerThirdCamera();
    };
    // changing a source while recording or streaming reopens the mix, which can drop a moment of sound
    $('#sel-rec-audio').onchange = (e) => { R.audioDeviceId = e.target.value; reopen(); };
    $('#chk-rec-desktop').onchange = (e) => setDesktopAudio(e.target.checked);
    $('#rec-mic-gain').oninput = (e) => { R.micGain = +e.target.value; setGain('mic', R.micGain); renderSources(); };
    $('#rec-desk-gain').oninput = (e) => { R.desktopGain = +e.target.value; setGain('desk', R.desktopGain); renderSources(); };
    $('#rec-mic-gain').onchange = $('#rec-desk-gain').onchange = save;
    renderSources();

    window.lw.onRecStatus(onStatus);
    const info = await window.lw.recInfo();
    $('#rec-folder').textContent = info.rootDir;
    if (!info.available) {
      $('#rec-encoder').textContent = 'FFmpeg missing';
      $('#btn-rec').disabled = true; $('#btn-rec-big').disabled = true;
      $('#rec-message').textContent = 'FFmpeg is not installed: run "npm run setup-assets"';
    } else {
      $('#rec-encoder').textContent = 'detected when you start';
    }
    if (info.status) onStatus(info.status);
    window.lw.recDisk(recOpts()).then(d => { if (d && d.free != null) $('#rec-disk').textContent = gb(d.free) + ' free'; }).catch(() => {});
  }

  function onTab(active) {
    tabActive = active;
    if (active) refreshDevices();
    else if (camView) { camView.release(); camView = null; $('#rec-cam-tile').innerHTML = ''; }
    syncAudio();
  }

  // for the stream: open the mixer input and send it; returns false if there is no audio
  async function useAudio(name, on) {
    if (!on) { setUse(name, false); return false; }
    if (!hasSound()) return false;
    const ok = await ensureAudio();
    if (ok) setUse(name, true);
    return ok;
  }

  window.LWRecording = {
    init, onTab, start, stop, status: () => status, useAudio, setDesktopAudio,
    settings: () => R, audioError: () => audio.error
  };
})();
