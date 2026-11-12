import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ChordTracker,
  MelodyTracker,
  ProgressionGate,
  chordsWithNote,
  soloNote,
  judgeMelodyNote,
  type ChordFilter,
  analyzeFrame,
  basicChordsFilter,
  checkAgainstChord,
  keyChordsFilter,
  candidateToChord,
  estimateKeyFromChords,
  recommendedFrameSize,
  spellPitchClass,
} from './listen.js';
import {
  type PracticeFrame,
  type Take,
  type TakeChord,
  ProgressionPractice,
  chordAtBeat,
  msToBeat,
  quantizeTake,
  uniformTakeChords,
} from './take.js';
import { chord, chordSymbol, parseChordSymbol } from '../theory/chord.js';
import { key } from '../theory/key.js';
import { guitarFretsToMidi, libraryFrets, rankGuitarShapes } from '../theory/chord-shapes.js';
import { chroma, noteToAscii, parseNote } from '../theory/note.js';

const SR = 48000;
const OPEN_STRINGS = [40, 45, 50, 55, 59, 64]; // E2 A2 D3 G3 B3 E4

/** Generador pseudoaleatorio con semilla: los resultados son reproducibles. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Timbre {
  name: string;
  /** Posición de la púa a lo largo de la cuerda (0–0.5): cambia los armónicos. */
  pick: number;
  /** Amortiguación por ciclo: más alto = cuerda que dura más. */
  decay: number;
  /** Filtro del lazo (0.5 = brillante y rápido, más alto = más oscuro). */
  damping: number;
  /** Atenúa los graves, como una pastilla o un micro lejanos. */
  highpass?: number;
  /** Saturación (tanh). */
  drive?: number;
  /** Ruido de fondo (RMS relativo). */
  noise?: number;
  /** Proporción de ruido en la excitación: púa dura y ataque áspero (0–1). */
  rough?: number;
  /** Pastilla magnética: mide la velocidad de la cuerda, no su posición. */
  pickup?: boolean;
  /** Desafinación global en cents. */
  detune?: number;
}

const TIMBRES: Timbre[] = [
  { name: 'eléctrica limpia (pastilla)', pick: 0.2, decay: 0.998, damping: 0.5, pickup: true, rough: 0.05 },
  { name: 'eléctrica puente, brillante', pick: 0.09, decay: 0.997, damping: 0.5, pickup: true, highpass: 0.97, rough: 0.15 },
  { name: 'acústica con micro', pick: 0.14, decay: 0.994, damping: 0.55, highpass: 0.985, noise: 0.004, rough: 0.2 },
  { name: 'cuerdas viejas, oscura', pick: 0.25, decay: 0.993, damping: 0.68, rough: 0.05 },
  { name: 'guitarra baja 25 cents', pick: 0.18, decay: 0.997, damping: 0.5, detune: -25, pickup: true, rough: 0.1 },
];

/** Cuerda pulsada por síntesis Karplus-Strong con cuerda fraccional. */
function pluck(midi: number, seconds: number, t: Timbre, rand: () => number): Float64Array {
  const cents = (t.detune ?? 0) + (rand() - 0.5) * 8; // Cada cuerda ±4 cents.
  const f = 440 * Math.pow(2, (midi - 69 + cents / 100) / 12);
  const n = Math.floor(seconds * SR);
  const out = new Float64Array(n);
  // Retardo total del lazo = tamaño de línea − frac + retardo del filtro (damping).
  const target = SR / f - t.damping;
  const size = Math.ceil(target);
  const frac = size - target; // Leer `frac` hacia delante acorta el retardo.
  const line = new Float64Array(size);
  const pickAt = Math.max(1, Math.round(size * t.pick));
  // Excitación: la cuerda se suelta con forma de triángulo con el vértice en la púa,
  // más algo de ruido por el roce (el ataque nunca es limpio del todo).
  const rough = t.rough ?? 0;
  for (let i = 0; i < size; i++) {
    const shape = i < pickAt ? i / pickAt : (size - i) / (size - pickAt);
    line[i] = shape * (1 - rough) + (rand() * 2 - 1) * rough;
  }
  let mean = 0;
  for (let i = 0; i < size; i++) mean += line[i]! / size;
  for (let i = 0; i < size; i++) line[i] = line[i]! - mean;
  let idx = 0;
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const a = line[idx]!;
    const b = line[(idx + 1) % size]!;
    const delayed = a * (1 - frac) + b * frac;
    const filtered = (1 - t.damping) * delayed + t.damping * prev;
    out[i] = t.pickup ? delayed - prev : delayed;
    prev = delayed;
    line[idx] = filtered * t.decay;
    idx = (idx + 1) % size;
  }
  return out;
}

/** Rasgueo: cuerdas de grave a agudo, con retardo y nivel variables. */
function strum(frets: (number | null)[], seconds: number, t: Timbre, seed: number): Float64Array {
  const rand = rng(seed);
  const out = new Float64Array(Math.floor(seconds * SR));
  let delay = 0;
  frets.forEach((fret, s) => {
    if (fret === null) return;
    const v = pluck(OPEN_STRINGS[s]! + fret, seconds, t, rand);
    const level = 0.55 + rand() * 0.45;
    const start = Math.floor(delay * SR);
    for (let i = start; i < out.length; i++) out[i] = out[i]! + v[i - start]! * level;
    delay += 0.006 + rand() * 0.012;
  });
  if (t.highpass) {
    let y = 0;
    let px = 0;
    for (let i = 0; i < out.length; i++) {
      const x = out[i]!;
      y = t.highpass * (y + x - px);
      px = x;
      out[i] = y;
    }
  }
  // Nivel por RMS (-24 dBFS durante el primer segundo), como una guitarra bien ajustada.
  // Por pico no vale: el ataque de esta cuerda es más puntiagudo que el de una real.
  const firstSecond = Math.min(out.length, SR);
  let energy = 0;
  for (let i = 0; i < firstSecond; i++) energy += out[i]! * out[i]!;
  const gain = 0.063 / (Math.sqrt(energy / firstSecond) || 1);
  for (let i = 0; i < out.length; i++) {
    let x = out[i]! * gain;
    if (t.drive) x = Math.tanh(x * t.drive) / Math.tanh(t.drive);
    if (t.noise) x += (rand() * 2 - 1) * t.noise;
    out[i] = x;
  }
  return out;
}

const FRAME = recommendedFrameSize(SR);

/** El frame que tendría el analizador `atSeconds` después del rasgueo. */
function frameAt(signal: Float64Array, atSeconds: number): Float64Array {
  const end = Math.min(signal.length, Math.floor(atSeconds * SR));
  const out = new Float64Array(FRAME);
  const start = end - FRAME;
  for (let i = Math.max(0, start); i < end; i++) out[i - start] = signal[i]!;
  return out;
}

const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

function shapesOf(types: string[]) {
  const out: { name: string; root: number; type: string; frets: (number | null)[] }[] = [];
  for (let root = 0; root < 12; root++) {
    for (const type of types) {
      const frets = libraryFrets('guitar', root, type);
      if (frets) out.push({ name: `${NAMES[root]} ${type} [${frets.map((f) => f ?? 'x').join('')}]`, root, type, frets });
    }
  }
  return out;
}

function accuracy(
  shapes: ReturnType<typeof shapesOf>,
  timbres: Timbre[],
  atSeconds: number[],
): { rate: number; tested: number; misses: string[] } {
  let ok = 0;
  let tested = 0;
  const misses: string[] = [];
  shapes.forEach((shape, si) => {
    timbres.forEach((t, ti) => {
      const signal = strum(shape.frets, 1.6, t, 1000 + si * 37 + ti);
      for (const at of atSeconds) {
        tested += 1;
        const top = analyzeFrame(frameAt(signal, at), SR).candidates[0];
        if (top && top.root === shape.root && top.type === shape.type) ok += 1;
        else misses.push(`${shape.name} · ${t.name} · ${at}s → ${top ? `${NAMES[top.root]} ${top.type}` : 'nada'}`);
      }
    });
  });
  return { rate: ok / tested, tested, misses };
}

describe('notas sueltas', () => {
  it('reconoce cada nota de la guitarra y su afinación', () => {
    const t = TIMBRES[0]!;
    let ok = 0;
    let total = 0;
    for (let s = 0; s < 6; s++) {
      for (const fret of [0, 1, 3, 5, 7, 9, 12]) {
        const midi = OPEN_STRINGS[s]! + fret;
        const rand = rng(midi * 13 + s);
        const signal = pluck(midi, 1, t, rand);
        const notes = analyzeFrame(frameAt(signal, 0.5), SR).notes;
        total += 1;
        // Una octava añadida no cambia la nota; la principal sí tiene que ser ella.
        if (notes.length && notes[0]!.midi === midi) ok += 1;
      }
    }
    expect(ok / total).toBeGreaterThanOrEqual(0.97);
  });

  it('el afinador mide la desviación con menos de 3 cents de error', () => {
    const f = 440 * Math.pow(2, (45 - 69 + 0.2) / 12); // A2 +20 cents
    const signal = new Float64Array(FRAME);
    for (let i = 0; i < FRAME; i++) {
      const w = (2 * Math.PI * i * f) / SR;
      signal[i] = 0.4 * Math.sin(w) + 0.2 * Math.sin(2 * w) + 0.1 * Math.sin(3 * w);
    }
    const { notes } = analyzeFrame(signal, SR);
    expect(notes[0]?.midi).toBe(45);
    expect(Math.abs(notes[0]!.cents - 20)).toBeLessThan(3);
  });

  it('el silencio y el ruido muy bajo no generan notas ni acordes', () => {
    const rand = rng(7);
    const quiet = new Float64Array(FRAME);
    for (let i = 0; i < FRAME; i++) quiet[i] = (rand() * 2 - 1) * 0.0003;
    const a = analyzeFrame(quiet, SR);
    expect(a.notes).toHaveLength(0);
    expect(a.candidates).toHaveLength(0);
  });
});

