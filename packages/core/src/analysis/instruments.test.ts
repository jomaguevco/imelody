import { describe, expect, it } from 'vitest';
import {
  ChordTracker,
  MelodyTracker,
  analyzeFrame,
  basicChordsFilter,
  candidateToChord,
  recommendedFrameSize,
  soloNote,
  type ListenInstrument,
} from './listen.js';
import { DrumDetector, type DrumKind } from './drums.js';
import { chordSymbol } from '../theory/chord.js';

const SR = 48000;
const FRAME = recommendedFrameSize(SR);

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

/** Cuerda pulsada (Karplus-Strong) con la púa en `pick` y el filtro del lazo en `damping`. */
function pluck(midi: number, seconds: number, rand: () => number, pick = 0.2, damping = 0.5, decay = 0.996): Float64Array {
  const f = 440 * Math.pow(2, (midi - 69 + (rand() - 0.5) * 0.08) / 12);
  const n = Math.floor(seconds * SR);
  const out = new Float64Array(n);
  const target = SR / f - damping;
  const size = Math.ceil(target);
  const frac = size - target;
  const line = new Float64Array(size);
  const at = Math.max(1, Math.round(size * pick));
  for (let i = 0; i < size; i++) line[i] = (i < at ? i / at : (size - i) / (size - at)) * 0.9 + (rand() * 2 - 1) * 0.1;
  let mean = 0;
  for (let i = 0; i < size; i++) mean += line[i]! / size;
  for (let i = 0; i < size; i++) line[i] = line[i]! - mean;
  let idx = 0;
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const delayed = line[idx]! * (1 - frac) + line[(idx + 1) % size]! * frac;
    out[i] = delayed;
    line[idx] = ((1 - damping) * delayed + damping * prev) * decay;
    prev = delayed;
    idx = (idx + 1) % size;
  }
  return out;
}

/** Normaliza a -24 dBFS de RMS en el primer segundo, como una entrada bien ajustada. */
function level(out: Float64Array): Float64Array {
  const first = Math.min(out.length, SR);
  let e = 0;
  for (let i = 0; i < first; i++) e += out[i]! * out[i]!;
  const g = 0.063 / (Math.sqrt(e / first) || 1);
  for (let i = 0; i < out.length; i++) out[i] = out[i]! * g;
  return out;
}

/** Rasgueo de un instrumento de cuerdas pulsadas con sus alturas absolutas (MIDI). */
function strumMidis(midis: number[], seconds: number, seed: number, pick = 0.2): Float64Array {
  const rand = rng(seed);
  const out = new Float64Array(Math.floor(seconds * SR));
  let delay = 0;
  for (const m of midis) {
    const v = pluck(m, seconds, rand, pick);
    const lv = 0.6 + rand() * 0.4;
    const start = Math.floor(delay * SR);
    for (let i = start; i < out.length; i++) out[i] = out[i]! + v[i - start]! * lv;
    delay += 0.008 + rand() * 0.01;
  }
  return level(out);
}

/**
 * Nota de piano: parciales inarmónicos (f·h·√(1+B·h²)), tres cuerdas algo desafinadas que
 * baten, agudos que se apagan antes y un fundamental débil en el registro grave.
 */
function pianoNote(midi: number, seconds: number, rand: () => number): Float64Array {
  const f0 = 440 * Math.pow(2, (midi - 69) / 12);
  const B = 0.00025 * Math.pow(2, (midi - 48) / 14);
  const n = Math.floor(seconds * SR);
  const out = new Float64Array(n);
  for (let h = 1; h <= 30; h++) {
    const f = f0 * h * Math.sqrt(1 + B * h * h);
    if (f > 9000) break;
    let amp = 1 / Math.pow(h, 1.1);
    if (h === 1 && midi < 40) amp *= 0.3;
    const rate = 0.7 + 0.35 * h + midi / 40;
    for (const detune of [-0.8, 0, 0.9]) {
      const ff = f * Math.pow(2, (detune + (rand() - 0.5) * 0.4) / 1200);
      const phase = rand() * 2 * Math.PI;
      for (let i = 0; i < n; i++) out[i] = out[i]! + (amp / 3) * Math.sin((2 * Math.PI * ff * i) / SR + phase) * Math.exp((-rate * i) / SR);
    }
  }
  return out;
}

