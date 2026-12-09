// Built-in motion backgrounds, drawn frame by frame on a canvas. The main process asks for each
// frame (LWBgGen.frame) and pipes the JPEGs into FFmpeg, which encodes the MP4 loops.
// Every animation is a function of the loop phase p in [0, 1): anything that moves does so on
// whole cycles of p, so the last frame leads straight back into the first and the loop is seamless.
(function () {
  'use strict';
  const TAU = Math.PI * 2;

  // the six built-ins: key, name, loop length (s), x264 quality
  const LOOPS = [
    { key: 'gradient', name: 'Slow gradient', seconds: 30, crf: 20 },
    { key: 'particles', name: 'Particles', seconds: 12, crf: 21 },
    { key: 'rays', name: 'Light rays', seconds: 12, crf: 20 },
    { key: 'bokeh', name: 'Bokeh', seconds: 12, crf: 20 },
    { key: 'clouds', name: 'Soft clouds', seconds: 20, crf: 20 },
    { key: 'grain', name: 'Solid with grain', seconds: 4, crf: 24 }
  ];

  // small seeded random generator, so every frame of a loop sees the same particles
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const pick = (r, list) => list[Math.floor(r() * list.length)];
  const wave = (x) => 0.5 + 0.5 * Math.sin(x);

  function vignette(ctx, w, h, strength) {
    const g = ctx.createRadialGradient(w / 2, h / 2, h * 0.35, w / 2, h / 2, h * 0.95);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, `rgba(0,0,0,${strength})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }

  function blob(ctx, x, y, r, color, alpha) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color.replace('A', alpha));
    g.addColorStop(1, color.replace('A', 0));
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
  }

  // ---------------------------------------------------------------- the six loops
  const draw = {
    // deep colours drifting slowly round each other
    gradient(ctx, w, h, p) {
      const th = p * TAU;
      ctx.fillStyle = '#0a0e22'; ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'screen';
      const blobs = [
        ['rgba(40,70,190,A)', 0.0, 1, 0.62],
        ['rgba(120,40,160,A)', 2.1, 1, 0.58],
        ['rgba(20,120,150,A)', 4.2, 2, 0.5],
        ['rgba(60,30,120,A)', 1.0, 1, 0.7]
      ];
      for (const [c, ph, f, a] of blobs) {
        const x = w * (0.5 + 0.32 * Math.cos(th * f + ph));
        const y = h * (0.5 + 0.3 * Math.sin(th + ph * 1.7));
        blob(ctx, x, y, w * 0.55, c, a);
      }
      ctx.globalCompositeOperation = 'source-over';
      vignette(ctx, w, h, 0.45);
    },

    // small glowing specks rising and twinkling
    particles(ctx, w, h, p) {
      const th = p * TAU;
      const bg = ctx.createLinearGradient(0, 0, 0, h);
      bg.addColorStop(0, '#060a1c'); bg.addColorStop(1, '#101a3a');
      ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
      const r = rng(7);
      const s = w / 1920;
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 170; i++) {
        const x0 = r() * w, y0 = r() * h, speed = 1 + Math.floor(r() * 2);   // 1 or 2 screens per loop
        const size = (1 + r() * 3) * s, ph = r() * TAU, tw = 1 + Math.floor(r() * 3);
        const color = pick(r, ['255,236,190', '255,255,255', '190,215,255']);
        const span = h + 60 * s;
        const y = ((y0 - p * span * speed) % span + span) % span - 30 * s;
        const x = x0 + 40 * s * Math.sin(th * tw + ph);
        const a = 0.25 + 0.75 * wave(th * tw + ph);
        blob(ctx, x, y, size * 6, `rgba(${color},A)`, 0.22 * a);
        ctx.fillStyle = `rgba(${color},${0.85 * a})`;
        ctx.beginPath(); ctx.arc(x, y, size, 0, TAU); ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
      vignette(ctx, w, h, 0.5);
    },

    // soft beams fanning down from above, swaying a little
    rays(ctx, w, h, p) {
      const th = p * TAU;
      const bg = ctx.createLinearGradient(0, 0, 0, h);
      bg.addColorStop(0, '#13234f'); bg.addColorStop(1, '#03050d');
      ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
      const sx = w * 0.5 + w * 0.05 * Math.sin(th), sy = -h * 0.25;
      const r = rng(11);
      const len = h * 1.6;
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 16; i++) {
        const base = Math.PI / 2 + (r() - 0.5) * 1.5;
        const f = 1 + Math.floor(r() * 2), ph = r() * TAU;
        const ang = base + 0.05 * Math.sin(th * f + ph);
        const half = 0.015 + r() * 0.045;
        const a = (0.05 + r() * 0.1) * (0.55 + 0.45 * wave(th * f + ph * 2));
        const g = ctx.createLinearGradient(sx, sy, sx + Math.cos(ang) * len, sy + Math.sin(ang) * len);
        g.addColorStop(0, `rgba(255,240,205,${a})`);
        g.addColorStop(0.55, `rgba(200,215,255,${a * 0.5})`);
        g.addColorStop(1, 'rgba(200,215,255,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx + Math.cos(ang - half) * len, sy + Math.sin(ang - half) * len);
        ctx.lineTo(sx + Math.cos(ang + half) * len, sy + Math.sin(ang + half) * len);
        ctx.closePath(); ctx.fill();
      }
      blob(ctx, sx, 0, h * 0.7, 'rgba(255,235,200,A)', 0.18);
      ctx.globalCompositeOperation = 'source-over';
      vignette(ctx, w, h, 0.35);
    },

    // large out-of-focus lights drifting
    bokeh(ctx, w, h, p) {
      const th = p * TAU;
      const bg = ctx.createLinearGradient(0, 0, w, h);
      bg.addColorStop(0, '#1d0f0a'); bg.addColorStop(1, '#0b0610');
      ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
      const r = rng(23);
      const s = w / 1920;
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 46; i++) {
        const cx = r() * w, cy = r() * h, ax = (40 + r() * 140) * s, ay = (30 + r() * 100) * s;
        const fx = 1 + Math.floor(r() * 2), fy = 1 + Math.floor(r() * 2), px = r() * TAU, py = r() * TAU;
        const rad = (30 + r() * 120) * s;
        const color = pick(r, ['255,190,110', '255,140,90', '255,215,160', '240,120,150', '255,230,200']);
        const a = (0.07 + r() * 0.16) * (0.6 + 0.4 * wave(th * fx + px));
        const x = cx + ax * Math.sin(th * fx + px), y = cy + ay * Math.sin(th * fy + py);
        // a bokeh disc: flat in the middle, soft at the edge
        const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
        g.addColorStop(0, `rgba(${color},${a * 0.8})`);
        g.addColorStop(0.75, `rgba(${color},${a})`);
        g.addColorStop(1, `rgba(${color},0)`);
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(x, y, rad, 0, TAU); ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
      vignette(ctx, w, h, 0.5);
    },

    // soft clouds drifting across a calm sky: drawn small and scaled up, which keeps them soft
    clouds(ctx, w, h, p) {
      const sky = ctx.createLinearGradient(0, 0, 0, h);
      sky.addColorStop(0, '#16213f'); sky.addColorStop(0.6, '#34406b'); sky.addColorStop(1, '#5b4d70');
      ctx.fillStyle = sky; ctx.fillRect(0, 0, w, h);
      const r = rng(31);
      for (let layer = 0; layer < 2; layer++) {
        const k = layer + 1;                          // whole widths per loop: 1 (far) or 2 (near)
        for (let i = 0; i < 26; i++) {
          const R = w * (0.08 + r() * 0.14) * (layer ? 1.3 : 1);
          const span = w + 2 * R;
          const x0 = r() * span, y0 = h * (0.1 + r() * 0.75);
          const cx = ((x0 + p * span * k) % span) - R;
          const cy = y0 + h * 0.02 * Math.sin(p * TAU * k + i);
          blob(ctx, cx, cy, R, layer ? 'rgba(235,232,245,A)' : 'rgba(190,195,225,A)', 0.14 + r() * 0.16);
        }
      }
      vignette(ctx, w, h, 0.3);
    },

    // a calm dark colour with fine film grain (new grain every frame, so the loop has no seam)
    grain(ctx, w, h, p, i) {
      const bg = ctx.createRadialGradient(w / 2, h * 0.45, 0, w / 2, h / 2, h);
      bg.addColorStop(0, '#2a2f40'); bg.addColorStop(1, '#14161f');
      ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
      const gw = Math.round(w / 2), gh = Math.round(h / 2);
      const c = small(gw, gh, 'grain');
      const x = c.getContext('2d');
      const img = x.createImageData(gw, gh);
      const r = rng(1000 + i);
      const d = img.data;
      for (let k = 0; k < d.length; k += 4) {
        const v = r() * 255;
        d[k] = d[k + 1] = d[k + 2] = v; d[k + 3] = 20;
      }
      x.putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(c, 0, 0, w, h);
      ctx.imageSmoothingEnabled = true;
      vignette(ctx, w, h, 0.35);
    }
  };

  const canvases = {};
  function small(w, h, name) {
    const k = (name || 'small') + w + 'x' + h;
    if (!canvases[k]) { canvases[k] = document.createElement('canvas'); canvases[k].width = w; canvases[k].height = h; }
    return canvases[k];
  }

  let main = null;
  // frame i of n, as a JPEG data URL
  function frame(key, i, n, w, h, quality) {
    if (!draw[key]) throw new Error('Unknown background ' + key);
    if (!main) main = document.createElement('canvas');
    if (main.width !== w || main.height !== h) { main.width = w; main.height = h; }
    const ctx = main.getContext('2d');
    ctx.save();
    ctx.clearRect(0, 0, w, h);
    draw[key](ctx, w, h, (i % n) / n, i);
    ctx.restore();
    return main.toDataURL('image/jpeg', quality || 0.92);
  }

  window.LWBgGen = { LOOPS, frame };
})();
