/**
 * Práctica de canto: compara lo que cantas con la melodía de la canción, como los juegos de
 * karaoke. Lo que cuenta es la nota, no la octava (una voz grave canta la de una aguda una octava
 * abajo), y hay margen según la dificultad.
 */
import type { LineNote } from './leadSheet.js';

export type SingLevel = 'facil' | 'media' | 'dificil';

/** Margen de afinación (cents) que cuenta como acierto. */
// Como UltraStar (fácil ±2, normal ±1, difícil ±½ semitono), un poco más estricto. Con ±60 cents en
// «media», la voz ORIGINAL de la canción solo acertaba ~74 % (las voces reales se deslizan y vibran).
export const SING_TOLERANCE: Record<SingLevel, number> = { facil: 150, media: 100, dificil: 50 };

export const SING_LEVEL_LABEL: Record<SingLevel, string> = { facil: 'Fácil', media: 'Media', dificil: 'Difícil' };

/**
 * Cuánto te desvías de la nota (cents, de −600 a 600), sin contar octavas: Do 3 sobre un Do 4
 * es un acierto. `sung` es MIDI con decimales.
 */
export function pitchErrorCents(sung: number, target: number): number {
  let d = ((sung - target) * 100) % 1200;
  if (d > 600) d -= 1200;
  if (d < -600) d += 1200;
  return d + 0; // sin −0
}

/** La nota de la melodía que suena en `t` (índice), o -1 si no hay. Búsqueda binaria. */
export function noteAt(line: LineNote[], t: number): number {
  let lo = 0;
  let hi = line.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const n = line[mid]!;
    if (t < n[0]) hi = mid - 1;
    else if (t >= n[1]) lo = mid + 1;
    else return mid;
  }
  return -1;
}

/**
 * Notas con las que decidir la octava de una lectura en `t`: la que suena, la que acaba de sonar
 * (llegas tarde a la siguiente) y la que viene (entras antes). En un silencio, las vecinas cercanas.
 */
export function octaveRefs(line: LineNote[], t: number): number[] {
  const out: number[] = [];
  for (const dt of [0, -0.25, 0.2]) {
    const i = noteAt(line, t + dt);
    if (i >= 0) out.push(line[i]![2]);
  }
  if (out.length) return out;
  // Silencio: la última nota (si fue hace poco) y la siguiente (si llega pronto).
  let lo = 0;
  let hi = line.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (line[mid]![0] <= t) lo = mid + 1;
    else hi = mid;
  }
  const prev = line[lo - 1];
  const next = line[lo];
  if (prev && t - prev[1] < 1.5) out.push(prev[2]);
  if (next && next[0] - t < 1.5) out.push(next[2]);
  return out;
}

/**
 * La lectura llevada a la octava más cercana a alguna de `refs`. La puntuación no cuenta la octava;
 * así la bola tampoco: una voz grave, o una lectura con la octava equivocada (el detector a veces
 * oye el armónico), se dibuja junto a la barra. Medido con la voz original de dos canciones: antes la
 * octava se fijaba al empezar a cantar y una lectura errónea la dejaba mal toda la frase (bola a
 * más de 4 semitonos de la barra el 18 % del tiempo; así, el 2 %).
 */
export function foldToRefs(midi: number, refs: number[]): number {
  let best = midi;
  let bd = Infinity;
  for (const r of refs) {
    const m = midi + Math.round((r - midi) / 12) * 12;
    if (Math.abs(m - r) < bd) {
      bd = Math.abs(m - r);
      best = m;
    }
  }
  return best;
}

export interface SingPhrase {
  start: number;
  end: number;
  /** Índices de las notas de la melodía de la frase. */
  from: number;
  to: number;
}

/** Frases de la melodía: se cortan en los silencios de más de `pause` segundos. */
export function singPhrases(line: LineNote[], pause = 0.8): SingPhrase[] {
  const out: SingPhrase[] = [];
  line.forEach((n, i) => {
    const last = out[out.length - 1];
    if (last && n[0] - line[last.to - 1]![1] <= pause) {
      last.to = i + 1;
      last.end = n[1];
    } else out.push({ start: n[0], end: n[1], from: i, to: i + 1 });
  });
  return out;
}

export type PhraseRating = 'perfecto' | 'genial' | 'bien' | 'casi' | 'fallo';

export const RATING_LABEL: Record<PhraseRating, string> = { perfecto: '¡Perfecto!', genial: '¡Genial!', bien: 'Bien', casi: 'Casi', fallo: 'Sigue intentándolo' };

export function ratePhrase(accuracy: number): PhraseRating {
  return accuracy >= 0.9 ? 'perfecto' : accuracy >= 0.75 ? 'genial' : accuracy >= 0.55 ? 'bien' : accuracy >= 0.3 ? 'casi' : 'fallo';
}

