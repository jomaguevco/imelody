/**
 * Diccionario de digitaciones REALES de acordes (las que aparecen en los
 * cancioneros e internet), para guitarra y ukelele.
 *
 * El generador algorítmico de `instrument.ts` produce digitaciones válidas y
 * compactas, pero no necesariamente la "forma de libro". Aquí guardamos las
 * formas canónicas:
 *   - acordes abiertos (C, G, D, Em, A7, …) escritos a mano, y
 *   - plantillas de cejilla movibles (formas de E y de A) que se transportan
 *     a cualquier fundamental.
 *
 * `suggestChordShape` consulta primero este diccionario y, si no hay forma
 * conocida, recurre a la búsqueda algorítmica.
 */

import { type Pitch, toMidi } from './note.js';
import {
  type StringInstrument,
  type Highlight,
  type ChordShape,
  fretChroma,
  fretPitch,
  findChordShape,
} from './instrument.js';

/** Parsea una forma compacta "x32010" → [null,3,2,0,1,0]. */
function fr(s: string): (number | null)[] {
  return [...s].map((c) => (c === 'x' || c === 'X' ? null : Number(c)));
}

/* ------------------------------------------------------------------ *
 *  Guitarra (E A D G B E) — acordes abiertos canónicos
 * ------------------------------------------------------------------ */
const GUITAR_OPEN: Record<string, (number | null)[]> = {
  // Mayores
  '0:major': fr('x32010'),  // C
  '2:major': fr('xx0232'),  // D
  '4:major': fr('022100'),  // E
  '5:major': fr('133211'),  // F (cejilla)
  '7:major': fr('320003'),  // G
  '9:major': fr('x02220'),  // A
  '11:major': fr('x24442'), // B (cejilla forma A)
  // Menores
  '4:minor': fr('022000'),  // Em
  '9:minor': fr('x02210'),  // Am
  '2:minor': fr('xx0231'),  // Dm
  // Séptima dominante
  '0:dominant7': fr('x32310'), // C7
  '2:dominant7': fr('xx0212'), // D7
  '4:dominant7': fr('020100'), // E7
  '7:dominant7': fr('320001'), // G7
  '9:dominant7': fr('x02020'), // A7
  '11:dominant7': fr('x21202'), // B7
  // Menor séptima
  '4:minor7': fr('020000'), // Em7
  '9:minor7': fr('x02010'), // Am7
  '2:minor7': fr('xx0211'), // Dm7
  // Mayor séptima
  '0:major7': fr('x32000'), // Cmaj7
  '2:major7': fr('xx0222'), // Dmaj7
  '4:major7': fr('021100'), // Emaj7
  '5:major7': fr('xx3210'), // Fmaj7
  '7:major7': fr('320002'), // Gmaj7
  '9:major7': fr('x02120'), // Amaj7
  // Sexta
  '0:major6': fr('x32210'), // C6
  '7:major6': fr('320000'), // G6
  '9:major6': fr('x02222'), // A6
  // Suspendidos
  '2:sus4': fr('xx0233'), // Dsus4
  '4:sus4': fr('022200'), // Esus4
  '9:sus4': fr('x02230'), // Asus4
  '2:sus2': fr('xx0230'), // Dsus2
  '9:sus2': fr('x02200'), // Asus2
  '7:sus4': fr('330033'), // Gsus4
  // Power chords
  '4:power': fr('022xxx'), // E5
  '9:power': fr('x022xx'), // A5
  '7:power': fr('355xxx'), // G5
};

/* Plantillas de cejilla movibles (offset desde el traste del bajo R). */
type Tmpl = (R: number) => (number | null)[];
const E_SHAPE: Record<string, Tmpl> = {
  major: (R) => [R, R + 2, R + 2, R + 1, R, R],
  minor: (R) => [R, R + 2, R + 2, R, R, R],
  dominant7: (R) => [R, R + 2, R, R + 1, R, R],
  minor7: (R) => [R, R + 2, R, R, R, R],
  major7: (R) => [R, R + 2, R + 1, R + 1, R, R],
};
const A_SHAPE: Record<string, Tmpl> = {
  major: (R) => [null, R, R + 2, R + 2, R + 2, R],
  minor: (R) => [null, R, R + 2, R + 2, R + 1, R],
  dominant7: (R) => [null, R, R + 2, R, R + 2, R],
  minor7: (R) => [null, R, R + 2, R, R + 1, R],
  major7: (R) => [null, R, R + 2, R + 1, R + 2, R],
};

