/**
 * Restar del micro la canción que se cuela por los altavoces (karaoke sin auriculares).
 *
 * SongBleedGate solo decide si una lectura es tu voz o la canción, y la tira si no lo tiene claro: si la
 * canción entra fuerte, YIN se engancha a ella y tu nota se pierde aunque estés cantando. Aquí se QUITA la
 * canción antes de buscar la altura, para que YIN encuentre tu voz debajo:
 *  1. la canción se conoce (son las muestras que van a los altavoces); se guardan sus espectros recientes;
 *  2. el retraso altavoces → micro se busca cada lectura (el instante de la canción que mejor explica el
 *     micro) y se queda el más votado del último par de segundos;
 *  3. el «color» de altavoces y sala se aprende por frecuencia (micro / canción): baja rápido y sube muy
 *     despacio, porque tu voz solo SUMA energía (así no se aprende tu voz como si fuera canción);
 *  4. a cada frecuencia del micro se le resta lo que explica la canción (con margen) y se rehace la onda
 *     con la fase del micro.
 * Es un camino acústico (sala, altavoces), no digital: por eso por frecuencia y no muestra a muestra
 * (SongCanceller sirve para el sonido del PC, donde la canción llega idéntica).
 */

class ComplexFft {
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  private readonly rev: Uint32Array;
  constructor(readonly size: number) {
    this.cos = new Float64Array(size / 2);
    this.sin = new Float64Array(size / 2);
    for (let i = 0; i < size / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / size);
      this.sin[i] = Math.sin((2 * Math.PI * i) / size);
    }
    const bits = Math.log2(size);
    this.rev = new Uint32Array(size);
    for (let i = 0; i < size; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
      this.rev[i] = r;
    }
  }
  /** En el sitio. `inverse` sin dividir por n. */
  transform(re: Float64Array, im: Float64Array, inverse = false): void {
    const n = this.size;
    const { rev, cos } = this;
    const sgn = inverse ? -1 : 1;
    for (let i = 0; i < n; i++) {
      const j = rev[i]!;
      if (j > i) {
        let t = re[i]!;
        re[i] = re[j]!;
        re[j] = t;
        t = im[i]!;
        im[i] = im[j]!;
        im[j] = t;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const step = n / len;
      for (let start = 0; start < n; start += len) {
        for (let j = 0; j < half; j++) {
          const k = j * step;
          const c = cos[k]!;
          const s = sgn * this.sin[k]!;
          const a = start + j;
          const b = a + half;
          const tr = re[b]! * c + im[b]! * s;
          const ti = im[b]! * c - re[b]! * s;
          re[b] = re[a]! - tr;
          im[b] = im[a]! - ti;
          re[a] = re[a]! + tr;
          im[a] = im[a]! + ti;
        }
      }
    }
  }
}

export interface MicBleedOptions {
  /** Espectros de la canción que se guardan (uno por lectura, ~20 ms): cubren el retraso altavoces → micro. */
  keep?: number;
  /** Cuánto de más se resta (margen para lo que el color aprendido no explica). 2 = +6 dB. */
  over?: number;
  /** Lo mínimo que se deja de cada frecuencia (evita el «ruido musical» de restar a cero). */
  floor?: number;
  /** Cola de la sala: lecturas que se tienen en cuenta, su nivel al empezar y cuánto baja por lectura. */
  tail?: number;
  tailGain?: number;
  tailDecay?: number;
  /** Cuantil del color que se sigue (0,5 = la mediana) y su paso por lectura (en log). */
  q?: number;
  step?: number;
  /** Por debajo de esta parte de la energía del micro (0,01 = −20 dB), la canción no se resta. */
  minShare?: number;
}

export interface MicBleedResult {
  /** El micro sin la canción (mismo largo que la entrada). */
  samples: Float32Array;
  /** Nivel de pico de lo que queda (dBFS) y de lo que se restó (la canción colada estimada). */
  residualDb: number;
  bleedDb: number;
  /** Se aprendió el acoplamiento y se está restando. */
  active: boolean;
}

