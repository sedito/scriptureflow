/* ScriptureFlow control window */
(function () {
  'use strict';
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
  const esc = LWRender.esc;
  const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

  // ============================================================ state
  const S = {
    songs: [], themes: [], settings: {}, bible: null, bibles: [], bibleCache: {},
    schedule: { name: 'Untitled', path: null, items: [], dirty: false },
    selectedScheduleId: null,
    preview: { item: null, index: 0 },
    live: { item: null, index: 0 },
    output: { mode: 'full', black: false, clear: false, panic: false },
    projectorOpen: false,
    selectedSongId: null,
    selectedThemeId: null,
    scripture: { book: 42, chapter: 3, selStart: 16, selEnd: 16, search: null },
    queue: [],
    unseenDetections: 0,
    media: [], mediaTab: 'image', mediaSection: 'library', mediaSel: new Set(), mediaAnchor: null, cameras: [],
    mediaCtl: { playing: true, seq: 0, muted: false },
    alert: null,
    displays: [],
    autoPaused: false,       // announcement loop paused by the operator
    // stage display: booth message and sermon timer (seconds)
    stage: { message: '', onLive: 'off', timer: { duration: 1800, running: false, endsAt: 0, remaining: 1800, warn: 300 } }
  };

  const DEFAULT_SETTINGS = {
    displayId: null, windowed: false, mode: 'full',
    songThemeId: 'theme-worship', scriptureThemeId: 'theme-scripture', bibleVersion: 'KJV',
    versesPerSlide: 1, lowerThird: {}, resourcesHeight: 330,
    mediaView: { thumb: 'md', sort: 'added' },
    detection: { deviceId: '', autoLive: false, followUps: true, focused: false, engine: 'whisper', desktopAudio: false, voiceVersion: true, speakerProfile: 'bishop_simeon' },
    alert: {}, cameraFit: 'cover',
    panic: { mode: 'black', logoUrl: '' },
    updates: { enabled: true, url: '', notSunday: true },
    outputs: { roles: {}, stream: { window: false, ndi: false, background: 'green', ndiName: 'ScriptureFlow', size: '1920x1080', ndiContent: 'full' } },
    stage: { clock24: false, showNext: true, minutes: 30, warnMinutes: 5, scriptureLook: '' },
    remote: { enabled: false, pin: '', port: 8090, address: '' },
    follow: { enabled: true, readAlong: true, quotes: true },
    ai: { enabled: false, provider: 'claude', ollamaUrl: 'http://localhost:11434', ollamaModel: 'llama3.1', minInterval: 5 },
    alertMessages: [
      "Will the parent of child number __ please come to the children's church",
      'The owner of the car with registration __ is needed at the car park'
    ]
  };

  const DEFAULT_THEMES = [
    { id: 'theme-worship', name: 'Worship Blue', bgType: 'gradient', bgColor: '#0b1d4a', bgColor2: '#3a0d4f', fontFamily: 'Segoe UI', fontWeight: 700 },
    { id: 'theme-scripture', name: 'Scripture Classic', bgType: 'gradient', bgColor: '#1c140c', bgColor2: '#3d2812', fontFamily: 'Segoe UI', fontWeight: 700, fontSize: 96, align: 'left', refColor: '#e8c37a', lineHeight: 1.35 },
    { id: 'theme-dark', name: 'Simple Dark', bgType: 'color', bgColor: '#0a0a0a', fontFamily: 'Segoe UI', fontWeight: 700 },
    { id: 'theme-sunrise', name: 'Sunrise', bgType: 'gradient', bgColor: '#e0603a', bgColor2: '#5a1f6b', fontFamily: 'Segoe UI', fontWeight: 700, uppercase: true },
    { id: 'theme-green', name: 'Forest', bgType: 'gradient', bgColor: '#0d2b1f', bgColor2: '#06141a', fontFamily: 'Segoe UI', fontWeight: 700 }
  ].map(t => Object.assign({}, LWRender.DEFAULT_THEME, t));

  const SAMPLE_SONGS = [
    {
      title: 'Amazing Grace', author: 'John Newton', copyright: 'Public Domain',
      lyrics: `[Verse 1]\nAmazing grace! How sweet the sound\nThat saved a wretch like me!\nI once was lost, but now am found;\nWas blind, but now I see.\n\n[Verse 2]\n'Twas grace that taught my heart to fear,\nAnd grace my fears relieved;\nHow precious did that grace appear\nThe hour I first believed.\n\n[Verse 3]\nThrough many dangers, toils and snares,\nI have already come;\n'Tis grace hath brought me safe thus far,\nAnd grace will lead me home.\n\n[Verse 4]\nWhen we've been there ten thousand years,\nBright shining as the sun,\nWe've no less days to sing God's praise\nThan when we'd first begun.`
    },
    {
      title: 'Holy, Holy, Holy', author: 'Reginald Heber', copyright: 'Public Domain',
      lyrics: `[Verse 1]\nHoly, holy, holy! Lord God Almighty!\nEarly in the morning our song shall rise to Thee;\nHoly, holy, holy, merciful and mighty!\nGod in three Persons, blessed Trinity!\n\n[Verse 2]\nHoly, holy, holy! All the saints adore Thee,\nCasting down their golden crowns around the glassy sea;\nCherubim and seraphim falling down before Thee,\nWho wast, and art, and evermore shalt be.\n\n[Verse 3]\nHoly, holy, holy! though the darkness hide Thee,\nThough the eye of sinful man Thy glory may not see;\nOnly Thou art holy; there is none beside Thee,\nPerfect in power, in love, and purity.\n\n[Verse 4]\nHoly, holy, holy! Lord God Almighty!\nAll Thy works shall praise Thy Name, in earth, and sky, and sea;\nHoly, holy, holy; merciful and mighty!\nGod in three Persons, blessed Trinity!`
    }
  ];

  // ============================================================ persistence
  const saveSongs = debounce(() => lw.save('songs', S.songs), 300);
  const saveMedia = debounce(() => lw.save('media', S.media), 300);
  const saveThemes = debounce(() => lw.save('themes', S.themes), 300);
  const saveSettings = debounce(() => lw.save('settings', Object.assign({}, S.settingsRaw, S.settings)), 300);
  const saveCurrentSchedule = debounce(() => lw.save('schedule-current', {
    name: S.schedule.name, path: S.schedule.path, items: itemsForSave(S.schedule.items), dirty: S.schedule.dirty
  }), 400);

  // ============================================================ toasts & modals
  function toast(msg, kind) {
    const el = document.createElement('div');
    el.className = 'toast ' + (kind || '');
    el.textContent = msg;
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), kind === 'error' ? 6000 : 3000);
  }

  let modalOpen = 0;
  // Opens a modal. build(body) fills it; buttons: [{label, cls, onClick -> false keeps open}]
  function modal({ title, cls, build, buttons, onClose }) {
    const back = document.createElement('div');
    back.className = 'modal-backdrop';
    back.innerHTML = `<div class="modal ${cls || ''}"><div class="modal-head">${esc(title)}</div><div class="modal-body"></div><div class="modal-foot"></div></div>`;
    const body = $('.modal-body', back), foot = $('.modal-foot', back);
    let closed = false;
    const close = () => {
      if (closed) return; closed = true;
      back.remove(); modalOpen--; document.removeEventListener('keydown', onKey, true);
      if (onClose) onClose();
    };
    const onKey = (e) => {
      // with dialogs on top of each other, Escape closes only the top one
      if (e.key === 'Escape' && back === back.parentNode.lastElementChild) { e.stopPropagation(); close(); }
    };
    (buttons || [{ label: 'Close' }]).forEach(b => {
      const btn = document.createElement('button');
      btn.textContent = b.label; if (b.cls) btn.className = b.cls;
      btn.onclick = async () => {
        const r = b.onClick ? await b.onClick() : true;
        if (r !== false) close();
      };
      foot.appendChild(btn);
    });
    document.getElementById('modal-root').appendChild(back);
    modalOpen++;
    document.addEventListener('keydown', onKey, true);
    if (build) build(body, close);
    const first = $('input, textarea', body);
    if (first) setTimeout(() => first.focus(), 30);
    return { close, body };
  }

  function confirmBox(message, okLabel) {
    return new Promise(resolve => {
      let result = false;
      modal({
        title: 'Please confirm', cls: 'narrow',
        build: b => { b.innerHTML = `<p style="margin:0;line-height:1.5">${esc(message)}</p>`; },
        buttons: [{ label: 'Cancel' }, { label: okLabel || 'OK', cls: 'primary', onClick: () => { result = true; } }],
        onClose: () => resolve(result)
      });
    });
  }

  // one-line text prompt; resolves the trimmed value, or null if cancelled
  function promptBox({ title, label, value, okLabel, placeholder }) {
    return new Promise(resolve => {
      let result = null, input;
      modal({
        title: title || 'Enter a value', cls: 'narrow',
        build: b => {
          b.innerHTML = `<label class="field">${esc(label || '')}<input type="text" id="prompt-input"></label>`;
          input = $('#prompt-input', b);
          input.value = value || ''; if (placeholder) input.placeholder = placeholder;
          input.onkeydown = (e) => { if (e.key === 'Enter') { result = input.value.trim(); e.preventDefault(); b.closest('.modal').querySelector('.modal-foot .primary').click(); } };
        },
        buttons: [{ label: 'Cancel' }, { label: okLabel || 'Save', cls: 'primary', onClick: () => { result = input.value.trim(); } }],
        onClose: () => resolve(result)
      });
    });
  }

  // a right-click menu at (x, y). items: {label, onClick, disabled, checked, danger, sep, head}
  let openCtxMenu = null;
  function popupMenu(x, y, items) {
    if (openCtxMenu) openCtxMenu();
    const el = document.createElement('div');
    el.className = 'ctxmenu';
    items.filter(Boolean).forEach(it => {
      if (it.sep) { const s = document.createElement('div'); s.className = 'sep'; el.appendChild(s); return; }
      if (it.head) { const h = document.createElement('div'); h.className = 'ctx-head'; h.textContent = it.label; h.title = it.label; el.appendChild(h); return; }
      const b = document.createElement('button');
      b.innerHTML = `<span class="ck">${it.checked ? '✓' : ''}</span><span>${esc(it.label)}</span>`;
      if (it.danger) b.classList.add('danger');
      b.disabled = !!it.disabled;
      b.onclick = () => { close(); if (it.onClick) it.onClick(); };
      el.appendChild(b);
    });
    document.body.appendChild(el);
    // keep it inside the window
    const r = el.getBoundingClientRect();
    el.style.left = Math.max(6, Math.min(x, window.innerWidth - r.width - 6)) + 'px';
    el.style.top = Math.max(6, Math.min(y, window.innerHeight - r.height - 6)) + 'px';
    const close = () => {
      if (openCtxMenu !== close) return;
      openCtxMenu = null; el.remove();
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', close); window.removeEventListener('resize', close);
      document.removeEventListener('scroll', close, true);
    };
    const onDown = (e) => { if (!e.target.closest('.ctxmenu')) close(); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    openCtxMenu = close;
    setTimeout(() => {
      document.addEventListener('mousedown', onDown, true);
      document.addEventListener('keydown', onKey, true);
      window.addEventListener('blur', close); window.addEventListener('resize', close);
      document.addEventListener('scroll', close, true);
    }, 0);
    return close;
  }

  // ============================================================ slides
  const SECTION_RE = /^\s*(?:\[(.+)\]|((?:verse|chorus|refrain|bridge|pre-?chorus|tag|intro|outro|ending|interlude|vamp)(?:\s*\d+)?)\s*:?)\s*$/i;

  function songToSlides(song) {
    const blocks = String(song.lyrics || '').replace(/\r/g, '').split(/\n\s*\n/).map(b => b.trim()).filter(Boolean);
    const slides = [];
    for (const block of blocks) {
      const lines = block.split('\n');
      let label = '';
      const m = SECTION_RE.exec(lines[0]);
      if (m) { label = (m[1] || m[2]).trim(); lines.shift(); }
      const text = lines.join('\n').trim();
      if (text) slides.push({ text, label });
      else if (label && slides.length === 0) continue;
    }
    if (!slides.length) slides.push({ text: song.title || '', label: 'Title' });
    return slides;
  }

  function verseText(book, chapter, verse) {
    const ch = S.bible && S.bible.books[book] && S.bible.books[book].chapters[chapter - 1];
    return ch ? ch[verse - 1] : '';
  }

  // the small credit line on slides (a modern version's copyright notice; the KJV needs none)
  function creditFor(version) {
    const b = bibleInfo(version);
    const c = b && b.credit ? String(b.credit) : '';
    return c && c !== version ? c : '';
  }

  // themeId: the item's own theme, whose second version (dual display) is added to each slide
  function scriptureSlides(ref, perSlide, themeId) {
    let version = ref.version || currentVersion();
    let bible = S.bibleCache[version] || S.bible;
    let ch = bible.books[ref.book] && bible.books[ref.book].chapters[ref.chapter - 1];
    if (!bible.virtual && (!ch || !ch.length)) {
      // this version lacks the passage (e.g. an imported New Testament): fall back to the KJV
      version = 'KJV'; bible = S.bibleCache.KJV || S.bible;
      ch = bible.books[ref.book].chapters[ref.chapter - 1] || [];
    }
    ch = ch || [];
    const start = ref.verse || 1;
    const end = ref.verse ? Math.min(ref.verseEnd || ref.verse, ch.length || 999) : ch.length;
    perSlide = Math.max(1, perSlide || 1);
    // dual display: the theme's second version, when it is loaded
    const theme = themeFor({ type: 'scripture', themeId: themeId || null });
    const v2 = theme.dualVersion && theme.dualVersion !== version ? theme.dualVersion : '';
    const b2 = v2 && S.bibleCache[v2] && S.bibleCache[v2] ? S.bibleCache[v2] : null;
    const ch2 = b2 && b2.books[ref.book] ? b2.books[ref.book].chapters[ref.chapter - 1] || [] : null;
    const credit = [creditFor(version), b2 ? creditFor(v2) : ''].filter(Boolean).join(' · ');
    const failed = bible.virtual && bible.failed && bible.failed.has(ref.book + '|' + ref.chapter);
    const slides = [];
    for (let v = start; v <= end; v += perSlide) {
      const last = Math.min(end, v + perSlide - 1);
      const verses = [], verses2 = [];
      for (let n = v; n <= last; n++) {
        if (ch[n - 1]) verses.push({ n, text: ch[n - 1] });
        if (ch2 && ch2[n - 1]) verses2.push({ n, text: ch2[n - 1] });
      }
      const label = RefParser.formatRef(ref.book, ref.chapter, v, last);
      const slabel = v === last ? 'v' + v : `v${v}-${last}`;
      if (!verses.length) {
        // an API.Bible passage not fetched yet: blank on the screens, "Needs internet" for the operator
        if (bible.virtual) slides.push({ verses: [], text: '', ref: label + ' (' + version + ')', label: slabel, pending: true, note: failed ? 'Needs internet' : 'Loading…' });
        continue;   // verse not in this translation (e.g. Matthew 17:21 in modern versions)
      }
      const s = {
        verses, ref: label + ' (' + version + (verses2.length ? ' · ' + v2 : '') + ')', label: slabel,
        text: verses.map(x => x.n + ' ' + x.text).join(' ')
      };
      if (verses2.length) s.verses2 = verses2;
      if (credit) s.credit = credit;
      slides.push(s);
    }
    if (!slides.length) slides.push({ verses: [], text: '', ref: RefParser.formatRef(ref.book, ref.chapter, ref.verse, ref.verseEnd) + ' (' + version + ')', label: '—' });
    return slides;
  }

  function makeSongItem(song) {
    return { id: uid(), type: 'song', songId: song.id, title: song.title, slides: songToSlides(song), themeId: song.themeId || null, font: song.font || null };
  }

  function makeScriptureItem(ref) {
    const r = { book: ref.book, chapter: ref.chapter, verse: ref.verse || null, verseEnd: ref.verseEnd || null, version: ref.version || currentVersion() };
    const vb = S.bibleCache[r.version];
    const has = vb && (vb.virtual || (vb.books[r.book] && vb.books[r.book].chapters[r.chapter - 1] && vb.books[r.book].chapters[r.chapter - 1].length));
    if (!has && S.bibleCache.KJV) r.version = 'KJV';   // passage not in this version
    const item = {
      id: uid(), type: 'scripture', ref: r,
      title: RefParser.formatRef(r.book, r.chapter, r.verse, r.verseEnd) + ' (' + r.version + ')',
      slides: scriptureSlides(r, S.settings.versesPerSlide), themeId: null
    };
    ensureItem(item);
    return item;
  }

  // ---- online versions (API.Bible): text arrives after the item is made; fetch it, then rebuild
  const fetching = new Map();
  const ipcError = (e) => String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const offlineSaid = new Map();
  function noteOffline(abbrev, msg) {
    const t = offlineSaid.get(abbrev);
    if (t && Date.now() - t < 60000) return;
    offlineSaid.set(abbrev, Date.now());
    toast(abbrev + ': ' + msg, 'error');     // the operator only: the screens stay blank
  }
  function ensurePassage(abbrev, ref) {
    const vb = S.bibleCache[abbrev];
    if (!vb || vb.source !== 'api') return Promise.resolve('have');
    const ch = vb.books[ref.book] && vb.books[ref.book].chapters[ref.chapter - 1];
    if (!ch || !ch.length) return Promise.resolve('have');
    const first = ref.verse || 1, last = ref.verse ? Math.min(ref.verseEnd || ref.verse, ch.length) : ch.length;
    let missing = false;
    for (let v = first; v <= last; v++) if (!ch[v - 1]) { missing = true; break; }
    if (!missing) return Promise.resolve('have');
    // the whole chapter is on its way (the verse table asked for it): wait for that one
    const chapterKey = [abbrev, ref.book, ref.chapter, '', ''].join('|');
    if (ref.verse && fetching.has(chapterKey)) return fetching.get(chapterKey).then(() => ensurePassage(abbrev, ref));
    const q = { book: ref.book, chapter: ref.chapter, verse: ref.verse || null, verseEnd: ref.verse ? (ref.verseEnd || null) : null };
    const k = [abbrev, q.book, q.chapter, q.verse || '', q.verseEnd || ''].join('|');
    if (fetching.has(k)) return fetching.get(k);
    const fk = ref.book + '|' + ref.chapter;
    const p = lw.biblesPassage(abbrev, q).then(r => {
      for (const v of (r && r.verses) || []) if (v.verse >= 1 && v.verse <= ch.length) ch[v.verse - 1] = v.text;
      if (r && r.stale && r.error) noteOffline(abbrev, r.error);
      if (r && r.verses && r.verses.length) vb.failed.delete(fk); else vb.failed.add(fk);
      return 'fetched';
    }, e => { vb.failed.add(fk); noteOffline(abbrev, 'Needs internet: ' + ipcError(e)); return 'failed'; })
      .finally(() => { fetching.delete(k); fillVerseRows(abbrev, ref.book, ref.chapter); });
    fetching.set(k, p);
    return p;
  }
  // fetch what an item needs (its version and the theme's second version), then rebuild its slides
  async function ensureItem(item) {
    if (!item || item.type !== 'scripture' || !item.ref) return;
    const theme = themeFor(item);
    const vs = [item.ref.version, theme.dualVersion].filter((v, i, a) => v && a.indexOf(v) === i && bibleInfo(v));
    let changed = false;
    for (const v of vs) {
      if (!S.bibleCache[v]) { try { await loadBible(v); changed = true; } catch { continue; } }
      if ((await ensurePassage(v, item.ref)) !== 'have') changed = true;
    }
    if (changed) rebuildScripture(item);
  }
  function rebuildScripture(item) {
    if (!item || item.type !== 'scripture' || !item.ref) return;
    if (!S.bibleCache[item.ref.version] && bibleInfo(item.ref.version)) return;   // ensureItem loads it, then rebuilds
    item.slides = scriptureSlides(item.ref, S.settings.versesPerSlide, item.themeId);
    if (S.preview.item === item) { S.preview.index = Math.max(0, Math.min(S.preview.index, item.slides.length - 1)); renderPreview(); }
    if (S.live.item === item) { S.live.index = Math.max(0, Math.min(S.live.index, item.slides.length - 1)); renderLive(); }
    else if (S.schedule.items.includes(item)) renderSchedule();
  }
  // after a theme, version or schedule change: every scripture item in the schedule, Preview and Live
  function refreshScriptureItems() {
    new Set([...S.schedule.items, S.preview.item, S.live.item].filter(it => it && it.type === 'scripture' && it.ref))
      .forEach(it => { rebuildScripture(it); ensureItem(it); });
  }
  const isApiVersion = (v) => { const b = bibleInfo(v); return !!(b && b.source === 'api'); };
  // API.Bible text is kept only in its 30-day cache: saved schedules hold the reference, not the words
  function itemsForSave(items) {
    return items.map(it => {
      if (!it || it.type !== 'scripture' || !it.ref) return it;
      if (!isApiVersion(it.ref.version) && !isApiVersion(themeFor(it).dualVersion)) return it;
      return Object.assign({}, it, { slides: it.slides.map(s => ({ ref: s.ref, label: s.label, verses: [], text: '', pending: true })) });
    });
  }

  function makeCustomItem(title, text) {
    const slides = String(text).replace(/\r/g, '').split(/\n\s*\n/).map(t => t.trim()).filter(Boolean).map(t => ({ text: t, label: '' }));
    return { id: uid(), type: 'custom', title: title || 'Text', text, slides: slides.length ? slides : [{ text: '', label: '' }], themeId: null };
  }

  function themeFor(item) {
    const id = (item && item.themeId) ||
      (item && item.type === 'scripture' ? S.settings.scriptureThemeId : S.settings.songThemeId);
    let t = S.themes.find(x => x.id === id) || S.themes[0] || LWRender.DEFAULT_THEME;
    // a countdown "full screen" on black keeps the theme's font but not its background
    if (item && item.type === 'countdown' && item.background === 'black') t = Object.assign({}, t, { bgType: 'color', bgColor: '#000000' });
    // a song may override the theme's font with its own
    if (item && item.font) t = Object.assign({}, t, { fontFamily: item.font });
    return t;
  }

  // ============================================================ output / slide thumbnails
  // Preview and Live show every slide of the item as a rendered thumbnail (no separate monitor).
  const panes = {
    preview: { list: null, stages: [], key: null, io: null, item: null },
    live: { list: null, stages: [], key: null, io: null, item: null }
  };

  // A countdown's end time is fixed when its item goes live (a set time of day, or now + duration).
  function countdownEnd(spec) {
    if (!spec) return 0;
    if (spec.mode === 'time') {
      const m = /^(\d{1,2}):(\d{2})$/.exec(spec.time || '');
      if (!m) return Date.now();
      const d = new Date(); d.setHours(+m[1], +m[2], 0, 0);
      if (d.getTime() < Date.now() - 6 * 3600 * 1000) d.setDate(d.getDate() + 1);   // e.g. 00:30 set at 23:50
      return d.getTime();
    }
    return Date.now() + Math.max(1, +spec.seconds || 60) * 1000;
  }
  function armTimers(item) {
    S.live.cdEnd = item && item.countdown ? countdownEnd(item.countdown) : 0;
    S.live.ovEnd = item && item.overlay ? countdownEnd(item.overlay) : 0;
  }

  function liveState() {
    const item = S.live.item;
    let slide = item ? item.slides[S.live.index] || null : null;
    if (item && ((item.countdown && !S.live.cdEnd) || (item.overlay && !S.live.ovEnd))) armTimers(item);   // e.g. after a restart
    if (slide && slide.countdown) slide = Object.assign({}, slide, { countdown: Object.assign({}, slide.countdown, { endAt: S.live.cdEnd }) });
    return {
      slide,
      overlay: item && item.overlay ? { endAt: S.live.ovEnd, label: item.overlay.label || '', zeroText: item.overlay.zeroText || '0:00' } : null,
      theme: themeFor(item),
      mode: S.output.mode,
      black: S.output.black,
      logo: S.output.black ? (S.settings.panic.logoUrl || '') : '',     // the Logo button
      clear: S.output.clear,
      lowerThird: S.settings.lowerThird,
      mediaCtl: S.mediaCtl,
      alert: S.alert,
      // for the recording timeline (the renderer ignores these)
      item: item ? { id: item.id, title: item.title || '', type: item.type } : null,
      index: item ? S.live.index : null
    };
  }

  function isVideoSlide(s) { return !!(s && s.media && s.media.kind === 'video'); }

  // What the outputs (projector, recording, stream) get; panic covers everything with the logo or black.
  function outputState() {
    const st = liveState();
    st.panic = S.output.panic ? { mode: S.settings.panic.mode, logoUrl: S.settings.panic.logoUrl } : null;
    // the sermon timer on the live screen (Stage tab), for the preacher
    const t = S.stage.timer;
    st.sermonTimer = S.stage.onLive === 'corner'
      ? { mode: 'corner', running: t.running, endsAt: t.endsAt, remaining: t.remaining, warn: t.warn } : null;
    return st;
  }

  function pushOutput() {
    const st = liveState();
    lw.sendProjectorState(outputState());
    pushStage();
    syncLiveThumbs();
    // toolbar toggles
    $('#btn-black').classList.toggle('on', S.output.black);
    $('#btn-clear').classList.toggle('on', S.output.clear);
    const tags = [];
    if (S.output.panic) tags.push('<span class="k" style="color:#fff;background:#e5484d;padding:0 4px;border-radius:3px">CLEAR</span>');
    if (S.alert) tags.push('<span class="k" style="color:#ffb347">ALERT</span>');
    if (S.output.black) tags.push('<span class="k" style="color:#ff8a8d">LOGO</span>');
    if (S.output.clear) tags.push('<span class="k" style="color:#f5a524">NO TEXT</span>');
    if (S.output.mode === 'lowerthird') tags.push('<span class="k" style="color:#4cc38a">LOWER THIRD</span>');
    if (S.stage.onLive === 'corner') tags.push(`<button class="small auto-tag on" id="btn-sermon-live" title="The sermon timer is on the live screen; click to take it off">⏱ Timer on screen ✕</button>`);
    if (S.live.item && S.live.item.autoAdvance) {
      const a = S.live.item.autoAdvance;
      tags.push(`<button class="small auto-tag ${S.autoPaused ? '' : 'on'}" id="btn-auto" title="Slides advance by themselves; click to ${S.autoPaused ? 'resume' : 'pause'}">${S.autoPaused ? '▶ Auto paused' : '⟳ Auto ' + a.seconds + ' s'}</button>`);
    }
    $('#live-tags').innerHTML = tags.join(' ');
    const auto = $('#btn-auto');
    if (auto) auto.onclick = () => { S.autoPaused = !S.autoPaused; autoKey = ''; renderLive(); };
    const sl = $('#btn-sermon-live');
    if (sl) sl.onclick = () => LWOutputs.setOnLive('off');
    // video transport
    const vid = isVideoSlide(st.slide) && !S.output.clear;
    $('#live-vid-bar').hidden = !vid;
    if (vid) {
      $('#btn-vid-play').textContent = S.mediaCtl.playing ? '❚❚' : '▶';
      $('#btn-vid-mute').textContent = S.mediaCtl.muted ? '🔇' : '🔊';
      updateVidBar();
    }
    // alert strip
    $('#alert-strip').hidden = !S.alert;
    $('#alert-dot').hidden = !S.alert;
    $('#alert-strip-text').textContent = S.alert ? S.alert.text : '';
    const as = $('#alert-status');
    if (as) { as.textContent = S.alert ? 'Showing: ' + S.alert.text : 'No alert showing'; as.className = 'detect-status ' + (S.alert ? 'listening' : ''); }
  }

  // How a pane shows an item: 'grid' (every slide as a thumbnail), 'text' (a song in Preview: the whole
  // song as a list of its verses) or 'single' (a song in Live: only the verse on the screen).
  function paneMode(name, item) {
    if (!item || item.type !== 'song' || item.slides.length < 2) return 'grid';
    return name === 'preview' ? 'text' : 'single';
  }
  const sameItem = (a, b) => !!(a && b && (a === b || (a.id && a.id === b.id)));

  // Build (or reuse) the slide list of a pane.
  function renderSlideList(name, item, activeIndex, onClick, onDbl) {
    const p = panes[name];
    p.list = p.list || $('#' + name + '-slides');
    const mode = paneMode(name, item);
    const theme = item ? themeFor(item) : null;
    const key = item ? JSON.stringify([item.id, item.slides, theme, S.output.mode, S.settings.lowerThird, name === 'live' ? S.live.cdEnd : 0, mode, mode === 'single' ? activeIndex : -1]) : '';
    if (key !== p.key || p.item !== item) {
      p.key = key; p.item = item; p.mode = mode;
      p.stages.forEach(s => s && s.destroy());
      p.stages = [];
      if (p.io) p.io.disconnect();
      p.list.innerHTML = '';
      p.list.classList.toggle('as-text', mode === 'text');
      if (!item) {
        p.list.innerHTML = '<div class="empty" style="grid-column:1/-1">Nothing here yet</div>';
      } else if (mode === 'text') {
        item.slides.forEach((s, i) => {
          const li = document.createElement('li');
          li.dataset.i = i;
          li.className = 'txt-row';
          li.innerHTML = `<div class="num">${i + 1}</div><div class="body">${s.label ? `<div class="lbl">${esc(s.label)}</div>` : ''}<div class="lines">${esc(s.text || '').replace(/\n/g, '<br>')}</div></div>`;
          li.onclick = () => onClick(i);
          if (onDbl) li.ondblclick = () => onDbl(i);
          p.list.appendChild(li);
        });
      } else {
        const base = { theme, mode: S.output.mode, lowerThird: S.settings.lowerThird };
        p.io = new IntersectionObserver(entries => entries.forEach(en => {
          if (!en.isIntersecting) return;
          const i = +en.target.dataset.i;
          p.io.unobserve(en.target);
          if (p.stages[i]) return;
          let slide = item.slides[i];
          // a live countdown ticks in the live pane too
          if (name === 'live' && slide.countdown && S.live.cdEnd) slide = Object.assign({}, slide, { countdown: Object.assign({}, slide.countdown, { endAt: S.live.cdEnd }) });
          // the live pane plays a video slide (muted) so the operator sees where it is
          const st = new LWRender.Stage($('.thumb', en.target), { playVideo: false, playMedia: name === 'live' && isVideoSlide(slide), audio: false, operator: true });
          st.update(Object.assign({ slide }, base, name === 'live' ? { mediaCtl: S.mediaCtl } : {}));
          p.stages[i] = st;
        }), { root: p.list, rootMargin: '200px' });
        item.slides.forEach((s, i) => {
          if (mode === 'single' && i !== activeIndex) return;
          const li = document.createElement('li');
          li.dataset.i = i;
          const cap = s.media ? (s.label || s.media.label || s.media.kind) : (s.label || firstLine(s.text));
          li.innerHTML = `<div class="thumb"></div><div class="cap"><b>${i + 1}</b>${esc(cap || '')}</div>`;
          li.onclick = () => onClick(i);
          if (onDbl) li.ondblclick = () => onDbl(i);
          p.list.appendChild(li);
          p.io.observe(li);
        });
      }
    }
    fitSlideGrid(p);
    const rows = Array.from(p.list.children);
    rows.forEach(li => li.classList.toggle('active', +li.dataset.i === activeIndex));
    if (name === 'preview') markPreviewLive();
    if (name === 'live') {
      const nav = $('#live-nav');
      nav.hidden = mode !== 'single';
      if (mode === 'single') {
        $('#live-pos').textContent = `Slide ${activeIndex + 1} of ${item.slides.length}`;
        $('#live-prev').disabled = activeIndex <= 0;
        $('#live-next').disabled = activeIndex >= item.slides.length - 1;
      }
    }
    const act = rows.find(li => +li.dataset.i === activeIndex);
    if (act && act.scrollIntoViewIfNeeded) act.scrollIntoViewIfNeeded(false);
  }

  // A song that is both in Preview and Live: mark the verse on the screen in the Preview list.
  function markPreviewLive() {
    const p = panes.preview;
    if (!p.list) return;
    const live = p.mode === 'text' && sameItem(p.item, S.live.item) ? S.live.index : -1;
    Array.from(p.list.children).forEach(li => li.classList.toggle('is-live', +li.dataset.i === live));
  }

  // Size the slide grid to the pane: pick the column count that makes the slides as large as possible
  // while all of them fit without scrolling. One slide fills the pane; long items (a whole chapter)
  // fall back to a scrolling grid of readable thumbnails.
  const MIN_TILE = 200, GAP = 8, PAD = 8, CAP_H = 22;
  function fitSlideGrid(p) {
    const list = p.list;
    if (!p.ro) {
      p.ro = new ResizeObserver(() => fitSlideGrid(p));
      p.ro.observe(list);
    }
    const n = !p.item || p.mode === 'text' ? 0 : p.mode === 'single' ? 1 : p.item.slides.length;
    const W = list.clientWidth - PAD * 2 - 2, H = list.clientHeight - PAD * 2 - 2;
    if (!n) { list.classList.remove('fit'); list.style.gridTemplateColumns = ''; return; }
    if (W <= 0 || H <= 0) return;
    let best = null;
    for (let cols = 1; cols <= n; cols++) {
      const rows = Math.ceil(n / cols);
      // largest tile width that fits both the width and the height
      const wByW = (W - GAP * (cols - 1)) / cols;
      const wByH = ((H - GAP * (rows - 1)) / rows - CAP_H) * 16 / 9;
      const w = Math.floor(Math.min(wByW, wByH));
      if (!best || w > best.w) best = { cols, w };
    }
    const fits = best.w >= MIN_TILE;
    list.classList.toggle('fit', fits);
    list.style.gridTemplateColumns = fits ? `repeat(${best.cols}, ${best.w}px)` : '';
  }

  function firstLine(t) { return String(t || '').split('\n')[0].slice(0, 60); }

  // Mirror output state (black/clear, video play/pause) on the live thumbnails.
  function syncLiveThumbs() {
    const p = panes.live;
    if (!p.list) return;
    p.list.classList.toggle('is-black', S.output.black);
    p.list.classList.toggle('is-clear', S.output.clear);
    p.stages.forEach((st, i) => {
      if (st && p.item && isVideoSlide(p.item.slides[i])) {
        st.update({ slide: p.item.slides[i], theme: themeFor(p.item), mode: S.output.mode, lowerThird: S.settings.lowerThird,
          mediaCtl: i === S.live.index ? S.mediaCtl : { playing: false, seq: -1 } });
      }
    });
  }

  function renderPreview() {
    const item = S.preview.item;
    $('#preview-title').textContent = item ? item.title : '';
    renderSlideList('preview', item, S.preview.index,
      i => {
        S.preview.index = i;
        // a song that is already live: clicking a verse puts that verse on the screen
        if (paneMode('preview', item) === 'text' && sameItem(item, S.live.item)) { goLive(S.live.item, i); renderPreview(); return; }
        renderPreview(); pushStage();
      },
      i => { S.preview.index = i; goLiveFromPreview(); renderPreview(); });
  }

  function renderLive() {
    const item = S.live.item;
    $('#live-title').textContent = item ? item.title : '';
    renderSlideList('live', item, S.live.index, i => {
      if (i !== S.live.index) restartMedia();
      S.live.index = i; S.output.black = false; S.output.clear = false; markManual(); renderLive(); followLiveSlide();
    });
    markPreviewLive();
    pushOutput();
    renderSchedule();
    scheduleAutoAdvance();
  }

  // Announcement loops (and any item with autoAdvance) step on by themselves.
  let autoKey = '', autoTimer = null;
  function scheduleAutoAdvance() {
    const it = S.live.item, aa = it && it.autoAdvance;
    const key = it && aa && !S.autoPaused && it.slides.length > 1 ? it.id + ':' + S.live.index : '';
    if (key === autoKey) return;
    autoKey = key;
    clearTimeout(autoTimer);
    if (!key) return;
    autoTimer = setTimeout(() => {
      autoKey = '';
      if (S.live.item !== it || S.autoPaused) return;
      let n = S.live.index + 1;
      if (n >= it.slides.length) { if (!aa.loop) return; n = 0; }
      S.live.index = n;
      restartMedia();
      renderLive();
    }, Math.max(2, +aa.seconds || 8) * 1000);
  }

  // ============================================================ stage display + phone remote state
  function slideInfo(item, i) {
    const s = item && item.slides[i];
    if (!s) return null;
    const kind = s.media ? s.media.kind : s.countdown ? 'countdown' : 'text';
    const text = s.media ? (s.label || '') : s.countdown ? (s.countdown.label || '') :
      Array.isArray(s.verses) && s.verses.length ? s.verses.map(v => v.n + ' ' + v.text).join(' ') : (s.text || '');
    const info = { title: item.title || '', label: s.label || '', text, ref: s.ref || '', kind, index: i, count: item.slides.length, type: item.type };
    // a camera, video or photo fills the stage display too
    if (s.media) info.src = { kind, deviceId: s.media.deviceId || '', label: s.media.label || '', url: s.media.url || '', fit: s.media.fit || '', loop: !!s.media.loop };
    return info;
  }

  function stageState() {
    const item = S.live.item, i = S.live.index;
    let next = null;
    if (item && i + 1 < item.slides.length) next = slideInfo(item, i + 1);
    else if (item && item.autoAdvance && item.autoAdvance.loop) next = slideInfo(item, 0);
    else if (item) {
      const k = S.schedule.items.findIndex(x => x.id === item.id);
      if (k >= 0 && S.schedule.items[k + 1]) next = slideInfo(S.schedule.items[k + 1], 0);
    } else if (S.schedule.items[0]) next = slideInfo(S.schedule.items[0], 0);
    return {
      current: item ? slideInfo(item, i) : null, next,
      message: S.stage.message, timer: S.stage.timer, timerOnly: S.stage.onLive === 'full',
      mediaCtl: { playing: !!S.mediaCtl.playing, seq: S.mediaCtl.seq || 0, seek: S.mediaCtl.seek || null }, showNext: S.settings.stage.showNext !== false,
      black: S.output.black, clear: S.output.clear, panic: !!S.output.panic,
      scriptureLook: stageScriptureLook(item),
      logo: S.output.black ? (S.settings.panic.logoUrl || '') : '',
      // a Timers-tab countdown (or a loop's corner countdown) that is live: the stage display shows it too
      countdown: item && item.countdown && S.live.cdEnd ? { endAt: S.live.cdEnd, label: item.countdown.label || '', zeroText: item.countdown.zeroText || '0:00' }
        : item && item.overlay && S.live.ovEnd ? { endAt: S.live.ovEnd, label: item.overlay.label || '', zeroText: item.overlay.zeroText || '0:00' } : null,
      schedule: S.schedule.items.map(x => ({ id: x.id, title: x.title, type: x.type === 'media' ? x.mediaKind : x.type })),
      liveItemId: item ? item.id : null, scheduleName: S.schedule.name || '',
      // for the phone remote: Preview and Live with all their slides
      live: remoteItem(item, i), preview: remoteItem(S.preview.item, S.preview.index)
    };
  }
  // Stage tab → Scriptures on the stage display: '' plain, 'live' the live screen's theme, or a theme id
  function stageScriptureLook(item) {
    const look = S.settings.stage.scriptureLook;
    if (!look || !item || item.type !== 'scripture') return null;
    const t = look === 'live' ? themeFor(item) : S.themes.find(x => x.id === look);
    if (!t) return null;
    const pick = ['bgType', 'bgColor', 'bgColor2', 'bgUrl', 'bgPoster', 'bgDim', 'fontFamily', 'color', 'refColor', 'align', 'italic', 'shadow'];
    const o = {};
    pick.forEach(k => { o[k] = t[k]; });
    if (o.bgType === 'camera') o.bgType = 'color';
    return o;
  }
  function remoteItem(item, index) {
    if (!item) return null;
    return {
      id: item.id, title: item.title || '', type: item.type === 'media' ? item.mediaKind : item.type, index: index || 0,
      slides: item.slides.slice(0, 300).map((s, k) => { const x = slideInfo(item, k); return { label: x.label, text: String(x.text || '').slice(0, 400), kind: x.kind }; })
    };
  }

  let stageTimer = null;
  function pushStage() {
    clearTimeout(stageTimer);
    stageTimer = setTimeout(() => {
      const st = stageState();
      lw.sendStageState(st);
      if (window.LWOutputs) LWOutputs.onStage(st);
    }, 30);
  }

  // ---- the live video's progress bar: read from the video playing (muted) in the live pane;
  // a seek goes to every output through mediaCtl.seek {t, n}
  let vidDragging = false, seekN = 0;
  function liveVideoEl() {
    const st = panes.live.stages[S.live.index];
    return st && st._mediaVideo && isVideoSlide(S.live.item && S.live.item.slides[S.live.index]) ? st._mediaVideo : null;
  }
  function fmtVid(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
  }
  function updateVidBar() {
    const bar = $('#live-vid-bar');
    if (!bar || bar.hidden) return;
    const v = liveVideoEl(), range = $('#vid-seek');
    const dur = v && isFinite(v.duration) ? v.duration : 0;
    range.disabled = !dur;
    range.max = dur || 1;
    $('#vid-dur').textContent = fmtVid(dur);
    if (!vidDragging) {
      const t = v ? v.currentTime : 0;
      range.value = t;
      $('#vid-pos').textContent = fmtVid(t);
    }
    range.style.background = '';
  }
  function seekVideo(t) {
    const v = liveVideoEl();
    const dur = v && isFinite(v.duration) ? v.duration : 0;
    if (!dur) return;
    t = Math.max(0, Math.min(dur - 0.05, t));
    S.mediaCtl = Object.assign({}, S.mediaCtl, { seek: { t, n: ++seekN } });
    pushOutput();
    updateVidBar();
  }

  function restartMedia() { S.mediaCtl = { playing: true, seq: (S.mediaCtl.seq || 0) + 1, muted: S.mediaCtl.muted }; }

  function setPreview(item, index) {
    S.preview.item = item;
    S.preview.index = index || 0;
    renderPreview();
    pushStage();          // the phone remote shows Preview too
  }

  function goLive(item, index, opts) {
    if (item && item.type === 'scripture' && item.slides.length && item.slides.every(s => s.pending)) {
      toast(`${item.title}: needs internet (not fetched from API.Bible yet)`, 'error');
      ensureItem(item);
      return;
    }
    if (!(opts && opts.auto)) markManual();
    S.live.item = item;
    S.live.index = Math.max(0, Math.min(index || 0, item.slides.length - 1));
    S.output.black = false;
    S.output.clear = false;
    S.autoPaused = false;
    armTimers(item);
    restartMedia();
    renderLive();
    if (!(opts && opts.auto)) followLiveSlide();
  }

  function previewGoto(i) {
    if (!S.preview.item) return;
    S.preview.index = Math.max(0, Math.min(i, S.preview.item.slides.length - 1));
    renderPreview(); pushStage();
  }

  function goLiveFromPreview() {
    if (!S.preview.item) return toast('Nothing in preview');
    goLive(S.preview.item, S.preview.index);
  }

  function stepLive(delta) {
    const item = S.live.item;
    if (!item) return;
    const n = S.live.index + delta;
    if (n < 0 || n >= item.slides.length) return;
    S.live.index = n;
    restartMedia();
    markManual();
    renderLive();
    followLiveSlide();
  }

  // ============================================================ schedule
  function markScheduleDirty() {
    S.schedule.dirty = true;
    renderScheduleName();
    saveCurrentSchedule();
  }

  function renderScheduleName() {
    $('#schedule-name').textContent = (S.schedule.name || 'Untitled') + (S.schedule.dirty ? ' •' : '');
    $('#schedule-name').title = S.schedule.path || 'Not saved yet';
  }

  function addToSchedule(item) {
    ensureItem(item);          // API.Bible passages are fetched now, so they work if the internet drops later
    S.schedule.items.push(item);
    S.selectedScheduleId = item.id;
    markScheduleDirty();
    renderSchedule();
    toast(`Added “${item.title}” to schedule`, 'ok');
  }

  const ICONS = { song: '♪', scripture: '✝', custom: '▤', image: '🖼', video: '🎞', camera: '🎥', countdown: '⏱', loop: '⟳', presentation: '📊' };
  let dragId = null;
  // something dragged from the Songs, Scriptures or Media tab: makes the schedule item when dropped
  let dragNew = null;
  function startNewDrag(e, make, label) {
    dragNew = make; dragId = null;
    e.dataTransfer.effectAllowed = 'copy';
    e.dataTransfer.setData('text/plain', label || '');
    document.body.classList.add('dragging-to-schedule');
  }
  document.addEventListener('dragend', () => { dragNew = null; dragId = null; document.body.classList.remove('dragging-to-schedule'); $$('.drag-over').forEach(x => x.classList.remove('drag-over')); });
  function dropNew(index) {
    const make = dragNew;
    dragNew = null;
    document.body.classList.remove('dragging-to-schedule');
    let item = null;
    try { item = make && make(); } catch (err) { console.error(err); }
    if (!item) return;
    if (index == null || index < 0 || index > S.schedule.items.length) index = S.schedule.items.length;
    ensureItem(item);
    S.schedule.items.splice(index, 0, item);
    S.selectedScheduleId = item.id;
    markScheduleDirty(); renderSchedule();
    toast(`Added “${item.title}” to schedule`, 'ok');
  }

  function renderSchedule() {
    const ul = $('#schedule-list');
    ul.innerHTML = '';
    if (!S.schedule.items.length) {
      ul.innerHTML = '<div class="empty">Schedule is empty.<br>Drag songs, scriptures or media here, or add them from below.</div>';
    }
    S.schedule.items.forEach(item => {
      const li = document.createElement('li');
      li.draggable = true;
      li.dataset.id = item.id;
      if (item.id === S.selectedScheduleId) li.classList.add('selected');
      if (S.live.item && S.live.item.id === item.id) li.classList.add('live-item');
      li.innerHTML = `<span class="ico">${ICONS[item.type === 'media' ? item.mediaKind : item.type] || '•'}</span><span class="t">${esc(item.title)}</span><span class="k">${item.slides.length}</span>`;
      li.onclick = () => { S.selectedScheduleId = item.id; renderSchedule(); setPreview(item, 0); };
      li.ondblclick = () => { setPreview(item, 0); goLive(item, 0); };
      li.oncontextmenu = (e) => { e.preventDefault(); S.selectedScheduleId = item.id; renderSchedule(); editScheduleItem(item); };
      li.ondragstart = (e) => { dragId = item.id; dragNew = null; e.dataTransfer.effectAllowed = 'move'; };
      li.ondragover = (e) => { if (!dragId && !dragNew) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = dragNew ? 'copy' : 'move'; li.classList.add('drag-over'); };
      li.ondragleave = () => li.classList.remove('drag-over');
      li.ondrop = (e) => {
        e.preventDefault(); e.stopPropagation(); li.classList.remove('drag-over');
        if (dragNew) return dropNew(S.schedule.items.findIndex(x => x.id === item.id));   // goes in above this item
        const from = S.schedule.items.findIndex(x => x.id === dragId);
        const to = S.schedule.items.findIndex(x => x.id === item.id);
        if (from < 0 || to < 0 || from === to) return;
        const [moved] = S.schedule.items.splice(from, 1);
        S.schedule.items.splice(to, 0, moved);
        markScheduleDirty(); renderSchedule();
      };
      ul.appendChild(li);
    });
    renderScheduleName();
    pushStage();
  }

  function selectedScheduleIndex() { return S.schedule.items.findIndex(x => x.id === S.selectedScheduleId); }

  function moveScheduleItem(delta) {
    const i = selectedScheduleIndex();
    const j = i + delta;
    if (i < 0 || j < 0 || j >= S.schedule.items.length) return;
    const items = S.schedule.items;
    [items[i], items[j]] = [items[j], items[i]];
    markScheduleDirty(); renderSchedule();
  }

  function removeScheduleItem() {
    const i = selectedScheduleIndex();
    if (i < 0) return;
    S.schedule.items.splice(i, 1);
    const next = S.schedule.items[Math.min(i, S.schedule.items.length - 1)];
    S.selectedScheduleId = next ? next.id : null;
    markScheduleDirty(); renderSchedule();
  }

  function editScheduleItem(item) {
    if (item.type === 'custom') return customSlideEditor(item);
    if (item.type === 'song') {
      const song = S.songs.find(s => s.id === item.songId);
      if (song) return songEditor(song);
    }
  }

  async function newSchedule() {
    if (S.schedule.dirty && S.schedule.items.length && !(await confirmBox('Discard unsaved changes to the current schedule?', 'Discard'))) return;
    S.schedule = { name: 'Untitled', path: null, items: [], dirty: false };
    S.selectedScheduleId = null;
    saveCurrentSchedule(); renderSchedule();
  }

  async function saveSchedule(saveAs) {
    const data = { name: S.schedule.name, items: itemsForSave(S.schedule.items) };
    try {
      const file = await lw.saveSchedule(data, saveAs ? null : S.schedule.path);
      if (!file) return;
      S.schedule.path = file;
      S.schedule.name = file.split(/[\\/]/).pop().replace(/\.lwschedule$/i, '');
      S.schedule.dirty = false;
      saveCurrentSchedule(); renderScheduleName();
      toast('Schedule saved', 'ok');
    } catch (e) { toast('Could not save: ' + e.message, 'error'); }
  }

  async function openSchedule() {
    if (S.schedule.dirty && S.schedule.items.length && !(await confirmBox('Discard unsaved changes to the current schedule?', 'Discard'))) return;
    try {
      const r = await lw.openSchedule();
      if (!r) return;
      S.schedule = { name: r.schedule.name || 'Schedule', path: r.path, items: r.schedule.items || [], dirty: false };
      S.schedule.name = r.path.split(/[\\/]/).pop().replace(/\.lwschedule$/i, '');
      refreshSongItems();
      S.selectedScheduleId = null;
      saveCurrentSchedule(); renderSchedule();
      refreshScriptureItems();
      toast('Schedule opened', 'ok');
    } catch (e) { toast('Could not open: ' + e.message, 'error'); }
  }

  // Rebuild slides of schedule items that reference songs (after a song edit / on load).
  function refreshSongItems(songId) {
    const update = (item) => {
      if (!item || item.type !== 'song' || (songId && item.songId !== songId)) return;
      const song = S.songs.find(s => s.id === item.songId);
      if (!song) return;
      item.title = song.title;
      item.slides = songToSlides(song);
      item.font = song.font || null;
    };
    S.schedule.items.forEach(update);
    update(S.preview.item);
    update(S.live.item);
    if (S.preview.item) S.preview.index = Math.min(S.preview.index, S.preview.item.slides.length - 1);
    if (S.live.item) S.live.index = Math.min(S.live.index, S.live.item.slides.length - 1);
  }

  function customSlideEditor(existing) {
    modal({
      title: existing ? 'Edit Text Slide' : 'New Text Slide',
      build: (b) => {
        b.innerHTML = `
          <label class="field">Title<input type="text" id="cs-title" value="${esc(existing ? existing.title : 'Announcement')}"></label>
          <label class="field">Text (leave a blank line between slides)
            <textarea id="cs-text" class="lyrics-editor" style="min-height:220px">${esc(existing ? existing.text || '' : '')}</textarea></label>`;
      },
      buttons: [{ label: 'Cancel' }, {
        label: existing ? 'Save' : 'Add to Schedule', cls: 'primary', onClick: () => {
          const title = $('#cs-title').value.trim() || 'Text';
          const text = $('#cs-text').value;
          if (existing) {
            const fresh = makeCustomItem(title, text);
            Object.assign(existing, { title, text, slides: fresh.slides });
            markScheduleDirty(); renderSchedule();
            if (S.preview.item === existing) renderPreview();
            if (S.live.item === existing) { S.live.index = Math.min(S.live.index, existing.slides.length - 1); renderLive(); }
          } else addToSchedule(makeCustomItem(title, text));
        }
      }]
    });
  }

  // ============================================================ songs
  function songMatches(song, q) {
    if (!q) return true;
    q = q.toLowerCase();
    return (song.title || '').toLowerCase().includes(q) || (song.author || '').toLowerCase().includes(q) ||
      (song.lyrics || '').toLowerCase().includes(q);
  }

  function renderSongs() {
    const q = $('#song-search').value.trim();
    const list = S.songs.filter(s => songMatches(s, q)).sort((a, b) => a.title.localeCompare(b.title));
    const ul = $('#song-list');
    ul.innerHTML = '';
    list.forEach(song => {
      const li = document.createElement('li');
      if (song.id === S.selectedSongId) li.className = 'selected';
      li.innerHTML = `<div>${esc(song.title)}</div>${song.author ? `<div class="sub">${esc(song.author)}</div>` : ''}`;
      li.onclick = () => { S.selectedSongId = song.id; renderSongs(); setPreview(makeSongItem(song)); };
      li.draggable = true;
      li.ondragstart = (e) => startNewDrag(e, () => makeSongItem(song), song.title);
      li.ondblclick = () => { S.selectedSongId = song.id; const it = makeSongItem(song); setPreview(it); goLive(it, 0); };
      ul.appendChild(li);
    });
    $('#song-count').textContent = `${list.length} of ${S.songs.length} songs`;
    renderSongDetail();
  }

  function renderSongDetail() {
    const song = S.songs.find(s => s.id === S.selectedSongId);
    $('#song-detail-title').textContent = song ? song.title + (song.author ? ' — ' + song.author : '') : 'Select a song';
    const box = $('#song-detail');
    box.innerHTML = '';
    if (!song) return;
    songToSlides(song).forEach((s, i) => {
      const d = document.createElement('div');
      d.className = 's';
      d.innerHTML = `<span class="lbl">${i + 1}${s.label ? ' · ' + esc(s.label) : ''}</span>${esc(s.text)}`;
      box.appendChild(d);
    });
  }

  function selectedSong() {
    const s = S.songs.find(x => x.id === S.selectedSongId);
    if (!s) toast('Select a song first');
    return s;
  }

  function themeOptions(selected, includeDefault) {
    return (includeDefault ? `<option value="">(Default song theme)</option>` : '') +
      S.themes.map(t => `<option value="${t.id}" ${t.id === selected ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
  }

  function songEditor(song, preset) {
    const isNew = !song;
    song = song || Object.assign({ id: uid(), title: '', author: '', copyright: '', lyrics: '', themeId: '' }, preset || {});
    modal({
      title: isNew ? 'New Song' : 'Edit Song', cls: 'wide',
      build: (b) => {
        b.innerHTML = `
          <div class="form-grid three">
            <label class="field">Title<input type="text" id="se-title" value="${esc(song.title)}"></label>
            <label class="field">Author<input type="text" id="se-author" value="${esc(song.author || '')}"></label>
            <label class="field">Copyright / CCLI<input type="text" id="se-copy" value="${esc(song.copyright || '')}"></label>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
            <label class="field">Lyrics — blank line = new slide; optional section labels like [Verse 1], [Chorus]
              <textarea id="se-lyrics" class="lyrics-editor">${esc(song.lyrics || '')}</textarea></label>
            <div class="field">Slides<div class="song-slides" id="se-preview" style="background:#0f1115;border-radius:6px;max-height:380px;grid-template-columns:1fr"></div></div>
          </div>
          <div class="row" style="gap:12px">
            <label class="field" style="max-width:320px">Theme<select id="se-theme">${themeOptions(song.themeId, true)}</select></label>
            <label class="field" style="max-width:260px">Font<select id="se-font"><option value="">Theme default</option>${FONTS.map(f => `<option ${f === song.font ? 'selected' : ''}>${esc(f)}</option>`).join('')}</select></label>
          </div>`;
        const upd = () => {
          const slides = songToSlides({ lyrics: $('#se-lyrics').value, title: $('#se-title').value });
          $('#se-preview').innerHTML = slides.map((s, i) => `<div class="s"><span class="lbl">${i + 1}${s.label ? ' · ' + esc(s.label) : ''}</span>${esc(s.text)}</div>`).join('');
        };
        $('#se-lyrics').addEventListener('input', debounce(upd, 150));
        upd();
      },
      buttons: [{ label: 'Cancel' }, {
        label: 'Save', cls: 'primary', onClick: () => {
          const title = $('#se-title').value.trim();
          if (!title) { toast('Please enter a title', 'error'); return false; }
          Object.assign(song, {
            title, author: $('#se-author').value.trim(), copyright: $('#se-copy').value.trim(),
            lyrics: $('#se-lyrics').value, themeId: $('#se-theme').value || null, font: $('#se-font').value || null, updated: Date.now()
          });
          if (isNew) { song.created = Date.now(); S.songs.push(song); }
          S.selectedSongId = song.id;
          saveSongs();
          refreshSongItems(song.id);
          // song theme applies to schedule items for this song that don't override it
          S.schedule.items.forEach(it => { if (it.songId === song.id) it.themeId = song.themeId; });
          renderSongs(); renderSchedule(); renderPreview(); renderLive();
          toast('Song saved', 'ok');
        }
      }]
    });
  }

  async function deleteSong() {
    const song = selectedSong();
    if (!song) return;
    if (!(await confirmBox(`Delete “${song.title}” from the song library?`, 'Delete'))) return;
    S.songs = S.songs.filter(s => s.id !== song.id);
    S.selectedSongId = null;
    saveSongs(); renderSongs();
  }

  async function importSongs() {
    const files = await lw.importSongText();
    let n = 0;
    for (const f of files) {
      let text = f.text.replace(/\r/g, '');
      // Optional header lines "Title: ..." / "Author: ..."
      let title = f.name, author = '';
      const lines = text.split('\n');
      while (lines.length && /^(title|author|copyright|ccli)\s*:/i.test(lines[0])) {
        const [k, ...v] = lines.shift().split(':');
        if (/title/i.test(k)) title = v.join(':').trim();
        if (/author/i.test(k)) author = v.join(':').trim();
      }
      text = lines.join('\n').trim();
      S.songs.push({ id: uid(), title, author, copyright: '', lyrics: text, themeId: null, created: Date.now() });
      n++;
    }
    if (n) { saveSongs(); renderSongs(); toast(`Imported ${n} song${n > 1 ? 's' : ''}`, 'ok'); }
  }

  async function importSongLibrary() {
    try {
      const songs = await lw.importSongLibrary();
      if (!songs) return;
      const existing = new Set(S.songs.map(s => s.title.toLowerCase()));
      let added = 0;
      songs.forEach(s => {
        if (!s.title || existing.has(String(s.title).toLowerCase())) return;
        S.songs.push({ id: uid(), title: String(s.title), author: s.author || '', copyright: s.copyright || '', lyrics: s.lyrics || '', themeId: null, created: Date.now() });
        added++;
      });
      saveSongs(); renderSongs();
      toast(`Imported ${added} new song${added === 1 ? '' : 's'}`, 'ok');
    } catch (e) { toast(e.message, 'error'); }
  }

  // ============================================================ scripture
  // One box: type a book ("gen" completes to "Genesis"), a reference ("Genesis 5:1", "John 3:16-18")
  // or words to search. The table below holds the whole book, scrolled to the reference.
  let verseTableKey = null;

  function renderVerses() {
    const box = $('#verse-list');
    const sc = S.scripture;
    const ver = currentVersion();
    const key = sc.search ? 'search|' + ver + '|' + sc.search.query : 'book|' + ver + '|' + sc.book;
    if (key !== verseTableKey) {
      verseTableKey = key;
      const row = (c, v, ref, text, cls, html) =>
        `<tr class="${cls}" draggable="true" data-c="${c}" data-v="${v}"><td class="t">${esc(ver)}</td><td class="r">${esc(ref)}</td><td class="x">${html || esc(text)}</td></tr>`;
      let body = '';
      if (sc.search) {
        sc.search.results.forEach((r, i) => {
          body += `<tr draggable="true" data-i="${i}"><td class="t">${esc(sc.search.version || ver)}</td><td class="r">${esc(RefParser.formatRef(r.book, r.chapter, r.verse))}</td><td class="x">${highlight(r.text, sc.search.words)}</td></tr>`;
        });
        if (!sc.search.results.length) body = '<tr class="info"><td colspan="3">No verses found</td></tr>';
        else if (sc.search.more) body += `<tr class="info"><td colspan="3">Showing the first ${sc.search.results.length} results — add a word to narrow the search</td></tr>`;
      } else {
        const bk = S.bible.books[sc.book];
        const chs = bk ? bk.chapters : [];
        if (!chs.some(ch => ch && ch.length)) body = `<tr class="info"><td colspan="3">${esc(RefParser.BOOKS[sc.book] || 'This book')} is not in the ${esc(ver)} Bible.</td></tr>`;
        chs.forEach((ch, ci) => {
          const ph = missingText(S.bible, sc.book, ci + 1);
          (ch || []).forEach((text, vi) => {
            const ref = RefParser.formatRef(sc.book, ci + 1, vi + 1);
            body += text ? row(ci + 1, vi + 1, ref, text, ci % 2 ? 'odd' : '')
              : row(ci + 1, vi + 1, ref, ph, 'missing ' + (ci % 2 ? 'odd' : ''));
          });
        });
      }
      box.innerHTML = `<table class="scr-table"><thead><tr><th class="t">Translation</th><th class="r">Reference</th><th class="x">Text</th></tr></thead><tbody>${body}</tbody></table>`;
      box.scrollTop = 0;
    }
    showVerseSelection(true);
    updateScriptureSelection();
  }

  // what a verse row says when the version has no text for it
  function missingText(bible, book, chapter) {
    if (!bible || !bible.virtual) return '(not included in this translation)';
    return bible.failed && bible.failed.has(book + '|' + chapter) ? 'Needs internet' : 'Loading from API.Bible…';
  }
  // API.Bible text arrived: fill the rows in place (keeps the scroll position)
  function fillVerseRows(abbrev, book, chapter) {
    const sc = S.scripture;
    if (currentVersion() !== abbrev || sc.search || sc.book !== book) return;
    const ch = (S.bible.books[book] && S.bible.books[book].chapters[chapter - 1]) || [];
    const ph = missingText(S.bible, book, chapter);
    $('#verse-list').querySelectorAll(`tr[data-c="${chapter}"]`).forEach(tr => {
      const t = ch[+tr.dataset.v - 1];
      tr.querySelector('td.x').textContent = t || ph;
      tr.classList.toggle('missing', !t);
    });
  }

  // marks the selected verses; scroll: bring the reference to the top of the table
  function showVerseSelection(scroll) {
    const sc = S.scripture;
    const box = $('#verse-list');
    if (sc.search) return;
    let first = null;
    box.querySelectorAll('tr.selected, tr.chap').forEach(tr => tr.classList.remove('selected', 'chap'));
    const lo = sc.selStart, hi = sc.selEnd || sc.selStart;
    box.querySelectorAll(`tr[data-c="${sc.chapter}"]`).forEach(tr => {
      const v = +tr.dataset.v;
      if (lo != null && v >= lo && v <= hi) { tr.classList.add('selected'); if (!first) first = tr; }
      else if (lo == null) { tr.classList.add('chap'); if (!first) first = tr; }   // a whole chapter
    });
    if (scroll && first) {
      const head = box.querySelector('thead');
      box.scrollTop = Math.max(0, first.offsetTop - (head ? head.offsetHeight : 0) - 2);
    }
  }

  function verseTableClick(e, dbl) {
    const tr = e.target.closest('tr');
    if (!tr || tr.parentNode.tagName !== 'TBODY' || tr.classList.contains('info')) return;
    const sc = S.scripture;
    if (sc.search) {
      const r = sc.search.results[+tr.dataset.i];
      if (!r) return;
      // a search result opens its book, with the verse selected
      selectRef({ book: r.book, chapter: r.chapter, verse: r.verse });
      if (dbl) liveScripture(); else { autoPreviewScripture(); sc.moved = true; fillScriptureBox(); }
      return;
    }
    const c = +tr.dataset.c, v = +tr.dataset.v;
    if (dbl) { if (sc.chapter !== c || sc.selStart == null) { sc.chapter = c; sc.selStart = sc.selEnd = v; } showVerseSelection(false); updateScriptureSelection(); liveScripture(); return; }
    if (e.shiftKey && sc.selStart != null && sc.chapter === c) {
      sc.selEnd = Math.max(sc.selEnd || sc.selStart, v);
      sc.selStart = Math.min(sc.selStart, v);
    } else { sc.chapter = c; sc.selStart = v; sc.selEnd = v; }
    showVerseSelection(false);
    updateScriptureSelection();
    autoPreviewScripture();
    sc.moved = true;
    fillScriptureBox();
  }

  // The search box shows the chosen verse ("Genesis 1:6") with the book name selected (blue), so
  // typing a new book replaces it. A click in the box selects the book, the chapter or the verse under it.
  function refParts(val) {
    const m = /^(\s*)(.*?[A-Za-z\u00C0-\uFFFF].*?)\s+(\d+)(?:\s*:\s*(\d+(?:\s*-\s*\d+)?))?\s*$/.exec(val);
    if (!m) return null;
    const book = { kind: 'book', a: m[1].length, b: m[1].length + m[2].length };
    const ca = val.indexOf(m[3], book.b);
    const parts = [book, { kind: 'chapter', a: ca, b: ca + m[3].length }];
    if (m[4]) { const va = val.indexOf(m[4], ca + m[3].length); parts.push({ kind: 'verse', a: va, b: va + m[4].length }); }
    return parts;
  }
  function selectBoxPart(si, part) {
    si.setSelectionRange(part.a, part.b);
    si.dataset.part = part.kind;
  }
  function fillScriptureBox() {
    const r = currentScriptureRef();
    if (!r) return;
    const si = $('#scripture-input');
    si.value = RefParser.formatRef(r.book, r.chapter, r.verse, r.verseEnd);
    si.dataset.completing = '';
    const p = refParts(si.value);
    if (!p) return;
    si.focus({ preventScroll: true });
    selectBoxPart(si, p[0]);
    si.dataset.fromTable = '1';   // ← → and Space still move the live slides, as when the table had the focus
  }

  // Up/Down in the box: the next or previous verse (across chapters)
  function stepVerse(d) {
    const sc = S.scripture;
    if (sc.search) return;
    const rows = Array.from($('#verse-list').querySelectorAll('tbody tr[data-c]'));
    if (!rows.length) return;
    let i = rows.findIndex(tr => +tr.dataset.c === sc.chapter && +tr.dataset.v === (d > 0 ? (sc.selEnd || sc.selStart) : sc.selStart));
    i = i < 0 ? (d > 0 ? rows.findIndex(tr => +tr.dataset.c === sc.chapter) : rows.findIndex(tr => +tr.dataset.c === sc.chapter)) : i + d;
    const tr = rows[Math.max(0, Math.min(rows.length - 1, i))];
    sc.chapter = +tr.dataset.c; sc.selStart = sc.selEnd = +tr.dataset.v;
    showVerseSelection(false);
    const box = $('#verse-list'), head = box.querySelector('thead'), hh = head ? head.offsetHeight : 0;
    if (tr.offsetTop - hh < box.scrollTop) box.scrollTop = tr.offsetTop - hh;
    else if (tr.offsetTop + tr.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = tr.offsetTop + tr.offsetHeight - box.clientHeight;
    updateScriptureSelection();
    autoPreviewScripture();
    sc.moved = true;   // Enter now sends this verse, not what is typed
    fillScriptureBox();
  }

  // "gen" -> "Genesis", "1 co" / "1co" -> "1 Corinthians", "song" -> "Song of Solomon":
  // the rest of the name is filled in and selected, so typing on replaces it and a space,
  // a number or Tab keeps it
  function bookCompletion(typed) {
    const t = typed.toLowerCase().replace(/\s+/g, ' ').replace(/^\s/, '');
    if (!/^[1-3]?\s?[a-z][a-z ]*$/.test(t)) return null;
    const flat = t.replace(/ /g, '');
    const names = RefParser.BOOKS.map(n => n === 'Psalms' ? 'Psalm' : n);
    for (const name of names) {
      const n = name.toLowerCase();
      if (n.startsWith(t)) return { name, keep: typed.length };
      if (n.replace(/ /g, '').startsWith(flat)) {
        // where the typed letters end inside the real name
        let k = 0, seen = 0;
        while (k < name.length && seen < flat.length) { if (name[k] !== ' ') seen++; k++; }
        return { name, keep: k };
      }
    }
    return null;
  }
  function autoCompleteBook(si) {
    if (si.selectionStart !== si.value.length) return;
    const typed = si.value;
    if (!typed.trim()) return;
    const c = bookCompletion(typed);
    if (!c || c.name.length <= c.keep) return;
    si.value = c.name;
    si.setSelectionRange(c.keep, c.name.length);
    si.dataset.completing = '1';
  }

  function highlight(text, words) {
    let h = esc(text);
    words.forEach(w => {
      if (w.length < 2) return;
      h = h.replace(new RegExp('(' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'ig'), '<mark style="background:rgba(255,214,102,.3);color:inherit">$1</mark>');
    });
    return h;
  }

  function currentScriptureRef() {
    const sc = S.scripture;
    if (sc.search) return null;
    return { book: sc.book, chapter: sc.chapter, verse: sc.selStart || null, verseEnd: sc.selEnd && sc.selEnd !== sc.selStart ? sc.selEnd : null };
  }

  function updateScriptureSelection() {
    const r = currentScriptureRef();
    // an online version: fetch the chapter being looked at (one call, cached for 30 days)
    if (r && S.bible.virtual && S.bible.source === 'api') ensurePassage(currentVersion(), { book: r.book, chapter: r.chapter });
    $('#scripture-selection').textContent = r ? RefParser.formatRef(r.book, r.chapter, r.verse, r.verseEnd) : 'Search results';
  }

  function selectRef(ref) {
    const sc = S.scripture;
    sc.search = null;
    sc.book = ref.book; sc.chapter = ref.chapter;
    sc.selStart = ref.verse || null;
    sc.selEnd = ref.verse ? (ref.verseEnd || ref.verse) : null;
    renderVerses();
  }

  function scriptureInput(go) {
    const q = $('#scripture-input').value.trim();
    if (!q) { if (S.scripture.search) { S.scripture.search = null; renderVerses(); } return; }
    const refs = RefParser.findReferences(q, { bible: S.bibleCache.KJV || S.bible });
    if (refs.length) {
      selectRef(refs[0]);
      if (go) liveScripture(); else autoPreviewScripture();
      return;
    }
    // a book name on its own ("Isaiah") loads the book with its first verse selected
    const bookOnly = RefParser.findReferences(q + ' 1:1', { bible: S.bibleCache.KJV || S.bible });
    if (bookOnly.length && q.split(/\s+/).length <= 3) {
      selectRef({ book: bookOnly[0].book, chapter: 1, verse: 1 });
      if (go) liveScripture(); else autoPreviewScripture();
      return;
    }
    if (go || q.length >= 3) textSearch(q);
  }

  function textSearch(q) {
    const words = q.toLowerCase().split(/\s+/).filter(w => w.length > 1);
    if (!words.length) return;
    const results = [];
    const LIMIT = 300;
    let more = false;
    // online versions are not held here: words are searched in the KJV
    const sb = S.bible.virtual ? (S.bibleCache.KJV || S.bible) : S.bible;
    outer:
    for (let b = 0; b < sb.books.length; b++) {
      const chs = sb.books[b].chapters;
      for (let c = 0; c < chs.length; c++) {
        for (let v = 0; v < chs[c].length; v++) {
          const t = (chs[c][v] || '').toLowerCase();
          if (words.every(w => t.includes(w))) {
            if (results.length >= LIMIT) { more = true; break outer; }
            results.push({ book: b, chapter: c + 1, verse: v + 1, text: chs[c][v] });
          }
        }
      }
    }
    S.scripture.search = { query: q, words, results, more, version: sb === S.bible ? null : 'KJV' };
    renderVerses();
  }

  function scriptureItemFromSelection() {
    const r = currentScriptureRef();
    if (!r) { toast('Select a verse first'); return null; }
    return makeScriptureItem(r);
  }
  function previewScripture() { const it = scriptureItemFromSelection(); if (it) setPreview(it); }
  // the chosen verse(s) go straight to Preview (quietly: nothing to say when no verse is chosen)
  function autoPreviewScripture() {
    const r = currentScriptureRef();
    if (r && r.verse) setPreview(makeScriptureItem(r));
  }
  function liveScripture() {
    const it = scriptureItemFromSelection();
    if (it) { setPreview(it); goLive(it, 0); }
  }

  // ============================================================ Bible versions
  function bibleInfo(abbrev) { return S.bibles.find(b => b.abbrev === abbrev); }
  function currentVersion() { return S.settings.bibleVersion || 'KJV'; }

  async function loadBible(abbrev) {
    if (S.bibleCache[abbrev]) return S.bibleCache[abbrev];
    const info = bibleInfo(abbrev);
    if (!info) throw new Error('Bible version ' + abbrev + ' is not installed');
    let data;
    if (info.url) data = await (await fetch(info.url)).json();
    else {
      // API.Bible: the KJV's chapters and verses, filled with text as it is fetched
      const kjv = S.bibleCache.KJV;
      data = {
        translation: abbrev, name: info.name, virtual: true, source: info.source, failed: new Set(),
        books: RefParser.BOOKS.map((name, i) => ({ name, chapters: kjv && kjv.books[i] ? kjv.books[i].chapters.map(c => new Array(c.length).fill('')) : [] }))
      };
    }
    S.bibleCache[abbrev] = data;
    return data;
  }

  const SOURCE_NAMES = { builtin: 'built-in', ebible: 'eBible.org', imported: 'imported', local: 'on this PC', api: 'API.Bible' };
  // the picker: favourites first, then by language (English first)
  function bibleGroups() {
    const groups = new Map();
    const fav = S.bibles.filter(b => b.favourite);
    if (fav.length) groups.set('★ Favourites', fav);
    S.bibles.filter(b => !b.favourite).forEach(b => {
      const g = b.language || 'Other';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(b);
    });
    const rank = (g) => g.startsWith('★') ? 0 : g === 'English' ? 1 : 2;
    return [...groups].sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]));
  }
  function renderBibleSelect() {
    const ul = $('#scr-versions');
    const groups = bibleGroups();
    const li = (b) => `<li data-v="${esc(b.abbrev)}" title="${esc((b.name || b.abbrev) + ' · ' + (SOURCE_NAMES[b.source] || b.source || ''))}" class="${b.abbrev === currentVersion() ? 'selected' : ''}"><span class="scr-ico">✝</span>${esc(b.abbrev)}${b.offline === false ? '<span class="vb on">online</span>' : ''}</li>`;
    ul.innerHTML = groups.map(([g, list]) => (groups.length > 1 ? `<li class="grp">${esc(g)}</li>` : '') + list.map(li).join('')).join('') ||
      '<li class="empty">No Bibles installed</li>';
  }
  // spoken and typed references in the languages of installed Bibles ("Johani 3:16", "VaRoma 8:28")
  function applyLocalBookNames() {
    const lists = RefParser.BOOKS.map(() => []);
    S.bibles.forEach(b => (b.bookNames || []).forEach((names, i) => { if (lists[i] && names) lists[i].push(...names); }));
    RefParser.setLocalBookNames(lists);
  }

  async function setBibleVersion(abbrev) {
    let data;
    try { data = await loadBible(abbrev); } catch (e) { toast(e.message, 'error'); renderBibleSelect(); return; }
    S.bible = data;
    S.settings.bibleVersion = abbrev; saveSettings();
    renderBibleSelect();
    if (S.scripture.search) textSearch(S.scripture.search.query);
    else renderVerses();
    // show the previewed passage (not one already in the schedule) in the new version
    const p = S.preview.item;
    if (p && p.type === 'scripture' && !S.schedule.items.includes(p)) {
      const it = makeScriptureItem(Object.assign({}, p.ref, { version: abbrev }));
      it.queueId = p.queueId;
      setPreview(it, Math.min(S.preview.index, it.slides.length - 1));
    }
    renderQueue();
  }

  async function refreshBibleList() {
    try { S.bibles = await lw.biblesVersions(); } catch (e) { console.error(e); S.bibles = await lw.listBibles(); }
    applyLocalBookNames();
    if (!bibleInfo(currentVersion())) S.settings.bibleVersion = S.bibles[0] ? S.bibles[0].abbrev : 'KJV';
    renderBibleSelect();
  }

  // ============================================================ Bible Manager (Scriptures → Manage Bibles)
  // Sections: Installed (offline), API.Bible, Download free (eBible.org), Imported, About.
  // Network calls and the API.Bible key stay in the main process (src/main/bibles).
  const BM = { section: 'installed', apiList: null, apiFilter: '', busy: '' };

  async function afterBibleChange(abbrev) {
    if (abbrev) { delete S.bibleCache[abbrev]; if (F.quoteVersion === abbrev) F.quoteIndex = null; }
    await refreshBibleList();
    await setBibleVersion(currentVersion());
  }

  function bibleRow(x, actions) {
    const badge = x.offline === false ? '<span class="bm-badge on">online</span>' : '<span class="bm-badge off">offline</span>';
    return `<li class="bible-row">
      <button class="bm-star ${x.favourite ? 'on' : ''}" data-fav="${esc(x.abbrev)}" title="${x.favourite ? 'Remove from favourites' : 'Favourite: shown first in the picker'}">${x.favourite ? '★' : '☆'}</button>
      <b>${esc(x.abbrev)}</b>
      <span class="t">${esc(x.name || '')}<small>${esc(x.language || 'Other')} · ${esc(SOURCE_NAMES[x.source] || x.source || '')}${x.licensed ? ' · licensed by our church' : ''}${x.extra ? ' · ' + esc(x.extra) : ''}</small></span>
      ${badge}${actions || ''}</li>`;
  }

  // API.Bible address and key (Settings → Bibles → API.Bible, and the Manage Bibles window)
  async function apiBibleForm(el, onChange) {
    el.innerHTML = `
      <div class="col" style="gap:8px">
        <label class="field">API address<input type="text" class="ab-base" placeholder="https://rest.api.bible/v1" spellcheck="false"></label>
        <label class="field">API key <span class="hint ab-keystate"></span>
          <div class="row"><input type="password" class="ab-key" placeholder="Paste the key (leave empty to keep the saved key)" autocomplete="off" style="flex:1">
          <button class="ab-save">Save</button><button class="ab-clear">Remove saved key</button></div></label>
        <div class="row"><button class="ab-test">Test connection</button><span class="hint ab-result"></span></div>
        <p class="hint ab-usage"></p>
        <p class="hint">The key is stored encrypted for your Windows account and stays inside ScriptureFlow: it is never shown again or written to logs. A key saved here replaces one in a .env file.
        Verses are fetched when needed and kept for 30 days (never more than 500 verses in a row per Bible), as API.Bible's terms require.</p>
      </div>`;
    const q = (c) => $(c, el);
    const show = (st) => {
      q('.ab-base').value = st.base || '';
      q('.ab-keystate').textContent = st.keySource === 'settings' ? '(saved in Settings)' : st.keySource === '.env' ? '(from the .env file)' : '(not set)';
      q('.ab-clear').disabled = !st.keySaved;
      const u = st.usage || { calls: 0, limit: 5000 };
      q('.ab-usage').textContent = `This month: ${u.calls.toLocaleString()} of ${u.limit.toLocaleString()} API calls${u.warn ? ' (over 80%)' : ''}.`;
      q('.ab-usage').style.color = u.warn ? '#f5a524' : '';
    };
    try { show(await lw.biblesApiStatus()); } catch (e) { q('.ab-result').textContent = ipcError(e); }
    q('.ab-save').onclick = async () => {
      try {
        const st = await lw.biblesApiSetConfig({ base: q('.ab-base').value.trim(), key: q('.ab-key').value.trim() || undefined });
        q('.ab-key').value = '';
        show(st); toast('API.Bible settings saved', 'ok');
        if (onChange) onChange();
      } catch (e) { toast(ipcError(e), 'error'); }
    };
    q('.ab-clear').onclick = async () => {
      if (!(await confirmBox('Remove the saved API.Bible key from this computer?', 'Remove'))) return;
      show(await lw.biblesApiSetConfig({ clearKey: true }));
      if (onChange) onChange();
    };
    q('.ab-test').onclick = async () => {
      const out = q('.ab-result');
      out.textContent = 'Testing…'; out.style.color = '';
      let r;
      try { r = await lw.biblesApiTest(); } catch (e) { r = { ok: false, message: ipcError(e) }; }
      out.textContent = (r.ok ? '✓ ' : '✗ ') + r.message;
      out.style.color = r.ok ? '#4cc38a' : '#ff6b6b';
      try { show(await lw.biblesApiStatus()); } catch { /* keep */ }
    };
  }

  function bibleManager(section) {
    if (section) BM.section = section;
    let body;
    const SECTIONS = [['installed', 'Installed (offline)'], ['api', 'API.Bible'], ['download', 'Download free'], ['imported', 'Imported'], ['about', 'About Bibles']];
    const draw = async () => {
      const b = body;
      const head = `<div class="seg bm-seg">${SECTIONS.map(([k, l]) => `<button data-sec="${k}" class="${BM.section === k ? 'active' : ''}">${esc(l)}</button>`).join('')}</div>`;
      let html = '';
      const rm = (x) => x.source === 'builtin' ? '' : `<button class="small" data-rm="${esc(x.abbrev)}">Remove</button>`;
      if (BM.section === 'installed') {
        const list = S.bibles.filter(x => x.offline !== false);
        html = `<p class="hint">Bibles stored on this computer: they work without internet. Star the ones you use most to put them first in the Scriptures picker.</p>
          <ul class="list bm-list">${list.map(x => bibleRow(x, (x.source === 'ebible' && x.ebibleId ? `<button class="small" data-upd="${esc(x.ebibleId)}">Update</button>` : '') + rm(x))).join('')}</ul>`;
      } else if (BM.section === 'api') {
        const mine = S.bibles.filter(x => x.source === 'api');
        html = `<div id="bm-apiform"></div>
          <div class="section-title">Your API.Bible versions</div>
          ${mine.length ? `<ul class="list bm-list">${mine.map(x => bibleRow(x, rm(x))).join('')}</ul>` : '<p class="hint">None yet: list the Bibles your key can use and add the ones you want.</p>'}
          <div class="section-title">Available to your key</div>
          <div class="row"><button id="bm-apilist">${BM.apiList ? 'Refresh list' : 'Show Bibles available to my key'}</button><input type="text" id="bm-apifilter" placeholder="Filter by name or language" value="${esc(BM.apiFilter)}" style="flex:1"></div>
          <ul class="list bm-list" id="bm-apiavail">${apiAvailable(mine)}</ul>
          <p class="hint">API.Bible versions are fetched passage by passage when you use them (internet needed the first time), never as a whole Bible. Passages added to the schedule are fetched straight away so the service works if the internet drops.</p>`;
      } else if (BM.section === 'download') {
        let cat = [];
        try { cat = await lw.biblesEbibleCatalog(); } catch (e) { html = `<p class="hint">${esc(ipcError(e))}</p>`; }
        html = html || `<p class="hint">Free Bibles from eBible.org, downloaded once and kept on this computer. Each is checked against the KJV's chapters and verses, and its licence is saved (see About Bibles).</p>
          <ul class="list bm-list">${cat.map(e => `<li class="bible-row"><span class="bm-star"></span><b>${esc(e.abbrev)}</b>
            <span class="t">${esc(e.name)}<small>${esc(e.language)} · ${esc(e.credit)}</small></span>
            ${e.fromEbible ? `<span class="bm-badge off">installed</span><button class="small" data-upd="${esc(e.id)}">Update</button>`
              : e.installed ? `<span class="bm-badge off">${e.builtin ? 'built in' : 'installed'}</span><button class="small" data-upd="${esc(e.id)}" title="Replace with the latest eBible.org text">Download</button>`
                : `<button class="small primary" data-upd="${esc(e.id)}">Install</button>`}</li>`).join('')}</ul>
          <p class="hint" id="bm-progress">${esc(BM.busy)}</p>`;
      } else if (BM.section === 'imported') {
        const list = S.bibles.filter(x => x.source === 'imported' || x.source === 'local');
        html = `<p class="hint" style="line-height:1.5">Import a Bible your church is licensed to use, or one that is public domain. Pick several files at once to import them in one go. Files: USFM (.usfm, .sfm, or a .zip of them), OSIS XML, Zefania XML, OpenSong XML, MyBible (.SQLite3), OpenLP (.sqlite), VideoPsalm (.vpc, .vps or .json), JSON, VPL text and CSV/TSV, also inside a .zip.
          Modern translations such as NIV, NKJV, NLT, AMP and ESV are copyrighted: import them only with a licence.</p>
          ${list.length ? `<ul class="list bm-list">${list.map(x => bibleRow(x, rm(x))).join('')}</ul>` : '<p class="hint">No imported Bibles.</p>'}
          <div class="row"><button class="primary" id="bm-import">Import Bible files…</button></div>`;
      } else {
        html = `<div id="bm-about" class="bm-about"><p class="hint">Loading…</p></div>`;
      }
      b.innerHTML = head + `<div class="bm-body">${html}</div>`;
      $$('[data-sec]', b).forEach(btn => btn.onclick = () => { BM.section = btn.dataset.sec; draw(); });
      $$('[data-fav]', b).forEach(btn => btn.onclick = async () => {
        const x = bibleInfo(btn.dataset.fav);
        await lw.biblesFavourite(btn.dataset.fav, !(x && x.favourite));
        await refreshBibleList(); draw();
      });
      $$('[data-rm]', b).forEach(btn => btn.onclick = async () => {
        const ab = btn.dataset.rm, x = bibleInfo(ab);
        const what = x && x.source === 'api' ? `Remove ${ab} from ScriptureFlow? Its saved verses are deleted too; you can add it again from API.Bible.` : `Remove the ${ab} Bible from ScriptureFlow? You can add it again later.`;
        if (!(await confirmBox(what, 'Remove'))) return;
        try { await lw.biblesRemove(ab); } catch (e) { return toast(ipcError(e), 'error'); }
        await afterBibleChange(ab);
        toast(ab + ' removed', 'ok');
        draw();
      });
      $$('[data-upd]', b).forEach(btn => btn.onclick = async () => {
        if (BM.busy) return toast('Please wait: ' + BM.busy);
        const id = btn.dataset.upd;
        BM.busy = 'Starting…';
        $$('[data-upd]', b).forEach(x => { x.disabled = true; });
        const pr = $('#bm-progress', b);
        if (pr) pr.textContent = BM.busy;
        try {
          const r = await lw.biblesEbibleInstall(id);
          BM.busy = '';
          await afterBibleChange(r.abbrev);
          const v = r.verify || {};
          toast(`${r.abbrev} installed: ${r.verses.toLocaleString()} verses${v.missingVerses ? `, ${v.missingVerses} fewer than the KJV (normal for some translations)` : ''}`, 'ok');
        } catch (e) { BM.busy = ''; toast(ipcError(e), 'error'); }
        draw();
      });
      if (BM.section === 'api') {
        apiBibleForm($('#bm-apiform', b), () => { BM.apiList = null; draw(); });
        const filter = $('#bm-apifilter', b);
        filter.oninput = () => { BM.apiFilter = filter.value; $('#bm-apiavail', b).innerHTML = apiAvailable(S.bibles.filter(x => x.source === 'api')); bindApiAdd(); };
        $('#bm-apilist', b).onclick = async () => {
          $('#bm-apiavail', b).innerHTML = '<li class="hint">Asking API.Bible…</li>';
          try { BM.apiList = await lw.biblesApiList(); } catch (e) { BM.apiList = null; $('#bm-apiavail', b).innerHTML = `<li class="hint">${esc(ipcError(e))}</li>`; return; }
          draw();
        };
        const bindApiAdd = () => $$('[data-apiadd]', b).forEach(btn => btn.onclick = async () => {
          btn.disabled = true; btn.textContent = 'Adding…';
          try {
            const r = await lw.biblesApiAdd(btn.dataset.apiadd);
            await refreshBibleList();
            toast(`${r.abbrev} added: choose it in the Scriptures picker`, 'ok');
          } catch (e) { toast(ipcError(e), 'error'); }
          draw();
        });
        bindApiAdd();
      }
      if (BM.section === 'imported') $('#bm-import', b).onclick = async () => { await importBible(); draw(); };
      if (BM.section === 'about') aboutBibles($('#bm-about', b));
    };
    modal({ title: 'Manage Bibles', cls: 'wide bm-modal', build: (b) => { body = b; draw(); }, buttons: [{ label: 'Close' }] });
  }

  function apiAvailable(mine) {
    if (!BM.apiList) return '';
    const have = new Set(mine.map(x => x.apiId));
    const f = BM.apiFilter.trim().toLowerCase();
    const list = BM.apiList.filter(x => !f || (x.name + ' ' + x.abbreviation + ' ' + x.language).toLowerCase().includes(f));
    if (!list.length) return '<li class="hint">No Bibles match.</li>';
    return list.slice(0, 200).map(x => `<li class="bible-row"><span class="bm-star"></span><b>${esc(x.abbreviation)}</b>
      <span class="t">${esc(x.name)}<small>${esc(x.language || '')}</small></span>
      ${have.has(x.id) ? '<span class="bm-badge on">added</span>' : `<button class="small" data-apiadd="${esc(x.id)}">Add</button>`}</li>`).join('') +
      (list.length > 200 ? `<li class="hint">${list.length - 200} more: type in the filter box to find them.</li>` : '');
  }

  async function aboutBibles(el) {
    let list = [];
    try { list = await lw.biblesAbout(); } catch (e) { el.innerHTML = `<p class="hint">${esc(ipcError(e))}</p>`; return; }
    el.innerHTML = `<p class="hint">Copyright and licence notices of every Bible in ScriptureFlow. A short credit line is shown on projected and streamed slides.</p>` +
      list.map(x => `<div class="bm-notice"><b>${esc(x.abbrev)}</b> · ${esc(x.name || '')} <span class="hint">(${esc(x.language || '')}, ${esc(SOURCE_NAMES[x.source] || x.source)}${x.licensed ? ', licensed by our church' : ''})</span>
        <div class="bm-licence">${esc(x.licence || x.credit || 'No notice recorded.')}</div></div>`).join('');
  }

  async function importBible() {
    let r;
    try { r = await lw.importBible(); } catch (e) { toast('Could not read that file: ' + e.message, 'error'); return; }
    if (!r) return;
    const items = r.items || (r.token ? [r] : []);                 // {items:[…]}, or a single result for safety
    const ok = items.filter(i => !i.error), failed = items.filter(i => i.error);
    if (!ok.length) { toast(failed.length ? `Could not read ${failed.map(f => f.file).join(', ')}${failed[0].error ? ': ' + failed[0].error : ''}` : 'Nothing to import', 'error'); return; }
    const langs = [...new Set(['English', 'Shona', 'Ndebele', ...S.bibles.map(b => b.language).filter(Boolean)])];
    return (ok.length === 1 && !failed.length) ? singleImport(ok[0], langs) : bulkImport(ok, failed, langs);
  }

  async function singleImport(r, langs) {
    await new Promise(resolve => {
      modal({
        title: 'Import ' + r.file, cls: 'narrow',
        build: (b) => {
          b.innerHTML = `
            <p style="margin:0;line-height:1.5">Found <b>${r.verses.toLocaleString()}</b> verses in <b>${r.booksPresent}</b> books.
            ${r.missing.length && r.missing.length < 66 ? `<br><span class="hint">Missing: ${r.missing.length > 8 ? r.missing.length + ' books (' + esc(r.missing.slice(0, 3).join(', ')) + '…)' : esc(r.missing.join(', '))}</span>` : ''}</p>
            <label class="field">Short name (shown on slides)<input type="text" id="bi-abbr" maxlength="10" value="${esc(r.abbrev)}"></label>
            <label class="field">Full name<input type="text" id="bi-name" value="${esc(r.name)}"></label>
            <label class="field">Language<input type="text" id="bi-lang" list="bi-langs" value="English"><datalist id="bi-langs">${langs.map(l => `<option value="${esc(l)}">`).join('')}</datalist></label>
            <label class="field">Credit line on slides (copyright notice)<input type="text" id="bi-credit" placeholder="e.g. Scripture taken from … Used by permission."></label>
            <label class="check"><input type="checkbox" id="bi-lic"> Our church holds the licence for this Bible (or it is public domain)</label>`;
        },
        onClose: resolve,
        buttons: [{ label: 'Cancel' }, {
          label: 'Import', cls: 'primary', onClick: async () => {
            const ab = $('#bi-abbr').value.trim().toUpperCase(), nm = $('#bi-name').value.trim();
            if (!$('#bi-lic').checked) { toast('Tick the licence box: only import Bibles your church may use', 'error'); return false; }
            const extra = { licensed: true, language: $('#bi-lang').value.trim() || 'Other', credit: $('#bi-credit').value.trim() || ab };
            try {
              let res = await lw.installBible2(r.token, ab, nm, false, extra);
              if (res.exists) {
                if (!(await confirmBox(`${ab} is already installed. Replace it?`, 'Replace'))) return false;
                res = await lw.installBible2(r.token, ab, nm, true, extra);
              }
              delete S.bibleCache[res.abbrev];
              await refreshBibleList();
              await setBibleVersion(res.abbrev);
              toast(`${res.abbrev} added`, 'ok');
            } catch (e) { toast(ipcError(e), 'error'); return false; }
          }
        }]
      });
    });
  }

  // a short name not already used by another version, nor earlier in this batch
  function freeAbbrev(base, used) {
    const taken = new Set([...S.bibles.map(x => (x.abbrev || '').toUpperCase()), ...used]);
    const a = (base || 'BIB').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) || 'BIB';
    if (!taken.has(a)) return a;
    for (let i = 2; i < 999; i++) { const c = (a.slice(0, 9) + i).slice(0, 10); if (!taken.has(c)) return c; }
    return a;
  }

  // Several Bibles at once: one licence tick and language for all; a short name per Bible, pre-filled unique.
  async function bulkImport(ok, failed, langs) {
    const used = new Set();
    const rows = ok.map(it => { const ab = freeAbbrev(it.abbrev, used); used.add(ab); return { it, ab }; });
    await new Promise(resolve => {
      modal({
        title: `Import ${ok.length} Bibles`, cls: 'wide',
        build: (b) => {
          b.innerHTML = `
            <p style="margin:0 0 6px;line-height:1.5">Found <b>${ok.length}</b> Bibles. Check the short name for each, then import.</p>
            <label class="field">Language (applied to all)<input type="text" id="bi-lang" list="bi-langs" value="English"><datalist id="bi-langs">${langs.map(l => `<option value="${esc(l)}">`).join('')}</datalist></label>
            <div style="max-height:320px;overflow:auto;display:flex;flex-direction:column;gap:6px;margin:10px 0">
              ${rows.map((r, i) => `<div class="bible-row" style="display:flex;align-items:center;gap:10px">
                <input type="text" class="bi-ab" data-i="${i}" maxlength="10" value="${esc(r.ab)}" style="width:96px" title="Short name shown on slides">
                <span class="t" style="flex:1;min-width:0">${esc(r.it.name)}<small>${r.it.verses.toLocaleString()} verses · ${r.it.booksPresent} books · ${esc(r.it.file)}</small></span>
              </div>`).join('')}
            </div>
            ${failed.length ? `<p class="hint">Could not read ${failed.length}: ${esc(failed.map(f => f.file).join(', '))}</p>` : ''}
            <label class="check"><input type="checkbox" id="bi-lic"> Our church holds the licence for these Bibles (or they are public domain)</label>`;
        },
        onClose: resolve,
        buttons: [{ label: 'Cancel' }, {
          label: `Import ${ok.length}`, cls: 'primary', onClick: async () => {
            if (!$('#bi-lic').checked) { toast('Tick the licence box: only import Bibles your church may use', 'error'); return false; }
            const lang = $('#bi-lang').value.trim() || 'Other';
            const abs = $$('.bi-ab').map(inp => inp.value.trim().toUpperCase().replace(/[^A-Z0-9]/g, ''));
            if (abs.some(a => !a)) { toast('Every Bible needs a short name', 'error'); return false; }
            if (new Set(abs).size !== abs.length) { toast('Two Bibles have the same short name — make each unique', 'error'); return false; }
            let done = 0, first = null; const skipped = [];
            for (let i = 0; i < ok.length; i++) {
              try {
                const res = await lw.installBible2(ok[i].token, abs[i], ok[i].name, false, { licensed: true, language: lang, credit: abs[i] });
                if (res.exists) { skipped.push(`${abs[i]} already installed`); continue; }
                delete S.bibleCache[res.abbrev];
                done++; if (!first) first = res.abbrev;
              } catch (e) { skipped.push(`${ok[i].file}: ${ipcError(e)}`); }
            }
            await refreshBibleList();
            if (first) await setBibleVersion(first);
            toast(`Imported ${done} of ${ok.length} Bibles${skipped.length ? ` — skipped ${skipped.length}` : ''}`, done ? 'ok' : 'error');
          }
        }]
      });
    });
  }

  // ============================================================ themes
  const thumbStages = [];
  const SAMPLE_SLIDE = { text: 'Amazing grace! How sweet the sound\nThat saved a wretch like me!', ref: '' };

  function renderThemes() {
    thumbStages.forEach(s => s.destroy());
    thumbStages.length = 0;
    const grid = $('#theme-grid');
    grid.innerHTML = '';
    S.themes.forEach(t => {
      const card = document.createElement('div');
      card.className = 'theme-card' + (t.id === S.selectedThemeId ? ' selected' : '');
      const tags = [];
      if (t.id === S.settings.songThemeId) tags.push('<span class="tag">Songs</span>');
      if (t.id === S.settings.scriptureThemeId) tags.push('<span class="tag">Scripture</span>');
      card.innerHTML = `<div class="thumb"></div><div class="name"><span style="flex:1">${esc(t.name)}</span>${tags.join('')}</div>`;
      card.onclick = () => { S.selectedThemeId = t.id; $$('.theme-card', grid).forEach(c => c.classList.remove('selected')); card.classList.add('selected'); };
      card.ondblclick = () => themeEditor(t);
      grid.appendChild(card);
      const st = new LWRender.Stage($('.thumb', card), { playVideo: false, liveCamera: false });
      st.update({ slide: t.id === S.settings.scriptureThemeId ? scriptureSample(t) : SAMPLE_SLIDE, theme: t });
      thumbStages.push(st);
    });
  }

  function scriptureSample(theme) {
    const kjv = S.bibleCache.KJV;
    const text = verseText(42, 3, 16) || (kjv ? kjv.books[42].chapters[2][15] : '');
    const s = { verses: [{ n: 16, text }], ref: 'John 3:16 (' + currentVersion() + ')' };
    const v2 = theme && theme.dualVersion, b2 = v2 && S.bibleCache[v2];
    const t2 = b2 && b2.books[42] && (b2.books[42].chapters[2] || [])[15];
    if (t2 && v2 !== currentVersion()) { s.verses2 = [{ n: 16, text: t2 }]; s.ref = `John 3:16 (${currentVersion()} · ${v2})`; }
    const credit = [creditFor(currentVersion()), t2 ? creditFor(v2) : ''].filter(Boolean).join(' · ');
    if (credit) s.credit = credit;
    return s;
  }

  function selectedTheme() {
    const t = S.themes.find(x => x.id === S.selectedThemeId);
    if (!t) toast('Select a theme first');
    return t;
  }

  const FONTS = ['Segoe UI', 'Segoe UI Semibold', 'Arial', 'Arial Black', 'Calibri', 'Cambria', 'Candara', 'Century Gothic',
    'Constantia', 'Corbel', 'Franklin Gothic Medium', 'Georgia', 'Garamond', 'Impact', 'Palatino Linotype', 'Book Antiqua',
    'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Verdana', 'Bahnschrift'];

  function themeEditor(theme, preset) {
    const isNew = !theme;
    const t = Object.assign({}, LWRender.DEFAULT_THEME, theme || Object.assign({ name: 'New Theme' }, preset || {}, { id: 'theme-' + uid() }));
    const bgLabel = () => t.bgName || (t.bgUrl ? decodeURIComponent(t.bgUrl.split('/').pop()) : 'none');
    let stage, sampleKind = 'song';
    const fontOpts = (sel) => [...new Set([...FONTS, sel])].map(f => `<option ${f === sel ? 'selected' : ''}>${esc(f)}</option>`).join('');
    const opt = (vals, sel) => vals.map(([v, l]) => `<option value="${v}" ${String(v) === String(sel) ? 'selected' : ''}>${l}</option>`).join('');
    modal({
      title: isNew ? 'New Theme' : 'Edit Theme — ' + t.name, cls: 'wide',
      build: (b) => {
        b.innerHTML = `
        <div class="theme-editor">
          <div class="col" style="gap:10px">
            <label class="field">Name<input type="text" data-k="name" value="${esc(t.name)}"></label>
            <div class="section-title">Background</div>
            <div class="form-grid">
              <label class="field">Type<select data-k="bgType">${opt([['color', 'Solid colour'], ['gradient', 'Gradient'], ['image', 'Image'], ['video', 'Video (loop)'], ['camera', 'Camera feed']], t.bgType)}</select></label>
              <div class="field">Colours<div class="color-row"><input type="color" data-k="bgColor" value="${t.bgColor}"><input type="color" data-k="bgColor2" value="${t.bgColor2}"></div></div>
              <label class="field full" id="te-camrow">Camera<select id="te-cam"><option value="">Loading cameras…</option></select></label>
              <div class="field full" id="te-filerow"><span id="te-filelabel">Picture or video</span><div class="row"><span class="te-bgthumb" id="te-bgthumb"></span><input type="text" id="te-bgname" readonly value="${esc(bgLabel())}" style="flex:1"><button id="te-lib" title="Motion backgrounds library (Media → Backgrounds)">Library…</button><button id="te-pick">From file…</button></div></div>
              <label class="field" id="te-speedrow">Playback speed<select data-k="bgSpeed">${opt([[0.25, '0.25× (very slow)'], [0.5, '0.5×'], [0.75, '0.75×'], [1, '1× (normal)'], [1.25, '1.25×'], [1.5, '1.5×'], [2, '2×']], t.bgSpeed || 1)}</select></label>
              <label class="field" id="te-blurrow">Blur: <span id="te-blurv">${t.bgBlur || 0} px</span><input type="range" min="0" max="30" step="1" data-k="bgBlur" value="${t.bgBlur || 0}"></label>
              <label class="field full" id="te-dimrow">Darken background (keeps the words readable): <span id="te-dimv">${Math.round(Math.min(0.8, t.bgDim) * 100)}%</span><input type="range" min="0" max="0.8" step="0.05" data-k="bgDim" value="${Math.min(0.8, t.bgDim)}"></label>
            </div>
            <div class="section-title">Text</div>
            <div class="form-grid three">
              <label class="field">Font<select data-k="fontFamily">${fontOpts(t.fontFamily)}</select></label>
              <label class="field">Base size<input type="number" min="20" max="200" data-k="fontSize" value="${t.fontSize}"></label>
              <label class="field">Fill up to<input type="number" min="40" max="400" data-k="maxFontSize" value="${t.maxFontSize || 220}"></label>
              <label class="field">Weight<select data-k="fontWeight">${opt([[300, 'Light'], [400, 'Normal'], [600, 'Semibold'], [700, 'Bold'], [900, 'Black']], t.fontWeight)}</select></label>
              <div class="field">Colour<input type="color" data-k="color" value="${t.color}"></div>
              <label class="field">Align<select data-k="align">${opt([['left', 'Left'], ['center', 'Centre'], ['right', 'Right']], t.align)}</select></label>
              <label class="field">Vertical<select data-k="valign">${opt([['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']], t.valign)}</select></label>
              <label class="field">Line height<input type="number" min="0.9" max="2.5" step="0.05" data-k="lineHeight" value="${t.lineHeight}"></label>
              <label class="field">Margin (px)<input type="number" min="0" max="400" data-k="padding" value="${t.padding}"></label>
              <div class="field">Outline<div class="color-row"><input type="checkbox" data-k="outline" ${t.outline ? 'checked' : ''}><input type="color" data-k="outlineColor" value="${t.outlineColor}"></div></div>
            </div>
            <div class="row" style="gap:16px">
              <label class="check"><input type="checkbox" data-k="autoFit" ${t.autoFit !== false ? 'checked' : ''}> Auto-fit (enlarge short verses to fill)</label>
              <label class="check"><input type="checkbox" data-k="shadow" ${t.shadow ? 'checked' : ''}> Shadow</label>
              <label class="check"><input type="checkbox" data-k="italic" ${t.italic ? 'checked' : ''}> Italic</label>
              <label class="check"><input type="checkbox" data-k="uppercase" ${t.uppercase ? 'checked' : ''}> UPPERCASE</label>
              <label class="check"><input type="checkbox" data-k="verseNumbers" ${t.verseNumbers ? 'checked' : ''}> Verse numbers</label>
            </div>
            <div class="section-title">Scripture reference</div>
            <div class="form-grid three">
              <label class="field">Size<input type="number" min="12" max="160" data-k="refSize" value="${t.refSize}"></label>
              <div class="field">Colour<input type="color" data-k="refColor" value="${t.refColor}"></div>
              <label class="field">Align<select data-k="refAlign">${opt([['left', 'Left'], ['center', 'Centre'], ['right', 'Right']], t.refAlign)}</select></label>
              <label class="check"><input type="checkbox" data-k="refBold" ${t.refBold !== false ? 'checked' : ''}> Bold reference</label>
            </div>
            <div class="section-title">Second Bible version (dual display)</div>
            <div class="form-grid three">
              <label class="field">Also show<select data-k="dualVersion"><option value="">Nothing (one version)</option>${S.bibles.map(x => `<option value="${esc(x.abbrev)}" ${x.abbrev === t.dualVersion ? 'selected' : ''}>${esc(x.abbrev)} · ${esc(x.language || '')}</option>`).join('')}</select></label>
              <label class="field">Layout<select data-k="dualLayout">${opt([['side', 'Side by side'], ['stack', 'One above the other']], t.dualLayout || 'side')}</select></label>
            </div>
          </div>
          <div class="col" style="gap:8px">
            <div class="monitor" id="te-monitor"></div>
            <div class="seg" id="te-sample"><button data-s="song" class="active">Song sample</button><button data-s="scripture">Scripture sample</button></div>
          </div>
        </div>`;
        stage = new LWRender.Stage($('#te-monitor', b), { playVideo: true });
        const draw = () => {
          $('#te-camrow', b).style.display = t.bgType === 'camera' ? '' : 'none';
          const pic = ['image', 'video', 'camera'].includes(t.bgType);
          $('#te-filerow', b).style.display = t.bgType === 'image' || t.bgType === 'video' ? '' : 'none';
          $('#te-filelabel', b).textContent = t.bgType === 'video' ? 'Motion background' : 'Picture';
          $('#te-lib', b).style.display = t.bgType === 'video' ? '' : 'none';
          $('#te-speedrow', b).style.display = t.bgType === 'video' ? '' : 'none';
          $('#te-blurrow', b).style.display = pic ? '' : 'none';
          $('#te-dimrow', b).style.display = pic ? '' : 'none';
          $('#te-bgname', b).value = bgLabel();
          $('#te-bgthumb', b).innerHTML = t.bgType === 'video' && t.bgPoster ? `<img src="${esc(t.bgPoster)}">` : '';
          stage.update({ slide: sampleKind === 'song' ? SAMPLE_SLIDE : scriptureSample(t), theme: t });
        };
        LWRender.listCameras().then(cams => {
          const sel = $('#te-cam', b);
          if (!sel) return;
          sel.innerHTML = cams.length ? cams.map(c => `<option value="${esc(c.id)}">${esc(c.label)}</option>`).join('') : '<option value="">No camera found</option>';
          if (cams.some(c => c.id === t.bgDevice)) sel.value = t.bgDevice;
          else if (cams[0] && t.bgType === 'camera') { t.bgDevice = cams[0].id; t.bgDeviceLabel = cams[0].label; draw(); }
          sel.onchange = () => { t.bgDevice = sel.value; t.bgDeviceLabel = sel.options[sel.selectedIndex].text; draw(); };
        }).catch(() => {});
        $$('[data-k]', b).forEach(inp => {
          inp.addEventListener('input', () => {
            const k = inp.dataset.k;
            let v = inp.type === 'checkbox' ? inp.checked : inp.value;
            if (inp.type === 'number' || inp.type === 'range' || k === 'fontWeight' || k === 'bgSpeed') v = parseFloat(v);
            t[k] = v;
            if (k === 'bgDim') $('#te-dimv').textContent = Math.round(v * 100) + '%';
            if (k === 'bgBlur') $('#te-blurv').textContent = v + ' px';
            if (k === 'dualVersion' && v) { sampleKind = 'scripture'; $$('#te-sample button', b).forEach(x => x.classList.toggle('active', x.dataset.s === 'scripture')); loadBible(v).then(() => ensurePassage(v, { book: 42, chapter: 3, verse: 16 })).then(draw, () => {}); }
            if (k === 'bgType' && v === 'camera' && !t.bgDevice) { const cs = $('#te-cam', b); if (cs && cs.value) { t.bgDevice = cs.value; t.bgDeviceLabel = cs.options[cs.selectedIndex].text; } }
            draw();
          });
        });
        $('#te-pick', b).onclick = async () => {
          const m = await lw.pickMedia();
          if (!m) return;
          t.bgUrl = m.url; t.bgType = m.type; t.bgPoster = ''; t.bgName = m.name;
          $('[data-k=bgType]', b).value = m.type;
          draw();
        };
        $('#te-lib', b).onclick = async () => {
          const it = await LWBackgrounds.pick(t.bgUrl);
          if (!it) return;
          Object.assign(t, LWBackgrounds.themeFields(it));
          $('[data-k=bgType]', b).value = 'video';
          draw();
        };
        $$('#te-sample button', b).forEach(btn => btn.onclick = () => {
          sampleKind = btn.dataset.s;
          $$('#te-sample button', b).forEach(x => x.classList.toggle('active', x === btn));
          draw();
        });
        draw();
      },
      onClose: () => stage && stage.destroy(),
      buttons: [{ label: 'Cancel' }, {
        label: 'Save Theme', cls: 'primary', onClick: () => {
          t.name = (t.name || '').trim() || 'Untitled theme';
          if (isNew) S.themes.push(t);
          else Object.assign(theme, t);
          S.selectedThemeId = t.id;
          saveThemes(); renderThemes(); refreshScriptureItems(); renderPreview(); renderLive();
          toast('Theme saved', 'ok');
        }
      }]
    });
  }

  async function deleteTheme() {
    const t = selectedTheme();
    if (!t) return;
    if (S.themes.length <= 1) return toast('You need at least one theme', 'error');
    if (!(await confirmBox(`Delete theme “${t.name}”?`, 'Delete'))) return;
    S.themes = S.themes.filter(x => x.id !== t.id);
    if (S.settings.songThemeId === t.id) S.settings.songThemeId = S.themes[0].id;
    if (S.settings.scriptureThemeId === t.id) S.settings.scriptureThemeId = S.themes[0].id;
    S.selectedThemeId = null;
    saveThemes(); saveSettings(); renderThemes(); renderPreview(); renderLive();
  }

  // ============================================================ media library
  const MEDIA_LABEL = { image: 'Photos', video: 'Videos', camera: 'Cameras' };
  let camThumbs = [];   // {release} for live camera previews in the Media tab

  function mediaEntries() {
    if (S.mediaTab === 'camera') return S.cameras.map(c => ({ id: 'cam:' + c.id, kind: 'camera', name: c.label, deviceId: c.id }));
    const q = $('#media-search').value.trim().toLowerCase();
    const list = S.media.filter(m => m.kind === S.mediaTab && (!q || m.name.toLowerCase().includes(q)));
    const sort = (S.settings.mediaView || {}).sort || 'added';
    if (sort === 'name' || sort === 'name-desc') {
      list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
      if (sort === 'name-desc') list.reverse();
    } else {
      // recently added first; items without a timestamp keep their stored order
      list.sort((a, b) => (b.added || 0) - (a.added || 0));
    }
    return list;
  }

  function selectedMedia() {
    return mediaEntries().filter(m => S.mediaSel.has(m.id));
  }

  function stopCamThumbs() { camThumbs.forEach(c => c.release()); camThumbs = []; }

  function mediaTabVisible() { return !$('.tab-body[data-tab=media]').hidden; }

  function renderMedia() {
    stopCamThumbs();
    const grid = $('#media-grid');
    grid.innerHTML = '';
    const view = S.settings.mediaView || {};
    grid.classList.remove('thumb-sm', 'thumb-md', 'thumb-lg');
    grid.classList.add('thumb-' + (view.thumb || 'md'));
    const list = mediaEntries();
    const kind = S.mediaTab;
    $$('#seg-media button').forEach(b => b.classList.toggle('active', b.dataset.k === kind));
    $('#media-search').hidden = kind === 'camera';
    $('#btn-media-import').hidden = kind === 'camera';
    $('#btn-media-remove').hidden = kind === 'camera';
    $('#btn-cam-refresh').hidden = kind !== 'camera';
    $('#btn-media-import').textContent = kind === 'video' ? 'Import Videos…' : 'Import Photos…';
    $('#row-media-loop').hidden = kind !== 'video';
    $('#media-hint').textContent = kind === 'image' ? 'Ctrl+click or Shift+click to pick several photos for a slideshow (arrow keys step through them).'
      : kind === 'video' ? 'Use the ❚❚ / ⟲ / 🔊 buttons in the Live pane to control the video. Its sound plays from the output window.'
        : 'Webcams and HDMI/SDI capture cards appear here. Click one, then choose what to show over it (right).';
    $('#media-count').textContent = kind === 'camera' ? `${list.length} camera${list.length === 1 ? '' : 's'}` : `${list.length} ${list.length === 1 ? { image: 'photo', video: 'video' }[kind] : MEDIA_LABEL[kind].toLowerCase()}`;
    if (!list.length) {
      grid.innerHTML = `<div class="empty" style="grid-column:1/-1">${kind === 'camera'
        ? 'No camera found. Connect a webcam or capture card, then click Refresh cameras.'
        : `No ${MEDIA_LABEL[kind].toLowerCase()} yet. Click “Import ${MEDIA_LABEL[kind]}…”.`}</div>`;
    }
    list.forEach((m, i) => {
      const card = document.createElement('div');
      card.className = 'media-card' + (S.mediaSel.has(m.id) ? ' selected' : '');
      card.innerHTML = `<div class="mthumb"></div><div class="name" title="${esc(m.name)}">${esc(m.name)}</div>`;
      const th = $('.mthumb', card);
      if (m.kind === 'image') {
        const img = document.createElement('img'); img.loading = 'lazy'; img.src = m.url; img.draggable = false;
        th.appendChild(img);
      } else if (m.kind === 'video') {
        const v = document.createElement('video'); v.muted = true; v.preload = 'metadata'; v.src = m.url + '#t=1';
        const dur = document.createElement('span'); dur.className = 'dur';
        v.onloadedmetadata = () => { const d = Math.round(v.duration || 0); dur.textContent = Math.floor(d / 60) + ':' + String(d % 60).padStart(2, '0'); };
        th.append(v, dur);
        if (m.loop) th.insertAdjacentHTML('beforeend', '<span class="loop">⟳ loop</span>');
      } else if (mediaTabVisible()) {
        const v = document.createElement('video'); v.muted = true; v.autoplay = true; v.playsInline = true;
        let gone = false;
        LWRender.acquireCamera(m.deviceId, m.name).then(s => { if (!gone) { v.srcObject = s; v.play().catch(() => {}); } },
          () => { th.insertAdjacentHTML('beforeend', '<span class="err">Unavailable (not started, or in use by another app)</span>'); });
        camThumbs.push({ release: () => { gone = true; v.srcObject = null; LWRender.releaseCamera(m.deviceId); } });
        th.appendChild(v);
      }
      card.onclick = (e) => {
        if (m.kind === 'image' && (e.ctrlKey || e.metaKey)) {
          S.mediaSel.has(m.id) ? S.mediaSel.delete(m.id) : S.mediaSel.add(m.id);
          S.mediaAnchor = i;
        } else if (m.kind === 'image' && e.shiftKey && S.mediaAnchor != null) {
          const [a, z] = [Math.min(S.mediaAnchor, i), Math.max(S.mediaAnchor, i)];
          S.mediaSel = new Set(list.slice(a, z + 1).map(x => x.id));
        } else { S.mediaSel = new Set([m.id]); S.mediaAnchor = i; }
        updateMediaSelection();
      };
      card.ondblclick = () => { S.mediaSel = new Set([m.id]); updateMediaSelection(); previewMedia(); };
      card.draggable = true;
      card.ondragstart = (e) => {
        // dragging a photo of a selection drags the whole slideshow; anything else just that one
        if (!S.mediaSel.has(m.id)) { S.mediaSel = new Set([m.id]); S.mediaAnchor = i; updateMediaSelection(); }
        const sel = selectedMedia();
        startNewDrag(e, () => sel.length ? makeMediaItem(sel) : null, m.name);
      };
      card.oncontextmenu = (e) => {
        e.preventDefault();
        // right-clicking an unselected card selects just it; keep an existing multi-selection
        if (!S.mediaSel.has(m.id)) { S.mediaSel = new Set([m.id]); S.mediaAnchor = i; updateMediaSelection(); }
        mediaContextMenu(m, e.clientX, e.clientY);
      };
      grid.appendChild(card);
    });
    updateMediaSelection();
  }

  function updateMediaSelection() {
    const list = mediaEntries();
    $$('#media-grid .media-card').forEach((c, i) => c.classList.toggle('selected', !!list[i] && S.mediaSel.has(list[i].id)));
    const sel = selectedMedia();
    $('#media-selection').textContent = !sel.length ? 'Nothing selected' : sel.length === 1 ? sel[0].name : `${sel.length} photos (slideshow)`;
    const first = sel[0];
    $('#sel-media-fit').value = first ? (first.kind === 'camera' ? (S.settings.cameraFit || 'cover') : (first.fit || 'contain')) : 'contain';
    $('#chk-media-loop').checked = !!(first && first.loop);
    updateCameraUse();
  }

  // ---- Media → Photos, Videos and Cameras: put the chosen picture, video or camera behind songs or
  // scriptures (and a camera behind the lower third). Songs and scriptures get a theme such as
  // "Camera · Songs" or "Photo · Scriptures": a copy of the theme in use (same fonts and colours) with
  // that background. Clicking again restores the previous theme.
  const BG_KIND = { songs: { key: 'songThemeId', label: 'Songs' }, scripture: { key: 'scriptureThemeId', label: 'Scriptures' } };
  const BG_NAME = { camera: 'Camera', image: 'Photo', video: 'Video' };
  const isAutoTheme = (t) => !!(t && (t.cameraAuto || t.mediaAuto));
  function selectedCamera() { const m = selectedMedia()[0]; return m && m.kind === 'camera' ? m : null; }
  // one camera, photo or video (a slideshow of several photos can't be a background)
  function selectedBackground() {
    const sel = selectedMedia();
    return sel.length === 1 && BG_NAME[sel[0].kind] ? sel[0] : null;
  }
  function bgMatches(t, m) {
    if (!t || !m) return false;
    return m.kind === 'camera' ? t.bgType === 'camera' && t.bgDevice === m.deviceId : t.bgType === m.kind && t.bgUrl === m.url;
  }
  function autoThemeFor(kind) {
    const t = S.themes.find(x => x.id === S.settings[BG_KIND[kind].key]);
    return isAutoTheme(t) ? t : null;
  }
  function toggleBehind(kind) {
    const m = selectedBackground();
    if (!m) return toast('Click one camera, photo or video first');
    const { key, label } = BG_KIND[kind];
    const prev = S.settings.cameraPrev = Object.assign({}, S.settings.cameraPrev);
    const on = autoThemeFor(kind);
    if (on && bgMatches(on, m)) {
      // off: back to the theme used before
      const back = S.themes.find(t => t.id === prev[kind] && !isAutoTheme(t)) || S.themes.find(t => !isAutoTheme(t));
      if (back) S.settings[key] = back.id;
      toast(`${label}: back to “${back ? back.name : 'the previous theme'}”`, 'ok');
    } else {
      const cur = S.themes.find(t => t.id === S.settings[key]);
      const base = cur && !isAutoTheme(cur) ? cur : (S.themes.find(t => t.id === prev[kind]) || cur || LWRender.DEFAULT_THEME);
      if (!isAutoTheme(cur)) prev[kind] = S.settings[key];
      const cam = m.kind === 'camera';
      const id = (cam ? 'theme-camera-' : 'theme-media-') + kind;
      const name = BG_NAME[m.kind] + ' · ' + label;
      const fields = Object.assign({}, LWRender.DEFAULT_THEME, base, {
        id, name, bgDim: Math.max(0.3, +base.bgDim || 0), bgBlur: 0, shadow: true, cameraAuto: cam, mediaAuto: !cam
      }, cam ? { bgType: 'camera', bgDevice: m.deviceId, bgDeviceLabel: m.name, bgUrl: '', bgPoster: '' }
        : { bgType: m.kind, bgUrl: m.url, bgPoster: m.poster || '', bgName: m.name, bgDevice: '', bgDeviceLabel: '', bgSpeed: 1 });
      const t = S.themes.find(x => x.id === id);
      if (t) { Object.keys(t).forEach(k => delete t[k]); Object.assign(t, fields); } else S.themes.push(fields);
      S.settings[key] = id;
      toast(`${label} are now shown over “${m.name}” (theme “${name}”)`, 'ok');
    }
    saveThemes(); saveSettings(); renderThemes(); refreshScriptureItems(); renderPreview(); renderLive();
    updateCameraUse();
  }
  function toggleCameraLowerThird() {
    const cam = selectedCamera();
    if (!cam) return toast('Click a camera first');
    const lt = Object.assign({}, LWRender.DEFAULT_LOWER_THIRD, S.settings.lowerThird);
    if (lt.background === 'camera' && lt.cameraId === cam.deviceId) {
      lt.background = 'chroma';
      toast('Lower third: back to the key colour', 'ok');
    } else {
      Object.assign(lt, { background: 'camera', cameraId: cam.deviceId, cameraLabel: cam.name });
      toast(`Lower third: “${cam.name}” behind the bar` + (S.output.mode === 'lowerthird' ? '' : '. Switch the output to Lower third to see it.'), 'ok');
    }
    S.settings.lowerThird = lt;
    const chk = $('#chk-lt-camera');
    if (chk) chk.checked = lt.background === 'camera';
    saveSettings(); pushOutput(); renderPreview(); renderLive();
    updateCameraUse();
  }
  function updateCameraUse() {
    const box = $('#cam-use');
    if (!box) return;
    const tab = S.mediaTab;
    box.hidden = !BG_NAME[tab];
    if (box.hidden) return;
    const what = { camera: 'camera', image: 'photo', video: 'video' }[tab];
    const m = selectedBackground(), cam = selectedCamera();
    $('#cam-use-title').textContent = `Show this ${what} behind`;
    $('#cam-use-theme').textContent = `New theme with this ${what}…`;
    $('#cam-use-lt').hidden = tab !== 'camera';
    ['songs', 'scripture', 'theme'].forEach(k => { $('#cam-use-' + k).disabled = !m; });
    $('#cam-use-lt').disabled = !cam;
    const on = (kind) => bgMatches(autoThemeFor(kind), m);
    const lt = S.settings.lowerThird || {};
    $('#cam-use-songs').classList.toggle('on', on('songs'));
    $('#cam-use-scripture').classList.toggle('on', on('scripture'));
    $('#cam-use-lt').classList.toggle('on', !!(cam && lt.background === 'camera' && lt.cameraId === cam.deviceId));
    $('#cam-use-songs').title = `Songs are shown over this ${what} (a “${BG_NAME[tab]} · Songs” theme). Click again to go back to the previous song theme.`;
    $('#cam-use-scripture').title = `Scriptures are shown over this ${what} (a “${BG_NAME[tab]} · Scriptures” theme). Click again to go back to the previous scripture theme.`;
    $('#cam-use-hint').textContent = m
      ? `Applies to items using the default song or scripture theme (items with their own theme keep it). The ${what} is darkened a little so the words stay readable.`
      : selectedMedia().length > 1 ? 'Select just one photo to use it as a background.'
        : `Click a ${what} to use it behind songs${tab === 'camera' ? ', scriptures or the lower third' : ' or scriptures'}.`;
  }

  // ---- Verse Detection: Whisper model (larger ones downloaded on request) and graphics card / processor
  let whisperInfoCache = null;
  async function refreshWhisperInfo() {
    try { whisperInfoCache = await lw.whisperInfo(); } catch { return; }
    const w = whisperInfoCache, det = S.settings.detection;
    const sel = $('#sel-wmodel');
    if (!sel) return;
    sel.innerHTML = w.models.map(m => `<option value="${esc(m.id)}">${esc(m.label)}${m.installed ? '' : m.downloading != null ? ` (downloading ${Math.round(m.downloading * 100)}%)` : ` (download ${m.mb} MB)`}</option>`).join('');
    sel.value = w.model;
    $('#sel-wdevice').value = w.device;
    const r = w.running, cur = w.models.find(m => m.id === w.model);
    const lines = [];
    if (r) lines.push(`Running: <b>${esc((w.models.find(m => m.id === r.modelId) || {}).label || r.model)}</b> on <b>${esc(r.gpu ? r.gpuName : 'the processor')}</b>${r.backend ? ` (${esc(r.backend)})` : ''}`);
    else lines.push('Starts when you press Start Listening.');
    if (cur && !cur.installed) lines.push(`${esc(cur.label)} is not downloaded yet: the built-in Base model is used until it is.`);
    if (!w.gpuBuild) lines.push('This copy has no graphics-card engine: Whisper runs on the processor.');
    else if (w.gpuFailed) lines.push(`⚠ The graphics card engine could not start here${w.gpuError ? ` (${esc(w.gpuError)})` : ''}, so the processor is used. Updating the graphics driver may help.`);
    if (w.device === 'gpu' && r && !r.gpu) lines.push('“Graphics card” is chosen but none works here: listening on the processor instead.');
    if (cur && cur.gpu && r && !r.gpu) lines.push('⚠ This model is slow on the processor: choose Base or Small, or a computer with a graphics card.');
    $('#whisper-info').innerHTML = lines.join('<br>');
    drawCudaRow(w.cuda);
    det.whisperModel = w.model; det.whisperDevice = w.device;
  }
  // The optional NVIDIA (CUDA) engine: download / remove
  function drawCudaRow(c) {
    const txt = $('#cuda-text'), btn = $('#btn-cuda');
    if (!txt || !c) return;
    btn.disabled = c.downloading != null;
    if (c.downloading != null) { txt.textContent = `Downloading the NVIDIA engine… ${Math.round(c.downloading * 100)}%`; btn.textContent = 'Downloading…'; }
    else if (c.installed) {
      txt.innerHTML = c.failed ? 'NVIDIA engine installed, but no NVIDIA graphics card answered here: the standard engine is used.'
        : 'NVIDIA engine (CUDA) installed: used first on NVIDIA graphics cards.';
      btn.textContent = 'Remove';
    } else { txt.textContent = 'NVIDIA graphics card? The NVIDIA engine (CUDA) runs the larger models faster on it.'; btn.textContent = `Download (${c.mb} MB)`; }
  }
  // ---- Deepgram (cloud speech engine): the key is typed here and sent to the main process only
  async function refreshDeepgramInfo() {
    if (!lw.deepgramInfo) return;
    let i;
    try { i = await lw.deepgramInfo(); } catch { return; }
    const h = Math.floor(i.monthSeconds / 3600), m = Math.round(i.monthSeconds % 3600 / 60);
    const lines = [i.keySaved ? 'API key saved ✓ (stored encrypted on this computer)'
      : 'No key yet: create an account at <b>console.deepgram.com</b>, make an API key and paste it above.'];
    lines.push(`This month: ${h ? h + ' h ' : ''}${m} min of sound sent to Deepgram (${esc(i.model)}). Deepgram charges per minute of sound; check your balance at console.deepgram.com.`);
    if (LWDetect.listening && LWDetect.engine === 'deepgram' && LWDetect.activeEngine !== 'deepgram')
      lines.push(`⚠ Deepgram is not in use right now (${esc(LWDetect.deepgramProblem || 'unavailable')}): Whisper is listening and Deepgram is tried again every 30 s.`);
    $('#dg-info').innerHTML = lines.join('<br>');
    $('#dg-key').placeholder = i.keySaved ? '•••••••• (saved — paste a new key to replace it)' : 'Paste the key from console.deepgram.com';
  }
  function initDeepgramSettings() {
    if (!lw.deepgramInfo) return;
    $('#dg-save').onclick = async () => {
      const key = $('#dg-key').value.trim();
      if (!key) {
        if (!await confirmBox('Remove the saved Deepgram key from this computer?', 'Remove')) return;
      } else {
        const t = await lw.deepgramTest(key);
        if (!t.ok && !await confirmBox(`${t.message}. Save the key anyway?`, 'Save')) return;
      }
      try { await lw.deepgramSetKey(key); toast(key ? 'Deepgram key saved' : 'Deepgram key removed', 'ok'); }
      catch (err) { toast('Could not save the key: ' + ipcError(err), 'error'); }
      $('#dg-key').value = '';
      refreshDeepgramInfo();
    };
    $('#dg-test').onclick = async () => {
      const t = await lw.deepgramTest($('#dg-key').value.trim());
      toast('Deepgram: ' + t.message, t.ok ? 'ok' : 'error');
    };
    LWDetect.on('status', () => { if (S.settings.detection.engine === 'deepgram') setTimeout(refreshDeepgramInfo, 300); });
  }
  async function initWhisperSettings() {
    const det = S.settings.detection;
    if (!lw.whisperInfo) return;
    try { await lw.whisperConfigure({ model: det.whisperModel || 'base.en', device: det.whisperDevice || 'auto' }); } catch { /* engine missing */ }
    await refreshWhisperInfo();
    lw.onWhisperProgress(({ id, fraction }) => {
      if (id === 'engine-cuda') { if (whisperInfoCache) drawCudaRow({ ...whisperInfoCache.cuda, downloading: fraction < 1 ? fraction : null }); return; }
      const opt = $(`#sel-wmodel option[value="${CSS.escape(id)}"]`);
      const m = whisperInfoCache && whisperInfoCache.models.find(x => x.id === id);
      if (opt && m) opt.textContent = fraction >= 1 ? m.label : `${m.label} (downloading ${Math.round(fraction * 100)}%)`;
      if (fraction >= 1) refreshWhisperInfo();
    });
    $('#sel-wmodel').onchange = async (e) => {
      const id = e.target.value;
      const m = whisperInfoCache.models.find(x => x.id === id);
      if (m && !m.installed) {
        const ok = await confirmBox(`Download ${m.label}? It is ${m.mb} MB (whisper.cpp model, MIT licence), stored on this computer and used from then on, also offline.${m.gpu ? ' This model needs a graphics card to keep up with a preacher.' : ''}`, 'Download');
        if (!ok) { e.target.value = whisperInfoCache.model; return; }
        await lw.whisperConfigure({ model: id });
        refreshWhisperInfo();
        toast(`Downloading ${m.label}…`);
        try { await lw.whisperDownload(id); toast(`${m.label} downloaded and in use`, 'ok'); }
        catch (err) { toast('Download failed: ' + ipcError(err), 'error'); }
      } else {
        await lw.whisperConfigure({ model: id });
      }
      saveSettings(); refreshWhisperInfo();
    };
    $('#btn-cuda').onclick = async () => {
      const c = whisperInfoCache && whisperInfoCache.cuda;
      if (!c || c.downloading != null) return;
      if (c.installed) {
        if (!await confirmBox('Remove the NVIDIA engine from this computer? The standard graphics engine is used instead.', 'Remove')) return;
        await lw.whisperRemoveCuda(); refreshWhisperInfo(); return;
      }
      if (!await confirmBox(`Download the NVIDIA engine? It is ${c.mb} MB (about 1.2 GB installed): the official whisper.cpp CUDA build (MIT licence) with NVIDIA's CUDA libraries. It needs an NVIDIA graphics card with a driver from 2023 or later; on other computers the standard engine keeps being used.`, 'Download')) return;
      drawCudaRow({ ...c, downloading: 0 });
      toast('Downloading the NVIDIA engine…');
      try { await lw.whisperDownloadCuda(); toast('NVIDIA engine installed', 'ok'); }
      catch (err) { toast('Download failed: ' + ipcError(err), 'error'); }
      refreshWhisperInfo();
    };
    $('#sel-wdevice').onchange = async (e) => { await lw.whisperConfigure({ device: e.target.value }); saveSettings(); setTimeout(refreshWhisperInfo, 300); };
    // the engine reports what it runs on once it has started
    LWDetect.on('status', (s) => { if (s.state === 'listening' || s.state === 'idle') setTimeout(refreshWhisperInfo, 200); });
  }

  // ---- Detection log: what the speech engine heard and what it found, per day
  async function detectionLog() {
    const days = await lw.detectLogDays();
    let day = days[0] || '';
    modal({
      title: 'Detection log', cls: 'wide',
      build: (b) => {
        const draw = async () => {
          const rows = day ? await lw.detectLogRead(day) : [];
          const hits = rows.filter(r => r.refs && r.refs.length).length;
          const avg = rows.length ? rows.reduce((n, r) => n + (r.ms || 0), 0) / rows.length / 1000 : 0;
          b.innerHTML = `<div class="row" style="align-items:center;gap:8px;margin-bottom:8px">
              <select id="dlog-day">${days.length ? days.map(d => `<option ${d === day ? 'selected' : ''}>${d}</option>`).join('') : '<option>No log yet</option>'}</select>
              <label class="check"><input type="checkbox" id="dlog-hits"> <span>Only phrases with a reference</span></label>
              <div class="tb-spacer"></div><button id="dlog-open">Open folder</button></div>
            <p class="hint">${rows.length} phrases · ${hits} with a reference${avg ? ` · average ${avg.toFixed(1)} s to transcribe` : ''}. A verse that was said but not found shows what Whisper heard instead: look for the reference in the text.</p>
            <div class="dlog-list" id="dlog-list"></div>`;
          const list = $('#dlog-list', b);
          const show = () => {
            const only = $('#dlog-hits', b).checked;
            list.innerHTML = rows.filter(r => !only || (r.refs && r.refs.length)).map(r => {
              const t = new Date(r.t);
              return `<div class="dlog-row ${r.refs && r.refs.length ? 'hit' : ''}"><span class="tm">${t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
                <span>${esc(r.text)}<span class="refs">${(r.refs || []).map(x => `<b>${esc(x)}</b>`).join('')}</span></span>
                <span class="ms" title="${esc(r.engine || '')}">${r.ms ? (r.ms / 1000).toFixed(1) + ' s' : ''}</span></div>`;
            }).join('') || '<p class="hint">Nothing heard on this day.</p>';
            list.scrollTop = list.scrollHeight;
          };
          $('#dlog-hits', b).onchange = show;
          $('#dlog-day', b).onchange = (e) => { day = e.target.value; draw(); };
          $('#dlog-open', b).onclick = () => lw.detectLogOpen();
          show();
        };
        draw();
      },
      buttons: [{ label: 'Close' }]
    });
  }

  function makeMediaItem(entries) {
    const kind = entries[0].kind;
    const slides = entries.map(e => ({
      text: '', label: e.name,
      media: kind === 'camera'
        ? { kind, deviceId: e.deviceId, label: e.name, fit: S.settings.cameraFit || 'cover' }
        : { kind, url: e.url, fit: e.fit || 'contain', loop: !!e.loop }
    }));
    const title = kind === 'camera' ? 'Camera: ' + entries[0].name : entries.length === 1 ? entries[0].name : `Slideshow (${entries.length} photos)`;
    return { id: uid(), type: 'media', mediaKind: kind, title, slides, themeId: null };
  }

  function mediaItemFromSelection() {
    const sel = selectedMedia();
    if (!sel.length) { toast('Select a ' + (S.mediaTab === 'image' ? 'photo' : S.mediaTab) + ' first'); return null; }
    return makeMediaItem(sel);
  }
  function previewMedia() { const it = mediaItemFromSelection(); if (it) setPreview(it); }

  async function importMedia() {
    const kind = S.mediaTab;
    let files;
    try { files = await lw.importMedia(kind); } catch (e) { return toast('Import failed: ' + e.message, 'error'); }
    if (!files || !files.length) return;
    const have = new Set(S.media.map(m => m.url));
    let added = 0;
    const ids = [];
    files.forEach(f => {
      if (have.has(f.url)) { const ex = S.media.find(m => m.url === f.url); if (ex) ids.push(ex.id); return; }
      const e = { id: uid(), kind: f.type, name: f.name, url: f.url, fit: 'contain', loop: false, added: Date.now() };
      S.media.push(e); ids.push(e.id); added++;
    });
    S.media.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    saveMedia();
    S.mediaSel = new Set(ids);
    renderMedia();
    toast(`Imported ${added} ${kind === 'video' ? 'video' : 'photo'}${added === 1 ? '' : 's'}`, 'ok');
  }

  // a picture or video added from the Browser tab
  function mediaAdded(f) {
    let e = S.media.find(m => m.url === f.url);
    if (!e) {
      e = { id: uid(), kind: f.type, name: f.name, url: f.url, fit: 'contain', loop: false, added: Date.now() };
      S.media.push(e);
      S.media.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      saveMedia();
    }
    if (S.mediaTab === e.kind) { S.mediaSel = new Set([e.id]); renderMedia(); }
    toast(`Added to Media (${e.kind === 'video' ? 'Videos' : 'Photos'}): ${e.name}`, 'ok');
    return e;
  }

  async function removeMedia() {
    const sel = selectedMedia();
    if (!sel.length) return toast('Select something to remove');
    if (!(await confirmBox(`Remove ${sel.length === 1 ? '“' + sel[0].name + '”' : sel.length + ' items'} from the media library? Schedule items already using it keep working.`, 'Remove'))) return;
    const ids = new Set(sel.map(m => m.id));
    S.media = S.media.filter(m => !ids.has(m.id));
    S.mediaSel.clear();
    saveMedia(); renderMedia();
  }

  async function refreshCameras() {
    try { S.cameras = await LWRender.listCameras(); } catch { S.cameras = []; }
    if (S.mediaTab === 'camera') renderMedia();
  }

  // ============================================================ alerts
  let alertTimer = null;

  function alertOpts() { return Object.assign({}, LWRender.DEFAULT_ALERT, S.settings.alert || {}); }

  function showAlert(text) {
    text = String(text || '').replace(/\s+/g, ' ').trim();
    if (!text) return toast('Type an alert message first');
    S.alert = Object.assign(alertOpts(), { id: uid(), text, startedAt: Date.now() });
    clearTimeout(alertTimer);
    const dur = LWRender.alertDuration(S.alert);
    if (isFinite(dur)) alertTimer = setTimeout(() => stopAlert(), dur + 300);
    pushOutput();
    if (!S.projectorOpen) toast('Alert is running, but the output is off', 'error');
  }

  function stopAlert() {
    clearTimeout(alertTimer);
    if (!S.alert) return;
    S.alert = null;
    pushOutput();
  }

  function renderAlertSaved() {
    const ul = $('#alert-saved');
    ul.innerHTML = '';
    if (!S.settings.alertMessages.length) ul.innerHTML = '<div class="empty">Saved messages appear here</div>';
    S.settings.alertMessages.forEach((msg, i) => {
      const li = document.createElement('li');
      li.className = 'alert-msg';
      li.innerHTML = `<span class="t">${esc(msg)}</span><button class="small" data-a="show" title="Show now">▶</button><button class="small" data-a="del" title="Delete">✕</button>`;
      li.onclick = (e) => {
        const a = e.target.dataset && e.target.dataset.a;
        if (a === 'del') { S.settings.alertMessages.splice(i, 1); saveSettings(); renderAlertSaved(); return; }
        $('#alert-text').value = msg;
        if (a === 'show') showAlert(msg);
      };
      li.ondblclick = () => showAlert(msg);
      ul.appendChild(li);
    });
  }

  function wireAlerts() {
    const o = alertOpts();
    $$('[data-a]', $('.col-alert-opts')).forEach(inp => {
      inp.value = String(o[inp.dataset.a]);
      inp.addEventListener('input', () => {
        let v = inp.value;
        if (inp.type === 'number' || inp.type === 'range' || inp.tagName === 'SELECT' && inp.dataset.a !== 'position') v = parseFloat(v);
        S.settings.alert = Object.assign({}, S.settings.alert, { [inp.dataset.a]: v });
        saveSettings();
      });
    });
    $('#btn-alert-show').onclick = () => showAlert($('#alert-text').value);
    $('#btn-alert-stop').onclick = stopAlert;
    $('#btn-alert-strip-stop').onclick = stopAlert;
    $('#alert-text').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); showAlert(e.target.value); }
    });
    $('#btn-alert-save').onclick = () => {
      const t = $('#alert-text').value.replace(/\s+/g, ' ').trim();
      if (!t) return toast('Type a message to save');
      if (!S.settings.alertMessages.includes(t)) { S.settings.alertMessages.unshift(t); saveSettings(); renderAlertSaved(); }
      toast('Message saved', 'ok');
    };
    renderAlertSaved();
  }

  // Photos / Videos / Cameras (the library) or Backgrounds (motion backgrounds), all in the Media tab
  function showMediaSection(k) {
    const bgs = k === 'backgrounds';
    const was = S.mediaSection;
    S.mediaSection = bgs ? 'backgrounds' : 'library';
    $('.tab-body[data-tab=media]').hidden = bgs;
    $('.tab-body[data-tab=backgrounds]').hidden = !bgs;
    $$('#seg-media-bg button').forEach(x => x.classList.toggle('active', x.dataset.k === k));
    if (bgs) {
      $$('#seg-media button').forEach(x => x.classList.toggle('active', x.dataset.k === 'backgrounds'));
      stopCamThumbs();
      if (window.LWBackgrounds && was !== 'backgrounds') LWBackgrounds.onTab(true);
      return;
    }
    if (window.LWBackgrounds && was === 'backgrounds') LWBackgrounds.onTab(false);
    S.mediaTab = k; S.mediaSel.clear(); S.mediaAnchor = null;
    if (S.mediaTab === 'camera') refreshCameras(); else renderMedia();
  }

  // Make a new theme whose background is the selected camera, photo or video.
  function newThemeFromMedia() {
    const m = selectedBackground();
    if (!m) return toast('Click one camera, photo or video first');
    themeEditor(null, m.kind === 'camera'
      ? { name: 'Camera · ' + m.name, bgType: 'camera', bgDevice: m.deviceId, bgDeviceLabel: m.name, bgDim: 0.3, shadow: true }
      : { name: BG_NAME[m.kind] + ' · ' + m.name, bgType: m.kind, bgUrl: m.url, bgPoster: m.poster || '', bgName: m.name, bgDim: 0.3, shadow: true });
  }

  function setMediaFit(fit) {
    if (S.mediaTab === 'camera') { S.settings.cameraFit = fit; saveSettings(); }
    else { selectedMedia().forEach(x => { x.fit = fit; }); saveMedia(); }
    renderMedia();
  }
  function setMediaLoop(on) {
    selectedMedia().forEach(x => { if (x.kind === 'video') x.loop = on; });
    saveMedia(); renderMedia();
  }
  async function renameMedia(m) {
    const name = await promptBox({ title: 'Rename', label: 'Name shown in the media library', value: m.name, okLabel: 'Rename' });
    if (name == null || name === '' || name === m.name) return;
    m.name = name; saveMedia(); renderMedia();
  }
  async function revealMedia(m) {
    if (!lw.revealMedia) return toast('Not available', 'error');
    const ok = await lw.revealMedia(m.url);
    if (!ok) toast('Could not find that file on disk', 'error');
  }

  // the right-click menu for a media card
  function mediaContextMenu(m, x, y) {
    const sel = selectedMedia();
    const multi = sel.length > 1;
    const isCam = m.kind === 'camera', isVid = m.kind === 'video', single = !multi && !isCam;
    const curFit = isCam ? (S.settings.cameraFit || 'cover') : (m.fit || 'contain');
    const goLiveSel = () => { const it = mediaItemFromSelection(); if (it) { setPreview(it); goLive(it, 0); } };
    const scheduleSel = () => { const it = mediaItemFromSelection(); if (it) addToSchedule(it); };
    const items = [
      { head: true, label: multi ? `${sel.length} items selected` : m.name },
      { label: 'Preview', onClick: previewMedia },
      { label: 'Go Live', onClick: goLiveSel },
      { label: 'Add to Schedule', onClick: scheduleSel }
    ];
    if (!multi && BG_NAME[m.kind]) {
      items.push({ sep: true });
      items.push({ label: 'Show behind songs', onClick: () => toggleBehind('songs') });
      items.push({ label: 'Show behind scriptures', onClick: () => toggleBehind('scripture') });
      if (isCam) items.push({ label: 'Show behind lower third', onClick: toggleCameraLowerThird });
      items.push({ label: 'New theme from this…', onClick: newThemeFromMedia });
    }
    items.push({ sep: true });
    items.push({ label: 'Fit — show the whole picture', checked: curFit === 'contain', onClick: () => setMediaFit('contain') });
    items.push({ label: 'Fill — crop to the screen', checked: curFit === 'cover', onClick: () => setMediaFit('cover') });
    if (isVid || (multi && sel.some(x => x.kind === 'video'))) items.push({ label: 'Loop video', checked: !!m.loop, onClick: () => setMediaLoop(!m.loop) });
    if (!isCam) {
      items.push({ sep: true });
      if (single) {
        items.push({ label: 'Rename…', onClick: () => renameMedia(m) });
        items.push({ label: 'Open file location', onClick: () => revealMedia(m) });
        items.push({ sep: true });
      }
      items.push({ label: multi ? `Remove ${sel.length} items` : 'Remove', danger: true, onClick: removeMedia });
    }
    popupMenu(x, y, items);
  }

  function wireMedia() {
    $$('#seg-media button, #seg-media-bg button').forEach(b => b.onclick = () => showMediaSection(b.dataset.k));
    $('#media-search').addEventListener('input', debounce(renderMedia, 120));
    // sort + thumbnail size (remembered in settings)
    const view = S.settings.mediaView = Object.assign({ thumb: 'md', sort: 'added' }, S.settings.mediaView);
    const sortSel = $('#media-sort');
    if (sortSel) { sortSel.value = view.sort; sortSel.onchange = () => { view.sort = sortSel.value; saveSettings(); renderMedia(); }; }
    $$('#seg-thumb button').forEach(b => {
      b.classList.toggle('active', b.dataset.s === view.thumb);
      b.onclick = () => { view.thumb = b.dataset.s; saveSettings(); $$('#seg-thumb button').forEach(x => x.classList.toggle('active', x === b)); renderMedia(); };
    });
    $('#btn-media-preview').onclick = previewMedia;
    $('#btn-media-schedule').onclick = () => { const it = mediaItemFromSelection(); if (it) addToSchedule(it); };
    $('#btn-media-live').onclick = () => { const it = mediaItemFromSelection(); if (it) { setPreview(it); goLive(it, 0); } };
    $('#btn-media-import').onclick = importMedia;
    $('#btn-media-remove').onclick = removeMedia;
    $('#btn-cam-refresh').onclick = refreshCameras;
    $('#cam-use-songs').onclick = () => toggleBehind('songs');
    $('#cam-use-scripture').onclick = () => toggleBehind('scripture');
    $('#cam-use-lt').onclick = toggleCameraLowerThird;
    $('#cam-use-theme').onclick = newThemeFromMedia;
    $('#sel-media-fit').onchange = (e) => {
      const sel = selectedMedia();
      if (S.mediaTab === 'camera') { S.settings.cameraFit = e.target.value; saveSettings(); return; }
      sel.forEach(m => { m.fit = e.target.value; });
      if (sel.length) saveMedia();
    };
    $('#chk-media-loop').onchange = (e) => {
      selectedMedia().forEach(m => { m.loop = e.target.checked; });
      saveMedia(); renderMedia();
    };
    if (navigator.mediaDevices) navigator.mediaDevices.addEventListener('devicechange', debounce(() => {
      if (S.mediaTab === 'camera' && mediaTabVisible()) refreshCameras();
    }, 500));
    // live video transport
    $('#btn-vid-play').onclick = () => { S.mediaCtl = Object.assign({}, S.mediaCtl, { playing: !S.mediaCtl.playing }); pushOutput(); };
    $('#btn-vid-restart').onclick = () => { S.mediaCtl = Object.assign({}, S.mediaCtl, { playing: true, seq: S.mediaCtl.seq + 1 }); pushOutput(); };
    $('#btn-vid-mute').onclick = () => { S.mediaCtl = Object.assign({}, S.mediaCtl, { muted: !S.mediaCtl.muted }); pushOutput(); };
    $('#btn-vid-back').onclick = () => { const v = liveVideoEl(); if (v) seekVideo(v.currentTime - 10); };
    $('#btn-vid-fwd').onclick = () => { const v = liveVideoEl(); if (v) seekVideo(v.currentTime + 10); };
    const vs = $('#vid-seek');
    vs.addEventListener('input', () => { vidDragging = true; $('#vid-pos').textContent = fmtVid(+vs.value); });
    vs.addEventListener('change', () => { vidDragging = false; seekVideo(+vs.value); });
    setInterval(updateVidBar, 250);
  }

  // ============================================================ verse detection UI
  const QUEUE_MAX = 60;

  function renderQueue() {
    const ul = $('#detect-queue');
    ul.innerHTML = '';
    if (!S.queue.length) ul.innerHTML = '<div class="empty">Detected scripture references will appear here.</div>';
    S.queue.forEach(entry => {
      const li = document.createElement('li');
      const isLive = S.live.item && S.live.item.queueId === entry.id;
      li.className = (entry.seen ? '' : 'new') + (isLive ? ' is-live' : '');
      const time = new Date(entry.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const preview = verseText(entry.ref.book, entry.ref.chapter, entry.ref.verse || 1);
      li.innerHTML = `
        <div class="info">
          <div class="ref">${esc(entry.label)}</div>
          <div class="txt">${esc(preview)}</div>
          <div class="meta">${time}${KIND_LABEL[entry.kind] ? ` · <span class="kind k-${entry.kind}">${KIND_LABEL[entry.kind]}${entry.score ? ' ' + Math.round(entry.score * 100) + '%' : ''}${entry.source ? ' (' + esc(entry.source) + ')' : ''}</span>` : ''}${entry.auto ? ' · auto-live' : ''} · “${esc(entry.heard)}”</div>
        </div>
        <div class="acts">
          <button class="primary" data-a="preview" title="Preview">Preview</button>
          <button class="live" data-a="live" title="Go live">Live</button>
          <button data-a="schedule" title="Add to schedule">+</button>
          <button data-a="dismiss" title="Dismiss">✕</button>
        </div>`;
      li.onclick = (e) => {
        const a = e.target.dataset && e.target.dataset.a;
        entry.seen = true;
        const item = queueItem(entry);
        if (a === 'live') { setPreview(item); goLive(item, 0); }
        else if (a === 'preview' || !a) { setPreview(item); if (S.settings.follow.enabled && !F.locked) setFollowPos(entry.ref); }
        else if (a === 'schedule') addToSchedule(makeScriptureItem(entry.ref));
        else if (a === 'dismiss') S.queue = S.queue.filter(q => q !== entry);
        else setPreview(item);
        renderQueue();
      };
      ul.appendChild(li);
    });
    updateDetectBadge();
  }

  function queueItem(entry) {
    const item = makeScriptureItem(entry.ref);
    item.queueId = entry.id;
    return item;
  }

  function updateDetectBadge() {
    const tabActive = $('#tabs button[data-tab=detect]').classList.contains('active');
    const unseen = S.queue.filter(q => !q.seen).length;
    const badge = $('#detect-badge');
    badge.textContent = unseen;
    badge.hidden = tabActive || unseen === 0;
  }

  // ============================================================ detections & follow mode
  // Kinds of detection, and whether Auto-live may send them to the output:
  //   ref        an exact spoken reference ("John 3:16")                 auto-live
  //   command    a voice command / follow-up ("next verse", "verse 18")  auto-live
  //   readalong  the preacher has started reading the next verse         auto-live
  //   quote      a sentence matches a verse's wording (with score)       queue only
  //   ai         the AI fallback's suggestion                            preview only
  const AUTO_KINDS = new Set(['ref', 'command', 'readalong']);
  const KIND_LABEL = { ref: '', command: 'voice command', readalong: 'read-along', quote: 'quote match', chapter: 'chapter — awaiting verse', ai: 'AI suggestion' };
  const MANUAL_PAUSE_MS = 10000;
  const READ_ALONG_THRESHOLD = 0.6;
  const QUOTE_THRESHOLD = 0.75;
  const F = {
    pos: null,              // {book, chapter, verse} being followed (KJV numbering)
    locked: false,          // lock: newly heard references don't move the followed passage
    manualUntil: 0,         // automation pauses until this time after an operator action
    spoken: [],             // recent normalised transcript words, for read-along
    quoteIndex: null, quoteVersion: null,
    recent: new Map(),      // label -> time, to avoid repeating quote / AI suggestions
    aiBusy: false, aiLast: 0
  };

  const kjvBible = () => S.bibleCache.KJV || S.bible;
  const automationPaused = () => Date.now() < F.manualUntil;

  // Load a speaker profile by id (or 'off'/'' for none) and wire it into detection: the parser's
  // extra book aliases, the Whisper rolling prompt, normalisation, trigger-arming and the formula
  // blacklist all hang off this one object. Nothing about any preacher is hard-coded in the core.
  async function applySpeakerProfile(id) {
    let prof = null;
    if (id && id !== 'off' && typeof LWProfile !== 'undefined') {
      try {
        const raw = await lw.profileGet(id);
        if (raw) prof = LWProfile.createProfile(raw);
      } catch (e) { console.error('speaker profile load failed', e); }
    }
    S.profile = prof;
    S.settings.detection.speakerProfile = prof ? id : 'off';
    RefParser.setProfileAliases(prof ? prof.aliases : []);
    LWDetect.setProfile(prof);
    // preload top verses so the common ones display with no lookup (Step 8)
    preloadDone = false;
    if (prof) preloadTopVerses(prof);
  }

  // Warm the quote index and the most-used verses for every installed version, so a detection of a
  // common verse reaches the screen instantly.
  let preloadDone = false;
  function preloadTopVerses(prof) {
    if (preloadDone || !prof) return;
    preloadDone = true;
    setTimeout(() => {
      try {
        ensureQuoteIndex();
        const top = prof.priors.topVerses(300);
        F.preloaded = new Map();
        for (const v of top) {
          try {
            const it = makeScriptureItem({ book: v.book, chapter: v.chapter, verse: v.verse, version: currentVersion() });
            if (it) F.preloaded.set(v.label, it);
          } catch { /* skip */ }
        }
        console.log(`preloaded ${F.preloaded.size} top verses for ${prof.name}`);
      } catch (e) { console.error(e); }
    }, 1500);   // after first paint, off the critical path
  }

  // Called for every operator action that changes the output.
  function markManual() {
    F.manualUntil = Date.now() + MANUAL_PAUSE_MS;
    renderFollow();
  }

  function setFollowPos(pos) {
    if (!pos) return;
    F.pos = { book: pos.book, chapter: pos.chapter, verse: pos.verse || 1 };
    LWDetect.setContext({ book: F.pos.book, chapter: F.pos.chapter }, F.locked);
    LWDetect.setLastRef(RefParser.formatRef(F.pos.book, F.pos.chapter, F.pos.verse));
    renderFollow();
  }

  // The followed passage tracks what the operator puts on screen too.
  function followLiveSlide() {
    const it = S.live.item;
    if (!S.settings.follow.enabled || !it || it.type !== 'scripture') return;
    const slide = it.slides[S.live.index];
    const v = slide && slide.verses && slide.verses[0] ? slide.verses[0].n : it.ref.verse;
    setFollowPos({ book: it.ref.book, chapter: it.ref.chapter, verse: v });
  }

  let followTimer = null;
  function renderFollow() {
    const on = S.settings.follow.enabled;
    const btn = $('#btn-follow-toggle');
    if (!btn) return;
    btn.classList.toggle('on', on);
    btn.textContent = on ? 'Follow: on' : 'Follow: off';
    $('#btn-follow-lock').classList.toggle('on', F.locked);
    $('#btn-follow-lock').textContent = F.locked ? '🔒' : '🔓';
    $('#btn-follow-lock').title = F.locked ? 'Locked: new references go to the queue only. Click to unlock.' : 'Lock the followed passage (cross-references then go to the queue only)';
    const left = Math.ceil((F.manualUntil - Date.now()) / 1000);
    $('#follow-label').textContent = !on ? '' : (F.pos ? 'Following: ' + RefParser.formatRef(F.pos.book, F.pos.chapter, F.pos.verse) : 'Following: —') +
      (left > 0 ? ` · paused ${left}s` : '');
    clearTimeout(followTimer);
    if (left > 0) followTimer = setTimeout(renderFollow, 500);
    $('#chk-follow').checked = on;
  }

  // Add a detection to the queue and decide where it goes (output, preview or queue only).
  // d: {ref:{book,chapter,verse,verseEnd}, label, kind, heard, score, fromContext, source}
  function addDetection(d) {
    const now = Date.now();
    const ref = d.ref;
    // Same starting verse heard again shortly after: update the existing entry (e.g. a range
    // was added once the speaker finished) instead of adding a duplicate.
    const existing = S.queue.find(q => now - q.time < 60000 && q.ref.book === ref.book &&
      q.ref.chapter === ref.chapter && (q.ref.verse || 0) === (ref.verse || 0));
    if (existing) {
      existing.time = now;
      if (existing.label !== d.label && (ref.verseEnd || 0) > (existing.ref.verseEnd || 0)) {
        existing.ref = Object.assign({}, ref);
        existing.label = d.label;
        existing.heard = d.heard;
        if (S.live.item && S.live.item.queueId === existing.id) goLive(queueItem(existing), S.live.index, { auto: true });
      }
      // a move back to a verse already in the queue still has to reach the screen
      if (d.kind !== 'readalong' && d.kind !== 'command') return existing;
    }
    const entry = existing || {
      id: uid(), ref: Object.assign({}, ref), label: d.label, heard: d.heard, time: now, kind: d.kind,
      score: d.score, source: d.source, fromContext: !!d.fromContext, seen: false, auto: false
    };
    if (!existing) {
      S.queue.unshift(entry);
      if (S.queue.length > QUEUE_MAX) S.queue.length = QUEUE_MAX;
    }
    deliver(entry, d);
    return entry;
  }

  function deliver(entry, d) {
    const item = queueItem(entry);
    const canAuto = S.settings.detection.autoLive && AUTO_KINDS.has(d.kind) && !(F.locked && d.kind === 'ref');
    if (canAuto && !automationPaused()) {
      entry.auto = true; entry.seen = true;
      // already on screen as part of a longer passage: just move to that verse's slide
      const live = S.live.item;
      if (live && live.type === 'scripture' && live.ref.book === entry.ref.book && live.ref.chapter === entry.ref.chapter) {
        const idx = live.slides.findIndex(s => s.verses && s.verses.some(v => v.n === entry.ref.verse));
        const single = live.ref.verse && !live.ref.verseEnd;
        if (idx >= 0 && !single) {
          S.live.index = idx; renderLive(); renderQueue(); return;
        }
      }
      setPreview(item); goLive(item, 0, { auto: true });
      toast('Auto-live: ' + entry.label + (KIND_LABEL[d.kind] ? ' (' + KIND_LABEL[d.kind] + ')' : ''), 'ok');
    } else if (d.kind === 'quote') {
      toast(`Possible quote: ${entry.label} (${Math.round(d.score * 100)}%)`);
    } else if (F.locked && d.kind === 'ref') {
      toast('Heard ' + entry.label + ' (locked: added to the queue)');
    } else {
      // put the newest detection in preview so the operator can hit Enter to send it
      if (d.kind === 'ai' || !S.preview.item || S.preview.item.type !== 'scripture' || S.preview.item.queueId) setPreview(item);
      toast((canAuto ? 'Paused after your last action — in preview: ' : d.kind === 'ai' ? 'AI suggestion in preview: ' : 'Detected: ') + entry.label);
    }
  }

  // "Switch to the NIV", "read it in the King James", "John 3:16 in the ESV": change the Bible version
  // (and the passage in Preview and on Live) when the preacher asks for one. Returns what was heard;
  // .promise resolves once the version is loaded, so a reference in the same sentence uses it.
  const VV = { busy: null, promise: null, warned: new Map() };
  function voiceVersion(text) {
    if (S.settings.detection.voiceVersion === false || !text) return null;
    const v = LWFollow.parseVersion(text, S.bibles);
    if (!v) return null;
    if (!v.installed) {
      const t = VV.warned.get(v.abbrev);
      if (!t || Date.now() - t > 60000) {
        VV.warned.set(v.abbrev, Date.now());
        toast(`Heard “${v.abbrev}”, but that Bible version isn't installed: add it under Scriptures → Manage Bibles`, 'error');
      }
      return v;
    }
    if (v.abbrev === currentVersion() || VV.busy === v.abbrev) { v.promise = VV.promise; return v; }
    VV.busy = v.abbrev;
    VV.promise = v.promise = (async () => {
      try {
        await setBibleVersion(v.abbrev);
        if (currentVersion() !== v.abbrev) return;           // could not load it (setBibleVersion said why)
        const L = S.live.item;
        if (L && L.type === 'scripture' && L.ref && L.ref.version !== v.abbrev) {
          const it = makeScriptureItem(Object.assign({}, L.ref, { version: v.abbrev }));
          it.queueId = L.queueId;
          goLive(it, Math.min(S.live.index, it.slides.length - 1), { auto: true });
        }
        toast('Voice: Bible version changed to ' + v.abbrev, 'ok');
      } finally { VV.busy = null; }
    })();
    return v;
  }

  // Exact references from the parser (including context follow-ups such as "verse 18").
  function onDetected({ refs, text }) {
    for (const ref of refs) {
      // chapter-only ("Matthew 26"): a suggestion in Preview that pre-loads the chapter and primes the
      // context, so the verse he says next ("verse 27") locks straight onto it. Never auto-live.
      const kind = ref.chapterOnly ? 'chapter' : ref.fromContext ? 'command' : 'ref';
      if (S.settings.follow.enabled && (kind !== 'ref' || !F.locked)) setFollowPos(ref);
      addDetection({ ref: { book: ref.book, chapter: ref.chapter, verse: ref.verse, verseEnd: ref.verseEnd }, label: ref.label, kind, heard: text, fromContext: ref.fromContext });
    }
    renderQueue();
  }

  function followTo(pos, kind, heard, score) {
    setFollowPos(pos);
    addDetection({ ref: { book: pos.book, chapter: pos.chapter, verse: pos.verse, verseEnd: null }, label: RefParser.formatRef(pos.book, pos.chapter, pos.verse), kind, heard, score });
    renderQueue();
  }

  // Keep the last ~40 spoken words; whisper pieces overlap by about a second, so drop repeated words.
  function rememberWords(text) {
    const w = LWFollow.words(text);
    const a = F.spoken;
    let skip = 0;
    for (let k = Math.min(10, a.length, w.length); k >= 2; k--) {
      if (a.slice(-k).join(' ') === w.slice(0, k).join(' ')) { skip = k; break; }
    }
    F.spoken = a.concat(w.slice(skip)).slice(-40);
  }

  function verseWords(pos) {
    const b = kjvBible();
    const vb = S.bible;
    const t = (vb.books[pos.book].chapters[pos.chapter - 1] || [])[pos.verse - 1];
    const k = (b.books[pos.book].chapters[pos.chapter - 1] || [])[pos.verse - 1];
    return [t, k].filter(Boolean);
  }

  // Score against both the chosen version and the KJV, whichever the preacher is reading from.
  function readScore(pos) {
    return Math.max(0, ...verseWords(pos).map(t => LWFollow.readAlongScore(F.spoken, t)));
  }

  function ensureQuoteIndex() {
    const version = currentVersion();
    if (F.quoteIndex && F.quoteVersion === version) return F.quoteIndex;
    const t0 = performance.now();
    F.quoteIndex = [new LWFollow.QuoteIndex(kjvBible())];
    if (S.bible !== kjvBible() && !S.bible.virtual) F.quoteIndex.push(new LWFollow.QuoteIndex(S.bible));
    F.quoteVersion = version;
    console.log(`quote index built in ${Math.round(performance.now() - t0)} ms`);
    return F.quoteIndex;
  }

  function seenRecently(label, ms) {
    const t = F.recent.get(label);
    F.recent.set(label, Date.now());
    return t && Date.now() - t < ms;
  }

  // Every finished phrase: voice commands, read-along, quote search, then the AI fallback.
  function onPhrase({ text, combined, refs }) {
    if (!text) return;
    if (voiceVersion(combined || text) && !(refs && refs.length)) return;   // "switch to the NIV"
    rememberWords(text);
    if (refs && refs.length) return;                    // exact references were handled already
    const fs = S.settings.follow;
    if (fs.enabled && F.pos) {
      const cmd = LWFollow.parseCommand(text);
      if (cmd) {
        const next = LWFollow.step(kjvBible(), F.pos, cmd);
        if (next) { followTo(next, 'command', text); F.spoken = []; return; }
      }
      if (fs.readAlong) {
        const cur = readScore(F.pos);
        let best = null;
        let p = F.pos;
        for (let k = 0; k < 2; k++) {                     // the next verse, or the one after if read quickly
          p = LWFollow.step(kjvBible(), p, { type: 'next' });
          if (!p) break;
          const s = readScore(p);
          if (s >= READ_ALONG_THRESHOLD && s > cur && (!best || s > best.s)) best = { p, s };
        }
        if (best) { followTo(best.p, 'readalong', text, best.s); return; }
        if (cur >= READ_ALONG_THRESHOLD) return;          // still reading the current verse
      }
    }
    const sentence = S.profile ? S.profile.normalise(combined || text) : (combined || text);
    if (LWFollow.words(sentence).length < 6) return;
    // Prayer/deliverance formulas match verse text ("in the name of Jesus Christ…") but are never
    // readings: with a profile, a bare text match on one must never produce a suggestion.
    if (S.profile && S.profile.blacklist.matchesFormula(sentence)) return;
    if (fs.quotes) {
      const hits = [];
      ensureQuoteIndex().forEach(ix => hits.push(...ix.search(sentence, 2)));
      // Re-rank with the speaker's verse prior (tie-break only; it never invents a reference), and
      // drop verses that can only ever show when their reference is actually spoken.
      hits.forEach(h => {
        h.label = RefParser.formatRef(h.book, h.chapter, h.verse);
        h.rank = S.profile ? h.score * (1 + 0.5 * S.profile.priors.priorOf(h.label)) : h.score;
      });
      hits.sort((a, b) => b.rank - a.rank);
      const h = hits.find(x => !(S.profile && S.profile.blacklist.isFormulaVerse(x.label)));
      if (h && h.score >= QUOTE_THRESHOLD) {
        const label = h.label;
        const following = F.pos && F.pos.book === h.book && F.pos.chapter === h.chapter && F.pos.verse === h.verse;
        if (!following && !seenRecently(label, 120000)) {
          addDetection({ ref: { book: h.book, chapter: h.chapter, verse: h.verse, verseEnd: null }, label, kind: 'quote', heard: sentence, score: h.score });
          renderQueue();
        }
        return;
      }
    }
    askAi(sentence);
  }

  async function askAi(sentence) {
    const ai = S.settings.ai;
    if (!ai.enabled || F.aiBusy || Date.now() - F.aiLast < (ai.minInterval || 5) * 1000) return;
    F.aiBusy = true; F.aiLast = Date.now();
    try {
      const context = F.pos ? RefParser.formatRef(F.pos.book, F.pos.chapter, F.pos.verse) : '';
      const r = await lw.aiFind({ provider: ai.provider, text: sentence, context, ollamaUrl: ai.ollamaUrl, ollamaModel: ai.ollamaModel });
      if (!r || r.confidence < 0.6) return;
      // check the answer against the Bible before showing it
      const ref = RefParser.findReferences(`${r.book} ${r.chapter}:${r.verse}`, { bible: kjvBible() })[0];
      if (!ref || ref.verse !== r.verse || seenRecently(ref.label, 120000)) return;
      addDetection({ ref: { book: ref.book, chapter: ref.chapter, verse: ref.verse, verseEnd: null }, label: ref.label, kind: 'ai', heard: sentence, score: r.confidence, source: ai.provider === 'ollama' ? 'Ollama' : 'Claude' });
      renderQueue();
    } catch (e) {
      console.error(e);
      let msg = (e.message || String(e)).replace(/^Error invoking remote method '[^']+': /, '');
      if (/CredentialsError|authentication/i.test(msg)) msg = 'no Anthropic API key — add one in Settings ⚙';
      setDetectStatus({ state: LWDetect.listening ? 'listening' : 'error', message: 'AI verse finder: ' + msg.slice(0, 160) });
    } finally { F.aiBusy = false; }
  }

  function appendTranscript(text, final) {
    const box = $('#transcript');
    const partial = $('#transcript-partial');
    if (!final) { partial.textContent = text; box.scrollTop = box.scrollHeight; return; }
    partial.textContent = '';
    const p = document.createElement('p');
    p.innerHTML = esc(text);
    box.insertBefore(p, partial);
    while (box.children.length > 200) box.removeChild(box.firstChild);
    box.scrollTop = box.scrollHeight;
    return p;
  }

  function setDetectStatus({ state, message }) {
    const el = $('#detect-status');
    el.textContent = message || state;
    el.className = 'detect-status ' + state;
    const listening = state === 'listening';
    $('#btn-detect-toggle').textContent = listening ? '■ Stop Listening' : (state === 'loading' ? 'Loading…' : '▶ Start Listening');
    $('#btn-detect-toggle').className = 'big ' + (listening ? 'live' : 'primary');
    $('#btn-detect-toggle').disabled = state === 'loading';
    $('#detect-rec').hidden = !listening;
  }

  async function refreshMics() {
    const sel = $('#sel-mic');
    try {
      const mics = await LWDetect.listMics();
      sel.innerHTML = (mics.map(m => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join('') || '<option value="">No microphones found</option>') +
        '<option value="none">None (desktop audio only)</option>';
      const id = S.settings.detection.deviceId;
      if (id === 'none' || mics.some(m => m.id === id)) sel.value = id;
    } catch (e) {
      sel.innerHTML = '<option value="">Microphone access denied</option>';
    }
  }

  async function toggleDetection() {
    if (LWDetect.listening) { await LWDetect.stop(); return; }
    try {
      LWDetect.configure({ followUps: S.settings.detection.followUps, focused: S.settings.detection.focused, engine: S.settings.detection.engine });
      await LWDetect.start($('#sel-mic').value, { desktop: !!S.settings.detection.desktopAudio });
    } catch (e) {
      setDetectStatus({ state: 'error', message: 'Could not start: ' + (e && e.message ? e.message : e) });
    }
  }

  // ============================================================ projector controls
  async function refreshDisplays(list) {
    S.displays = list || await lw.listDisplays();
    if (window.LWOutputs) LWOutputs.renderButton();
  }

  // Opens a window on every display with the Projector or Stage role (Displays… button).
  async function setProjector(on) {
    if (on) {
      const r = await lw.openProjector({ roles: S.settings.outputs.roles, displayId: S.settings.displayId, windowed: S.settings.windowed });
      S.projectorOpen = r.outputs.length > 0;
      if (!r.outputs.length) toast('No display has the Projector or Stage role. Click Displays… to choose.', 'error');
      else if (r.onPrimary) toast('An output is on the same screen as this window. Press Alt+Tab to switch back, or choose other displays (Displays…).', 'error');
      pushOutput();
    } else {
      await lw.closeProjector();
      S.projectorOpen = false;
    }
    updateProjectorButton();
  }

  function updateProjectorButton() {
    const b = $('#btn-projector');
    b.classList.toggle('on', S.projectorOpen);
    $('.lbl', b).textContent = S.projectorOpen ? 'Output On' : 'Output Off';
  }

  function setMode(mode) {
    S.output.mode = mode;
    S.settings.mode = mode; saveSettings();
    $$('#seg-mode button').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
    renderPreview(); renderLive();
  }

  // the Logo button (B): the church logo on the screens at once (black when no logo is chosen yet)
  let logoHinted = false;
  function toggleBlack() {
    S.output.black = !S.output.black; markManual(); pushOutput(); pushStage();
    if (S.output.black && !S.settings.panic.logoUrl && !logoHinted) {
      logoHinted = true;
      toast('No church logo chosen yet, so the screens are black. Choose one in ☰ Menu → Settings → Church logo.', 'error');
    }
  }

  // ============================================================ panic
  // Panic (F12): every output shows the logo or black immediately; press again to return.
  function togglePanic() {
    setTimeout(pushStage, 0);
    S.output.panic = !S.output.panic;
    markManual();
    pushOutput();
    $('#btn-panic').classList.toggle('on', S.output.panic);
    document.body.classList.toggle('panic', S.output.panic);
  }

  function toggleClear() { S.output.clear = !S.output.clear; markManual(); pushOutput(); }

  // ============================================================ settings dialog
  function settingsDialog() {
    const lt = Object.assign({}, LWRender.DEFAULT_LOWER_THIRD, S.settings.lowerThird);
    let stage;
    modal({
      title: 'Settings', cls: 'wide',
      build: async (b) => {
        const info = await lw.appInfo();
        b.innerHTML = `
          <div class="theme-editor">
            <div class="col" style="gap:10px">
              <div class="section-title">Output window</div>
              <label class="check"><input type="checkbox" id="st-windowed" ${S.settings.windowed ? 'checked' : ''}> Windowed output (1280×720, movable) instead of full screen — useful for testing or OBS window capture</label>
              <div class="section-title">Lower third / green screen (for OBS chroma key)</div>
              <div class="form-grid three">
                <div class="field">Key colour<input type="color" data-l="chroma" value="${lt.chroma}"></div>
                <div class="field">Text colour<input type="color" data-l="textColor" value="${lt.textColor}"></div>
                <div class="field">Reference colour<input type="color" data-l="refColor" value="${lt.refColor}"></div>
                <div class="field">Bar colour<input type="color" data-l="barColor" value="${lt.barColor}"></div>
                <label class="field">Bar opacity<input type="number" min="0" max="1" step="0.05" data-l="barOpacity" value="${lt.barOpacity}"></label>
                <label class="field">Max height %<input type="number" min="10" max="80" data-l="maxHeightPct" value="${lt.maxHeightPct}"></label>
                <label class="field">Font<select data-l="fontFamily">${FONTS.map(f => `<option ${f === lt.fontFamily ? 'selected' : ''}>${esc(f)}</option>`).join('')}</select></label>
                <label class="field">Text size<input type="number" min="16" max="120" data-l="fontSize" value="${lt.fontSize}"></label>
                <label class="field">Reference size<input type="number" min="12" max="100" data-l="refSize" value="${lt.refSize}"></label>
                <label class="field">Align<select data-l="align"><option value="left" ${lt.align === 'left' ? 'selected' : ''}>Left</option><option value="center" ${lt.align === 'center' ? 'selected' : ''}>Centre</option></select></label>
                <label class="field">Side margin<input type="number" min="0" max="600" data-l="marginX" value="${lt.marginX}"></label>
                <label class="field">Bottom margin<input type="number" min="0" max="500" data-l="marginBottom" value="${lt.marginBottom}"></label>
              </div>
              <label class="check"><input type="checkbox" data-l="showBar" ${lt.showBar ? 'checked' : ''}> Show background bar</label>
              <p class="hint">Tip: in OBS add the output as a Display or Window Capture and apply a Chroma Key filter using the key colour. A solid bar (opacity 1) keys cleanest.</p>
              <div class="section-title">Church logo (Logo button) and Clear key (F12)</div>
              <div class="row" style="gap:14px;align-items:center">
                <label class="check"><input type="radio" name="st-panic" value="black" ${S.settings.panic.mode !== 'logo' ? 'checked' : ''}> Black</label>
                <label class="check"><input type="radio" name="st-panic" value="logo" ${S.settings.panic.mode === 'logo' ? 'checked' : ''}> Church logo</label>
                <div class="panic-logo" id="st-logo">${S.settings.panic.logoUrl ? `<img src="${esc(S.settings.panic.logoUrl)}">` : '<span class="hint">no logo</span>'}</div>
                <button id="st-logo-pick">Choose logo…</button>
              </div>
              <p class="hint">The <b>Logo</b> button (B) shows this logo on the screens at once; click it again to go back. F12 (or the Clear button) instantly covers the projector, the recording and the stream with black or the logo, and clears the stage display except the sermon timer. Press it again to return. Developer tools moved to Ctrl+Shift+I.</p>
              <div class="section-title">Bibles → API.Bible</div>
              <div id="st-apibible"></div>
              <div class="row"><button id="st-bibles">Manage Bibles…</button><button id="st-bibles-about">About Bibles</button></div>
              <div class="section-title">Updates</div>
              <label class="field">Update address (a web folder with latest.yml and the installer)<input type="text" id="upd-url" value="${esc(S.settings.updates.url)}" placeholder="https://example.org/liveword/" spellcheck="false"></label>
              <label class="check"><input type="checkbox" id="upd-enabled" ${S.settings.updates.enabled ? 'checked' : ''}> Check for updates automatically and install them when ScriptureFlow closes</label>
              <label class="check"><input type="checkbox" id="upd-sunday" ${S.settings.updates.notSunday ? 'checked' : ''}> Don't update on Sundays</label>
              <div class="row"><button id="upd-check">Check now</button><span class="hint" id="upd-status">${esc(updateText(S.update))}</span></div>
              <div class="section-title">AI verse finder (optional)</div>
              <label class="check"><input type="checkbox" id="ai-enabled" ${S.settings.ai.enabled ? 'checked' : ''}> <span>Send sentences that no other method matched to an AI model, which suggests the verse being quoted. Suggestions go to Preview only, never straight to Live.</span></label>
              <div class="form-grid">
                <label class="field">Provider<select id="ai-provider">
                  <option value="claude" ${S.settings.ai.provider !== 'ollama' ? 'selected' : ''}>Claude (Anthropic API, internet)</option>
                  <option value="ollama" ${S.settings.ai.provider === 'ollama' ? 'selected' : ''}>Ollama (local model, offline)</option></select></label>
                <label class="field">At most one request every (seconds)<input type="number" id="ai-interval" min="2" max="60" value="${S.settings.ai.minInterval}"></label>
              </div>
              <div id="ai-claude" class="col" style="gap:6px">
                <label class="field">Anthropic API key <span id="ai-keystate" class="hint"></span>
                  <div class="row"><input type="password" id="ai-key" placeholder="sk-ant-… (leave empty to keep the saved key)" style="flex:1"><button id="ai-key-save">Save key</button><button id="ai-key-clear">Remove</button></div></label>
                <p class="hint">Uses ${esc((await lw.aiStatus()).model)}. The key is stored encrypted for your Windows account. Without a saved key, ScriptureFlow uses the ANTHROPIC_API_KEY environment variable or an <code>ant auth login</code> sign-in. Each sentence sent costs a small amount on your Anthropic account, and sermon text leaves this computer.</p>
              </div>
              <div id="ai-ollama" class="form-grid">
                <label class="field">Ollama address<input type="text" id="ai-ollama-url" value="${esc(S.settings.ai.ollamaUrl)}"></label>
                <label class="field">Model<div class="row"><input type="text" id="ai-ollama-model" list="ai-ollama-list" value="${esc(S.settings.ai.ollamaModel)}" style="flex:1"><datalist id="ai-ollama-list"></datalist><button id="ai-ollama-refresh" title="List installed models">⟳</button></div></label>
              </div>
              <div class="row"><button id="ai-test">Test with “the Lord is my shepherd, I shall not want”</button><span id="ai-test-result" class="hint"></span></div>
              <div class="section-title">Motion backgrounds (Pexels)</div>
              <label class="field">Pexels API key <span id="px-keystate" class="hint"></span>
                <div class="row"><input type="password" id="px-key-in" placeholder="Paste your free key (leave empty to keep the saved key)" style="flex:1"><button id="px-key-save">Save key</button><button id="px-key-clear">Remove</button></div></label>
              <p class="hint">Get backgrounds… (Media → Backgrounds) searches Pexels' free videos with this key. Get one free at <a href="https://www.pexels.com/api/" target="_blank">pexels.com/api</a>. The key is stored encrypted for your Windows account and is only sent to Pexels.</p>
              <div class="section-title">About</div>
              <p class="hint">ScriptureFlow ${esc(info.version)} · Bibles: ${esc(S.bibles.map(b => b.abbrev).join(', ') || 'none')} · Speech: Whisper base.en ${info.whisperPresent ? '✓' : '✗ missing'}, Vosk English (small) ${info.modelPresent ? '✓' : '✗ missing'}<br>Data folder: ${esc(info.dataDir)}</p>
              <div><button id="st-data">Open data folder</button></div>
            </div>
            <div class="col"><div class="monitor" id="st-monitor"></div><p class="hint">Lower-third preview</p></div>
          </div>`;
        apiBibleForm($('#st-apibible', b), () => refreshBibleList());
        $('#st-bibles', b).onclick = () => bibleManager('installed');
        $('#st-bibles-about', b).onclick = () => bibleManager('about');
        stage = new LWRender.Stage($('#st-monitor', b));
        const draw = () => stage.update({ mode: 'lowerthird', lowerThird: lt, theme: themeFor(null), slide: scriptureSample() });
        $$('[data-l]', b).forEach(inp => inp.addEventListener('input', () => {
          let v = inp.type === 'checkbox' ? inp.checked : inp.value;
          if (inp.type === 'number') v = parseFloat(v);
          lt[inp.dataset.l] = v; draw();
        }));
        $('#st-data', b).onclick = () => lw.openDataFolder();
        let logoUrl = S.settings.panic.logoUrl;
        $('#st-logo-pick', b).onclick = async () => {
          const m = await lw.pickMedia();
          if (!m) return;
          if (m.type !== 'image') return toast('Choose a picture for the logo', 'error');
          logoUrl = m.url;
          $('#st-logo', b).innerHTML = `<img src="${esc(logoUrl)}">`;
          $('input[name=st-panic][value=logo]', b).checked = true;
        };
        b.dataset.logo = '';
        b._logo = () => logoUrl;
        $('#upd-check', b).onclick = async () => {
          await lw.updateConfigure({ url: $('#upd-url', b).value.trim(), enabled: $('#upd-enabled', b).checked, notSunday: $('#upd-sunday', b).checked });
          $('#upd-status', b).textContent = 'Checking…';
          onUpdateStatus(await lw.updateCheck());
        };
        const showProvider = () => {
          const ol = $('#ai-provider', b).value === 'ollama';
          $('#ai-claude', b).style.display = ol ? 'none' : '';
          $('#ai-ollama', b).style.display = ol ? '' : 'none';
        };
        const keyState = async () => { $('#ai-keystate', b).textContent = (await lw.aiStatus()).hasKey ? '(a key is saved)' : '(no key saved)'; };
        $('#ai-provider', b).onchange = showProvider; showProvider(); keyState();
        $('#ai-key-save', b).onclick = async () => {
          const k = $('#ai-key', b).value.trim();
          if (!k) return toast('Paste an API key first');
          try { await lw.aiSetKey(k); $('#ai-key', b).value = ''; keyState(); toast('API key saved', 'ok'); } catch (e) { toast(e.message, 'error'); }
        };
        $('#ai-key-clear', b).onclick = async () => { await lw.aiSetKey(''); keyState(); toast('API key removed'); };
        const pxState = async () => { $('#px-keystate', b).textContent = (await lw.bgList()).pexelsKey ? '(a key is saved)' : '(no key saved)'; };
        pxState();
        $('#px-key-save', b).onclick = async () => {
          const k = $('#px-key-in', b).value.trim();
          if (!k) return toast('Paste the Pexels key first');
          try { await lw.pexelsSetKey(k); $('#px-key-in', b).value = ''; pxState(); toast('Pexels key saved', 'ok'); } catch (e) { toast(e.message, 'error'); }
        };
        $('#px-key-clear', b).onclick = async () => { await lw.pexelsSetKey(''); pxState(); toast('Pexels key removed'); };
        $('#ai-ollama-refresh', b).onclick = async () => {
          try {
            const names = await lw.aiOllamaModels($('#ai-ollama-url', b).value);
            $('#ai-ollama-list', b).innerHTML = names.map(n => `<option value="${esc(n)}">`).join('');
            toast(names.length ? 'Models: ' + names.join(', ') : 'Ollama has no models installed (run: ollama pull llama3.1)', names.length ? 'ok' : 'error');
          } catch (e) { toast('Could not reach Ollama: ' + e.message, 'error'); }
        };
        $('#ai-test', b).onclick = async () => {
          const out = $('#ai-test-result', b);
          out.textContent = 'Asking…';
          try {
            const r = await lw.aiFind({ provider: $('#ai-provider', b).value, text: 'the Lord is my shepherd, I shall not want', ollamaUrl: $('#ai-ollama-url', b).value, ollamaModel: $('#ai-ollama-model', b).value });
            out.textContent = r ? `→ ${r.book} ${r.chapter}:${r.verse} (confidence ${Math.round(r.confidence * 100)}%)` : '→ no verse returned';
          } catch (e) { out.textContent = 'Error: ' + (e.message || e).toString().replace(/^Error invoking remote method '[^']+': /, '').slice(0, 200); }
        };
        draw();
      },
      onClose: () => stage && stage.destroy(),
      buttons: [{ label: 'Cancel' }, {
        label: 'Save', cls: 'primary', onClick: () => {
          const windowed = $('#st-windowed').checked;
          const reopen = S.projectorOpen && windowed !== S.settings.windowed;
          S.settings.windowed = windowed;
          S.settings.lowerThird = lt;
          const body = $('.modal-body');
          const mode = ($('input[name=st-panic]:checked') || {}).value || 'black';
          S.settings.panic = { mode, logoUrl: body && body._logo ? body._logo() : S.settings.panic.logoUrl };
          if (mode === 'logo' && !S.settings.panic.logoUrl) { S.settings.panic.mode = 'black'; toast('No logo chosen: panic shows black', 'error'); }
          if (S.output.black) pushOutput();
          S.settings.updates = { url: $('#upd-url').value.trim(), enabled: $('#upd-enabled').checked, notSunday: $('#upd-sunday').checked };
          lw.updateConfigure(S.settings.updates);
          if (S.output.panic) pushOutput();
          S.settings.ai = Object.assign({}, S.settings.ai, {
            enabled: $('#ai-enabled').checked, provider: $('#ai-provider').value,
            minInterval: Math.max(2, +$('#ai-interval').value || 5),
            ollamaUrl: $('#ai-ollama-url').value.trim() || 'http://localhost:11434', ollamaModel: $('#ai-ollama-model').value.trim() || 'llama3.1'
          });
          saveSettings(); renderPreview(); renderLive();
          if (reopen) setProjector(true);
        }
      }]
    });
  }

  // ============================================================ keyboard
  function isTyping(e) {
    const t = e.target;
    return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  }

  function handleKey(k) {
    if (k.ctrl) {
      if (k.key.toLowerCase() === 's') { saveSchedule(k.shift); return true; }
      if (k.key.toLowerCase() === 'o') { openSchedule(); return true; }
      return false;
    }
    switch (k.key) {
      case 'ArrowRight': case 'ArrowDown': case 'PageDown': case ' ': stepLive(1); return true;
      case 'ArrowLeft': case 'ArrowUp': case 'PageUp': stepLive(-1); return true;
      case 'b': case 'B': toggleBlack(); return true;
      case 'c': case 'C': toggleClear(); return true;
      case 'Enter': goLiveFromPreview(); return true;
      case 'Delete': if (document.activeElement && document.activeElement.closest && document.activeElement.closest('.schedule-panel')) { removeScheduleItem(); return true; } return false;
    }
    return false;
  }

  document.addEventListener('keydown', (e) => {
    // the panic key works everywhere, even while typing or in a dialog
    if (e.key === 'F12') { e.preventDefault(); togglePanic(); return; }
    if (modalOpen) return;
    if (isTyping(e) && !(e.ctrlKey && /^[so]$/i.test(e.key))) return;
    if (handleKey({ key: e.key, ctrl: e.ctrlKey, shift: e.shiftKey })) e.preventDefault();
  });
  lw.onProjectorKey((k) => { if (k.key === 'F12') togglePanic(); else if (!modalOpen) handleKey(k); });

  // ============================================================ wiring
  function wire() {
    // toolbar
    $('#btn-new-schedule').onclick = newSchedule;
    $('#btn-open-schedule').onclick = openSchedule;
    $('#btn-save-schedule').onclick = () => saveSchedule(false);
    $('#btn-saveas-schedule').onclick = () => saveSchedule(true);
    $('#btn-projector').onclick = () => setProjector(!S.projectorOpen);
    $('#btn-displays').onclick = () => LWOutputs.displaysDialog();
    $('#btn-remote').onclick = () => LWOutputs.remoteDialog();
    $$('#seg-mode button').forEach(b => b.onclick = () => setMode(b.dataset.mode));
    $('#btn-black').onclick = toggleBlack;
    $('#btn-panic').onclick = togglePanic;
    $('#btn-clear').onclick = toggleClear;
    $('#btn-settings').onclick = settingsDialog;
    // the ☰ Menu: opens on click, closes on a choice, a click elsewhere or Escape
    const menu = $('#app-menu'), menuBtn = $('#btn-menu');
    const setMenu = (open) => { menu.hidden = !open; menuBtn.classList.toggle('on', open); menuBtn.setAttribute('aria-expanded', String(open)); };
    menuBtn.onclick = (e) => { e.stopPropagation(); setMenu(menu.hidden); };
    menu.addEventListener('click', (e) => { if (e.target.closest('button')) setMenu(false); });
    document.addEventListener('mousedown', (e) => { if (!menu.hidden && !e.target.closest('.menu-wrap')) setMenu(false); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { setMenu(false); e.stopPropagation(); } }, true);
    lw.onProjectorStatus(s => { S.projectorOpen = s.open; updateProjectorButton(); });
    lw.onDisplaysChanged(refreshDisplays);

    // schedule
    $('#btn-sched-up').onclick = () => moveScheduleItem(-1);
    $('#btn-sched-down').onclick = () => moveScheduleItem(1);
    $('#btn-sched-remove').onclick = removeScheduleItem;
    $('#btn-sched-custom').onclick = () => customSlideEditor(null);
    $('#live-prev').onclick = () => stepLive(-1);
    $('#live-next').onclick = () => stepLive(1);
    $('#btn-golive').onclick = goLiveFromPreview;

    // tabs
    $$('#tabs button').forEach(b => b.onclick = () => {
      $$('#tabs button').forEach(x => x.classList.toggle('active', x === b));
      // Media holds the library and the motion Backgrounds (two bodies, one tab)
      const bgs = b.dataset.tab === 'media' && S.mediaSection === 'backgrounds';
      $$('.tab-body').forEach(body => body.hidden = body.dataset.tab !== (bgs ? 'backgrounds' : b.dataset.tab));
      if (b.dataset.tab === 'detect') { S.queue.forEach(q => q.seen = true); setTimeout(renderQueue, 1500); }
      if (b.dataset.tab === 'media' && !bgs) { if (S.mediaTab === 'camera') refreshCameras(); else renderMedia(); } else stopCamThumbs();
      if (window.LWRecording) LWRecording.onTab(b.dataset.tab === 'record');
      if (window.LWBrowser) LWBrowser.onTab(b.dataset.tab === 'browser');
      if (window.LWOutputs) LWOutputs.onTab(b.dataset.tab === 'stage');
      if (window.LWTimers) LWTimers.onTab(b.dataset.tab === 'timers');
      if (window.LWBackgrounds) LWBackgrounds.onTab(bgs);
      updateDetectBadge();
    });

    // songs
    $('#song-search').addEventListener('input', debounce(renderSongs, 120));
    // in the search box: Up/Down choose a song (it goes to Preview), Enter sends it Live
    $('#song-search').addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Enter') return;
      e.preventDefault();
      const q = $('#song-search').value.trim();
      const list = S.songs.filter(x => songMatches(x, q)).sort((a, b) => a.title.localeCompare(b.title));
      if (!list.length) return;
      let i = list.findIndex(x => x.id === S.selectedSongId);
      if (e.key === 'Enter') {
        const song = list[i < 0 ? 0 : i];
        S.selectedSongId = song.id; renderSongs();
        const it = makeSongItem(song); setPreview(it); goLive(it, 0);
        return;
      }
      i = i < 0 ? 0 : Math.max(0, Math.min(list.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
      S.selectedSongId = list[i].id; renderSongs(); setPreview(makeSongItem(list[i]));
      const sel = $('#song-list li.selected'); if (sel) sel.scrollIntoView({ block: 'nearest' });
    });
    $('#btn-song-new').onclick = () => songEditor(null);
    $('#btn-song-edit').onclick = () => { const s = selectedSong(); if (s) songEditor(s); };
    $('#btn-song-delete').onclick = deleteSong;
    $('#btn-song-preview').onclick = () => { const s = selectedSong(); if (s) setPreview(makeSongItem(s)); };
    $('#btn-song-schedule').onclick = () => { const s = selectedSong(); if (s) addToSchedule(makeSongItem(s)); };
    $('#btn-song-live').onclick = () => { const s = selectedSong(); if (s) { const it = makeSongItem(s); setPreview(it); goLive(it, 0); } };
    $('#btn-song-import-ew').onclick = () => LWImport.easyworship();
    $('#btn-song-import').onclick = () => LWImport.songs();
    $('#btn-song-import-lib').onclick = importSongLibrary;
    $('#btn-song-export').onclick = async () => { const f = await lw.exportSongs(S.songs); if (f) toast('Songs exported', 'ok'); };

    // scripture
    const si = $('#scripture-input');
    const lookup = debounce(() => scriptureInput(false), 200);
    si.addEventListener('input', (e) => {
      si.dataset.completing = '';
      si.dataset.part = ''; si.dataset.fromTable = '';
      S.scripture.moved = false;
      if (e.inputType === 'insertText' || e.inputType === 'insertFromPaste') autoCompleteBook(si);
      lookup();
    });
    // a click in the box selects the book, chapter or verse under the pointer (not a drag, not past the end)
    si.addEventListener('mousedown', () => { si.dataset.fromTable = ''; si.dataset.part = ''; });
    si.addEventListener('mouseup', () => {
      const pos = si.selectionStart;
      if (pos !== si.selectionEnd || pos >= si.value.trimEnd().length) return;
      const parts = refParts(si.value);
      const hit = parts && parts.find(p => pos >= p.a && pos <= p.b);
      if (hit) selectBoxPart(si, hit);
    });
    si.addEventListener('keydown', (e) => {
      const plain = !e.ctrlKey && !e.altKey && !e.metaKey;
      // the book name is selected: a letter or number starts a new reference ("ex" -> Exodus)
      if (plain && e.key.length === 1 && e.key !== ' ' && si.dataset.part === 'book') {
        const parts = refParts(si.value);
        if (parts && si.selectionStart === parts[0].a && si.selectionEnd === parts[0].b) {
          e.preventDefault();
          si.value = e.key;
          si.setSelectionRange(1, 1);
          si.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: e.key }));
          return;
        }
      }
      // straight after a click in the verse table: ← → Space PageUp PageDown still move the live slides
      if (plain && si.dataset.fromTable === '1' && ['ArrowLeft', 'ArrowRight', ' ', 'PageUp', 'PageDown'].includes(e.key)) {
        e.preventDefault();
        handleKey({ key: e.key, ctrl: false, shift: e.shiftKey });
        return;
      }
      const completing = si.dataset.completing === '1' && si.selectionStart < si.selectionEnd && si.selectionEnd === si.value.length;
      if (completing && (e.key === ' ' || e.key === 'Tab' || e.key === 'ArrowRight' || e.key === ':' || /^\d$/.test(e.key))) {
        // keep the completed book name: "gen5" -> "Genesis 5"
        e.preventDefault();
        si.dataset.completing = '';
        const add = e.key === 'Tab' || e.key === ' ' || e.key === 'ArrowRight' ? ' ' : ' ' + e.key;
        si.setRangeText(add, si.value.length, si.value.length, 'end');
        si.setSelectionRange(si.value.length, si.value.length);
        si.dispatchEvent(new Event('input'));
        return;
      }
      if (e.key === 'Enter') { e.preventDefault(); if (completing) si.setSelectionRange(si.value.length, si.value.length); if (S.scripture.moved && !completing) liveScripture(); else scriptureInput(true); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); stepVerse(e.key === 'ArrowDown' ? 1 : -1); }
    });
    const vl = $('#verse-list');
    vl.addEventListener('click', (e) => verseTableClick(e, false));
    vl.addEventListener('dblclick', (e) => verseTableClick(e, true));
    // drag a verse (or the selected range it belongs to) to the schedule
    vl.addEventListener('dragstart', (e) => {
      const tr = e.target.closest && e.target.closest('tbody tr');
      if (!tr || tr.classList.contains('info')) return;
      const sc = S.scripture;
      let ref;
      if (sc.search) {
        const r = sc.search.results[+tr.dataset.i];
        if (!r) return;
        ref = { book: r.book, chapter: r.chapter, verse: r.verse, verseEnd: null };
      } else {
        const c = +tr.dataset.c, v = +tr.dataset.v;
        const inSel = sc.chapter === c && sc.selStart != null && v >= sc.selStart && v <= (sc.selEnd || sc.selStart);
        if (!inSel) { sc.chapter = c; sc.selStart = sc.selEnd = v; showVerseSelection(false); updateScriptureSelection(); autoPreviewScripture(); }
        ref = currentScriptureRef();
      }
      const ver = currentVersion();
      startNewDrag(e, () => makeScriptureItem(Object.assign({}, ref, { version: ver })), RefParser.formatRef(ref.book, ref.chapter, ref.verse, ref.verseEnd));
    });
    // the schedule's empty space: dropped items go at the end
    const sl = $('#schedule-list');
    sl.addEventListener('dragover', (e) => { if (!dragNew && !dragId) return; e.preventDefault(); e.dataTransfer.dropEffect = dragNew ? 'copy' : 'move'; sl.classList.add('drag-over'); });
    sl.addEventListener('dragleave', (e) => { if (!sl.contains(e.relatedTarget)) sl.classList.remove('drag-over'); });
    sl.addEventListener('drop', (e) => {
      e.preventDefault(); sl.classList.remove('drag-over');
      if (dragNew) return dropNew(null);
      // an item of the schedule dropped below the list: move it to the end
      const from = S.schedule.items.findIndex(x => x.id === dragId);
      if (from < 0 || from === S.schedule.items.length - 1) return;
      S.schedule.items.push(S.schedule.items.splice(from, 1)[0]);
      markScheduleDirty(); renderSchedule();
    });
    $('#scr-versions').onclick = (e) => { const li = e.target.closest('li[data-v]'); if (li && li.dataset.v !== currentVersion()) setBibleVersion(li.dataset.v); };
    $('#btn-scr-preview').onclick = previewScripture;
    $('#btn-scr-schedule').onclick = () => { const it = scriptureItemFromSelection(); if (it) addToSchedule(it); };
    $('#btn-scr-live').onclick = () => { const it = scriptureItemFromSelection(); if (it) { setPreview(it); goLive(it, 0); } };
    $('#sel-verses-per-slide').value = String(S.settings.versesPerSlide);
    renderBibleSelect();
    $('#btn-bible-manage').onclick = bibleManager;
    $('#sel-verses-per-slide').onchange = (e) => { S.settings.versesPerSlide = +e.target.value; saveSettings(); };

    // themes
    $('#btn-theme-new').onclick = () => themeEditor(null);
    $('#btn-theme-edit').onclick = () => { const t = selectedTheme(); if (t) themeEditor(t); };
    $('#btn-theme-dup').onclick = () => {
      const t = selectedTheme(); if (!t) return;
      const copy = Object.assign({}, t, { id: 'theme-' + uid(), name: t.name + ' (copy)' });
      S.themes.push(copy); S.selectedThemeId = copy.id; saveThemes(); renderThemes();
    };
    $('#btn-theme-delete').onclick = deleteTheme;
    $('#btn-theme-songs').onclick = () => { const t = selectedTheme(); if (!t) return; S.settings.songThemeId = t.id; saveSettings(); renderThemes(); renderPreview(); renderLive(); };
    $('#btn-theme-scripture').onclick = () => { const t = selectedTheme(); if (!t) return; S.settings.scriptureThemeId = t.id; saveSettings(); renderThemes(); refreshScriptureItems(); renderPreview(); renderLive(); };
    $('#btn-theme-apply').onclick = () => {
      const t = selectedTheme(); if (!t) return;
      const item = S.schedule.items.find(x => x.id === S.selectedScheduleId);
      if (!item) return toast('Select a schedule item first');
      item.themeId = t.id; markScheduleDirty();
      if (item.type === 'scripture') { rebuildScripture(item); ensureItem(item); }
      renderPreview(); renderLive();
      toast(`Theme “${t.name}” applied to “${item.title}”`, 'ok');
    };

    wireMedia();
    wireAlerts();

    // detection
    let lastFinal = null;
    const det = S.settings.detection;
    $('#chk-autolive').checked = det.autoLive;
    $('#chk-followups').checked = det.followUps;
    $('#chk-detect-desktop').checked = !!det.desktopAudio;
    $('#chk-voice-version').checked = det.voiceVersion !== false;
    $('#chk-voice-version').onchange = (e) => { det.voiceVersion = e.target.checked; saveSettings(); };
    $('#chk-focused').checked = det.focused;
    $('#sel-engine').value = det.engine;
    $('#chk-focused').disabled = det.engine !== 'vosk';
    $('#sel-engine').onchange = async (e) => {
      det.engine = e.target.value; saveSettings();
      $('#chk-focused').disabled = det.engine !== 'vosk';
      showEngineCfg();
      LWDetect.configure({ engine: det.engine });
      if (LWDetect.listening) { await LWDetect.stop(); toggleDetection(); }
    };
    function showEngineCfg() {
      $('#whisper-cfg').hidden = det.engine === 'vosk';      // Whisper is also Deepgram's backup
      $('#deepgram-cfg').hidden = det.engine !== 'deepgram';
      if (det.engine === 'deepgram') refreshDeepgramInfo();
    }
    showEngineCfg();
    initWhisperSettings();
    initDeepgramSettings();
    $('#btn-detect-log').onclick = detectionLog;
    // Speaker profile dropdown (populated from the installed profiles found at startup).
    const selProfile = $('#sel-profile');
    if (selProfile) {
      selProfile.innerHTML = '<option value="off">None (generic)</option>' +
        (S.profiles || []).map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
      selProfile.value = det.speakerProfile || 'off';
      selProfile.onchange = async (e) => { det.speakerProfile = e.target.value; saveSettings(); await applySpeakerProfile(e.target.value); toast(S.profile ? 'Speaker profile: ' + S.profile.name : 'Speaker profile off', 'ok'); };
    }
    $('#chk-autolive').onchange = (e) => { det.autoLive = e.target.checked; saveSettings(); };
    $('#chk-followups').onchange = (e) => { det.followUps = e.target.checked; LWDetect.configure({ followUps: det.followUps }); saveSettings(); };
    $('#chk-focused').onchange = (e) => {
      det.focused = e.target.checked; saveSettings();
      if (LWDetect.listening) toast('Restart listening to apply the vocabulary change');
    };
    $('#sel-mic').onchange = (e) => { det.deviceId = e.target.value; saveSettings(); if (LWDetect.listening) toggleDetection().then(toggleDetection); };
    $('#chk-detect-desktop').onchange = (e) => { det.desktopAudio = e.target.checked; saveSettings(); if (LWDetect.listening) toggleDetection().then(toggleDetection); };
    $('#btn-mic-refresh').onclick = refreshMics;
    $('#btn-detect-toggle').onclick = toggleDetection;
    $('#btn-queue-clear').onclick = () => { S.queue = []; renderQueue(); };
    $('#btn-transcript-clear').onclick = () => { $$('#transcript p').forEach(p => p.remove()); };
    $('#detect-test').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const text = e.target.value.trim();
      if (!text) return;
      LWDetect.configure({ followUps: S.settings.detection.followUps });
      const before = S.queue.length;
      LWDetect.injectText(text);
      if (S.queue.length === before && lastFinal && !lastFinal.querySelector('mark')) lastFinal.innerHTML += ' <span class="partial">(no reference)</span>';
      e.target.value = '';
    });

    LWDetect.on('status', setDetectStatus);
    let lastLevel = 0;
    LWDetect.on('level', (v) => {
      lastLevel = v === 0 && !LWDetect.listening ? 0 : Math.max(v, lastLevel * 0.85);   // stopped: empty the meter
      $('#mic-level').style.width = Math.round(lastLevel * 100) + '%';
    });
    LWDetect.on('transcript', ({ text, final }) => { const p = appendTranscript(text, final); if (final) lastFinal = p; });
    LWDetect.on('phrase', onPhrase);
    // finished lines of speech: live captions on the stream and the recording's .srt
    LWDetect.on('caption', (c) => lw.sendCaption(c));
    const fset = S.settings.follow;
    $('#chk-follow').onchange = (e) => { fset.enabled = e.target.checked; saveSettings(); if (!fset.enabled) LWDetect.setContext(null); renderFollow(); };
    $('#btn-follow-toggle').onclick = () => { $('#chk-follow').checked = !fset.enabled; $('#chk-follow').onchange({ target: $('#chk-follow') }); };
    $('#btn-follow-lock').onclick = () => { F.locked = !F.locked; if (F.pos) LWDetect.setContext({ book: F.pos.book, chapter: F.pos.chapter }, F.locked); renderFollow(); };
    $('#chk-readalong').checked = fset.readAlong;
    $('#chk-readalong').onchange = (e) => { fset.readAlong = e.target.checked; saveSettings(); };
    $('#chk-quotes').checked = fset.quotes;
    $('#chk-quotes').onchange = (e) => { fset.quotes = e.target.checked; saveSettings(); };
    renderFollow();
    LWDetect.on('refs', async (r) => {
      if (r.final && lastFinal) lastFinal.innerHTML += ' <mark>→ ' + r.refs.map(x => esc(x.label)).join(', ') + '</mark>';
      // "John 3:16 in the ESV": switch first, so the verse comes up in that version
      const v = voiceVersion(r.text);
      if (v && v.promise) { try { await v.promise; } catch (e) { /* shown already */ } }
      onDetected(r);
    });

    // resizable resources panel
    const splitter = $('#splitter');
    splitter.addEventListener('mousedown', (e) => {
      e.preventDefault();
      splitter.classList.add('dragging');
      const startY = e.clientY, startH = $('#resources').offsetHeight;
      const move = (ev) => {
        const h = Math.max(180, Math.min(window.innerHeight - 320, startH - (ev.clientY - startY)));
        document.documentElement.style.setProperty('--res-h', h + 'px');
        S.settings.resourcesHeight = h;
      };
      const up = () => { splitter.classList.remove('dragging'); window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); saveSettings(); };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
  }

  // ============================================================ init
  async function init() {
    const info = await lw.appInfo();
    // Bible: the KJV is always loaded (detection checks references against it); the chosen version on top
    const savedSettings = await lw.load('settings');
    S.settings.bibleVersion = (savedSettings && savedSettings.bibleVersion) || 'KJV';
    try {
      try { S.bibles = await lw.biblesVersions(); } catch (e) { console.error(e); S.bibles = await lw.listBibles(); }
      applyLocalBookNames();
      const kjv = await loadBible(bibleInfo('KJV') ? 'KJV' : S.bibles[0].abbrev);
      S.bible = kjv;
      if (bibleInfo(S.settings.bibleVersion)) S.bible = await loadBible(S.settings.bibleVersion);
      else S.settings.bibleVersion = kjv.translation || 'KJV';
      LWDetect.setBible(kjv);
    } catch (e) {
      toast('Bible data missing — run "npm run setup-assets"', 'error');
      S.bible = { books: RefParser.BOOKS.map(name => ({ name, chapters: [[]] })) };
      LWDetect.setBible(S.bible);
    }
    const chosenVersion = S.settings.bibleVersion;
    LWDetect.setModelUrl(info.modelUrl);
    S.engines = { whisper: info.whisperPresent, vosk: info.modelPresent, deepgram: !!lw.deepgramStart };

    // data
    const [songs, themes, settings, sched, media] = await Promise.all([lw.load('songs'), lw.load('themes'), lw.load('settings'), lw.load('schedule-current'), lw.load('media')]);
    S.media = Array.isArray(media) ? media : [];
    S.settingsRaw = settings || {};
    S.settings = Object.assign({}, DEFAULT_SETTINGS, settings || {});
    S.settings.bibleVersion = chosenVersion;
    S.settings.detection = Object.assign({}, DEFAULT_SETTINGS.detection, (settings || {}).detection);
    S.settings.alert = Object.assign({}, LWRender.DEFAULT_ALERT, (settings || {}).alert);
    S.settings.follow = Object.assign({}, DEFAULT_SETTINGS.follow, (settings || {}).follow);
    S.settings.ai = Object.assign({}, DEFAULT_SETTINGS.ai, (settings || {}).ai);
    S.settings.panic = Object.assign({}, DEFAULT_SETTINGS.panic, (settings || {}).panic);
    S.settings.updates = Object.assign({}, DEFAULT_SETTINGS.updates, (settings || {}).updates);
    S.settings.outputs = Object.assign({}, DEFAULT_SETTINGS.outputs, (settings || {}).outputs);
    S.settings.outputs.roles = Object.assign({}, S.settings.outputs.roles);
    S.settings.outputs.stream = Object.assign({}, DEFAULT_SETTINGS.outputs.stream, S.settings.outputs.stream);
    S.settings.stage = Object.assign({}, DEFAULT_SETTINGS.stage, (settings || {}).stage);
    S.settings.remote = Object.assign({}, DEFAULT_SETTINGS.remote, (settings || {}).remote);
    if (!Array.isArray(S.settings.alertMessages)) S.settings.alertMessages = DEFAULT_SETTINGS.alertMessages.slice();
    // fall back to whichever engine is installed
    if (!S.engines[S.settings.detection.engine]) S.settings.detection.engine = S.engines.whisper ? 'whisper' : 'vosk';
    LWDetect.configure({ engine: S.settings.detection.engine, followUps: S.settings.detection.followUps, focused: S.settings.detection.focused });
    try { S.profiles = await lw.profileList(); } catch { S.profiles = []; }
    await applySpeakerProfile(S.settings.detection.speakerProfile);
    delete S.settings.windowBounds; delete S.settings.windowMaximized;  // owned by main process
    S.themes = (themes && themes.length ? themes : DEFAULT_THEMES).map(t => Object.assign({}, LWRender.DEFAULT_THEME, t));
    if (!themes) lw.save('themes', S.themes);
    // 1.9.13: songs and Bible verses use the stage display's font (Segoe UI, bold). Done once for the
    // saved themes and the lower third; a font chosen afterwards in a theme is kept.
    if (!S.settings.stageFontApplied) {
      S.themes.forEach(t => { t.fontFamily = 'Segoe UI'; t.fontWeight = 700; });
      S.settings.lowerThird = Object.assign({}, S.settings.lowerThird, { fontFamily: 'Segoe UI', fontWeight: 700 });
      S.settings.stageFontApplied = 1;
      lw.save('themes', S.themes); saveSettings();
    }
    // Scripture reference becomes bold and centred, and text auto-fits (enlarges short verses to fill
    // the screen). Applied once to saved themes; changeable afterwards in the theme editor.
    if (!S.settings.refStyleApplied) {
      S.themes.forEach(t => {
        t.refAlign = 'center';
        t.refBold = true;
        if (!t.refSize || t.refSize < 56) t.refSize = 56;
        if (t.autoFit === undefined) t.autoFit = true;
        if (!t.maxFontSize) t.maxFontSize = 220;
      });
      S.settings.refStyleApplied = 1;
      lw.save('themes', S.themes); saveSettings();
    }
    if (songs) S.songs = songs;
    else {
      S.songs = SAMPLE_SONGS.map(s => Object.assign({ id: uid(), themeId: null, created: Date.now() }, s));
      lw.save('songs', S.songs);
    }
    if (sched && Array.isArray(sched.items)) S.schedule = { name: sched.name || 'Untitled', path: sched.path || null, items: sched.items, dirty: !!sched.dirty };
    refreshSongItems();
    // scripture items: rebuilt from their references (API.Bible text is fetched again, or comes from the cache)
    S.schedule.items.forEach(it => { if (it.type === 'scripture' && it.ref && (isApiVersion(it.ref.version) || isApiVersion(themeFor(it).dualVersion))) ensureItem(it); });
    lw.onBiblesUsage(u => toast(`API.Bible: ${u.calls.toLocaleString()} of ${u.limit.toLocaleString()} calls used this month (over 80%). Saved verses are used where possible.`, 'error'));
    S.output.mode = S.settings.mode === 'lowerthird' ? 'lowerthird' : 'full';
    document.documentElement.style.setProperty('--res-h', (S.settings.resourcesHeight || 330) + 'px');


    // saveSettings writes settingsRaw+settings; keep window placement keys from main
    wire();
    const ctx = {
      settings: () => S.settings, saveSettings, toast, confirmBox, pushOutput,
      refreshPanes: () => { renderPreview(); renderLive(); },
      micDeviceId: () => S.settings.detection.deviceId, outputMode: () => S.output.mode,
      scheduleName: () => S.schedule.name && S.schedule.name !== 'Untitled' ? S.schedule.name : '',
      previewRef: (label) => {
        const r = RefParser.findReferences(String(label).replace(/\([^)]*\)\s*$/, ''), {})[0];
        if (!r) return toast('Not a Bible reference: ' + label, 'error');
        setPreview(makeScriptureItem(r)); toast('In Preview: ' + r.label, 'ok');
      }
    };
    Object.assign(ctx, {
      S, uid, esc, modal, setPreview, goLive, goLiveFromPreview, previewGoto, addToSchedule, stepLive, toggleBlack, toggleClear, setProjector,
      renderLive, renderSchedule, renderSongs, renderMedia, saveSongs, saveMedia, pushStage, stageState,
      themeOptions, makeCustomItem, isModalOpen: () => modalOpen > 0, songEditor, mediaAdded,
      saveThemes, renderThemes, themeEditor,
      makeScriptureItem, makeSongItem, setBibleVersion, refreshBibleList, bibleManager, ensureItem, refreshScriptureItems, settingsDialog, renderPreview
    });
    window.LWApp = ctx;      // for the test scripts (LW_SCRIPT)
    await LWRecording.init(ctx);
    await LWStreaming.init(ctx);
    await LWArchive.init(ctx);
    await LWOutputs.init(ctx);
    if (window.LWBrowser) LWBrowser.init(ctx);
    LWTimers.init(ctx);
    LWImport.init(ctx);
    await LWBackgrounds.init(ctx);
    // a picture or video that can't be loaded on an output: say so once; the output keeps running
    const mediaErrors = new Map();
    lw.onMediaError((info) => {
      const k = info.url + '|' + info.output;
      if (Date.now() - (mediaErrors.get(k) || 0) < 30000) return;
      mediaErrors.set(k, Date.now());
      const m = S.media.find(x => x.url === info.url);
      const name = (m && m.name) || info.name || decodeURIComponent(String(info.url || '').split('/').pop());
      const what = info.where === 'background' ? `The theme background “${name}”` : `“${name}”`;
      toast(`${what} can't be ${info.kind === 'video' ? 'played' : 'shown'} on the ${info.output === 'stream' ? 'stream output' : 'projector'}${info.kind === 'video' ? ' (missing file or unsupported format, e.g. a ProRes .mov: convert it to MP4/H.264)' : ''}. The output keeps running.`, 'error');
    });
    lw.onUpdateStatus(onUpdateStatus);
    $$('#seg-mode button').forEach(b => b.classList.toggle('active', b.dataset.mode === S.output.mode));
    renderSchedule(); renderSongs(); renderVerses(); renderThemes(); renderMedia();
    renderPreview(); renderLive(); renderQueue();
    await refreshDisplays();
    refreshMics();
    await restoreSession();
    setInterval(autosaveSession, 3000);
    $$('#sel-engine option').forEach(o => { o.disabled = !S.engines[o.value]; });
    if (!S.engines.whisper && !S.engines.vosk) setDetectStatus({ state: 'error', message: 'No speech engine installed — run "npm run setup-assets"' });
  }

  // ============================================================ crash recovery
  // Every few seconds the live and preview items and the output state are saved. After a crash
  // or power cut, ScriptureFlow comes back on the same schedule and the same slide, with the output on.
  let lastSession = '';
  function autosaveSession() {
    const live = { item: S.live.item, index: S.live.index };
    const snap = {
      live, preview: { item: S.preview.item, index: S.preview.index },
      output: { black: S.output.black, clear: S.output.clear }, projectorOpen: !!S.projectorOpen,
      selectedScheduleId: S.selectedScheduleId || null, schedulePath: S.schedule.path || null
    };
    const json = JSON.stringify(snap);
    if (json === lastSession) return;
    lastSession = json;
    lw.sessionSave(snap);
  }

  async function restoreSession() {
    let r;
    try { r = await lw.sessionLoad(); } catch { return; }
    const s = r && r.session;
    if (!s || !s.savedAt || Date.now() - s.savedAt > 18 * 3600 * 1000) return;   // only the same day's service
    if (s.preview && s.preview.item && s.preview.item.slides) { S.preview.item = s.preview.item; S.preview.index = s.preview.index || 0; }
    if (s.live && s.live.item && s.live.item.slides) {
      S.live.item = s.live.item;
      S.live.index = Math.max(0, Math.min(s.live.index || 0, s.live.item.slides.length - 1));
    }
    if (s.selectedScheduleId) S.selectedScheduleId = s.selectedScheduleId;
    if (r.crashed) {
      S.output.black = !!(s.output && s.output.black); S.output.clear = !!(s.output && s.output.clear);
    }
    renderPreview(); renderLive(); renderSchedule();
    if (r.crashed) {
      if (s.projectorOpen && !S.projectorOpen) await setProjector(true);
      const where = S.live.item ? ` on “${S.live.item.title}”, slide ${S.live.index + 1}` : '';
      toast(`ScriptureFlow closed unexpectedly and has been restored${where}.`, 'ok');
    }
  }

  // ============================================================ updates
  function onUpdateStatus(u) {
    S.update = u;
    if (u.state === 'downloaded') {
      toast(`ScriptureFlow ${u.available} is ready. It will install when you close ScriptureFlow${u.sundayBlocked ? ' (after Sunday)' : ''}.`, 'ok');
    }
    const el = $('#upd-status');
    if (el) el.textContent = updateText(u);
  }

  function updateText(u) {
    if (!u) return '';
    if (!u.packaged) return 'Updates work only in the installed app.';
    return ({
      idle: 'Ready', checking: 'Checking…', current: `Up to date (${u.version})`,
      available: `Version ${u.available} found${u.sundayBlocked ? ': it will download after Sunday' : ''}`,
      downloading: `Downloading ${u.available}: ${u.progress} %`,
      downloaded: `Version ${u.available} will install when ScriptureFlow closes${u.sundayBlocked ? ' (not on Sunday)' : ''}`,
      sunday: 'No updates on Sundays', error: 'Update check failed: ' + (u.error || '')
    })[u.state] || u.state;
  }

  window.LWReady = init().catch(e => { console.error(e); toast('Startup error: ' + e.message, 'error'); });
})();