describe('acordes en guitarra (síntesis de cuerda pulsada)', () => {
  it('acierta las tríadas mayores y menores en todas las tonalidades', () => {
    const r = accuracy(shapesOf(['major', 'minor']), TIMBRES, [0.42, 0.9]);
    console.log(`Tríadas: ${(r.rate * 100).toFixed(1)}% de ${r.tested}\n${r.misses.slice(0, 25).join('\n')}`);
    // Una guitarra muy oscura: ver el comentario de 'reconoce power chords con distorsión'.
    expect(r.rate).toBeGreaterThanOrEqual(0.8);
  });

  it('acierta los acordes de séptima', () => {
    const r = accuracy(shapesOf(['dominant7', 'minor7', 'major7']), TIMBRES, [0.42, 0.9]);
    console.log(`Séptimas: ${(r.rate * 100).toFixed(1)}% de ${r.tested}\n${r.misses.slice(0, 25).join('\n')}`);
    expect(r.rate).toBeGreaterThanOrEqual(0.85);
  });

  it('acierta suspendidos y power chords', () => {
    const r = accuracy(shapesOf(['sus2', 'sus4', 'power']), TIMBRES, [0.42, 0.9]);
    console.log(`Sus/power: ${(r.rate * 100).toFixed(1)}% de ${r.tested}\n${r.misses.slice(0, 25).join('\n')}`);
    expect(r.rate).toBeGreaterThanOrEqual(0.8);
  });

  it('distingue Am7 de C6 por el bajo', () => {
    const t = TIMBRES[0]!;
    const am7 = analyzeFrame(frameAt(strum([null, 0, 2, 0, 1, 0], 1.2, t, 3), 0.5), SR).candidates[0]!;
    expect(`${NAMES[am7.root]} ${am7.type}`).toBe('A minor7');
    const c6 = analyzeFrame(frameAt(strum([null, 3, 2, 2, 1, 0], 1.2, t, 4), 0.5), SR).candidates[0]!;
    expect(`${NAMES[c6.root]} ${c6.type}`).toBe('C major6');
  });

  it('marca las inversiones como acorde con bajo', () => {
    // C/E: x7x... en forma abierta 032010, con E en el bajo.
    const c = analyzeFrame(frameAt(strum([0, 3, 2, 0, 1, 0], 1.2, TIMBRES[0]!, 5), 0.5), SR).candidates;
    const slash = c.find((x) => x.root === 0 && x.type === 'major');
    expect(slash?.bass).toBe(4);
    expect(chordSymbol(candidateToChord(slash!))).toBe('C/E');
  });

  it('reconoce power chords con distorsión', () => {
    const t: Timbre = { name: 'distorsión', pick: 0.15, decay: 0.998, damping: 0.5, drive: 6, pickup: true, rough: 0.1 };
    const shapes = shapesOf(['power']);
    const r = accuracy(shapes, [t], [0.42, 0.9]);
    console.log(`Distorsión: ${(r.rate * 100).toFixed(1)}% de ${r.tested}\n${r.misses.join('\n')}`);
    // Con muy pocos armónicos, la tercera apenas se distingue de un armónico: el precio de no
    // inventar notas con una pastilla real. El seguimiento en el tiempo lo compensa.
    expect(r.rate).toBeGreaterThanOrEqual(0.65);
  });
});

describe('validación con datos que no se usaron para ajustar el detector', () => {
  // Otras semillas, posiciones de púa, decaimientos y digitaciones.
  const HELD_OUT_TIMBRES: Timbre[] = [
    { name: 'mástil, púa blanda', pick: 0.31, decay: 0.9975, damping: 0.53, pickup: true, rough: 0.02 },
    { name: 'puente áspero', pick: 0.07, decay: 0.9965, damping: 0.48, pickup: true, rough: 0.25, highpass: 0.98 },
    { name: 'acústica ruidosa', pick: 0.17, decay: 0.992, damping: 0.6, highpass: 0.99, noise: 0.008, rough: 0.3 },
    { name: 'alta 18 cents', pick: 0.22, decay: 0.996, damping: 0.52, detune: 18, rough: 0.08 },
  ];
  const HELD_OUT_SHAPES: { name: string; root: number; type: string; frets: (number | null)[] }[] = [
    { name: 'C (3.ª posición)', root: 0, type: 'major', frets: [null, 3, 5, 5, 5, 3] },
    { name: 'C (8.º, forma E)', root: 0, type: 'major', frets: [8, 10, 10, 9, 8, 8] },
    { name: 'G (forma A)', root: 7, type: 'major', frets: [null, 10, 12, 12, 12, 10] },
    { name: 'G (3 agudas dobladas)', root: 7, type: 'major', frets: [3, 2, 0, 0, 3, 3] },
    { name: 'D (forma E, 10.º)', root: 2, type: 'major', frets: [10, 12, 12, 11, 10, 10] },
    { name: 'A (5.º)', root: 9, type: 'major', frets: [5, 7, 7, 6, 5, 5] },
    { name: 'F (mini)', root: 5, type: 'major', frets: [null, null, 3, 2, 1, 1] },
    { name: 'Bb', root: 10, type: 'major', frets: [null, 1, 3, 3, 3, 1] },
    { name: 'Am (5.º)', root: 9, type: 'minor', frets: [5, 7, 7, 5, 5, 5] },
    { name: 'Dm (forma A)', root: 2, type: 'minor', frets: [null, 5, 7, 7, 6, 5] },
    { name: 'Em (7.º)', root: 4, type: 'minor', frets: [null, 7, 9, 9, 8, 7] },
    { name: 'Bm', root: 11, type: 'minor', frets: [null, 2, 4, 4, 3, 2] },
    { name: 'Fm', root: 5, type: 'minor', frets: [1, 3, 3, 1, 1, 1] },
    { name: 'Gm', root: 7, type: 'minor', frets: [3, 5, 5, 3, 3, 3] },
    { name: 'A7 (5.º)', root: 9, type: 'dominant7', frets: [5, 7, 5, 6, 5, 5] },
    { name: 'D7 (forma A)', root: 2, type: 'dominant7', frets: [null, 5, 7, 5, 7, 5] },
    { name: 'Am7 (5.º)', root: 9, type: 'minor7', frets: [5, 7, 5, 5, 5, 5] },
    { name: 'Dm7 (forma A)', root: 2, type: 'minor7', frets: [null, 5, 7, 5, 6, 5] },
    { name: 'Fmaj7 (forma A)', root: 5, type: 'major7', frets: [null, 8, 10, 9, 10, 8] },
    { name: 'Bbmaj7', root: 10, type: 'major7', frets: [null, 1, 3, 2, 3, 1] },
  ];

  it('mantiene la exactitud con rasgueos nuevos', () => {
    let ok = 0;
    let rootOk = 0;
    let tested = 0;
    const misses: string[] = [];
    HELD_OUT_SHAPES.forEach((shape, si) => {
      HELD_OUT_TIMBRES.forEach((t, ti) => {
        for (const seed of [91001, 92003, 93007]) {
          const signal = strum(shape.frets, 1.4, t, seed + si * 101 + ti * 17);
          for (const at of [0.38, 0.7]) {
            const top = analyzeFrame(frameAt(signal, at), SR).candidates[0];
            tested += 1;
            if (top && top.root === shape.root) rootOk += 1;
            if (top && top.root === shape.root && top.type === shape.type) ok += 1;
            else misses.push(`${shape.name} · ${t.name} · ${at}s → ${top ? `${NAMES[top.root]} ${top.type}` : 'nada'}`);
          }
        }
      });
    });
    console.log(
      `Validación: acorde exacto ${((ok / tested) * 100).toFixed(1)}%, fundamental ${((rootOk / tested) * 100).toFixed(1)}% de ${tested}\n` +
        [...new Set(misses)].slice(0, 30).join('\n'),
    );
    expect(ok / tested).toBeGreaterThanOrEqual(0.85);
    expect(rootOk / tested).toBeGreaterThanOrEqual(0.95);
  });
});