export class MicBleedCanceller {
  private readonly keep: number;
  private readonly over: number;
  private readonly floor: number;
  private readonly tail: number;
  private readonly tailGain: number;
  private readonly tailDecay: number;
  private readonly q: number;
  private readonly step: number;
  private readonly minShare: number;
  private expected = new Float64Array(0);
  private fft: ComplexFft | null = null;
  private win = new Float64Array(0);
  private re = new Float64Array(0);
  private im = new Float64Array(0);
  /** Espectros de la canción (magnitudes), el último al final. */
  private refs: Float64Array[] = [];
  /** Color altavoces→micro por frecuencia (log de micro/canción), y si ya se inicializó. */
  private color = new Float64Array(0);
  private colorReady = false;
  private colorFrames = 0;
  /** Votos de retraso (en lecturas) del último par de segundos. */
  private votes: number[] = [];
  private lag = -1;

  constructor(opts: MicBleedOptions = {}) {
    this.keep = opts.keep ?? 20;
    this.over = opts.over ?? 2;
    this.floor = opts.floor ?? 0.02;
    this.tail = opts.tail ?? 8;
    this.tailGain = opts.tailGain ?? 0.5;
    this.tailDecay = opts.tailDecay ?? 0.7;
    this.q = opts.q ?? 0.6;
    this.step = opts.step ?? 0.05;
    this.minShare = opts.minShare ?? 0.01;
  }

  reset(): void {
    this.refs = [];
    this.colorReady = false;
    this.colorFrames = 0;
    this.votes = [];
    this.lag = -1;
  }

  /** Retraso actual (en lecturas) o −1 si aún no se sabe. */
  get delayFrames(): number {
    return this.lag;
  }

