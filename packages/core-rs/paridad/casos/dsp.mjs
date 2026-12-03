// Casos de paridad del grupo «dsp»: analysis/{oneEuro, gapGate, bleedGate, waveMotion, voiceProfile, songCanceller,
// ownVoice, micBleedCanceller, voiceCoach, lyrics, drums}. Las clases se prueban con envoltorios (`extra`) con el
// nombre de la clase: se crea, se alimenta con una secuencia y se devuelve todo lo que dijo.
const r4 = (x) => Math.round(x * 1e4) / 1e4;
const r3 = (x) => Math.round(x * 1e3) / 1e3;
const und = (x) => (x === null ? undefined : x);
const every = (arr, stride, off = 0) => Array.from(arr).filter((_, i) => i % stride === off % stride);

export const extra = {
  OneEuroFilter: (C) => (p, ops) => {
    const f = new C.OneEuroFilter(p.minCutoff, p.beta, p.dCutoff);
    return ops.map((op) => (op === 'reset' ? (f.reset(), f.value) : [f.filter(op[0], op[1]), f.value]));
  },
  GapGate: (C) => (p, ops) => {
    const g = new C.GapGate(p.margin, p.maxLen, p.quietRef, p.percentile);
    return ops.map((op) => (op === 'reset' ? (g.reset(), g.learned) : [g.pass(op[0], op[1], op[2]), g.learned]));
  },
  BleedGate: (C) => (p, ops) => {
    const g = new C.BleedGate(p.margin, p.maxLen, p.quietRef);
    return ops.map((op) => (op === 'reset' ? (g.reset(), g.learned) : [g.pass(op[0], op[1], op[2], op[3]), g.learned]));
  },
  WaveMotion: (C) => (p, ops) => {
    const w = new C.WaveMotion(p.w1, p.w2, p.vmax, p.softCap);
    return ops.map((op) => {
      if (op[0] === 'place') w.place(op[1]);
      else w.step(op[1], op[2], und(op[3]));
      return [w.y, w.v, w.u];
    });
  },
  SongCanceller: (C) => (sr, maxDelay, cap, ref, block, stride) => {
    const c = new C.SongCanceller(sr, und(maxDelay));
    const res = [];
    for (let i = 0, b = 0; i < cap.length; i += block, b++) {
      const out = c.process(Float32Array.from(cap.slice(i, i + block)), Float32Array.from(ref.slice(i, i + block)));
      res.push({ delay: c.delay, gain: c.gain, confidence: c.confidence, n: out.length, out: every(out, stride, b) });
    }
    return res;
  },
  MicBleedCanceller: (C) => (opts, ops, stride) => {
    const m = new C.MicBleedCanceller(opts);
    return ops.map((op, k) => {
      if (op[0] === 'reset') return m.reset(), m.delayFrames;
      if (op[0] === 'ref') return m.pushReference(op[1]), m.delayFrames;
      const r = m.process(Float32Array.from(op[1]));
      return { n: r.samples.length, samples: every(r.samples, stride, k), residualDb: r.residualDb, bleedDb: r.bleedDb, active: r.active, delay: m.delayFrames };
    });
  },
  OwnVoiceGate: (C) => (frames) => {
    const g = new C.OwnVoiceGate();
    const res = frames.map(([m, p]) => [g.judge(m, p), g.coupling()]);
    return { res, logLen: g.log.length, log: g.log.slice(-12) };
  },
  OwnVoiceTrack: (C) => (frames) => {
    const gate = new C.OwnVoiceGate();
    const t = [new C.OwnVoiceTrack(gate), new C.OwnVoiceTrack(gate)];
    return frames.map(([m, p, k]) => [t[k ?? 0].judge(m, p), t[k ?? 0].corr, gate.coupling()]);
  },
  DrumDetector: (C) => (signal, sr, frameLen, hop, gaps) => {
    const d = new C.DrumDetector();
    const res = [];
    let t = 0;
    for (let end = frameLen, k = 0; end <= signal.length; end += hop, k++) {
      t += (hop / sr) * 1000 + (gaps ? gaps[k % gaps.length] : 0);
      res.push(d.update(signal.slice(end - frameLen, end), sr, t));
    }
    return { res, recent: d.recentHits(), tempo: d.tempo() };
  },
};