const E_OPEN_CHROMA = 4; // 6ª cuerda al aire (E)
const A_OPEN_CHROMA = 9; // 5ª cuerda al aire (A)

/** Cejilla movible para una fundamental/tipo: elige la posición más baja. */
function guitarBarre(rootChroma: number, type: string): (number | null)[] | null {
  const cands: { fret: number; frets: (number | null)[] }[] = [];
  const eF = (((rootChroma - E_OPEN_CHROMA) % 12) + 12) % 12;
  const aF = (((rootChroma - A_OPEN_CHROMA) % 12) + 12) % 12;
  if (E_SHAPE[type] && eF >= 1 && eF <= 11) cands.push({ fret: eF, frets: E_SHAPE[type]!(eF) });
  if (A_SHAPE[type] && aF >= 1 && aF <= 11) cands.push({ fret: aF, frets: A_SHAPE[type]!(aF) });
  if (!cands.length) return null;
  cands.sort((a, b) => a.fret - b.fret); // la posición más baja primero
  return cands[0]!.frets;
}

/* ------------------------------------------------------------------ *
 *  Ukelele (G C E A) — acordes abiertos canónicos
 * ------------------------------------------------------------------ */
const UKE_OPEN: Record<string, (number | null)[]> = {
  // Mayores
  '0:major': fr('0003'), '2:major': fr('2220'), '4:major': fr('4442'),
  '5:major': fr('2010'), '7:major': fr('0232'), '9:major': fr('2100'), '11:major': fr('4322'),
  // Menores
  '0:minor': fr('0333'), '2:minor': fr('2210'), '4:minor': fr('0432'),
  '5:minor': fr('1013'), '7:minor': fr('0231'), '9:minor': fr('2000'), '11:minor': fr('4222'),
  // Séptima dominante
  '0:dominant7': fr('0001'), '2:dominant7': fr('2223'), '4:dominant7': fr('1202'),
  '5:dominant7': fr('2313'), '7:dominant7': fr('0212'), '9:dominant7': fr('0100'), '11:dominant7': fr('2322'),
  // Menor séptima
  '0:minor7': fr('3333'), '2:minor7': fr('2213'), '4:minor7': fr('0202'),
  '7:minor7': fr('0211'), '9:minor7': fr('0000'),
  // Mayor séptima
  '0:major7': fr('0002'), '2:major7': fr('2224'), '7:major7': fr('0222'), '9:major7': fr('1100'),
  // Suspendidos
  '2:sus4': fr('0230'), '0:sus4': fr('0013'), '9:sus4': fr('2200'),
  '2:sus2': fr('2200'), '0:sus2': fr('0233'),
};

/** Cejilla movible de ukelele para mayor/menor (forma de A). */
const UKE_BARRE: Record<string, Tmpl> = {
  // referencia: A = 2100, Am = 2000, A7 = 0100 con bajo en la 1ª cuerda (G).
  major: (R) => [R + 2, R + 1, R, R],
  minor: (R) => [R + 2, R, R, R],
  dominant7: (R) => [R, R + 1, R, R],
};
function ukeBarre(rootChroma: number, type: string): (number | null)[] | null {
  // El bajo de la forma cae en la 1ª cuerda (G, chroma 7) más 2 trastes (A).
  const tmpl = UKE_BARRE[type];
  if (!tmpl) return null;
  const R = (((rootChroma - A_OPEN_CHROMA) % 12) + 12) % 12; // posición relativa a A
  if (R < 1 || R > 11) return null;
  return tmpl(R);
}

/* ------------------------------------------------------------------ *
 *  Búsqueda en el diccionario
 * ------------------------------------------------------------------ */
/** Devuelve la digitación canónica (array de trastes) o null si no la hay. */
export function libraryFrets(instId: string, rootChroma: number, type: string): (number | null)[] | null {
  const key = `${rootChroma}:${type}`;
  if (instId === 'guitar') return GUITAR_OPEN[key] ?? guitarBarre(rootChroma, type);
  if (instId === 'ukelele') return UKE_OPEN[key] ?? ukeBarre(rootChroma, type);
  return null;
}

/**
 * Todas las formas habituales de un acorde en guitarra: la abierta y las cejillas en las
 * posiciones de E y de A, también una octava más arriba.
 */
