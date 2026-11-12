/**
 * Puntos de la práctica de piano (las notas que caen), como en los juegos de ritmo:
 *  - «a tempo»: cada acorde se valora por lo cerca de su momento que lo tocas (perfecto, genial,
 *    bien); si pasa sin tocarlo, fallo. Las notas equivocadas cortan la racha.
 *  - «esperando»: el acorde espera a que lo toques; vale «perfecto» si lo tocas sin equivocarte de
 *    nota y «bien» si antes tocaste alguna que no era.
 * La racha multiplica los puntos (como en el karaoke).
 *
 * También el oído para un piano acústico por el micrófono (`MicPianoEar`): solo cuenta las notas que
 * se acaban de atacar (no lo que sigue sonando del acorde anterior) y no se deja engañar por lo que
 * suena por los altavoces (la otra mano que toca la app).
 */
import type { FrameAnalysis } from './listen.js';

export interface PianoStep {
  /** Segundo de la canción en que hay que tocarlo. */
  time: number;
  midis: number[];
}

export type PianoGrade = 'perfecto' | 'genial' | 'bien' | 'fallo';
export const PIANO_GRADE_LABEL: Record<PianoGrade, string> = { perfecto: '¡Perfecto!', genial: '¡Genial!', bien: 'Bien', fallo: 'Fallo' };
const GRADE_POINTS: Record<PianoGrade, number> = { perfecto: 100, genial: 70, bien: 40, fallo: 0 };
/** Margen para tocar a tempo (s): dentro de cada uno, esa nota. */
const WINDOW = { perfecto: 0.07, genial: 0.14, bien: 0.25 };

export interface PianoResult {
  score: number;
  /** Acordes acertados / total. */
  accuracy: number;
  bestCombo: number;
  grades: Record<PianoGrade, number>;
  wrong: number;
  /** 1-5 estrellas. */
  stars: number;
}

export class PianoScorer {
  readonly steps: PianoStep[];
  /** Por acorde: notas ya tocadas (con su desfase) y la nota final. */
  private readonly hits: Map<number, number>[];
  private readonly graded: (PianoGrade | null)[];
  private next = 0;
  private wrongHere = false;
  score = 0;
  combo = 0;
  bestCombo = 0;
  wrong = 0;

  constructor(steps: PianoStep[]) {
    this.steps = steps;
    this.hits = steps.map(() => new Map());
    this.graded = steps.map(() => null);
  }

  /** Acordes ya valorados (para pintar el progreso). */
  get done(): number {
    return this.graded.filter((g) => g !== null).length;
  }

  private grade(i: number, g: PianoGrade): PianoGrade {
    this.graded[i] = g;
    if (g === 'fallo') this.combo = 0;
    else {
      this.combo++;
      this.bestCombo = Math.max(this.bestCombo, this.combo);
      this.score += Math.round(GRADE_POINTS[g] * this.steps[i]!.midis.length * (1 + Math.min(this.combo, 30) / 10));
    }
    return g;
  }

  /**
   * «A tempo»: una tecla pulsada en el segundo `t`. `anyOctave` para el micrófono (no sabe bien la
   * octava con varias notas). Devuelve la nota del acorde si con ella se completa.
   */
  pressAt(t: number, midi: number, anyOctave = false): { step: number; grade: PianoGrade } | { wrong: true } | null {
    const same = (a: number, b: number) => (anyOctave ? (a - b) % 12 === 0 : a === b);
    let best = -1;
    let bestDt = Infinity;
    for (let i = this.next; i < this.steps.length; i++) {
      const s = this.steps[i]!;
      if (s.time - t > WINDOW.bien) break;
      if (this.graded[i] !== null) continue;
      const dt = Math.abs(t - s.time);
      if (dt <= WINDOW.bien && s.midis.some((m) => same(m, midi)) && dt < bestDt) {
        best = i;
        bestDt = dt;
      }
    }
    if (best < 0) {
      // Con el micrófono no se castigan las notas de más (un armónico o el eco de la sala no son fallos).
      if (anyOctave) return null;
      this.wrong++;
      this.combo = 0;
      return { wrong: true };
    }
    const s = this.steps[best]!;
    const m = s.midis.find((x) => same(x, midi))!;
    const h = this.hits[best]!;
    if (!h.has(m)) h.set(m, bestDt);
    if (h.size < s.midis.length) return null;
    const worst = Math.max(...h.values());
    return { step: best, grade: this.grade(best, worst <= WINDOW.perfecto ? 'perfecto' : worst <= WINDOW.genial ? 'genial' : 'bien') };
  }