export default (C) => {
  const casos = [];
  const add = (...c) => casos.push(c);
  const rng = C.createRNG(7);
  const noise = () => rng.next() * 2 - 1;

  // ---- constantes ----
  for (const k of ['VOICE_TEST', 'PC_AUDIBLE_DB', 'ownVoice', 'COACH_STEP', 'COACH_HOLD_S', 'COACH_STEP_TIMEOUT_S', 'DRUM_LABELS']) add(k);

  // ---- OneEuroFilter ----
  const pitchSeq = (n, jump) => Array.from({ length: n }, (_, i) => [r4(60 + (i > n / 2 ? jump : 0) + 0.4 * Math.sin(i * 0.7) + 0.2 * noise()), 0.02]);
  add('OneEuroFilter', {}, pitchSeq(80, 5));
  add('OneEuroFilter', { minCutoff: 0.3, beta: 0.5 }, pitchSeq(60, -12));
  add('OneEuroFilter', { dCutoff: 3 }, [[60, 0.02], [61, 0], [62, -1], [63, 0.05], 'reset', [70, 0.02], [72, 0.5], [72, 0.001]]);
  add('OneEuroFilter', {}, ['reset', [1, 1]]);

  // ---- GapGate / BleedGate ----
  const gapOps = [];
  for (let i = 0; i < 160; i++) {
    const ref = r4(-30 + 10 * Math.sin(i * 0.1));
    const gap = i % 40 < 15;
    const lvl = gap ? r4(ref - 20 + 3 * noise()) : r4(ref - 20 + (i % 7 < 3 ? 15 : 2) + 2 * noise());
    gapOps.push([lvl, i % 23 === 0 ? -60 : ref, gap]);
    if (i === 120) gapOps.push('reset');
  }
  add('GapGate', {}, gapOps);
  add('GapGate', { margin: 4, maxLen: 30, quietRef: -40, percentile: 0.2 }, gapOps);
  add('GapGate', { percentile: 1 }, gapOps.slice(0, 60));
  add('GapGate', { percentile: 0.99 }, gapOps.slice(0, 60));
  const bleedOps = [];
  for (let i = 0; i < 150; i++) {
    const ref = r4(-25 + 8 * Math.sin(i * 0.13));
    const refMidi = 60 + (i % 12);
    const kind = i % 5;
    const mic = kind === 0 ? null : kind === 1 ? r4(refMidi + 7.2) : kind === 2 ? r4(refMidi + 12.3) : r4(refMidi - 0.2);
    const lvl = r4(ref - 18 + (i % 9 === 0 ? 20 : 0) + 2 * noise());
    bleedOps.push([lvl, i % 31 === 0 ? -70 : ref, mic, i % 17 === 0 ? null : refMidi]);
  }
  add('BleedGate', {}, bleedOps);
  add('BleedGate', { margin: 5, maxLen: 20, quietRef: -30 }, [...bleedOps.slice(0, 80), 'reset', ...bleedOps.slice(80)]);
  add('BleedGate', {}, [[-20, -25, 60.5, 72], [-20, -25, 59.45, 60], [-20, -25, 66, 60], [-20, -25, 54.1, 60]]);

  // ---- WaveMotion ----
  const waveOps = (n) => {
    const ops = [['step', 60, 0.016]];
    for (let i = 0; i < n; i++) ops.push(['step', 60 + (Math.floor(i / 15) % 3) * 7 - 4, r4(0.008 + 0.03 * rng.next()), i % 11 === 0 ? 2 : null]);
    ops.push(['place', 50], ['step', 74, 0.1, null], ['step', 74, 0, null], ['step', 30, 0.05, 3]);
    return ops;
  };
  add('WaveMotion', {}, waveOps(70));
  add('WaveMotion', { softCap: true }, waveOps(70));
  add('WaveMotion', { w1: 20, w2: 50, vmax: 10, softCap: false }, waveOps(40));
  add('WaveMotion', { vmax: 5, softCap: true }, waveOps(30));

  // ---- voiceProfile ----
  const vtFrames = (voiceDb, wob, clarity) => {
    const fr = [];
    for (let t = 0; t < 10.5; t += 0.05) {
      const tt = r4(t);
      if (tt < 2.3) fr.push({ t: tt, db: r4(-62 + 3 * noise()), midi: rng.next() < 0.1 ? r4(40 + 20 * rng.next()) : null });
      else if (tt < 6.1) fr.push({ t: tt, db: r4(voiceDb + 2 * noise()), midi: rng.next() < clarity ? r4(57 + wob * Math.sin(tt * 35) + 0.1 * noise()) : null });
      else fr.push({ t: tt, db: r4(voiceDb + 4 * noise()), midi: rng.next() < 0.8 ? r4(50 + 12 * Math.sin((tt - 6.2) * 1.5)) : null });
    }
    return fr;
  };
  const perfiles = [];
  for (const [v, w, c] of [[-30, 0.2, 0.9], [-50, 0.8, 0.7], [-58, 0.1, 0.95], [-25, 2, 0.2], [-40, 0, 1]]) {
    const fr = vtFrames(v, w, c);
    add('analyzeVoiceTest', fr, 1234567);
    perfiles.push(C.analyzeVoiceTest(fr, 1));
  }
  add('analyzeVoiceTest', [], 5);
  add('analyzeVoiceTest', [{ t: 3, db: -20, midi: null }, { t: 7, db: -20, midi: 60 }], 5);
  for (const p of perfiles) add('voiceSettings', p);
  add('voiceSettings', null);
  add('voiceSettings', { noiseDb: -70, voiceDb: -10, holdMidi: 60, wobble: 0.4, low: 50, high: 70, clarity: 0.5, at: 0 });

  // ---- SongCanceller ----
  const music = (n, sr) => Array.from({ length: n }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 220 * i) / sr) * (1 + 0.5 * Math.sin(i / 300)) + 0.15 * Math.sin((2 * Math.PI * 331 * i) / sr + 1) + 0.05 * noise());
  const scCase = (sr, maxDelay, secs, delay, gain, voice, block, refScale = 1, refLen = null) => {
    const n = Math.round(sr * secs);
    const ref = music(n, sr).map((x) => r4(x * refScale));
    const cap = ref.map((_, i) => r4((i >= delay ? gain * ref[i - delay] : 0) + voice * Math.sin((2 * Math.PI * 150 * i) / sr) * (Math.floor(i / 700) % 2) + 0.005 * noise()));
    add('SongCanceller', sr, maxDelay, cap, refLen === null ? ref : ref.slice(0, refLen), block, 9);
  };
  scCase(2000, null, 3, 37, 0.6, 0.2, 128);
  scCase(2000, 0.1, 2.5, 120, 0.8, 0, 500);
  scCase(2000, null, 2.2, 0, 1, 0.3, 333, 0.0001);
  scCase(8000, 0.05, 1.2, 200, 0.5, 0.1, 1024);
  scCase(6000, null, 0.8, 50, 0.7, 0.05, 256, 1, 2000);

  // ---- MicBleedCanceller ----
  const mbOps = (n, frames, lagFrames, gain, voice, extraOps = {}) => {
    const total = n * (frames + lagFrames);
    const sig = music(total, 8000).map(r4);
    const ops = [];
    for (let f = 0; f < frames; f++) {
      if (extraOps.reset === f) ops.push(['reset']);
      const refFrame = sig.slice((f + lagFrames) * n, (f + lagFrames + 1) * n);
      const micFrame = sig.slice(f * n, (f + 1) * n).map((x, i) => r4(gain * x * (1 + 0.1 * Math.sin(i / 9)) + voice * Math.sin((2 * Math.PI * 440 * (f * n + i)) / 8000) + 0.01 * noise()));
      if (!extraOps.noRef) ops.push(['ref', extraOps.silentRef ? refFrame.map(() => 0) : refFrame]);
      ops.push(['mic', micFrame]);
    }
    return ops;
  };
  add('MicBleedCanceller', {}, mbOps(128, 44, 2, 0.5, 0.1), 8);
  add('MicBleedCanceller', { keep: 10, tail: 4, minShare: 0, over: 1.5, q: 0.5, step: 0.1 }, mbOps(128, 34, 1, 0.8, 0.3), 8);
  add('MicBleedCanceller', { minShare: 50 }, mbOps(128, 32, 3, 0.4, 0.05), 6);
  add('MicBleedCanceller', {}, mbOps(128, 34, 0, 0.5, 0.2, { reset: 20 }), 6);
  add('MicBleedCanceller', {}, [...mbOps(64, 6, 1, 0.5, 0.1), ...mbOps(128, 6, 1, 0.5, 0.1)], 10);
  add('MicBleedCanceller', {}, mbOps(64, 6, 1, 0.5, 0.1, { noRef: true }), 10);
  add('MicBleedCanceller', {}, mbOps(64, 8, 1, 0.5, 0.1, { silentRef: true }), 10);

  // ---- ownVoice ----
  const ovFrames = [];
  for (let i = 0; i < 140; i++) {
    const pc = i % 50 < 5 ? -70 : r4(-30 + 8 * Math.sin(i * 0.4));
    const mode = Math.floor(i / 35) % 3;
    const mic = mode === 0 ? r4(pc - 15 + noise()) : mode === 1 ? r4(-20 + 6 * noise()) : r4(pc + 5 + 3 * Math.sin(i * 1.3));
    ovFrames.push([mic, pc, i % 3 === 0 ? 1 : 0]);
  }
  add('OwnVoiceGate', ovFrames);
  add('OwnVoiceGate', ovFrames.slice(0, 30).map(([m, p]) => [Math.round(m) + 0.5, p]));
  add('OwnVoiceTrack', ovFrames);
  add('OwnVoiceTrack', ovFrames.map(([m, p]) => [m, p, 0]));
  for (const d of [[], [0], [0.5, -0.5, 0.25], Array.from({ length: 50 }, () => Math.fround(noise() * 0.1)), Array.from({ length: 9 }, () => Math.fround(1e-7))]) add('rmsDb', d);
  const textos = [
    '', '   ', 'Gracias.', '¡Gracias por ver!', 'gracias por su atención', 'GRACIAS POR SU ATENCION', 'Thank you for watching!!', 'thanks', 'Bye.',
    'Subtítulos realizados por la comunidad de Amara.org', 'subtitulos hechos por X', 'Suscríbete al canal', '...', '…', 'mmm', 'hmm', 'ehm', 'Music', 'Música',
    'MÚSICA', 'música?', 'gracias amigo', 'Hola, ¿qué tal?', 'para', 'Para.', '¡Basta!', 'ya basta', 'cállate', 'Callate, Dyli', 'ok, para', 'okey stop', 'no, gracias',
    'vale cancela', 'cancelar', 'olvídalo', 'déjalo', 'ya está', 'listo', 'nada', 'eso es todo', 'ya no', 'detente', 'shhh', 'adiós', 'chao daily', 'chau',
    'para qué sirve esto', 'bueno, para', 'para dili', 'no para de llover hoy', 'stop\n', ' para　', 'pARA', 'mUsIc', 'ſtop', 'K', 'ok para ya basta dyli',
    'gracias ', 'Ｇracias', 'gracıas', 'subtítulos de amara.org \n x', 'stop stop', '¿para?',
  ];
  for (const t of textos) add('isHallucination', t), add('isStopPhrase', t);

  // ---- voiceCoach ----
  for (const [raw, target, tol] of [[60, 60, null], [48.3, 60, null], [72.9, 60, null], [36, 60, null], [41, 60, null], [55, 60, null], [61, 60, null], [59, 60, 0.5], [40.98, 60, 2], [66, 60, 6]]) add('classifyRead', raw, target, und(tol));
  const steps = [];
  for (let k = -5; k <= 6; k++) {
    const target = 55 + 2 * k;
    const readings = Array.from({ length: 70 }, (_, i) => {
      const x = rng.next();
      if (Math.abs(k) >= 5 && i > 30) return null;
      if (x < 0.15) return null;
      if (x < 0.25) return r4(target - 12 + 0.3 * noise());
      if (x < 0.3) return r4(target - 19 + 0.3 * noise());
      if (x < 0.33) return r4(target + 12.2);
      if (x < 0.35) return r4(target + 4);
      return r4(target + 0.4 * noise());
    });
    steps.push({ target, readings, hop: 0.02 });
  }
  for (const s of steps) add('judgeStep', s);
  add('judgeStep', { target: 60, readings: [], hop: 0.02 });
  add('buildVoiceFilter', 55, steps, 99);
  add('buildVoiceFilter', 60, [], 99);
  add('buildVoiceFilter', 50, steps.slice(0, 3).map((s) => ({ ...s, readings: s.readings.map((r) => (r === null ? null : r - 12)) })), 7);
  const vf = C.buildVoiceFilter(55, steps, 1);
  const vf2 = { ...C.buildVoiceFilter(48, [], 1), errors: { exact: 1, octDown: 0, octUp: 0.5, twoOctDown: 0.005, thirdDown: 0.2 } };
  for (const f of [vf, vf2]) for (const raw of [20, 30, 33, 36, 40, 45, 55, 66, 70, 76, 80, 84, 88, 92, 100, 110]) for (const prev of [null, 50, 70]) add('filterReading', raw, f, prev);
  const songFrames = (oct, bleedDb, voiceDb, n = 240) => {
    const fr = [];
    for (let i = 0; i < n; i++) {
      const t = r4(i * 0.05);
      const note = i % 80 < 50 ? 60 + (Math.floor(i / 10) % 5) : null;
      const sing = note !== null && i % 10 < 7;
      const refDb = i % 60 === 59 ? null : r4(-25 + 5 * Math.sin(i * 0.2));
      fr.push({ t, midi: sing ? r4(note + 12 * oct + 0.3 * noise()) : rng.next() < 0.03 ? 90 : null, db: r4((refDb ?? -60) + (sing ? voiceDb : bleedDb) + noise()), refDb, note });
    }
    return fr;
  };
  add('learnFromSong', vf, songFrames(-1, -15, 5), 'speakers', 3);
  add('learnFromSong', vf, songFrames(0, -30, 10), 'headphones', 3);
  add('learnFromSong', { ...vf, songOctave: 1, bleed: { speakers: { couplingDb: -3, voiceOverDb: 4, at: 1 } } }, songFrames(0, -30, 10, 40), 'headphones', 3);
  add('learnFromSong', vf2, songFrames(1, -10, 2), 'speakers', 4);
  add('learnFromSong', vf, [], 'speakers', 4);

  // ---- lyrics ----
  const W = (start, end, word, prob) => ({ start, end, word, ...(prob !== undefined ? { prob } : {}) });
  const frase = 'Hola mi amor, ¿cómo estás? Yo aquí pensando en ti todo el día y toda la noche sin parar de cantar';
  const heard = frase.split(' ').map((w, i) => W(r4(1 + i * 0.45 + (i > 8 ? 2 : 0)), r4(1 + i * 0.45 + 0.4 + (i > 8 ? 2 : 0)), i % 4 === 0 ? ` ${w}` : w, i % 3 ? r4(rng.next()) : undefined));
  const heard2 = [...heard.slice(10), W(5, 5.2, '  '), ...heard.slice(0, 10)];
  const segs = [
    { start: 0, end: 5, text: 'a', words: heard.slice(0, 7) },
    { start: 5, end: 20, text: 'b', words: heard2.slice(0, 14) },
  ];
  add('lyricLines', segs);
  add('lyricLines', segs, { maxWords: 3 });
  add('lyricLines', segs, { pause: 0.01, maxWords: 100 });
  add('lyricLines', []);
  const lines = C.lyricLines(segs);
  const chords = [];
  for (let t = 0, i = 0; t < 22; i++) {
    const d = [2, 1.5, 0.3, 3, 6][i % 5];
    chords.push({ start: r4(t), end: r4(t + d), symbol: ['C', 'G', 'Am', 'F', 'Dm7'][i % 5] });
    t += d;
  }
  add('lyricsWithChords', lines, chords);
  add('lyricsWithChords', lines, chords, { gap: 1 });
  add('lyricsWithChords', lines, chords.slice(3, 6));
  add('lyricsWithChords', lines, []);
  add('lyricsWithChords', [], chords);
  add('lyricsWithChords', [], []);
  add('lyricsWithChords', [{ start: 2, end: 3, words: [] }], chords);
  add('lyricsWithChords', [{ start: 30, end: 33, words: [] }], chords);
  add('lyricsWithChords', [{ start: 10, end: 12, words: [W(10, 10.5, 'uno'), W(11.5, 12, 'dos', 0.3)] }], [{ start: 10.4, end: 10.6, symbol: 'E' }, { start: 10.6, end: 11, symbol: 'B7' }, { start: 11.9, end: 14, symbol: 'A' }]);
  for (const [li, t] of [[0, 'Hola  amor mío'], [1, ''], [1, '   '], [2, 'una sola'], [0, 'ñandú café 𝄞 niño']]) add('retimeLine', lines[li] ?? lines[0], t);
  add('retimeLine', { start: 5, end: 5, words: [] }, 'a bb ccc');
  const typedTexts = [
    'Hola mi amor como estas\nYo aqui pensando en ti\r\ntodo el dia y toda la noche',
    'Hola amor, ¿cómo estás?\n\n  Yo allí pensando  en vos\ntodo el santo día\nsin parar de bailar',
    'completamente distinto texto nuevo\nnada que ver',
    '',
    ' \n ',
    'HOLA MI AMOR\rCÓMO ESTÁS',
    'Cómo estás',
  ];
  for (const t of typedTexts) add('alignLyrics', heard, t), add('alignLyrics', heard2, t);
  add('alignLyrics', [], 'una línea\ny otra');
  add('alignLyrics', [W(3, 2, 'x'), W(1, 1.5, 'y')], 'y x z');
  add('parseLrc', null);
  add('parseLrc', '');
  add('parseLrc', '[ar:Artista]\n[00:12.34] Primera línea ♪\n[00:10.00][01:02:50]Repetida <00:11.00>con<00:11.5> tiempos\r\n[00:20]\n[3:05.5] última\nsin etiqueta\n[00:15.2]   ♫  ');
  for (const t of ['hola mundo', '君の名は。', 'こんにちは世界', 'カタカナとひらがな漢字', '東京タワーに行きたいです', 'ラーメン食べたい！ OK', '々々々', '「東京」', 'abc 日本語テキスト def', '  ', '漢字漢字漢字漢字漢字', 'ひらがなひらがな', '𠀋𠀌𠀍𠀎𠀏']) add('lyricTokens', t);
  const lrc = '[00:01.00]Hola mi amor, ¿cómo estás?\n[00:05.00]Yo aquí pensando en ti\n[00:09.00]\n[00:12.00]Todo el día y toda la noche\n[00:16.00]sin parar de cantar';
  add('fitOfficialLyrics', { syncedLyrics: lrc }, heard);
  add('fitOfficialLyrics', { syncedLyrics: lrc }, heard, { duration: 30 });
  add('fitOfficialLyrics', { syncedLyrics: lrc }, []);
  add('fitOfficialLyrics', { syncedLyrics: lrc.replace(/\[00:/g, '[00:1') }, heard);
  add('fitOfficialLyrics', { syncedLyrics: '', plainLyrics: 'Hola mi amor, ¿cómo estás?\n♪\nYo aquí pensando en ti\ntodo el día — y toda la noche' }, heard);
  add('fitOfficialLyrics', { plainLyrics: 'Hola mi amor' }, []);
  add('fitOfficialLyrics', { plainLyrics: 'algo — distinto ¿?\nmás' }, heard, { duration: 3 });
  add('fitOfficialLyrics', { syncedLyrics: '[00:01]\n[00:02]' }, heard);
  add('fitOfficialLyrics', {}, heard);
  const jp = [W(1, 2, '君の'), W(2, 3, '名は'), W(3.5, 5, '東京タワー'), W(5, 6, 'に行きたい')];
  add('fitOfficialLyrics', { syncedLyrics: '[00:01.00]君の名は\n[00:03.40]東京タワーに行きたい！\n[00:07.00]㋐ … ¡'}, jp);
  add('fitOfficialLyrics', { plainLyrics: '君の名は。\n東京タワー' }, jp);
  add('lyricsDataLines', { segments: segs });
  add('lyricsDataLines', { segments: segs, source: 'whisper' });
  add('lyricsDataLines', { segments: [...segs, { start: 30, end: 31, text: '', words: [] }], source: 'lrclib' });

  // ---- drums ----
  const drumSignal = (sr, secs, bpm, pattern) => {
    const n = Math.round(sr * secs);
    const x = new Array(n).fill(0);
    const beat = (60 / bpm) * sr;
    let k = 0;
    for (let at = Math.round(sr * 0.25); at < n; at += Math.round(beat / 2), k++) {
      const kind = pattern[k % pattern.length];
      if (kind === '-') continue;
      let prev = 0;
      for (let i = 0; i < sr * 0.12 && at + i < n; i++) {
        const env = Math.exp(-i / (sr * (kind === 'c' ? 0.03 : 0.04)));
        const nz = noise();
        let v;
        if (kind === 'k') v = 0.8 * Math.sin((2 * Math.PI * 55 * i) / sr);
        else if (kind === 's') v = 0.3 * Math.sin((2 * Math.PI * 190 * i) / sr) + 0.5 * (nz - 0.5 * prev);
        else if (kind === 't') v = 0.6 * Math.sin((2 * Math.PI * 110 * i) / sr) + 0.3 * Math.sin((2 * Math.PI * 400 * i) / sr);
        else v = 0.9 * (nz - prev);
        prev = nz;
        x[at + i] += env * v;
      }
    }
    return x.map((v) => r3(v + 0.001 * noise()));
  };
  add('DrumDetector', drumSignal(16000, 2.6, 120, ['k', 'c', 's', 'c', 'k', 'k', 's', 't']), 16000, 2048, 800, null);
  add('DrumDetector', drumSignal(16000, 1.6, 100, ['k', '-', 's', 'c', 't', 'c']), 16000, 2048, 800, [0, 3, -2, 40]);
  add('DrumDetector', drumSignal(48000, 1.2, 200, ['k', 'c', 's', 'c', 't', 's']), 48000, 4096, 2400, [0, 0, -30]);
  add('DrumDetector', drumSignal(8000, 0.5, 140, ['c', 'c', 'k']), 8000, 300, 300, [0, 0, -30]);
  const hitsAt = (bpm, n, jit, kinds) => Array.from({ length: n }, (_, i) => ({ timeMs: r4(1000 + (i * 30000) / bpm + jit * noise()), kind: kinds[i % kinds.length], level: 0.1 }));
  for (const [bpm, n, jit, kinds] of [
    [120, 16, 0, ['kick', 'snare']], [90, 12, 8, ['kick', 'cymbal', 'snare', 'cymbal']], [170, 30, 4, ['cymbal']], [65, 9, 15, ['tom', 'kick']],
    [110, 6, 0, ['kick']], [200, 20, 2, ['snare', 'kick']], [140, 5, 0, ['kick']], [300, 8, 0, ['kick']],
  ]) add('estimateTempo', hitsAt(bpm, n, jit, kinds));
  add('estimateTempo', hitsAt(120, 10, 3, ['kick']).reverse());
  add('estimateTempo', []);
  return casos;
};
