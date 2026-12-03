// Casos de paridad del grupo «listen»: analysis/pitch, listen, songChords, take, pianoPractice, songBleed.
// Las señales son sintéticas y se describen en JSON (synth): senos con armónicos, vibrato, ataques,
// ruido con createRNG de semilla fija. Rust genera la misma señal (src/api/listen.rs) y la guarda en f32,
// como el Float32Array de aquí, así que la entrada es idéntica muestra a muestra.

const hz = (m) => 440 * 2 ** ((m - 69) / 12);
/** [freq, amp, nh, roll, start, decay, vibRate, vibCents, stop] */
const tone = (m, amp = 0.2, nh = 6, roll = 0.6, start = 0, decay = 0, vr = 0, vc = 0, stop = 0) => [hz(m), amp, nh, roll, start, decay, vr, vc, stop];
const chordTones = (midis, opts = {}) => midis.map((m) => tone(m, opts.amp ?? 0.12, opts.nh ?? 6, opts.roll ?? 0.6, opts.start ?? 0, opts.decay ?? 0, 0, 0, opts.stop ?? 0));
const detune = (tones, cents) => tones.map((t) => [t[0] * 2 ** (cents / 1200), ...t.slice(1)]);

function synth(C, spec) {
  const { sr, n, tones = [], noise = 0, seed = 1, drive = 0 } = spec;
  const out = new Float32Array(n);
  const rng = C.createRNG(seed ?? 1);
  const ph = new Float64Array(tones.length);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let x = 0;
    for (let k = 0; k < tones.length; k++) {
      const [freq, amp, nh = 1, roll = 0.5, start = 0, decay = 0, vibRate = 0, vibCents = 0, stop = 0] = tones[k];
      if (t < start || (stop > 0 && t >= stop)) continue;
      const f = vibCents !== 0 ? freq * Math.pow(2, (vibCents * Math.sin(2 * Math.PI * vibRate * t)) / 1200) : freq;
      ph[k] += (2 * Math.PI * f) / sr;
      const env = amp * Math.exp(-decay * (t - start));
      let g = 1;
      for (let h = 1; h <= nh; h++) {
        x += env * g * Math.sin(h * ph[k]);
        g *= roll;
      }
    }
    if (drive > 0) x = Math.tanh(drive * x) / Math.tanh(drive);
    if (noise > 0) x += noise * (2 * rng.next() - 1);
    out[i] = x;
  }
  return out;
}

function filterOf(C, spec) {
  if (spec == null) return undefined;
  if (spec === 'basic') return C.basicChordsFilter;
  if (spec.key) return C.keyChordsFilter(spec.key);
  throw new Error('filtro desconocido');
}


export const extra = {
  keyChordsFilterOn: (C) => (k, pairs) => {
    const f = C.keyChordsFilter(k);
    return pairs.map(([r, t]) => f(r, t));
  },
  chordFromPitchWeightsFiltered: (C) => (w, bass, key, filter) => C.chordFromPitchWeights(w, bass, { key: key ?? undefined, filter: filterOf(C, filter) }),
  synth: (C) => (spec) => synth(C, spec),
  synthPitch: (C) => (spec, ends, len, range) => {
    const s = synth(C, spec);
    return ends.map((e) => C.estimatePitch(s.subarray(e - len, e), spec.sr, range ?? undefined));
  },
  synthSpectrum: (C) => (spec) => C.magnitudeSpectrum(synth(C, spec)),
  synthOnset: (C) => (spec, hop) => C.onsetEnvelope(synth(C, spec), spec.sr, hop ?? undefined),
  synthBeats: (C) => (spec, hop, bpm) => C.trackBeats(C.onsetEnvelope(synth(C, spec), spec.sr, hop), hop, bpm, spec.n / spec.sr),
  synthAnalyze: (C) => (spec, size, ends, options, filter) => {
    const s = synth(C, spec);
    const o = { ...(options ?? {}), filter: filterOf(C, filter) };
    return ends.map((e) => C.analyzeFrame(s.subarray(e - size, e), spec.sr, o));
  },
  synthListen: (C) => (spec, size, hop, aopts, topts, uopts, filter, holdMs) => {
    const s = synth(C, spec);
    const f = filterOf(C, filter);
    const ao = { ...(aopts ?? {}), filter: f };
    const uo = { ...(uopts ?? {}), filter: f };
    const tracker = new C.ChordTracker(topts ?? undefined);
    const gate = new C.ProgressionGate(holdMs ?? undefined);
    const melody = new C.MelodyTracker();
    const out = [];
    for (let end = size; end <= s.length; end += hop) {
      const frame = C.analyzeFrame(s.subarray(end - size, end), spec.sr, ao);
      const t = (end / spec.sr) * 1000;
      const state = tracker.update(frame, t, uo);
      const g = gate.update(frame, state, t, uo.instrument);
      const m = melody.update(frame, t);
      out.push({ s: state, g, m, o: melody.lastNoteOnsetMs });
    }
    return out;
  },
  trackerOps: (C) => (topts, list) => {
    const tr = new C.ChordTracker(topts ?? undefined);
    return list.map((op) => {
      if (op[0] === 'forget') return tr.forgetLastCommit(), null;
      if (op[0] === 'reset') return tr.reset(), null;
      return tr.update(op[1], op[2], { ...(op[3] ?? {}), filter: filterOf(C, op[4]) });
    });
  },
  gateOps: (C) => (holdMs, list) => {
    const g = new C.ProgressionGate(holdMs ?? undefined);
    return list.map((op) => {
      if (op[0] === 'forget') return g.forgetLastCommit(), null;
      if (op[0] === 'reset') return g.reset(), null;
      const state = { chord: op[3] ?? null, alternatives: [], commit: null, commitNotes: [], commitOnsetMs: 0, confirming: 0, onset: false, belowFloor: op[4] ?? false, heard: [] };
      return g.update(op[1], state, op[2], op[5] ?? undefined);
    });
  },
  melodyOps: (C) => (list) => {
    const m = new C.MelodyTracker();
    return list.map((op) => {
      if (op[0] === 'reset') return m.reset(), null;
      const r = m.update(op[1], op[2]);
      return [r, m.lastNoteOnsetMs];
    });
  },
  practiceOps: (C) => (chords, list) => {
    const p = new C.ProgressionPractice(chords);
    const frames = list.map(([heard, onset, t]) => p.update(heard, onset, t));
    return { frames, stats: p.stats() };
  },
  pianoScorerOps: (C) => (steps, list) => {
    const s = new C.PianoScorer(steps);
    const out = list.map((op) => {
      switch (op[0]) {
        case 'press': return s.pressAt(op[1], op[2], op[3] ?? undefined);
        case 'advance': return s.advance(op[1]);
        case 'wrong': return s.wrongWhileWaiting(), null;
        case 'complete': return s.completeWaiting(op[1]);
        case 'done': return s.done;
        default: return s.result();
      }
    });
    return { out, score: s.score, combo: s.combo, bestCombo: s.bestCombo, wrong: s.wrong };
  },
  micEarOps: (C) => (list) => {
    const ear = new C.MicPianoEar();
    return list.map((op) => (op[0] === 'reset' ? (ear.reset(), null) : ear.hear(op[1], op[2], op[3] ? new Set(op[3]) : undefined)));
  },
  bleedOps: (C) => (keep, tolerance, threshold, list) => {
    const g = new C.SongBleedGate(keep ?? undefined, tolerance ?? undefined, threshold ?? undefined);
    return list.map((op) => {
      if (op[0] === 'ref') return g.pushReference(synth(C, op[1]), op[1].sr), null;
      if (op[0] === 'reset') return g.reset(), null;
      return g.judge(synth(C, op[1]), op[1].sr, op[2]);
    });
  },
  noteChromaAtCursor: (C) => (notes, ts, window) => {
    const cursor = { i: 0 };
    return ts.map((t) => ({ chroma: C.noteChromaAt(notes, t, cursor, window ?? undefined), cursor: cursor.i }));
  },
};