  /** «A tempo»: lo que ya pasó sin tocarse es fallo. Devuelve los acordes fallados ahora. */
  advance(t: number): number[] {
    const missed: number[] = [];
    while (this.next < this.steps.length && this.steps[this.next]!.time + WINDOW.bien < t) {
      if (this.graded[this.next] === null) {
        this.grade(this.next, 'fallo');
        missed.push(this.next);
      }
      this.next++;
    }
    return missed;
  }

  /** «Esperando»: una nota que no es del acorde que espera. */
  wrongWhileWaiting(): void {
    this.wrong++;
    this.wrongHere = true;
    this.combo = 0;
  }

  /** «Esperando»: el acorde `i` ya se tocó entero. */
  completeWaiting(i: number): PianoGrade {
    const g = this.grade(i, this.wrongHere ? 'bien' : 'perfecto');
    this.wrongHere = false;
    this.next = i + 1;
    return g;
  }

  result(): PianoResult {
    const grades: Record<PianoGrade, number> = { perfecto: 0, genial: 0, bien: 0, fallo: 0 };
    for (const g of this.graded) if (g) grades[g]++;
    const total = this.steps.length || 1;
    const accuracy = (grades.perfecto + grades.genial + grades.bien) / total;
    const quality = (grades.perfecto + grades.genial * 0.8 + grades.bien * 0.5) / total;
    const stars = quality >= 0.9 ? 5 : quality >= 0.75 ? 4 : quality >= 0.55 ? 3 : quality >= 0.35 ? 2 : 1;
    return { score: this.score, accuracy, bestCombo: this.bestCombo, grades, wrong: this.wrong, stars };
  }
}

/**
 * El oído para un piano acústico: de cada fotograma del micrófono, las notas que se ACABAN de tocar.
 * Una nota que sigue sonando no se vuelve a contar hasta que se ataca de nuevo, y se ignoran las
 * alturas que la propia app está haciendo sonar (la otra mano), que el micro oye por los altavoces.
 */
export class MicPianoEar {
  /** Por altura: cuándo se oyó por última vez, con qué fuerza y cuándo se contó. */
  private seen = new Map<number, { at: number; strength: number; credited: number }>();

  /** `appSounding`: alturas (MIDI) que suenan ahora por los altavoces. Devuelve las nuevas (MIDI). */
  hear(a: FrameAnalysis, now: number, appSounding: ReadonlySet<number> = new Set()): number[] {
    const attack = (a.attackRise >= 2 && a.attackOffsetMs < 120) || a.newNote !== null;
    // La fuerza es relativa a la nota más fuerte del momento y al cuadrado: en un acorde las notas
    // de en medio quedan en 0,1-0,3. Con 0,25 se perdían; 0,1 aún deja fuera los armónicos débiles.
    const strong = a.notes.filter((n) => n.strength >= 0.1);
    if (a.newNote !== null && !strong.some((n) => n.midi === a.newNote)) strong.push({ midi: a.newNote, strength: 1, frequency: 0, cents: 0 });
    const out: number[] = [];
    for (const n of strong) {
      const m = n.midi;
      // La app la está tocando (misma clase de altura, a menos de una octava): es eco, no tú.
      if ([...appSounding].some((x) => (x - m) % 12 === 0 && Math.abs(x - m) <= 12)) continue;
      const s = this.seen.get(m);
      // Nueva si no se oía hace un momento; o, con un ataque, si su fuerza subió de golpe (la misma
      // tecla otra vez). Una nota que solo sigue sonando mientras atacas otra no sube: no cuenta.
      const fresh = !s || now - s.at > 250;
      // La misma tecla otra vez: un ataque claro y esa nota es la que manda (su fuerza sube, o ya es
      // la más fuerte, como al repetir una nota sola: ahí la fuerza relativa ya vale 1 y no puede subir).
      const restruck = !!s && attack && now - s.credited > 150 && (n.strength > s.strength * 1.3 || n.strength >= 0.9);
      if (fresh || restruck || m === a.newNote) {
        out.push(m);
        this.seen.set(m, { at: now, strength: n.strength, credited: now });
      } else this.seen.set(m, { at: now, strength: n.strength, credited: s!.credited });
    }
    // Olvidar lo que dejó de sonar.
    for (const [m, s] of this.seen) if (now - s.at > 600) this.seen.delete(m);
    return out;
  }

  reset(): void {
    this.seen.clear();
  }
}
