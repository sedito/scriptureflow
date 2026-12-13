// Tests only (LW_DEEPGRAM_FAKE="some words"): a stand-in for Deepgram's WebSocket. After about a
// second of audio it answers with the words as interim results, then a final one, like Deepgram.
'use strict';
function fakeDeepgram(text) {
  const words = String(text).split(/\s+/).filter(Boolean);
  return class FakeDeepgramSocket {
    constructor(url, protocols) {
      this.url = url; this.protocols = protocols; this.readyState = 0; this.bytes = 0; this.done = false;
      FakeDeepgramSocket.last = this;
      setTimeout(() => {
        if (!Array.isArray(protocols) || protocols[0] !== 'token' || !protocols[1]) return this._close(1008, 'auth');
        this.readyState = 1; this.onopen && this.onopen();
      }, 50);
    }
    _msg(o) { this.onmessage && this.onmessage({ data: JSON.stringify(o) }); }
    _res(t, isFinal, speechFinal) { this._msg({ type: 'Results', is_final: isFinal, speech_final: speechFinal, channel: { alternatives: [{ transcript: t }] } }); }
    send(data) {
      if (typeof data === 'string') { if (/CloseStream/.test(data)) setTimeout(() => this._close(1000, ''), 20); return; }
      this.bytes += data.length;
      if (this.done || this.bytes < 32000) return;
      this.done = true;
      const half = Math.ceil(words.length / 2);
      this._res(words.slice(0, half).join(' '), false, false);
      this._res(words.join(' '), false, false);
      this._res(words.join(' '), true, true);
    }
    close() { this._close(1000, ''); }
    _close(code, reason) { if (this.readyState === 3) return; this.readyState = 3; this.onclose && this.onclose({ code, reason }); }
  };
}
module.exports = { fakeDeepgram };
