// Backgrounds tab: the motion background library (folders, drag-and-drop import, built-in loops,
// Pexels downloads with credit) and the picker the theme editor uses. The files, thumbnails and
// downloads are handled by the main process (src/main/backgrounds.js).
(function () {
  'use strict';
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  const VIDEO_RE = /\.(mp4|mov|m4v|webm|mkv)$/i;
  let app = null, S = null;
  let lib = { folders: [], items: [], jobs: [], builtin: {} };
  let folder = 'all', selected = null, filter = '', tabOn = false, pickerRedraw = null;

  const esc = (s) => LWRender.esc(String(s == null ? '' : s));
  const dur = (s) => { s = Math.round(s || 0); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  const mb = (b) => b ? (b / 1048576).toFixed(b > 104857600 ? 0 : 1) + ' MB' : '';
  const folders = () => [lib.builtinFolder || 'Built-in'].concat(lib.folders || []);
  const realFolder = () => (lib.folders || []).includes(folder) ? folder : (lib.folders || ['Worship'])[0];
  const themesUsing = (it) => S.themes.filter(t => t.bgType === 'video' && t.bgUrl === it.url);

  // ------------------------------------------------------------------ the tab
  function render() {
    if (!tabOn) return;
    const counts = {};
    for (const it of lib.items) counts[it.folder] = (counts[it.folder] || 0) + 1;
    $('#bg-folders').innerHTML = [['all', 'All backgrounds', lib.items.length]].concat(folders().map(f => [f, f, counts[f] || 0]))
      .map(([k, label, n]) => `<li data-f="${esc(k)}" class="${k === folder ? 'active' : ''}"><span>${esc(label)}</span><span class="n">${n}</span></li>`).join('');
    $$('#bg-folders li').forEach(li => {
      li.onclick = () => { folder = li.dataset.f; render(); };
      // drop a card on a folder to move it there
      li.ondragover = (e) => { if (lib.folders.includes(li.dataset.f) && e.dataTransfer.types.includes('text/lw-bg')) { e.preventDefault(); li.classList.add('drag-over'); } };
      li.ondragleave = () => li.classList.remove('drag-over');
      li.ondrop = (e) => {
        li.classList.remove('drag-over');
        const id = e.dataTransfer.getData('text/lw-bg');
        if (id) { e.preventDefault(); e.stopPropagation(); window.lw.bgUpdate(id, { folder: li.dataset.f }).catch(err => app.toast(err.message, 'error')); }
      };
    });

    const q = filter.toLowerCase();
    const list = lib.items.filter(it => (folder === 'all' || it.folder === folder) && (!q || it.name.toLowerCase().includes(q)))
      .sort((a, b) => (a.builtin ? 0 : 1) - (b.builtin ? 0 : 1) || b.added - a.added);
    const grid = $('#bg-grid');
    const making = lib.builtin && lib.builtin.state === 'working';
    if (!list.length) {
      grid.innerHTML = `<div class="empty" style="grid-column:1/-1">${making && (folder === 'all' || folder === lib.builtinFolder)
        ? 'Making the built-in backgrounds…' : 'No backgrounds here yet. Drag MP4 or MOV files here, click Import…, or Get backgrounds… from Pexels.'}</div>`;
    } else {
      grid.innerHTML = list.map(it => `
        <div class="bg-card ${it.id === selected ? 'selected' : ''}" data-id="${esc(it.id)}" draggable="${it.builtin ? 'false' : 'true'}" title="${esc(it.name)}">
          <div class="bg-thumb">${it.thumb ? `<img src="${esc(it.thumb)}" loading="lazy" draggable="false">` : ''}<span class="bg-dur">${dur(it.duration)}</span>
            ${themesUsing(it).length ? '<span class="bg-used" title="Used by a theme">●</span>' : ''}</div>
          <div class="bg-name">${esc(it.name)}</div>
        </div>`).join('');
      $$('.bg-card', grid).forEach(c => {
        c.onclick = () => { selected = c.dataset.id; render(); };
        c.ondblclick = () => useInTheme(byId(c.dataset.id));
        c.ondragstart = (e) => { e.dataTransfer.setData('text/lw-bg', c.dataset.id); e.dataTransfer.effectAllowed = 'move'; };
      });
    }
    renderJobs();
    renderDetail();
    const gpu = lib.videoDecode;
    $('#bg-gpu').textContent = gpu ? (/enabled/.test(gpu) ? '✓ Videos are decoded by the graphics card' : '⚠ Video decoding is not hardware accelerated on this PC (' + gpu + '); keep backgrounds at 1080p') : '';
  }

  function renderJobs() {
    const b = lib.builtin || {};
    const rows = [];
    if (b.state === 'working') rows.push(`<div class="bg-job"><span>Making built-in backgrounds: ${esc(b.current || '')} (${(b.done || 0) + 1} of ${b.total})</span><div class="meter"><div class="meter-fill plain" style="width:${Math.round((b.progress || 0) * 100)}%"></div></div></div>`);
    if (b.state === 'error') rows.push(`<div class="bg-job error">⚠ The built-in backgrounds could not be made: ${esc(b.error || '')} <button class="small" id="bg-retry">Try again</button></div>`);
    for (const j of lib.jobs || []) {
      rows.push(`<div class="bg-job ${j.state}"><span>${j.state === 'error' ? '⚠ ' : j.state === 'done' ? '✓ ' : ''}${esc(j.label)}${j.error ? ': ' + esc(j.error) : ''}</span>
        ${j.state === 'working' ? `<div class="meter"><div class="meter-fill plain" style="width:${Math.round(j.progress * 100)}%"></div></div>` : ''}</div>`);
    }
    const box = $('#bg-jobs');
    box.innerHTML = rows.join('');
    box.hidden = !rows.length;
    const retry = $('#bg-retry');
    if (retry) retry.onclick = () => window.lw.bgBuiltins(false);
  }

  let previewUrl = '';
  function renderDetail() {
    const box = $('#bg-detail');
    const it = byId(selected);
    if (!it) { previewUrl = ''; box.innerHTML = '<div class="empty">Select a background to see it move, rename it or use it in a theme.<br><br>Double-click one to use it in the selected theme.</div>'; return; }
    const used = themesUsing(it);
    const src = it.source;
    // keep the playing preview when only the details change
    if (previewUrl !== it.url) {
      previewUrl = it.url;
      box.innerHTML = `<div class="bg-preview"><video muted loop playsinline autoplay src="${esc(it.url)}"></video></div><div id="bg-info"></div>`;
    }
    $('#bg-info', box).innerHTML = `
      <label class="field">Name<input type="text" id="bg-name" value="${esc(it.name)}" ${it.builtin ? 'disabled' : ''}></label>
      ${it.builtin ? '' : `<label class="field">Folder<select id="bg-folder">${lib.folders.map(f => `<option ${f === it.folder ? 'selected' : ''}>${esc(f)}</option>`).join('')}</select></label>`}
      <div class="hint">${[dur(it.duration), it.width && it.width + '×' + it.height, mb(it.size), it.converted ? 'converted to H.264' : '', it.builtin ? 'made by ScriptureFlow' : ''].filter(Boolean).join(' · ')}</div>
      ${src ? `<div class="bg-credit">Video by <a href="${esc(src.authorUrl || src.url)}" target="_blank">${esc(src.author || 'unknown')}</a> on <a href="${esc(src.url)}" target="_blank">${esc(src.site)}</a></div>` : ''}
      ${used.length ? `<div class="hint">Used by: ${used.map(t => esc(t.name)).join(', ')}</div>` : ''}
      <div class="row" style="flex-wrap:wrap">
        <select id="bg-theme">${S.themes.map(t => `<option value="${esc(t.id)}" ${t.id === (S.selectedThemeId || S.settings.songThemeId) ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select>
        <button id="bg-use" class="primary">Use in theme</button>
      </div>
      <div class="row"><button id="bg-newtheme">New theme with it…</button>${it.builtin ? '' : '<div class="tb-spacer"></div><button id="bg-del" class="danger-text">Delete</button>'}</div>`;
    const name = $('#bg-name', box);
    if (name) name.onchange = () => window.lw.bgUpdate(it.id, { name: name.value }).catch(e => app.toast(e.message, 'error'));
    const fs = $('#bg-folder', box);
    if (fs) fs.onchange = () => window.lw.bgUpdate(it.id, { folder: fs.value }).catch(e => app.toast(e.message, 'error'));
    $('#bg-use', box).onclick = () => useInTheme(it, $('#bg-theme', box).value);
    $('#bg-newtheme', box).onclick = () => newTheme(it);
    const del = $('#bg-del', box);
    if (del) del.onclick = () => remove(it);
  }

  const byId = (id) => lib.items.find(x => x.id === id);

  // the theme fields for a library background
  function themeFields(it) { return { bgType: 'video', bgUrl: it.url, bgPoster: it.thumb || '', bgName: it.name }; }

  function useInTheme(it, themeId) {
    if (!it) return;
    const t = S.themes.find(x => x.id === (themeId || S.selectedThemeId || S.settings.songThemeId));
    if (!t) return app.toast('Select a theme first');
    Object.assign(t, themeFields(it));
    if (t.bgDim == null || t.bgDim < 0.25) t.bgDim = 0.35;     // keep the words readable
    app.saveThemes(); app.renderThemes(); app.refreshPanes(); app.pushOutput();
    app.toast(`“${it.name}” is now the background of ${t.name}`, 'ok');
    render();
  }

  function newTheme(it) {
    const base = S.themes.find(x => x.id === S.settings.songThemeId) || {};
    const t = Object.assign({}, base, { id: undefined, name: it.name }, themeFields(it), { bgDim: Math.max(0.35, base.bgDim || 0) });
    delete t.id;
    app.themeEditor(null, t);
  }

  async function remove(it) {
    const used = themesUsing(it);
    const msg = `Delete “${it.name}” from the library?` + (used.length ? ` ${used.map(t => t.name).join(', ')} will use ${used.length === 1 ? 'its' : 'their'} gradient instead.` : '');
    if (!(await app.confirmBox(msg, 'Delete'))) return;
    try {
      await window.lw.bgRemove(it.id);
      for (const t of used) { t.bgType = 'gradient'; t.bgUrl = ''; t.bgPoster = ''; }
      if (used.length) { app.saveThemes(); app.renderThemes(); app.refreshPanes(); app.pushOutput(); }
      selected = null;
    } catch (e) { app.toast(e.message, 'error'); }
  }

  // ------------------------------------------------------------------ import (button and drag-and-drop)
  async function importDialog() {
    const r = await window.lw.bgImportDialog(realFolder());
    if (r) reportImport(r);
  }
  async function importPaths(paths) {
    const vids = paths.filter(p => VIDEO_RE.test(p));
    if (!vids.length) return app.toast('Drop MP4 or MOV video files', 'error');
    if (vids.length < paths.length) app.toast(`${paths.length - vids.length} file(s) skipped: only videos (MP4, MOV) can be backgrounds`);
    if (folder === 'all' || folder === lib.builtinFolder) folder = realFolder();
    render();
    reportImport(await window.lw.bgImport(vids, folder));
  }
  function reportImport(r) {
    if (r.added) app.toast(`Added ${r.added} background${r.added === 1 ? '' : 's'} to ${folder === 'all' ? realFolder() : folder}`, 'ok');
    for (const e of r.errors || []) app.toast(`${e.file}: ${e.error}`, 'error');
  }

  function setupDrop() {
    const zone = $('#bg-drop');
    let depth = 0;
    const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
    zone.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; depth++; zone.classList.add('dropping'); });
    zone.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; zone.classList.remove('dropping'); } });
    zone.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
    zone.addEventListener('drop', (e) => {
      depth = 0; zone.classList.remove('dropping');
      if (!hasFiles(e)) return;
      e.preventDefault();
      const paths = Array.from(e.dataTransfer.files).map(f => window.lw.pathForFile(f)).filter(Boolean);
      if (paths.length) importPaths(paths);
    });
    // a file dropped anywhere else must not replace the whole window with it
    window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
    window.addEventListener('drop', (e) => { if (hasFiles(e)) e.preventDefault(); });
  }

  // ------------------------------------------------------------------ Pexels
  const QUICK = ['Worship', 'Abstract light', 'Clouds', 'Particles', 'Bokeh', 'Nature', 'Cross', 'Christmas', 'Easter'];

  async function pexels() {
    if (!lib.pexelsKey) return pexelsKeyDialog(() => pexels());
    let page = 1, query = 'worship background', results = [];
    const dl = new Map();          // id -> 'working' | 'done' | error text
    const m = app.modal({
      title: 'Get backgrounds from Pexels', cls: 'wide',
      build: (b) => {
        b.innerHTML = `
          <div class="row">
            <input type="search" id="px-q" placeholder="Search free videos, e.g. worship, clouds, light" value="${esc(query)}" style="flex:1">
            <button id="px-go" class="primary">Search</button>
            <label class="field-inline">Save to <select id="px-folder">${lib.folders.map(f => `<option ${f === realFolder() ? 'selected' : ''}>${esc(f)}</option>`).join('')}</select></label>
          </div>
          <div class="row quick" id="px-quick">${QUICK.map(x => `<button class="small" data-q="${esc(x)}">${esc(x)}</button>`).join('')}</div>
          <div class="px-grid" id="px-grid"><div class="empty">Searching…</div></div>
          <div class="row"><a href="https://www.pexels.com" target="_blank">Videos provided by Pexels</a><span class="hint">Free to use. ScriptureFlow keeps the photographer's name with each video so you can credit them.</span><div class="tb-spacer"></div><button id="px-more" hidden>More results</button></div>`;
        const go = (p) => { page = p; search(); };
        $('#px-go', b).onclick = () => { query = $('#px-q', b).value.trim() || query; go(1); };
        $('#px-q', b).onkeydown = (e) => { if (e.key === 'Enter') $('#px-go', b).click(); };
        $$('#px-quick button', b).forEach(x => x.onclick = () => { $('#px-q', b).value = x.dataset.q; $('#px-go', b).click(); });
        $('#px-more', b).onclick = () => go(page + 1);
      },
      buttons: [{ label: 'Close' }]
    });
    const b = m.body;
    const draw = () => {
      const grid = $('#px-grid', b);
      if (!grid) return;
      if (!results.length) { grid.innerHTML = '<div class="empty">No videos found. Try other words.</div>'; return; }
      grid.innerHTML = results.map(v => {
        const st = v.inLibrary ? 'done' : dl.get(v.id);
        const btn = st === 'done' ? '<button class="small" disabled>✓ In library</button>'
          : st === 'working' ? '<button class="small" disabled>Downloading…</button>'
          : `<button class="small primary" data-dl="${v.id}">Download ${v.file.height >= 1080 ? '1080p' : v.file.height + 'p'}</button>`;
        return `<div class="px-card"><div class="px-thumb"><img src="${esc(v.image)}" loading="lazy"><span class="bg-dur">${dur(v.duration)}</span></div>
          <div class="px-meta"><div class="bg-name" title="${esc(v.title)}">${esc(v.title)}</div><div class="hint">by ${esc(v.user.name)}</div>
          ${typeof st === 'string' && st !== 'done' && st !== 'working' ? `<div class="hint error-text">⚠ ${esc(st)}</div>` : ''}${btn}</div></div>`;
      }).join('');
      $$('[data-dl]', grid).forEach(x => x.onclick = () => download(+x.dataset.dl));
    };
    const search = async () => {
      $('#px-grid', b).innerHTML = '<div class="empty">Searching…</div>';
      try {
        const r = await window.lw.pexelsSearch(query, page);
        results = page === 1 ? r.videos : results.concat(r.videos);
        $('#px-more', b).hidden = !r.more;
        draw();
      } catch (e) {
        const msg = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
        if (msg === 'NO_KEY') { m.close(); return pexelsKeyDialog(() => pexels()); }
        $('#px-grid', b).innerHTML = `<div class="empty error-text">${esc(msg)}</div>`;
      }
    };
    const download = async (id) => {
      dl.set(id, 'working'); draw();
      try {
        await window.lw.pexelsDownload(id, $('#px-folder', b).value);
        dl.set(id, 'done');
        app.toast('Background added to the library', 'ok');
      } catch (e) {
        dl.set(id, String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
      }
      draw();
    };
    search();
  }

  function pexelsKeyDialog(then) {
    app.modal({
      title: 'Pexels API key', cls: 'narrow',
      build: (b) => {
        b.innerHTML = `<p>ScriptureFlow searches <b>Pexels</b>, a library of free stock videos, with your own free API key.</p>
          <ol class="hint" style="line-height:1.6;margin:0 0 10px 18px;padding:0"><li>Sign up at <a href="https://www.pexels.com/api/" target="_blank">pexels.com/api</a> (free).</li><li>Copy “Your API Key” and paste it here.</li></ol>
          <input type="password" id="px-key" placeholder="Paste the Pexels API key" style="width:100%">
          <p class="hint">The key is stored encrypted for your Windows account. You can change it in ☰ Menu → Settings.</p>`;
      },
      buttons: [{ label: 'Cancel' }, {
        label: 'Save key', cls: 'primary', onClick: async () => {
          const k = ($('#px-key') || {}).value || '';
          if (!k.trim()) { app.toast('Paste the key first'); return false; }
          try { await window.lw.pexelsSetKey(k); lib.pexelsKey = true; } catch (e) { app.toast(e.message, 'error'); return false; }
          if (then) setTimeout(then, 50);
        }
      }]
    });
  }

  // ------------------------------------------------------------------ picker for the theme editor
  function pick(currentUrl) {
    return new Promise((resolve) => {
      let chosen = null, f = 'all';
      app.modal({
        title: 'Choose a motion background', cls: 'wide',
        build: (b) => {
          const draw = () => {
            const list = lib.items.filter(it => f === 'all' || it.folder === f);
            b.innerHTML = `<div class="row">${[['all', 'All']].concat(folders().map(x => [x, x])).map(([k, l]) => `<button class="small ${k === f ? 'primary' : ''}" data-f="${esc(k)}">${esc(l)}</button>`).join('')}
                <div class="tb-spacer"></div><button class="small" id="pk-get">Get backgrounds…</button></div>
              <div class="bg-grid pick">${list.length ? list.map(it => `<div class="bg-card ${it.url === currentUrl ? 'selected' : ''}" data-id="${esc(it.id)}">
                <div class="bg-thumb">${it.thumb ? `<img src="${esc(it.thumb)}">` : ''}<span class="bg-dur">${dur(it.duration)}</span></div><div class="bg-name">${esc(it.name)}</div></div>`).join('')
                : '<div class="empty" style="grid-column:1/-1">No backgrounds in this folder. Import some under Media → Backgrounds.</div>'}</div>`;
            $$('[data-f]', b).forEach(x => x.onclick = () => { f = x.dataset.f; draw(); });
            $('#pk-get', b).onclick = () => pexels();
            $$('.bg-card', b).forEach(c => {
              c.onclick = () => { chosen = byId(c.dataset.id); $$('.bg-card', b).forEach(x => x.classList.toggle('selected', x === c)); };
              c.ondblclick = () => { chosen = byId(c.dataset.id); $('.modal-foot .primary', b.parentNode).click(); };
            });
          };
          draw();
          pickerRedraw = draw;
        },
        onClose: () => { pickerRedraw = null; resolve(chosen); },
        buttons: [{ label: 'Cancel', onClick: () => { chosen = null; } }, { label: 'Use this background', cls: 'primary', onClick: () => { if (!chosen) { app.toast('Click a background first'); return false; } } }]
      });
    });
  }

  // ------------------------------------------------------------------ setup
  function onChanged(l) {
    lib = l;
    if (selected && !byId(selected)) selected = null;
    render();
    if (pickerRedraw) pickerRedraw();
  }

  async function init(ctx) {
    app = ctx; S = ctx.S;
    $('#bg-import').onclick = importDialog;
    $('#bg-get').onclick = pexels;
    $('#bg-filter').oninput = (e) => { filter = e.target.value; render(); };
    setupDrop();
    window.lw.onBgChanged(onChanged);
    try { lib = await window.lw.bgList(); } catch { /* main not ready */ }
  }

  function onTab(active) {
    tabOn = active;
    if (active) { window.lw.bgList().then(onChanged).catch(() => {}); }
    else {
      // stop the preview video while the tab is hidden
      const v = $('#bg-detail video');
      if (v) v.pause();
      previewUrl = '';
      $('#bg-detail').innerHTML = '';
    }
  }

  window.LWBackgrounds = {
    init, onTab, pick, pexels, pexelsKeyDialog, themeFields,
    list: () => lib, hasPexelsKey: () => !!lib.pexelsKey
  };
})();