describe('cuerda con la física de una guitarra real', () => {
  /**
   * Síntesis aditiva con lo que el modelo anterior no tiene: inarmonicidad (los parciales
   * altos suben), batidos entre las dos polarizaciones de la cuerda y parciales agudos
   * que se apagan antes. Es lo que hace parpadear a un detector con una guitarra de verdad.
   */
  interface Body {
    /** Cents que suben las notas pisadas, sobre todo en trastes altos o con cejilla. */
    fretSharp?: number;
    /** Dispersión de afinación entre cuerdas, en cents. */
    spread?: number;
    /** Fundamental de las cuerdas graves atenuado (pastilla de puente, micro lejano). */
    weakFundamental?: number;
    /** Posición fija de la púa, muy cerca del puente. */
    pick?: number;
    /** Multiplica la velocidad a la que se apagan las notas. */
    shortSustain?: number;
    /** Probabilidad de que una cuerda suene apagada por pisarla mal. */
    deadStrings?: number;
  }

  function realStrum(frets: (number | null)[], seconds: number, seed: number, gain = 0.063, body: Body = {}): Float64Array {
    const rand = rng(seed);
    const n = Math.floor(seconds * SR);
    const out = new Float64Array(n);
    let delay = 0;
    frets.forEach((fret, s) => {
      if (fret === null) return;
      const midi = OPEN_STRINGS[s]! + fret;
      const sharp = fret > 0 ? (body.fretSharp ?? 0) * (0.6 + rand() * 0.8) * Math.min(1, 0.4 + fret / 10) : 0;
      const cents = (rand() - 0.5) * (body.spread ?? 10) + sharp;
      const f0 = 440 * Math.pow(2, (midi - 69 + cents / 100) / 12);
      const B = s < 3 ? 0.00006 + rand() * 0.00008 : 0.00012 + rand() * 0.00022;
      const pick = body.pick ?? 0.1 + rand() * 0.14;
      const dead = rand() < (body.deadStrings ?? 0);
      const level = (0.55 + rand() * 0.45) * (dead ? 0.12 : 1);
      const start = Math.floor(delay * SR);
      for (let h = 1; h <= 14; h++) {
        const fh = h * f0 * Math.sqrt(1 + B * h * h);
        if (fh > 6000) break;
        const weak = h === 1 && s < 3 ? (body.weakFundamental ?? 1) : 1;
        const amp = (weak * level * Math.abs(Math.sin(Math.PI * h * pick))) / Math.pow(h, 1.05);
        const decay = (0.7 + 0.28 * h + rand() * 0.4) * (body.shortSustain ?? 1);
        const beat = 0.15 + rand() * 0.5; // Hz entre polarizaciones
        const mix = 0.25 + rand() * 0.35;
        const phaseA = rand() * 2 * Math.PI;
        const phaseB = rand() * 2 * Math.PI;
        const wA = (2 * Math.PI * fh) / SR;
        const wB = (2 * Math.PI * (fh + beat)) / SR;
        for (let i = start; i < n; i++) {
          const k = i - start;
          const env = amp * Math.exp((-decay * k) / SR);
          if (env < 1e-5) break;
          out[i] = out[i]! + env * ((1 - mix) * Math.sin(wA * k + phaseA) + mix * Math.sin(wB * k + phaseB));
        }
      }
      delay += 0.007 + rand() * 0.012;
    });
    const firstSecond = Math.min(n, SR);
    let energy = 0;
    for (let i = 0; i < firstSecond; i++) energy += out[i]! * out[i]!;
    const g = gain / (Math.sqrt(energy / firstSecond) || 1);
    for (let i = 0; i < n; i++) out[i] = out[i]! * g + (rand() * 2 - 1) * 0.0004;
    return out;
  }

  const CASES: { name: string; label: string; frets: (number | null)[] }[] = [
    { name: 'G', label: 'G', frets: [3, 2, 0, 0, 0, 3] },
    { name: 'C', label: 'C', frets: [null, 3, 2, 0, 1, 0] },
    { name: 'D', label: 'D', frets: [null, null, 0, 2, 3, 2] },
    { name: 'Em', label: 'Em', frets: [0, 2, 2, 0, 0, 0] },
    { name: 'Am', label: 'Am', frets: [null, 0, 2, 2, 1, 0] },
    { name: 'A', label: 'A', frets: [null, 0, 2, 2, 2, 0] },
    { name: 'E', label: 'E', frets: [0, 2, 2, 1, 0, 0] },
    { name: 'F', label: 'F', frets: [1, 3, 3, 2, 1, 1] },
    { name: 'Dm', label: 'Dm', frets: [null, null, 0, 2, 3, 1] },
    { name: 'Bm', label: 'Bm', frets: [null, 2, 4, 4, 3, 2] },
    { name: 'A7', label: 'A7', frets: [null, 0, 2, 0, 2, 0] },
    { name: 'E7', label: 'E7', frets: [0, 2, 0, 1, 0, 0] },
    { name: 'Am7', label: 'Am7', frets: [null, 0, 2, 0, 1, 0] },
    { name: 'Cmaj7', label: 'Cmaj7', frets: [null, 3, 2, 0, 0, 0] },
  ];

  function follow(signal: Float64Array, seconds: number, filter?: ChordFilter) {
    const tracker = new ChordTracker();
    let lostAt: number | null = null;
    const shown: string[] = [];
    const committed: string[] = [];
    let settled: string | null = null;
    let changesAfterSettling = 0;
    for (let ms = 50; ms < seconds * 1000; ms += 50) {
      const state = tracker.update(analyzeFrame(frameAt(signal, ms / 1000), SR, { filter }), ms, { filter });
      const label = state.chord ? chordSymbol(candidateToChord({ ...state.chord, bass: null })) : null;
      if (!label && shown.length > 0 && lostAt === null) lostAt = ms;
      if (label && shown[shown.length - 1] !== label) shown.push(label);
      // Pasado el tiempo de asentamiento del rasgueo, el nombre ya no debe cambiar.
      if (ms >= 1200 && label) {
        if (settled === null) settled = label;
        else if (label !== settled) {
          changesAfterSettling += 1;
          settled = label;
        }
      }
      if (state.commit) committed.push(chordSymbol(candidateToChord({ ...state.commit, bass: null })));
    }
    return { shown, committed, changesAfterSettling, lostAt };
  }

  const BODIES: { name: string; body: Body; gain?: number }[] = [
    { name: 'neutra', body: {} },
    { name: 'trastes altos', body: { fretSharp: 14, spread: 14 } },
    { name: 'fundamental débil', body: { weakFundamental: 0.25, spread: 12 } },
    { name: 'púa en el puente', body: { pick: 0.07, fretSharp: 8, spread: 12 } },
    { name: 'poco sustain', body: { shortSustain: 2.5, fretSharp: 8, spread: 12 } },
    { name: 'una cuerda mal pisada', body: { deadStrings: 0.17, fretSharp: 8, spread: 12 } },
    { name: 'ganancia baja', body: { fretSharp: 8, spread: 12 }, gain: 0.009 },
  ];

  /** Cejillas y acordes en trastes altos: donde más se pierde el detector. */
  const FRETTED: { label: string; root: number; frets: (number | null)[] }[] = [
    { label: 'A', root: 9, frets: [5, 7, 7, 6, 5, 5] },
    { label: 'Am', root: 9, frets: [5, 7, 7, 5, 5, 5] },
    { label: 'C', root: 0, frets: [8, 10, 10, 9, 8, 8] },
    { label: 'Cm', root: 0, frets: [8, 10, 10, 8, 8, 8] },
    { label: 'D', root: 2, frets: [10, 12, 12, 11, 10, 10] },
    { label: 'Bb', root: 10, frets: [null, 1, 3, 3, 3, 1] },
    { label: 'B', root: 11, frets: [null, 2, 4, 4, 4, 2] },
    { label: 'Bm', root: 11, frets: [null, 2, 4, 4, 3, 2] },
    { label: 'Dbm', root: 1, frets: [null, 4, 6, 6, 5, 4] },
    { label: 'Gbm', root: 6, frets: [2, 4, 4, 2, 2, 2] },
    { label: 'Ab', root: 8, frets: [4, 6, 6, 5, 4, 4] },
    { label: 'Eb', root: 3, frets: [null, 6, 8, 8, 8, 6] },
    { label: 'D', root: 2, frets: [null, 5, 7, 7, 7, 5] },
    { label: 'E', root: 4, frets: [null, 7, 9, 9, 9, 7] },
    { label: 'Em', root: 4, frets: [null, 7, 9, 9, 8, 7] },
    { label: 'G', root: 7, frets: [null, 10, 12, 12, 12, 10] },
    { label: 'G', root: 7, frets: [3, 5, 5, 4, 3, 3] },
    { label: 'F', root: 5, frets: [1, 3, 3, 2, 1, 1] },
    { label: 'Fm', root: 5, frets: [1, 3, 3, 1, 1, 1] },
    { label: 'A5', root: 9, frets: [5, 7, 7, null, null, null] },
    { label: 'D5', root: 2, frets: [null, 5, 7, 7, null, null] },
    { label: 'A7', root: 9, frets: [5, 7, 5, 6, 5, 5] },
    { label: 'Am7', root: 9, frets: [5, 7, 5, 5, 5, 5] },
    { label: 'D', root: 2, frets: [null, null, 7, 7, 7, 5] },
  ];

  it('cejillas y trastes altos', () => {
    let exact = 0;
    let root = 0;
    let stable = 0;
    let lost = 0;
    let total = 0;
    const byBody = new Map<string, number>();
    const misses: string[] = [];
    FRETTED.forEach((c, i) => {
      BODIES.forEach((b, bi) => {
        for (const seed of [8101, 8209]) {
          const signal = realStrum(c.frets, 3, seed + i * 13 + bi * 7, b.gain ?? 0.063, b.body);
          const { committed, changesAfterSettling, lostAt } = follow(signal, 3, basicChordsFilter);
          if (lostAt !== null && lostAt < 1500) lost += 1;
          total += 1;
          const got = committed[0] ?? 'nada';
          const isExact = committed.length === 1 && got === c.label;
          if (isExact) {
            exact += 1;
            byBody.set(b.name, (byBody.get(b.name) ?? 0) + 1);
          } else misses.push(`${c.label} [${c.frets.map((f) => f ?? 'x').join(' ')}] ${b.name} → capturó [${committed.join(', ')}]`);
          if (committed.length >= 1 && got.startsWith(c.label.replace(/(5|7|m7|m)$/, ''))) root += 1;
          if (changesAfterSettling === 0) stable += 1;
        }
      });
    });
    console.log(
      `Cejillas: exacto ${exact}/${total}, fundamental ${root}/${total}, estable ${stable}/${total}, se pierde antes de 1,5 s: ${lost}\n` +
        BODIES.map((b) => `  ${b.name}: ${byBody.get(b.name) ?? 0}/${FRETTED.length * 2}`).join('\n') +
        `\nMISSES\n${misses.slice(0, 40).join('\n')}`,
    );
    expect(exact / total).toBeGreaterThanOrEqual(0.85);
  });

  it('una toma coloca cada acorde en el pulso en que se tocó', () => {
    const bpm = 100;
    const spb = 60 / bpm;
    const shapes = [CASES[0]!, CASES[3]!, CASES[1]!, CASES[2]!]; // G Em C D
    const results: string[] = [];
    let worstError = 0;
    let ok = 0;
    for (const humanMs of [-25, 0, 30]) {
      for (const seed of [9101, 9207]) {
        const total = shapes.length * 4 * spb + 1;
        const signal = new Float64Array(Math.floor(total * SR));
        shapes.forEach((c, i) => {
          const at = i * 4 * spb + 0.2 + humanMs / 1000;
          const start = Math.floor(at * SR);
          for (let j = start; j < signal.length; j++) signal[j] = signal[j]! * 0.04;
          const strumSignal = realStrum(c.frets, 4 * spb + 1, seed + i);
          for (let j = 0; j < strumSignal.length && start + j < signal.length; j++) signal[start + j] = signal[start + j]! + strumSignal[j]!;
        });
        const tracker = new ChordTracker({ commitMs: 350, newNotesCommitMs: 350, commitAfterOnsetMs: 300 });
        const chords: TakeChord[] = [];
        for (let ms = 50; ms < total * 1000; ms += 50) {
          const state = tracker.update(analyzeFrame(frameAt(signal, ms / 1000), SR), ms);
          if (state.commit) {
            const beat = msToBeat(state.commitOnsetMs, 200, bpm);
            chords.push({ chord: candidateToChord({ ...state.commit, bass: null }), played: state.commitNotes, beat, length: 0 });
          }
        }
        const take: Take = { bpm, beatsPerBar: 4, bars: 4, chords, notes: [] };
        const quantized = quantizeTake(take, 0.5);
        const label = quantized.chords.map((c) => `${chordSymbol(c.chord)}@${c.beat}`).join(' ');
        results.push(`${humanMs} ms: ${label}`);
        if (label === 'G@0 Em@4 C@8 D@12') ok += 1;
        chords.forEach((c, i) => {
          const expected = i * 4 + (humanMs / 1000) / spb;
          if (i < shapes.length) worstError = Math.max(worstError, Math.abs(c.beat - expected) * spb * 1000);
        });
      }
    }
    console.log(`Tomas correctas: ${ok}/6, peor error ${worstError.toFixed(0)} ms\n${results.join('\n')}`);
    expect(ok).toBeGreaterThanOrEqual(5);
    // El rasgueo reparte sus cuerdas en unos 70 ms: por eso la rejilla está activa por defecto.
    expect(worstError).toBeLessThan(150);
  });

  it('la práctica guiada avanza al sonar bien y mide los cambios', () => {
    const shapes = [CASES[0]!, CASES[1]!, CASES[2]!]; // G C D
    const chords = shapes.map((c) => parseChordSymbol(c.label)!);
    const each = 1.5;
    const signal = new Float64Array(Math.floor((shapes.length * 2 * each + 1) * SR));
    for (let i = 0; i < shapes.length * 2; i++) {
      const c = shapes[i % shapes.length]!;
      const start = Math.floor(i * each * SR);
      for (let j = start; j < signal.length; j++) signal[j] = signal[j]! * 0.04;
      const s = realStrum(c.frets, each + 1, 7700 + i);
      for (let j = 0; j < s.length && start + j < signal.length; j++) signal[start + j] = signal[start + j]! + s[j]!;
    }
    const tracker = new ChordTracker();
    const practice = new ProgressionPractice(chords);
    let advanced = 0;
    let last: PracticeFrame | null = null;
    for (let ms = 50; ms < shapes.length * 2 * each * 1000; ms += 50) {
      const state = tracker.update(analyzeFrame(frameAt(signal, ms / 1000), SR), ms);
      last = practice.update(state.heard, state.onset, ms);
      if (last.advanced) advanced += 1;
    }
    const stats = practice.stats();
    console.log(`Práctica: ${advanced} avances, vuelta ${last?.round}\n${stats.map((t) => `${t.label}: ${t.averageMs.toFixed(0)} ms`).join('\n')}`);
    expect(advanced).toBeGreaterThanOrEqual(5);
    expect(last!.round).toBeGreaterThanOrEqual(1);
    expect(stats.map((t) => t.label)).toEqual(expect.arrayContaining(['G → C', 'C → D']));
    // Un cambio dura lo que tarda en sonar bien: cerca de los 1,5 s entre rasgueos.
    for (const t of stats) expect(t.averageMs).toBeLessThan(2500);
  });

  it('un acorde equivocado no hace avanzar la práctica', () => {
    const practice = new ProgressionPractice([parseChordSymbol('G')!, parseChordSymbol('C')!]);
    const signal = realStrum(CASES[3]!.frets, 3, 5555); // Em, no G
    const tracker = new ChordTracker();
    for (let ms = 50; ms < 3000; ms += 50) {
      const state = tracker.update(analyzeFrame(frameAt(signal, ms / 1000), SR), ms);
      expect(practice.update(state.heard, state.onset, ms).advanced).toBe(false);
    }
  });

  it('una melodía de notas largas no repite la nota anterior', () => {
    const melody = [71, 69, 67, 70, 72, 76, 74, 66];
    const each = 1.09; // 2 pulsos a 110 BPM
    const signal = new Float64Array(Math.floor((melody.length * each + 1) * SR));
    melody.forEach((midi, i) => {
      const start = Math.floor(i * each * SR);
      for (let j = start; j < signal.length; j++) signal[j] = 0;
      const n = realStrum(OPEN_STRINGS.map((_, s) => (s === 0 ? midi - 40 : null)), each, 3300 + i);
      for (let j = 0; j < n.length && start + j < signal.length; j++) signal[start + j] = n[j]!;
    });
    const tracker = new MelodyTracker();
    const heard: { midi: number; at: number }[] = [];
    for (let ms = 50; ms < melody.length * each * 1000 + 300; ms += 50) {
      const note = tracker.update(analyzeFrame(frameAt(signal, ms / 1000), SR), ms);
      if (note !== null) heard.push({ midi: note, at: tracker.lastNoteOnsetMs });
    }
    expect(heard.map((h) => h.midi)).toEqual(melody);
    heard.forEach((h, i) => expect(Math.abs(h.at - i * each * 1000)).toBeLessThan(80));
  });

  it('repetir la misma nota con un ataque claro cuenta dos veces', () => {
    const each = 1.09;
    const signal = new Float64Array(Math.floor(3 * each * SR));
    [69, 69, 72].forEach((midi, i) => {
      const start = Math.floor(i * each * SR);
      for (let j = start; j < signal.length; j++) signal[j] = 0;
      const n = realStrum(OPEN_STRINGS.map((_, s) => (s === 0 ? midi - 40 : null)), each, 3400 + i);
      for (let j = 0; j < n.length && start + j < signal.length; j++) signal[start + j] = n[j]!;
    });
    const tracker = new MelodyTracker();
    const heard: number[] = [];
    for (let ms = 50; ms < 3 * each * 1000; ms += 50) {
      const note = tracker.update(analyzeFrame(frameAt(signal, ms / 1000), SR), ms);
      if (note !== null) heard.push(note);
    }
    expect(heard).toEqual([69, 69, 72]);
  });

  describe('la nota exacta', () => {
    const single = (s: number, fret: number) => OPEN_STRINGS.map((_, i) => (i === s ? fret : null));

    it('mide la altura y la octava en todo el mástil, justo después del ataque', () => {
      let ok = 0;
      let total = 0;
      for (let s = 0; s < 6; s++) {
        for (let fret = 0; fret <= 24; fret += 2) {
          for (const body of [{}, { fretSharp: 14, spread: 14 }, { weakFundamental: 0.1, spread: 12 }, { pick: 0.07 }]) {
            const signal = realStrum(single(s, fret), 0.5, 500 + s * 31 + fret, 0.063, body);
            for (const at of [0.06, 0.3]) {
              total += 1;
              if (analyzeFrame(frameAt(signal, at), SR).pitch?.midi === OPEN_STRINGS[s]! + fret) ok += 1;
            }
          }
        }
      }
      expect(ok / total).toBeGreaterThanOrEqual(0.99);
    });

    it('da la octava real por debajo de D2, en afinaciones graves', () => {
      for (const fret of [-2, -4]) {
        const signal = realStrum(single(0, fret), 0.8, 610 + fret);
        expect(analyzeFrame(frameAt(signal, 0.4), SR).pitch?.midi).toBe(40 + fret);
      }
    });

    it('un armónico fuerte no convierte una nota en un acorde', () => {
      for (const s of [0, 1, 2]) {
        for (const fret of [1, 2, 4, 5, 7]) {
          const signal = realStrum(single(s, fret), 1, 700 + s * 11 + fret, 0.063, { pick: 0.07, fretSharp: 8, spread: 12 });
          for (const at of [0.3, 0.6]) {
            expect(soloNote(analyzeFrame(frameAt(signal, at), SR))?.midi).toBe(OPEN_STRINGS[s]! + fret);
          }
        }
      }
    });

    it('un acorde no se toma por una nota sola y conserva su nota más grave', () => {
      const shapes: [number, (number | null)[]][] = [
        [43, [3, 2, 0, 0, 0, 3]],
        [48, [null, 3, 2, 0, 1, 0]],
        [45, [5, 7, 7, 6, 5, 5]],
        [50, [null, 5, 7, 7, null, null]],
      ];
      for (const [low, frets] of shapes) {
        const frame = analyzeFrame(frameAt(realStrum(frets, 1, 800 + low), 0.5), SR);
        expect(soloNote(frame)).toBeNull();
        expect(frame.lowestNote).toBe(low);
      }
    });

    /** Suma notas ya sintetizadas en sus instantes, sobre una mezcla opcional. */
    function play(notes: { s: number; fret: number; at: number }[], seconds: number, under?: Float64Array): Float64Array {
      const out = new Float64Array(Math.floor(seconds * SR));
      if (under) for (let i = 0; i < Math.min(out.length, under.length); i++) out[i] = under[i]!;
      notes.forEach((n, i) => {
        const v = realStrum(single(n.s, n.fret), seconds - n.at, 900 + i * 7 + n.fret);
        const start = Math.floor(n.at * SR);
        for (let j = 0; j < v.length && start + j < out.length; j++) out[start + j] = out[start + j]! + v[j]!;
      });
      return out;
    }

    function listen(signal: Float64Array, fromMs = 0) {
      const tracker = new MelodyTracker();
      const heard: { midi: number; ms: number }[] = [];
      for (let ms = 50; ms < (signal.length / SR) * 1000; ms += 50) {
        const midi = tracker.update(analyzeFrame(frameAt(signal, ms / 1000), SR), ms);
        if (midi !== null && ms >= fromMs) heard.push({ midi, ms });
      }
      return heard;
    }

    it('sigue una melodía rápida y responde enseguida', () => {
      const gap = 0.2;
      const line = [[3, 5], [3, 7], [4, 5], [4, 6], [5, 5], [5, 3], [4, 6], [3, 7]] as const;
      const signal = new Float64Array(Math.floor((line.length * gap + 0.6) * SR));
      line.forEach(([s, fret], i) => {
        const start = Math.floor(i * gap * SR);
        for (let j = start; j < signal.length; j++) signal[j] = signal[j]! * 0.1; // La mano apaga la anterior.
        const v = realStrum(single(s, fret), line.length * gap + 0.6 - i * gap, 1000 + i);
        for (let j = 0; j < v.length && start + j < signal.length; j++) signal[start + j] = signal[start + j]! + v[j]!;
      });
      const heard = listen(signal);
      expect(heard.map((h) => h.midi)).toEqual(line.map(([s, fret]) => OPEN_STRINGS[s]! + fret));
      heard.forEach((h, i) => expect(h.ms - i * gap * 1000).toBeLessThanOrEqual(150));
    });

    it('separa cada nota de lo que sigue sonando debajo', () => {
      const chordUnder = realStrum([null, 3, 2, 0, 1, 0], 5, 1100, 0.063);
      const lead = [[5, 3], [5, 5], [4, 6], [5, 8], [5, 7], [4, 3]] as const;
      const signal = play(lead.map(([s, fret], i) => ({ s, fret, at: 1 + i * 0.5 })), 4.5, chordUnder);
      const heard = listen(signal, 1000).map((h) => h.midi);
      const expected = lead.map(([s, fret]) => OPEN_STRINGS[s]! + fret);
      const found = expected.filter((m) => heard.includes(m)).length;
      expect(found / expected.length).toBeGreaterThanOrEqual(0.8);
      expect(heard.length).toBeLessThanOrEqual(expected.length + 1);
    });
  });

  it('al apagarse el acorde deja de mostrarlo y un nuevo rasgueo lo recupera', () => {
    const seconds = 14;
    const first = realStrum([3, 2, 0, 0, 0, 3], seconds, 2400);
    const second = realStrum([0, 2, 2, 0, 0, 0], 2, 2401);
    const signal = new Float64Array(Math.floor((seconds + 2) * SR));
    signal.set(first, 0);
    signal.set(second, Math.floor(seconds * SR));
    const tracker = new ChordTracker();
    let clearedAt: number | null = null;
    let last: string | null = null;
    for (let ms = 50; ms < (seconds + 2) * 1000; ms += 50) {
      const state = tracker.update(analyzeFrame(frameAt(signal, ms / 1000), SR, { filter: basicChordsFilter }), ms, { filter: basicChordsFilter });
      last = state.chord ? chordSymbol(candidateToChord({ ...state.chord, bass: null })) : null;
      if (!state.chord && clearedAt === null && ms > 1000) clearedAt = ms;
    }
    expect(clearedAt).not.toBeNull();
    expect(clearedAt!).toBeLessThan(seconds * 1000);
    expect(last).toBe('Em');
  });

  describe('filtro de la progresión', () => {
    function gateOver(signal: Float64Array, holdMs?: number) {
      const tracker = new ChordTracker();
      const gate = new ProgressionGate(holdMs);
      const saved: string[] = [];
      for (let ms = 50; ms < (signal.length / SR) * 1000; ms += 50) {
        const frame = analyzeFrame(frameAt(signal, ms / 1000), SR, { filter: basicChordsFilter });
        const state = tracker.update(frame, ms, { filter: basicChordsFilter });
        const result = gate.update(frame, state, ms);
        if (result.commit) saved.push(chordSymbol(candidateToChord({ ...result.commit, bass: null })));
      }
      return saved;
    }

    it('guarda un acorde mantenido 3 segundos, una sola vez', () => {
      const a = realStrum([3, 2, 0, 0, 0, 3], 2, 2100);
      const b = realStrum([3, 2, 0, 0, 0, 3], 2, 2101);
      const c = realStrum([3, 2, 0, 0, 0, 3], 2, 2102);
      const signal = new Float64Array(a.length * 3);
      signal.set(a, 0);
      signal.set(b, a.length);
      signal.set(c, a.length * 2);
      expect(gateOver(signal)).toEqual(['G']);
    });

    it('no guarda lo que dura menos, ni un cambio rápido de acordes', () => {
      const shapes = [[3, 2, 0, 0, 0, 3], [null, 3, 2, 0, 1, 0], [null, null, 0, 2, 3, 2], [0, 2, 2, 0, 0, 0]];
      const parts = shapes.map((s, i) => realStrum(s, 1.5, 2200 + i));
      const signal = new Float64Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) {
        signal.set(p, at);
        at += p.length;
      }
      expect(gateOver(signal)).toEqual([]);
    });

    it('una melodía de notas sueltas no añade acordes', () => {
      const notes = [[3, 5], [3, 7], [4, 5], [4, 6], [5, 5], [5, 3], [4, 6], [3, 7], [3, 5], [4, 5], [5, 3], [5, 5]] as const;
      const each = 0.6;
      const signal = new Float64Array(Math.floor(notes.length * each * SR));
      notes.forEach(([s, fret], i) => {
        const start = Math.floor(i * each * SR);
        for (let j = start; j < signal.length; j++) signal[j] = signal[j]! * 0.3;
        const v = realStrum(OPEN_STRINGS.map((_, k) => (k === s ? fret : null)), each * 3, 2300 + i);
        for (let j = 0; j < v.length && start + j < signal.length; j++) signal[start + j] = signal[start + j]! + v[j]!;
      });
      expect(gateOver(signal)).toEqual([]);
    });
  });

  it('una nota está en la progresión si algún acorde la contiene', () => {
    const progression = [parseChordSymbol('G')!, parseChordSymbol('Em')!];
    expect(chordsWithNote(64, progression).map(chordSymbol)).toEqual(['Em']); // E
    expect(chordsWithNote(67, progression).map(chordSymbol)).toEqual(['G', 'Em']); // G
    expect(chordsWithNote(61, progression)).toEqual([]); // C#
  });

  it('distingue la 7.ª menor de un acorde mayor sin inventarla', () => {
    const sevenths: [string, (number | null)[]][] = [
      ['E7', [12, 14, 12, 13, 12, 12]],
      ['A7', [null, 12, 14, 12, 14, 12]],
      ['A7', [5, 7, 5, 6, 5, 5]],
      ['E7', [0, 2, 0, 1, 0, 0]],
      ['G7', [3, 2, 0, 0, 0, 1]],
      ['C7', [null, 3, 2, 3, 1, 0]],
    ];
    const triads: [string, (number | null)[]][] = [
      ['G', [3, 2, 0, 0, 0, 3]],
      ['E', [0, 2, 2, 1, 0, 0]],
      ['A', [5, 7, 7, 6, 5, 5]],
      ['C', [null, 3, 2, 0, 1, 0]],
      ['B', [null, 2, 4, 4, 4, 2]],
    ];
    const seeds = [1200, 1300];
    // Ante la duda, mejor perder una séptima que inventarla: en una guitarra real un D sonaba a D7.
    let found = 0;
    for (const [label, frets] of sevenths) {
      for (const seed of seeds) {
        if (follow(realStrum(frets, 3, seed + frets.length), 3, basicChordsFilter).committed.join() === label) found += 1;
      }
    }
    expect(found / (sevenths.length * seeds.length)).toBeGreaterThanOrEqual(0.65);
    for (const [label, frets] of triads) {
      for (const seed of seeds) {
        expect(follow(realStrum(frets, 3, seed + frets.length), 3, basicChordsFilter).committed).toEqual([label]);
      }
    }
  });

  it('un acorde sostenido no cambia de nombre mientras suena', () => {
    let stable = 0;
    let total = 0;
    const misses: string[] = [];
    CASES.forEach((c, i) => {
      for (const seed of [5101, 5203, 5307, 5401]) {
        const { shown, committed, changesAfterSettling } = follow(realStrum(c.frets, 5, seed + i * 11), 5);
        total += 1;
        if (changesAfterSettling === 0 && committed.length === 1 && committed[0] === c.label) stable += 1;
        else misses.push(`${c.name} (${seed}) mostró [${shown.join(' → ')}] capturó [${committed.join(', ')}]`);
      }
    });
    console.log(`Estabilidad: ${stable}/${total}\n${misses.join('\n')}`);
    expect(stable / total).toBeGreaterThanOrEqual(0.9);
  });

  it('reconoce un acorde tocado nota por nota', () => {
    let ok = 0;
    let total = 0;
    const misses: string[] = [];
    for (const c of CASES.slice(0, 8)) {
      for (const seed of [6101, 6203]) {
        // Cada cuerda por separado, con 280 ms entre una y otra.
        const signal = new Float64Array(5 * SR);
        let at = 0.1;
        c.frets.forEach((fret, s) => {
          if (fret === null) return;
          const only = c.frets.map((f, i) => (i === s ? fret : null));
          const one = realStrum(only, 3, seed + s, 0.05);
          const start = Math.floor(at * SR);
          for (let j = 0; j < one.length && start + j < signal.length; j++) signal[start + j] = signal[start + j]! + one[j]!;
          at += 0.28;
        });
        const { shown, committed } = follow(signal, 5);
        total += 1;
        if (shown[shown.length - 1] === c.label || committed.includes(c.label)) ok += 1;
        else misses.push(`${c.name} mostró [${shown.join(' → ')}] capturó [${committed.join(', ')}]`);
      }
    }
    console.log(`Nota por nota: ${ok}/${total}\n${misses.join('\n')}`);
    expect(ok / total).toBeGreaterThanOrEqual(0.85);
  });

  it('sigue una progresión real sin capturas de más', () => {
    const shapes = [CASES[0]!, CASES[3]!, CASES[1]!, CASES[2]!]; // G Em C D
    let ok = 0;
    const seen: string[] = [];
    for (const seed of [7101, 7203, 7307, 7401, 7507]) {
      const each = 1.5;
      const signal = new Float64Array(Math.floor((shapes.length * each + 1) * SR));
      shapes.forEach((c, i) => {
        const start = Math.floor(i * each * SR);
        for (let j = start; j < signal.length; j++) signal[j] = signal[j]! * 0.04;
        const s = realStrum(c.frets, each + 1, seed + i);
        for (let j = 0; j < s.length && start + j < signal.length; j++) signal[start + j] = signal[start + j]! + s[j]!;
      });
      const { committed } = follow(signal, shapes.length * each);
      seen.push(committed.join(' '));
      if (committed.join(' ') === 'G Em C D') ok += 1;
    }
    console.log(`Progresión: ${ok}/5\n${seen.join('\n')}`);
    expect(ok).toBeGreaterThanOrEqual(4);
  });
});