export interface SingSample {
  /** Momento de la canción (s). */
  time: number;
  /** Lo que cantas (MIDI con decimales) o null si no se oye voz. */
  sung: number | null;
  /** Nota de la melodía que toca (MIDI) o null si es silencio. */
  target: number | null;
  /** Desviación (cents, sin octavas) si hay las dos. */
  error: number | null;
  hit: boolean;
}

export interface SingResult {
  /** 0–10 000, como en los juegos. */
  score: number;
  /** Fracción del tiempo cantable en que estuviste afinado. */
  accuracy: number;
  /** Estrellas (0–5). */
  stars: number;
  bestCombo: number;
  phrases: { phrase: SingPhrase; accuracy: number; rating: PhraseRating }[];
}

/**
 * Lleva la cuenta de una práctica: cada muestra (lo que cantas en un instante) se compara con la
 * nota de la melodía en ese instante. `latency` adelanta la referencia lo que tarda el micrófono.
 */
export class SingScorer {
  private readonly phrases: SingPhrase[];
  private readonly hitTime: number[];
  private readonly voicedTime: number[];
  private lastTime: number | null = null;
  combo = 0;
  bestCombo = 0;
  /** Notas de la melodía ya acertadas (para no contar dos veces la misma en la racha). */
  private readonly comboNotes = new Set<number>();

  constructor(
    private readonly line: LineNote[],
    private readonly level: SingLevel = 'media',
    private readonly latency = 0.1,
  ) {
    this.phrases = singPhrases(line);
    this.hitTime = this.phrases.map(() => 0);
    this.voicedTime = this.phrases.map(() => 0);
  }

  /** Vuelve a empezar (al rebobinar o cambiar de nivel). */
  reset(): void {
    this.hitTime.fill(0);
    this.voicedTime.fill(0);
    this.lastTime = null;
    this.combo = 0;
    this.bestCombo = 0;
    this.comboNotes.clear();
  }

  /** Una muestra de lo que cantas en `time` (s de la canción). */
  update(time: number, sung: number | null): SingSample {
    const ref = time - this.latency;
    const i = noteAt(this.line, ref);
    const target = i >= 0 ? this.line[i]![2] : null;
    const error = sung !== null && target !== null ? pitchErrorCents(sung, target) : null;
    const hit = error !== null && Math.abs(error) <= SING_TOLERANCE[this.level];
    const dt = this.lastTime === null ? 0 : Math.max(0, Math.min(0.1, time - this.lastTime));
    // Rebobinar no puntúa (dt sería negativo): se reinicia la racha.
    if (this.lastTime !== null && time < this.lastTime - 0.25) this.combo = 0;
    this.lastTime = time;
    if (target !== null) {
      const p = this.phrases.findIndex((ph) => ref >= ph.start && ref < ph.end + 0.05);
      if (p >= 0) {
        this.voicedTime[p]! += dt;
        if (hit) this.hitTime[p]! += dt;
      }
      if (hit && !this.comboNotes.has(i)) {
        this.comboNotes.add(i);
        this.combo++;
        this.bestCombo = Math.max(this.bestCombo, this.combo);
      }
      // Pasar media nota callado o desafinado corta la racha.
      const n = this.line[i]!;
      if (!hit && ref - n[0] > (n[1] - n[0]) / 2 && !this.comboNotes.has(i)) this.combo = 0;
    }
    return { time, sung, target, error, hit };
  }

  /** Cómo fue una frase (null si aún no ha llegado a cantarse). */
  phraseAccuracy(p: number): number | null {
    const voiced = this.voicedTime[p] ?? 0;
    return voiced > 0.2 ? this.hitTime[p]! / voiced : null;
  }

  /** La frase que suena en `time`. */
  phraseAt(time: number): number {
    return this.phrases.findIndex((ph) => time - this.latency >= ph.start && time - this.latency < ph.end + 0.05);
  }

  get phraseList(): SingPhrase[] {
    return this.phrases;
  }

  result(): SingResult {
    const voiced = this.voicedTime.reduce((a, b) => a + b, 0);
    const hits = this.hitTime.reduce((a, b) => a + b, 0);
    const accuracy = voiced > 0 ? hits / voiced : 0;
    const phrases = this.phrases
      .map((phrase, i) => ({ phrase, acc: this.phraseAccuracy(i) }))
      .filter((p): p is { phrase: SingPhrase; acc: number } => p.acc !== null)
      .map((p) => ({ phrase: p.phrase, accuracy: p.acc, rating: ratePhrase(p.acc) }));
    const score = Math.round(accuracy * 9000 + Math.min(1000, this.bestCombo * 25));
    const stars = accuracy >= 0.9 ? 5 : accuracy >= 0.75 ? 4 : accuracy >= 0.6 ? 3 : accuracy >= 0.4 ? 2 : accuracy >= 0.2 ? 1 : 0;
    return { score, accuracy, stars, bestCombo: this.bestCombo, phrases };
  }
}