function pianoChord(midis: number[], seconds: number, seed: number): Float64Array {
  const rand = rng(seed);
  const out = new Float64Array(Math.floor(seconds * SR));
  for (const m of midis) {
    const v = pianoNote(m, seconds, rand);
    const lv = 0.7 + rand() * 0.3;
    for (let i = 0; i < out.length; i++) out[i] = out[i]! + v[i]! * lv;
  }
  return level(out);
}

function frameAt(signal: Float64Array, atSeconds: number): Float64Array {
  const end = Math.min(signal.length, Math.floor(atSeconds * SR));
  const out = new Float64Array(FRAME);
  const start = end - FRAME;
  for (let i = Math.max(0, start); i < end; i++) out[i - start] = signal[i]!;
  return out;
}

const name = (instrument: ListenInstrument, signal: Float64Array, at: number) => {
  const top = analyzeFrame(frameAt(signal, at), SR, { filter: basicChordsFilter, instrument }).candidates[0];
  return top ? chordSymbol(candidateToChord(top)) : '—';
};

/** Lo que mostraría la app tras ~1,5 s de tocar el acorde: el seguimiento, no un frame suelto. */
function tracked(instrument: ListenInstrument, signal: Float64Array): string {
  const tracker = new ChordTracker();
  let last = '—';
  for (let ms = 50; ms <= 1500; ms += 50) {
    const a = analyzeFrame(frameAt(signal, ms / 1000), SR, { filter: basicChordsFilter, instrument });
    const st = tracker.update(a, ms, { filter: basicChordsFilter, instrument });
    if (st.chord) last = chordSymbol(candidateToChord(st.chord));
  }
  return last;
}

function score(cases: { expected: string; got: string[] }[]) {
  let ok = 0;
  let total = 0;
  const misses: string[] = [];
  for (const c of cases)
    for (const g of c.got) {
      total += 1;
      if (g === c.expected) ok += 1;
      else misses.push(`${c.expected} → ${g}`);
    }
  return { rate: ok / total, misses };
}

describe('ukelele (afinación reentrante G4 C4 E4 A4)', () => {
  const UKE = [67, 60, 64, 69];
  const SHAPES: [string, number[]][] = [
    ['C', [0, 0, 0, 3]],
    ['Am', [2, 0, 0, 0]],
    ['F', [2, 0, 1, 0]],
    ['G', [0, 2, 3, 2]],
    ['Em', [0, 4, 3, 2]],
    ['D', [2, 2, 2, 0]],
    ['G7', [0, 2, 1, 2]],
    ['Dm', [2, 2, 1, 0]],
    ['A', [2, 1, 0, 0]],
    ['E7', [1, 2, 0, 2]],
  ];
  it('nombra los acordes sin inventar inversiones por la cuerda G aguda', () => {
    const cases = SHAPES.flatMap(([expected, frets], si) =>
      [1, 2, 3].map((seed) => {
        const s = strumMidis(frets.map((f, i) => UKE[i]! + f), 1.6, seed * 31 + si, 0.3);
        return { expected, got: [name('ukulele', s, 0.4), name('ukulele', s, 0.8), tracked('ukulele', s)] };
      }),
    );
    const { rate, misses } = score(cases);
    console.log(`Ukelele: ${(rate * 100).toFixed(0)}%`, misses.slice(0, 12).join(' · '));
    expect(rate).toBeGreaterThanOrEqual(0.85);
  });
});