describe('sensibilidad: solo se captura lo que se toca con intención', () => {
  const capture = (signal: Float64Array, seconds: number) => {
    const tracker = new ChordTracker();
    const committed: string[] = [];
    for (let ms = 50; ms < seconds * 1000; ms += 50) {
      const state = tracker.update(analyzeFrame(frameAt(signal, ms / 1000), SR), ms);
      if (state.commit) committed.push(chordSymbol(candidateToChord({ ...state.commit, bass: null })));
    }
    return committed;
  };

  /** Una voz por el micro: varios armónicos, con la afinación moviéndose sin parar. */
  function voice(seconds: number, level: number, seed: number): Float64Array {
    const rand = rng(seed);
    const out = new Float64Array(Math.floor(seconds * SR));
    let phase = 0;
    let target = 140;
    let f = 140;
    for (let i = 0; i < out.length; i++) {
      if (i % 9000 === 0) target = 100 + rand() * 120;
      f += (target - f) * 0.0004;
      const vibrato = 1 + 0.02 * Math.sin((2 * Math.PI * 5.5 * i) / SR);
      phase += (2 * Math.PI * f * vibrato) / SR;
      const syllable = 0.5 + 0.5 * Math.sin((2 * Math.PI * 1.7 * i) / SR);
      out[i] = level * syllable * (Math.sin(phase) + 0.6 * Math.sin(2 * phase) + 0.5 * Math.sin(3 * phase) + 0.3 * Math.sin(5 * phase));
    }
    return out;
  }

  it('una voz por el micro no llena la progresión', () => {
    for (const seed of [31, 32, 33]) {
      expect(capture(voice(15, 0.02, seed), 15)).toEqual([]);
    }
  });

  it('el ruido de una sala silenciosa no captura nada', () => {
    const rand = rng(44);
    const noise = new Float64Array(10 * SR);
    for (let i = 0; i < noise.length; i++) noise[i] = (rand() * 2 - 1) * 0.0006;
    expect(capture(noise, 10)).toEqual([]);
  });

  it('un acorde que suena solo un instante, de paso, no se guarda', () => {
    const g = strum([3, 2, 0, 0, 0, 3], 3, TIMBRES[0]!, 61);
    const am = strum([null, 0, 2, 2, 1, 0], 4, TIMBRES[0]!, 62);
    const signal = new Float64Array(6 * SR);
    // El acorde de paso dura 0,4 s y la mano lo apaga; el de verdad queda sonando.
    for (let i = 0; i < 0.4 * SR; i++) signal[i] = g[i]!;
    for (let i = 0; i < am.length; i++) {
      const at = Math.floor(0.4 * SR) + i;
      if (at < signal.length) signal[at] = am[i]!;
    }
    expect(capture(signal, 6).map(triadOf)).toEqual(['Am']);
  });

  it('mientras se mantiene el acorde informa de lo que falta para guardarlo', () => {
    const signal = strum([null, 3, 2, 0, 1, 0], 3, TIMBRES[0]!, 71);
    const tracker = new ChordTracker();
    let maxConfirming = 0;
    let saved = 0;
    for (let ms = 50; ms < 3000; ms += 50) {
      const state = tracker.update(analyzeFrame(frameAt(signal, ms / 1000), SR), ms);
      maxConfirming = Math.max(maxConfirming, state.confirming);
      if (state.commit) {
        saved += 1;
        expect(state.commitNotes.length).toBeGreaterThanOrEqual(3);
      }
    }
    expect(saved).toBe(1);
    expect(maxConfirming).toBeGreaterThan(0.5);
  });
});

