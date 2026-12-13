// ScriptureFlow phone remote (served by src/main/remote.js on the church network).
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  let pin = '';
  let state = null;
  let es = null;
  let skew = 0;           // PC clock minus phone clock

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 2200);
  }

  async function api(path, body) {
    const r = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' } : { credentials: 'same-origin' });
    const data = await r.json().catch(() => ({}));
    if (r.status === 401 && path !== '/api/login') { showLogin(); throw new Error('PIN needed'); }
    if (!r.ok) throw new Error(data.error || 'Error ' + r.status);
    return data;
  }

  // ------------------------------------------------------------------ login
  function renderPin() { document.querySelectorAll('#pin-dots span').forEach((s, i) => s.classList.toggle('f', i < pin.length)); }
  function showLogin() {
    if (es) { es.close(); es = null; }
    $('#main').hidden = true; $('#login').hidden = false; pin = ''; renderPin();
  }
  async function tryLogin() {
    try {
      await api('/api/login', { pin });
      $('#login-err').textContent = '';
      start();
    } catch (e) {
      $('#login-err').textContent = e.message; pin = ''; renderPin();
    }
  }
  $('#keypad').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.k === 'clear') pin = '';
    else if (b.dataset.k === 'back') pin = pin.slice(0, -1);
    else if (pin.length < 4) pin += b.textContent;
    renderPin();
    if (pin.length === 4) tryLogin();
  });

  // ------------------------------------------------------------------ live view
  function start() {
    $('#login').hidden = true; $('#main').hidden = false;
    if (es) es.close();
    es = new EventSource('/api/events');
    es.onmessage = (e) => { state = JSON.parse(e.data); skew = (state.now || Date.now()) - Date.now(); render(); $('#conn').className = 'conn ok'; };
    es.onerror = () => {
      $('#conn').className = 'conn';
      // signed out (e.g. the PIN was changed)? the state call says so
      api('/api/state').catch(() => {});
    };
  }

  function slideText(s) {
    if (!s) return '<span class="muted">—</span>';
    const esc = (t) => String(t || '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    return esc(s.text || s.title || '') + (s.ref ? `<span class="ref">${esc(s.ref)}</span>` : '');
  }

  function render() {
    const s = state;
    if (!s) return;
    $('#sched-name').textContent = s.scheduleName || 'ScriptureFlow';
    $('#cur-text').innerHTML = slideText(s.current);
    $('#cur-meta').textContent = s.current ? `· ${s.current.title || ''}${s.current.count > 1 ? ` (${s.current.index + 1}/${s.current.count})` : ''}` : '';
    $('#next-text').innerHTML = slideText(s.next);
    $('#next-meta').textContent = s.next && s.next.title && (!s.current || s.next.title !== s.current.title) ? '· ' + s.next.title : '';
    const o = s.output || {};
    $('#btn-black').classList.toggle('on', !!o.black);
    $('#btn-clear').classList.toggle('on', !!o.clear);
    $('#badges').innerHTML = (o.panic ? '<span class="b-panic">CLEAR</span>' : '') + (o.black ? '<span class="b-black">LOGO</span>' : '') + (o.clear ? '<span class="b-clear">NO TEXT</span>' : '');
    $('#msg-now').textContent = s.message ? '· showing: ' + s.message : '';
    renderTimer();
    $('#live-title').textContent = s.live ? '· ' + s.live.title : '';
    $('#prev-title').textContent = s.preview ? '· ' + s.preview.title : '';
    $('#btn-golive').disabled = !s.preview;
    renderSlides($('#live-slides'), s.live, (i) => cmd({ cmd: 'goto', index: i }));
    renderSlides($('#prev-slides'), s.preview, (i) => cmd({ cmd: 'previewGoto', index: i }));
    const ul = $('#schedule');
    ul.innerHTML = '';
    for (const it of s.schedule || []) {
      const li = document.createElement('li');
      li.className = it.id === s.liveItemId ? 'live' : '';
      li.innerHTML = '<span></span><span class="k"></span>';
      li.firstChild.textContent = it.title;
      li.lastChild.textContent = it.type || '';
      li.onclick = () => { if (confirm('Show “' + it.title + '” now?')) cmd({ cmd: 'item', id: it.id }); };
      ul.appendChild(li);
    }
  }

  // Preview and Live with all their slides (tap one to show it)
  function renderSlides(ul, item, onTap) {
    const key = item ? item.id + '|' + item.index + '|' + item.slides.length : '';
    if (ul.dataset.key === key) return;
    const sameItem = item && ul.dataset.item === item.id;
    ul.dataset.key = key; ul.dataset.item = item ? item.id : '';
    ul.innerHTML = '';
    if (!item) { ul.innerHTML = '<li class="muted">Nothing here</li>'; return; }
    item.slides.forEach((s, i) => {
      const li = document.createElement('li');
      if (i === item.index) li.className = 'on';
      const n = document.createElement('span'); n.className = 'n';
      n.textContent = (i + 1) + (s.label ? ' · ' + s.label : '') + (s.kind && s.kind !== 'text' ? ' · ' + s.kind : '');
      li.appendChild(n);
      li.appendChild(document.createTextNode(s.text || ''));
      li.onclick = () => onTap(i);
      ul.appendChild(li);
    });
    const on = ul.querySelector('li.on');
    if (on) { if (sameItem) on.scrollIntoView({ block: 'nearest' }); else ul.scrollTop = Math.max(0, on.offsetTop - ul.offsetTop - 8); }
  }

  function renderTimer() {
    const t = state && state.timer;
    const el = $('#timer-now');
    if (!t || !t.duration) { el.textContent = ''; return; }
    const left = t.running ? (t.endsAt - (Date.now() + skew)) / 1000 : t.remaining;
    const neg = left < 0, a = Math.abs(Math.round(left));
    el.textContent = (neg ? '+' : '') + Math.floor(a / 60) + ':' + String(a % 60).padStart(2, '0') + (t.running ? '' : ' (paused)');
    el.style.color = neg ? '#ff8a8d' : '';
  }
  setInterval(renderTimer, 500);

  async function cmd(c) {
    try { await api('/api/cmd', c); if (navigator.vibrate) navigator.vibrate(15); } catch (e) { toast(e.message); }
  }

  // ------------------------------------------------------------------ pictures: live output and host screen
  let view = 'control';
  const shots = { output: null, host: null };
  async function pollShot(kind, img, onNone) {
    const visible = document.visibilityState === 'visible' && !$('#main').hidden &&
      (kind === 'host' ? view === 'screen' : view === 'control');
    if (visible) {
      try {
        const r = await fetch('/api/screen?k=' + kind + '&t=' + Date.now(), { credentials: 'same-origin', cache: 'no-store' });
        if (r.status === 401) { showLogin(); } else if (r.status === 204 || !r.ok) { onNone(true); } else {
          const url = URL.createObjectURL(await r.blob());
          img.onload = () => { if (shots[kind]) URL.revokeObjectURL(shots[kind]); shots[kind] = url; };
          img.src = url;
          onNone(false);
        }
      } catch { /* offline for a moment */ }
    }
    setTimeout(() => pollShot(kind, img, onNone), visible ? 1000 : 1500);
  }
  pollShot('output', $('#out-img'), (none) => { $('#out-card').hidden = none; });
  pollShot('host', $('#host-img'), (none) => { $('#host-hint').textContent = none ? 'The host screen is not available (is the ScriptureFlow window minimised?).' : 'The ScriptureFlow window on the PC, updated every second. Tap the picture to zoom; turn the phone sideways for a bigger view.'; });
  $('#tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    view = b.dataset.v;
    document.querySelectorAll('#tabs button').forEach(x => x.classList.toggle('on', x === b));
    $('#view-control').hidden = view !== 'control';
    $('#view-screen').hidden = view !== 'screen';
  });
  $('#host-wrap').onclick = () => $('#host-wrap').classList.toggle('zoom');
  $('#btn-golive').onclick = () => cmd({ cmd: 'golive' });
  $('#btn-golive2').onclick = () => cmd({ cmd: 'golive' });
  $('#btn-next2').onclick = () => cmd({ cmd: 'next' });
  $('#btn-prev2').onclick = () => cmd({ cmd: 'prev' });

  $('#btn-next').onclick = () => cmd({ cmd: 'next' });
  $('#btn-prev').onclick = () => cmd({ cmd: 'prev' });
  $('#btn-black').onclick = () => cmd({ cmd: 'black' });
  $('#btn-clear').onclick = () => cmd({ cmd: 'clear' });
  const sendMsg = () => { const m = $('#msg').value.trim(); if (!m) return toast('Type a message first'); cmd({ cmd: 'message', message: m }); $('#msg').blur(); };
  $('#btn-msg').onclick = sendMsg;
  $('#msg').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendMsg(); });
  $('#quick').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { $('#msg').value = b.dataset.m; sendMsg(); } });
  $('#btn-msg-clear').onclick = () => { $('#msg').value = ''; cmd({ cmd: 'clearMessage' }); };
  $('#btn-t-start').onclick = () => cmd({ cmd: 'timer', action: 'start' });
  $('#btn-t-pause').onclick = () => cmd({ cmd: 'timer', action: 'pause' });
  $('#btn-t-reset').onclick = () => cmd({ cmd: 'timer', action: 'reset' });
  $('#btn-logout').onclick = async () => { try { await api('/api/logout', {}); } catch { /* ignore */ } showLogin(); };

  // signed in already (cookie)?
  fetch('/api/state', { credentials: 'same-origin' }).then(r => { if (r.ok) start(); else showLogin(); }, showLogin);
})();
