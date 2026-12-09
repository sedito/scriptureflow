/* ScriptureFlow Browser tab: quick web searches for song lyrics, pictures and videos.
 * The page runs in a locked-down <webview> (see src/main/browser.js). Pictures and videos are added
 * to the Media library from its right-click menu; selected lyrics become a new song. */
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  let app = null, view = null, ready = false, started = false, kind = 'web';

  const SEARCH = {
    web: (q) => 'https://www.google.com/search?q=' + encodeURIComponent(q),
    lyrics: (q) => 'https://www.google.com/search?q=' + encodeURIComponent(q + ' lyrics'),
    images: (q) => 'https://www.google.com/search?tbm=isch&q=' + encodeURIComponent(q),
    youtube: (q) => 'https://www.youtube.com/results?search_query=' + encodeURIComponent(q),
    unsplash: (q) => 'https://unsplash.com/s/photos/' + encodeURIComponent(q.trim().replace(/\s+/g, '-')),
    pexels: (q) => 'https://www.pexels.com/search/videos/' + encodeURIComponent(q.trim()) + '/'
  };

  function status(msg, err) {
    const el = $('#br-status');
    el.textContent = msg || '';
    el.classList.toggle('err', !!err);
  }

  // "example.org", "https://…" -> that address; anything else -> a search of the chosen kind
  function target(text, k) {
    const t = text.trim();
    if (!t) return null;
    if (/^https?:\/\//i.test(t)) return t;
    if (!/\s/.test(t) && /^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(t)) return 'https://' + t;
    return SEARCH[k || kind](t);
  }

  function open(url) {
    if (!url) return;
    $('#br-start').hidden = true;
    started = true;
    if (ready) view.loadURL(url).catch(() => {}); else view.src = url;
  }

  function go(k) {
    if (k) {
      kind = k;
      document.querySelectorAll('#br-quick button[data-s]').forEach(b => b.classList.toggle('on', b.dataset.s === kind));
    }
    const q = $('#br-q').value;
    if (!q.trim()) { $('#br-q').focus(); return status('Type what to look for first'); }
    status('');
    open(target(q, k));
  }

  // lyrics from a web page: tidy line breaks, keep blank lines between verses
  function tidyLyrics(text) {
    return String(text || '').replace(/\r/g, '').split('\n').map(l => l.replace(/\s+/g, ' ').trim()).join('\n')
      .replace(/\n{3,}/g, '\n\n').trim();
  }
  function songTitle(pageTitle, lyrics) {
    let t = String(pageTitle || '').replace(/\s*[|–—-]\s*(lyrics?|youtube|google search|songlyrics|genius|azlyrics|musixmatch).*$/i, '')
      .replace(/\s*lyrics\s*$/i, '').trim();
    if (!t || /google|search/i.test(t)) t = (lyrics.split('\n')[0] || '').slice(0, 60);
    return t;
  }
  function newSong(text, pageTitle) {
    const lyrics = tidyLyrics(text);
    if (!lyrics) return app.toast('Select the lyrics on the page first');
    app.songEditor(null, { title: songTitle(pageTitle, lyrics), lyrics });
  }

  function onTab(active) {
    if (active && !started) setTimeout(() => $('#br-q').focus(), 50);
  }

  function init(ctx) {
    app = ctx;
    view = $('#br-view');
    view.addEventListener('dom-ready', () => { ready = true; });
    view.addEventListener('did-navigate', (e) => { if (e.url && e.url !== 'about:blank') $('#br-q').value = e.url; });
    view.addEventListener('did-start-loading', () => status('Loading…'));
    view.addEventListener('did-stop-loading', () => { if ($('#br-status').textContent === 'Loading…') status(''); });
    view.addEventListener('did-fail-load', (e) => { if (e.errorCode !== -3 && e.isMainFrame) status('Could not open the page: ' + (e.errorDescription || e.errorCode) + '. Is the internet connected?', true); });
    $('#br-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
    $('#br-q').addEventListener('focus', () => $('#br-q').select());
    $('#br-go').onclick = () => go();
    $('#br-quick').addEventListener('click', (e) => { const b = e.target.closest('button[data-s]'); if (b) go(b.dataset.s); });
    $('#br-back').onclick = () => { if (ready && view.canGoBack()) view.goBack(); };
    $('#br-fwd').onclick = () => { if (ready && view.canGoForward()) view.goForward(); };
    $('#br-reload').onclick = () => { if (ready && started) view.reload(); };
    $('#br-song').onclick = async () => {
      if (!ready || !started) return app.toast('Search for the song first, then select its lyrics');
      let text = '';
      try { text = await view.executeJavaScript('String(window.getSelection ? window.getSelection().toString() : "")'); } catch { /* page refused */ }
      newSong(typeof text === 'string' ? text.slice(0, 20000) : '', view.getTitle());
    };
    document.querySelectorAll('#br-quick button[data-s]').forEach(b => b.classList.toggle('on', b.dataset.s === kind));
    window.lw.onBrowserSong((s) => newSong(s && s.text, s && s.title));
    window.lw.onBrowserMedia((m) => { status(''); app.mediaAdded(m); });
    window.lw.onBrowserStatus((s) => status(s.error || s.text, !!s.error));
  }

  window.LWBrowser = { init, onTab, target, tidyLyrics, songTitle };
})();