  private setup(n: number): void {
    if (this.fft?.size === n) return;
    this.fft = new ComplexFft(n);
    this.re = new Float64Array(n);
    this.im = new Float64Array(n);
    // Tukey (10 % de rampa a cada lado): casi plana, para poder rehacer la onda entera dividiendo por ella.
    this.win = new Float64Array(n);
    const ramp = Math.floor(n * 0.1);
    for (let i = 0; i < n; i++) {
      const e = Math.min(i, n - 1 - i);
      this.win[i] = e >= ramp ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * e) / ramp);
    }
    this.color = new Float64Array(n / 2 + 1);
    this.refs = [];
    this.colorReady = false;
  }

  private magnitudes(x: ArrayLike<number>): Float64Array {
    const n = this.fft!.size;
    const { re, im, win } = this;
    for (let i = 0; i < n; i++) {
      re[i] = (x[i] ?? 0) * win[i]!;
      im[i] = 0;
    }
    this.fft!.transform(re, im);
    const m = new Float64Array(n / 2 + 1);
    for (let i = 0; i <= n / 2; i++) m[i] = Math.hypot(re[i]!, im[i]!);
    return m;
  }

  /** Lo que suena de la canción ahora (mismo largo que las lecturas del micro). */
  pushReference(samples: ArrayLike<number>): void {
    this.setup(samples.length);
    this.refs.push(this.magnitudes(samples));
    if (this.refs.length > this.keep) this.refs.shift();
  }

  /** Quita del micro la canción. Sin canción (o sin aprender aún) devuelve el micro tal cual. */
  process(mic: Float32Array): MicBleedResult {
    const n = mic.length;
    this.setup(n);
    const peakOf = (x: ArrayLike<number>) => {
      let p = 0;
      for (let i = 0; i < x.length; i++) p = Math.max(p, Math.abs(x[i]!));
      return 20 * Math.log10(p + 1e-9);
    };
    const passthrough = (): MicBleedResult => ({ samples: mic, residualDb: peakOf(mic), bleedDb: -120, active: false });
    if (this.refs.length < 3) return passthrough();
    const { re, im, win } = this;
    for (let i = 0; i < n; i++) {
      re[i] = mic[i]! * win[i]!;
      im[i] = 0;
    }
    this.fft!.transform(re, im);
    const half = n / 2;
    const M = new Float64Array(half + 1);
    for (let i = 0; i <= half; i++) M[i] = Math.hypot(re[i]!, im[i]!);
    // Banda donde se busca el retraso (de 120 Hz a ~5 kHz si n = 2048 a 48 kHz: bins 5..213).
    const lo = Math.max(2, Math.floor(half * 0.005));
    const hi = Math.floor(half * 0.2);

    // 1. ¿Qué instante de la canción explica mejor el micro? (el que deja la razón micro/canción más pareja).
    const d: number[] = [];
    let bestK = -1;
    let bestFit = Infinity;
    let bestGain = 0;
    const L = this.refs.length;
    for (let k = 0; k < L; k++) {
      const R = this.refs[k]!;
      let peak = 0;
      for (let i = lo; i <= hi; i++) peak = Math.max(peak, R[i]!);
      if (peak < 1e-3) continue;
      d.length = 0;
      for (let i = lo; i <= hi; i++) if (R[i]! > peak * 0.05 && M[i]! > 0) d.push(Math.log(M[i]! / R[i]!));
      if (d.length < 8) continue;
      d.sort((a, b) => a - b);
      const g = d[d.length >> 1]!;
      for (let i = 0; i < d.length; i++) d[i] = Math.abs(d[i]! - g);
      d.sort((a, b) => a - b);
      const fit = d[d.length >> 1]!;
      if (fit < bestFit) {
        bestFit = fit;
        bestK = L - 1 - k;
        bestGain = g;
      }
    }
    if (bestK < 0) return passthrough(); // la canción no suena ahora
    this.votes.push(bestK);
    if (this.votes.length > 100) this.votes.shift();
    const count = new Array<number>(this.keep).fill(0);
    for (const v of this.votes) count[v]!++;
    let mode = 0;
    for (let k = 1; k < count.length; k++) if (count[k]! > count[mode]!) mode = k;
    this.lag = mode;
    const at = (lag: number) => this.refs[Math.min(L - 1, Math.max(0, L - 1 - lag))]!;
    const R0 = at(mode);

    // 2. Color altavoces→micro por frecuencia (log de micro / canción alineada): se sigue su cuantil `q` con
    //    pasos fijos, así lo que se sale de lo normal (tu voz, que solo suma en unos pocos armónicos) apenas lo mueve.
    if (!this.colorReady) {
      this.color.fill(bestGain);
      this.colorReady = true;
    }
    const Ra = at(mode - 1);
    const Rb = at(mode + 1);
    let refPeak = 0;
    for (let i = lo; i <= hi; i++) refPeak = Math.max(refPeak, R0[i]!);
    const q = this.q;
    for (let i = 1; i <= half; i++) {
      const r0 = Math.max(R0[i]!, Ra[i]!, Rb[i]!);
      if (r0 < refPeak * 0.01 || M[i]! <= 0) continue;
      const r = Math.log(M[i]! / r0);
      this.color[i] = this.color[i]! + this.step * (r > this.color[i]! ? q : q - 1);
    }
    this.colorFrames++;
    if (this.colorFrames < 25) return passthrough();

    // 3. Restar lo esperado de la canción: el instante alineado y sus vecinos, y la cola de la sala (lo que sonó
    //    antes aún llega, cada vez más bajo). Se toma lo más alto de lo esperable.
    const expected = this.expected.length === half + 1 ? this.expected : (this.expected = new Float64Array(half + 1));
    let bleedPk = 0;
    let eSum = 0;
    let mSum = 0;
    for (let i = 0; i <= half; i++) {
      let e = Math.max(R0[i]!, Ra[i]!, Rb[i]!);
      for (let k = 2; k <= this.tail; k++) e = Math.max(e, at(mode + k)[i]! * this.tailGain * Math.pow(this.tailDecay, k - 2));
      expected[i] = Math.exp(this.color[Math.max(1, i)]!) * e;
      bleedPk = Math.max(bleedPk, expected[i]!);
      eSum += expected[i]! * expected[i]!;
      mSum += M[i]! * M[i]!;
    }
    const bleedDb = 20 * Math.log10((2 * bleedPk) / (n * 0.9) + 1e-9);
    // Casi nada de la canción en el micro (auriculares, o tu voz muy por encima): se deja tal cual. Restar ahí
    // solo estropea un poco la voz (medido con auriculares: −3 a −5 puntos de notas bien leídas).
    if (eSum < mSum * this.minShare) return { samples: mic, residualDb: peakOf(mic), bleedDb, active: false };
    for (let i = 0; i <= half; i++) {
      const m = M[i]!;
      const keep = m > 0 ? Math.max(m - this.over * expected[i]!, this.floor * m) / m : 0;
      re[i] = re[i]! * keep;
      im[i] = im[i]! * keep;
      if (i > 0 && i < half) {
        re[n - i] = re[i]!;
        im[n - i] = -im[i]!;
      }
    }
    this.fft!.transform(re, im, true);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = re[i]! / n / Math.max(win[i]!, 0.2);
    return { samples: out, residualDb: peakOf(out), bleedDb, active: true };
  }
}
