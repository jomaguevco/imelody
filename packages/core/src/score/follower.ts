/**
 * Práctica con partitura, en modo "espera a que aciertes": marca lo siguiente que hay que tocar
 * y no avanza hasta que suena bien. Cuenta errores y tiempo de cada compás para decirte qué
 * practicar.
 */
import { type FrameAnalysis, type ListenInstrument, MelodyTracker } from '../analysis/listen.js';
import type { Score } from './musicxml.js';

export interface PracticeStep {
  index: number;
  /** En negras desde el principio. */
  start: number;
  measure: number;
  label: string;
  /** Notas que hay que atacar en este paso (MIDI, de grave a agudo). */
  midis: number[];
}

export interface StepOptions {
  /** Parte de la partitura (0 = la primera). */
  part?: number;
  /** Pentagramas a tocar: en el piano, [1] mano derecha, [2] mano izquierda; vacío = todos. */
  staves?: number[];
  /** Semitonos a sumar a lo escrito (la guitarra suena una octava más grave: −12). */
  transpose?: number;
}

/** Lo que hay que tocar, en orden: un paso por cada momento en que la partitura ataca notas. */
export function practiceSteps(score: Score, options: StepOptions = {}): PracticeStep[] {
  const part = score.parts[options.part ?? 0];
  if (!part) return [];
  const staves = options.staves?.length ? new Set(options.staves) : null;
  const byStart = new Map<number, { measure: number; midis: Set<number> }>();
  for (const n of part.notes) {
    if (n.tieStop || n.grace || (staves && !staves.has(n.staff))) continue;
    const key = Math.round(n.start * 1000) / 1000;
    const entry = byStart.get(key) ?? { measure: n.measure, midis: new Set<number>() };
    entry.midis.add(n.midi + (options.transpose ?? 0));
    byStart.set(key, entry);
  }
  return [...byStart.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([start, e], index) => ({
      index,
      start,
      measure: e.measure,
      label: score.measures[e.measure]?.label ?? String(e.measure + 1),
      midis: [...e.midis].sort((a, b) => a - b),
    }));
}

export interface FollowOptions {
  instrument?: ListenInstrument;
  /** Vale la misma nota en otra octava (para tocar con un instrumento de otro registro). */
  anyOctave?: boolean;
}

export type FollowStatus = 'waiting' | 'correct' | 'wrong' | 'done';

export interface FollowState {
  index: number;
  status: FollowStatus;
  /** Lo que se oyó en el último intento (MIDI). */
  heard: number[];
  /** Notas del paso que ya suenan (en un acorde). */
  matched: number[];
  advanced: boolean;
}

export interface MeasureStat {
  measure: number;
  label: string;
  errors: number;
  /** Tiempo total que tardaste en acertar sus pasos (ms). */
  ms: number;
  steps: number;
}

/** Fuerza mínima de una nota para contar en un acorde tocado. */
const CHORD_NOTE_MIN = 0.12;
/** Subida de energía que cuenta como ataque. */
const ATTACK_RISE = 2.5;
/** Un acorde equivocado se cuenta una vez por ataque, cuando lleva este tiempo sonando. */
const WRONG_CHORD_MS = 350;

const pc = (m: number) => ((m % 12) + 12) % 12;

export class ScoreFollower {
  private i = 0;
  private stepStartedAt: number | null = null;
  private attackSince = false;
  private wrongCounted = false;
  private lastAttackAt = -Infinity;
  private readonly melody = new MelodyTracker();
  private readonly errors: number[];
  private readonly times: number[];
  private lastHeard: number[] = [];
  private lastStatus: FollowStatus = 'waiting';

  constructor(
    private readonly steps: PracticeStep[],
    private readonly options: FollowOptions = {},
  ) {
    this.errors = steps.map(() => 0);
    this.times = steps.map(() => 0);
  }

  get index(): number {
    return this.i;
  }

  get done(): boolean {
    return this.i >= this.steps.length;
  }

  /** Salta a un paso (por ejemplo, al hacer clic en un compás). */
  goTo(index: number): void {
    this.i = Math.max(0, Math.min(this.steps.length, index));
    this.stepStartedAt = null;
    this.attackSince = false;
    this.wrongCounted = false;
    this.lastStatus = 'waiting';
    this.melody.reset();
  }

