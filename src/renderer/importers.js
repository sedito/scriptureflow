// Song import (EasyWorship, OpenLP, ProPresenter, text) with a preview and duplicate check, and
// PowerPoint/PDF import: each slide or page becomes a picture in a presentation schedule item.
(function () {
  'use strict';
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  let app = null, S = null;

  // ------------------------------------------------------------------ songs
  const norm = (s) => String(s || '').toLowerCase().replace(/\[[^\]]*\]/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
  const firstWords = (s) => norm(s.lyrics).split(' ').filter(Boolean).slice(0, 12).join(' ');
  function findDuplicate(song, library) {
    const t = norm(song.title), w = firstWords(song);
    return (t && library.find(x => norm(x.title) === t)) || (w.split(' ').length >= 6 && library.find(x => firstWords(x) === w)) || null;
  }
  const blocks = (lyrics) => String(lyrics || '').split(/\n\s*\n/).filter(b => b.trim()).length;

  async function songs(pre) {
    let r = pre;
    if (!r) {
      try { r = await window.lw.importSongFiles(); } catch (e) { return app.toast('Import failed: ' + e.message, 'error'); }
    }
    if (!r) return;
    if (!r.songs.length) {
      return app.toast(r.errors.length ? r.errors.map(e => `${e.file}: ${e.error}`).join(' · ') : 'No songs found', 'error');
    }
    // mark duplicates: against the library, and repeats within the files themselves
    const rows = [];
    for (const s of r.songs) {
      const dupLib = findDuplicate(s, S.songs);
      const dupNew = !dupLib && findDuplicate(s, rows.map(x => x.song));
      rows.push({ song: s, dup: dupLib, dupNew, on: !dupLib && !dupNew && !!s.lyrics.trim() });
    }
    let focus = 0;
    const mdl = app.modal({
      title: `Import ${rows.length} song${rows.length === 1 ? '' : 's'}`, cls: 'wide',
      build: (b) => {
        const nd = rows.filter(x => x.dup || x.dupNew).length;
        b.innerHTML = `
          <div class="imp-grid">
            <div class="imp-list">
              <div class="row" style="margin:0 0 6px"><label class="check"><input type="checkbox" id="imp-all"> All</label>
                <div class="tb-spacer"></div><span class="hint">${nd ? nd + ' already in the library' : 'No duplicates'}</span></div>
              <table class="imp-table"><tbody>${rows.map((x, i) => `
                <tr data-i="${i}">
                  <td><input type="checkbox" data-i="${i}" ${x.on ? 'checked' : ''}></td>
                  <td><div class="t">${app.esc(x.song.title)}</div><div class="hint">${app.esc([x.song.author, x.song.source + (x.song.file ? ' · ' + x.song.file : '')].filter(Boolean).join(' · '))}</div></td>
                  <td class="st">${x.dup ? `<span class="dup">In library: “${app.esc(x.dup.title)}”</span>` : x.dupNew ? '<span class="dup">Repeated in these files</span>' : !x.song.lyrics.trim() ? '<span class="dup">No words</span>' : '<span class="new">New</span>'}
                    <div class="hint">${blocks(x.song.lyrics)} slides</div></td>
                </tr>`).join('')}</tbody></table>
              ${r.errors.length ? `<div class="imp-errors">${r.errors.map(e => `⚠ ${app.esc(e.file)}: ${app.esc(e.error)}`).join('<br>')}</div>` : ''}
            </div>
            <div class="imp-preview"><div class="detail-head" id="imp-ptitle"></div><pre id="imp-lyrics"></pre></div>
          </div>
          <div class="row"><span>Songs already in the library:</span>
            <label class="check"><input type="radio" name="imp-dup" value="skip" checked> skip them</label>
            <label class="check"><input type="radio" name="imp-dup" value="replace"> replace the words</label>
            <label class="check"><input type="radio" name="imp-dup" value="both"> keep both</label></div>`;
        const showPreview = (i) => {
          focus = i;
          const x = rows[i];
          $('#imp-ptitle', b).textContent = x.song.title + (x.song.ccli ? '  (CCLI ' + x.song.ccli + ')' : '');
          $('#imp-lyrics', b).textContent = x.song.lyrics || '(no words)';
          $$('tr[data-i]', b).forEach(tr => tr.classList.toggle('sel', +tr.dataset.i === i));
        };
        $$('tr[data-i]', b).forEach(tr => tr.onclick = (e) => { if (e.target.type !== 'checkbox') showPreview(+tr.dataset.i); });
        $$('input[data-i]', b).forEach(c => c.onchange = () => { rows[+c.dataset.i].on = c.checked; });
        $('#imp-all', b).onchange = (e) => { rows.forEach((x, i) => { x.on = e.target.checked; $(`input[data-i="${i}"]`, b).checked = x.on; }); };
        // picking "replace" or "keep both" ticks the duplicates
        $$('input[name=imp-dup]', b).forEach(rb => rb.onchange = () => {
          const v = rb.value;
          rows.forEach((x, i) => { if (x.dup) { x.on = v !== 'skip'; $(`input[data-i="${i}"]`, b).checked = x.on; } });
        });
        showPreview(0);
      },
      buttons: [{ label: 'Cancel' }, {
        label: 'Import', cls: 'primary', onClick: () => {
          const mode = ($('input[name=imp-dup]:checked', mdl.body) || {}).value || 'skip';
          let added = 0, replaced = 0;
          for (const x of rows) {
            if (!x.on) continue;
            const s = x.song;
            if (x.dup && mode === 'skip') continue;
            if (x.dup && mode === 'replace') {
              Object.assign(x.dup, { lyrics: s.lyrics, author: s.author || x.dup.author, copyright: s.copyright || x.dup.copyright, ccli: s.ccli || x.dup.ccli });
              replaced++;
              continue;
            }
            S.songs.push({ id: app.uid(), title: s.title, author: s.author, copyright: s.copyright, ccli: s.ccli, lyrics: s.lyrics, themeId: null, created: Date.now() });
            added++;
          }
          app.saveSongs(); app.renderSongs();
          app.toast(`Imported ${added} song${added === 1 ? '' : 's'}${replaced ? `, updated ${replaced}` : ''}`, 'ok');
        }
      }]
    });
    return mdl;
  }

  // ------------------------------------------------------------------ one-click EasyWorship
  async function runEw(chosen) {
    let r;
    try { r = await window.lw.importEasyWorship(chosen); } catch (e) { return app.toast('Import failed: ' + e.message, 'error'); }
    if (!r || (!r.songs.length && !r.errors.length)) return app.toast('No songs found in EasyWorship', 'error');
    return songs(r);
  }

  async function easyworship() {
    let d;
    try { d = await window.lw.importEasyWorship(); } catch (e) { return app.toast('EasyWorship search failed: ' + e.message, 'error'); }
    const cands = (d && d.candidates) || [];
    if (!cands.length) {
      return app.modal({
        title: 'No EasyWorship songs found', cls: 'narrow',
        build: (b) => {
          b.innerHTML = `<p>ScriptureFlow looked in the usual EasyWorship location (<code>Users\\Public\\Documents\\Softouch\\EasyWorship</code>) but found no song database on this PC.</p>
            <p>If EasyWorship stores its data elsewhere, or you have its <b>Songs.db</b> and <b>SongWords.db</b> together on a USB stick, use <b>Import Songs…</b> and pick the <b>Songs.db</b> file.</p>`;
        },
        buttons: [{ label: 'Close' }, { label: 'Import Songs…', cls: 'primary', onClick: () => songs() }]
      });
    }
    if (cands.length === 1) return runEw([cands[0]]);
    const picks = cands.map(() => true);
    app.modal({
      title: 'Import from EasyWorship', cls: 'narrow',
      build: (b) => {
        b.innerHTML = `<p>Found ${cands.length} EasyWorship song libraries on this PC. Choose which to import — duplicates are sorted out in the next step.</p>
          ${cands.map((c, i) => `<label class="check" style="display:block;margin:4px 0">
            <input type="checkbox" data-i="${i}" checked> <b>${app.esc(c.label)}</b> — ${c.count} song${c.count === 1 ? '' : 's'}</label>`).join('')}`;
        $$('input[data-i]', b).forEach(c => c.onchange = () => { picks[+c.dataset.i] = c.checked; });
      },
      buttons: [{ label: 'Cancel' }, {
        label: 'Import', cls: 'primary', onClick: () => {
          const chosen = cands.filter((_, i) => picks[i]);
          if (chosen.length) runEw(chosen);
        }
      }]
    });
  }

  // ------------------------------------------------------------------ PowerPoint / PDF
  let pdfjs = null;
  async function loadPdfJs() {
    if (pdfjs) return pdfjs;
    pdfjs = await import('../vendor/pdfjs/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', location.href).href;
    return pdfjs;
  }

  function noLibreOffice() {
    app.modal({
      title: 'PowerPoint import needs LibreOffice', cls: 'narrow',
      build: (b) => {
        b.innerHTML = `<p>ScriptureFlow turns PowerPoint slides into pictures with <b>LibreOffice</b>, a free office suite. It isn't installed on this PC.</p>
          <p>Either install LibreOffice (then import again; no restart needed), or open the presentation in PowerPoint, choose <b>File → Save As → PDF</b>, and import the PDF. PDF import works without LibreOffice.</p>`;
      },
      buttons: [{ label: 'Close' }, { label: 'Get LibreOffice', cls: 'primary', onClick: () => { window.open('https://www.libreoffice.org/download/download/'); } }]
    });
  }

  async function presentation() {
    let r;
    const wait = app.modal({ title: 'Import PowerPoint / PDF', cls: 'narrow', build: (b) => { b.innerHTML = '<p id="pp-msg">Choose a file…</p>'; }, buttons: [] });
    const say = (m) => { const el = $('#pp-msg', wait.body); if (el) el.textContent = m; };
    let cancelled = false;
    try {
      say('Choose a file…');
      r = await window.lw.presentPick();
      if (!r) { wait.close(); return; }
      if (r.error === 'NO_LIBREOFFICE') { wait.close(); noLibreOffice(); return; }
      say(r.converted ? 'Converted with LibreOffice. Making pictures…' : 'Reading the PDF…');
      const lib = await loadPdfJs();
      const task = lib.getDocument({ data: new Uint8Array(r.pdf), isEvalSupported: false });
      const doc = await task.promise;
      const id = app.uid() + '-' + Date.now().toString(36);
      const urls = [];
      const foot = $('.modal-foot', wait.body.parentNode);
      const cancel = document.createElement('button'); cancel.textContent = 'Cancel'; cancel.onclick = () => { cancelled = true; };
      foot.appendChild(cancel);
      for (let p = 1; p <= doc.numPages && !cancelled; p++) {
        say(`Page ${p} of ${doc.numPages}…`);
        const page = await doc.getPage(p);
        const v1 = page.getViewport({ scale: 1 });
        const scale = Math.min(1920 / v1.width, 1080 / v1.height) * 1;   // fit a 1920×1080 screen
        const vp = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
        await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp, background: '#ffffff' }).promise;
        const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
        urls.push(await window.lw.presentSavePage(id, p - 1, new Uint8Array(await blob.arrayBuffer())));
        page.cleanup();
      }
      await task.destroy();
      wait.close();
      if (cancelled || !urls.length) return app.toast('Import cancelled');
      const item = {
        id: app.uid(), type: 'presentation', title: r.name, themeId: null,
        slides: urls.map((u, i) => ({ text: '', label: 'Slide ' + (i + 1), media: { kind: 'image', url: u, fit: 'contain' } }))
      };
      app.addToSchedule(item);
      app.setPreview(item, 0);
      app.toast(`“${r.name}”: ${urls.length} slide${urls.length === 1 ? '' : 's'} added to the schedule`, 'ok');
    } catch (e) {
      wait.close();
      app.toast('Import failed: ' + (e && e.message ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : e), 'error');
    }
  }

  function init(ctx) {
    app = ctx; S = ctx.S;
    $('#btn-present-import').onclick = presentation;
  }

  window.LWImport = { init, songs, easyworship, presentation, findDuplicate };
})();
