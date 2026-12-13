/*
 * Stage display (confidence monitor) renderer: what the people on the platform see.
 * Draws on a 1920x1080 virtual screen scaled to its host, like render.js. Used by the stage output
 * window (src/stage) and by the preview in the control window's Stage tab.
 *
 * state: {current, next: {title, label, text, ref, kind, index, count}, message,
 *         timer: {duration, running, endsAt, remaining, warn}, clock24, black, clear, panic, showNext}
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
      .sd-clock{font-size:96px;font-weight:700;font-variant-numeric:tabular-nums;min-width:330px;}
      .sd-mid{flex:1;min-width:0;text-align:center;}
      .sd-item{font-size:40px;color:#9aa3b2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      .sd-flags span{display:inline-block;font-size:30px;font-weight:800;padding:2px 14px;border-radius:6px;margin:6px 6px 0;}
      .sd-f-black{background:#b3141b}.sd-f-clear{background:#a16207}.sd-f-panic{background:#e5484d}
      .sd-timer{font-size:96px;font-weight:800;font-variant-numeric:tabular-nums;min-width:330px;text-align:right;color:#4cc38a;}
      .sd-timer.warn{color:#f5a524}.sd-timer.over{color:#ff4d4f}.sd-timer.paused{opacity:.55}
      .sd-msg{flex:none;margin:14px 0 6px;background:#ffd400;color:#000;font-size:76px;font-weight:800;text-align:center;
        border-radius:14px;padding:10px 24px;line-height:1.15;}
      .sd-msg.flash{animation:sdflash .5s ease-in-out 6 alternate;}
      @keyframes sdflash{from{background:#ffd400}to{background:#fff}}
      .sd-cur{flex:1 1 62%;min-height:0;display:flex;flex-direction:column;justify-content:center;border-top:4px solid #e5484d;margin-top:14px;padding-top:12px;}
      .sd-next{flex:0 1 30%;min-height:0;display:flex;flex-direction:column;border-top:3px solid #3a4150;margin-top:14px;padding-top:10px;}
      .sd-lab{flex:none;font-size:30px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#ff8a8d;}
      .sd-next .sd-lab{color:#9aa3b2;}
      .sd-box{flex:1;min-height:0;overflow:hidden;display:flex;flex-direction:column;justify-content:center;}
      .sd-text{white-space:pre-line;font-weight:700;line-height:1.2;overflow-wrap:break-word;}
      .sd-next .sd-text{color:#c9ced8;font-weight:600;}
      .sd-ref{color:#ffd666;font-size:52px;font-weight:800;margin-top:8px;}
      /* scriptures sit centred on the stage display */
      .sd-cur.sd-scripture .sd-box{align-items:center;}
      .sd-cur.sd-scripture .sd-text,.sd-cur.sd-scripture .sd-ref{text-align:center;width:100%;}
      .sd-media{color:#9aa3b2;font-size:64px;font-style:italic;}
      .sd-full{position:absolute;inset:0;background:#000;display:none;flex-direction:column;align-items:center;justify-content:center;}
      .sd.timer-only .sd-full{display:flex;}
      .sd-full-time{font-size:520px;font-weight:800;line-height:1;font-variant-numeric:tabular-nums;white-space:nowrap;color:#4cc38a;}
      .sd-full-time.warn{color:#f5a524}.sd-full-time.over{color:#ff4d4f}.sd-full-time.paused{opacity:.55}
      .sd-full-clock{font-size:90px;font-weight:700;color:#9aa3b2;font-variant-numeric:tabular-nums;margin-top:10px;}
      .sd-full .sd-msg{position:absolute;left:44px;right:44px;bottom:36px;margin:0;}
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

  class Display {
    constructor(host) {
      ensureStyles();
      this.host = host;
      host.classList.add('sd-host');
      host.innerHTML = `
        <div class="sd">
          <div class="sd-top"><div class="sd-clock"></div><div class="sd-mid"><div class="sd-item"></div><div class="sd-flags"></div></div><div class="sd-timer"></div></div>
          <div class="sd-msg" hidden></div>
          <div class="sd-cur"><div class="sd-lab">Now</div><div class="sd-box sd-cbox"></div></div>
          <div class="sd-next"><div class="sd-lab sd-nlab">Next</div><div class="sd-box sd-nbox"></div></div>
          <div class="sd-full"><div class="sd-full-time"></div><div class="sd-full-clock"></div><div class="sd-msg sd-fmsg" hidden></div></div>
        </div>`;
      const q = (s) => host.querySelector(s);
      this.el = { sd: q('.sd'), clock: q('.sd-clock'), item: q('.sd-item'), flags: q('.sd-flags'), timer: q('.sd-timer'), msg: q('.sd-msg'),
        cur: q('.sd-cbox'), next: q('.sd-nbox'), nextWrap: q('.sd-next'), nlab: q('.sd-nlab'), curWrap: q('.sd-cur'),
        full: q('.sd-full'), fullTime: q('.sd-full-time'), fullClock: q('.sd-full-clock'), fullMsg: q('.sd-fmsg') };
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

    destroy() { clearInterval(this.timer); this.ro.disconnect(); this.host.innerHTML = ''; }

    update(st) {
      st = st || {};
      const prevMsg = this.state.message;
      this.state = st;
      const c = st.current, n = st.next;
      this.el.item.textContent = c ? (c.title || '') + (c.count > 1 ? `  ·  ${c.label || 'slide'} ${c.index + 1}/${c.count}` : (c.label ? '  ·  ' + c.label : '')) : 'Nothing live';
      this.el.flags.innerHTML = (st.panic ? '<span class="sd-f-panic">PANIC</span>' : '') + (st.black ? '<span class="sd-f-black">BLACK</span>' : '') + (st.clear ? '<span class="sd-f-clear">CLEAR</span>' : '');
      const msg = st.message || '';
      this.el.msg.hidden = !msg;
      this.el.msg.textContent = msg;
      if (msg && msg !== prevMsg) { this.el.msg.classList.remove('flash'); void this.el.msg.offsetWidth; this.el.msg.classList.add('flash'); }
      // "timer only, full screen": the whole stage display is the sermon timer (the booth message still shows)
      this.el.sd.classList.toggle('timer-only', !!st.timerOnly);
      this.el.fullMsg.hidden = !msg;
      this.el.fullMsg.textContent = msg;
      this.fullLen = 0;
      // scriptures sit centred on the stage display
      this.el.curWrap.classList.toggle('sd-scripture', !!(c && c.type === 'scripture'));
      const key = JSON.stringify([c, n, st.showNext !== false, !!msg]);
      if (key !== this.key) {
        this.key = key;
        this.el.cur.innerHTML = slideBody(c);
        this.el.nextWrap.style.display = st.showNext === false ? 'none' : 'flex';
        this.el.nlab.textContent = n && c && n.title !== c.title ? 'Next · ' + n.title : 'Next';
        this.el.next.innerHTML = slideBody(n);
        this.fit();
      }
      this.tick();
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
      const d = new Date();
      let h = d.getHours();
      const m = String(d.getMinutes()).padStart(2, '0');
      if (!st.clock24) { h = h % 12 || 12; }
      this.el.clock.textContent = `${h}:${m}`;
      this.el.fullClock.textContent = `${h}:${m}`;
      const t = st.timer;
      const el = this.el.timer, big = this.el.fullTime;
      if (!t || !t.duration) { el.textContent = ''; big.textContent = ''; return; }
      const left = t.running ? (t.endsAt - Date.now()) / 1000 : t.remaining;
      const cls = (left < 0 ? ' over' : left <= (t.warn || 300) ? ' warn' : '') + (t.running ? '' : ' paused');
      el.textContent = fmt(left);
      el.className = 'sd-timer' + cls;
      if (st.timerOnly) {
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