  private matches(expected: number, heard: number): boolean {
    return this.options.anyOctave ? pc(expected) === pc(heard) : expected === heard;
  }

  private advance(timeMs: number): void {
    if (this.stepStartedAt !== null) this.times[this.i] = (this.times[this.i] ?? 0) + (timeMs - this.stepStartedAt);
    this.i += 1;
    this.stepStartedAt = timeMs;
    this.attackSince = false;
    this.wrongCounted = false;
  }

  update(frame: FrameAnalysis, timeMs: number): FollowState {
    const step = this.steps[this.i];
    const note = this.melody.update(frame, timeMs);
    if (!step) return { index: this.i, status: 'done', heard: this.lastHeard, matched: [], advanced: false };
    this.stepStartedAt ??= timeMs;
    const attack = frame.attackRise >= ATTACK_RISE || frame.newNote !== null || note !== null;
    if (attack && timeMs - this.lastAttackAt > 80) {
      this.lastAttackAt = timeMs;
      this.attackSince = true;
      this.wrongCounted = false;
    }

    // Una nota: la detección de melodía da cada nota nueva con su octava.
    if (step.midis.length === 1) {
      if (note === null) return this.state(this.lastStatus, []);
      this.lastHeard = [note];
      if (this.matches(step.midis[0]!, note)) {
        this.advance(timeMs);
        this.lastStatus = 'correct';
        return this.state('correct', [note], true);
      }
      this.errors[this.i] = (this.errors[this.i] ?? 0) + 1;
      this.lastStatus = 'wrong';
      return this.state('wrong', []);
    }

    // Un acorde: todas sus notas deben sonar tras un ataque nuevo.
    const sounding = frame.notes.filter((n) => n.strength >= CHORD_NOTE_MIN).map((n) => n.midi);
    const soundingPcs = new Set(sounding.map(pc));
    // En un acorde la octava de cada nota no se distingue bien: basta con que suene su nota.
    const matched = step.midis.filter((m) => soundingPcs.has(pc(m)));
    // Con muchas notas (piano a dos manos) se perdona una que no se distinga.
    const needed = step.midis.length >= 4 ? step.midis.length - 1 : step.midis.length;
    if (this.attackSince && matched.length >= needed) {
      this.lastHeard = sounding;
      this.advance(timeMs);
      this.lastStatus = 'correct';
      return this.state('correct', matched, true);
    }
    const expectedPcs = new Set(step.midis.map(pc));
    const foreign = [...soundingPcs].filter((p) => !expectedPcs.has(p));
    if (this.attackSince && !this.wrongCounted && foreign.length > 0 && timeMs - this.lastAttackAt >= WRONG_CHORD_MS) {
      this.wrongCounted = true;
      this.errors[this.i] = (this.errors[this.i] ?? 0) + 1;
      this.lastHeard = sounding;
      this.lastStatus = 'wrong';
      return this.state('wrong', matched);
    }
    return this.state(this.lastStatus === 'correct' ? 'waiting' : this.lastStatus, matched);
  }

  private state(status: FollowStatus, matched: number[], advanced = false): FollowState {
    return { index: this.i, status: this.done ? 'done' : status, heard: this.lastHeard, matched, advanced };
  }

  /** Errores y tiempo por compás, de lo practicado hasta ahora. */
  measureStats(): MeasureStat[] {
    const out = new Map<number, MeasureStat>();
    this.steps.forEach((s, k) => {
      if (k > this.i) return;
      const e = out.get(s.measure) ?? { measure: s.measure, label: s.label, errors: 0, ms: 0, steps: 0 };
      e.errors += this.errors[k] ?? 0;
      e.ms += this.times[k] ?? 0;
      e.steps += 1;
      out.set(s.measure, e);
    });
    return [...out.values()];
  }

  /** Los compases que más te costaron: errores primero, luego el tiempo por nota. */
  hardestMeasures(count = 3): MeasureStat[] {
    return this.measureStats()
      .filter((m) => m.errors > 0 || m.ms / Math.max(1, m.steps) > 2500)
      .sort((a, b) => b.errors - a.errors || b.ms / b.steps - a.ms / a.steps)
      .slice(0, count);
  }
}
