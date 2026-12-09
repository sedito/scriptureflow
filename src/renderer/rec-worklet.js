// Audio tap for recording: turns the input into 48 kHz stereo 16-bit PCM in 20 ms blocks,
// with the peak level of each channel for the meters.
class RecTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frames = 960;                        // 20 ms at 48 kHz
    this.buf = new Int16Array(this.frames * 2);
    this.pos = 0;
    this.peakL = 0; this.peakR = 0;
  }

  process(inputs) {
    const inp = inputs[0];
    const n = inp && inp[0] ? inp[0].length : 128;
    const L = inp && inp[0] ? inp[0] : null;
    const R = inp && inp[1] ? inp[1] : L;     // mono input: same signal on both sides
    for (let i = 0; i < n; i++) {
      const l = L ? L[i] : 0, r = R ? R[i] : 0;   // no input (device paused): keep time with silence
      const al = l < 0 ? -l : l, ar = r < 0 ? -r : r;
      if (al > this.peakL) this.peakL = al;
      if (ar > this.peakR) this.peakR = ar;
      this.buf[this.pos * 2] = Math.max(-32768, Math.min(32767, Math.round(l * 32767)));
      this.buf[this.pos * 2 + 1] = Math.max(-32768, Math.min(32767, Math.round(r * 32767)));
      if (++this.pos === this.frames) {
        const out = this.buf;
        this.port.postMessage({ pcm: out.buffer, peakL: this.peakL, peakR: this.peakR }, [out.buffer]);
        this.buf = new Int16Array(this.frames * 2);
        this.pos = 0; this.peakL = 0; this.peakR = 0;
      }
    }
    return true;
  }
}

registerProcessor('rec-tap', RecTap);