describe('dónde se tocó el acorde', () => {
  it('propone la posición que encaja con las notas que sonaron', () => {
    // A en cejilla del traste 5: su nota más aguda (A4) no existe en la forma abierta.
    const played = guitarFretsToMidi([5, 7, 7, 6, 5, 5]);
    expect(rankGuitarShapes(9, 'major', played)[0]).toEqual([5, 7, 7, 6, 5, 5]);
    // C en el traste 8 frente al C abierto.
    expect(rankGuitarShapes(0, 'major', guitarFretsToMidi([8, 10, 10, 9, 8, 8]))[0]).toEqual([8, 10, 10, 9, 8, 8]);
    expect(rankGuitarShapes(0, 'major', guitarFretsToMidi([null, 3, 2, 0, 1, 0]))[0]).toEqual([null, 3, 2, 0, 1, 0]);
  });

  it('deduce la posición a partir de lo que realmente oye el detector', () => {
    const tracker = new ChordTracker();
    const signal = strum([5, 7, 7, 5, 5, 5], 3, TIMBRES[0]!, 501); // Am en el traste 5
    let played: number[] = [];
    for (let ms = 50; ms < 2500; ms += 50) {
      const state = tracker.update(analyzeFrame(frameAt(signal, ms / 1000), SR), ms);
      if (state.commit) played = state.commitNotes;
    }
    expect(played).toContain(69); // A4: solo existe en la forma alta
    expect(rankGuitarShapes(9, 'minor', played)[0]).toEqual([5, 7, 7, 5, 5, 5]);
  });

  it('sin información usa la forma más habitual', () => {
    expect(rankGuitarShapes(7, 'major', [])[0]).toEqual([3, 2, 0, 0, 0, 3]);
  });
});

