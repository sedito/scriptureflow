// Archive tab (control window): past services from the recording timelines, with search by
// words, verse or preacher; and the auto-backup settings. Data comes from src/main/archive.js
// and src/main/backup.js.
(function () {
  'use strict';
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  const esc = (s) => LWRender.esc(s);

  let app = null, B = null;
  let list = [], selected = null, query = '';
  let loaded = false;

  const fmtDur = (s) => {
    if (!(s > 0)) return '';
    const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
    return h ? `${h} h ${m} min` : `${Math.max(1, m)} min`;
  };
  const fmtT = (s) => {
    s = Math.max(0, Math.floor(s || 0)); const p = n => String(n).padStart(2, '0');
    return (s >= 3600 ? Math.floor(s / 3600) + ':' : '') + p(Math.floor(s / 60) % 60) + ':' + p(s % 60);
  };
  const fmtDate = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) + ' · ' +
      d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  };
  const gb = (b) => b >= 1024 ** 3 ? (b / 1024 ** 3).toFixed(1) + ' GB' : Math.max(1, Math.round(b / 1024 ** 2)) + ' MB';
  const base = (p) => String(p).split(/[\\/]/).pop();

  // ------------------------------------------------------------------ list + search
  async function refresh() {
    try { list = await window.lw.archiveList(query); } catch (e) { list = []; app.toast('Archive: ' + e.message, 'error'); }
    loaded = true;
    renderList();
    if (selected && !list.some(x => x.file === selected)) { selected = null; renderDetail(null); }
  }

  function hitText(h) {
    if (h.kind === 'verse') return `📖 ${esc(h.label)} at ${fmtT(h.t)}`;
    if (h.kind === 'transcript') return `💬 “${esc(h.label)}” at ${fmtT(h.t)}`;
    if (h.kind === 'slide') return `🎵 ${esc(h.label)}`;
    if (h.kind === 'preacher') return `👤 ${esc(h.label)}`;
    return esc(h.label);
  }

  function renderList() {
    const ul = $('#archive-list');
    if (!list.length) {
      ul.innerHTML = `<div class="empty">${query ? 'Nothing found for “' + esc(query) + '”' : 'No recorded services yet. Each recording appears here with its verses and transcript.'}</div>`;
    } else {
      ul.innerHTML = list.map(s => `
        <li data-f="${esc(s.file)}" class="${s.file === selected ? 'selected' : ''}">
          <div class="arch-title">${esc(s.title || s.schedule || 'Service')}</div>
          <div class="arch-meta">${esc(fmtDate(s.started))}${s.preacher ? ' · ' + esc(s.preacher) : ''}${s.duration ? ' · ' + fmtDur(s.duration) : ''}</div>
          <div class="arch-meta">${s.verses.length ? s.verses.slice(0, 4).map(v => esc(v.label)).join(', ') + (s.verses.length > 4 ? ` +${s.verses.length - 4}` : '') : ''}</div>
          ${(s.hits || []).filter(h => h.kind !== 'title').slice(0, 2).map(h => `<div class="arch-hit">${hitText(h)}</div>`).join('')}
        </li>`).join('');
    }
    $('#archive-count').textContent = list.length ? `${list.length} service${list.length === 1 ? '' : 's'}` : '';
    $$('#archive-list li').forEach(li => li.onclick = () => { selected = li.dataset.f; renderList(); openDetail(selected); });
  }

  // ------------------------------------------------------------------ detail
  async function openDetail(file) {
    let d = null;
    try { d = await window.lw.archiveGet(file); } catch { /* gone */ }
    renderDetail(d);
  }

  function highlight(text) {
    let t = esc(text);
    const words = String(query || '').toLowerCase().split(/\s+/).filter(w => w.length > 2 && !/^\d/.test(w));
    for (const w of words) t = t.replace(new RegExp('(' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi'), '<mark>$1</mark>');
    return t;
  }

  function renderDetail(d) {
    const box = $('#archive-detail');
    if (!d) { box.innerHTML = '<div class="empty">Choose a service</div>'; return; }
    box.innerHTML = `
      <div class="form-grid">
        <label class="field">Title<input type="text" id="arch-title" value="${esc(d.title)}" placeholder="${esc(d.schedule || 'Service')}"></label>
        <label class="field">Preacher<input type="text" id="arch-preacher" value="${esc(d.preacher)}"></label>
      </div>
      <div class="hint">${esc(fmtDate(d.started))}${d.duration ? ' · ' + fmtDur(d.duration) : ''}${d.mode ? ' · ' + esc(d.mode) : ''}${d.error ? ' · ⚠ ' + esc(d.error) : ''}</div>
      <div class="arch-files">
        ${d.media.map(f => `<button class="small" data-open="${esc(f)}" title="${esc(f)}">▶ ${esc(base(f))}</button>`).join('')}
        ${d.srt.map(f => `<button class="small" data-open="${esc(f)}" title="${esc(f)}">CC ${esc(base(f))}</button>`).join('')}
        ${d.media.length || d.srt.length ? `<button class="small" data-show="${esc((d.media[0] || d.srt[0]))}">Show in folder</button>` : '<span class="hint">The recording files are no longer in the folder.</span>'}
      </div>
      ${d.verses.length ? `<div class="section-title">Verses shown</div><div class="arch-chips">${d.verses.map(v => `<button class="chip" data-ref="${esc(v.label)}" title="Shown at ${fmtT(v.t)}; click to preview">${esc(v.label)}</button>`).join('')}</div>` : ''}
      ${d.songs.length ? `<div class="section-title">Songs</div><div class="hint">${d.songs.map(esc).join(' · ')}</div>` : ''}
      <div class="section-title">Transcript ${d.transcript.length ? `<span class="hint">(${d.transcriptWords} words)</span> <button class="small" id="arch-copy">Copy</button>` : ''}</div>
      <div class="arch-transcript">${d.transcript.length
        ? d.transcript.map(c => `<p><span class="t">${fmtT(c.t)}</span>${highlight(c.text)}</p>`).join('')
        : '<div class="hint">No transcript: Verse Detection was not listening during this recording.</div>'}</div>`;
    const save = async () => {
      try {
        await window.lw.archiveUpdate(d.file, { title: $('#arch-title', box).value.trim(), preacher: $('#arch-preacher', box).value.trim() });
        refresh();
      } catch (e) { app.toast(e.message, 'error'); }
    };
    $('#arch-title', box).onchange = save;
    $('#arch-preacher', box).onchange = save;
    $$('[data-open]', box).forEach(b => b.onclick = () => window.lw.archiveOpen(b.dataset.open));
    $$('[data-show]', box).forEach(b => b.onclick = () => window.lw.recShowFile(b.dataset.show));
    $$('[data-ref]', box).forEach(b => b.onclick = () => app.previewRef(b.dataset.ref));
    const copy = $('#arch-copy', box);
    if (copy) copy.onclick = () => {
      navigator.clipboard.writeText(d.transcript.map(c => `[${fmtT(c.t)}] ${c.text}`).join('\n')).then(() => app.toast('Transcript copied', 'ok'));
    };
    // scroll the transcript (only) to the first match
    const first = $('mark', box), tr = $('.arch-transcript', box);
    if (first && tr) tr.scrollTop = Math.max(0, first.offsetTop - tr.clientHeight / 2);
  }

  // ------------------------------------------------------------------ backup
  function backupCfg() { return { enabled: !!B.enabled, target: B.target, folder: B.folder, includeMedia: !!B.includeMedia }; }

  async function applyBackup() {
    app.saveSettings();
    renderBackupStatus(await window.lw.backupConfigure(backupCfg()));
  }

  function renderBackupOptions() {
    $('#chk-backup').checked = !!B.enabled;
    $('#sel-backup-target').value = B.target;
    $('#backup-folder').value = B.folder || '';
    $('#chk-backup-media').checked = !!B.includeMedia;
    $('#backup-hint').textContent = B.target === 'gdrive'
      ? 'Uses the “My Drive” folder of Google Drive for desktop, which uploads the files to Google Drive (also after ScriptureFlow closes). Files wait in a queue while the drive is unavailable.'
      : 'Works with a NAS or network share (e.g. \\\\NAS\\Church) or any folder. If it is offline, the files wait in a queue and are copied when it is back, even after ScriptureFlow restarts.';
  }

  function renderBackupStatus(st) {
    if (!st) return;
    const when = st.lastSuccess ? new Date(st.lastSuccess).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' }) : 'never';
    const queue = st.pending ? `${st.pending} file${st.pending === 1 ? '' : 's'} (${gb(st.pendingBytes)}) waiting` : 'nothing waiting';
    const text = {
      disabled: 'Off',
      idle: `Up to date · last backup ${when}`,
      copying: `Copying ${st.current ? base(st.current) : '…'} · ${queue}`,
      waiting: `Paused while recording or streaming · ${queue}`,
      offline: `Destination offline, retrying every minute · ${queue}`,
      retrying: `Some files failed, retrying · ${queue}`
    }[st.state] || st.state;
    const el = $('#backup-status');
    el.textContent = text + (st.lastError && st.state !== 'idle' ? ' · ' + st.lastError : '');
    el.className = 'detect-status' + (st.state === 'offline' || st.state === 'retrying' ? ' error' : st.state === 'idle' ? ' listening' : '');
  }

  // ------------------------------------------------------------------ wiring
  async function init(ctx) {
    app = ctx;
    const s = app.settings();
    B = s.backup = Object.assign({ enabled: false, target: 'folder', folder: '', includeMedia: true }, s.backup || {});
    renderBackupOptions();
    window.lw.onBackupStatus(renderBackupStatus);
    renderBackupStatus(await window.lw.backupStatus());

    let t = null;
    // the archive list is not shown any more (only Auto-backup, in the Record tab)
    if ($('#archive-search')) $('#archive-search').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { query = e.target.value.trim(); refresh(); }, 250); });
    if ($('#btn-archive-refresh')) $('#btn-archive-refresh').onclick = refresh;
    $('#chk-backup').onchange = (e) => {
      if (e.target.checked && !B.folder) { app.toast('Choose the backup folder first', 'error'); e.target.checked = false; return; }
      B.enabled = e.target.checked; applyBackup();
    };
    $('#sel-backup-target').onchange = async (e) => {
      B.target = e.target.value;
      if (B.target === 'gdrive') {
        const found = await window.lw.backupDriveFolders();
        if (found.length) B.folder = found[0];
        else app.toast('Google Drive for desktop was not found. Install it and sign in, then choose its “My Drive” folder.', 'error');
      }
      renderBackupOptions(); applyBackup();
    };
    $('#backup-folder').onchange = (e) => { B.folder = e.target.value.trim(); applyBackup(); };
    $('#btn-backup-pick').onclick = async () => {
      const f = await window.lw.backupPickFolder();
      if (f) { B.folder = f; renderBackupOptions(); applyBackup(); }
    };
    $('#chk-backup-media').onchange = (e) => { B.includeMedia = e.target.checked; applyBackup(); };
    $('#btn-backup-now').onclick = async () => {
      try { renderBackupStatus(await window.lw.backupNow()); app.toast('Backup started', 'ok'); }
      catch (e) { app.toast(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'error'); }
    };
    // new recordings appear in the archive
    window.lw.onRecStatus(st => { if (st.state === 'idle' && st.message === 'Saved' && loaded) refresh(); });
  }

  function onTab(active) { if (active && $('#archive-list')) refresh(); }

  window.LWArchive = { init, onTab, refresh };
})();
