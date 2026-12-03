// Casos de paridad de score/analysis y score/follower (segunda parte del grupo «score»).
// Los documentos MusicXML pequeños se toman de los casos de parseMusicXml de score.mjs (más los dos
// fixtures del repo), así no se duplican.
import casosScore from './score.mjs';

const hz = (m) => 440 * 2 ** ((m - 69) / 12);

/** Frame de análisis con lo que miran MelodyTracker y ScoreFollower (como mkFrame de listen.mjs). */
function mkFrame(o) {
  const notes = (o.notes ?? []).map(([midi, strength]) => ({ midi, frequency: hz(midi), cents: 0, strength }));
  const chroma = new Array(12).fill(0);
  for (const n of notes) chroma[((n.midi % 12) + 12) % 12] += n.strength;
  return {
    rms: o.rms ?? 0.05,
    rmsShort: o.rmsShort ?? o.rms ?? 0.05,
    tuningCents: 0,
    notes,
    chroma,
    allMidis: notes.map((n) => n.midi),
    attackOffsetMs: o.attackOffsetMs ?? 30,
    attackRise: o.attackRise ?? 1,
    candidates: [],
    lowestNote: notes[0]?.midi ?? null,
    pitch: o.pitch ?? null,
    newNote: o.newNote ?? null,
  };
}
const pe = (midi, clarity) => ({ midi, frequency: hz(midi), cents: 0, clarity });

/**
 * Toca una secuencia de eventos: { midis, frames, hop, clean, strength, silence }. Una nota sola va
 * con su altura (pitch) y newNote; un acorde, con todas sus notas en el espectro. Devuelve ops 'u'.
 */
function play(events, t0 = 0) {
  const ops = [];
  let t = t0;
  for (const e of events) {
    const hop = e.hop ?? 50;
    const k = e.frames ?? 8;
    if (e.op) {
      ops.push(e.op);
      continue;
    }
    if (e.silence) {
      for (let i = 0; i < k; i++, t += hop) ops.push(['u', mkFrame({ rms: 0.0004, rmsShort: 0.0004 }), t]);
      continue;
    }
    const single = e.midis.length === 1;
    for (let i = 0; i < k; i++, t += hop) {
      const atk = i === 0 ? { attackRise: e.rise ?? 9, attackOffsetMs: 30, rmsShort: 0.12 } : { rmsShort: 0.04 };
      const notes = single ? [[e.midis[0], 1], [e.midis[0] + 12, 0.3]] : e.midis.map((m, j) => [m, e.strength ?? (j === 0 ? 1 : 0.7)]);
      ops.push([
        'u',
        mkFrame({
          notes,
          rms: 0.05,
          pitch: single && e.clean !== false ? pe(e.midis[0], i < 1 ? 0.7 : 0.92) : null,
          newNote: single && e.fresh !== false && i < 3 ? e.midis[0] : null,
          ...atk,
        }),
        t,
      ]);
    }
  }
  return ops;
}

export const extra = {
  // Partitura como MusicXML (se lee) o como objeto Score.
  analyzeScore: (C) => (score) => C.analyzeScore(typeof score === 'string' ? C.parseMusicXml(score) : score),
  practiceSteps: (C) => (score, opts) => C.practiceSteps(typeof score === 'string' ? C.parseMusicXml(score) : score, opts ?? undefined),
  // ScoreFollower: pasos de una partitura (o dados) y una secuencia de operaciones; devuelve cada resultado.
  followScore: (C) => (score, sopts, fopts, ops) => {
    const s = typeof score === 'string' ? C.parseMusicXml(score) : score;
    return runFollower(new C.ScoreFollower(C.practiceSteps(s, sopts ?? undefined), fopts ?? undefined), ops);
  },
  followSteps: (C) => (steps, fopts, ops) => runFollower(new C.ScoreFollower(steps, fopts ?? undefined), ops),
};

function runFollower(f, ops) {
  const out = [];
  for (const op of ops) {
    if (op[0] === 'goto') {
      f.goTo(op[1]);
      out.push({ index: f.index, done: f.done });
    } else if (op[0] === 'stats') out.push(f.measureStats());
    else if (op[0] === 'hardest') out.push(f.hardestMeasures(op[1] ?? undefined));
    else out.push(f.update(op[1], op[2]));
  }
  return { index: f.index, done: f.done, out };
}

/* ---------------- Partituras como objeto ---------------- */
const sn = (midi, start, duration, measure, o = {}) => ({ midi, start, duration, staff: o.staff ?? 1, voice: '1', measure, tieStop: o.tieStop ?? false, grace: o.grace ?? false });
const meas = (index, start, length, o = {}) => ({
  index,
  label: o.label ?? String(index + 1),
  start,
  length,
  beats: o.beats ?? 4,
  beatType: o.beatType ?? 4,
  fifths: o.fifths ?? 0,
  mode: o.mode ?? null,
  tempo: o.tempo ?? null,
  content: length,
});
const mkScore = (parts, measures, o = {}) => ({
  title: o.title ?? 'Obra',
  composer: o.composer ?? '',
  parts: parts.map((notes, i) => ({ id: `P${i + 1}`, name: `Parte ${i + 1}`, staves: 2, notes })),
  measures,
  meterCorrected: o.meterCorrected ?? false,
});

