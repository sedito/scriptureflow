/*
 * Stage display (confidence monitor) renderer: what the people on the platform see.
 * Draws on a 1920x1080 virtual screen scaled to its host, like render.js. Used by the stage output
 * window (src/stage) and by the preview in the control window's Stage tab.
 *
 * state: {current, next: {title, label, text, ref, kind, index, count}, message,
 *         timer: {duration, running, endsAt, remaining, warn}, black, clear, panic, showNext, mediaCtl,
 *         scriptureLook: {bgType, bgColor, bgColor2, bgUrl, bgPoster, bgDim, fontFamily, color, refColor, align, italic, shadow}}
 * Panic clears the stage display too: only the sermon timer stays. There is no clock.
 * logo: the church logo while the Logo button is on (full screen, sermon timer in the corner).
 * countdown: {endAt, label, zeroText} a Timers-tab countdown that is live, ticking in "Now".
 * A camera, video or photo that is live (current.src {kind, deviceId, label, url, fit, loop}) fills the whole
 * stage display, with nothing on it but the sermon countdown in its corner. Videos play muted and follow
 * the operator's pause / play / restart (mediaCtl {playing, seq}).
 */
(function (root) {
  'use strict';
  const W = 1920, H = 1080;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function ensureStyles() {
    if (document.getElementById('lw-stage-css')) return;
    const css = `
      .sd-host{position:relative;overflow:hidden;background:#000;}
      .sd{position:absolute;left:0;top:0;width:${W}px;height:${H}px;transform-origin:0 0;background:#000;color:#fff;
        font-family:"Segoe UI",sans-serif;display:flex;flex-direction:column;padding:28px 44px 36px;box-sizing:border-box;}
      .sd-top{display:flex;align-items:center;gap:30px;height:120px;flex:none;}
      .sd-top::before{content:'';min-width:330px;}   /* keeps the item title centred opposite the timer */
      .sd-mid{flex:1;min-width:0;text-align:center;}
      .sd-item{font-size:40px;color:#9aa3b2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      .sd-flags span{display:inline-block;font-size:30px;font-weight:800;padding:2px 14px;border-radius:6px;margin:6px 6px 0;}
      .sd-f-black{background:#3a4150}.sd-f-clear{background:#a16207}.sd-f-panic{background:#e5484d}
      .sd-timer{font-size:96px;font-weight:800;font-variant-numeric:tabular-nums;min-width:330px;text-align:right;color:#4cc38a;}
      .sd-timer.warn{color:#f5a524}.sd-timer.over{color:#ff4d4f}.sd-timer.paused{opacity:.55}
      .sd-msg{flex:none;margin:14px 0 6px;background:#ffd400;color:#000;font-size:76px;font-weight:800;text-align:center;
        border-radius:14px;padding:10px 24px;line-height:1.15;}
      .sd-msg.flash{animation:sdflash .5s ease-in-out 6 alternate;}
      @keyframes sdflash{from{background:#ffd400}to{background:#fff}}
      .sd-cur{position:relative;flex:1 1 62%;min-height:0;display:flex;flex-direction:column;justify-content:center;border-top:4px solid #e5484d;margin-top:14px;padding-top:12px;}
      .sd-cur.look{padding:12px 34px 18px;}
      .sd-cur .sd-lab,.sd-cur .sd-box{position:relative;z-index:1;}
      .sd-lookbg{position:absolute;inset:0;z-index:0;display:none;overflow:hidden;background-size:cover;background-position:center;}
      .sd-lookbg video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;}
      .sd-lookbg .dim{position:absolute;inset:0;}
      .sd-next{flex:0 1 30%;min-height:0;display:flex;flex-direction:column;border-top:3px solid #3a4150;margin-top:14px;padding-top:10px;}
      .sd-lab{flex:none;font-size:30px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#ff8a8d;}
      .sd-next .sd-lab{color:#9aa3b2;}
      .sd-box{flex:1;min-height:0;overflow:hidden;display:flex;flex-direction:column;justify-content:center;}
      .sd-text{white-space:pre-line;font-weight:700;line-height:1.2;overflow-wrap:break-word;}
      .sd-next .sd-text{color:#c9ced8;font-weight:600;}
      .sd-ref{color:var(--sd-ref,#ffd666);font-size:52px;font-weight:800;margin-top:8px;}
      /* scriptures sit centred on the stage display */
      .sd-cur.sd-scripture .sd-box{align-items:center;}
      .sd-cur.sd-scripture .sd-text,.sd-cur.sd-scripture .sd-ref{text-align:center;width:100%;}
      .sd-media{color:#9aa3b2;font-size:64px;font-style:italic;}
      .sd-full{position:absolute;inset:0;z-index:5;background:#000;display:none;flex-direction:column;align-items:center;justify-content:center;}
      .sd.timer-only .sd-full{display:flex;}
      .sd-full-time{font-size:520px;font-weight:800;line-height:1;font-variant-numeric:tabular-nums;white-space:nowrap;color:#4cc38a;}
      .sd-full-time.warn{color:#f5a524}.sd-full-time.over{color:#ff4d4f}.sd-full-time.paused{opacity:.55}
      .sd-full .sd-msg{position:absolute;left:44px;right:44px;bottom:36px;margin:0;}
      .sd-logo{position:absolute;inset:0;z-index:4;background:#000;display:none;align-items:center;justify-content:center;}
      .sd.logo-on .sd-logo{display:flex;}
      .sd-logo img{max-width:60%;max-height:60%;object-fit:contain;}
      .sd-logo-timer{position:absolute;right:44px;top:28px;font-size:96px;font-weight:800;font-variant-numeric:tabular-nums;color:#4cc38a;}
      .sd-logo-timer.warn{color:#f5a524}.sd-logo-timer.over{color:#ff4d4f}.sd-logo-timer.paused{opacity:.55}
      .sd-mfull{position:absolute;inset:0;z-index:3;background:#000;display:none;}
      .sd.media-on .sd-mfull{display:block;}
      .sd-mfull video,.sd-mfull img{position:absolute;inset:0;width:100%;height:100%;}
      .sd-mtimer{position:absolute;right:44px;top:28px;font-size:96px;font-weight:800;font-variant-numeric:tabular-nums;color:#4cc38a;
        background:rgba(0,0,0,.55);padding:0 22px;border-radius:14px;line-height:1.25;}
      .sd-mtimer:empty{display:none;}
      .sd-mtimer.warn{color:#f5a524}.sd-mtimer.over{color:#ff4d4f}.sd-mtimer.paused{opacity:.55}
      .sd-mfull .sd-msg{position:absolute;left:44px;right:44px;bottom:36px;margin:0;}
      .sd-cd{text-align:center;}
      .sd-cd-label{font-size:60px;font-weight:600;color:#c9ced8;margin-bottom:6px;}
      .sd-cd-time{font-size:300px;font-weight:800;line-height:1;font-variant-numeric:tabular-nums;color:#fff;}
      .sd-cd-time.zero{font-size:150px;color:#4cc38a;}
    `;
    const st = document.createElement('style');
    st.id = 'lw-stage-css';
    st.textContent = css;
    document.head.appendChild(st);
  }

  function slideBody(s) {
    if (!s) return '<div class="sd-text sd-media">—</div>';
    if (s.kind === 'image' || s.kind === 'video' || s.kind === 'camera') {
      const what = { image: '🖼 Picture', video: '▶ Video', camera: '● Camera' }[s.kind];
      return `<div class="sd-text sd-media">${what}${s.text ? ': ' + esc(s.text) : ''}</div>`;
    }
    if (s.kind === 'countdown') return `<div class="sd-text sd-media">⏱ Countdown${s.text ? ': ' + esc(s.text) : ''}</div>`;
    return `<div class="sd-text">${esc(s.text || '')}</div>` + (s.ref ? `<div class="sd-ref">${esc(s.ref)}</div>` : '');
  }

  function fmt(sec) {
    const neg = sec < 0;
    const a = Math.abs(Math.round(sec));
    const h = Math.floor(a / 3600), m = Math.floor(a / 60) % 60, s = a % 60;
    return (neg ? '+' : '') + (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
  }

  // a Timers-tab countdown: 4:59, 1:02:00 (never below zero)
  function fmtCd(ms) {
    const t = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = t % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(s).padStart(2, '0');
  }

  class Display {
    constructor(host) {
      ensureStyles();
      this.host = host;
      host.classList.add('sd-host');
      host.innerHTML = `
        <div class="sd">
          <div class="sd-top"><div class="sd-mid"><div class="sd-item"></div><div class="sd-flags"></div></div><div class="sd-timer"></div></div>
          <div class="sd-msg" hidden></div>
          <div class="sd-cur"><div class="sd-lookbg"></div><div class="sd-lab">Now</div><div class="sd-box sd-cbox"></div></div>
          <div class="sd-next"><div class="sd-lab sd-nlab">Next</div><div class="sd-box sd-nbox"></div></div>
          <div class="sd-logo"><div class="sd-logo-timer"></div></div>
          <div class="sd-mfull"><div class="sd-mbox"></div><div class="sd-mtimer"></div><div class="sd-msg sd-mmsg" hidden></div></div>
          <div class="sd-full"><div class="sd-full-time"></div><div class="sd-msg sd-fmsg" hidden></div></div>
        </div>`;
      const q = (s) => host.querySelector(s);
      this.el = { sd: q('.sd'), item: q('.sd-item'), flags: q('.sd-flags'), timer: q('.sd-timer'), msg: q('.sd-msg'),
        cur: q('.sd-cbox'), next: q('.sd-nbox'), nextWrap: q('.sd-next'), nlab: q('.sd-nlab'), curWrap: q('.sd-cur'), lookbg: q('.sd-lookbg'),
        full: q('.sd-full'), logo: q('.sd-logo'), logoTimer: q('.sd-logo-timer'), fullTime: q('.sd-full-time'), fullMsg: q('.sd-fmsg'),
        mfull: q('.sd-mfull'), mbox: q('.sd-mbox'), mtimer: q('.sd-mtimer'), mmsg: q('.sd-mmsg') };
      this.state = {};
      this.key = '';
      this.ro = new ResizeObserver(() => { this.resize(); this.fit(); });
      this.ro.observe(host);
      this.resize();
      this.timer = setInterval(() => this.tick(), 250);
      this.tick();
    }

    resize() {
      const w = this.host.clientWidth, h = this.host.clientHeight;
      if (!w || !h) return;
      const s = Math.min(w / W, h / H);
      this.el.sd.style.transform = `translate(${(w - W * s) / 2}px,${(h - H * s) / 2}px) scale(${s})`;
    }

    destroy() { clearInterval(this.timer); this.ro.disconnect(); this.stopCamera(); this.host.innerHTML = ''; }

    update(st) {
      st = st || {};
      const prevMsg = this.state.message;
      this.state = st;
      const c = st.current, n = st.next;
      this.el.item.textContent = c ? (c.title || '') + (c.count > 1 ? `  ·  ${c.label || 'slide'} ${c.index + 1}/${c.count}` : (c.label ? '  ·  ' + c.label : '')) : 'Nothing live';
      this.el.flags.innerHTML = (st.panic ? '<span class="sd-f-panic">CLEAR</span>' : '') + (st.black ? '<span class="sd-f-black">LOGO</span>' : '') + (st.clear ? '<span class="sd-f-clear">NO TEXT</span>' : '');
      const msg = st.message || '';
      this.el.msg.hidden = !msg;
      this.el.msg.textContent = msg;
      if (msg && msg !== prevMsg) { this.el.msg.classList.remove('flash'); void this.el.msg.offsetWidth; this.el.msg.classList.add('flash'); }
      // "timer only, full screen": the whole stage display is the sermon timer (the booth message still shows)
      // Panic: the stage display is cleared too, leaving only the timer running
      this.el.sd.classList.toggle('timer-only', !!st.timerOnly || !!st.panic);
      this.el.fullMsg.hidden = !msg || !!st.panic;
      this.el.fullMsg.textContent = msg;
      // a camera, video or photo on the screens fills the stage display (only the countdown, and a booth message, on top)
      this.el.mmsg.hidden = !msg; this.el.mmsg.textContent = msg;
      this.showMedia(c && c.src && !(st.countdown && st.countdown.endAt) ? c.src : null, st.mediaCtl);
      this.fullLen = 0;
      this.applyLogo(st.black && st.logo ? st.logo : '');
      this.el.curWrap.classList.toggle('sd-scripture', !!(c && c.type === 'scripture'));
      this.applyLook(c && c.type === 'scripture' ? st.scriptureLook : null);
      const cd = st.countdown && st.countdown.endAt ? st.countdown : null;
      const key = JSON.stringify([c, n, st.showNext !== false, !!msg, st.scriptureLook && c && c.type === 'scripture' ? st.scriptureLook : null, cd]);
      if (key !== this.key) {
        this.key = key;
        // a live countdown (Timers tab) ticks here, as on the screens
        this.el.cur.innerHTML = cd ? `<div class="sd-cd">${cd.label ? `<div class="sd-cd-label">${esc(cd.label)}</div>` : ''}<div class="sd-cd-time"></div></div>` : slideBody(c);
        this.el.nextWrap.style.display = st.showNext === false ? 'none' : 'flex';
        this.el.nlab.textContent = n && c && n.title !== c.title ? 'Next · ' + n.title : 'Next';
        this.el.next.innerHTML = slideBody(n);
        this.fit();
      }
      this.tick();
    }

    // The live camera, video or photo, full screen. A camera stays open while it stays live.
    showMedia(src, ctl) {
      const key = src ? JSON.stringify([src.kind, src.deviceId || '', src.label || '', src.url || '', src.fit || '', !!src.loop]) : '';
      this.el.sd.classList.toggle('media-on', !!src);
      if (key !== this.mediaKey) {
        this.mediaKey = key;
        this.stopCamera();
        this.el.mbox.innerHTML = '';
        this.mediaSeq = undefined;
        if (src) {
          const fit = src.fit === 'contain' ? 'contain' : src.fit === 'cover' ? 'cover' : (src.kind === 'camera' ? 'cover' : 'contain');
          if (src.kind === 'image') {
            const img = document.createElement('img'); img.src = src.url; img.draggable = false; img.style.objectFit = fit;
            this.el.mbox.appendChild(img);
          } else {
            const v = document.createElement('video');
            v.muted = true; v.playsInline = true; v.autoplay = true; v.style.objectFit = fit;
            if (src.kind === 'video') { v.src = src.url; v.loop = !!src.loop; }
            this.el.mbox.appendChild(v);
            if (src.kind === 'camera') this.openCamera(src, v);
          }
        }
      }
      // a video follows the operator's play / pause / restart (sound only plays from the projector)
      const v = src && src.kind === 'video' ? this.el.mbox.querySelector('video') : null;
      if (v) {
        ctl = ctl || { playing: true, seq: 0 };
        const fresh = this.mediaSeq === undefined;
        if (!fresh && ctl.seq !== this.mediaSeq) { try { v.currentTime = 0; } catch { /* not loaded */ } }
        this.mediaSeq = ctl.seq;
        // the operator moved the progress bar (a seek made before this video opened is not repeated)
        const sn = ctl.seek ? ctl.seek.n : undefined;
        if (!fresh && sn !== undefined && sn !== this.seekN) { try { v.currentTime = ctl.seek.t; } catch { /* not loaded */ } }
        this.seekN = sn;
        if (ctl.playing) v.play().catch(() => {}); else v.pause();
      }
    }
    openCamera(cam, v) {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
      const want = this.camWant = {};
      const ask = (devId) => navigator.mediaDevices.getUserMedia({ audio: false,
        video: Object.assign({ width: { ideal: 1920 }, height: { ideal: 1080 } }, devId ? { deviceId: { exact: devId } } : {}) });
      ask(cam.deviceId).catch(async (err) => {
        // device ids can change between sessions: find the camera by its name instead
        const d = (await navigator.mediaDevices.enumerateDevices()).find(x => x.kind === 'videoinput' && x.label && x.label === cam.label);
        if (!d || d.deviceId === cam.deviceId) throw err;
        return ask(d.deviceId);
      }).then(s => {
        if (this.camWant !== want) { s.getTracks().forEach(t => t.stop()); return; }
        this.camStream = s; v.srcObject = s; v.play().catch(() => {});
      }, () => { /* camera unavailable: the stage display stays black, like the projector */ });
    }
    stopCamera() {
      this.camWant = null;
      if (this.camStream) this.camStream.getTracks().forEach(t => t.stop());
      this.camStream = null;
    }

    applyLogo(url) {
      url = url || '';
      if (url === this.logoUrl) return;
      this.logoUrl = url;
      this.el.sd.classList.toggle('logo-on', !!url);
      const old = this.el.logo.querySelector('img');
      if (old) old.remove();
      if (url) { const img = document.createElement('img'); img.src = url; img.draggable = false; this.el.logo.insertBefore(img, this.el.logoTimer); }
    }

    // scriptures in "Now" with a theme's background and font (Stage tab → Scriptures on the stage display)
    applyLook(L) {
      const k = JSON.stringify(L || null);
      if (k === this.lookKey) return;
      this.lookKey = k;
      const bg = this.el.lookbg, wrap = this.el.curWrap, box = this.el.cur;
      bg.innerHTML = ''; bg.removeAttribute('style');
      box.removeAttribute('style');
      wrap.classList.toggle('look', !!L);
      if (!L) return;
      bg.style.display = 'block';
      if (L.bgType === 'gradient') bg.style.backgroundImage = `linear-gradient(135deg, ${L.bgColor}, ${L.bgColor2 || L.bgColor})`;
      else if (L.bgType === 'image' && L.bgUrl) bg.style.backgroundImage = `url("${String(L.bgUrl).replace(/"/g, '%22')}")`;
      else bg.style.background = L.bgType === 'video' ? '#000' : (L.bgColor || '#000');
      if (L.bgType === 'video' && L.bgUrl) {
        const v = document.createElement('video');
        v.muted = true; v.loop = true; v.autoplay = true; v.playsInline = true;
        if (L.bgPoster) v.poster = L.bgPoster;
        v.src = L.bgUrl;
        bg.appendChild(v);
        v.play().catch(() => {});
      }
      if (L.bgType === 'image' || L.bgType === 'video') {
        // a little darker than on the big screen, so the words stay easy to read from the platform
        const d = document.createElement('div');
        d.className = 'dim';
        d.style.background = `rgba(0,0,0,${Math.min(0.8, Math.max(0.35, +L.bgDim || 0))})`;
        bg.appendChild(d);
      }
      Object.assign(box.style, {
        fontFamily: `"${L.fontFamily || 'Segoe UI'}", "Segoe UI", sans-serif`, color: L.color || '#fff',
        textAlign: 'center', fontStyle: L.italic ? 'italic' : 'normal',
        textShadow: L.shadow === false ? 'none' : '0 3px 12px rgba(0,0,0,.85)'
      });
      box.style.setProperty('--sd-ref', L.refColor || '#ffd666');
    }

    // shrink each text until it fits its box
    fit() {
      const fitBox = (box, max, min) => {
        const t = box.querySelector('.sd-text');
        if (!t || !box.clientHeight) return;
        let size = max;
        t.style.fontSize = size + 'px';
        const ref = box.querySelector('.sd-ref');
        const room = () => box.clientHeight - (ref ? ref.offsetHeight + 8 : 0);
        while ((t.scrollHeight > room() || t.scrollWidth > box.clientWidth) && size > min) {
          size = Math.floor(size * 0.93);
          t.style.fontSize = size + 'px';
        }
      };
      // start from a generous ceiling so short verses fill the stage; fitBox shrinks to fit
      fitBox(this.el.cur, 180, 28);
      fitBox(this.el.next, 80, 22);
    }

    tick() {
      const st = this.state || {};
      const cd = st.countdown && st.countdown.endAt ? st.countdown : null;
      const cdEl = cd && this.el.cur.querySelector('.sd-cd-time');
      if (cdEl) {
        const ms = cd.endAt - Date.now();
        const zero = ms <= 0;
        cdEl.textContent = zero ? (cd.zeroText || '0:00') : fmtCd(ms);
        cdEl.classList.toggle('zero', zero && !!cd.zeroText && cd.zeroText !== '0:00');
      }
      const t = st.timer;
      this.el.logoTimer.textContent = '';
      this.el.mtimer.textContent = '';
      const el = this.el.timer, big = this.el.fullTime;
      this.el.sd.classList.toggle('no-timer', !t || !t.duration);
      if (!t || !t.duration) { el.textContent = ''; big.textContent = ''; return; }
      const left = t.running ? (t.endsAt - Date.now()) / 1000 : t.remaining;
      const cls = (left < 0 ? ' over' : left <= (t.warn || 300) ? ' warn' : '') + (t.running ? '' : ' paused');
      el.textContent = fmt(left);
      el.className = 'sd-timer' + cls;
      this.el.logoTimer.textContent = fmt(left);
      this.el.logoTimer.className = 'sd-logo-timer' + cls;
      this.el.mtimer.textContent = fmt(left);
      this.el.mtimer.className = 'sd-mtimer' + cls;
      if (st.timerOnly || st.panic) {
        const txt = fmt(left);
        big.textContent = txt;
        big.className = 'sd-full-time' + cls;
        // as big as fits the width (re-measured only when the number of characters changes)
        if (txt.length !== this.fullLen) {
          this.fullLen = txt.length;
          big.style.fontSize = '520px';
          const room = W - 120;
          if (big.scrollWidth > room) big.style.fontSize = Math.floor(520 * room / big.scrollWidth) + 'px';
        }
      }
    }
  }

  root.LWStage = { Display, fmt };
})(window);
