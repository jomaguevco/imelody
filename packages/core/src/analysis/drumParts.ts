/**
 * La batería de una canción grabada (su pista separada), pieza a pieza.
 *
 * El detector en vivo da un tipo de golpe por ataque; en una canción el bombo y el charles
 * suenan a la vez. Aquí cada pieza tiene su propio detector en su banda: bombo (graves), caja y
 * toms (medios; la caja además lleva el «chas» de los bordones en los agudos) y charles o platos
 * (agudos; abierto si su sonido dura). Luego se cuadra todo a semicorcheas por compás, como en
 * el Channel Rack de un DAW.
 */
import { DRUM_VOICES, type DrumPattern, type DrumVoice } from '../song/drums.js';

export interface DrumStroke {
  time: number;
  voice: DrumVoice;
  /** Fuerza relativa (0–1) dentro de su pieza. */
  level: number;
}

const BLOCK_S = 0.005;

/** Filtro de 2.º orden (biquad, RBJ): paso bajo, paso alto o paso banda. */
function biquad(type: 'lp' | 'hp' | 'bp', f: number, rate: number, q = 0.707): (x: number) => number {
  const w = (2 * Math.PI * f) / rate;
  const alpha = Math.sin(w) / (2 * q);
  const cos = Math.cos(w);
  let b0: number;
  let b1: number;
  let b2: number;
  if (type === 'lp') {
    b0 = (1 - cos) / 2;
    b1 = 1 - cos;
    b2 = b0;
  } else if (type === 'hp') {
    b0 = (1 + cos) / 2;
    b1 = -(1 + cos);
    b2 = b0;
  } else {
    b0 = alpha;
    b1 = 0;
    b2 = -alpha;
  }
  const a0 = 1 + alpha;
  const a1 = -2 * cos;
  const a2 = 1 - alpha;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  return (x) => {
    const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    return y;
  };
}

type Band = 'kick' | 'body' | 'crack' | 'air';

/**
 * Energía por bloque de 5 ms en cuatro bandas: bombo (< 100 Hz), cuerpo de caja y toms
 * (~200 Hz), chasquido (~1,5 kHz: bordones de la caja y charles, que el separador de pistas
 * suele dejar sin sus agudos) y aire (> 8 kHz: charles y platos).
 */
function bandEnvelopes(signal: Float32Array, rate: number): Record<Band, Float32Array> {
  const block = Math.max(1, Math.round(BLOCK_S * rate));
  const n = Math.floor(signal.length / block);
  const chains: Record<Band, ((x: number) => number)[]> = {
    kick: [biquad('lp', 100, rate), biquad('lp', 100, rate)],
    body: [biquad('bp', 200, rate, 1.2)],
    crack: [biquad('bp', 1500, rate, 1)],
    air: [biquad('hp', 8000, rate), biquad('hp', 8000, rate)],
  };
  const out = { kick: new Float32Array(n), body: new Float32Array(n), crack: new Float32Array(n), air: new Float32Array(n) };
  for (const band of Object.keys(chains) as Band[]) {
    const chain = chains[band];
    const env = out[band];
    for (let b = 0; b < n; b++) {
      let e = 0;
      for (let i = b * block; i < (b + 1) * block; i++) {
        let v = signal[i]!;
        for (const f of chain) v = f(v);
        e += v * v;
      }
      env[b] = e / block;
    }
  }
  return out;
}

/** Ataques de una banda: subida brusca (en dB) frente a los 40 ms anteriores y por encima de un mínimo. */
function bandOnsets(env: Float32Array, loud: number, riseDb: number, floorRel: number, refractory: number): number[] {
  const out: number[] = [];
  let last = -Infinity;
  const hist = 8;
  for (let i = hist; i + 3 < env.length; i++) {
    const peak = Math.max(env[i]!, env[i + 1]!, env[i + 2]!);
    if (peak < loud * floorRel) continue;
    let before = 0;
    for (let j = i - hist; j < i; j++) before += env[j]!;
    before /= hist;
    if (10 * Math.log10((peak + 1e-12) / (before + 1e-12)) >= riseDb && (i - last) * BLOCK_S >= refractory) {
      out.push(i);
      last = i;
    }
  }
  return out;
}

