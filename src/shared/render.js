/*
 * ScriptureFlow slide renderer. Draws a slide on a virtual 1920x1080 stage scaled to fit its host.
 * Used by the projector output, the Preview/Live slide thumbnails and theme thumbnails so that
 * every view shows exactly the same layout.
 *
 * A slide is text ({text} / {verses}), media ({media: {kind:'image'|'video'|'camera', ...}}) or a
 * countdown ({countdown: {endAt, label, zeroText}}). Alerts crawl across the stage on top of
 * whatever is showing; state.overlay puts a small countdown in a corner over any slide.
 */
(function (root) {
  'use strict';
  const W = 1920, H = 1080;

  const DEFAULT_THEME = {
    id: 'default', name: 'Default',
    bgType: 'gradient', bgColor: '#0f1b3d', bgColor2: '#2a0f3d', bgUrl: '', bgDim: 0.35, bgDevice: '', bgDeviceLabel: '', bgSpeed: 1, bgBlur: 0, bgPoster: '',
    fontFamily: 'Segoe UI', fontSize: 88, maxFontSize: 220, autoFit: true, fontWeight: 700, italic: false, uppercase: false,
    color: '#ffffff', align: 'center', valign: 'middle', lineHeight: 1.25, padding: 110,
    shadow: true, outline: false, outlineColor: '#000000',
    refSize: 56, refColor: '#ffd666', refAlign: 'center', refBold: true, verseNumbers: true,
    dualVersion: '', dualLayout: 'side'     // a second Bible version beside or under the first
  };

  const DEFAULT_LOWER_THIRD = {
    chroma: '#00b140', barColor: '#101010', barOpacity: 1, textColor: '#ffffff',
    fontFamily: 'Segoe UI', fontSize: 54, fontWeight: 700, refColor: '#ffd666', refSize: 36,
    align: 'center', maxHeightPct: 34, marginX: 120, marginBottom: 70, showBar: true,
    background: 'chroma', cameraId: '', cameraLabel: ''     // background: 'chroma' (key colour) | 'camera'
  };

  const DEFAULT_ALERT = {
    position: 'bottom', speed: 180, repeat: 2, fontSize: 56,
    color: '#ffffff', bg: '#b3141b', bgOpacity: 0.92
  };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function versesHtml(verses, showVerseNumbers) {
    return verses.map(v => (showVerseNumbers ? `<sup class="lw-vn">${esc(v.n)}</sup>` : '') + esc(v.text)).join(' ');
  }

  // layout: 'side' | 'stack' (a theme's choice when a second Bible version is shown)
  function slideHtml(slide, showVerseNumbers, layout) {
    if (!slide) return '';
    if (Array.isArray(slide.verses2) && slide.verses2.length && Array.isArray(slide.verses) && slide.verses.length) {
      const cls = layout === 'stack' ? 'stack' : 'side';
      return `<div class="lw-dual ${cls}"><div class="lw-col">${versesHtml(slide.verses, showVerseNumbers)}</div>` +
        `<div class="lw-col lw-col2">${versesHtml(slide.verses2, showVerseNumbers)}</div></div>`;
    }
    if (Array.isArray(slide.verses) && slide.verses.length) {
      return slide.verses.map(v => (showVerseNumbers ? `<sup class="lw-vn">${esc(v.n)}</sup>` : '') + esc(v.text)).join(' ');
    }
    return esc(slide.text || '');
  }

  // 1:05:09 / 4:59 / 0:07 (rounded up, so it shows 0:00 only at the end)
  function fmtCountdown(ms) {
    const t = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, sec = t % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(sec).padStart(2, '0');
  }

  function hexToRgba(hex, a) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return hex;
    const n = parseInt(m[1], 16);
    return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`;
  }

  // ------------------------------------------------------------------ cameras
  // One MediaStream per device, shared by every stage in this window.
  const camPool = new Map();

  function openCamera(deviceId, label) {
    const ask = (id) => navigator.mediaDevices.getUserMedia({
      audio: false,
      video: Object.assign({ width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
        id ? { deviceId: { exact: id } } : {})
    });
    return ask(deviceId).catch(async (err) => {
      // device ids can change (e.g. a capture card moved to another USB port): retry by name
      if (!label) throw err;
      const devs = await navigator.mediaDevices.enumerateDevices();
      const d = devs.find(x => x.kind === 'videoinput' && x.label === label);
      if (!d || d.deviceId === deviceId) throw err;
      return ask(d.deviceId);
    });
  }

  function acquireCamera(deviceId, label) {
    const key = deviceId || '';
    let e = camPool.get(key);
    if (!e) {
      e = { count: 0, stream: null };
      e.promise = openCamera(key, label).then(s => {
        e.stream = s;
        if (camPool.get(key) !== e) s.getTracks().forEach(t => t.stop());   // released meanwhile
        return s;
      }, err => { if (camPool.get(key) === e) camPool.delete(key); throw err; });
      camPool.set(key, e);
    }
    e.count++;
    return e.promise;
  }

  function releaseCamera(deviceId) {
    const key = deviceId || '';
    const e = camPool.get(key);
    if (!e) return;
    if (--e.count <= 0) {
      camPool.delete(key);
      if (e.stream) e.stream.getTracks().forEach(t => t.stop());
    }
  }

  async function listCameras() {
    let devs = await navigator.mediaDevices.enumerateDevices();
    let cams = devs.filter(d => d.kind === 'videoinput');
    if (cams.length && !cams[0].label) {
      // labels are only visible after camera permission has been used once
      try { await acquireCamera('', ''); releaseCamera(''); } catch { /* no camera / busy */ }
      devs = await navigator.mediaDevices.enumerateDevices();
      cams = devs.filter(d => d.kind === 'videoinput');
    }
    return cams.map((d, i) => ({ id: d.deviceId, label: d.label || `Camera ${i + 1}` }));
  }

  // A <video> showing a camera; returns {el, release}.
  function cameraVideo(deviceId, label, fit) {
    const v = document.createElement('video');
    v.muted = true; v.autoplay = true; v.playsInline = true;
    v.style.objectFit = fit || 'cover';
    let released = false;
    acquireCamera(deviceId, label).then(s => {
      if (released) return;
      v.srcObject = s; v.play().catch(() => {});
    }, err => {
      if (released) return;
      const msg = document.createElement('div');
      msg.className = 'lw-msg';
      msg.textContent = 'Camera unavailable' + (label ? ': ' + label : '') + (err && err.name ? ` (${err.name})` : '');
      if (v.parentNode) v.parentNode.appendChild(msg);
    });
    return {
      el: v,
      release: () => { if (released) return; released = true; v.srcObject = null; releaseCamera(deviceId); }
    };
  }

  // ------------------------------------------------------------------ alerts
  function alertMetrics(a) {
    const fs = a.fontSize || DEFAULT_ALERT.fontSize;
    return { fs, h: Math.round(fs * 1.75) };
  }

  function styleAlertText(el, a) {
    const { fs, h } = alertMetrics(a);
    Object.assign(el.style, {
      fontFamily: '"Segoe UI", sans-serif', fontWeight: 600, fontSize: fs + 'px',
      lineHeight: h + 'px', color: a.color || '#fff', whiteSpace: 'nowrap', paddingRight: '0px'
    });
  }

  // Total running time of an alert in ms (Infinity when it repeats until stopped).
  function alertDuration(a) {
    if (!a || !(a.repeat > 0)) return Infinity;
    const span = document.createElement('span');
    styleAlertText(span, a);
    Object.assign(span.style, { position: 'absolute', left: '-99999px', top: '0', visibility: 'hidden' });
    span.textContent = a.text;
    document.body.appendChild(span);
    const tw = span.offsetWidth;
    span.remove();
    return (W + tw) / (a.speed || DEFAULT_ALERT.speed) * 1000 * a.repeat;
  }

  // Inject the stage stylesheet once per document.
  function ensureStyles() {
    if (document.getElementById('lw-render-css')) return;
    const css = `
      .lw-host{position:relative;overflow:hidden;background:#000;}
      .lw-stage{position:absolute;left:0;top:0;width:${W}px;height:${H}px;transform-origin:0 0;overflow:hidden;background:#000;}
      .lw-layer{position:absolute;inset:0;}
      .lw-bg{background-size:cover;background-position:center;}
      .lw-bg video{width:100%;height:100%;object-fit:cover;display:block;}
      .lw-loop{position:absolute;inset:0;z-index:0;isolation:isolate;}   /* its two videos swap z-index: keep that inside the background */
      .lw-loop video{position:absolute;inset:0;}
      .lw-media{display:none;background:#000;}
      .lw-media img,.lw-media video{width:100%;height:100%;display:block;}
      .lw-msg{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#bbb;font:600 64px "Segoe UI",sans-serif;text-align:center;padding:80px;}
      .lw-full{display:flex;flex-direction:column;}
      .lw-dual{display:flex;white-space:normal;}
      .lw-dual.side{flex-direction:row;gap:70px;}
      .lw-dual.side .lw-col{flex:1 1 0;min-width:0;}
      .lw-dual.stack{flex-direction:column;gap:.55em;}
      .lw-dual .lw-col2{opacity:.93;}
      .lw-credit{position:absolute;left:60px;right:60px;bottom:12px;font:500 20px/1.25 "Segoe UI",sans-serif;color:rgba(255,255,255,.78);text-shadow:0 2px 6px rgba(0,0,0,.9);text-align:center;max-height:2.5em;overflow:hidden;display:none;}
      .lw-ltcredit{margin-top:6px;font:500 16px/1.25 "Segoe UI",sans-serif;opacity:.75;max-height:2.5em;overflow:hidden;display:none;}
      .lw-note{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);padding:24px 48px;border-radius:18px;background:rgba(190,30,40,.88);color:#fff;font:700 64px "Segoe UI",sans-serif;display:none;white-space:nowrap;}
      .lw-textwrap{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;overflow:hidden;}
      .lw-text{white-space:pre-line;word-wrap:break-word;overflow-wrap:break-word;}
      .lw-vn{font-size:.55em;vertical-align:super;line-height:0;margin-right:.15em;opacity:.85;}
      .lw-ref{flex:none;margin-top:24px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      .lw-fade{transition:opacity .22s ease;}
      .lw-black{background:#000;opacity:0;pointer-events:none;transition:opacity .35s ease;}
      .lw-panic{background:#000;display:none;align-items:center;justify-content:center;}
      .lw-logo{background:#000;display:none;align-items:center;justify-content:center;}
      .lw-logo img{max-width:60%;max-height:60%;object-fit:contain;}
      .lw-panic img{max-width:60%;max-height:60%;object-fit:contain;}
      .lw-lt{display:flex;flex-direction:column;justify-content:flex-end;}
      .lw-ltbar{display:flex;flex-direction:column;padding:26px 48px;border-radius:6px;overflow:hidden;}
      .lw-lttext{white-space:pre-line;}
      .lw-ltref{margin-top:10px;}
      .lw-alert{position:absolute;left:0;width:${W}px;overflow:hidden;display:none;pointer-events:none;}
      .lw-alert-text{position:absolute;left:0;top:0;will-change:transform;}
      .lw-cd-label{font-size:.2em;line-height:1.2;margin-bottom:.08em;}
      .lw-cd-time{font-variant-numeric:tabular-nums;line-height:1;white-space:nowrap;}
      .lw-ovtimer{position:absolute;right:60px;bottom:50px;display:none;padding:14px 30px;border-radius:14px;background:rgba(0,0,0,.6);color:#fff;font:700 72px "Segoe UI",sans-serif;text-align:center;font-variant-numeric:tabular-nums;}
      .lw-ovtimer small{display:block;font-size:30px;font-weight:600;opacity:.85;}
      .lw-sermon{position:absolute;display:none;color:#fff;font-family:"Segoe UI",sans-serif;font-weight:700;font-variant-numeric:tabular-nums;text-align:center;pointer-events:none;}
      .lw-sermon.corner{right:50px;top:40px;padding:8px 30px;border-radius:14px;background:rgba(0,0,0,.7);font-size:96px;line-height:1.1;}
      .lw-sermon.full{left:0;top:0;width:${W}px;height:${H}px;background:#000;font-size:440px;line-height:1;align-items:center;justify-content:center;}
      .lw-sermon.warn{color:#f5a524;}
      .lw-sermon.over{color:#ff4d52;}
      .lw-sermon.paused span{opacity:.6;}
    `;
    const style = document.createElement('style');
    style.id = 'lw-render-css';
    style.textContent = css;
    document.head.appendChild(style);
  }

  // A motion background that loops without a visible seam: two copies of the video take turns,
  // the next one starting from the beginning and fading in over the last moments of the other.
  // Very short clips use the browser's own loop. Paused while nothing of it can be seen.
  class LoopVideo {
    constructor(url, opts) {
      this.opts = Object.assign({ rate: 1, fade: 0.8, onError: null }, opts || {});
      this.el = document.createElement('div');
      this.el.className = 'lw-loop';
      this.v = [0, 1].map((i) => {
        const v = document.createElement('video');
        v.muted = true; v.playsInline = true; v.preload = 'auto'; v.disablePictureInPicture = true;
        v.src = url;
        v.style.opacity = i ? '0' : '1';
        v.onerror = () => { if (!this.dead && this.opts.onError) this.opts.onError(v); };
        v.addEventListener('ended', () => { if (v === this.v[this.cur]) this.check(); });
        this.el.appendChild(v);
        return v;
      });
      this.cur = 0; this.switching = false; this.paused = false; this.dead = false;
      this.v[0].addEventListener('loadedmetadata', () => {
        // a clip shorter than three fades loops by itself
        if (this.v[0].duration < this.opts.fade * 3) { this.native = true; this.v[0].loop = true; this.v[1].removeAttribute('src'); this.v[1].load(); }
      }, { once: true });
      this.setRate(this.opts.rate);
      this.v[0].play().catch(() => {});
      this.watch();
    }
    watch() {
      if (this.dead) return;
      const a = this.v[this.cur];
      const next = () => this.watch();
      // check on every decoded frame (or a few times a second if that isn't available)
      if (a.requestVideoFrameCallback) a.requestVideoFrameCallback(() => { this.check(); next(); });
      else setTimeout(() => { this.check(); next(); }, 100);
    }
    check() {
      if (this.dead || this.native || this.switching || this.paused) return;
      const a = this.v[this.cur], b = this.v[1 - this.cur];
      if (!a.duration || !isFinite(a.duration)) return;
      const fade = this.opts.fade;
      if (a.currentTime < a.duration - fade * a.playbackRate) return;
      this.switching = true;
      b.currentTime = 0;
      b.playbackRate = this.rate;
      b.style.transition = 'none'; b.style.opacity = '0'; b.style.zIndex = '2'; a.style.zIndex = '1';
      b.play().catch(() => {});
      void b.offsetWidth;
      b.style.transition = `opacity ${fade}s linear`;
      b.style.opacity = '1';
      clearTimeout(this._t);
      this._t = setTimeout(() => {
        if (this.dead) return;
        a.pause(); a.style.transition = 'none'; a.style.opacity = '0';
        try { a.currentTime = 0; } catch { /* not ready */ }
        this.cur = 1 - this.cur; this.switching = false;
        this.watch();
      }, fade * 1000 + 60);
    }
    setRate(r) {
      this.rate = Math.max(0.25, Math.min(2, +r || 1));
      for (const v of this.v) v.playbackRate = this.rate;
    }
    setPaused(p) {
      p = !!p;
      if (p === this.paused || this.dead) return;
      this.paused = p;
      const a = this.v[this.cur], b = this.v[1 - this.cur];
      if (p) { a.pause(); if (this.switching) b.pause(); }
      else { a.play().catch(() => {}); if (this.switching) b.play().catch(() => {}); }
    }
    destroy() {
      this.dead = true;
      clearTimeout(this._t);
      for (const v of this.v) { v.onerror = null; v.pause(); v.removeAttribute('src'); v.load(); }
      this.el.remove();
    }
  }

  class Stage {
    // opts: transitions, playVideo (theme video backgrounds), playMedia (video slides),
    //       audio (video slides play sound), liveCamera (show camera feeds; else a placeholder)
    constructor(host, opts) {
      ensureStyles();
      // onMediaError({kind, url, name, message}): a picture or video could not be loaded or played.
      // The stage shows black there (errorText: or a short message) and keeps running.
      this.opts = Object.assign({ transitions: false, playVideo: true, audio: false, liveCamera: true, errorText: true }, opts || {});
      if (this.opts.playMedia === undefined) this.opts.playMedia = this.opts.playVideo;
      this.host = host;
      host.classList.add('lw-host');
      host.innerHTML = `
        <div class="lw-stage">
          <div class="lw-layer lw-bg"></div>
          <div class="lw-layer lw-dim"></div>
          <div class="lw-layer lw-media"></div>
          <div class="lw-layer lw-full ${this.opts.transitions ? 'lw-fade' : ''}">
            <div class="lw-textwrap"><div class="lw-text"></div></div>
            <div class="lw-ref"></div>
            <div class="lw-credit"></div>
          </div>
          <div class="lw-layer lw-lt ${this.opts.transitions ? 'lw-fade' : ''}">
            <div class="lw-ltbar"><div class="lw-lttext"></div><div class="lw-ltref"></div><div class="lw-ltcredit"></div></div>
          </div>
          <div class="lw-note"></div>
          <div class="lw-ovtimer"></div>
          <div class="lw-sermon"></div>
          <div class="lw-alert"><div class="lw-alert-text"></div></div>
          <div class="lw-layer lw-black"></div>
          <div class="lw-layer lw-logo"></div>
          <div class="lw-layer lw-panic"></div>
        </div>`;
      const q = s => host.querySelector(s);
      this.el = {
        stage: q('.lw-stage'), bg: q('.lw-bg'), dim: q('.lw-dim'), media: q('.lw-media'), full: q('.lw-full'),
        wrap: q('.lw-textwrap'), text: q('.lw-text'), ref: q('.lw-ref'),
        lt: q('.lw-lt'), bar: q('.lw-ltbar'), lttext: q('.lw-lttext'), ltref: q('.lw-ltref'),
        credit: q('.lw-credit'), ltcredit: q('.lw-ltcredit'), note: q('.lw-note'),
        alert: q('.lw-alert'), alertText: q('.lw-alert-text'), ovtimer: q('.lw-ovtimer'), sermon: q('.lw-sermon'),
        black: q('.lw-black'), logo: q('.lw-logo'), panic: q('.lw-panic')
      };
      this.state = null;
      this.contentKey = null;
      this.bgKey = null;
      this.mediaKey = null;
      this.alertKey = null;
      this.ro = new ResizeObserver(() => { this.resize(); this.fit(); });
      this.ro.observe(host);
      this.resize();
    }

    resize() {
      const w = this.host.clientWidth, h = this.host.clientHeight;
      if (!w || !h) return;
      const s = Math.min(w / W, h / H);
      const ox = (w - W * s) / 2, oy = (h - H * s) / 2;
      this.el.stage.style.transform = `translate(${ox}px,${oy}px) scale(${s})`;
    }

    destroy() {
      this.ro.disconnect();
      clearInterval(this._tick);
      this.clearBg();
      this.clearMedia();
      if (this.alertAnim) this.alertAnim.cancel();
      this.host.innerHTML = '';
    }

    // state: {slide, theme, mode:'full'|'lowerthird', black, clear, lowerThird, mediaCtl, alert}
    update(state) {
      state = state || {};
      const theme = Object.assign({}, DEFAULT_THEME, state.theme || {});
      const lt = Object.assign({}, DEFAULT_LOWER_THIRD, state.lowerThird || {});
      const mode = state.mode === 'lowerthird' ? 'lowerthird' : 'full';
      const slide = state.clear ? null : state.slide;
      const media = slide && slide.media ? slide.media : null;
      const textSlide = media ? null : slide;
      this.state = { theme, lt, mode, slide, black: !!state.black };

      this.applyPanic(state.panic);
      this.applyBackground(theme, lt, mode);
      if (this._loop) this._loop.setPaused(!!state.panic || (mode === 'full' && (!!state.black || !!media)));
      this.el.black.style.opacity = state.black && mode === 'full' ? '1' : '0';
      // the Logo button: the church logo instead of plain black (full screen outputs)
      this.applyLogo(state.black && mode === 'full' ? state.logo : '');
      // In lower-third mode, "black" means show nothing over the chroma key.
      const hideLt = state.black && mode === 'lowerthird';

      this.applyMedia(media, state.mediaCtl || {}, hideLt);
      this.applyOverlay(state.black || state.clear ? null : state.overlay);
      // the preacher's sermon timer (Stage tab): stays on Clear, hidden by Black and Panic
      this.applySermon(state.black || state.panic ? null : state.sermonTimer);
      const alert = state.alert && state.alert.text ? state.alert : null;
      this.applyAlert(alert, !!state.black);
      // keep a bottom crawl from covering the lower-third bar
      const ltLift = alert && alert.position !== 'top' && !state.black ? alertMetrics(alert).h : 0;

      // e.g. "Needs internet" on an API.Bible passage not fetched yet: operator screens only
      const note = this.opts.operator && textSlide && textSlide.note ? textSlide.note : '';
      this.el.note.textContent = note;
      this.el.note.style.display = note ? 'block' : 'none';

      const key = JSON.stringify([textSlide, mode, theme, lt, hideLt, ltLift]);
      if (key === this.contentKey) return;
      const textChanged = this.contentKey !== null;
      this.contentKey = key;

      const apply = () => {
        this.el.full.style.display = mode === 'full' ? 'flex' : 'none';
        this.el.lt.style.display = mode === 'lowerthird' ? 'flex' : 'none';
        if (mode === 'full') this.applyFull(theme, textSlide);
        else this.applyLowerThird(theme, lt, hideLt ? null : textSlide, ltLift);
        this.fit();
      };

      if (this.opts.transitions && textChanged) {
        const layer = mode === 'full' ? this.el.full : this.el.lt;
        clearTimeout(this._fadeTimer);
        layer.style.opacity = '0';
        this._fadeTimer = setTimeout(() => { apply(); layer.style.opacity = '1'; }, 180);
      } else {
        apply();
        this.el.full.style.opacity = '1';
        this.el.lt.style.opacity = '1';
      }
    }

    // ------------------------------------------------------------------ countdowns
    // Elements with data-end show the time left to that moment and are refreshed four times a second.
    countdownHtml(cd) {
      const label = cd.label ? `<div class="lw-cd-label">${esc(cd.label)}</div>` : '';
      // not live (a thumbnail): a fixed preview such as "5:00" or "10:30"
      if (!cd.endAt) return label + `<div class="lw-cd-time">${esc(cd.preview || '0:00')}</div>`;
      return label + `<div class="lw-cd-time" data-end="${+cd.endAt}" data-zero="${esc(cd.zeroText || '0:00')}">${esc(fmtCountdown(cd.endAt - Date.now()))}</div>`;
    }

    applyOverlay(ov) {
      const el = this.el.ovtimer;
      const key = ov && ov.endAt ? ov.endAt + '|' + (ov.label || '') : '';
      if (key !== this.ovKey) {
        this.ovKey = key;
        el.innerHTML = ov && ov.endAt ? (ov.label ? `<small>${esc(ov.label)}</small>` : '') +
          `<span data-end="${+ov.endAt}" data-zero="${esc(ov.zeroText || '0:00')}">${esc(fmtCountdown(ov.endAt - Date.now()))}</span>` : '';
      }
      el.style.display = key ? 'block' : 'none';
      this.ensureTick();
    }

    // Sermon timer: {mode:'corner'|'full', running, endsAt, remaining (s), warn (s)}. Counts down,
    // turns amber at the warning time and red, counting up with a +, once the time is over.
    applySermon(t) {
      const el = this.el.sermon;
      const key = t ? [t.mode, t.running, t.endsAt, t.remaining, t.warn].join('|') : '';
      if (key === this.sermonKey) return;
      this.sermonKey = key;
      if (!t) { el.style.display = 'none'; el.innerHTML = ''; el.removeAttribute('data-sermon-end'); this.ensureTick(); return; }
      el.style.display = t.mode === 'full' ? 'flex' : 'block';
      if (!el.firstChild) el.innerHTML = '<span></span>';
      el.dataset.warn = +t.warn || 0;
      el.classList.toggle('full', t.mode === 'full');
      el.classList.toggle('corner', t.mode !== 'full');
      el.classList.toggle('paused', !t.running);
      if (t.running) el.dataset.sermonEnd = +t.endsAt; else el.removeAttribute('data-sermon-end');
      this.paintSermon(el, t.running ? (+t.endsAt - Date.now()) / 1000 : +t.remaining);
      this.ensureTick();
    }

    paintSermon(el, left) {
      const txt = left >= 0 ? fmtCountdown(left * 1000) : '+' + fmtCountdown(-left * 1000);
      const span = el.firstChild || el;
      if (span.textContent !== txt) span.textContent = txt;
      el.classList.toggle('over', left < 0);
      el.classList.toggle('warn', left >= 0 && left <= +el.dataset.warn);
    }

    ensureTick() {
      const any = !!this.host.querySelector('[data-end], [data-sermon-end]');
      if (any && !this._tick) this._tick = setInterval(() => this.tick(), 250);
      if (!any && this._tick) { clearInterval(this._tick); this._tick = null; }
    }

    tick() {
      const now = Date.now();
      let refit = false;
      for (const el of this.host.querySelectorAll('[data-end]')) {
        const left = +el.dataset.end - now;
        const txt = left > 0 ? fmtCountdown(left) : el.dataset.zero;
        if (el.textContent !== txt) {
          if (el.textContent.length !== txt.length) refit = true;
          el.textContent = txt;
        }
      }
      for (const el of this.host.querySelectorAll('[data-sermon-end]')) this.paintSermon(el, (+el.dataset.sermonEnd - now) / 1000);
      if (refit) this.fit();
    }

    // A picture or video failed: report it once, show black (or a message on thumbnails).
    mediaError(where, info, el) {
      const key = where + '|' + info.url;
      if (this._lastError === key) return;
      this._lastError = key;
      if (el) el.style.visibility = 'hidden';
      if (this.opts.errorText && where === 'media') {
        const msg = document.createElement('div');
        msg.className = 'lw-msg';
        msg.textContent = '⚠ ' + (info.kind === 'video' ? 'This video can\'t be played' : 'This picture can\'t be shown');
        this.el.media.appendChild(msg);
      }
      if (this.opts.onMediaError) { try { this.opts.onMediaError(Object.assign({ where }, info)); } catch { /* ignore */ } }
    }

    // Panic: everything is covered at once (no fade) by black or the church logo.
    applyLogo(url) {
      url = url || '';
      if (url === this.logoKey) return;
      this.logoKey = url;
      const el = this.el.logo;
      el.innerHTML = '';
      el.style.display = url ? 'flex' : 'none';
      if (url) { const img = document.createElement('img'); img.src = url; img.draggable = false; el.appendChild(img); }
    }

    applyPanic(p) {
      const el = this.el.panic;
      const key = p ? (p.mode === 'logo' && p.logoUrl ? 'logo:' + p.logoUrl : 'black') : '';
      if (key === this.panicKey) return;
      this.panicKey = key;
      el.innerHTML = '';
      el.style.display = p ? 'flex' : 'none';
      if (p && p.mode === 'logo' && p.logoUrl) {
        const img = document.createElement('img');
        img.src = p.logoUrl; img.draggable = false;
        el.appendChild(img);
      }
    }

    clearBg() {
      const bg = this.el.bg;
      if (this._loop) { this._loop.destroy(); this._loop = null; }
      const oldVideo = bg.querySelector('video');
      if (oldVideo && !oldVideo.srcObject) { oldVideo.pause(); oldVideo.removeAttribute('src'); oldVideo.load(); }
      if (this._bgCam) { this._bgCam.release(); this._bgCam = null; }
      bg.innerHTML = '';
    }

    applyBackground(theme, lt, mode) {
      const bg = this.el.bg;
      let key;
      const ltCam = mode === 'lowerthird' && lt.background === 'camera';
      const ltClear = mode === 'lowerthird' && lt.background === 'transparent';
      if (ltCam) key = 'ltcam:' + lt.cameraId + '|' + lt.cameraLabel;
      else if (ltClear) key = 'transparent';
      else if (mode === 'lowerthird') key = 'chroma:' + lt.chroma;
      else key = [theme.bgType, theme.bgColor, theme.bgColor2, theme.bgUrl, theme.bgType === 'camera' ? theme.bgDevice : ''].join('|');
      const picture = mode === 'full' && ['image', 'video', 'camera'].includes(theme.bgType);
      this.el.dim.style.background = picture ? `rgba(0,0,0,${Math.min(0.8, theme.bgDim || 0)})` : 'transparent';
      // blur behind the words (scaled up a little so the soft edge stays off screen)
      const blur = picture ? Math.max(0, Math.min(40, +theme.bgBlur || 0)) : 0;
      bg.style.filter = blur ? `blur(${blur}px)` : '';
      bg.style.transform = blur ? `scale(${1 + blur / 400 + 0.02})` : '';
      if (this._loop) this._loop.setRate(theme.bgSpeed || 1);
      if (key === this.bgKey) return;
      this.bgKey = key;
      // avoid a dark anti-aliased edge around a chroma-key output
      this.el.stage.style.background = ltClear ? 'transparent' : mode === 'lowerthird' && !ltCam ? lt.chroma : '#000';
      this.host.style.background = ltClear ? 'transparent' : '';
      this.clearBg();
      bg.style.backgroundImage = 'none';
      if (ltClear) { bg.style.backgroundColor = 'transparent'; return; }
      if (ltCam) {
        // camera behind the lower third (e.g. a camera feed with verses captioned over it)
        bg.style.backgroundColor = '#000';
        if (this.opts.liveCamera) {
          this._bgCam = cameraVideo(lt.cameraId, lt.cameraLabel, 'cover');
          bg.appendChild(this._bgCam.el);
        } else {
          bg.innerHTML = '<div class="lw-msg" style="font-size:120px;color:#666">● CAMERA</div>';
        }
        return;
      }
      if (mode === 'lowerthird') { bg.style.backgroundColor = lt.chroma; return; }
      bg.style.backgroundColor = theme.bgColor || '#000';
      if (theme.bgType === 'gradient') {
        bg.style.backgroundImage = `linear-gradient(135deg, ${theme.bgColor}, ${theme.bgColor2 || theme.bgColor})`;
      } else if (theme.bgType === 'image' && theme.bgUrl) {
        bg.style.backgroundImage = `url("${theme.bgUrl}")`;
        const probe = new Image();
        probe.onerror = () => { if (this.bgKey === key) this.mediaError('background', { kind: 'image', url: theme.bgUrl, name: theme.name }); };
        probe.src = theme.bgUrl;
      } else if (theme.bgType === 'video' && theme.bgUrl && this.opts.playVideo) {
        // a motion background that can't play leaves the theme's colour behind the words
        this._loop = new LoopVideo(theme.bgUrl, {
          rate: theme.bgSpeed || 1,
          onError: (v) => { if (this.bgKey === key) this.mediaError('background', { kind: 'video', url: theme.bgUrl, name: theme.name, message: v.error && v.error.message }, v); }
        });
        bg.appendChild(this._loop.el);
      } else if (theme.bgType === 'video' && theme.bgUrl && theme.bgPoster) {
        // thumbnails: the library's still picture instead of another video decoder
        bg.style.backgroundImage = `url("${theme.bgPoster}")`;
      } else if (theme.bgType === 'video' && theme.bgUrl) {
        const v = document.createElement('video');
        // a motion background that can't play leaves the theme's colour behind the words
        v.onerror = () => { if (this.bgKey === key) this.mediaError('background', { kind: 'video', url: theme.bgUrl, name: theme.name, message: v.error && v.error.message }, v); };
        v.src = theme.bgUrl; v.muted = true; v.loop = true; v.playsInline = true;
        if (this.opts.playVideo) { v.autoplay = true; v.play().catch(() => {}); }
        else v.preload = 'metadata';
        bg.appendChild(v);
      } else if (theme.bgType === 'camera') {
        bg.style.backgroundColor = '#000';
        if (this.opts.liveCamera) {
          this._bgCam = cameraVideo(theme.bgDevice, theme.bgDeviceLabel, 'cover');
          bg.appendChild(this._bgCam.el);
        } else {
          bg.innerHTML = '<div class="lw-msg" style="font-size:120px;color:#666">● CAMERA</div>';
        }
      }
    }

    clearMedia() {
      const box = this.el.media;
      const v = box.querySelector('video');
      if (v && !v.srcObject) { v.pause(); v.removeAttribute('src'); v.load(); }
      if (this._mediaCam) { this._mediaCam.release(); this._mediaCam = null; }
      box.innerHTML = '';
      this._mediaVideo = null;
    }

    applyMedia(media, ctl, hidden) {
      const box = this.el.media;
      const key = media ? [media.kind, media.url, media.deviceId, media.fit].join('|') : '';
      if (key !== this.mediaKey) {
        this.mediaKey = key;
        this.clearMedia();
        if (media) {
          const fit = media.fit === 'cover' ? 'cover' : 'contain';
          this._lastError = null;
          if (media.kind === 'image') {
            const img = document.createElement('img');
            img.onerror = () => { if (this.mediaKey === key) this.mediaError('media', { kind: 'image', url: media.url, name: media.name }, img); };
            img.src = media.url; img.style.objectFit = fit; img.draggable = false;
            box.appendChild(img);
          } else if (media.kind === 'video') {
            const v = document.createElement('video');
            v.playsInline = true; v.style.objectFit = fit;
            // unsupported codec (e.g. a ProRes .mov) or a missing file
            v.onerror = () => { if (this.mediaKey === key) this.mediaError('media', { kind: 'video', url: media.url, name: media.name, message: v.error && v.error.message }, v); };
            if (this.opts.playMedia) {
              v.src = media.url;
              v.muted = !this.opts.audio || !!ctl.muted;
              this._mediaSeq = ctl.seq;
              this._seekN = ctl.seek ? ctl.seek.n : undefined;   // a seek made before this video opened is not repeated
              this._mediaPlaying = ctl.playing !== false;
              if (this._mediaPlaying) { v.autoplay = true; v.play().catch(() => {}); }
              this._mediaVideo = v;
            } else {
              v.src = media.url + '#t=0.5'; v.muted = true; v.preload = 'metadata';
            }
            box.appendChild(v);
          } else if (media.kind === 'camera') {
            if (this.opts.liveCamera) {
              this._mediaCam = cameraVideo(media.deviceId, media.label, fit);
              box.appendChild(this._mediaCam.el);
            } else {
              box.innerHTML = `<div class="lw-msg">● ${esc(media.label || 'Camera')}</div>`;
            }
          }
        }
      }
      box.style.display = media && !hidden ? 'block' : 'none';
      const v = this._mediaVideo;
      if (v && media) {
        v.loop = !!media.loop;
        v.muted = !this.opts.audio || !!ctl.muted;
        const playing = ctl.playing !== false;
        let restart = false;
        if (ctl.seq !== undefined && ctl.seq !== this._mediaSeq) {
          this._mediaSeq = ctl.seq;
          v.currentTime = 0;
          restart = true;
        }
        // the operator moved the progress bar
        if (ctl.seek && ctl.seek.n !== this._seekN) {
          this._seekN = ctl.seek.n;
          try { v.currentTime = ctl.seek.t; } catch { /* not loaded yet */ }
        }
        if (!playing) { if (!v.paused) v.pause(); }
        else if (v.paused && (restart || this._mediaPlaying === false)) v.play().catch(() => {});
        this._mediaPlaying = playing;
      }
    }

    applyAlert(alert, hidden) {
      const { alert: layer, alertText: text } = this.el;
      const key = alert ? alert.id + '|' + alert.text : '';
      if (key !== this.alertKey) {
        this.alertKey = key;
        if (this.alertAnim) { this.alertAnim.cancel(); this.alertAnim = null; }
        if (!alert) { layer.style.display = 'none'; }
        else {
          const { h } = alertMetrics(alert);
          Object.assign(layer.style, {
            display: 'block', height: h + 'px',
            top: alert.position === 'top' ? '0' : 'auto', bottom: alert.position === 'top' ? 'auto' : '0',
            background: hexToRgba(alert.bg || DEFAULT_ALERT.bg, alert.bgOpacity == null ? DEFAULT_ALERT.bgOpacity : alert.bgOpacity)
          });
          styleAlertText(text, alert);
          text.textContent = alert.text;
          const tw = text.offsetWidth;
          const one = (W + tw) / (alert.speed || DEFAULT_ALERT.speed) * 1000;
          this.alertAnim = text.animate(
            [{ transform: `translateX(${W}px)` }, { transform: `translateX(${-tw}px)` }],
            { duration: one, iterations: alert.repeat > 0 ? alert.repeat : Infinity, fill: 'both' });
          // join an alert already running (e.g. the output window was opened mid-alert)
          const elapsed = Date.now() - (alert.startedAt || Date.now());
          if (elapsed > 0) {
            if (alert.repeat > 0 && elapsed >= one * alert.repeat) { this.alertAnim.cancel(); layer.style.display = 'none'; }
            else this.alertAnim.currentTime = elapsed;
          }
          this.alertAnim.onfinish = () => { layer.style.display = 'none'; };
        }
      }
      layer.style.visibility = hidden ? 'hidden' : 'visible';
    }

    applyFull(theme, slide) {
      const { full, wrap, text, ref } = this.el;
      full.style.padding = theme.padding + 'px';
      wrap.style.justifyContent = { top: 'flex-start', middle: 'center', bottom: 'flex-end' }[theme.valign] || 'center';
      Object.assign(text.style, {
        fontFamily: `"${theme.fontFamily}", "Segoe UI", sans-serif`,
        fontWeight: theme.fontWeight, fontStyle: theme.italic ? 'italic' : 'normal',
        textTransform: theme.uppercase ? 'uppercase' : 'none',
        color: theme.color, textAlign: theme.align, lineHeight: theme.lineHeight,
        textShadow: theme.shadow ? '0 4px 14px rgba(0,0,0,.85), 0 0 4px rgba(0,0,0,.6)' : 'none',
        webkitTextStroke: theme.outline ? `3px ${theme.outlineColor}` : '0',
        paintOrder: 'stroke fill'
      });
      if (slide && slide.countdown) {
        text.innerHTML = this.countdownHtml(slide.countdown);
        text.dataset.max = 600;   // as big as fits the screen (fit() shrinks it to the margins)
      } else {
        text.innerHTML = slideHtml(slide, theme.verseNumbers, theme.dualLayout);
        // Auto-fit: start from a generous ceiling so short verses and song lines grow to fill the
        // screen; fit() then shrinks only if the content is too tall/wide. Off -> the theme size caps.
        text.dataset.max = theme.autoFit === false ? theme.fontSize : Math.max(theme.fontSize || 0, theme.maxFontSize || 220);
      }
      const credit = slide && slide.credit ? slide.credit : '';
      this.el.credit.textContent = credit;
      this.el.credit.style.display = credit ? 'block' : 'none';
      this.ensureTick();
      const refText = slide && slide.ref ? slide.ref : '';
      ref.textContent = refText;
      ref.style.display = refText ? 'block' : 'none';
      Object.assign(ref.style, {
        fontFamily: `"${theme.fontFamily}", "Segoe UI", sans-serif`, fontSize: theme.refSize + 'px',
        color: theme.refColor, textAlign: theme.refAlign, fontWeight: theme.refBold === false ? 600 : 800,
        textShadow: theme.shadow ? '0 3px 10px rgba(0,0,0,.85)' : 'none'
      });
    }

    applyLowerThird(theme, lt, slide, lift) {
      const { lt: layer, bar, lttext, ltref } = this.el;
      layer.style.padding = `0 ${lt.marginX}px ${lt.marginBottom + (lift || 0)}px`;
      const has = !!(slide && (slide.text || slide.countdown || (slide.verses && slide.verses.length)));
      bar.style.visibility = has ? 'visible' : 'hidden';
      bar.style.background = lt.showBar ? hexToRgba(lt.barColor, lt.barOpacity) : 'transparent';
      bar.style.maxHeight = (H * lt.maxHeightPct / 100) + 'px';
      Object.assign(lttext.style, {
        fontFamily: `"${lt.fontFamily}", "Segoe UI", sans-serif`, fontWeight: lt.fontWeight,
        color: lt.textColor, textAlign: lt.align, lineHeight: 1.25
      });
      // songs: join slide lines into at most two lines' worth; the fitter shrinks as needed
      lttext.innerHTML = slide && slide.countdown ? this.countdownHtml(slide.countdown) : slideHtml(slide, theme.verseNumbers, theme.dualLayout);
      const credit = slide && slide.credit ? slide.credit : '';
      this.el.ltcredit.textContent = credit;
      this.el.ltcredit.style.display = credit ? 'block' : 'none';
      this.el.ltcredit.style.color = lt.textColor;
      lttext.dataset.max = slide && slide.countdown ? lt.fontSize * 1.6 : lt.fontSize;
      this.ensureTick();
      const refText = slide && slide.ref ? slide.ref : '';
      ltref.textContent = refText;
      ltref.style.display = refText ? 'block' : 'none';
      Object.assign(ltref.style, {
        fontFamily: `"${lt.fontFamily}", "Segoe UI", sans-serif`, fontSize: lt.refSize + 'px',
        color: lt.refColor, textAlign: lt.align, fontWeight: 600
      });
    }

    // Shrink text until it fits its box.
    fit() {
      if (!this.state) return;
      if (this.state.mode === 'full') {
        const { wrap, text } = this.el;
        if (!wrap.clientHeight) return;   // host not visible yet; ResizeObserver will retry
        let size = +text.dataset.max || 80;
        text.style.fontSize = size + 'px';
        while ((text.scrollHeight > wrap.clientHeight || text.scrollWidth > wrap.clientWidth) && size > 18) {
          size = Math.floor(size * 0.93);
          text.style.fontSize = size + 'px';
        }
      } else {
        const { bar, lttext } = this.el;
        if (!bar.clientWidth) return;
        let size = +lttext.dataset.max || 54;
        lttext.style.fontSize = size + 'px';
        const maxH = H * this.state.lt.maxHeightPct / 100;
        while (bar.scrollHeight > maxH && size > 16) {
          size = Math.floor(size * 0.93);
          lttext.style.fontSize = size + 'px';
        }
      }
    }
  }

  root.LWRender = {
    Stage, DEFAULT_THEME, DEFAULT_LOWER_THIRD, DEFAULT_ALERT, esc, slideHtml, W, H,
    acquireCamera, releaseCamera, listCameras, alertDuration, cameraVideo, fmtCountdown
  };
})(window);