export default (C) => {
  const casos = [];
  const add = (...c) => casos.push(c);

  // Documentos de score.mjs (los de parseMusicXml que son texto) y los fixtures.
  const docs = casosScore(C)
    .filter((c) => c[0] === 'parseMusicXml' && typeof c[1] === 'string')
    .map((c) => c[1])
    .filter((d) => {
      try {
        C.parseMusicXml(d);
        return true;
      } catch {
        return false;
      }
    });
  const bach = docs.find((d) => d.length > 50000 && d.length < 60000);
  const violin = docs.find((d) => d.length > 80000);

  /* --- analysis --- */
  add('INSTRUMENT_RANGES');
  for (const beats of [1, 2, 3, 4, 5, 6, 7, 9, 12, 15, 2.5, 0])
    for (const bt of [1, 2, 4, 8, 16, 32, 3, 0.5]) add('defaultTempo', beats, bt);

  for (const d of docs) add('analyzeScore', d);
  add('analyzeScore', '<score-timewise/>');
  add('analyzeScore', '<a');

  // Armaduras de -8 a 8, con y sin modo escrito, melodía en mayor o en su relativa menor.
  const escala = [0, 2, 4, 5, 7, 9, 11, 12];
  for (let f = -8; f <= 8; f++) {
    for (const mode of [null, 'major', 'minor']) {
      for (const shift of [0, 9]) {
        const base = 60 + ((((f * 7) % 12) + 12) % 12) + shift - (shift ? 12 : 0);
        const notes = [];
        const ms = [];
        for (let m = 0; m < 4; m++) {
          ms.push(meas(m, m * 4, 4, { fifths: m === 0 && f === 3 ? 0 : f, mode }));
          for (let b = 0; b < 4; b++) notes.push(sn(base + escala[(m * 4 + b) % 8] - (shift ? 2 * (b % 2) : 0), m * 4 + b, 1, m));
        }
        notes.push(sn(base, 16, 4, 3));
        if (mode === null || shift === 0) add('analyzeScore', mkScore([notes], ms));
      }
    }
  }

  // Polifonía: acordes por compás y por mitades, bajo, notas de adorno y ligaduras.
  const prog = [
    [48, 52, 55, 60],
    [43, 50, 55, 59],
    [45, 52, 57, 60],
    [41, 48, 53, 57],
    [43, 47, 50, 53],
    [47, 50, 53, 56],
  ];
  {
    const notes = [];
    const ms = [];
    prog.forEach((c, m) => {
      ms.push(meas(m, m * 4, 4, { label: m === 0 ? '0' : String(m) }));
      c.forEach((x, j) => notes.push(sn(x, m * 4, j === 0 ? 4 : 2, m)));
      notes.push(sn(c[c.length - 1] + 2, m * 4 + 2, 2, m));
      notes.push(sn(c[1] + 12, m * 4 + 2, 2, m, { tieStop: m % 2 === 1 }));
      notes.push(sn(c[2] + 13, m * 4 + 1.5, 0, m, { grace: true }));
    });
    add('analyzeScore', mkScore([notes], ms));
    add('analyzeScore', mkScore([notes, notes.slice(0, 5)], ms, { meterCorrected: true }));
    // Compases de 3/4 y 6/8 (sin mitades) y tempos escritos.
    add('analyzeScore', mkScore([notes], ms.map((m, i) => ({ ...m, beats: i % 2 ? 6 : 3, beatType: i % 2 ? 8 : 4, length: 3, start: i * 3, tempo: i === 2 ? 132 : null }))));
    add('analyzeScore', mkScore([notes], ms.map((m) => ({ ...m, tempo: 0 }))));
    add('analyzeScore', mkScore([notes], ms.map((m) => ({ ...m, beats: 12, beatType: 8, length: 6 }))));
  }
  // Melodía de dos notas distintas (sin acorde), de muchas (sí), densa y con mucha extensión.
  add('analyzeScore', mkScore([[sn(60, 0, 1, 0), sn(62, 1, 1, 0), sn(60, 2, 2, 0)]], [meas(0, 0, 4)]));
  {
    const fast = [];
    for (let i = 0; i < 64; i++) fast.push(sn(36 + ((i * 7) % 50), i * 0.25, 0.25, Math.floor(i / 16)));
    const ms = [0, 1, 2, 3].map((m) => meas(m, m * 4, 4, { fifths: -5, tempo: 160 }));
    add('analyzeScore', mkScore([fast], ms));
    const acordes = fast.flatMap((n) => [n, { ...n, midi: n.midi + 4 }, { ...n, midi: n.midi + 7 }, { ...n, midi: n.midi + 12 }, { ...n, midi: n.midi + 16 }]);
    add('analyzeScore', mkScore([acordes], ms));
    // Arranques que redondean distinto con toFixed(3) (empates de x.xxx5 exactos).
    const tie = [0.0625, 0.0635, 0.063, 1.0625, 1.063, 2.5005, 2.501, 2.0005, 2.001, 3.1875, 3.188].map((s, i) => sn(60 + i, s, 0.25, 0));
    add('analyzeScore', mkScore([tie, tie.map((n) => ({ ...n, midi: n.midi + 3 }))], [meas(0, 0, 4)]));
  }
  // Bordes: sin notas, sin partes, sin compases, MIDI negativo o fraccionario, parte vacía.
  add('analyzeScore', mkScore([], []));
  add('analyzeScore', mkScore([[]], [meas(0, 0, 4)]));
  add('analyzeScore', mkScore([[sn(60, 0, 4, 0)], []], [meas(0, 0, 4, { fifths: 9 })]));
  add('analyzeScore', mkScore([[sn(-3, 0, 1, 0), sn(60.5, 1, 1, 0), sn(64, 2, 1, 0), sn(67, 3, 1, 0), sn(72, 4, 2, 1)]], [meas(0, 0, 4), meas(1, 4, 4, { fifths: 1.5 })]));

  /* --- practiceSteps --- */
  const sopts = [undefined, { part: 0 }, { part: 1 }, { part: 5 }, { part: -1 }, { staves: [1] }, { staves: [2] }, { staves: [] }, { staves: [3] }, { transpose: -12 }, { staves: [1, 2], transpose: 7 }];
  const pequeños = docs.filter((d) => d !== bach && d !== violin);
  for (const d of pequeños.slice(0, 6)) for (const o of sopts) add('practiceSteps', d, o);
  for (const o of sopts.slice(0, 7)) add('practiceSteps', bach, o);
  add('practiceSteps', violin, undefined);
  add('practiceSteps', mkScore([[sn(60, 0.0004, 1, 0), sn(64, 0, 1, 0), sn(64, 0.0006, 1, 0), sn(67, 1.0005, 1, 5), sn(60, 0.99951, 1, 0)]], [meas(0, 0, 4, { label: 'A' })]), undefined);
  add('practiceSteps', mkScore([], []), undefined);

  /* --- follower --- */
  const pasos = (d, o) => C.practiceSteps(typeof d === 'string' ? C.parseMusicXml(d) : d, o);
  const tocar = (steps, mod = () => null) =>
    steps.flatMap((s, k) => {
      const r = mod(s, k);
      return r ?? [{ midis: s.midis }];
    });

  // Bach, mano derecha: todo bien, a tempos distintos.
  const bachRH = pasos(bach, { staves: [1] }).slice(0, 40);
  for (const [frames, hop] of [[8, 50], [4, 30], [20, 100], [3, 20]]) {
    add('followSteps', bachRH, null, [...play(tocar(bachRH).map((e) => ({ ...e, frames, hop }))), ['stats'], ['hardest']]);
  }
  // Errores: notas equivocadas, saltadas, de más, a otra octava; con y sin anyOctave.
  const conErrores = tocar(bachRH, (s, k) => {
    const m = s.midis;
    const sh = (d) => m.map((x) => x + d);
    if (k % 7 === 3) return [{ midis: sh(1) }, { midis: m }];
    if (k % 11 === 5) return [{ midis: sh(12) }, { midis: m }];
    if (k % 13 === 8) return [{ midis: sh(-2) }, { midis: sh(-2) }, { midis: m, frames: 60 }];
    if (k === 20) return [];
    if (k === 21) return [{ midis: bachRH[22].midis }, { midis: m }];
    return null;
  });
  add('followSteps', bachRH, null, [...play(conErrores), ['stats'], ['hardest'], ['hardest', 1], ['hardest', 10]]);
  add('followSteps', bachRH, { anyOctave: true }, [...play(conErrores), ['stats'], ['hardest']]);
  add('followSteps', bachRH, { anyOctave: true, instrument: 'violin' }, play(tocar(bachRH, (s) => [{ midis: s.midis.map((m) => m - 12) }]).slice(0, 25)));
  // Notas repetidas, sin altura limpia (solo newNote o solo espectro) y ataques flojos.
  add('followSteps', bachRH, null, play(tocar(bachRH, (s, k) => [{ midis: s.midis, clean: k % 2 === 0, fresh: k % 3 !== 0, rise: k % 4 === 1 ? 2 : 9, frames: 10 }])));
  // Saltos (goTo), operaciones tras terminar y estadísticas en medio.
  {
    const steps = bachRH.slice(0, 12);
    const ops = [
      ...play(tocar(steps.slice(0, 4))),
      ['stats'],
      ['goto', 8],
      ...play(tocar(steps.slice(8, 10)), 5000),
      ['goto', -3],
      ...play(tocar(steps.slice(0, 2)), 8000),
      ['goto', 99],
      ...play([{ midis: [60] }], 9000),
      ['stats'],
      ['hardest', 0],
      ['goto', 11],
      ...play(tocar(steps.slice(11)), 10000),
      ...play([{ midis: [60] }], 12000),
      ['stats'],
    ];
    add('followSteps', steps, null, ops);
  }
  // Tiempo de más en un compás (> 2,5 s por paso) sin errores.
  add('followSteps', bachRH.slice(0, 6), null, [...play([{ midis: bachRH[0].midis }, { silence: true, frames: 80 }, ...tocar(bachRH.slice(1, 6))]), ['hardest']]);

  // Bach completo (acordes de las dos manos) y mano izquierda.
  const bachAll = pasos(bach, {}).slice(0, 30);
  add(
    'followSteps',
    bachAll,
    null,
    [
      ...play(
        tocar(bachAll, (s, k) => {
          if (s.midis.length === 1) return null;
          if (k % 3 === 0) return [{ midis: s.midis.map((m) => m + 1), frames: 12 }, { midis: s.midis }];
          if (k % 3 === 1) return [{ midis: s.midis.slice(0, 1), frames: 4 }, { midis: s.midis, rise: 1 }, { midis: s.midis }];
          return [{ midis: [...s.midis, s.midis[0] + 6], frames: 10 }];
        }),
      ),
      ['stats'],
      ['hardest'],
    ],
  );
  const bachLH = pasos(bach, { staves: [2] }).slice(0, 30);
  add('followSteps', bachLH, { anyOctave: true }, [...play(tocar(bachLH, (s, k) => (k % 5 === 2 ? [{ midis: s.midis.map((m) => m + 5) }, { midis: s.midis.map((m) => m + 24) }] : null))), ['stats']]);

  // Acordes de 4+ notas (se perdona una), acorde equivocado sostenido, notas débiles.
  {
    const steps = [
      { index: 0, start: 0, measure: 0, label: '1', midis: [48, 52, 55, 60] },
      { index: 1, start: 2, measure: 0, label: '1', midis: [43, 47, 50] },
      { index: 2, start: 4, measure: 1, label: '2', midis: [45, 48, 52, 57, 60] },
      { index: 3, start: 6, measure: 1, label: '2', midis: [64] },
      { index: 4, start: 8, measure: 2, label: '3', midis: [41, 53] },
      { index: 5, start: 10, measure: 3, label: '4', midis: [] },
    ];
    const ev = [
      { midis: [48, 52, 55], frames: 6 },
      { midis: [44, 47, 50], frames: 12 },
      { midis: [44, 47, 50], frames: 12, rise: 1 },
      { midis: [43, 47, 50], frames: 3, strength: 0.1 },
      { midis: [43, 47, 50], frames: 3 },
      { midis: [45, 48, 52, 57], frames: 5 },
      { midis: [63], frames: 6 },
      { midis: [64], frames: 6 },
      { midis: [53, 65], frames: 3, hop: 30 },
      { midis: [41, 53, 58], frames: 10, hop: 30 },
      { silence: true, frames: 4 },
      { midis: [41, 53], frames: 4 },
      { midis: [60, 64], frames: 4 },
      { op: ['stats'] },
      { midis: [62, 64], frames: 4 },
    ];
    add('followSteps', steps, null, [...play(ev), ['stats'], ['hardest']]);
    add('followSteps', steps, { anyOctave: true }, play(ev));
    add('followSteps', [], null, [...play([{ midis: [60] }]), ['stats'], ['hardest'], ['goto', 3]]);
  }

  // Desde MusicXML pequeños: piano, dúo, compás corregido; violín (fixture) primeros pasos.
  for (const d of pequeños.slice(0, 3)) {
    const steps = pasos(d, {});
    add('followScore', d, null, null, [...play(tocar(steps)), ['stats']]);
    add('followScore', d, { transpose: -12, part: 0 }, { anyOctave: true }, play(tocar(steps)));
  }
  const vio = pasos(violin, {}).slice(0, 50);
  add('followSteps', vio, null, [...play(tocar(vio, (s, k) => (k % 9 === 4 ? [{ midis: s.midis.map((m) => m - 1), frames: 5, hop: 40 }, { midis: s.midis, frames: 5, hop: 40 }] : [{ midis: s.midis, frames: 5 + (k % 4), hop: 40 }]))), ['stats'], ['hardest', 5]]);
  return casos;
};