describe('charango (G4 C5 E5 A4 E5, órdenes dobles)', () => {
  // Cada orden doble suena como dos cuerdas casi al unísono; la central, en octavas.
  const COURSES = [[67, 67], [72, 72], [64, 76], [69, 69], [76, 76]];
  const SHAPES: [string, number[]][] = [
    ['C', [0, 0, 0, 3, 0]],
    ['Am', [2, 0, 0, 0, 0]],
    ['F', [2, 0, 1, 0, 1]],
    ['G', [0, 2, 3, 2, 3]],
    ['E7', [1, 2, 0, 2, 0]],
    ['Dm', [2, 2, 1, 0, 1]],
    ['G7', [0, 2, 1, 2, 3]],
    ['A', [2, 1, 0, 0, 0]],
  ];
  it('reconoce los acordes en su registro agudo', () => {
    const cases = SHAPES.flatMap(([expected, frets], si) =>
      [1, 2, 3].map((seed) => {
        const midis = frets.flatMap((f, i) => COURSES[i]!.map((m) => m + f));
        const s = strumMidis(midis, 1.6, seed * 17 + si, 0.15);
        return { expected, got: [name('charango', s, 0.4), name('charango', s, 0.8), tracked('charango', s)] };
      }),
    );
    const { rate, misses } = score(cases);
    console.log(`Charango: ${(rate * 100).toFixed(0)}%`, misses.slice(0, 12).join(' · '));
    expect(rate).toBeGreaterThanOrEqual(0.8);
  });
});

describe('bajo (E1 A1 D2 G2)', () => {
  it('da la nota exacta, octava incluida, en todo el mástil', () => {
    let ok = 0;
    let total = 0;
    const misses: string[] = [];
    for (const open of [28, 33, 38, 43]) {
      for (const fret of [0, 1, 3, 5, 7, 9, 12]) {
        const midi = open + fret;
        const s = level(pluck(midi, 1.2, rng(midi * 7), 0.15, 0.55, 0.998));
        for (const at of [0.15, 0.5]) {
          const a = analyzeFrame(frameAt(s, at), SR, { instrument: 'bass' });
          const n = soloNote(a)?.midi ?? a.pitch?.midi ?? null;
          total += 1;
          if (n === midi) ok += 1;
          else misses.push(`${midi}→${n}`);
        }
      }
    }
    console.log(`Bajo: ${ok}/${total}`, misses.join(' '));
    expect(ok / total).toBeGreaterThanOrEqual(0.9);
  });

  it('la melodía de bajo sale nota por nota', () => {
    const line = [28, 31, 33, 35, 36, 33, 40, 38];
    const step = 0.35;
    const signal = new Float64Array(Math.floor((line.length * step + 0.6) * SR));
    line.forEach((m, k) => {
      const v = pluck(m, step * 1.2, rng(500 + k), 0.15, 0.55, 0.998);
      const start = Math.floor(k * step * SR);
      // La nota anterior se apaga al pisar la siguiente, como al tocar.
      for (let i = start; i < signal.length; i++) signal[i] = i - start < v.length ? v[i - start]! : 0;
    });
    level(signal);
    const melody = new MelodyTracker();
    const heard: number[] = [];
    for (let ms = 50; ms < signal.length / SR * 1000; ms += 50) {
      const note = melody.update(analyzeFrame(frameAt(signal, ms / 1000), SR, { instrument: 'bass' }), ms);
      if (note !== null) heard.push(note);
    }
    expect(heard).toEqual(line);
  });
});

