/**
 * Altura de una nota sola en el dominio del tiempo (YIN).
 *
 * El espectro de `listen.ts` usa 340 ms para separar las notas de un acorde: responde tarde y
 * un armónico puede ser más fuerte que la nota. Aquí se mide el periodo de la onda en unos
 * 37 ms: da la octava real aunque el fundamental sea débil y reacciona enseguida. Si suenan
 * varias notas no hay un periodo claro y la medida baja de calidad, así que también sirve
 * para saber si lo que suena es una nota sola.
 */

export interface PitchEstimate {
  /** Número MIDI más cercano. */
  midi: number;
  /** Frecuencia medida, en Hz. */
  frequency: number;
  /** Desviación respecto a A4 = 440 Hz, en cents. */
  cents: number;
  /** Lo periódica que es la señal (0–1): cerca de 1, una nota limpia. */
  clarity: number;
}

/** Grave extremo: C2 cubre drop C. Más abajo solo queda el zumbido de red (50/60 Hz). */
const MIN_PITCH_HZ = 64;
/** Agudo extremo: unos cents por encima de E6, el traste 24 de la 1.ª cuerda. */
const MAX_PITCH_HZ = 1400;
/** Por debajo de este valor del mínimo de YIN, el periodo se da por encontrado. */
const DIP_THRESHOLD = 0.15;
/** Sin ningún mínimo por debajo de este valor, no hay una nota clara. */
const MAX_APERIODICITY = 0.4;
/** Una señal casi muda no tiene periodo que medir. */
const MIN_PITCH_RMS = 0.0015;
/** Un mínimo así de hondo no admite un periodo mejor: sería una octava falsa hacia abajo. */
const CLEAN_DIP = 0.04;
/** Duración de la ventana de integración, en segundos. */
const INTEGRATION_SECONDS = 0.0215;

/** Registro en el que se busca la altura; por defecto, el de una guitarra. */
export interface PitchRange {
  minHz: number;
  maxHz: number;
  /** Ventana de integración: debe abarcar al menos dos periodos de la nota más grave. */
  windowSeconds: number;
}

export function estimatePitch(
  samples: ArrayLike<number>,
  sampleRate: number,
  range: PitchRange = { minHz: MIN_PITCH_HZ, maxHz: MAX_PITCH_HZ, windowSeconds: INTEGRATION_SECONDS },
): PitchEstimate | null {
  const tauMax = Math.ceil(sampleRate / range.minHz);
  const tauMin = Math.max(2, Math.floor(sampleRate / range.maxHz));
  const window = Math.round(sampleRate * range.windowSeconds);
  const start = samples.length - window - tauMax - 1;
  if (start < 0) return null;

  let energy = 0;
  for (let i = start; i < start + window; i++) energy += samples[i]! * samples[i]!;
  if (Math.sqrt(energy / window) < MIN_PITCH_RMS) return null;

  // Diferencia acumulada y normalizada de YIN.
  const d = new Float64Array(tauMax + 2);
  d[0] = 1;
  let running = 0;
  for (let tau = 1; tau <= tauMax + 1; tau++) {
    let sum = 0;
    for (let i = start; i < start + window; i++) {
      const delta = samples[i]! - samples[i + tau]!;
      sum += delta * delta;
    }
    running += sum;
    d[tau] = running > 0 ? (sum * tau) / running : 1;
  }

  let tau = -1;
  for (let t = tauMin; t <= tauMax; t++) {
    if (d[t]! < DIP_THRESHOLD && d[t]! <= d[t + 1]! && d[t]! <= d[t - 1]!) {
      tau = t;
      break;
    }
  }
  if (tau < 0) {
    let best = MAX_APERIODICITY;
    for (let t = tauMin; t <= tauMax; t++) {
      if (d[t]! < best && d[t]! <= d[t + 1]! && d[t]! <= d[t - 1]!) {
        best = d[t]!;
        tau = t;
      }
    }
    if (tau < 0) return null;
  }

  tau = preferTrueOctave(d, tau, tauMax);

  // Interpolación parabólica: el periodo real cae entre dos muestras.
  const a = d[tau - 1]!;
  const b = d[tau]!;
  const c = d[tau + 1]!;
  const denom = a - 2 * b + c;
  const offset = denom > 0 ? Math.max(-1, Math.min(1, (0.5 * (a - c)) / denom)) : 0;
  const frequency = sampleRate / (tau + offset);
  const exact = 69 + 12 * Math.log2(frequency / 440);
  const midi = Math.round(exact);
  return { midi, frequency, cents: (exact - midi) * 100, clarity: Math.max(0, 1 - b) };
}

/**
 * Con el fundamental débil, medio periodo también parece un periodo y la nota saldría una
 * octava alta. El doble de periodo solo gana si encaja claramente mejor.
 */
function preferTrueOctave(d: Float64Array, tau: number, tauMax: number): number {
  let current = tau;
  while (current * 2 <= tauMax) {
    const target = current * 2;
    let best = target;
    for (let t = target - 2; t <= target + 2; t++) {
      if (t >= 1 && t <= tauMax && d[t]! < d[best]!) best = t;
    }
    // Con un mínimo tan hondo el periodo ya es correcto: lo demás es ruido de la medida.
    if (d[current]! < CLEAN_DIP || d[best]! >= d[current]! * 0.6) break;
    current = best;
  }
  return current;
}
