/**
 * Escucha de batería: qué pieza se golpea y a qué tempo.
 *
 * La batería no tiene notas, así que no sirve el análisis por series armónicas. Cada pieza deja
 * su huella en una banda distinta: el bombo casi todo por debajo de 150 Hz, los platos por
 * encima de 4 kHz, la caja repartida entre el cuerpo (150-2500 Hz) y la bordonera (agudos) y
 * los toms en graves y medios sin apenas agudos. Se detecta el golpe por la subida de energía
 * de alguna banda y se clasifica con el reparto de energía de sus primeros 20 ms.
 */

export type DrumKind = 'kick' | 'snare' | 'tom' | 'cymbal';

export interface DrumHit {
  /** Momento del golpe, en ms (misma referencia que los frames). */
  timeMs: number;
  kind: DrumKind;
  /** Fuerza del golpe (RMS de sus primeros ms). */
  level: number;
}

export const DRUM_LABELS: Record<DrumKind, string> = {
  kick: 'Bombo',
  snare: 'Caja',
  tom: 'Tom',
  cymbal: 'Platos',
};

/** Bloque de análisis: unos 5 ms a 48 kHz. */
const BLOCK = 256;
/** Bloques de historia con los que se compara cada bloque (unos 43 ms). */
const HISTORY_BLOCKS = 8;
/** Una banda debe multiplicar su energía por esto para contar como golpe (unos 8 dB). */
const ONSET_RISE = 6;
/** Bloques tras el golpe que se usan para clasificarlo (unos 21 ms). */
const CLASSIFY_BLOCKS = 4;
/** Dos golpes de la misma pieza no caben en menos de esto. */
const REFRACTORY_MS = 60;
/** Nivel mínimo de un golpe (-50 dBFS): por debajo es ruido de la sala. */
const MIN_HIT_RMS = 0.003;
/** Historia que se usa para el tempo. */
const TEMPO_WINDOW_MS = 8000;
const MIN_BPM = 60;
const MAX_BPM = 200;

type Bands = [low: number, mid: number, high: number];

class OnePole {
  private y = 0;
  constructor(private readonly a: number) {}
  static lowpass(fc: number, rate: number): OnePole {
    return new OnePole(1 - Math.exp((-2 * Math.PI * fc) / rate));
  }
  step(x: number): number {
    this.y += this.a * (x - this.y);
    return this.y;
  }
}

export class DrumDetector {
  private rate = 0;
  private lowA!: OnePole;
  private lowB!: OnePole;
  private midHp!: OnePole;
  private midLp!: OnePole;
  private highHp!: OnePole;
  private highHp2!: OnePole;
  private block: Bands = [0, 0, 0];
  private blockFill = 0;
  private history: Bands[] = [];
  private pending: { at: number; blocks: Bands[]; background: Bands } | null = null;
  private lastTimeMs: number | null = null;
  private lastHitAt = new Map<DrumKind, number>();
  private hits: DrumHit[] = [];

  reset(): void {
    this.rate = 0;
    this.history = [];
    this.pending = null;
    this.lastTimeMs = null;
    this.block = [0, 0, 0];
    this.blockFill = 0;
    this.lastHitAt.clear();
    this.hits = [];
  }

  private setup(rate: number): void {
    this.rate = rate;
    this.lowA = OnePole.lowpass(150, rate);
    this.lowB = OnePole.lowpass(150, rate);
    this.midHp = OnePole.lowpass(150, rate);
    this.midLp = OnePole.lowpass(2500, rate);
    this.highHp = OnePole.lowpass(4000, rate);
    this.highHp2 = OnePole.lowpass(4000, rate);
  }

  /**
   * Procesa un frame de la entrada (puede solaparse con el anterior: solo se leen las muestras
   * nuevas) y devuelve los golpes detectados en él.
   */
  update(samples: ArrayLike<number>, sampleRate: number, timeMs: number): DrumHit[] {
    if (this.rate !== sampleRate) {
      this.reset();
      this.setup(sampleRate);
    }
    const fresh =
      this.lastTimeMs === null
        ? Math.min(samples.length, Math.round(sampleRate * 0.1))
        : Math.min(samples.length, Math.max(0, Math.round(((timeMs - this.lastTimeMs) / 1000) * sampleRate)));
    this.lastTimeMs = timeMs;
    const out: DrumHit[] = [];
    // El final del frame corresponde a `timeMs`.
    const startMs = timeMs - (fresh / sampleRate) * 1000;
    for (let i = samples.length - fresh; i < samples.length; i++) {
      const x = samples[i]!;
      const low = this.lowB.step(this.lowA.step(x));
      const mid = this.midLp.step(x - this.midHp.step(x));
      const h1 = x - this.highHp.step(x);
      const high = h1 - this.highHp2.step(h1);
      this.block = [this.block[0] + low * low, this.block[1] + mid * mid, this.block[2] + high * high];
      this.blockFill += 1;
      if (this.blockFill === BLOCK) {
        const at = startMs + ((i - (samples.length - fresh) + 1) / sampleRate) * 1000 - ((BLOCK / sampleRate) * 1000) / 2;
        const hit = this.endBlock(this.block, at);
        if (hit) out.push(hit);
        this.block = [0, 0, 0];
        this.blockFill = 0;
      }
    }
    return out;
  }

