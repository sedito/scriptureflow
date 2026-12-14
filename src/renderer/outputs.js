// Control window: display roles (Projector / Stage / none), the Stream output (window + NDI),
// the Stage tab (sermon timer, booth message, preview of the confidence monitor) and the phone
// remote (settings, QR code, and the commands phones send).
(function () {
  'use strict';
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  let app = null, S = null;
  let preview = null, previewOn = false;
  let outStatus = null;
  let remoteStatus = null;

  // ------------------------------------------------------------------ displays + stream output
  function roleOf(d) {
    const r = S.settings.outputs.roles[String(d.id)];
    if (r) return r;
    // nothing chosen yet: the projector goes on the remembered display, or the first secondary one
    const anyRole = Object.values(S.settings.outputs.roles).some(x => x === 'projector' || x === 'stage');
    if (anyRole) return 'none';
    const fallback = S.displays.find(x => x.id === S.settings.displayId) || S.displays.find(x => !x.primary);
    return fallback && fallback.id === d.id ? 'projector' : 'none';
  }

  function renderButton() {
    const b = $('#btn-displays');
    if (!b || !S || !S.displays) return;
    const parts = [];
    S.displays.forEach((d, i) => {
      const r = roleOf(d);
      if (r === 'projector') parts.push('P' + (i + 1));
      if (r === 'stage') parts.push('S' + (i + 1));
    });
    const st = S.settings.outputs.stream;
    if (st.window || st.ndi) parts.push(st.ndi ? 'NDI' : 'Stream');
    b.querySelector('.lbl').textContent = 'Displays' + (parts.length ? ' · ' + parts.join(' ') : '');
    b.title = S.displays.map((d, i) => `${i + 1}: ${d.label.replace(/^\d+:\s*/, '')} → ${{ projector: 'Projector', stage: 'Stage display', none: '—' }[roleOf(d)]}`).join('\n') +
      (st.window ? '\nStream output window' : '') + (st.ndi ? `\nNDI source “${st.ndiName}”` : '');
    const ndiBad = st.ndi && outStatus && outStatus.ndi && outStatus.ndi.state === 'error';
    b.classList.toggle('warn-outline', !!ndiBad);
  }

  function ndiText(n) {
    if (!n) return '';
    if (n.state === 'on') return `On: ${n.connections ? n.connections + ' receiver' + (n.connections === 1 ? '' : 's') + ' connected' : 'waiting for OBS/vMix to connect (if OBS shows the name but a black picture, check Windows Firewall below)'}`;
    if (n.state === 'starting') return 'Starting…';
    if (n.state === 'error') return n.error || 'Error';
    return n.found ? 'Off' : 'Off · the NDI Runtime is not installed (free NDI Tools from ndi.video)';
  }

  // Windows Firewall: OBS on another PC sees the NDI name even when the firewall blocks the picture
  let fwState = null;
  function firewallText(f) {
    if (!f) return 'Checking Windows Firewall…';
    const net = f.network ? ` (this network is marked ${f.network})` : '';
    // Non-Windows: there is no per-app firewall rule to manage.
    if (f.state === 'na') return '✓ If macOS asks to allow incoming connections, click Allow so OBS, vMix and phones on the network can connect.';
    return {
      allowed: '✓ Windows Firewall lets other devices connect to ScriptureFlow' + net + '.',
      blocked: '⚠ Windows Firewall blocks other devices' + net + ': OBS sees the NDI name but gets a black picture, and phones can\'t connect.',
      none: '⚠ ScriptureFlow is not allowed through Windows Firewall yet' + net + ': other devices may see the NDI name but get a black picture.',
      'other-network': '⚠ ScriptureFlow is allowed on other networks, not on this one' + net + ': other devices get a black picture.',
      unknown: 'Could not read the Windows Firewall settings.'
    }[f.state] || '';
  }
  async function drawFirewall(body, fresh) {
    const t = $('#fw-text', body), b = $('#fw-allow', body);
    if (!t) return;
    if (fresh || !fwState) { t.textContent = firewallText(null); fwState = await window.lw.firewallCheck(); }
    if (!body.isConnected) return;
    t.textContent = firewallText(fwState);
    const fine = fwState.state === 'allowed' || fwState.state === 'na';
    t.className = 'hint ' + (fine ? 'ok-text' : fwState.state === 'unknown' ? '' : 'warn-text');
    b.hidden = fine;
  }
  async function allowFirewall(body) {
    const b = $('#fw-allow', body);
    b.disabled = true; b.textContent = 'Waiting for Windows…';
    app.toast('Windows asks for permission: click Yes');
    fwState = await window.lw.firewallAllow();
    b.disabled = false; b.textContent = 'Allow ScriptureFlow through the firewall';
    drawFirewall(body);
    if (fwState.state === 'allowed') app.toast('Other devices can now connect: in OBS, pick the NDI source again', 'ok');
    else if (fwState.declined) app.toast('Windows did not give permission. Ask whoever looks after this PC to click Yes, or allow ScriptureFlow in Windows Security → Firewall.', 'error');
  }

  function displaysDialog() {
    const roles = {};
    S.displays.forEach(d => { roles[d.id] = roleOf(d); });
    const st = Object.assign({}, S.settings.outputs.stream);
    let mdl = null;
    const onStatus = (s) => { if (mdl && mdl.body.isConnected) { const el = $('#ndi-state', mdl.body); if (el) el.textContent = ndiText(s.ndi); } };
    mdl = app.modal({
      title: 'Displays and outputs',
      build: (b) => {
        b.innerHTML = `
          <div class="section-title">Displays</div>
          <table class="roles">
            ${S.displays.map((d, i) => `<tr><td>${app.esc(d.label)}</td><td>
              <select data-d="${d.id}">
                <option value="projector" ${roles[d.id] === 'projector' ? 'selected' : ''}>Projector (slides)</option>
                <option value="stage" ${roles[d.id] === 'stage' ? 'selected' : ''}>Stage display (confidence monitor)</option>
                <option value="none" ${roles[d.id] === 'none' ? 'selected' : ''}>None</option>
              </select></td></tr>`).join('')}
          </table>
          <p class="hint">Several displays can show the projector. The stage display shows the current and next slide, the sermon timer and messages from the booth (Stage tab). <b>Output On</b> opens them all; a display with this window on it still works but covers it.</p>
          <div class="section-title">Stream output and NDI (for OBS / vMix)</div>
          <p class="hint" style="margin-top:0">The Stream output window is always the lower third: lyrics and verses in a bar on the key colour, no photos or videos. NDI can send the same lower third, or the full screen exactly as the projector shows it.</p>
          <label class="check"><input type="checkbox" id="so-window" ${st.window ? 'checked' : ''}> Open a <b>Stream output</b> window on the key colour (capture it with Window Capture and a Chroma Key filter)</label>
          <label class="check"><input type="checkbox" id="so-ndi" ${st.ndi ? 'checked' : ''}> Send it over <b>NDI</b> to OBS (DistroAV plugin), vMix or other NDI software on the network</label>
          <div class="row">
            <label class="field">NDI source name<input type="text" id="so-name" value="${app.esc(st.ndiName)}" maxlength="40"></label>
            <label class="field">NDI picture<select id="so-content">
              <option value="full" ${st.ndiContent !== 'lowerthird' ? 'selected' : ''}>Full screen (what the projector shows)</option>
              <option value="lowerthird" ${st.ndiContent === 'lowerthird' ? 'selected' : ''}>Lower third only (words in a bar)</option></select></label>
            <label class="field">Lower-third background<select id="so-bg" ${st.ndiContent !== 'lowerthird' ? 'disabled' : ''}>
              <option value="transparent" ${st.background === 'transparent' ? 'selected' : ''}>Transparent (no keying needed)</option>
              <option value="green" ${st.background !== 'transparent' ? 'selected' : ''}>Key colour (green)</option></select></label>
            <label class="field">Size<select id="so-size">
              <option value="1920x1080" ${st.size === '1920x1080' ? 'selected' : ''}>1920×1080</option>
              <option value="1280x720" ${st.size === '1280x720' ? 'selected' : ''}>1280×720</option></select></label>
          </div>
          <div class="hint">NDI: <span id="ndi-state">${app.esc(ndiText(outStatus && outStatus.ndi))}</span></div>
          <div class="fw-row"><span class="hint" id="fw-text"></span>
            <button id="fw-allow" hidden title="Adds a Windows Firewall rule so OBS, vMix and phones on the network can connect. Windows asks for permission once.">Allow ScriptureFlow through the firewall</button></div>`;
        $('#so-content', b).onchange = (e) => { $('#so-bg', b).disabled = e.target.value !== 'lowerthird'; };
        $('#fw-allow', b).onclick = () => allowFirewall(b);
        drawFirewall(b, true);
      },
      buttons: [{ label: 'Cancel' }, {
        label: 'Save', cls: 'primary', onClick: async () => {
          const body = mdl.body;
          $$('select[data-d]', body).forEach(s => { S.settings.outputs.roles[s.dataset.d] = s.value; });
          const prj = S.displays.find(d => S.settings.outputs.roles[d.id] === 'projector');
          if (prj) S.settings.displayId = prj.id;
          const next = {
            window: $('#so-window', body).checked, ndi: $('#so-ndi', body).checked,
            ndiName: $('#so-name', body).value.trim().replace(/[^\w .()-]/g, '') || 'ScriptureFlow',
            background: $('#so-bg', body).value, size: $('#so-size', body).value, ndiContent: $('#so-content', body).value
          };
          S.settings.outputs.stream = next;
          app.saveSettings();
          renderButton();
          applyStream();
          if (S.projectorOpen) await app.setProjector(true);
          app.toast('Displays saved', 'ok');
        }
      }],
      onClose: () => { mdl = null; }
    });
    statusListeners.push(onStatus);
  }
  const statusListeners = [];

  async function applyStream() {
    try { outStatus = await window.lw.setStreamOutput(S.settings.outputs.stream); } catch (e) { app.toast(e.message, 'error'); }
    renderButton();
    if (outStatus && outStatus.ndi && outStatus.ndi.state === 'error' && S.settings.outputs.stream.ndi) app.toast(outStatus.ndi.error, 'error');
  }

  // ------------------------------------------------------------------ stage tab: timer + message
  const T = () => S.stage.timer;
  function fmt(sec) { return LWStage.fmt(sec); }

  function timerReset() {
    const t = T();
    t.duration = Math.max(60, Math.round((+S.settings.stage.minutes || 30) * 60));
    t.warn = Math.max(0, Math.round((+S.settings.stage.warnMinutes || 0) * 60));
    t.remaining = t.duration; t.running = false; t.endsAt = 0;
    app.pushOutput(); renderTimer();
  }
  function timerStart() {
    const t = T();
    if (t.running) return;
    t.endsAt = Date.now() + t.remaining * 1000; t.running = true;
    app.pushOutput(); renderTimer();
  }
  function timerPause() {
    const t = T();
    if (!t.running) return;
    t.remaining = Math.round((t.endsAt - Date.now()) / 1000); t.running = false;
    app.pushOutput(); renderTimer();
  }
  function timerAdd(sec) {
    const t = T();
    if (t.running) t.endsAt += sec * 1000; else t.remaining += sec;
    app.pushOutput(); renderTimer();
  }
  function renderTimer() {
    const t = T();
    const left = t.running ? (t.endsAt - Date.now()) / 1000 : t.remaining;
    const el = $('#st-timer-show');
    if (!el) return;
    el.textContent = fmt(left) + (t.running ? '' : ' ❚❚');
    el.className = 'stage-timer' + (left < 0 ? ' over' : left <= t.warn ? ' warn' : '');
    $('#stage-dot').hidden = !t.running && !S.stage.message;
    renderSermonButton(left);
  }

  // the Sermon Timer button in the header: on while the stage display shows the timer full screen
  function renderSermonButton(left) {
    const b = $('#btn-sermon');
    if (!b) return;
    const t = T(), on = S.stage.onLive === 'full';
    b.classList.toggle('on', on);
    b.classList.toggle('warn', on && left >= 0 && left <= t.warn);
    b.classList.toggle('over', on && left < 0);
    $('#sermon-label').textContent = on ? fmt(left) + (t.running ? '' : ' ❚❚') : 'Sermon Timer';
  }
  function sermonButton() {
    if (S.stage.onLive === 'full') { setOnLive('off'); app.toast('Stage display back to normal: the sermon timer keeps running in its corner'); }
    else {
      timerStart();
      setOnLive('full');
    }
    renderTimer();
  }

  // where the sermon timer shows: 'off' (top of the stage display), 'full' (the stage display shows
  // only the timer, full screen; no window is opened) or 'corner' (also over the slides on the live screen)
  function setOnLive(v) {
    S.stage.onLive = ['corner', 'full'].includes(v) ? v : 'off';
    const sel = $('#st-onlive');
    if (sel) sel.value = S.stage.onLive;
    app.pushOutput();
    const idle = !T().running && T().remaining === T().duration;
    if (S.stage.onLive === 'full') {
      const hasStage = S.displays.some(d => roleOf(d) === 'stage');
      app.toast(hasStage ? 'The stage display shows the timer full screen' + (idle ? ': press ▶ Start when the sermon begins' : '')
        : 'No display has the Stage role yet: click Displays… to choose one. The preview shows what it will show.');
    } else if (S.stage.onLive === 'corner' && idle) app.toast('The timer is on the live screen: press ▶ Start when the sermon begins');
  }

  function setMessage(m) {
    S.stage.message = String(m || '').trim().slice(0, 120);
    $('#st-msg').value = S.stage.message;
    app.pushStage(); renderTimer();
  }

  function onStage(st) { if (preview && previewOn) preview.update(st); }

  // how scriptures look on the stage display: plain, the live screen's theme, or any theme
  function fillScriptureLook() {
    const sel = $('#st-scrlook');
    if (!sel) return;
    const cur = S.settings.stage.scriptureLook || '';
    const opts = [['', 'Plain: white words on black'], ['live', 'Same theme as the live screen'], ...S.themes.map(t => [t.id, 'Theme: ' + t.name])];
    sel.innerHTML = opts.map(([v, l]) => `<option value="${app.esc(v)}" ${v === cur ? 'selected' : ''}>${app.esc(l)}</option>`).join('');
    if (sel.value !== cur) sel.value = '';
  }

  function onTab(active) {
    previewOn = active;
    if (active) {
      if (!preview) preview = new LWStage.Display($('#stage-preview'));
      fillScriptureLook();
      preview.update(app.stageState());
      const hasStage = S.displays.some(d => roleOf(d) === 'stage');
      $('#st-hint').textContent = hasStage
        ? 'The preview on the right shows the stage display. Messages and the timer also work from the phone remote (📱).'
        : 'No display has the Stage role yet: click Displays… at the top to choose one. The preview on the right shows what it would show.';
    }
  }

  // ------------------------------------------------------------------ phone remote
  function newPin() { return String(Math.floor(1000 + Math.random() * 9000)); }

  async function applyRemote() {
    const r = S.settings.remote;
    try { remoteStatus = await window.lw.remoteConfigure({ enabled: r.enabled, port: r.port, pin: r.pin }); }
    catch (e) { remoteStatus = { running: false, error: e.message, addresses: [] }; app.toast(e.message, 'error'); }
    renderRemoteButton();
    return remoteStatus;
  }

  function renderRemoteButton() {
    const b = $('#btn-remote');
    const on = remoteStatus && remoteStatus.running;
    b.classList.toggle('on-soft', !!on);
    b.title = on ? `Phone remote on (${remoteStatus.phones || 0} phone${remoteStatus.phones === 1 ? '' : 's'} connected)` : 'Phone remote: control ScriptureFlow from a phone on the church Wi-Fi';
  }

  function remoteDialog() {
    const r = S.settings.remote;
    let mdl = null;
    const draw = async () => {
      if (!mdl) return;
      const b = mdl.body;
      const st = remoteStatus || {};
      const addrs = st.addresses || [];
      const chosen = addrs.find(a => a.address === r.address) || addrs[0];
      $('#rm-status', b).innerHTML = !r.enabled ? 'Off' : st.running
        ? `On · port ${st.port} · ${st.phones || 0} phone${st.phones === 1 ? '' : 's'} connected` : '⚠ ' + app.esc(st.error || 'Not running');
      $('#rm-addr', b).innerHTML = addrs.map(a => `<option value="${a.address}" ${chosen && a.address === chosen.address ? 'selected' : ''}>${app.esc(a.name)} · ${a.address}${a.wifi ? ' (Wi-Fi)' : ''}</option>`).join('') || '<option>No network connection</option>';
      const qr = $('#rm-qr', b);
      if (r.enabled && st.running && chosen) {
        $('#rm-url', b).textContent = chosen.url;
        qr.innerHTML = `<img alt="QR code" src="${await window.lw.remoteQr(chosen.url)}">`;
      } else { $('#rm-url', b).textContent = ''; qr.innerHTML = '<div class="hint">Turn the remote on to see the QR code.</div>'; }
    };
    mdl = app.modal({
      title: 'Phone remote',
      build: (b) => {
        b.innerHTML = `
          <div class="remote-grid">
            <div>
              <label class="check"><input type="checkbox" id="rm-on" ${r.enabled ? 'checked' : ''}> Let phones on this network control ScriptureFlow</label>
              <div class="row"><label class="field">PIN<input type="text" id="rm-pin" value="${app.esc(r.pin)}" maxlength="4" inputmode="numeric" style="width:90px;font-size:20px;letter-spacing:4px"></label>
                <button id="rm-newpin">New PIN</button>
                <label class="field">Port<input type="number" id="rm-port" value="${r.port}" min="1024" max="65535" style="width:100px"></label></div>
              <label class="field">Network (the church Wi-Fi)<select id="rm-addr"></select></label>
              <div class="hint" id="rm-status"></div>
              <p class="hint">Scan the code with the phone's camera, or type the address. The phone shows what you see here: the live output, this screen, Preview and Live with their slides and the schedule, with Next/Back, Go Live, Logo, Clear, the sermon timer and stage messages. The phone must be on the same network as this PC. If Windows asks, allow ScriptureFlow on <b>private</b> networks.</p>
              <div class="fw-row"><span class="hint" id="fw-text"></span>
                <button id="fw-allow" hidden title="Adds a Windows Firewall rule so phones, OBS and vMix on the network can connect. Windows asks for permission once.">Allow ScriptureFlow through the firewall</button></div>
            </div>
            <div class="rm-qrbox"><div id="rm-qr"></div><div class="rm-url" id="rm-url"></div></div>
          </div>`;
        const apply = async () => {
          const pin = $('#rm-pin', b).value.trim();
          if (!/^\d{4}$/.test(pin)) { app.toast('The PIN must be 4 digits', 'error'); return; }
          r.pin = pin;
          r.port = Math.max(1024, Math.min(65535, +$('#rm-port', b).value || 8090));
          r.enabled = $('#rm-on', b).checked;
          app.saveSettings();
          await applyRemote();
          draw();
        };
        $('#rm-on', b).onchange = apply;
        $('#rm-pin', b).onchange = apply;
        $('#rm-port', b).onchange = apply;
        $('#rm-newpin', b).onclick = () => { $('#rm-pin', b).value = newPin(); apply(); };
        $('#rm-addr', b).onchange = (e) => { r.address = e.target.value; app.saveSettings(); draw(); };
        $('#fw-allow', b).onclick = () => allowFirewall(b);
        drawFirewall(b, true);
      },
      buttons: [{ label: 'Close' }],
      onClose: () => { mdl = null; }
    });
    remoteListeners.push(() => draw());
    draw();
  }
  const remoteListeners = [];

  function onRemoteCommand(c) {
    const say = (m) => app.toast('📱 ' + m);
    switch (c.cmd) {
      case 'next': app.stepLive(1); break;
      case 'prev': app.stepLive(-1); break;
      case 'black': app.toggleBlack(); say(S.output.black ? 'Logo on' : 'Logo off'); break;
      case 'clear': app.toggleClear(); say(S.output.clear ? 'Text hidden' : 'Text shown'); break;
      case 'item': {
        const it = S.schedule.items.find(x => x.id === c.id);
        if (it) { app.setPreview(it, 0); app.goLive(it, 0); say('Live: ' + it.title); }
        break;
      }
      case 'goto':
        if (S.live.item) app.goLive(S.live.item, c.index);
        break;
      case 'golive':
        if (S.preview.item) { app.goLiveFromPreview(); say('Live: ' + S.preview.item.title); }
        break;
      case 'previewGoto': app.previewGoto(c.index); break;
      case 'message': setMessage(c.message); say('Stage message: ' + S.stage.message); break;
      case 'clearMessage': setMessage(''); break;
      case 'timer':
        if (c.action === 'start') timerStart();
        else if (c.action === 'pause') timerPause();
        else if (c.action === 'reset') timerReset();
        break;
    }
  }

  // ------------------------------------------------------------------ wiring
  async function init(ctx) {
    app = ctx; S = ctx.S;
    const st = S.settings.stage;
    $('#st-min').value = st.minutes; $('#st-warn').value = st.warnMinutes;
    $('#st-shownext').checked = st.showNext !== false;
    timerReset();
    $('#st-min').onchange = (e) => { st.minutes = Math.max(1, Math.min(300, +e.target.value || 30)); app.saveSettings(); if (!T().running) timerReset(); };
    $('#st-warn').onchange = (e) => { st.warnMinutes = Math.max(0, +e.target.value || 0); T().warn = st.warnMinutes * 60; app.saveSettings(); app.pushStage(); };
    $('#st-start').onclick = timerStart;
    $('#btn-sermon').onclick = sermonButton;
    $('#st-pause').onclick = timerPause;
    $('#st-reset').onclick = timerReset;
    $('#st-minus').onclick = () => timerAdd(-60);
    $('#st-plus').onclick = () => timerAdd(60);
    $('#st-msg-send').onclick = () => { if (!$('#st-msg').value.trim()) return app.toast('Type a message first'); setMessage($('#st-msg').value); };
    $('#st-msg').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#st-msg-send').click(); } });
    $('#st-msg-clear').onclick = () => setMessage('');
    $$('#st-quick button').forEach(b => b.onclick = () => setMessage(b.dataset.m));
    $('#st-onlive').onchange = (e) => setOnLive(e.target.value);
    $('#st-shownext').onchange = (e) => { st.showNext = e.target.checked; app.saveSettings(); app.pushStage(); };
    fillScriptureLook();
    $('#st-scrlook').onchange = (e) => { st.scriptureLook = e.target.value; app.saveSettings(); app.pushStage(); };
    setInterval(renderTimer, 500);

    window.lw.onOutputsStatus((s) => {
      outStatus = s;
      // the operator closed the stream output window: remember it
      if (S.settings.outputs.stream.window && s.stream && !s.stream.window) { S.settings.outputs.stream.window = false; app.saveSettings(); }
      renderButton();
      statusListeners.forEach(f => f(s));
    });
    const so = S.settings.outputs.stream;
    if (so.window || so.ndi) await applyStream();
    else outStatus = await window.lw.outputsStatus();
    renderButton();

    if (!/^\d{4}$/.test(S.settings.remote.pin || '')) { S.settings.remote.pin = newPin(); app.saveSettings(); }
    window.lw.onRemoteCommand(onRemoteCommand);
    window.lw.onRemoteStatus((s) => { remoteStatus = s; renderRemoteButton(); remoteListeners.forEach(f => f()); });
    if (S.settings.remote.enabled) await applyRemote();
    else { remoteStatus = await window.lw.remoteStatus(); renderRemoteButton(); }
  }

  window.LWOutputs = { setOnLive, init, renderButton, displaysDialog, remoteDialog, onStage, onTab, setMessage, timerStart, timerPause, timerReset };
})();
