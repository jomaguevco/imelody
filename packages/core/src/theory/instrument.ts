/**
 * Instrumentos: diapasones de cuerda (guitarra, bajo, ukelele, charango,
 * violín) y mapeo de acordes/escalas sobre ellos.
 *
 * La idea es puramente didáctica: dada la teoría que ya conoce el núcleo
 * (un acorde o una escala sabe qué notas lo forman), aquí calculamos
 *   - en qué traste/cuerda aparece cada nota (mapa de notas), y
 *   - una digitación rasgueada sugerida y tocable (diagrama de acorde).
 *
 * No reducimos nunca a número de nota: trabajamos con clases de altura
 * (chroma) para el reconocimiento y conservamos la ortografía del acorde/
 * escala para etiquetar cada posición con su nombre correcto.
 */

import { type Note, type Pitch, chroma, toMidi, fromMidi, parseNote } from './note.js';
import { type Interval, intervalNumber, intervalQuality } from './interval.js';
import { type Chord, CHORD_TYPES } from './chord.js';
import { type Scale } from './scale.js';

/** Números de intervalo "justos" (perfectos): unísono, 4ª, 5ª, 8ª. */
const PERFECT_NUMBERS = new Set([1, 4, 5, 8]);

/**
 * Símbolo de grado de un intervalo respecto a la fundamental: R, 3, ♭3, 5,
 * ♭5, ♭7, 9, ♯11… Útil como "guía" de qué función cumple cada nota.
 */
export function degreeSymbol(iv: Interval): string {
  const num = intervalNumber(iv); // 1,2,3,…,9,11,13
  if (num === 1) return 'R';
  const qual = intervalQuality(iv);
  const simple = ((num - 1) % 7) + 1;
  const isPerfect = PERFECT_NUMBERS.has(simple);
  let acc = '';
  if (isPerfect) {
    acc = qual === 'A' ? '♯' : qual === 'AA' ? '♯♯' : qual === 'd' ? '♭' : qual === 'dd' ? '♭♭' : '';
  } else {
    acc =
      qual === 'M' ? '' :
      qual === 'm' ? '♭' :
      qual === 'A' ? '♯' :
      qual === 'AA' ? '♯♯' :
      qual === 'd' ? '♭♭' :
      qual === 'dd' ? '♭♭♭' : '';
  }
  return `${acc}${num}`;
}

/** Función de una nota dentro de un acorde o escala (para colorear/guiar). */
export interface ToneRole {
  /** Nota con su ortografía correcta. */
  readonly note: Note;
  /** Clase de altura 0–11. */
  readonly chroma: number;
  /** Etiqueta del grado: R, 3, ♭3, 5, ♭7, 9… */
  readonly label: string;
  /** Número de grado simple 1–7 (para agrupar/colorear: 9→2, 11→4, 13→6). */
  readonly degree: number;
  /** ¿Es la fundamental/tónica? */
  readonly isRoot: boolean;
}

/** Conjunto de notas a resaltar sobre un instrumento, con su función. */
export interface Highlight {
  /** Roles en orden (fundamental primero). */
  readonly roles: ToneRole[];
  /** Clase de altura de la fundamental/tónica, o null. */
  readonly rootChroma: number | null;
  /** Búsqueda rápida por clase de altura. */
  readonly byChroma: Map<number, ToneRole>;
}

function buildHighlight(roles: ToneRole[], rootChroma: number | null): Highlight {
  const byChroma = new Map<number, ToneRole>();
  for (const r of roles) {
    // Si dos grados comparten clase de altura, la fundamental tiene prioridad.
    if (!byChroma.has(r.chroma) || r.isRoot) byChroma.set(r.chroma, r);
  }
  return { roles, rootChroma, byChroma };
}

/** Resalta las notas de un acorde, etiquetando cada una con su grado. */
export function chordHighlight(c: Chord): Highlight {
  const def = CHORD_TYPES[c.type];
  const roles: ToneRole[] = c.notes.map((note, i) => {
    const iv = def?.intervals[i];
    const num = iv ? intervalNumber(iv) : i + 1;
    const simple = ((num - 1) % 7) + 1;
    return {
      note,
      chroma: chroma(note),
      label: iv ? degreeSymbol(iv) : String(num),
      degree: simple,
      isRoot: i === 0,
    };
  });
  return buildHighlight(roles, chroma(c.root));
}