  private endBlock(bands: Bands, at: number): DrumHit | null {
    const energy: Bands = [bands[0] / BLOCK, bands[1] / BLOCK, bands[2] / BLOCK];
    let hit: DrumHit | null = null;

    if (this.pending) {
      this.pending.blocks.push(energy);
      if (this.pending.blocks.length >= CLASSIFY_BLOCKS) {
        hit = this.classify(this.pending.at, this.pending.blocks, this.pending.background);
        this.pending = null;
      }
    } else if (this.history.length >= HISTORY_BLOCKS) {
      const total = energy[0] + energy[1] + energy[2];
      const rms = Math.sqrt(total);
      if (rms >= MIN_HIT_RMS) {
        // ¿Alguna banda con peso real se ha disparado frente a lo que venía sonando?
        let onset = false;
        const background: Bands = [0, 0, 0];
        for (let b = 0; b < 3; b++) {
          for (const h of this.history) background[b] = background[b]! + h[b]!;
          background[b] = background[b]! / this.history.length;
          if (energy[b]! >= total * 0.08 && energy[b]! > background[b]! * ONSET_RISE + 1e-10) onset = true;
        }
        if (onset) this.pending = { at, blocks: [energy], background };
      }
    }
    this.history.push(energy);
    if (this.history.length > HISTORY_BLOCKS) this.history.shift();
    return hit;
  }

  private classify(at: number, blocks: Bands[], background: Bands): DrumHit | null {
    // Solo lo que aporta el golpe: la cola del bombo anterior no convierte un hi-hat en caja.
    const sum: Bands = [0, 0, 0];
    for (const b of blocks) for (let i = 0; i < 3; i++) sum[i] = sum[i]! + Math.max(0, b[i]! - background[i]!);
    const total = sum[0] + sum[1] + sum[2];
    if (total <= 0) return null;
    const [low, mid, high] = [sum[0] / total, sum[1] / total, sum[2] / total];
    let kind: DrumKind;
    if (low >= 0.55) kind = 'kick';
    else if (high >= 0.45 && low < 0.2) kind = 'cymbal';
    else if (high < 0.08) kind = 'tom';
    else kind = 'snare';
    const last = this.lastHitAt.get(kind);
    if (last !== undefined && at - last < REFRACTORY_MS) return null;
    this.lastHitAt.set(kind, at);
    const hit: DrumHit = { timeMs: at, kind, level: Math.sqrt(total / blocks.length) };
    this.hits.push(hit);
    while (this.hits.length && at - this.hits[0]!.timeMs > TEMPO_WINDOW_MS) this.hits.shift();
    return hit;
  }

  /** Golpes de los últimos segundos (para dibujarlos). */
  recentHits(): DrumHit[] {
    return this.hits;
  }

  /** Tempo estimado (BPM) con los golpes de los últimos 8 s, o null si aún no hay bastantes. */
  tempo(): number | null {
    return estimateTempo(this.hits);
  }
}

/**
 * Tempo por autocorrelación de los golpes: el pulso es el periodo al que más golpes se repiten.
 * Bombo y caja marcan el pulso más que los platos, que suelen ir a corcheas o semicorcheas.
 */
export function estimateTempo(hits: DrumHit[]): number | null {
  if (hits.length < 6) return null;
  const step = 10; // ms
  const start = hits[0]!.timeMs;
  const end = hits[hits.length - 1]!.timeMs;
  const n = Math.floor((end - start) / step) + 1;
  if (n * step < 2000) return null;
  const env = new Float64Array(n);
  for (const h of hits) {
    const i = Math.round((h.timeMs - start) / step);
    const weight = h.kind === 'cymbal' ? 0.5 : 1;
    // Golpe ensanchado: los golpes reales no caen exactos en la rejilla de 10 ms.
    for (let d = -2; d <= 2; d++) if (i + d >= 0 && i + d < n) env[i + d] = env[i + d]! + weight * (1 - Math.abs(d) * 0.3);
  }
  const lagOf = (bpm: number) => 60000 / bpm / step;
  const score = (lag: number) => {
    const l = Math.floor(lag);
    const f = lag - l;
    let s = 0;
    for (let i = 0; i + l + 1 < n; i++) s += env[i]! * (env[i + l]! * (1 - f) + env[i + l + 1]! * f);
    return s / (n - lag);
  };
  let best = 0;
  let bestBpm = 0;
  for (let bpm = MIN_BPM; bpm <= MAX_BPM; bpm += 0.5) {
    // A igualdad, el tempo más habitual (alrededor de 110): evita leer la mitad o el doble.
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 110) / 0.6) ** 2);
    // El pulso también debe encajar con su doble: los compases repiten el patrón.
    const s = (score(lagOf(bpm)) + 0.5 * score(lagOf(bpm / 2))) * (0.6 + 0.4 * prior);
    if (s > best) {
      best = s;
      bestBpm = bpm;
    }
  }
  return best > 0 ? Math.round(bestBpm) : null;
}