/**
 * Ganancia para que una nota suene a unos -26 dBFS de media en sus primeros 300 ms, como una
 * guitarra bien ajustada. Normalizar por el pico no sirve: la pastilla da picos muy agudos y
 * la nota quedaba a -44 dB, el nivel al que una guitarra real vibra sola sin tocarla.
 */
function noteLevel(n: Float64Array): number {
  const count = Math.min(n.length, Math.floor(0.3 * SR));
  let energy = 0;
  for (let i = 0; i < count; i++) energy += n[i]! * n[i]!;
  return 0.05 / (Math.sqrt(energy / count) || 1);
}

describe('melodía', () => {
  const k = key(parseNote('C')!, 'major');
  const c = parseChordSymbol('C')!;

  it('clasifica cada nota respecto al acorde y la tonalidad', () => {
    expect(judgeMelodyNote(64, c, k)).toBe('chord'); // E
    expect(judgeMelodyNote(67, c, k)).toBe('chord'); // G
    expect(judgeMelodyNote(62, c, k)).toBe('scale'); // D
    expect(judgeMelodyNote(61, c, k)).toBe('outside'); // C#
  });

  it('sigue una melodía tocada nota a nota', () => {
    const melody = [60, 62, 64, 65, 67, 64, 62, 60];
    const gap = 0.45;
    const signal = new Float64Array(Math.floor((melody.length * gap + 1) * SR));
    melody.forEach((midi, i) => {
      const n = pluck(midi, 1.2, TIMBRES[0]!, rng(900 + i));
      const start = Math.floor(i * gap * SR);
      // La nota anterior se apaga al pisar la siguiente, como con una mano real.
      for (let j = start; j < signal.length; j++) signal[j] = signal[j]! * 0.2;
      const level = noteLevel(n);
      for (let j = 0; j < n.length && start + j < signal.length; j++) signal[start + j] = signal[start + j]! + n[j]! * level;
    });
    const tracker = new MelodyTracker();
    const heard: number[] = [];
    for (let ms = 50; ms < (melody.length * gap + 0.5) * 1000; ms += 50) {
      const note = tracker.update(analyzeFrame(frameAt(signal, ms / 1000), SR), ms);
      if (note !== null) heard.push(note);
    }
    expect(heard).toEqual(melody);
  });

  it('una nota sola tras un silencio cuenta una vez', () => {
    const signal = new Float64Array(6 * SR);
    for (const [at, midi] of [[0.5, 69], [2, 72], [3.5, 74]] as const) {
      const n = pluck(midi, 1.2, TIMBRES[0]!, rng(midi));
      const level = noteLevel(n);
      const start = Math.floor(at * SR);
      for (let j = 0; j < n.length; j++) signal[start + j] = n[j]! * level;
    }
    const tracker = new MelodyTracker();
    const heard: number[] = [];
    for (let ms = 50; ms < 6000; ms += 50) {
      const note = tracker.update(analyzeFrame(frameAt(signal, ms / 1000), SR), ms);
      if (note !== null) heard.push(note);
    }
    expect(heard).toEqual([69, 72, 74]);
  });

  it('el silencio no genera notas', () => {
    const tracker = new MelodyTracker();
    const silence = new Float64Array(FRAME);
    for (let ms = 50; ms < 2000; ms += 50) expect(tracker.update(analyzeFrame(silence, SR), ms)).toBeNull();
  });
});

