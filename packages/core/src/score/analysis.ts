/**
 * Desglose de una partitura: lo que necesitas saber antes de tocarla, y sus acordes compás a
 * compás para tocarla con cualquier instrumento.
 */
import { type Chord, chordSymbol } from '../theory/chord.js';
import { type Key, key as makeKey } from '../theory/key.js';
import { parseNote } from '../theory/note.js';
import { candidateToChord, chordFromPitchWeights } from '../analysis/listen.js';
import type { Score, ScoreNote } from './musicxml.js';

/** Registro (MIDI, sonido real) de cada instrumento con el que se puede practicar. */
export const INSTRUMENT_RANGES: { id: string; label: string; low: number; high: number; polyphonic: boolean }[] = [
  { id: 'violin', label: 'Violín', low: 55, high: 100, polyphonic: false },
  { id: 'guitar', label: 'Guitarra', low: 40, high: 88, polyphonic: true },
  { id: 'ukulele', label: 'Ukelele', low: 60, high: 81, polyphonic: true },
  { id: 'charango', label: 'Charango', low: 64, high: 86, polyphonic: true },
  { id: 'bass', label: 'Bajo', low: 28, high: 67, polyphonic: false },
  { id: 'piano', label: 'Piano', low: 21, high: 108, polyphonic: true },
];

export interface MeasureChord {
  measure: number;
  label: string;
  /** En negras desde el principio. */
  start: number;
  chord: Chord | null;
}

export interface ScoreBreakdown {
  title: string;
  composer: string;
  parts: { name: string; staves: number; notes: number; low: number | null; high: number | null }[];
  measures: number;
  timeSignature: string;
  /** El compás escrito se leyó mal y se corrigió con lo que suenan las notas. */
  meterCorrected: boolean;
  key: Key;
  keyName: string;
  tempo: number;
  /** Tempo leído en la partitura (si no, se supone 90). */
  tempoWritten: boolean;
  seconds: number;
  notes: number;
  /** Notas por segundo en la parte más activa. */
  density: number;
  /** Máximo de notas a la vez. */
  maxChord: number;
  /**
   * Notas por ataque, de media (1 = una sola línea melódica; 3+ = acordes). Más fiable que el
   * máximo: una doble cuerda suelta o un error de lectura no convierten una melodía en acordes.
   */
  meanChord: number;
  /** 1 (muy fácil) a 5 (muy difícil). */
  difficulty: number;
  difficultyText: string;
  /** Instrumentos en cuyo registro cabe la parte principal (y cuántas notas se salen si no). */
  fits: { id: string; label: string; outside: number }[];
  chords: MeasureChord[];
  /** Progresión sin repeticiones seguidas: lo que se manda a Progresiones. */
  progression: Chord[];
}

const MAJOR_TONICS = ['C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#', 'F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb', 'Cb'];
const FIFTHS_ORDER = [0, 1, 2, 3, 4, 5, 6, 7, -1, -2, -3, -4, -5, -6, -7];

