/*
 * ScriptureFlow phrase segmenter: splits a continuous 16 kHz mono stream into speech phrases using an
 * adaptive energy threshold, so each phrase can be transcribed on its own.
 *
 * onPhrase(samples, continuing): continuing=true means speech carried on past a forced cut.
 * The caller may set segmenter.fast = true while a scripture lead-in has "armed" detection, to cut
 * phrases sooner (lower latency) at the cost of a little more overlap work.
 *
 * Works in the browser (window.LWSegmenter) and in Node (module.exports) so the evaluation harness can
 * run the exact same segmentation the live app uses.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LWSegmenter = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  class PhraseSegmenter {
    constructor(onPhrase) {
      this.onPhrase = onPhrase;
      this.FRAME = 480;                         // 30 ms
      this.MAX_FRAMES = Math.round(7000 / 30);  // never let a phrase grow past ~7 s...
      this.SEARCH_FRAMES = Math.round(2500 / 30); // ...cutting at the quietest point of its last 2.5 s
      this.END_SILENCE = 600;                   // ms of quiet that ends a phrase
      this.OVERLAP_FRAMES = Math.round(1000 / 30); // re-send 1 s across a cut: Whisper drops words at a cold start
      this.noise = 0.004;
      this.carry = new Float32Array(0);
      this.preroll = [];
      this.frames = []; this.speechMs = 0;      // frames: {f, rms}
      this.inSpeech = false; this.silenceMs = 0; this.loudFrames = 0;
      this.fast = false;                        // armed: cut sooner for lower latency
    }
    // While armed, cap phrases at ~2.5 s and end on shorter pauses, so a reference surfaces faster.
    maxFrames() { return this.fast ? Math.round(2500 / 30) : this.MAX_FRAMES; }
    endSilence() { return this.fast ? 350 : this.END_SILENCE; }
    push(samples) {
      let data = samples;
      if (this.carry.length) { data = new Float32Array(this.carry.length + samples.length); data.set(this.carry); data.set(samples, this.carry.length); }
      let i = 0;
      for (; i + this.FRAME <= data.length; i += this.FRAME) this.frame(data.slice(i, i + this.FRAME));
      this.carry = data.slice(i);
    }
    frame(f) {
      let sum = 0;
      for (let i = 0; i < f.length; i++) sum += f[i] * f[i];
      const rms = Math.sqrt(sum / f.length);
      // noise floor follows quiet passages quickly and loud ones very slowly
      this.noise = rms < this.noise ? this.noise * 0.9 + rms * 0.1 : this.noise * 1.0008;
      this.noise = Math.max(0.0008, Math.min(this.noise, 0.05));
      const loud = rms > Math.max(this.noise * 3, 0.005);
      const fr = { f, rms };

      if (!this.inSpeech) {
        this.preroll.push(fr);
        if (this.preroll.length > 10) this.preroll.shift();          // 300 ms
        this.loudFrames = loud ? this.loudFrames + 1 : 0;
        if (this.loudFrames >= 3) {
          this.inSpeech = true; this.silenceMs = 0; this.speechMs = 90;
          this.frames = this.preroll; this.preroll = [];
        }
        return;
      }
      this.frames.push(fr);
      if (loud) { this.silenceMs = 0; this.speechMs += 30; } else this.silenceMs += 30;
      if (this.silenceMs >= this.endSilence()) {
        this.emit(this.frames, false);
        this.frames = []; this.inSpeech = false; this.loudFrames = 0;
      } else if (this.frames.length >= this.maxFrames()) {
        // cut between words: the quietest 90 ms window near the end
        let best = this.frames.length - 1, bestE = Infinity;
        for (let k = this.frames.length - this.SEARCH_FRAMES; k < this.frames.length - 2; k++) {
          if (k < 0) continue;
          const e = this.frames[k].rms + this.frames[k + 1].rms + this.frames[k + 2].rms;
          if (e < bestE) { bestE = e; best = k + 1; }
        }
        this.emit(this.frames.slice(0, best), true);
        this.frames = this.frames.slice(Math.max(0, best - this.OVERLAP_FRAMES));
        this.speechMs = this.frames.length * 30;
      }
    }
    emit(frames, continuing) {
      const all = new Float32Array(frames.length * this.FRAME);
      frames.forEach((fr, i) => all.set(fr.f, i * this.FRAME));
      if (this.speechMs >= 300 || continuing) this.onPhrase(all, continuing);
      this.speechMs = 0;
    }
    flush() { if (this.inSpeech && this.frames.length) { this.emit(this.frames, false); this.frames = []; this.inSpeech = false; } }
  }

  return { PhraseSegmenter };
});