describe('tomas', () => {
  const am = parseChordSymbol('Am')!;
  const f = parseChordSymbol('F')!;
  const base = { bpm: 120, beatsPerBar: 4, bars: 2 };

  it('cuantiza a la rejilla elegida sin alterar la toma original', () => {
    const take: Take = {
      ...base,
      chords: [{ chord: am, played: [], beat: 0.1, length: 0 }, { chord: f, played: [], beat: 3.9, length: 0 }],
      notes: [
        { midi: 69, beat: 0.26, length: 0, fit: 'chord' },
        { midi: 72, beat: 1.48, length: 0, fit: 'chord' },
      ],
    };
    const q = quantizeTake(take, 0.5);
    expect(q.chords.map((c) => [c.beat, c.length])).toEqual([[0, 4], [4, 4]]);
    expect(q.notes.map((n) => n.beat)).toEqual([0.5, 1.5]);
    expect(take.chords[0]!.beat).toBe(0.1);
    expect(quantizeTake(take, 0).chords[0]!.beat).toBeCloseTo(0.1);
  });

  it('une repeticiones del mismo acorde y no se sale de la toma', () => {
    const take: Take = {
      ...base,
      chords: [
        { chord: am, played: [], beat: -0.2, length: 0 },
        { chord: am, played: [], beat: 2, length: 0 },
        { chord: f, played: [], beat: 6, length: 0 },
      ],
      notes: [{ midi: 69, beat: 8.4, length: 0, fit: 'chord' }],
    };
    const q = quantizeTake(take, 1);
    expect(q.chords.map((c) => [chordSymbol(c.chord), c.beat, c.length])).toEqual([['Am', 0, 6], ['F', 6, 2]]);
    expect(q.notes).toEqual([]);
  });

  it('sabe qué acorde suena en cada pulso', () => {
    const chords = uniformTakeChords([{ chord: am, played: [] }, { chord: f, played: [] }], 4, 16);
    expect(chords.map((c) => c.beat)).toEqual([0, 4, 8, 12]);
    expect(chordSymbol(chordAtBeat(chords, 5)!.chord)).toBe('F');
    expect(chordSymbol(chordAtBeat(chords, 8)!.chord)).toBe('Am');
    expect(chordAtBeat([], 3)).toBeNull();
  });

  it('convierte tiempo en pulsos', () => {
    expect(msToBeat(1500, 500, 120)).toBeCloseTo(2);
  });
});

describe('tutor y filtros', () => {
  const heardOf = (...names: string[]) =>
    names.map((n) => ({ pc: chroma(parseNote(n)!), strength: 0.8 }));

  it('da por bueno un acorde aunque falte la 5.ª', () => {
    const g = parseChordSymbol('G')!;
    expect(checkAgainstChord(g, heardOf('G', 'B', 'D')).status).toBe('correct');
    expect(checkAgainstChord(g, heardOf('G', 'B')).status).toBe('correct');
  });

  it('señala la nota que falta y la que sobra', () => {
    const am = parseChordSymbol('Am')!;
    const noThird = checkAgainstChord(am, heardOf('A', 'E'));
    expect(noThird.status).toBe('close');
    expect(noThird.missing).toEqual([chroma(parseNote('C')!)]);
    const wrongThird = checkAgainstChord(am, heardOf('A', 'C#', 'E'));
    expect(wrongThird.extra).toEqual([chroma(parseNote('C#')!)]);
    expect(wrongThird.missing).toEqual([chroma(parseNote('C')!)]);
    expect(wrongThird.status).toBe('wrong');
  });

  it('un armónico débil no cuenta como error y el silencio no es un fallo', () => {
    const c = parseChordSymbol('C')!;
    const heard = [...heardOf('C', 'E', 'G'), { pc: chroma(parseNote('D')!), strength: 0.1 }];
    expect(checkAgainstChord(c, heard).status).toBe('correct');
    expect(checkAgainstChord(c, []).status).toBe('silent');
  });

  it('el filtro de tonalidad solo deja los acordes propios', () => {
    const filter = keyChordsFilter(key(parseNote('C')!, 'major'));
    expect(filter(7, 'major')).toBe(true); // G
    expect(filter(9, 'minor')).toBe(true); // Am
    expect(filter(9, 'major')).toBe(false); // A
    expect(filter(1, 'major')).toBe(false); // C#
    expect(basicChordsFilter(0, 'augmented')).toBe(false);
    expect(basicChordsFilter(0, 'minor7')).toBe(true);
  });
});

describe('ortografía y tonalidad', () => {
  it('escribe las notas según la tonalidad', () => {
    expect(noteToAscii(spellPitchClass(10, key(parseNote('F')!, 'major')))).toBe('Bb');
    expect(noteToAscii(spellPitchClass(6, key(parseNote('D')!, 'major')))).toBe('F#');
    expect(noteToAscii(spellPitchClass(8, key(parseNote('C')!, 'minor')))).toBe('Ab');
  });

  const chordsOf = (...symbols: string[]) => symbols.map((s) => parseChordSymbol(s)!);
  const best = (...symbols: string[]) => {
    const k = estimateKeyFromChords(chordsOf(...symbols))[0]!.key;
    return `${noteToAscii(k.tonic)} ${k.mode}`;
  };

  it('estima la tonalidad de progresiones habituales', () => {
    expect(best('C', 'G', 'Am', 'F')).toBe('C major');
    expect(best('G', 'D', 'Em', 'C')).toBe('G major');
    expect(best('Am', 'F', 'C', 'G', 'Am')).toBe('A minor');
    expect(best('Em', 'C', 'G', 'D', 'Em')).toBe('E minor');
    expect(best('Am', 'G', 'F', 'E')).toBe('A minor');
    expect(best('D', 'A', 'Bm', 'G')).toBe('D major');
  });

  it('no falla sin acordes', () => {
    expect(estimateKeyFromChords([])).toEqual([]);
    expect(chord(parseNote('C')!, 'major').notes).toHaveLength(3);
  });
});

/**
 * Quita las extensiones del nombre: Am7 → Am, Cmaj7 → C, Gadd9 → G.
 * Problema conocido: en la cuerda sintética brillante, el 3.er armónico a veces se lee
 * como una 7.ª o 9.ª. Estos tests exigen lo esencial (fundamental y tríada correctas).
 * El acorde exacto con una cuerda más realista se exige en 'la física de una guitarra real'.
 */
const triadOf = (symbol: string) => symbol.replace(/\/.*$/, '').replace(/(maj7|maj9|add9|7|9)$/, '');