/** Perfiles de Krumhansl-Kessler: cuánto pesa cada grado en una tonalidad mayor y menor. */
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function correlation(a: number[], b: number[]): number {
  const ma = a.reduce((s, x) => s + x, 0) / a.length;
  const mb = b.reduce((s, x) => s + x, 0) / b.length;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < a.length; i++) {
    num += (a[i]! - ma) * (b[i]! - mb);
    da += (a[i]! - ma) ** 2;
    db += (b[i]! - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

/** Tonalidad: la armadura dice cuántas alteraciones; las notas, si es mayor o su relativa menor. */
function estimateKey(notes: ScoreNote[], fifths: number, mode: 'major' | 'minor' | null): Key {
  const idx = FIFTHS_ORDER.indexOf(Math.max(-7, Math.min(7, fifths)));
  const majorTonic = MAJOR_TONICS[idx < 0 ? 0 : idx]!;
  const majorPc = (parseNoteSafe(majorTonic) + 12) % 12;
  const minorPc = (majorPc + 9) % 12;
  let chosen: 'major' | 'minor' = mode ?? 'major';
  if (!mode && notes.length) {
    const hist = new Array<number>(12).fill(0);
    for (const n of notes) hist[n.midi % 12] = hist[n.midi % 12]! + Math.max(0.25, n.duration);
    const rot = (p: number[], t: number) => p.map((_, i) => p[(i - t + 12) % 12]!);
    // El final también cuenta: casi todas las obras acaban en su tónica.
    const last = [...notes].sort((a, b) => b.start - a.start)[0]!;
    const lowestLast = notes.filter((n) => Math.abs(n.start - last.start) < 1e-6).reduce((a, b) => (b.midi < a.midi ? b : a));
    const major = correlation(hist, rot(MAJOR_PROFILE, majorPc)) + (lowestLast.midi % 12 === majorPc ? 0.1 : 0);
    const minor = correlation(hist, rot(MINOR_PROFILE, minorPc)) + (lowestLast.midi % 12 === minorPc ? 0.1 : 0);
    chosen = minor > major ? 'minor' : 'major';
  }
  const tonicName = chosen === 'major' ? majorTonic : MINOR_NAMES[idx < 0 ? 0 : idx]!;
  return makeKey(parseNote(tonicName)!, chosen);
}

const MINOR_NAMES = ['A', 'E', 'B', 'F#', 'C#', 'G#', 'D#', 'A#', 'D', 'G', 'C', 'F', 'Bb', 'Eb', 'Ab'];

function parseNoteSafe(name: string): number {
  const n = parseNote(name)!;
  const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[n.letter] ?? 0;
  return base + n.accidental;
}

const KEY_NAMES_ES: Record<string, string> = { C: 'Do', D: 'Re', E: 'Mi', F: 'Fa', G: 'Sol', A: 'La', B: 'Si' };

function keyNameEs(k: Key): string {
  const t = k.tonic;
  const acc = t.accidental > 0 ? ' sostenido'.repeat(t.accidental) : t.accidental < 0 ? ' bemol'.repeat(-t.accidental) : '';
  return `${KEY_NAMES_ES[t.letter] ?? t.letter}${acc} ${k.mode === 'minor' ? 'menor' : 'mayor'}`;
}

/** Lo que se deduce de una melodía sola: tríadas y séptimas habituales, nada de quintas o sus. */
const MELODIC_TYPES = new Set(['major', 'minor', 'dominant7', 'minor7']);
const melodicFilter = (_root: number, type: string) => MELODIC_TYPES.has(type);
/**
 * En una partitura con varias voces, las notas de paso y los retardos fabrican sus, quintas o
 * maj7 que nadie toca como acorde: se nombran tríadas, séptimas y disminuidos.
 */
const SCORE_TYPES = new Set(['major', 'minor', 'dominant7', 'minor7', 'diminished']);
const scoreFilter = (_root: number, type: string) => SCORE_TYPES.has(type);

/** ¿Suenan notas a la vez en algún momento? Si no, es una melodía sola. */
function isPolyphonic(notes: ScoreNote[]): boolean {
  const sorted = [...notes].sort((a, b) => a.start - b.start);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!;
    if (sorted[i]!.start < prev.start + prev.duration - 1e-6) return true;
  }
  return false;
}

/** Acorde de cada compás (o de cada mitad, si cambia a mitad de compás). */
function measureChords(score: Score, k: Key): MeasureChord[] {
  const all = score.parts.flatMap((p) => p.notes).filter((n) => !n.grace);
  const polyphonic = isPolyphonic(all);
  const out: MeasureChord[] = [];
  for (const m of score.measures) {
    const halves = m.length >= 4 && m.beats % 2 === 0 ? 2 : 1;
    for (let h = 0; h < halves; h++) {
      const from = m.start + (m.length / halves) * h;
      const to = from + m.length / halves;
      const weights = new Array<number>(12).fill(0);
      let bass: number | null = null;
      for (const n of all) {
        const overlap = Math.min(to, n.start + n.duration) - Math.max(from, n.start);
        if (overlap <= 0) continue;
        weights[n.midi % 12] = weights[n.midi % 12]! + overlap;
        if (bass === null || n.midi < bass) bass = n.midi;
      }
      // De una melodía sola solo se nombra el acorde si dibuja al menos tres notas distintas, y sin
      // bajo: la nota más grave de una melodía no es el bajo de nada.
      const distinct = weights.filter((w) => w > 0).length;
      const candidate =
        polyphonic || distinct >= 3
          ? chordFromPitchWeights(weights, polyphonic && bass !== null ? bass % 12 : null, {
              key: k,
              filter: polyphonic ? scoreFilter : melodicFilter,
            })
          : null;
      out.push({ measure: m.index, label: m.label, start: from, chord: candidate ? candidateToChord(candidate, k) : null });
    }
    // Si las dos mitades dan el mismo acorde, es uno por compás.
    if (halves === 2) {
      const [a, b] = out.slice(-2);
      if (a && b && a.chord && b.chord && chordSymbol(a.chord) === chordSymbol(b.chord)) out.pop();
    }
  }
  return out;
}

/** El compás más frecuente: el primero puede ser una anacrusa o estar mal leído. */
function mostCommonMeter(score: Score): string {
  const counts = new Map<string, number>();
  for (const m of score.measures) {
    const k = `${m.beats}/${m.beatType}`;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '4/4';
}

/**
 * Tempo (negras por minuto) cuando la partitura no lo escribe. En compases simples, 90 la negra; en compuestos
 * (6/8, 9/8, 12/8, 6/4…) se cuenta por pulsos con puntillo a unos 56: un 6/4 de Chopin no puede ir a 90 la negra
 * (la Balada n.º 1 duraba 18 minutos en vez de 9).
 */
export function defaultTempo(beats: number, beatType: number): number {
  const compound = beats >= 6 && beats % 3 === 0;
  if (compound) return Math.round(56 * 3 * (4 / beatType));
  if (beatType >= 8) return Math.round(90 * (8 / beatType) * 0.75);
  return 90;
}

export function analyzeScore(score: Score): ScoreBreakdown {
  const first = score.measures[0];
  const notes = score.parts.flatMap((p) => p.notes).filter((n) => !n.grace);
  // La armadura más frecuente: la del primer compás puede faltar en una partitura leída de PDF.
  const fifthsCount = new Map<number, number>();
  for (const m of score.measures) fifthsCount.set(m.fifths, (fifthsCount.get(m.fifths) ?? 0) + m.length);
  const fifths = [...fifthsCount.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? 0;
  const k = estimateKey(notes, fifths, score.measures.find((m) => m.fifths === fifths)?.mode ?? null);
  const writtenTempo = score.measures.find((m) => m.tempo)?.tempo ?? null;
  // Sin tempo escrito: el habitual de su compás (en 6/4, 6/8… se cuenta por pulsos con puntillo).
  const meterCount = new Map<string, { n: number; beats: number; beatType: number }>();
  for (const m of score.measures) {
    const k = `${m.beats}/${m.beatType}`;
    const e = meterCount.get(k) ?? { n: 0, beats: m.beats, beatType: m.beatType };
    e.n++;
    meterCount.set(k, e);
  }
  const common = [...meterCount.values()].sort((a, b) => b.n - a.n)[0];
  const tempo = writtenTempo ?? (common ? defaultTempo(common.beats, common.beatType) : 90);
  const totalBeats = score.measures.reduce((s, m) => s + m.length, 0);
  const seconds = (totalBeats * 60) / tempo;

  const parts = score.parts.map((p) => {
    const midis = p.notes.map((n) => n.midi);
    return {
      name: p.name,
      staves: p.staves,
      notes: p.notes.filter((n) => !n.tieStop && !n.grace).length,
      low: midis.length ? Math.min(...midis) : null,
      high: midis.length ? Math.max(...midis) : null,
    };
  });

  // Ataques por segundo de la parte más activa.
  const busiest = score.parts.reduce((a, b) => (b.notes.length > a.notes.length ? b : a), score.parts[0]!);
  const onsets = new Set((busiest?.notes ?? []).filter((n) => !n.tieStop && !n.grace).map((n) => n.start.toFixed(3)));
  const density = seconds > 0 ? onsets.size / seconds : 0;
  const byStart = new Map<string, number>();
  for (const n of notes) byStart.set(`${n.start.toFixed(3)}`, (byStart.get(`${n.start.toFixed(3)}`) ?? 0) + 1);
  const maxChord = Math.max(1, ...byStart.values());
  const meanChord = byStart.size ? [...byStart.values()].reduce((a, b) => a + b, 0) / byStart.size : 1;
  const span = notes.length ? Math.max(...notes.map((n) => n.midi)) - Math.min(...notes.map((n) => n.midi)) : 0;
  const accidentals = Math.abs(first?.fifths ?? 0);

  // Dificultad orientativa: velocidad, acordes, extensión y alteraciones.
  let score5 = 1;
  score5 += density > 6 ? 2 : density > 3 ? 1 : 0;
  score5 += maxChord >= 5 ? 1 : 0;
  score5 += span > 36 ? 1 : 0;
  score5 += accidentals >= 4 ? 0.5 : 0;
  const difficulty = Math.max(1, Math.min(5, Math.round(score5)));
  const DIFF = ['', 'Muy fácil', 'Fácil', 'Intermedia', 'Difícil', 'Muy difícil'];

  const main = busiest?.notes ?? [];
  const fits = INSTRUMENT_RANGES.map((r) => ({
    id: r.id,
    label: r.label,
    outside: main.filter((n) => n.midi < r.low || n.midi > r.high).length,
  }));

  const chords = measureChords(score, k);
  const progression: Chord[] = [];
  for (const c of chords) {
    if (!c.chord) continue;
    const prev = progression[progression.length - 1];
    if (!prev || chordSymbol(prev) !== chordSymbol(c.chord)) progression.push(c.chord);
  }

  return {
    title: score.title,
    composer: score.composer,
    parts,
    measures: score.measures.length,
    timeSignature: mostCommonMeter(score),
    meterCorrected: score.meterCorrected,
    key: k,
    keyName: keyNameEs(k),
    tempo,
    tempoWritten: writtenTempo !== null,
    seconds,
    notes: parts.reduce((s, p) => s + p.notes, 0),
    density,
    maxChord,
    meanChord,
    difficulty,
    difficultyText: DIFF[difficulty]!,
    fits,
    chords,
    progression,
  };
}
