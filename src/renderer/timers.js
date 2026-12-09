// Timers tab: countdown items (to a time of day or for a number of minutes, on black or over a
// theme background) and announcement loops (photos and text slides that advance by themselves,
// optionally with a countdown in the corner). The live side (end times, auto-advance) is in app.js.
(function () {
  'use strict';
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  let app = null, S = null;
  let picked = [];          // media ids in the order they were clicked

  // ------------------------------------------------------------------ countdown
  function countdownItem() {
    const mode = ($('input[name=cd-mode]:checked') || {}).value || 'time';
    const label = $('#cd-label').value.trim();
    const zeroText = $('#cd-zero').value.trim() || '0:00';
    const bg = $('#cd-bg').value;
    const themeId = $('#cd-theme').value || null;
    let spec, preview, title;
    if (mode === 'time') {
      const time = $('#cd-time').value || '10:00';
      spec = { mode: 'time', time };
      preview = time; title = 'Countdown to ' + time;
    } else {
      const min = Math.max(1, Math.min(600, +$('#cd-min').value || 5));
      spec = { mode: 'duration', seconds: Math.round(min * 60) };
      preview = LWRender.fmtCountdown(spec.seconds * 1000); title = `Countdown ${min} min`;
    }
    return {
      id: app.uid(), type: 'countdown', title, background: bg, themeId,
      countdown: Object.assign(spec, { label, zeroText }),
      slides: [{ text: '', label: 'Countdown', countdown: { label, zeroText, preview } }]
    };
  }

  // ------------------------------------------------------------------ announcement loop
  function photos() { return S.media.filter(m => m.kind === 'image'); }

  function renderPhotos() {
    const box = $('#loop-photos');
    const list = photos();
    picked = picked.filter(id => list.some(m => m.id === id));
    if (!list.length) { box.innerHTML = '<div class="hint">No photos in the media library yet: import them in the Media tab, or use text slides below.</div>'; return; }
    box.innerHTML = list.map(m => {
      const n = picked.indexOf(m.id);
      return `<div class="loop-photo ${n >= 0 ? 'on' : ''}" data-id="${m.id}" title="${app.esc(m.name)}"><img loading="lazy" src="${app.esc(m.url)}" draggable="false">${n >= 0 ? `<span class="n">${n + 1}</span>` : ''}</div>`;
    }).join('');
    $$('.loop-photo', box).forEach(el => el.onclick = () => {
      const id = el.dataset.id, i = picked.indexOf(id);
      if (i >= 0) picked.splice(i, 1); else picked.push(id);
      renderPhotos();
    });
  }

  function loopItem() {
    const media = picked.map(id => S.media.find(m => m.id === id)).filter(Boolean);
    const texts = $('#loop-text').value.replace(/\r/g, '').split(/\n\s*\n/).map(t => t.trim()).filter(Boolean);
    if (!media.length && !texts.length) { app.toast('Pick some photos or type a text slide', 'error'); return null; }
    const slides = media.map(m => ({ text: '', label: m.name, media: { kind: 'image', url: m.url, fit: m.fit || 'contain' } }))
      .concat(texts.map(t => ({ text: t, label: '' })));
    const seconds = Math.max(2, Math.min(600, +$('#loop-sec').value || 8));
    const item = {
      id: app.uid(), type: 'loop', title: $('#loop-title').value.trim() || 'Announcements', slides, themeId: null,
      autoAdvance: { seconds, loop: $('#loop-loop').checked }
    };
    if ($('#loop-cd').checked) item.overlay = { mode: 'time', time: $('#loop-cd-time').value || '10:00', label: $('#cd-label').value.trim(), zeroText: '' };
    return item;
  }

  function send(make, where) {
    const it = make();
    if (!it) return;
    if (where === 'preview') app.setPreview(it, 0);
    else if (where === 'schedule') app.addToSchedule(it);
    else { app.setPreview(it, 0); app.goLive(it, 0); }
  }

  function init(ctx) {
    app = ctx; S = ctx.S;
    $('#cd-theme').innerHTML = app.themeOptions(S.settings.songThemeId, false);
    const syncBg = () => { $('#cd-theme').disabled = false; };
    $('#cd-bg').onchange = syncBg;
    $('#cd-preview').onclick = () => send(countdownItem, 'preview');
    $('#cd-schedule').onclick = () => send(countdownItem, 'schedule');
    $('#cd-live').onclick = () => send(countdownItem, 'live');
    $('#cd-min').onfocus = () => { $('input[name=cd-mode][value=duration]').checked = true; };
    $('#cd-time').onfocus = () => { $('input[name=cd-mode][value=time]').checked = true; };
    $('#loop-preview').onclick = () => send(loopItem, 'preview');
    $('#loop-schedule').onclick = () => send(loopItem, 'schedule');
    $('#loop-live').onclick = () => send(loopItem, 'live');
  }

  function onTab(active) {
    if (!active) return;
    $('#cd-theme').innerHTML = app.themeOptions($('#cd-theme').value || S.settings.songThemeId, false);
    renderPhotos();
  }

  window.LWTimers = { init, onTab, countdownItem, loopItem };
})();
