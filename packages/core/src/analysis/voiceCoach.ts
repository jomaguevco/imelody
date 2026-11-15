/**
 * Tutorial de voz del karaoke (pedido por el usuario el 14-nov-2026: «que llegue a notas altas o bajas, y luego ya
 * cantar, y basarte en eso para hacer un buen filtro de mi voz»).
 *
 *  1. Silencio: el ruido de la sala por tu micro.
 *  2. Una nota cómoda: tu nota de partida y cuánto se oye tu voz.
 *  3. Escalas guiadas: de tu nota, de 2 en 2 semitonos, hacia arriba hasta tu tope y hacia abajo hasta tu fondo
 *     (suena una nota de referencia y la sostienes). Así se sabe tu registro REAL y qué errores comete el detector
 *     con tu voz en cada zona (leerla una octava abajo/arriba o una octava y una quinta abajo: el periodo triple).
 *  4. Un trozo de la canción con la música: en qué octava cantas respecto a la canción y, si la oyes por altavoces,
 *     cuánto se cuela por el micro (frente a cuánto se oye tu voz).
 *
 * Con eso sale `VoiceFilter`: cada lectura del micro se lleva a TU registro (corrigiendo los errores que el detector
 * comete contigo) y lo que no cabe en él de ninguna forma razonable no es tu voz y se descarta (`filterReading`).
 */

/** Paso de las escalas (semitonos). */
export const COACH_STEP = 2;
/** Cuánto hay que sostener la nota para darla por alcanzada (s) y cuánto se espera como mucho (s). */
export const COACH_HOLD_S = 1.0;
export const COACH_STEP_TIMEOUT_S = 6;

/** Las formas en que el detector lee una altura `true` con tu voz: la de verdad o un error típico. */
export type DetectorRead = 'exact' | 'octDown' | 'octUp' | 'twoOctDown' | 'thirdDown';
const READ_OFFSETS: [DetectorRead, number][] = [
  ['exact', 0],
  ['octDown', -12],
  ['octUp', 12],
  ['twoOctDown', -24],
  // Periodo triple: ×1/3 en frecuencia, una octava y una quinta por debajo.
  ['thirdDown', -19.02],
];

/** ¿Cómo se leyó `raw` si cantabas `target`? (null si no encaja con ninguno a ≤ 1 st). */
export function classifyRead(raw: number, target: number, tol = 1): DetectorRead | null {
  let best: DetectorRead | null = null;
  let bestD = tol;
  for (const [k, off] of READ_OFFSETS) {
    const d = Math.abs(raw - (target + off));
    if (d <= bestD) {
      bestD = d;
      best = k;
    }
  }
  return best;
}

/** Lo que se oyó en un paso de la escala (lecturas crudas del micro tras la nota de referencia). */
export interface ScaleStep {
  target: number;
  /** Lecturas crudas (MIDI) cada ~20 ms; null = sin altura clara. */
  readings: (number | null)[];
  /** Segundos entre lecturas. */
  hop: number;
}

export interface StepVerdict {
  reached: boolean;
  /** Segundos en la nota (contando los errores del detector como la nota). */
  onTarget: number;
  counts: Record<DetectorRead, number>;
  voiced: number;
}

/** ¿Llegaste a la nota de este paso? Cuenta el tiempo en ella aunque el detector la lea en otra octava. */
export function judgeStep(step: ScaleStep): StepVerdict {
  const counts: Record<DetectorRead, number> = { exact: 0, octDown: 0, octUp: 0, twoOctDown: 0, thirdDown: 0 };
  let voiced = 0;
  for (const r of step.readings) {
    if (r === null) continue;
    voiced++;
    const k = classifyRead(r, step.target);
    if (k) counts[k]++;
  }
  const on = Object.values(counts).reduce((a, b) => a + b, 0) * step.hop;
  return { reached: on >= COACH_HOLD_S, onTarget: on, counts, voiced };
}