describe('violín (arco y vibrato)', () => {
  /** Nota con arco: diente de sierra (armónicos 1/h), ataque suave y vibrato de ±20 cents a 5,5 Hz. */
  function bowed(midi: number, seconds: number): Float64Array {
    const f0 = 440 * Math.pow(2, (midi - 69) / 12);
    const n = Math.floor(seconds * SR);
    const out = new Float64Array(n);
    let phase = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const vib = t > 0.15 ? (20 / 1200) * Math.sin(2 * Math.PI * 5.5 * t) : 0;
      phase += (2 * Math.PI * f0 * Math.pow(2, vib)) / SR;
      let v = 0;
      for (let h = 1; h <= 20 && f0 * h < 9000; h++) v += Math.sin(h * phase) / h;
      out[i] = v * Math.min(1, t / 0.06);
    }
    return level(out);
  }

  it('da la nota exacta en toda la tesitura, con vibrato', () => {
    let ok = 0;
    let total = 0;
    const misses: string[] = [];
    for (let midi = 55; midi <= 93; midi += 2) {
      const s = bowed(midi, 1);
      for (const at of [0.3, 0.6]) {
        const a = analyzeFrame(frameAt(s, at), SR, { instrument: 'violin' });
        const n = soloNote(a)?.midi ?? a.pitch?.midi ?? null;
        total += 1;
        if (n === midi) ok += 1;
        else misses.push(`${midi}→${n}`);
      }
    }
    console.log(`Violín: ${ok}/${total}`, misses.join(' '));
    expect(ok / total).toBeGreaterThanOrEqual(0.9);
  });
});

describe('piano', () => {
  const VOICINGS: [string, number[]][] = [
    ['C', [48, 52, 55, 60]],
    ['C', [36, 60, 64, 67]],
    ['Am', [45, 57, 60, 64, 69]],
    ['F', [41, 53, 57, 60, 65]],
    ['G', [43, 55, 59, 62, 67]],
    ['G7', [43, 59, 62, 65]],
    ['Dm', [50, 62, 65, 69]],
    ['Em', [40, 55, 59, 64]],
    ['E', [52, 56, 59, 64]],
    ['Bb', [46, 58, 62, 65, 70]],
    ['Cmaj7', [48, 59, 64, 67]],
    ['Am7', [45, 60, 64, 67]],
    ['D', [62, 66, 69, 74, 78]],
    ['F/A', [45, 60, 65, 69]],
    ['C/E', [40, 55, 60, 64]],
  ];
  it('reconoce acordes con las dos manos, inversiones incluidas', () => {
    const cases = VOICINGS.flatMap(([expected, midis], vi) =>
      [1, 2].map((seed) => {
        const s = pianoChord(midis, 1.6, seed * 13 + vi);
        return { expected, got: [name('piano', s, 0.4), name('piano', s, 0.9), tracked('piano', s)] };
      }),
    );
    const { rate, misses } = score(cases);
    console.log(`Piano: ${(rate * 100).toFixed(0)}%`, misses.slice(0, 12).join(' · '));
    expect(rate).toBeGreaterThanOrEqual(0.85);
  });

  it('un acorde cuyas notas coinciden con armónicos del bajo no se toma por una tecla sola', () => {
    // C2 + C4 E4 G4: las tres de arriba son los armónicos 4.º, 5.º y 6.º de C2.
    const s = pianoChord([36, 60, 64, 67], 1.6, 5);
    for (const at of [0.4, 0.9]) {
      const a = analyzeFrame(frameAt(s, at), SR, { instrument: 'piano', filter: basicChordsFilter });
      expect(soloNote(a)).toBeNull();
      expect(a.candidates[0] ? chordSymbol(candidateToChord(a.candidates[0])) : '—').toBe('C');
    }
  });

  it('da la nota exacta de una tecla sola en todo el teclado', () => {
    let ok = 0;
    let total = 0;
    const misses: string[] = [];
    for (let midi = 28; midi <= 96; midi += 5) {
      const s = level(pianoNote(midi, 1, rng(midi)));
      const a = analyzeFrame(frameAt(s, 0.3), SR, { instrument: 'piano' });
      const n = soloNote(a)?.midi ?? null;
      total += 1;
      if (n === midi) ok += 1;
      else misses.push(`${midi}→${n}`);
    }
    console.log(`Piano notas: ${ok}/${total}`, misses.join(' '));
    expect(ok / total).toBeGreaterThanOrEqual(0.85);
  });
});

