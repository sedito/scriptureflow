/*
 * ScriptureFlow verse detection: microphone -> speech engine -> reference parser.
 *
 * Engines:
 *   deepgram - Deepgram Nova-3 in the cloud (optional, needs internet and an API key). Streams words
 *             as they are spoken and is the most accurate; told the Bible book names in advance.
 *             If it can't connect or the connection drops, Whisper takes over and Deepgram is tried
 *             again every 30 s.
 *   whisper - whisper.cpp (base.en) running in the main process. Much better with accents
 *             (tested with Nigerian English). Audio is cut into phrases at pauses here and each
 *             phrase is transcribed.
 *   vosk    - Vosk small English model in WebAssembly. Lighter and streams word-by-word, but
 *             struggles with non-US accents.
 *
 * Exposes window.LWDetect. The app subscribes with LWDetect.on(event, fn):
 *   'status'     {state: 'idle'|'loading'|'ready'|'listening'|'error', message}
 *   'level'      0..1 input level
 *   'transcript' {text, final}
 *   'refs'       {refs:[...], text, final}
 *   'phrase'     {text, refs}  every finished phrase (after reference detection), for follow mode
 */
(function () {
  'use strict';
  const listeners = {};
  const emit = (ev, data) => (listeners[ev] || []).forEach(fn => { try { fn(data); } catch (e) { console.error(e); } });
  const RATE = 16000;

  let voskModel = null, voskModelPromise = null, modelUrl = null;
  let recognizer = null, audioCtx = null, streams = [], sources = [], mixer = null, processor = null;
  let segmenter = null;
  let listening = false;
  let bible = null;
  let context = null;                 // {book, chapter, time} of the last detected reference
  let contextLocked = false;          // follow mode lock: detected references don't move the context
  let utteranceLabels = new Set();    // refs already reported for the current utterance
  let opts = { engine: 'whisper', followUps: true, focused: false, contextMinutes: 3 };
  let active = '';                    // engine actually in use while listening: 'deepgram' | 'whisper' | 'vosk'
  let dgParts = [];                   // Deepgram: finished pieces of the current utterance
  let dgRetry = null, dgProblem = '';
  let deviceLabel = '';
  // Active speaker profile (null = none; behaviour is exactly as before any profile existed).
  let profile = null;
  let rollingWords = [];              // last ~40 transcribed words, for the Whisper rolling prompt
  let lastRefLabel = '';             // last reference shown, also fed to the Whisper prompt
  let armedUntil = 0;                // a scripture lead-in arms detection until this time
  const { PhraseSegmenter } = (typeof LWSegmenter !== 'undefined' ? LWSegmenter : require('../shared/segmenter.js'));

  // Clean a transcript with the active profile (ASR artefacts, filler, congregation noise), and arm
  // detection when a scripture lead-in is heard. Returns the cleaned text.
  function prepare(text) {
    const clean = profile ? profile.normalise(text) : text;
    if (profile && clean && profile.hasReferenceIntro(clean)) armedUntil = Date.now() + 10000;
    if (segmenter) segmenter.fast = profile && Date.now() < armedUntil;
    return clean;
  }
  function parseOpts() {
    const now = Date.now();
    const ctx = opts.followUps && context && now - context.time < opts.contextMinutes * 60000 ? context : null;
    return { bible, speech: true, context: ctx, chapterOnlyOk: !!(profile && now < armedUntil) };
  }
  function rememberRolling(text) {
    const w = String(text || '').toLowerCase().replace(/[^a-z0-9\s']/g, ' ').split(/\s+/).filter(Boolean);
    rollingWords = rollingWords.concat(w).slice(-40);
  }

  function setStatus(state, message) { emit('status', { state, message }); }
  function engineName() { return opts.engine === 'vosk' ? 'Vosk' : active === 'deepgram' ? 'Deepgram' : 'Whisper'; }

  // ------------------------------------------------------------------ reference handling
  function handleText(text, final) {
    const now = Date.now();
    const clean = prepare(text);
    let refs = RefParser.findReferences(clean, parseOpts());
    if (!final) {
      // Only take a reference from a partial transcript once the speaker has clearly moved past it,
      // and never a chapter-only one (the verse may still be coming).
      const tokens = RefParser.tokenize(clean);
      refs = refs.filter(r => r.verse != null && tokens.length >= r.tokenEnd + 2 && !RefParser.isContinuationToken(tokens[r.tokenEnd]));
    }
    refs = refs.filter(r => !utteranceLabels.has(r.label));
    refs.forEach(r => utteranceLabels.add(r.label));
    if (refs.length) {
      const last = refs[refs.length - 1];
      if (!contextLocked) context = { book: last.book, chapter: last.chapter, time: now };
      emit('refs', { refs, text, final });
    }
    if (final) { logPhrase(text, refs); emit('phrase', { text, combined: text, refs }); }
  }

  // Whisper phrases that were cut mid-speech: join the tail of the previous piece so a reference
  // split across the cut ("John chapter 3 verse" | "16 that God...") is still found, and hold back
  // a reference at the very end of a cut piece until the next piece shows how it ends.
  // Pieces overlap by ~1 s of audio, so repeated words at the join are merged.
  let carryText = '';
  const norm = w => w.toLowerCase().replace(/[^a-z0-9]/g, '');
  function mergeOverlap(prev, text) {
    if (!prev) return text;
    const a = prev.split(/\s+/), b = text.split(/\s+/);
    for (let k = Math.min(10, a.length, b.length); k >= 1; k--) {
      let same = true;
      for (let i = 0; i < k; i++) if (norm(a[a.length - k + i]) !== norm(b[i])) { same = false; break; }
      if (same) return a.concat(b.slice(k)).join(' ');
    }
    return prev + ' ' + text;
  }

  // the detection log (Verse Detection → Detection log…): what was heard and what was found
  function logPhrase(text, refs, meta) {
    if (!text || typeof lw === 'undefined' || !lw.detectLogAdd) return;
    lw.detectLogAdd({ text, refs: (refs || []).map(r => r.label), ms: meta && meta.latencyMs, dur: meta && meta.durMs,
      engine: opts.engine === 'vosk' ? 'vosk' : active === 'deepgram' ? 'deepgram nova-3' : '' }).catch(() => {});
  }

  function stitchedText(text, continuing, meta) {
    if (!text) { carryText = ''; if (!continuing) utteranceLabels = new Set(); return; }
    emit('transcript', { text, final: true });
    const combined = mergeOverlap(carryText, text);
    // captions: only the words that are new (pieces overlap by about a second of audio)
    const fresh = carryText && combined.startsWith(carryText) ? combined.slice(carryText.length).trim() : text;
    if (fresh) emit('caption', Object.assign({ text: fresh }, meta || {}));
    rememberRolling(text);
    const now = Date.now();
    const clean = prepare(combined);
    let refs = RefParser.findReferences(clean, parseOpts());
    if (continuing) {
      // a reference right at the cut may not be finished yet; the next piece will include it again
      const tokens = RefParser.tokenize(clean);
      refs = refs.filter(r => r.verse != null && r.tokenEnd < tokens.length && !RefParser.isContinuationToken(tokens[r.tokenEnd]));
    }
    // references already reported in this stretch of speech are skipped
    refs = refs.filter(r => !utteranceLabels.has(r.label));
    refs.forEach(r => utteranceLabels.add(r.label));
    if (refs.length) {
      const last = refs[refs.length - 1];
      if (!contextLocked) context = { book: last.book, chapter: last.chapter, time: now };
      emit('refs', { refs, text: combined, final: true });
    }
    logPhrase(fresh || text, refs, meta);
    // text: just the new words (for read-along); combined: joined with the end of the previous piece
    emit('phrase', { text, combined, refs });
    carryText = continuing ? combined.split(/\s+/).slice(-12).join(' ') : '';
    if (!continuing) utteranceLabels = new Set();
  }

  function finalText(text) {
    if (text) {
      emit('transcript', { text, final: true });
      emit('caption', { text });
      handleText(text, true);
    }
    utteranceLabels = new Set();
  }

  // ------------------------------------------------------------------ Deepgram engine
  // Interim results are checked like Vosk partials (a reference counts once the speaker has moved past
  // it); finished pieces are joined until Deepgram marks the end of the utterance.
  function dgFlush() {
    const t = dgParts.join(' ').replace(/\s+/g, ' ').trim();
    dgParts = [];
    if (t) { rememberRolling(t); finalText(t); }
  }
  function onDeepgramEvent(ev) {
    if (!listening || active !== 'deepgram' || !ev) return;
    if (ev.type === 'result') {
      const text = String(ev.text || '').trim();
      if (!ev.isFinal) {
        const sofar = dgParts.concat(text ? [text] : []).join(' ');
        if (sofar) { emit('transcript', { text: sofar, final: false }); handleText(sofar, false); }
        return;
      }
      if (text) dgParts.push(text);
      if (ev.speechFinal) dgFlush();
      else if (dgParts.length) { const s = dgParts.join(' '); emit('transcript', { text: s, final: false }); handleText(s, false); }
    } else if (ev.type === 'utteranceEnd') dgFlush();
    else if (ev.type === 'closed') useWhisperInstead(ev.reason || 'connection lost');
  }
  let dgSubscribed = false;
  function subscribeDeepgram() {
    if (dgSubscribed || typeof lw === 'undefined' || !lw.onDeepgram) return;
    dgSubscribed = true;
    lw.onDeepgram(onDeepgramEvent);
  }
  // Deepgram unavailable: listen with Whisper and try Deepgram again every 30 s
  async function useWhisperInstead(reason) {
    if (!listening) return;
    dgFlush();
    dgProblem = reason;
    active = 'whisper';
    try { await lw.whisperStart(); } catch (e) { setStatus('error', 'Deepgram: ' + reason + '. Whisper could not start either: ' + (e.message || e)); return; }
    if (!segmenter) segmenter = new PhraseSegmenter(queuePhrase);
    setStatus('listening', `Listening (Whisper; Deepgram: ${reason}, trying again): ${deviceLabel}`);
    clearInterval(dgRetry);
    dgRetry = setInterval(async () => {
      if (!listening || active === 'deepgram') { clearInterval(dgRetry); dgRetry = null; return; }
      try {
        await lw.deepgramStart({});
        if (!listening) { lw.deepgramStop(); return; }
        clearInterval(dgRetry); dgRetry = null;
        if (segmenter) { segmenter.flush(); segmenter = null; }
        active = 'deepgram'; dgProblem = '';
        setStatus('listening', `Listening (Deepgram): ${deviceLabel}`);
      } catch { /* still unavailable */ }
    }, 30000);
  }

  // ------------------------------------------------------------------ Vosk engine
  function loadVosk() {
    if (voskModel) return Promise.resolve(voskModel);
    if (voskModelPromise) return voskModelPromise;
    setStatus('loading', 'Loading Vosk speech model… (first run unpacks ~40 MB)');
    voskModelPromise = Vosk.createModel(modelUrl, -1).then(m => {
      voskModel = m;
      voskModel.on('error', (msg) => setStatus('error', 'Speech engine error: ' + (msg.error || 'unknown')));
      setStatus('ready', 'Speech model ready');
      return m;
    }).catch(err => {
      voskModelPromise = null;
      setStatus('error', 'Could not load speech model' + (err ? ': ' + err : ''));
      throw err || new Error('model load failed');
    });
    return voskModelPromise;
  }

  // Vocabulary for "focused" recognition: only words that can appear in a reference.
  function focusedGrammar() {
    const words = new Set(['chapter', 'chapters', 'verse', 'verses', 'to', 'through', 'and', 'the', 'book', 'of',
      'first', 'second', 'third', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
      'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen',
      'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety', 'hundred', 'psalm',
      // Bible versions by voice: "switch to the n i v", "read it in the king james"
      'switch', 'change', 'read', 'it', 'in', 'from', 'version', 'translation', 'king', 'james', 'new', 'international',
      'english', 'standard', 'living', 'amplified', 'message', 'world', 'berean', 'american',
      'a', 'b', 'c', 'e', 'g', 'i', 'j', 'k', 'l', 'm', 'n', 'p', 's', 't', 'v', 'w']);
    RefParser.BOOKS.forEach(b => b.toLowerCase().replace(/^\d /, '').split(' ').forEach(w => words.add(w)));
    return JSON.stringify([...words, '[unk]']);
  }

  function makeVoskRecognizer(sampleRate) {
    const r = opts.focused ? new voskModel.KaldiRecognizer(sampleRate, focusedGrammar()) : new voskModel.KaldiRecognizer(sampleRate);
    r.on('result', (msg) => finalText((msg.result && msg.result.text) || ''));
    r.on('partialresult', (msg) => {
      const text = (msg.result && msg.result.partial) || '';
      if (text) { emit('transcript', { text, final: false }); handleText(text, false); }
    });
    return r;
  }

  // ------------------------------------------------------------------ Whisper engine
  // Phrase segmentation lives in src/shared/segmenter.js (LWSegmenter.PhraseSegmenter), shared with
  // the evaluation harness so both cut phrases identically. While armed, segmenter.fast cuts sooner.

  // Transcribe phrases one at a time; if the engine falls behind, drop the oldest waiting phrase.
  const whisperQueue = [];
  let whisperBusy = false, lastWhisperText = '', lastLatency = 0;
  let whisperIdle = Promise.resolve();
  let idleResolve = null;

  function queuePhrase(samples, continuing) {
    whisperQueue.push({ samples, continuing });
    while (whisperQueue.length > 3) whisperQueue.shift();
    if (!whisperBusy) {
      whisperIdle = new Promise(r => { idleResolve = r; });
      runWhisperQueue();
    }
  }

  async function runWhisperQueue() {
    whisperBusy = true;
    while (whisperQueue.length) {
      const { samples, continuing } = whisperQueue.shift();
      const pcm = new Int16Array(samples.length);
      for (let i = 0; i < samples.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, samples[i] * 32767));
      const t0 = performance.now();
      try {
        // Rolling Whisper prompt: the profile prompt + the last shown reference + the last ~40 words
        // already transcribed, trimmed to the model's budget (profile off -> server's default prompt).
        const prompt = profile ? profile.buildWhisperPrompt({ rolling: rollingWords.join(' '), lastRef: lastRefLabel, budget: 220 }) : '';
        const text = await lw.whisperTranscribe(pcm, prompt);
        lastLatency = (performance.now() - t0) / 1000;
        if (text) lastWhisperText = text;
        stitchedText(text, continuing, { durMs: Math.round(samples.length / RATE * 1000), latencyMs: Math.round(lastLatency * 1000) });
        if (listening) setStatus('listening', `Listening (Whisper): ${deviceLabel} · last phrase ${lastLatency.toFixed(1)} s`);
      } catch (e) {
        console.error(e);
        setStatus('error', 'Whisper error: ' + (e.message || e));
      }
    }
    whisperBusy = false;
    if (idleResolve) idleResolve();
  }

  // ------------------------------------------------------------------ audio capture
  async function listMics() {
    // Labels are only available after permission has been granted once.
    let devices = await navigator.mediaDevices.enumerateDevices();
    if (devices.some(d => d.kind === 'audioinput' && !d.label)) {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: true });
        s.getTracks().forEach(t => t.stop());
        devices = await navigator.mediaDevices.enumerateDevices();
      } catch { /* permission refused; return unlabeled list */ }
    }
    return devices.filter(d => d.kind === 'audioinput').map((d, i) => ({ id: d.deviceId, label: d.label || `Microphone ${i + 1}` }));
  }

  // simple linear resampler for the rare case the audio context can't run at 16 kHz
  function resample(data, from) {
    if (from === RATE) return data;
    const ratio = from / RATE, out = new Float32Array(Math.floor(data.length / ratio));
    for (let i = 0; i < out.length; i++) {
      const p = i * ratio, k = Math.floor(p), t = p - k;
      out[i] = data[k] * (1 - t) + (data[k + 1] || 0) * t;
    }
    return out;
  }

  // the sound of everything playing on this computer (the main process answers with Windows loopback)
  async function desktopStream() {
    const s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    s.getVideoTracks().forEach(t => { t.stop(); s.removeTrack(t); });
    if (!s.getAudioTracks().length) throw new Error('Windows gave no desktop sound');
    return s;
  }

  // deviceId: the audio input ('none' for no input); o.desktop: also listen to the desktop sound
  async function start(deviceId, o) {
    if (listening) await stop();
    const desktop = !!(o && o.desktop);
    if (deviceId === 'none' && !desktop) throw new Error('Choose an audio input or turn on Desktop audio');
    const engine = opts.engine;
    active = engine === 'vosk' ? 'vosk' : 'whisper';
    dgProblem = ''; dgParts = [];
    if (engine === 'vosk') await loadVosk();
    else if (engine === 'deepgram') {
      subscribeDeepgram();
      setStatus('loading', 'Connecting to Deepgram…');
      try { await lw.deepgramStart({}); active = 'deepgram'; }
      catch (e) {
        dgProblem = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
        setStatus('loading', 'Deepgram unavailable (' + dgProblem + '): starting Whisper…');
        await lw.whisperStart();
      }
    } else {
      setStatus('loading', 'Starting Whisper speech engine…');
      await lw.whisperStart();
    }
    const labels = [];
    try {
      if (deviceId !== 'none') {
        const mic = await navigator.mediaDevices.getUserMedia({
          audio: {
            deviceId: deviceId ? { exact: deviceId } : undefined,
            // A mixer feed is already clean; browser processing hurts recognition.
            echoCancellation: false, noiseSuppression: false, autoGainControl: true, channelCount: 1
          }
        });
        streams.push(mic);
        labels.push(mic.getAudioTracks()[0].label || 'microphone');
      }
      if (desktop) {
        try { streams.push(await desktopStream()); labels.push('Desktop audio'); } catch (e) {
          if (!streams.length) throw new Error('Desktop audio: ' + (e.message || e.name));
          labels.push('⚠ desktop audio unavailable');
        }
      }
      try {
        audioCtx = new AudioContext({ sampleRate: RATE });
      } catch {
        audioCtx = new AudioContext();
      }
    } catch (e) {
      streams.forEach(s => s.getTracks().forEach(t => t.stop()));
      streams = [];
      throw e;
    }
    // every source into one mono mix for the speech engine
    mixer = audioCtx.createGain();
    sources = streams.map(s => { const src = audioCtx.createMediaStreamSource(s); src.connect(mixer); return src; });
    const rate = audioCtx.sampleRate;
    if (engine === 'vosk') recognizer = makeVoskRecognizer(rate);
    else if (active === 'whisper') segmenter = new PhraseSegmenter(queuePhrase);

    processor = audioCtx.createScriptProcessor(2048, 1, 1);
    processor.onaudioprocess = (e) => {
      if (!listening) return;
      const data = e.inputBuffer.getChannelData(0);
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) sum += data[i] * data[i];
      emit('level', Math.min(1, Math.sqrt(sum / (data.length / 4)) * 4));
      try {
        if (recognizer) recognizer.acceptWaveform(e.inputBuffer);
        else if (active === 'deepgram') {
          const f = resample(new Float32Array(data), rate), pcm = new Int16Array(f.length);
          for (let i = 0; i < f.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, f[i] * 32767));
          lw.deepgramAudio(pcm.buffer);
        } else if (segmenter) segmenter.push(resample(new Float32Array(data), rate));
      } catch (err) { console.error(err); }
    };
    mixer.connect(processor);
    processor.connect(audioCtx.destination);   // output is silent; needed for processing to run
    listening = true;
    utteranceLabels = new Set();
    deviceLabel = labels.join(' + ');
    streams.forEach((s, i) => s.getAudioTracks().forEach(t => {
      t.onended = () => { stop(); setStatus('error', (i === 0 && deviceId !== 'none' ? 'Audio input' : 'Desktop audio') + ' disconnected'); };
    }));
    if (engine === 'deepgram' && active !== 'deepgram') { listening = true; useWhisperInstead(dgProblem); }
    else setStatus('listening', `Listening (${engineName()}): ${deviceLabel}`);
  }

  async function stop() {
    listening = false;
    clearInterval(dgRetry); dgRetry = null;
    if (active === 'deepgram') { dgFlush(); try { lw.deepgramStop(); } catch { } }
    active = '';
    try { if (processor) { processor.disconnect(); processor.onaudioprocess = null; } } catch { }
    sources.forEach(s => { try { s.disconnect(); } catch { } });
    try { if (mixer) mixer.disconnect(); } catch { }
    streams.forEach(s => s.getTracks().forEach(t => { t.onended = null; t.stop(); }));
    streams = []; sources = []; mixer = null;
    if (recognizer) { try { recognizer.remove(); } catch { } }
    if (segmenter) segmenter.flush();
    if (audioCtx) { try { await audioCtx.close(); } catch { } }
    processor = recognizer = audioCtx = segmenter = null;
    emit('level', 0);
    setStatus('ready', 'Stopped');
  }

  // ------------------------------------------------------------------ development aids
  // Run an audio file through the selected engine and detection, exactly like live input.
  async function selfTest(url) {
    const buf = await (await fetch(url)).arrayBuffer();
    const ctx = new AudioContext({ sampleRate: RATE });
    const audio = await ctx.decodeAudioData(buf);
    ctx.close();
    const data = audio.getChannelData(0);
    const transcripts = [], refs = [];
    let lastMsg = Date.now();
    const offT = on('transcript', t => { lastMsg = Date.now(); if (t.final) transcripts.push(t.text); });
    const offR = on('refs', r => r.refs.forEach(x => refs.push((r.final ? '' : '(partial) ') + x.label)));
    const t0 = performance.now();
    if (opts.engine === 'vosk') {
      await loadVosk();
      const rec = makeVoskRecognizer(RATE);
      for (let i = 0; i < data.length; i += 4096) rec.acceptWaveformFloat(data.slice(i, i + 4096), RATE);
      for (let i = 0; i < 8; i++) rec.acceptWaveformFloat(new Float32Array(4096), RATE);
      rec.retrieveFinalResult();
      // wait until the worker has gone quiet (it processes asynchronously)
      const w0 = Date.now();
      while (Date.now() - lastMsg < 1500 && Date.now() - w0 < 120000) await new Promise(r => setTimeout(r, 250));
      rec.remove();
    } else {
      await lw.whisperStart();
      const seg = new PhraseSegmenter(queuePhrase);
      for (let i = 0; i < data.length; i += 2048) seg.push(data.slice(i, i + 2048));
      seg.push(new Float32Array(RATE));    // a second of silence closes the last phrase
      seg.flush();
      await whisperIdle;
    }
    offT(); offR();
    return { transcripts, refs, seconds: +((performance.now() - t0) / 1000).toFixed(2) };
  }

  async function bench(urls) {
    const out = [];
    for (const url of urls) out.push(await selfTest(url));
    return out;
  }

  function on(ev, fn) {
    (listeners[ev] = listeners[ev] || []).push(fn);
    return () => { listeners[ev] = listeners[ev].filter(f => f !== fn); };
  }

  window.LWDetect = {
    on, start, stop, listMics, selfTest, bench,
    configure(o) { if (o && 'profile' in o) profile = o.profile || null; Object.assign(opts, o || {}); },
    get engine() { return opts.engine; },
    get activeEngine() { return active; },
    get deepgramProblem() { return dgProblem; },
    // Feed typed text through the same path as recognised speech (for testing).
    injectText(text) { finalText(text); },
    setBible(b) { bible = b; },
    setModelUrl(u) { modelUrl = u; },
    // Set/clear the active speaker profile (a LWProfile object, or null for none).
    setProfile(p) { profile = p || null; },
    // The last reference shown on screen, fed into the Whisper rolling prompt.
    setLastRef(label) { lastRefLabel = label || ''; },
    setContext(c, locked) { context = c ? Object.assign({ time: Date.now() }, c) : null; contextLocked = !!locked; },
    get listening() { return listening; }
  };
})();