/** Lo que se aprendió cantando un trozo de la canción con la música. */
export interface SongFrame {
  t: number;
  /** Lectura cruda (MIDI) o null. */
  midi: number | null;
  /** Nivel del micro y de la canción (dBFS). */
  db: number;
  refDb: number | null;
  /** La nota que toca en la canción (MIDI) o null si es un hueco. */
  note: number | null;
}

export type ListenMode = 'speakers' | 'headphones';

export interface BleedProfile {
  /** Lo más que se cuela la canción en el micro (nivel micro − canción, dB, percentil 90 cuando no cantas). */
  couplingDb: number;
  /** Cuánto se oye tu voz respecto a la canción (dB, mediana cantando). */
  voiceOverDb: number;
  at: number;
}

export interface VoiceFilter {
  version: 1;
  /** Tu registro alcanzado (MIDI, la altura de verdad). */
  low: number;
  high: number;
  /** Tu nota cómoda. */
  home: number;
  /** Qué parte de tus lecturas fue cada error del detector (0-1), sobre las de las escalas. */
  errors: Record<DetectorRead, number>;
  /** Tu octava respecto a la canción (−1 = cantas una octava por debajo) o null si no se midió. */
  songOctave: number | null;
  /** Por dónde oyes la canción → cuánto se cuela. */
  bleed: Partial<Record<ListenMode, BleedProfile>>;
  at: number;
}

const median = (a: number[]) => {
  if (!a.length) return null;
  const s = a.slice().sort((x, y) => x - y);
  return s[s.length >> 1]!;
};
const pct = (a: number[], p: number) => {
  if (!a.length) return null;
  const s = a.slice().sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))]!;
};

/**
 * Del tutorial al filtro. `home`: tu nota cómoda; `steps`: los pasos de las escalas (subiendo y bajando).
 * El registro va de la nota más grave a la más aguda que alcanzaste (y al menos tu nota cómoda ± 3).
 */
export function buildVoiceFilter(home: number, steps: ScaleStep[], now = Date.now()): VoiceFilter {
  const verdicts = steps.map((s) => ({ s, v: judgeStep(s) }));
  const reached = verdicts.filter((x) => x.v.reached).map((x) => x.s.target);
  const low = Math.min(home - 3, ...reached);
  const high = Math.max(home + 3, ...reached);
  const totals: Record<DetectorRead, number> = { exact: 0, octDown: 0, octUp: 0, twoOctDown: 0, thirdDown: 0 };
  for (const { v } of verdicts) for (const k of Object.keys(totals) as DetectorRead[]) totals[k] += v.counts[k];
  const sum = Object.values(totals).reduce((a, b) => a + b, 0) || 1;
  const errors = Object.fromEntries((Object.keys(totals) as DetectorRead[]).map((k) => [k, totals[k] / sum])) as Record<DetectorRead, number>;
  return { version: 1, low, high, home, errors, songOctave: null, bleed: {}, at: now };
}

/**
 * Añade al filtro lo aprendido con la canción: tu octava respecto a ella y, por esa forma de escucharla, cuánto
 * se cuela por el micro frente a cuánto se oye tu voz.
 */