describe('batería', () => {
  const rand = rng(99);
  const kick = (n: number) => Float64Array.from({ length: n }, (_, i) => {
    const t = i / SR;
    const f = 50 + 70 * Math.exp(-t * 30);
    const phase = 2 * Math.PI * (50 * t + (70 / 30) * (1 - Math.exp(-t * 30)));
    void f;
    return Math.sin(phase) * Math.exp(-t * 9) + (t < 0.003 ? (rand() * 2 - 1) * 0.3 : 0);
  });
  const snare = (n: number) => Float64Array.from({ length: n }, (_, i) => {
    const t = i / SR;
    return 0.5 * Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t * 25) + 0.6 * (rand() * 2 - 1) * Math.exp(-t * 18);
  });
  const hihat = (n: number) => {
    let p1 = 0;
    let p2 = 0;
    return Float64Array.from({ length: n }, (_, i) => {
      const x = rand() * 2 - 1;
      const y = x - p1 - (p1 - p2) * 0.2;
      p2 = p1;
      p1 = x;
      return 0.35 * y * Math.exp((-i / SR) * 40);
    });
  };
  const tom = (n: number) => Float64Array.from({ length: n }, (_, i) => {
    const t = i / SR;
    return Math.sin(2 * Math.PI * (120 * t - 10 * t * t)) * Math.exp(-t * 6) + 0.05 * (rand() * 2 - 1) * Math.exp(-t * 40);
  });

  it('distingue bombo, caja, platos y toms, y calcula el tempo', () => {
    const bpm = 100;
    const eighth = 60 / bpm / 2;
    const bars = 6;
    const signal = new Float64Array(Math.floor((bars * 8 * eighth + 1) * SR));
    const expected: { t: number; kind: DrumKind }[] = [];
    const add = (src: Float64Array, at: number, gain: number) => {
      const start = Math.floor(at * SR);
      for (let i = 0; i < src.length && start + i < signal.length; i++) signal[start + i] += src[i]! * gain;
    };
    for (let bar = 0; bar < bars; bar++) {
      for (let k = 0; k < 8; k++) {
        const t = 0.5 + (bar * 8 + k) * eighth;
        const fill = bar === bars - 1 && k >= 4;
        if (fill) {
          add(tom(SR / 2), t, 0.5);
          expected.push({ t, kind: 'tom' });
          continue;
        }
        add(hihat(SR / 5), t, 0.25);
        if (k === 0 || k === 4 || k === 5) {
          add(kick(SR / 2), t, 0.7);
          expected.push({ t, kind: 'kick' });
        } else if (k === 2 || k === 6) {
          add(snare(SR / 3), t, 0.45);
          expected.push({ t, kind: 'snare' });
        } else expected.push({ t, kind: 'cymbal' });
      }
    }
    // Como la entrada en vivo: frames de 16384 muestras cada 50 ms.
    const detector = new DrumDetector();
    const hits = [];
    for (let ms = 50; ms < (signal.length / SR) * 1000; ms += 50) hits.push(...detector.update(frameAt(signal, ms / 1000), SR, ms));
    let ok = 0;
    const misses: string[] = [];
    for (const e of expected) {
      const near = hits.filter((h) => Math.abs(h.timeMs - e.t * 1000) < 35);
      if (near.some((h) => h.kind === e.kind)) ok += 1;
      else misses.push(`${e.kind}@${e.t.toFixed(2)}→${near.map((h) => h.kind).join('+') || 'nada'}`);
    }
    const extra = hits.filter((h) => !expected.some((e) => Math.abs(h.timeMs - e.t * 1000) < 35)).length;
    console.log(`Batería: ${ok}/${expected.length}, golpes de más ${extra}, tempo ${detector.tempo()}`, misses.slice(0, 10).join(' '));
    expect(ok / expected.length).toBeGreaterThanOrEqual(0.85);
    expect(extra).toBeLessThanOrEqual(3);
    expect(Math.abs(detector.tempo()! - bpm)).toBeLessThanOrEqual(2);
  });
});