/** Los golpes de la pista de batería, pieza a pieza (varias piezas pueden sonar a la vez). */
export function transcribeDrums(signal: Float32Array, sampleRate: number): DrumStroke[] {
  const env = bandEnvelopes(signal, sampleRate);
  const loudOf = (e: Float32Array) => Float32Array.from(e).sort()[Math.floor(e.length * 0.995)] || 1e-12;
  const loud: Record<Band, number> = { kick: loudOf(env.kick), body: loudOf(env.body), crack: loudOf(env.crack), air: loudOf(env.air) };
  /** Pico normalizado de una banda en los 20 ms siguientes a `i`. */
  const peak = (band: Band, i: number, from = 0, len = 4) => {
    let m = 0;
    for (let j = i + from; j < Math.min(env[band].length, i + from + len); j++) m = Math.max(m, env[band][j]!);
    return m / loud[band];
  };
  const t = (i: number) => i * BLOCK_S;
  const strokes: DrumStroke[] = [];

  // Bombo: su propia banda.
  const kicks = bandOnsets(env.kick, loud.kick, 8, 0.1, 0.09);
  for (const i of kicks) strokes.push({ time: t(i), voice: 'kick', level: Math.min(1, Math.sqrt(peak('kick', i))) });

  // Caja, toms y charles: ataques en cuerpo, chasquido o aire, clasificados por su reparto.
  const candidates = [...bandOnsets(env.body, loud.body, 7, 0.08, 0.06), ...bandOnsets(env.crack, loud.crack, 6, 0.05, 0.05), ...bandOnsets(env.air, loud.air, 6, 0.05, 0.05)].sort((a, b) => a - b);
  let last = -Infinity;
  for (const i of candidates) {
    if (i - last < 8) continue; // mismo golpe visto en dos bandas
    last = i;
    const body = peak('body', i);
    const crack = peak('crack', i);
    const air = peak('air', i);
    const withKick = kicks.some((k) => Math.abs(k - i) <= 4);
    // El ataque del bombo también suena en el cuerpo: sin chasquido, es el propio bombo.
    if (withKick && crack < 0.15 && air < 0.15) continue;
    const bright = Math.max(crack, air);
    if (body >= 0.3 && crack >= 0.2 && body >= crack * 0.45) {
      strokes.push({ time: t(i), voice: 'snare', level: Math.min(1, Math.sqrt(Math.max(body, crack))) });
    } else if (body >= 0.35 && bright < 0.12 && !withKick) {
      strokes.push({ time: t(i), voice: 'tom', level: Math.min(1, Math.sqrt(body)) });
    } else if (bright >= 0.08) {
      // Charles: abierto si su brillo sigue ahí 100 ms después.
      const band: Band = air >= crack ? 'air' : 'crack';
      const tail = peak(band, i, 20, 4);
      strokes.push({ time: t(i), voice: tail >= peak(band, i) * 0.35 ? 'openhat' : 'hihat', level: Math.min(1, Math.sqrt(bright)) });
    }
  }
  return strokes.sort((a, b) => a.time - b.time);
}
/** Un compás de batería cuadrado a semicorcheas. */
export function drumBars(strokes: DrumStroke[], bars: { start: number; end: number }[], beatsPerBar = 4): DrumPattern[] {
  const steps = beatsPerBar * 4;
  // Cada golpe va a un solo compás: el que lo contiene, adelantando media semicorchea (lo que cae
  // justo antes de un compás es su primer golpe). El último compás queda abierto por el final.
  const halfStep = (i: number) => (bars[i]!.end - bars[i]!.start) / steps / 2;
  const owner = (t: number): number => {
    for (let i = 0; i < bars.length; i++) {
      const lo = bars[i]!.start - halfStep(i);
      // El último compás acaba en su final (lo que suena después, en el cierre sin acordes, no es suyo).
      const hi = i + 1 < bars.length ? bars[i + 1]!.start - halfStep(i + 1) : bars[i]!.end - halfStep(i);
      if (t >= lo && t < hi) return i;
    }
    return -1;
  };
  const byBar = new Map<number, DrumStroke[]>();
  for (const s of strokes) {
    const i = owner(s.time);
    if (i >= 0) byBar.set(i, [...(byBar.get(i) ?? []), s]);
  }
  return bars.map((bar, bi) => {
    const len = bar.end - bar.start;
    const hits: DrumPattern['hits'] = {};
    for (const s of byBar.get(bi) ?? []) {
      const pos = Math.min(steps - 1, Math.max(0, Math.round(((s.time - bar.start) / len) * steps)));
      const list = (hits[s.voice] ??= []);
      if (!list.includes(pos)) list.push(pos);
    }
    for (const v of Object.values(hits)) v!.sort((a, b) => a - b);
    return { steps, hits };
  });
}

const patternKey = (p: DrumPattern) => DRUM_VOICES.map((v) => `${v.id}:${(p.hits[v.id] ?? []).join(',')}`).join('|');

/** Parecido entre dos compases de batería (golpes en común / golpes en total). */
function drumSimilarity(a: DrumPattern, b: DrumPattern): number {
  let common = 0;
  let total = 0;
  for (const v of DRUM_VOICES) {
    const x = new Set(a.hits[v.id] ?? []);
    const y = new Set(b.hits[v.id] ?? []);
    for (const s of x) if (y.has(s)) common++;
    total += new Set([...x, ...y]).size;
  }
  return total ? common / total : 1;
}

export interface DrumGroove {
  pattern: DrumPattern;
  /** Compases en los que suena (aproximadamente). */
  bars: number[];
}

/**
 * Los ritmos de la canción: los compases parecidos se agrupan y cada grupo se representa con
 * el compás que más se repite tal cual. El primero es el ritmo principal.
 */
export function drumGrooves(patterns: DrumPattern[], max = 4): DrumGroove[] {
  type Group = { rep: DrumPattern; bars: number[]; tally: Map<string, { p: DrumPattern; n: number }> };
  const groups: Group[] = [];
  patterns.forEach((p, i) => {
    const notes = DRUM_VOICES.reduce((n, v) => n + (p.hits[v.id]?.length ?? 0), 0);
    if (notes < 2) return; // compás vacío o casi
    const g = groups.find((x) => drumSimilarity(x.rep, p) >= 0.6);
    const target: Group = g ?? { rep: p, bars: [], tally: new Map() };
    if (!g) groups.push(target);
    target.bars.push(i);
    const k = patternKey(p);
    const e = target.tally.get(k) ?? { p, n: 0 };
    e.n++;
    target.tally.set(k, e);
  });
  return groups
    .sort((a, b) => b.bars.length - a.bars.length)
    .slice(0, max)
    .map((g) => ({ pattern: [...g.tally.values()].sort((a, b) => b.n - a.n)[0]!.p, bars: g.bars }));
}