export function guitarShapesFor(rootChroma: number, type: string): (number | null)[][] {
  const out: (number | null)[][] = [];
  const open = GUITAR_OPEN[`${rootChroma}:${type}`];
  if (open) out.push(open);
  const eFret = (((rootChroma - E_OPEN_CHROMA) % 12) + 12) % 12;
  const aFret = (((rootChroma - A_OPEN_CHROMA) % 12) + 12) % 12;
  for (const [tmpl, fret] of [[E_SHAPE[type], eFret], [A_SHAPE[type], aFret]] as const) {
    if (!tmpl) continue;
    if (fret >= 1) out.push(tmpl(fret));
    if (fret + 12 <= 15) out.push(tmpl(fret + 12));
  }
  const seen = new Set<string>();
  return out.filter((f) => {
    const k = f.join(',');
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Alturas MIDI que suenan con una digitación de guitarra estándar. */
export function guitarFretsToMidi(frets: (number | null)[]): number[] {
  const open = [40, 45, 50, 55, 59, 64];
  return frets.flatMap((f, s) => (f === null || f === undefined ? [] : [open[s]! + f]));
}

/**
 * Ordena las formas de un acorde por su parecido con lo que sonó. Es una estimación: la
 * misma nota existe en varias cuerdas, y notas iguales no distinguen dos posiciones.
 */
export function rankGuitarShapes(rootChroma: number, type: string, played: number[]): (number | null)[][] {
  const shapes = guitarShapesFor(rootChroma, type);
  if (played.length === 0) return shapes;
  const score = (frets: (number | null)[]) => {
    const midis = guitarFretsToMidi(frets);
    const set = new Set(midis);
    let total = 0;
    // Oír una nota que esta forma no puede dar la descarta casi por completo: es la
    // diferencia entre un Am abierto y el del traste 5, que añade un A4 arriba.
    for (const m of played) total += set.has(m) ? 1 : -2;
    if (midis.length && played[0] === Math.min(...midis)) total += 2;
    return total;
  };
  return shapes
    .map((frets, i) => ({ frets, s: score(frets), i }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.frets);
}

/** Construye un ChordShape a partir de trastes, para dibujarlo. */
export function shapeFromFrets(inst: StringInstrument, frets: (number | null)[], highlight: Highlight): ChordShape | null {
  return buildShape(inst, frets, highlight);
}

/** Construye un ChordShape completo a partir de un array de trastes. */
function buildShape(inst: StringInstrument, frets: (number | null)[], highlight: Highlight): ChordShape | null {
  if (frets.length !== inst.strings.length) return null;
  const need = new Set(highlight.roles.map((r) => r.chroma));
  const sounding: { pitch: Pitch; chroma: number }[] = [];
  for (let s = 0; s < inst.strings.length; s++) {
    const f = frets[s];
    if (f === null || f === undefined) continue;
    sounding.push({ pitch: fretPitch(inst.strings[s]!, f), chroma: fretChroma(inst.strings[s]!, f) });
  }
  if (!sounding.length) return null;
  const chromas = new Set(sounding.map((x) => x.chroma));
  const covered = [...chromas].filter((c) => need.has(c)).length;
  const fretted = frets.filter((f): f is number => f !== null && f !== undefined && f > 0);
  const maxFret = fretted.length ? Math.max(...fretted) : 0;
  const minFret = fretted.length ? Math.min(...fretted) : 0;
  const ordered = [...sounding].sort((a, b) => toMidi(a.pitch) - toMidi(b.pitch));
  return {
    frets: [...frets],
    baseFret: maxFret > 4 ? minFret : 1,
    pitches: ordered.map((x) => x.pitch),
    covered,
  };
}

/**
 * Sugiere la digitación de un acorde: primero la forma canónica del
 * diccionario; si no existe para este instrumento/acorde, la búsqueda
 * algorítmica compacta.
 */
export function suggestChordShape(
  inst: StringInstrument,
  rootChroma: number | null,
  type: string,
  highlight: Highlight,
): ChordShape | null {
  if (!inst.strummable || inst.fretless) return null;
  if (rootChroma !== null) {
    const frets = libraryFrets(inst.id, rootChroma, type);
    if (frets) {
      const shape = buildShape(inst, frets, highlight);
      if (shape && shape.covered >= Math.min(highlight.roles.length, 3)) return shape;
    }
  }
  return findChordShape(inst, highlight);
}