export function learnFromSong(f: VoiceFilter, frames: SongFrame[], mode: ListenMode, now = Date.now()): VoiceFilter {
  // La octava: tus lecturas (llevadas a tu registro) frente a la nota que tocaba.
  const offs: number[] = [];
  let prev: number | null = null;
  for (const fr of frames) {
    if (fr.midi === null) continue;
    const m = filterReading(fr.midi, f, prev);
    if (m === null) continue;
    prev = m;
    if (fr.note !== null) offs.push(m - fr.note);
  }
  const off = median(offs);
  const songOctave = off === null || offs.length < 25 ? f.songOctave : Math.round(off / 12);
  // Lo colado: cuando suena la canción y no cantas (sin altura y flojo); tu voz: cantando sobre las notas.
  // Callado DE VERDAD: sin altura y a más de 0,5 s de cualquier lectura con altura. Si no, contaban tus consonantes,
  // respiraciones y finales de nota, y lo «colado» salía tan alto como tu voz (sesión real del 14-nov con
  // auriculares: −13 dB guardado, −40 dB en tus silencios), y el karaoke bloqueaba tus notas suaves.
  const voicedT = frames.filter((fr) => fr.midi !== null).map((fr) => fr.t);
  const nearVoice = (t: number) => {
    let a = 0;
    let b = voicedT.length;
    while (a < b) {
      const m = (a + b) >> 1;
      if (voicedT[m]! < t - 0.5) a = m + 1;
      else b = m;
    }
    return a < voicedT.length && voicedT[a]! <= t + 0.5;
  };
  const quiet = frames.filter((fr) => fr.refDb !== null && fr.refDb > -40 && fr.midi === null && !nearVoice(fr.t));
  const sung = frames.filter((fr) => fr.refDb !== null && fr.refDb > -40 && fr.midi !== null && fr.note !== null);
  const coupling = pct(quiet.map((fr) => fr.db - fr.refDb!), 0.9);
  const voiceOver = median(sung.map((fr) => fr.db - fr.refDb!));
  const bleed = { ...f.bleed };
  if (coupling !== null && voiceOver !== null && quiet.length >= 20 && sung.length >= 20) bleed[mode] = { couplingDb: coupling, voiceOverDb: voiceOver, at: now };
  return { ...f, songOctave, bleed };
}

/**
 * Una lectura cruda del micro llevada a TU registro. Candidatas: la lectura tal cual y los errores del detector que
 * se vieron contigo en el tutorial (octava, dos octavas, periodo triple). Gana la que cae en tu registro (± 2 st)
 * más cerca de lo que venías cantando (`prev`; si no, de tu nota cómoda), con un pequeño coste por suponer un error.
 * Si ninguna cabe en tu registro, no es tu voz (la canción colada, un instrumento grave, un chirrido): null.
 */
export function filterReading(raw: number, f: VoiceFilter, prev: number | null): number | null {
  /* El registro del tutorial es un MÍNIMO, no un muro (14-nov-2026). Si el tutorial no llegó a medir los escalones
     (registro = tu nota ± 3), el filtro tiraba todo lo demás: en la sesión real del usuario, registro Si2-Fa3 y se
     descartó el 23-44 % de su voz (todo lo que cantaba por encima de Sol3), la bola «no reaccionaba». Ahora el
     registro es al menos tu nota −10/+12 (una voz sin entrenar abarca ~1,5 octavas) y una lectura un poco fuera
     (hasta 6 st) se toma tal cual: solo se descarta lo imposible para tu voz. */
  const lo = Math.min(f.low, f.home - 10) - 2;
  const hi = Math.max(f.high, f.home + 12) + 2;
  const ref = prev ?? f.home;
  // Dentro de tu registro se toma tal cual. Antes aquí también se elegía la octava «más cerca de lo que venías
  // cantando», y con el registro amplio eso se enganchaba a una lectura errónea anterior y llevaba las buenas a la
  // otra octava (banco con 4 canciones). La continuidad la vigila después VoiceFold, con la voz confirmada.
  if (raw >= lo && raw <= hi) return raw;
  // Fuera: ¿un error del detector que, deshecho, cae en tu registro? Los vistos contigo en el tutorial cuestan menos.
  let best: number | null = null;
  let bestCost = Infinity;
  for (const [k, off] of READ_OFFSETS) {
    if (k === 'exact') continue;
    const c = raw - off; // si el detector leyó `raw` con este error, cantabas `c`
    if (c < lo || c > hi) continue;
    const cost = Math.abs(c - ref) + (f.errors[k] >= 0.01 ? 4 : 6);
    if (cost < bestCost) {
      bestCost = cost;
      best = c;
    }
  }
  if (best !== null) return best;
  // Un poco fuera (hasta 6 st) y sin explicación: una nota extrema tuya, tal cual. Más lejos, no es tu voz.
  return raw >= lo - 6 && raw <= hi + 6 ? raw : null;
}