/**
 * Las notas que hay que cantar, limpias. La transcripción de la voz trae restos: notas donde no
 * canta nadie (la música que se cuela en la pista de voz), una nota larga partida en trozos por
 * el vibrato o un deslizamiento, y notas de un instante. Aquí:
 *  1. fuera lo de menos de 80 ms;
 *  2. trozos seguidos de la misma nota (±1 semitono, el vibrato) se unen, con la altura del más largo;
 *  3. una nota corta pegada a otra larga a 2 semitonos o menos (un deslizamiento) se la queda la larga;
 *  4. solo donde se canta: dentro de una palabra de la letra (si la hay) o con la voz sonando;
 *  5. huecos de menos de 120 ms entre notas se cierran (las barras no salen entrecortadas).
 */
export function singTargets(
  line: LineNote[],
  options: { words?: { start: number; end: number }[]; voiced?: (t: number) => boolean } = {},
): LineNote[] {
  let notes = line.filter((n) => n[1] - n[0] >= 0.08).map((n) => [n[0], n[1], n[2]] as LineNote);
  // 2. Trozos de la misma nota: la altura es la que más tiempo suena entre todos.
  const merged: { start: number; end: number; time: Map<number, number> }[] = [];
  for (const n of notes) {
    const last = merged[merged.length - 1];
    const lastPitch = last ? [...last.time.entries()].sort((x, y) => y[1] - x[1])[0]![0] : null;
    if (last && lastPitch !== null && Math.abs(lastPitch - n[2]) <= 1 && n[0] - last.end <= 0.15) {
      last.end = Math.max(last.end, n[1]);
      last.time.set(n[2], (last.time.get(n[2]) ?? 0) + (n[1] - n[0]));
    } else merged.push({ start: n[0], end: n[1], time: new Map([[n[2], n[1] - n[0]]]) });
  }
  notes = merged.map((m) => [m.start, m.end, [...m.time.entries()].sort((x, y) => y[1] - x[1])[0]![0]] as LineNote);
  // 3. Notas cortas de paso: se las queda la vecina larga más cercana en altura (ante la duda, la
  // siguiente: un deslizamiento va hacia la nota a la que llega).
  const out: LineNote[] = [];
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i]!;
    const len = n[1] - n[0];
    const prev = out[out.length - 1];
    const next = notes[i + 1];
    if (len < 0.18) {
      const okPrev = prev && n[0] - prev[1] <= 0.1 && Math.abs(prev[2] - n[2]) <= 2 && prev[1] - prev[0] >= len;
      const okNext = next && next[0] - n[1] <= 0.1 && Math.abs(next[2] - n[2]) <= 2 && next[1] - next[0] >= len;
      if (okNext && (!okPrev || Math.abs(next[2] - n[2]) <= Math.abs(prev![2] - n[2]))) {
        next![0] = n[0];
        continue;
      }
      if (okPrev) {
        prev![1] = n[1];
        continue;
      }
    }
    out.push(n);
  }
  notes = out;
  // 4. Solo donde se canta.
  const { words, voiced } = options;
  if (words && words.length) {
    const spans = words.map((w) => [w.start - 0.25, w.end + 0.35] as const).sort((a, b) => a[0] - b[0]);
    notes = notes.filter((n) => spans.some(([s, e]) => n[0] < e && n[1] > s));
  } else if (voiced) {
    notes = notes.filter((n) => {
      let on = 0;
      let total = 0;
      for (let t = n[0]; t < n[1]; t += 0.05) {
        total++;
        if (voiced(t)) on++;
      }
      return total > 0 && on / total >= 0.5;
    });
  }
  // 5. Legato: cerrar huecos mínimos.
  for (let i = 0; i + 1 < notes.length; i++) {
    const gap = notes[i + 1]![0] - notes[i]![1];
    if (gap > 0 && gap < 0.12) notes[i]![1] = notes[i + 1]![0];
  }
  return notes;
}

/**
 * Cuándo suena la voz, a partir de la pista de voz separada: volumen cada 50 ms comparado con lo
 * fuerte que se canta en la canción. Lo que queda por debajo del 15 % es música que se cuela.
 */
export function voiceActivity(samples: Float32Array, sampleRate: number): (t: number) => boolean {
  const hop = Math.round(sampleRate * 0.05);
  const n = Math.floor(samples.length / hop);
  const rms = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = i * hop; j < (i + 1) * hop; j += 4) s += samples[j]! * samples[j]!;
    rms[i] = Math.sqrt(s / (hop / 4));
  }
  const sorted = Array.from(rms).sort((a, b) => a - b);
  const loud = sorted[Math.floor(sorted.length * 0.9)] ?? 0;
  const threshold = loud * 0.15;
  return (t: number) => {
    const i = Math.floor(t / 0.05);
    return i >= 0 && i < n && rms[i]! > threshold;
  };
}