/** FrameAnalysis a mano, para los trackers con entradas exactas. */
function mkFrame(o) {
  const notes = (o.notes ?? []).map(([midi, strength]) => ({ midi, frequency: hz(midi), cents: 0, strength }));
  const chroma = new Array(12).fill(0);
  for (const n of notes) chroma[((n.midi % 12) + 12) % 12] += n.strength;
  const f = {
    rms: o.rms ?? 0.05,
    rmsShort: o.rmsShort ?? o.rms ?? 0.05,
    tuningCents: o.tuning ?? 0,
    notes,
    chroma: o.chroma ?? chroma,
    allMidis: o.allMidis ?? notes.map((n) => n.midi),
    attackOffsetMs: o.attackOffsetMs ?? 30,
    attackRise: o.attackRise ?? 1,
    candidates: [],
    lowestNote: notes[0]?.midi ?? null,
    pitch: o.pitch ?? null,
    newNote: o.newNote ?? null,
  };
  if (o.distortion !== undefined) f.distortion = o.distortion;
  return f;
}

export default (C) => {
  const casos = [];
  // serde_json (sin float_roundtrip) puede leer con 1 ulp de error un número de 17 cifras: toda entrada
  // decimal se redondea a 15 cifras significativas, que se leen exactas, y TS recibe ese mismo valor.
  // Las muestras para funciones que aceptan ArrayLike<number> pasan a lista normal (y se redondean);
  // los Float32Array de onsetEnvelope/trackBeats se quedan como están (Rust los lee como f32, exacto).
  const PLANO = new Set(['estimatePitch', 'analyzeFrame', 'magnitudeSpectrum']);
  const limpio = (v, plano) => {
    if (typeof v === 'number') return Number.isFinite(v) && !Number.isInteger(v) ? Number(v.toPrecision(15)) : v;
    if (plano && v instanceof Float32Array) return Array.from(v, (x) => limpio(x));
    if (Array.isArray(v)) return v.map((x) => limpio(x, plano));
    if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, limpio(x, plano)]));
    return v;
  };
  const add = (fn, ...args) => casos.push([fn, ...args.map((a) => limpio(a, PLANO.has(fn)))]);
  const rng = C.createRNG(20260);
  const N = (l, a = 0) => ({ letter: l, accidental: a });
  const keys = [C.key(N('C'), 'major'), C.key(N('A'), 'minor'), C.key(N('E', -1), 'major'), C.key(N('F', 1), 'minor'), C.key(N('B'), 'major'), C.key(N('D'), 'minor')];

  /* ---------------- pitch ---------------- */
  // Muestras directas (señal corta a 8 kHz).
  for (const [m, extraTones, noise] of [[57, [], 0], [45, [], 0.01], [64, [tone(71, 0.2)], 0], [52, [], 0], [69, [], 0.2]]) {
    const s = synth(C, { sr: 8000, n: 600, tones: [tone(m, 0.3, 5, 0.5), ...extraTones], noise, seed: m });
    add('estimatePitch', s, 8000);
  }
  add('estimatePitch', new Float32Array(600), 8000);
  add('estimatePitch', [], 44100);
  add('estimatePitch', synth(C, { sr: 8000, n: 200, tones: [tone(57)] }), 8000);
  add('estimatePitch', synth(C, { sr: 8000, n: 900, tones: [tone(40, 0.3, 4)] }), 8000, { minHz: 38, maxHz: 450, windowSeconds: 0.05 });
  add('estimatePitch', synth(C, { sr: 8000, n: 600, tones: [tone(81, 0.3, 3)] }), 8000, { minHz: 190, maxHz: 3200, windowSeconds: 0.0215 });
  const ranges = [undefined, { minHz: 38, maxHz: 450, windowSeconds: 0.05 }, { minHz: 31, maxHz: 2700, windowSeconds: 0.045 }, { minHz: 190, maxHz: 1400, windowSeconds: 0.0215 }];
  for (const sr of [16000, 22050, 44100, 48000, 96000]) {
    for (const m of [33, 40, 47, 57, 64, 76, 88, 95]) {
      const n = Math.round(sr * 0.25);
      const ends = [Math.round(sr * 0.1), Math.round(sr * 0.18), n];
      for (const [ri, range] of ranges.entries()) {
        if ((m + ri + sr) % 3 !== 0 && ri > 0) continue;
        add('synthPitch', { sr, n, tones: [tone(m, 0.25, 6, 0.7, 0, 1.5)], noise: 0.002, seed: m + sr }, ends, Math.round(sr * 0.1), range ?? null);
      }
    }
    const n = Math.round(sr * 0.2);
    // Fundamental débil (octava falsa), vibrato, dos notas, ruido solo, casi mudo, saturada.
    add('synthPitch', { sr, n, tones: [tone(45, 0.02, 1), [hz(57), 0.3, 5, 0.7]] }, [n], Math.round(sr * 0.1), null);
    add('synthPitch', { sr, n, tones: [tone(62, 0.3, 5, 0.6, 0, 0, 5.5, 40)] }, [Math.round(sr * 0.12), n], Math.round(sr * 0.1), null);
    add('synthPitch', { sr, n, tones: [tone(60, 0.2), tone(64, 0.2), tone(67, 0.2)] }, [n], Math.round(sr * 0.1), null);
    add('synthPitch', { sr, n, noise: 0.2, seed: 7 }, [n], Math.round(sr * 0.1), null);
    add('synthPitch', { sr, n, tones: [tone(57, 0.001)] }, [n], Math.round(sr * 0.1), null);
    add('synthPitch', { sr, n, tones: [tone(50, 0.5, 4)], drive: 6 }, [n], Math.round(sr * 0.1), null);
  }

  // Armónicos al azar (fundamental débil o ausente): pone a prueba la búsqueda de la octava real.
  for (let caso = 0; caso < 40; caso++) {
    const sr = [16000, 22050, 44100][caso % 3];
    const f0 = 70 + rng.next() * 400;
    const tones = [];
    for (let h = 1; h <= 8; h++) {
      const amp = h === 1 ? rng.next() * 0.15 : rng.next() < 0.3 ? 0 : rng.next() * 0.3;
      if (amp > 0) tones.push([f0 * h, amp, 1]);
    }
    const n = Math.round(sr * 0.1);
    add('synthPitch', { sr, n, tones, noise: rng.next() * 0.01, seed: caso }, [n], n, caso % 4 === 0 ? ranges[2] : null);
  }

  /* ---------------- espectro ---------------- */
  for (const len of [2, 4, 8, 64]) add('magnitudeSpectrum', Array.from({ length: len }, () => rng.next() * 2 - 1));
  for (const len of [0, 1, 3, 6, 100]) add('magnitudeSpectrum', new Array(len).fill(0.5));
  add('synthSpectrum', { sr: 8000, n: 256, tones: [tone(69, 0.5, 4)], noise: 0.05, seed: 3 });
  add('synthSpectrum', { sr: 44100, n: 1024, tones: [tone(45, 0.3), tone(64, 0.2)] });
  for (const sr of [8000, 44100, 48000, 60000, 60001, 96000]) add('recommendedFrameSize', sr);

  /* ---------------- perfiles y filtros ---------------- */
  add('LISTEN_PROFILES');
  for (const i of [undefined, 'electric', 'acoustic', 'bass', 'ukulele', 'charango', 'violin', 'piano', 'drums', 'theremin']) add('profileOf', i);
  add('PROGRESSION_HOLD_MS');
  const tipos = ['major', 'minor', 'dominant7', 'minor7', 'major7', 'sus2', 'sus4', 'power', 'diminished', 'add9', 'halfDiminished7', 'augmented'];
  for (const t of tipos) add('basicChordsFilter', 3, t);
  const pares = [];
  for (let r = 0; r < 12; r++) for (const t of tipos) pares.push([r, t]);
  for (const k of keys) add('keyChordsFilterOn', k, pares);

  /* ---------------- ortografía ---------------- */
  for (let pc = -13; pc < 26; pc += 1) {
    add('spellPitchClass', pc);
    for (const k of keys) if ((pc + 13) % 3 === 0) add('spellPitchClass', pc, k);
  }

  /* ---------------- acordes desde pesos ---------------- */
  const pesos = [];
  for (let i = 0; i < 60; i++) {
    const w = Array.from({ length: 12 }, () => (rng.next() < 0.6 ? 0 : rng.next()));
    pesos.push(w);
  }
  pesos.push(new Array(12).fill(0), [], [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0], [0, 0, 1, 0, 0, 0.5, 0, 0, 0, 1, 0, 0], [1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0.6, 0]);
  for (const [i, w] of pesos.entries()) {
    const bass = i % 4 === 0 ? null : Math.floor(rng.next() * 12);
    add('chordFromPitchWeights', w, bass);
    if (i % 3 === 0) add('chordFromPitchWeights', w, bass, { key: keys[i % keys.length] });
    if (i % 5 === 0) add('chordFromPitchWeightsFiltered', w, bass, null, 'basic');
    if (i % 7 === 0) add('chordFromPitchWeightsFiltered', w, bass, keys[1], { key: keys[i % keys.length] });
  }

  /* ---------------- candidatos → Chord ---------------- */
  const cands = [];
  for (let r = 0; r < 12; r++) for (const t of ['major', 'minor', 'dominant7', 'sus4', 'power', 'halfDiminished7']) cands.push({ root: r, type: t, bass: (r * 5) % 4 === 0 ? (r + 4) % 12 : r % 3 === 0 ? (r + 2) % 12 : null, score: 1, confidence: 0.5 });
  for (const [i, c] of cands.entries()) {
    add('candidateToChord', c);
    if (i % 2 === 0) add('candidateToChord', c, keys[i % keys.length]);
  }
  add('candidateToChord', { root: 0, type: 'inventado', bass: null, score: 0, confidence: 0 });

  /* ---------------- tutor y melodía ---------------- */
  const acordes = [C.chord(N('C'), 'major'), C.chord(N('A'), 'minor'), C.chord(N('G'), 'dominant7'), C.chord(N('E'), 'power'), C.chord(N('D'), 'sus4'), C.chord(N('B', -1), 'major7'), C.chord(N('F', 1), 'diminished')];
  const oidos = [
    [],
    [{ pc: 0, strength: 1 }, { pc: 4, strength: 0.8 }, { pc: 7, strength: 0.5 }],
    [{ pc: 0, strength: 1 }, { pc: 4, strength: 0.8 }],
    [{ pc: 0, strength: 1 }, { pc: 4, strength: 0.8 }, { pc: 7, strength: 0.5 }, { pc: 2, strength: 0.2 }],
    [{ pc: 0, strength: 1 }, { pc: 4, strength: 0.8 }, { pc: 7, strength: 0.5 }, { pc: 2, strength: 0.6 }],
    [{ pc: 9, strength: 1 }, { pc: 0, strength: 0.7 }, { pc: 4, strength: 0.6 }],
    [{ pc: 7, strength: 1 }, { pc: 11, strength: 0.4 }, { pc: 5, strength: 0.4 }, { pc: 2, strength: 0.4 }],
    [{ pc: 4, strength: 1 }, { pc: 11, strength: 0.9 }],
    [{ pc: 1, strength: 1 }],
  ];
  for (const c of acordes) for (const h of oidos) {
    add('checkAgainstChord', c, h);
    add('checkAgainstChord', c, h, 0.1);
  }
  for (const m of [-14, -1, 0, 4, 11, 40, 61, 70, 127]) {
    add('chordsWithNote', m, acordes);
    for (const [i, c] of acordes.entries()) add('judgeMelodyNote', m, c, keys[i % keys.length]);
  }
  const progs = [
    ['C', 'G', 'Am', 'F'], ['Am', 'F', 'C', 'G'], ['Em', 'C', 'G', 'D'], ['E', 'A', 'B7', 'E'], ['Dm', 'A7', 'Dm'], ['C5', 'F5', 'G5'], ['Bb', 'Gm', 'Eb', 'F'],
    ['F#m', 'D', 'A', 'E'], ['Cmaj7', 'Dm7', 'G7'], ['Bdim', 'C'], ['G'], ['Asus4', 'A', 'D'], [],
  ];
  for (const p of progs) add('estimateKeyFromChords', p.map((s) => C.parseChordSymbol(s)));

  /* ---------------- soloNote ---------------- */
  const pe = (midi, clarity, f = hz(midi)) => ({ midi, frequency: f, cents: 0, clarity });
  add('soloNote', mkFrame({ notes: [[57, 1], [69, 0.5]], pitch: pe(57, 0.95) }));
  add('soloNote', mkFrame({ notes: [[57, 1], [64, 0.5]], pitch: pe(57, 0.95) }));
  add('soloNote', mkFrame({ notes: [[57, 1]], pitch: pe(57, 0.5) }));
  add('soloNote', mkFrame({ notes: [], pitch: pe(40, 0.81) }));
  add('soloNote', mkFrame({ notes: [[45, 1]], pitch: pe(57, 0.9) }));
  add('soloNote', mkFrame({ notes: [[57, 1]] }));

  /* ---------------- analyzeFrame directo ---------------- */
  const dir = [
    { sr: 8000, n: 2048, tones: [tone(57, 0.3, 5)] },
    { sr: 8000, n: 2048, tones: chordTones([48, 52, 55, 60]) },
    { sr: 8000, n: 2048, tones: chordTones([45, 52, 57, 60, 64]), noise: 0.01, seed: 4 },
    { sr: 8000, n: 2048, tones: [tone(40, 0.3, 6)] },
    { sr: 8000, n: 2048 },
    { sr: 8000, n: 1024, tones: [tone(64, 0.0005)] },
  ];
  for (const [i, spec] of dir.entries()) {
    const s = synth(C, spec);
    add('analyzeFrame', s, spec.sr);
    if (i === 1) add('analyzeFrame', s, spec.sr, { key: keys[0], instrument: 'piano' });
    if (i === 3) add('analyzeFrame', s, spec.sr, { instrument: 'bass', tuningCents: 10 });
  }
  add('analyzeFrame', synth(C, { sr: 8000, n: 1000, tones: [tone(57)] }), 8000); // no es potencia de 2: lanza
  add('analyzeFrame', new Float32Array(1000), 8000); // silencio: no llega a la FFT
  add('analyzeFrame', [], 8000);

  /* ---------------- analyzeFrame con señales sintéticas ---------------- */
  const guitarra = [
    [48, 52, 55, 60, 64], [45, 52, 57, 60, 64], [43, 47, 50, 55, 59, 67], [40, 47, 52, 56, 59, 64], [50, 57, 62, 66], [43, 47, 50, 53, 55, 59],
    [40, 47, 52], [50, 57, 62, 67], [41, 48, 52, 57, 64], [47, 54, 57, 62, 66], [52, 59, 62, 67, 71], [45, 52, 55, 60, 64], [48, 55, 60, 62, 64],
    [40], [57], [64], [76], [52, 64], [45, 57, 69],
  ];
  const gsr = [22050, 44100, 48000];
  for (const [i, ch] of guitarra.entries()) {
    const sr = gsr[i % gsr.length];
    const size = 16384;
    const base = { sr, n: size, tones: chordTones(ch, { nh: 8, roll: 0.55 + (i % 3) * 0.1 }), noise: i % 4 === 0 ? 0.003 : 0, seed: i };
    add('synthAnalyze', base, size, [size], null, null);
    if (i % 3 === 0) add('synthAnalyze', base, size, [size], { key: keys[i % keys.length] }, 'basic');
    if (i % 4 === 1) add('synthAnalyze', { ...base, tones: detune(base.tones, -25) }, size, [size], null, { key: keys[0] });
    if (i % 5 === 2) add('synthAnalyze', { ...base, drive: 8 }, size, [size], null, null);
    if (i % 6 === 3) add('synthAnalyze', base, size, [size], { tuningCents: 30 }, null);
  }
  // Nota que entra sobre un acorde (nota nueva), y un ataque en las últimas muestras.
  for (const sr of [22050, 48000, 96000]) {
    const size = C.recommendedFrameSize(sr);
    const n = size + 8192;
    const t2 = (n - Math.round(sr * 0.06)) / sr;
    add('synthAnalyze', { sr, n, tones: [...chordTones([45, 52, 57, 60, 64], { decay: 1 }), tone(69, 0.25, 6, 0.6, t2)] }, size, [n - 4096, n], null, null);
    add('synthAnalyze', { sr, n, tones: [tone(57, 0.3, 6, 0.6, 0, 2), tone(62, 0.3, 6, 0.6, t2)] }, size, [n], null, null);
    add('synthAnalyze', { sr, n, tones: chordTones([48, 52, 55], { start: t2 }) }, size, [n], null, null);
  }
  // Otros instrumentos.
  const otros = [
    ['bass', [[28], [33], [40, 47, 52], [33, 40, 45, 49], [43]]],
    ['ukulele', [[67, 60, 64, 69], [69, 64, 60, 67], [67, 62, 65, 71], [72]]],
    ['charango', [[67, 72, 76, 69, 76], [69, 76, 81], [79]]],
    ['violin', [[67, 74], [76], [69, 76, 81], [88]]],
    ['piano', [[36, 48, 52, 55, 60, 64], [33, 45, 60, 64, 69], [60], [48, 60, 64, 67], [24, 36], [43, 55, 59, 62, 65, 71]]],
    ['drums', [[45, 52, 57]]],
  ];
  for (const [inst, chs] of otros) {
    for (const [i, ch] of chs.entries()) {
      const sr = [44100, 48000, 22050][i % 3];
      const size = 16384;
      const decayingHarm = inst === 'piano' || inst === 'violin' ? 0.5 : 0.65;
      const spec = { sr, n: size, tones: chordTones(ch, { nh: inst === 'bass' ? 5 : 7, roll: decayingHarm }), seed: i };
      add('synthAnalyze', spec, size, [size], { instrument: inst }, null);
      if (i === 0) add('synthAnalyze', spec, size, [size], { instrument: inst, key: keys[0] }, 'basic');
    }
  }
  add('synthAnalyze', { sr: 44100, n: 16384, tones: chordTones([48, 52, 55]) }, 16384, [16384], { silenceRms: 0.5 }, null);
  add('synthAnalyze', { sr: 44100, n: 16384, noise: 0.05, seed: 9 }, 16384, [16384], null, null);
  add('synthAnalyze', { sr: 44100, n: 16384, tones: [[30, 0.3, 1]] }, 16384, [16384], null, null);
  add('synthAnalyze', { sr: 44100, n: 1000, tones: [tone(57)] }, 1000, [1000], null, null);

  /* ---------------- trackers con audio sintético ---------------- */
  const strum = (midis, start, stop, amp = 0.1, decay = 0.8) => midis.map((m, k) => tone(m, amp, 7, 0.6, start + k * 0.012, decay, 0, 0, stop));
  const escenas = [
    // Do – Sol – Lam – Fa, guitarra, 48 kHz.
    { sr: 48000, dur: 4.2, tones: [...strum([48, 52, 55, 60, 64], 0.4, 1.4), ...strum([43, 47, 50, 55, 59, 67], 1.4, 2.4), ...strum([45, 52, 57, 60, 64], 2.4, 3.3), ...strum([41, 48, 53, 57, 60, 65], 3.3, 0)] },
    // Mismo acorde rasgueado dos veces, luego otro, 22,05 kHz.
    { sr: 22050, dur: 4.4, tones: [...strum([50, 57, 62, 66], 0.9, 2, 0.25), ...strum([50, 57, 62, 66], 2, 3, 0.25), ...strum([45, 52, 57, 61, 64], 3, 0, 0.25)], topts: { commitMs: 350, newNotesCommitMs: 350, commitAfterOnsetMs: 300 }, holdMs: 1500 },
    // Notas sueltas (melodía), 44,1 kHz.
    { sr: 44100, dur: 3.2, tones: [57, 60, 64, 64, 62, 60].map((m, k) => tone(m, 0.25, 6, 0.6, 0.3 + k * 0.45, 3, 0, 0, 0.3 + (k + 1) * 0.45 - 0.02)) },
    // Ukelele con filtro de tonalidad.
    { sr: 44100, dur: 3, tones: [...strum([67, 60, 64, 69], 0.3, 1.6, 0.12, 1.2), ...strum([67, 62, 65, 71], 1.6, 0, 0.12, 1.2)], uopts: { instrument: 'ukulele', key: keys[0] }, aopts: { instrument: 'ukulele' }, filter: { key: keys[0] } },
    // Piano: acorde y luego una nota que se apaga.
    { sr: 48000, dur: 3.5, tones: [...strum([36, 48, 52, 55, 60], 0.3, 2, 0.1, 1.5), tone(67, 0.2, 5, 0.5, 2.1, 2.5)], uopts: { instrument: 'piano' }, aopts: { instrument: 'piano' }, holdMs: 1000 },
    // Distorsión y ruido.
    { sr: 44100, dur: 3, tones: [...strum([40, 47, 52], 0.3, 1.5, 0.15, 0.3), ...strum([45, 52, 57], 1.5, 0, 0.15, 0.3)], drive: 7, noise: 0.004, filter: 'basic' },
    // Bajo con vibrato.
    { sr: 22050, dur: 3.6, tones: [tone(33, 0.6, 5, 0.6, 0.9, 1, 5, 20, 1.8), tone(40, 0.6, 5, 0.6, 1.8, 1, 5, 20, 2.6), tone(45, 0.6, 5, 0.6, 2.6, 1), tone(52, 0.4, 5, 0.6, 2.6, 1), tone(57, 0.4, 5, 0.6, 2.6, 1)], uopts: { instrument: 'bass' }, aopts: { instrument: 'bass' } },
    // Silencio y ruido bajo (no debe capturar nada).
    { sr: 22050, dur: 2.5, tones: [], noise: 0.0015 },
  ];
  for (const e of escenas) {
    const n = Math.round(e.sr * e.dur);
    const size = C.recommendedFrameSize(e.sr);
    const hop = Math.round(e.sr * 0.05);
    add('synthListen', { sr: e.sr, n, tones: e.tones, noise: e.noise ?? 0, seed: 11, drive: e.drive ?? 0 }, size, hop, e.aopts ?? null, e.topts ?? null, e.uopts ?? null, e.filter ?? null, e.holdMs ?? null);
  }

  /* ---------------- trackers con frames exactos ---------------- */
  const C_ = [[48, 1], [52, 0.6], [55, 0.5], [60, 0.4]];
  const G_ = [[43, 1], [47, 0.6], [50, 0.5], [55, 0.4], [59, 0.3]];
  const Am = [[45, 1], [52, 0.6], [57, 0.5], [60, 0.4], [64, 0.3]];
  const seq = [];
  let t = 0;
  for (let i = 0; i < 12; i++, t += 50) seq.push(['u', mkFrame({ rms: 0.0004, rmsShort: 0.0004 }), t]);
  const bloque = (notes, k, first) => {
    for (let i = 0; i < k; i++, t += 50) {
      const atk = i === 0 ? { attackRise: 8, attackOffsetMs: 40, rmsShort: 0.2 } : {};
      seq.push(['u', mkFrame({ notes, rms: first && i === 0 ? 0.08 : 0.06 * Math.exp(-i / 40), ...atk }), t]);
    }
  };
  bloque(C_, 25, true);
  bloque(G_, 25, false);
  seq.push(['forget']);
  bloque(G_, 10, false);
  bloque(Am, 30, false);
  bloque([[45, 1], [57, 0.2]], 20, false);
  for (let i = 0; i < 30; i++, t += 50) seq.push(['u', mkFrame({ rms: 0.0003, rmsShort: 0.0003 }), t]);
  seq.push(['reset']);
  t = 0;
  bloque(Am, 20, true);
  add('trackerOps', null, seq);
  add('trackerOps', { voteMs: 400, commitMs: 300, newNotesCommitMs: 500, commitAfterOnsetMs: 200 }, seq.map((op) => (op[0] === 'u' ? [...op, { key: keys[1] }, 'basic'] : op)));
  add('trackerOps', null, seq.map((op) => (op[0] === 'u' ? [...op, { instrument: 'piano' }] : op)));
  add('trackerOps', null, seq.map((op) => (op[0] === 'u' ? [...op, { instrument: 'ukulele' }] : op)));
  // Afinación que cambia, distorsión alta y ataques fuertes.
  const raro = [];
  for (let i = 0; i < 60; i++) raro.push(['u', mkFrame({ notes: i < 30 ? C_ : Am, rms: 0.05, tuning: (i * 7) % 40 - 20, distortion: i % 2 ? 0.9 : 0.2, attackRise: i % 9 === 0 ? 12 : 1, attackOffsetMs: 60, rmsShort: i % 9 === 0 ? 0.3 : 0.05 }), i * 50]);
  add('trackerOps', null, raro);

  // ProgressionGate con estados dados.
  const cand = (root, type, bass = null, confidence = 0.8) => ({ root, type, bass, score: 3, confidence });
  const gseq = [];
  for (let i = 0; i < 80; i++) {
    const chord = i < 5 ? null : i < 40 ? cand(0, i % 7 === 0 ? 'major7' : 'major', null, 0.7 + (i % 3) * 0.1) : i < 45 ? cand(7, 'major') : cand(9, 'minor', i % 2 ? 4 : null, 0.5);
    const fr = mkFrame({ notes: i < 40 ? C_ : Am, rms: i % 13 === 0 ? 0.001 : 0.05, distortion: i % 11 === 0 ? 0.8 : undefined });
    gseq.push(['u', fr, i * 50, chord, i % 17 === 0]);
    if (i === 60) gseq.push(['forget']);
  }
  add('gateOps', null, gseq);
  add('gateOps', 1500, gseq);
  add('gateOps', 800, [...gseq.slice(0, 50), ['reset'], ...gseq.slice(50)]);
  // Piano: la nota sola de un acorde que se apaga no reinicia la cuenta.
  const pseq = [];
  for (let i = 0; i < 70; i++) pseq.push(['u', mkFrame({ notes: [[60, 1], [64, 0.3]], pitch: pe(60, 0.95), newNote: i % 20 === 0 ? 60 : null }), i * 50, cand(0, 'major'), false, i % 2 ? 'piano' : 'electric']);
  add('gateOps', null, pseq);

  // MelodyTracker con frames dados.
  const mseq = [];
  const notasM = [57, 57, 60, 62, 62, 64, 59];
  t = 0;
  for (let i = 0; i < 12; i++, t += 50) mseq.push(['u', mkFrame({ rms: 0.0005, rmsShort: 0.0005 }), t]);
  for (const [k, m] of notasM.entries()) {
    for (let i = 0; i < 9; i++, t += 50) {
      const atk = i === 0 ? { attackRise: 9, attackOffsetMs: 30 + k * 5, rmsShort: 0.12 } : { rmsShort: 0.04 };
      const pitch = k % 3 === 2 ? null : pe(m, i < 2 ? 0.7 : 0.92);
      mseq.push(['u', mkFrame({ notes: [[m, 1], [m + 12, 0.3]], rms: 0.05, pitch, newNote: k % 3 === 1 && i < 3 ? m : null, ...atk }), t]);
    }
  }
  mseq.push(['reset']);
  for (let i = 0; i < 10; i++, t += 50) mseq.push(['u', mkFrame({ notes: [[52, 0.6], [55, 1]], rms: 0.06, attackRise: i === 0 ? 10 : 1, rmsShort: i === 0 ? 0.2 : 0.05 }), t]);
  add('melodyOps', mseq);

  /* ---------------- songChords ---------------- */
  const golpes = (bpm, dur, off = 0.05) => {
    const out = [];
    for (let b = off; b < dur; b += 60 / bpm) out.push([180, 0.7, 3, 0.5, b, 25, 0, 0, b + 0.2]);
    return out;
  };
  for (const [sr, bpm, dur] of [[4000, 120, 3], [8000, 97, 4], [2000, 140, 5]]) {
    const spec = { sr, n: Math.round(sr * dur), tones: golpes(bpm, dur), noise: 0.002, seed: bpm };
    add('synthOnset', spec, 0.01);
    add('synthOnset', spec, 0.023);
    add('synthBeats', spec, 0.01, bpm);
    add('synthBeats', spec, 0.01, bpm * 1.04);
    add('synthBeats', spec, 0.02, 0);
  }
  add('onsetEnvelope', synth(C, { sr: 1000, n: 300, tones: golpes(150, 0.3) }), 1000);
  add('onsetEnvelope', new Float32Array(5), 1000, 0.01);
  const ons = new Float32Array(200);
  for (let i = 0; i < 200; i++) ons[i] = (i % 25 === 3 ? 1 : 0) + rng.next() * 0.05;
  add('trackBeats', ons, 0.01, 120, 2);
  add('trackBeats', ons, 0.01, NaN, 2);
  add('trackBeats', ons, 0, 120, 2);
  add('trackBeats', ons, 0.01, Infinity, 2);
  add('trackBeats', ons, 0.01, 95.5, 1.7);
  add('songTuning', []);
  add('songTuning', [{ cents: 10, weight: 1 }, { cents: -45, weight: 0.4 }, { cents: 48, weight: 0.9 }]);
  add('songTuning', [{ cents: 25, weight: 0 }]);
  add('songTuning', Array.from({ length: 30 }, () => ({ cents: rng.next() * 100 - 50, weight: rng.next() })));
  for (const [d, p] of [[3, undefined], [0, undefined], [2.2, 0.37], [-1, 0.5], [1.1, 0.1]]) add('regularBeats', d, p);
  const notasNN = [];
  for (let i = 0; i < 40; i++) notasNN.push([i * 0.25, i * 0.25 + 0.2 + (i % 5) * 0.3, 40 + ((i * 7) % 30), (i % 4) * 0.2]);
  add('noteChromaAtCursor', notasNN, [0, 0.3, 1, 2.5, 4.9, 5, 9, 12], 0.1);
  add('noteChromaAtCursor', notasNN, [0.5, 6, 7], 0.3);
  add('noteChromaAt', notasNN, 3.1, { i: 0 });
  add('noteChromaAt', notasNN, 3.1, { i: 5 }, 0.5);
  for (let i = 0; i < 6; i++) add('keyFromChroma', Array.from({ length: 12 }, () => rng.next()));
  add('keyFromChroma', new Array(12).fill(1));
  add('keyFromChroma', [5, 0, 2, 0, 3, 2, 0, 4, 0, 2, 0, 1]);

  // chordsFromAudio: cromagramas por pulso a partir de una progresión, con ruido.
  const tri = (root, minor) => [root, (root + (minor ? 3 : 4)) % 12, (root + 7) % 12];
  const progresiones = [
    { chords: [[0, false], [7, false], [9, true], [5, false]], beatsEach: 4, bpm: 100 },
    { chords: [[9, true], [5, false], [0, false], [7, false]], beatsEach: 2, bpm: 128 },
    { chords: [[4, true], [0, false], [7, false], [2, false]], beatsEach: 4, bpm: 90, silenceEnd: 6 },
    { chords: [[2, false], [7, false], [9, false], [7, false]], beatsEach: 3, bpm: 75, power: true },
    { chords: [[10, false], [7, true], [3, false], [5, false]], beatsEach: 4, bpm: 110, pickup: 2 },
  ];
  for (const [pi, p] of progresiones.entries()) {
    const period = 60 / p.bpm;
    const nBeats = p.chords.length * p.beatsEach * 2 + (p.silenceEnd ?? 0) + (p.pickup ?? 0);
    const beats = Array.from({ length: nBeats }, (_, i) => 0.3 + i * period + (rng.next() - 0.5) * 0.02);
    const frames = [];
    for (let tt = 0; tt < beats[nBeats - 1] + period; tt += 0.1) {
      const bi = Math.max(0, beats.findLastIndex((b) => b <= tt) - (p.pickup ?? 0));
      const ci = Math.floor(bi / p.beatsEach) % p.chords.length;
      const silent = p.silenceEnd && bi >= nBeats - (p.pickup ?? 0) - p.silenceEnd;
      const [root, minor] = p.chords[ci];
      const chroma = Array.from({ length: 12 }, () => rng.next() * 0.15);
      if (!silent) for (const [k, pc] of tri(root, minor).entries()) if (!(p.power && k === 1)) chroma[pc] += 1 - k * 0.15;
      if (!silent && p.power) chroma[(root + 3) % 12] += 0.5, (chroma[(root + 4) % 12] += 0.5);
      frames.push({ time: Math.round(tt * 1000) / 1000, chroma, bass: silent ? null : rng.next() < 0.8 ? root : (root + 7) % 12, rms: silent ? 0.0001 : 0.1 + rng.next() * 0.05 });
    }
    add('chordsFromAudio', frames, beats);
    add('chordsFromAudio', frames, beats, { beatsPerBar: 3, changePenalty: 0.5 });
    add('chordsFromAudio', frames, beats, { downbeat: pi + 1, bassWeight: 1.2 });
    if (pi === 0) {
      add('chordsFromAudio', frames.map((f) => ({ ...f, bass: null })), beats, { beatsPerBar: 2 });
      add('chordsFromAudio', [], beats);
      add('chordsFromAudio', frames, [1]);
      add('chordsFromAudio', frames.map((f) => ({ ...f, rms: 0, chroma: new Array(12).fill(0) })), beats);
    }
  }
  // Progresiones aleatorias: cambios a mitad de compás o fuera de él, terceras dudosas, bajo ruidoso.
  for (let caso = 0; caso < 12; caso++) {
    const nBeats = 24 + Math.floor(rng.next() * 20);
    const beats = Array.from({ length: nBeats }, (_, i) => 0.2 + i * 0.5);
    const porPulso = [];
    let cur = [Math.floor(rng.next() * 12), rng.next() < 0.4];
    for (let b = 0; b < nBeats; b++) {
      if (rng.next() < 0.35) cur = [Math.floor(rng.next() * 12), rng.next() < 0.4];
      porPulso.push(cur);
    }
    const frames = [];
    for (let tt = 0.2; tt < beats[nBeats - 1] + 0.5; tt += 0.125) {
      const b = Math.min(nBeats - 1, Math.floor((tt - 0.2) / 0.5));
      const [root, minor] = porPulso[b];
      const chroma = Array.from({ length: 12 }, () => rng.next() * 0.3);
      chroma[root] += 1;
      chroma[(root + 7) % 12] += 0.8;
      chroma[(root + (minor ? 3 : 4)) % 12] += 0.3 + rng.next() * 0.7;
      chroma[(root + (minor ? 4 : 3)) % 12] += rng.next() * 0.6;
      frames.push({ time: tt, chroma, bass: rng.next() < 0.3 ? null : rng.next() < 0.7 ? root : Math.floor(rng.next() * 12), rms: 0.05 + rng.next() * 0.1 });
    }
    add('chordsFromAudio', frames, beats, { changePenalty: 0.2 + rng.next() * 0.8, beatsPerBar: caso % 3 === 0 ? 3 : 4 });
  }
  const barras = [{ start: 0, end: 2, bar: 'C G' }, { start: 2, end: 4, bar: 'G' }, { start: 4, end: 6, bar: 'G Am' }, { start: 6.02, end: 8, bar: 'Am' }, { start: 9, end: 10, bar: '' }, { start: 10, end: 12, bar: 'F' }];
  add('barChordSegments', barras);
  add('barChordSegments', []);
  const pulsos = Array.from({ length: 32 }, (_, i) => 0.5 + i * 0.5 + (rng.next() - 0.5) * 0.02);
  add('neuralMeter', pulsos, pulsos.filter((_, i) => i % 4 === 1));
  add('neuralMeter', pulsos, pulsos.filter((_, i) => i % 3 === 0), 3);
  add('neuralMeter', pulsos, pulsos.filter((_, i) => i % 4 === 2).map((x) => x + 0.05));
  add('neuralMeter', pulsos, [1, 7, 100]);
  add('neuralMeter', pulsos.slice(0, 7), []);
  add('neuralMeter', pulsos, pulsos.filter((_, i) => i % 2 === 0));

  /* ---------------- take ---------------- */
  const chC = C.chord(N('C'), 'major');
  const chG = C.chord(N('G'), 'major');
  const chAm = C.chord(N('A'), 'minor');
  const tchords = [
    { chord: chG, played: [43, 47], beat: 4.3, length: 0 },
    { chord: chC, played: [48, 52], beat: 0.1, length: 0 },
    { chord: chC, played: [48], beat: 2.2, length: 0 },
    { chord: chAm, played: [45], beat: 7.9, length: 0 },
    { chord: chG, played: [], beat: 7.9, length: 0 },
  ];
  const tnotes = [
    { midi: 60, beat: 0.12, length: 0, fit: 'chord' },
    { midi: 62, beat: 0.4, length: 0, fit: 'scale' },
    { midi: 62, beat: 0.45, length: 0, fit: 'scale' },
    { midi: 61, beat: 3.7, length: 0, fit: 'outside' },
    { midi: 64, beat: 7.99, length: 0, fit: 'chord' },
    { midi: 67, beat: 15.8, length: 0, fit: 'chord' },
  ];
  const take = { bpm: 96, beatsPerBar: 4, bars: 2, chords: tchords, notes: tnotes };
  add('takeBeats', take);
  for (const ms of [0, 625, 1000, -200]) add('msToBeat', ms, 100, 96);
  for (const b of [0.12, 0.38, 2.5, -0.13, 7.99]) for (const g of [0, 0.25, 0.5, 1]) add('quantizeBeat', b, g);
  add('closeChordLengths', tchords, 8);
  add('closeChordLengths', [], 8);
  add('closeNoteLengths', tnotes, 8);
  add('closeNoteLengths', tnotes, 8, 0.5);
  for (const g of [0, 0.25, 0.5, 1]) add('quantizeTake', take, g);
  for (const b of [-1, 0.1, 2.2, 4.29999999, 100]) add('chordAtBeat', C.closeChordLengths(tchords, 8), b);
  add('uniformTakeChords', [{ chord: chC, played: [48] }, { chord: chG, played: [] }], 3, 8);
  add('uniformTakeChords', [], 3, 8);
  add('uniformTakeChords', [{ chord: chAm, played: [45] }], 2.5, 10);

  const heardOf = (c, extraPc) => [...new Set(c.notes.map(C.chroma))].map((pc) => ({ pc, strength: 0.9 })).concat(extraPc === undefined ? [] : [{ pc: extraPc, strength: 0.6 }]);
  const practica = [];
  let pt = 0;
  for (let r = 0; r < 3; r++) {
    for (const [i, c] of [chC, chG, chAm, C.chord(N('F'), 'major')].entries()) {
      for (let k = 0; k < 4; k++, pt += 100) practica.push([k < 1 ? [] : k === 1 && r === 1 ? heardOf(c, 1) : heardOf(c), k === 1, pt]);
      pt += 150 * (i + 1) + 100 * r;
    }
  }
  add('practiceOps', [chC, chG, chAm, C.chord(N('F'), 'major')], practica);
  add('practiceOps', [chC, C.chord(N('C'), 'major7')], [[heardOf(chC), true, 0], [heardOf(chC), false, 400], [heardOf(chC), false, 800], [heardOf(chC), true, 900], [heardOf(chC), false, 1300], [heardOf(chC), false, 1700]]);
  add('practiceOps', [chC], [[heardOf(chC), true, 0], [heardOf(chC), false, 300], [heardOf(chC), false, 700], [heardOf(chC), true, 800], [heardOf(chC), false, 1200]]);
  add('practiceOps', [], [[[], false, 0]]);
  add('practiceOps', [], [[heardOf(chC), false, 0]]);

  /* ---------------- pianoPractice ---------------- */
  add('PIANO_GRADE_LABEL');
  const steps = [
    { time: 1, midis: [60, 64, 67] },
    { time: 1.5, midis: [62] },
    { time: 2, midis: [64, 67] },
    { time: 2.1, midis: [65] },
    { time: 3, midis: [60, 72] },
    { time: 4, midis: [55] },
  ];
  add('pianoScorerOps', steps, [
    ['press', 0.5, 60], ['press', 0.97, 60], ['press', 1.02, 64], ['press', 1.1, 67], ['done'], ['advance', 1.2],
    ['press', 1.6, 62], ['press', 1.95, 76, true], ['press', 2.12, 64], ['press', 2.12, 65], ['press', 2.2, 67],
    ['advance', 3.5], ['press', 3.9, 67, true], ['press', 4.05, 43, true], ['advance', 9], ['done'], ['result'],
  ]);
  add('pianoScorerOps', steps, [['wrong'], ['complete', 0], ['complete', 1], ['wrong'], ['wrong'], ['complete', 2], ['complete', 4], ['result'], ['press', 4, 55], ['result']]);
  add('pianoScorerOps', [], [['press', 0, 60], ['advance', 10], ['result']]);
  add('pianoScorerOps', Array.from({ length: 40 }, (_, i) => ({ time: i * 0.5, midis: [60 + (i % 5)] })), Array.from({ length: 40 }, (_, i) => ['press', i * 0.5 + (i % 4) * 0.05, 60 + (i % 5)]).concat([['result']]));

  const ear = [];
  for (let i = 0; i < 30; i++) {
    const notes = i < 10 ? [[60, 1], [64, 0.3], [67, 0.12]] : i < 20 ? [[60, 0.4], [62, 1], [74, 0.05]] : [[62, i === 25 ? 1 : 0.4], [55, 0.8]];
    ear.push(['h', mkFrame({ notes, attackRise: i % 5 === 0 ? 3 : 1, attackOffsetMs: i % 10 === 0 ? 200 : 50, newNote: i === 12 ? 62 : i === 22 ? 71 : null }), i * 60, i >= 20 ? [43, 79] : []]);
    if (i === 27) ear.push(['reset']);
  }
  ear.push(['h', mkFrame({ notes: [[60, 1]] }), 5000, null]);
  ear.push(['h', mkFrame({ notes: [[60, 1]] }), 5100, [60]]);
  ear.push(['h', mkFrame({ notes: [[60, 1]], attackRise: 4, attackOffsetMs: 10 }), 5300, [48, 85]]);
  add('micEarOps', ear);
  // Tiempos irregulares: notas que se mantienen, vuelven tras una pausa o se repiten con ataque.
  for (let caso = 0; caso < 4; caso++) {
    const list = [];
    let now = 0;
    for (let i = 0; i < 40; i++) {
      now += 30 + Math.floor(rng.next() * 400);
      const notes = Array.from({ length: 1 + Math.floor(rng.next() * 3) }, () => [55 + Math.floor(rng.next() * 8), Math.round(rng.next() * 100) / 100]);
      list.push(['h', mkFrame({ notes, attackRise: rng.next() < 0.4 ? 3 : 1, attackOffsetMs: Math.floor(rng.next() * 200), newNote: rng.next() < 0.15 ? notes[0][0] : null }), now, rng.next() < 0.2 ? [notes[0][0] + 12] : []]);
    }
    add('micEarOps', list);
  }

  /* ---------------- songBleed ---------------- */
  const song = (sr, n, start = 0) => ({ sr, n, tones: [tone(48, 0.2, 8, 0.7, start), tone(55, 0.15, 8, 0.7, start), tone(64, 0.1, 8, 0.7, start)], noise: 0.002, seed: 5 });
  const mixVoice = (sr, n, m, gain = 0.3) => ({ sr, n, tones: [...song(sr, n).tones.map((t) => [t[0], t[1] * gain, ...t.slice(2)]), tone(m, 0.2, 6, 0.6)], noise: 0.002, seed: 6 });
  const bleedSeq = [
    ['judge', mixVoice(16000, 1024, 69), hz(69)],
    ['ref', song(16000, 1024)],
    ['ref', song(16000, 1024, 0.01)],
    ['judge', mixVoice(16000, 1024, 69), hz(69)],
    ['judge', { ...song(16000, 1024), tones: song(16000, 1024).tones.map((t) => [t[0], t[1] * 0.3, ...t.slice(2)]) }, hz(64)],
    ['judge', mixVoice(16000, 2048, 64), hz(64)],
    ['judge', mixVoice(16000, 1024, 69), 1],
    ['judge', mixVoice(16000, 1024, 69), 9000],
    ['ref', { sr: 16000, n: 1024 }],
    ['judge', mixVoice(16000, 1024, 72), hz(72)],
    ['ref', song(48000, 2048)],
    ['judge', mixVoice(44100, 2048, 67), hz(67)],
    ['reset'],
    ['judge', mixVoice(16000, 1024, 69), hz(69)],
  ];
  add('bleedOps', null, null, null, bleedSeq);
  add('bleedOps', 2, 1.5, 0.3, [...bleedSeq.slice(1, 4), ['ref', song(16000, 1024, 0.02)], ['ref', song(16000, 1024, 0.03)], ...bleedSeq.slice(3, 8)]);
  add('bleedOps', null, null, null, [['ref', song(16000, 1000)]]);
  add('bleedOps', null, null, null, [['ref', song(16000, 1024)], ['judge', mixVoice(16000, 1000, 69), 440]]);

  return casos;
};