/** Resalta las notas de una escala, etiquetando cada grado. */
export function scaleHighlight(s: Scale): Highlight {
  const roles: ToneRole[] = s.notes.map((note, i) => {
    const iv = s.intervals[i];
    const num = iv ? intervalNumber(iv) : i + 1;
    const simple = ((num - 1) % 7) + 1;
    return {
      note,
      chroma: chroma(note),
      label: iv ? degreeSymbol(iv) : String(i + 1),
      degree: simple,
      isRoot: i === 0,
    };
  });
  return buildHighlight(roles, chroma(s.tonic));
}

/** Definición de un instrumento de cuerda con su afinación. */
export interface StringInstrument {
  readonly id: string;
  readonly label: string;
  /** Cuerdas al aire de grave a agudo, en el orden en que se dibujan. */
  readonly strings: Pitch[];
  /** Número de trastes/posiciones a mostrar (sin contar el aire). */
  readonly frets: number;
  /** Sin trastes (violín): las posiciones son semitonos sobre el diapasón. */
  readonly fretless?: boolean;
  /** Cuerdas dobles por orden (charango). */
  readonly courses?: boolean;
  /** ¿Tiene sentido sugerir una digitación de acorde rasgueado? */
  readonly strummable?: boolean;
}

const P = (s: string): Pitch => parseNote(s) as Pitch;

/**
 * Catálogo de instrumentos de cuerda en afinación estándar.
 * - Guitarra: E A D G B E
 * - Ukelele (soprano, 4ª reentrante en G agudo): G C E A
 * - Bajo (4 cuerdas): E A D G
 * - Charango (5 órdenes; el 3er orden lleva la octava característica E5/E4): G C E A E
 * - Violín (sin trastes): G D A E
 */
export const STRING_INSTRUMENTS: StringInstrument[] = [
  { id: 'guitar', label: 'Guitarra', strings: ['E2', 'A2', 'D3', 'G3', 'B3', 'E4'].map(P), frets: 12, strummable: true },
  { id: 'ukelele', label: 'Ukelele', strings: ['G4', 'C4', 'E4', 'A4'].map(P), frets: 12, strummable: true },
  { id: 'bass', label: 'Bajo', strings: ['E1', 'A1', 'D2', 'G2'].map(P), frets: 12, strummable: true },
  { id: 'charango', label: 'Charango', strings: ['G4', 'C5', 'E5', 'A4', 'E5'].map(P), frets: 10, courses: true, strummable: true },
  { id: 'violin', label: 'Violín', strings: ['G3', 'D4', 'A4', 'E5'].map(P), frets: 8, fretless: true },
];

/** Busca un instrumento de cuerda por id. */
export function getStringInstrument(id: string): StringInstrument | undefined {
  return STRING_INSTRUMENTS.find((i) => i.id === id);
}

/** Clase de altura que suena en una cuerda al pisar un traste. */
export function fretChroma(open: Pitch, fret: number): number {
  return (((chroma(open) + fret) % 12) + 12) % 12;
}

/** Altura concreta que suena en una cuerda al pisar un traste. */
export function fretPitch(open: Pitch, fret: number, useFlats = false): Pitch {
  return fromMidi(toMidi(open) + fret, useFlats);
}

/** Digitación de un acorde sobre un instrumento de cuerda. */
export interface ChordShape {
  /** Traste por cuerda (índice = índice de cuerda); null = muteada, 0 = aire. */
  readonly frets: (number | null)[];
  /** Traste base del diagrama (menor traste pisado), o 1 si solo hay aires. */
  readonly baseFret: number;
  /** Alturas que suenan, de grave a agudo. */
  readonly pitches: Pitch[];
  /** Nº de grados distintos del acorde que cubre. */
  readonly covered: number;
}