describe('seguimiento en el tiempo', () => {
  /** Simula el bucle en vivo: varios rasgueos seguidos analizados cada 50 ms. */
  function runProgression(progression: (number | null)[][], secondsEach: number, t: Timbre) {
    const signal = new Float64Array(Math.floor(progression.length * secondsEach * SR) + SR);
    progression.forEach((frets, i) => {
      const s = strum(frets, secondsEach + 0.5, t, 200 + i);
      const start = Math.floor(i * secondsEach * SR);
      // Al cambiar de acorde, la mano apaga las cuerdas anteriores (unos -34 dB).
      for (let j = start; j < signal.length; j++) signal[j] = signal[j]! * 0.02;
      for (let j = 0; j < s.length && start + j < signal.length; j++) {
        signal[start + j] = signal[start + j]! + s[j]!;
      }
    });
    const tracker = new ChordTracker();
    const committed: string[] = [];
    const end = progression.length * secondsEach;
    for (let ms = 50; ms < end * 1000; ms += 50) {
      const state = tracker.update(analyzeFrame(frameAt(signal, ms / 1000), SR), ms);
      if (state.commit) committed.push(chordSymbol(candidateToChord(state.commit)));
    }
    return committed;
  }

  const C = [null, 3, 2, 0, 1, 0];
  const G = [3, 2, 0, 0, 0, 3];
  const AM = [null, 0, 2, 2, 1, 0];
  const F = [1, 3, 3, 2, 1, 1];
  const EM = [0, 2, 2, 0, 0, 0];
  const D = [null, null, 0, 2, 3, 2];

  it('captura una progresión tal y como se toca, una vez por acorde', () => {
    for (const t of TIMBRES.slice(0, 3)) {
      expect(runProgression([C, G, AM, F], 2, t).map(triadOf)).toEqual(['C', 'G', 'Am', 'F']);
    }
  });

  it('sigue un cambio de acorde cada segundo y medio', () => {
    expect(runProgression([EM, C, G, D], 1.5, TIMBRES[0]!).map(triadOf)).toEqual(['Em', 'C', 'G', 'D']);
  });

  it('un acorde que se apaga no genera capturas falsas', () => {
    expect(runProgression([AM], 6, TIMBRES[0]!)).toEqual(['Am']);
  });

  // Medido en una interfaz real con la guitarra conectada y sin rasguear: D3 y A3
  // vibrando solas a unos -50 dBFS, con 9 dB de fluctuación y ruido de fondo.
  function restingSignal(seconds: number, seed: number): Float64Array {
    const rand = rng(seed);
    const out = new Float64Array(Math.floor(seconds * SR));
    for (let i = 0; i < out.length; i++) {
      const t = i / SR;
      const swell = 0.0032 * (1 + 0.3 * Math.sin(2 * Math.PI * 0.35 * t) + 0.17 * Math.sin(2 * Math.PI * 0.9 * t));
      out[i] =
        swell * Math.sin(2 * Math.PI * 146.83 * t) +
        swell * 0.5 * Math.sin(2 * Math.PI * 220 * t) +
        swell * 0.2 * Math.sin(2 * Math.PI * 1102 * t) +
        (rand() * 2 - 1) * 0.0012;
    }
    return out;
  }

  it('las cuerdas que vibran solas no se capturan como acordes', () => {
    const signal = restingSignal(12, 11);
    const tracker = new ChordTracker();
    const committed: string[] = [];
    for (let ms = 50; ms < 12000; ms += 50) {
      const state = tracker.update(analyzeFrame(frameAt(signal, ms / 1000), SR), ms);
      if (state.commit) committed.push(chordSymbol(candidateToChord(state.commit)));
    }
    expect(committed).toEqual([]);
  });

  it('sobre ese mismo reposo, un rasgueo real sí se captura', () => {
    const signal = restingSignal(10, 12);
    const am = strum([null, 0, 2, 2, 1, 0], 3, TIMBRES[0]!, 21);
    const g = strum([3, 2, 0, 0, 0, 3], 3, TIMBRES[0]!, 22);
    const mix = (s: Float64Array, at: number, gain: number) => {
      const start = Math.floor(at * SR);
      // La mano que rasguea apaga lo que vibraba: el fondo baja unos 12 dB.
      for (let j = start; j < signal.length; j++) signal[j] = signal[j]! * 0.25;
      for (let j = 0; j < s.length && start + j < signal.length; j++) signal[start + j] = signal[start + j]! + s[j]! * gain;
    };
    // Rasgueo con la ganancia baja: unos -34 dBFS de RMS.
    mix(am, 3, 0.32);
    mix(g, 6, 0.32);
    const tracker = new ChordTracker();
    const committed: string[] = [];
    for (let ms = 50; ms < 10000; ms += 50) {
      const state = tracker.update(analyzeFrame(frameAt(signal, ms / 1000), SR), ms);
      if (state.commit) committed.push(chordSymbol(candidateToChord(state.commit)));
    }
    expect(committed.map(triadOf)).toEqual(['Am', 'G']);
  });

  it('no captura nada con silencio', () => {
    const tracker = new ChordTracker();
    const silence = new Float64Array(FRAME);
    for (let ms = 50; ms < 2000; ms += 50) {
      const state = tracker.update(analyzeFrame(silence, SR), ms);
      expect(state.commit).toBeNull();
      expect(state.chord).toBeNull();
    }
  });
});

/**
 * Guitarra real por entrada directa: G, Am, D y Em, 20 segundos. Sus armónicos son casi tan
 * fuertes como las notas, y es la prueba que más se parece al uso de verdad. Las etiquetas se
 * dedujeron del propio audio (espectro y notas), no las dictó quien tocó.
 */
describe('grabación real', () => {
  function load() {
    const b = readFileSync(new URL('./__fixtures__/guitarra-directa-g-am-d-em.wav', import.meta.url));
    const channels = b.readUInt16LE(22);
    const rate = b.readUInt32LE(24);
    const n = Math.floor((b.length - 44) / (2 * channels));
    const guitar = new Float32Array(n);
    for (let i = 0; i < n; i++) guitar[i] = b.readInt16LE(44 + 2 * (i * channels + 1)) / 32768;
    return { guitar, rate };
  }

  function run(holdMs: number, effect: (x: Float32Array, rate: number) => Float32Array = (x) => x) {
    const loaded = load();
    const rate = loaded.rate;
    const guitar = effect(loaded.guitar, rate);
    const size = recommendedFrameSize(rate);
    const tracker = new ChordTracker();
    const gate = new ProgressionGate(holdMs);
    const frame = new Float32Array(size);
    const saved: string[] = [];
    const fast: string[] = [];
    let shown = 0;
    let right = 0;
    const name = (c: Parameters<typeof candidateToChord>[0]) => chordSymbol(candidateToChord({ ...c, bass: null }));
    for (let ms = 50; ms < (guitar.length / rate) * 1000; ms += 50) {
      const end = Math.floor((ms / 1000) * rate);
      frame.fill(0);
      for (let i = Math.max(0, end - size); i < end; i++) frame[i - (end - size)] = guitar[i]!;
      const analysis = analyzeFrame(frame, rate, { filter: basicChordsFilter });
      const state = tracker.update(analysis, ms, { filter: basicChordsFilter });
      if (state.commit) fast.push(name(state.commit));
      const result = gate.update(analysis, state, ms);
      if (result.commit) saved.push(name(result.commit));
      // Desde el primer rasgueo (1,85 s), lo que se muestra debe ser uno de los cuatro acordes.
      if (ms > 1800 && state.chord) {
        shown += 1;
        if (['G', 'Am', 'D', 'Em'].includes(name(state.chord))) right += 1;
      }
    }
    return { saved, fast, accuracy: right / Math.max(1, shown) };
  }

  describe('con efectos de pedalera', () => {
    // Efectos aproximados aplicados a la misma grabación: la distorsión aplasta los ataques e inventa
    // notas por intermodulación; el compresor quita la caída natural del acorde.
    const lowpass = (x: Float32Array, rate: number, fc: number) => {
      const a = 1 - Math.exp((-2 * Math.PI * fc) / rate);
      let s1 = 0;
      let s2 = 0;
      return x.map((v) => {
        s1 += a * (v - s1);
        s2 += a * (s1 - s2);
        return s2;
      });
    };
    const drive = (gain: number) => (x: Float32Array, rate: number) =>
      lowpass(x.map((v) => Math.tanh(gain * v + 0.15) - Math.tanh(0.15)), rate, 4500);
    const compressor = (x: Float32Array) => {
      let env = 0;
      return x.map((v) => {
        const level = Math.abs(v);
        env += (level > env ? 0.01 : 0.0002) * (level - env);
        return v * (env > 0.05 ? Math.pow(env / 0.05, -0.75) : 1) * 3;
      });
    };
    const chorus = (x: Float32Array, rate: number) =>
      x.map((v, i) => {
        const d = ((7 + 2 * (1 + Math.sin((2 * Math.PI * 0.8 * i) / rate))) * rate) / 1000;
        const k = Math.floor(i - d);
        const f = i - d - k;
        return 0.5 * v + (k >= 1 ? 0.5 * (x[k]! * (1 - f) + x[k + 1]! * f) : 0);
      });
    const cases: [string, (x: Float32Array, rate: number) => Float32Array][] = [
      ['overdrive', drive(8)],
      ['crunch', drive(25)],
      ['fuzz', (x, rate) => lowpass(x.map((v) => Math.max(-1, Math.min(1, v * 60)) * 0.7), rate, 4500)],
      ['compresor', compressor],
      ['chorus', chorus],
    ];
    for (const [label, effect] of cases) {
      it(`${label}: muestra el acorde correcto y solo guarda acordes tocados`, () => {
        const { saved, accuracy } = run(3000, effect);
        expect(accuracy).toBeGreaterThanOrEqual(0.85);
        expect(saved.length).toBeGreaterThanOrEqual(3);
        for (const s of saved) expect(['G', 'Am', 'D', 'Em']).toContain(s);
      });
    }
  });

  it('reconoce los cuatro acordes, una vez cada uno, y no inventa ninguno', () => {
    expect(run(3000).saved).toEqual(['G', 'Am', 'D', 'Em']);
  });

  it('antes del primer rasgueo no muestra nada: la cuerda en reposo no es música', () => {
    // Hasta 1,8 s la señal es una cuerda vibrando sola, a unos -43 dB.
    const { guitar, rate } = load();
    const size = recommendedFrameSize(rate);
    const chords = new ChordTracker();
    const melody = new MelodyTracker();
    const frame = new Float32Array(size);
    let shown = 0;
    let notes = 0;
    let shownAfter = false;
    for (let ms = 50; ms < 3000; ms += 50) {
      const end = Math.floor((ms / 1000) * rate);
      frame.fill(0);
      for (let i = Math.max(0, end - size); i < end; i++) frame[i - (end - size)] = guitar[i]!;
      const analysis = analyzeFrame(frame, rate, { filter: basicChordsFilter });
      const state = chords.update(analysis, ms, { filter: basicChordsFilter });
      const note = melody.update(analysis, ms);
      if (ms <= 1800) {
        if (state.chord) shown += 1;
        if (note !== null) notes += 1;
      } else if (state.chord) shownAfter = true;
    }
    expect(shown).toBe(0);
    expect(notes).toBe(0);
    expect(shownAfter).toBe(true);
  });

  it('el seguimiento rápido de las tomas tampoco inventa acordes', () => {
    expect(run(3000).fast).toEqual(['G', 'Am', 'D', 'Em']);
  });
});