/**
 * Sugiere una digitación rasgueada y tocable de un acorde sobre el
 * instrumento. Recorre ventanas de 4 trastes y, por cada una, prueba para
 * cada cuerda {muteada, al aire, traste de la ventana}; puntúa cada
 * combinación valorando: cubrir todos los grados, la fundamental en el bajo,
 * pocas cuerdas muteadas (sobre todo internas), poca apertura y posición baja.
 *
 * No pretende reproducir la forma "de libro" exacta, sino una digitación
 * válida y compacta como guía; el mapa de notas es la referencia completa.
 */
export function findChordShape(inst: StringInstrument, highlight: Highlight): ChordShape | null {
  if (inst.fretless || inst.frets < 1 || highlight.rootChroma === null) return null;
  const root = highlight.rootChroma;
  const need = new Set(highlight.roles.map((r) => r.chroma));
  const strings = inst.strings;
  const n = strings.length;
  const SPAN = 3; // ventana de 4 trastes (incluido el de inicio)
  const maxStart = Math.min(inst.frets, 11);

  let best: ChordShape | null = null;
  let bestScore = -Infinity;

  const evaluate = (frets: (number | null)[]): void => {
    const sounding: { idx: number; fret: number; pitch: Pitch; chroma: number }[] = [];
    for (let s = 0; s < n; s++) {
      const f = frets[s];
      if (f === null || f === undefined) continue;
      sounding.push({ idx: s, fret: f, pitch: fretPitch(strings[s]!, f), chroma: fretChroma(strings[s]!, f) });
    }
    if (sounding.length < Math.min(n, 3)) return;
    const chromas = new Set(sounding.map((x) => x.chroma));
    if (!chromas.has(root)) return; // la fundamental debe sonar
    const covered = [...chromas].filter((c) => need.has(c)).length;
    if (covered < Math.min(need.size, 3)) return;

    const bass = sounding.reduce((a, b) => (toMidi(a.pitch) <= toMidi(b.pitch) ? a : b));
    const idxs = sounding.map((x) => x.idx);
    const lo = Math.min(...idxs);
    const hi = Math.max(...idxs);
    let internalMutes = 0;
    for (let s = lo; s <= hi; s++) if (frets[s] === null || frets[s] === undefined) internalMutes++;
    const fretted = sounding.filter((x) => x.fret > 0).map((x) => x.fret);
    const maxFret = fretted.length ? Math.max(...fretted) : 0;
    const minFret = fretted.length ? Math.min(...fretted) : 0;
    const span = maxFret - minFret;

    let score = covered * 100;
    score += sounding.length * 8; // preferimos que suenen más cuerdas…
    score += bass.chroma === root ? 45 : 0;
    score -= internalMutes * 22; // …pero mutear una cuerda interior penaliza mucho
    score -= span * 4;
    score -= minFret * 2; // y, a igualdad, la posición más baja
    score += chromas.size === need.size ? 12 : 0;

    if (score > bestScore) {
      bestScore = score;
      const ordered = [...sounding].sort((a, b) => toMidi(a.pitch) - toMidi(b.pitch));
      best = {
        frets: [...frets],
        // Si el traste más alto cabe en un diagrama de 4 filas, lo anclamos en
        // la cejuela (muestra cuerdas al aire); si no, es una forma "movible".
        baseFret: maxFret > 4 ? minFret : 1,
        pitches: ordered.map((x) => x.pitch),
        covered,
      };
    }
  };

  for (let w = 0; w <= maxStart; w++) {
    const cands: (number | null)[][] = strings.map((open) => {
      const list: (number | null)[] = [null]; // muteada
      if (need.has(chroma(open))) list.push(0); // al aire
      const from = Math.max(1, w);
      const to = Math.min(inst.frets, w + SPAN);
      for (let f = from; f <= to; f++) if (need.has(fretChroma(open, f))) list.push(f);
      return list;
    });
    const cur: (number | null)[] = new Array(n).fill(null);
    const rec = (s: number): void => {
      if (s === n) { evaluate(cur); return; }
      for (const f of cands[s]!) { cur[s] = f; rec(s + 1); }
      cur[s] = null;
    };
    rec(0);
  }
  return best;
}
