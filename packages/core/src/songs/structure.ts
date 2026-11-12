/**
 * De una lista de compases con acordes (la que sale de un vídeo) a lo que hace falta para
 * tocar la canción: la progresión que se repite, las partes de la canción y dónde poner la
 * cejilla para tocarla con formas fáciles.
 */
import { CHORD_TYPES, parseChordSymbol } from '../theory/chord.js';
import { chroma } from '../theory/note.js';
import type { SongbookSection } from './songbook.js';

export interface MainProgression {
  /** Compases del ciclo (cada uno, uno o dos acordes). */
  bars: string[];
  /** Veces que aparece. */
  count: number;
  /** Parte de la canción que cubre (0–1). */
  coverage: number;
}

const key = (bars: string[]) => bars.join(' | ');

interface Candidate extends MainProgression {
  score: number;
  /** Compases de la canción que explica. */
  covered: Set<number>;
}

/** Vueltas parecidas a `cand` sin solaparse, de izquierda a derecha. */
function occurrences(cand: string[], bars: string[], threshold = 0.74): { at: number[]; explained: number } {
  const len = cand.length;
  const at: number[] = [];
  let explained = 0;
  for (let j = 0; j + len <= bars.length; ) {
    const sim = similarity(cand, bars.slice(j, j + len));
    if (sim >= threshold) {
      at.push(j);
      explained += sim * len;
      j += len;
    } else j++;
  }
  return { at, explained };
}

function candidates(bars: string[]): Candidate[] {
  const out: Candidate[] = [];
  for (const len of [4, 8, 2, 3, 6]) {
    if (len * 2 > bars.length) continue;
    const seen = new Set<string>();
    for (let i = 0; i + len <= bars.length; i++) {
      const cand = bars.slice(i, i + len);
      const k = key(cand);
      if (seen.has(k)) continue;
      seen.add(k);
      if (new Set(cand.flatMap((b) => b.split(' '))).size < 2) continue;
      const { at, explained } = occurrences(cand, bars);
      if (at.length < 2) continue;
      const covered = new Set<number>();
      for (const j of at) for (let x = j; x < j + len; x++) covered.add(x);
      out.push({ bars: cand, count: at.length, coverage: Math.min(1, covered.size / bars.length), score: explained * (len === 4 ? 1.1 : len === 8 ? 1 : 0.95), covered });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

/** El ciclo empezando donde empieza su parte: la rotación que aparece (tal cual) antes en la canción. */
function startWhereSectionStarts(loop: string[], bars: string[]): string[] {
  // La rotación que más veces aparece tal cual; a igualdad, la que aparece antes.
  let best = loop;
  let most = 0;
  let first = Infinity;
  for (let r = 0; r < loop.length; r++) {
    const rot = [...loop.slice(r), ...loop.slice(0, r)];
    const { at } = occurrences(rot, bars, 0.99);
    if (at.length > most || (at.length === most && at.length > 0 && at[0]! < first)) {
      most = at.length;
      first = at[0] ?? Infinity;
      best = rot;
    }
  }
  return best;
}

/**
 * Las progresiones de la canción (estrofa, estribillo, puente…): los ciclos que más compases
 * explican, cada uno de una parte distinta. Una vuelta cuenta aunque cambie algún detalle (una
 * séptima, un compás de cuatro), porque el audio nunca sale perfecto.
 */
export function mainProgressions(bars: string[], max = 3): MainProgression[] {
  if (bars.length < 4) return bars.length ? [{ bars, count: 1, coverage: 1 }] : [];
  const picked: Candidate[] = [];
  const used = new Set<number>();
  for (const c of candidates(bars)) {
    if (picked.length >= max) break;
    const fresh = [...c.covered].filter((x) => !used.has(x)).length;
    // Tiene que explicar sobre todo compases que las anteriores no explican.
    if (fresh < c.covered.size * 0.6 || fresh < 4) continue;
    picked.push(c);
    for (const x of c.covered) used.add(x);
  }
  return picked.map((c) => {
    // Se muestra la versión que más se repite tal cual entre sus vueltas (no una variante suelta).
    const tally = new Map<string, number>();
    for (const j of occurrences(c.bars, bars).at) {
      const k = key(bars.slice(j, j + c.bars.length));
      tally.set(k, (tally.get(k) ?? 0) + 1);
    }
    let rep = key(c.bars);
    for (const [k, v] of tally) if (v > (tally.get(rep) ?? 0)) rep = k;
    return { bars: startWhereSectionStarts(rep.split(' | '), bars), count: c.count, coverage: c.coverage };
  });
}

/** La progresión que más se repite (la primera de `mainProgressions`). */
export function mainProgression(bars: string[]): MainProgression | null {
  return mainProgressions(bars, 1)[0] ?? null;
}
/** Acordes simplificados de un compás (se calculan una vez: la búsqueda de ciclos los pide miles de veces). */
const barSetCache = new Map<string, Set<string>>();
function barSet(bar: string): Set<string> {
  let s = barSetCache.get(bar);
  if (!s) {
    s = new Set(bar.split(' ').map(simplifyChord));
    if (barSetCache.size > 5000) barSetCache.clear();
    barSetCache.set(bar, s);
  }
  return s;
}

/** Parecido entre dos compases: acordes en común (0–1). */
function barSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  const sa = barSet(a);
  const sb = barSet(b);
  const common = [...sa].filter((c) => sb.has(c)).length;
  return common / new Set([...sa, ...sb]).size;
}

/** Parecido entre dos frases (0–1). */
function similarity(a: string[], b: string[]): number {
  const n = Math.max(a.length, b.length);
  let same = 0;
  for (let i = 0; i < n; i++) if (a[i] && b[i]) same += barSimilarity(a[i]!, b[i]!);
  return same / n;
}

/**
 * Un acorde reducido a lo esencial para tocarlo: tríada mayor o menor (o disminuida), sin
 * séptimas, novenas, suspensiones ni bajo cambiado. «Dm7» → «Dm», «D/F#» → «D»; las quintas («Bb5») se quedan.
 */
export function simplifyChord(symbol: string): string {
  const c = parseChordSymbol(symbol);
  if (!c) return symbol;
  // La raíz se escribe como venía (Db en La bemol, no C#).
  const root = c.root.letter + (c.root.accidental > 0 ? '#'.repeat(c.root.accidental) : 'b'.repeat(-c.root.accidental));
  const t = c.type;
  // Las quintas ya son lo más sencillo, y no tienen tercera que inventar.
  if (t === 'power') return `${root}5`;
  const quality = t === 'diminished' || t === 'diminished7' || t === 'halfDiminished7' ? 'dim' : t.startsWith('minor') ? 'm' : '';
  return root + quality;
}

/** Un compás simplificado («Dm7 Dm» → «Dm»). */
export function simplifyBar(bar: string): string {
  const out: string[] = [];
  for (const s of bar.split(' ').filter(Boolean).map(simplifyChord)) if (out[out.length - 1] !== s) out.push(s);
  return out.join(' ');
}

/**
 * Las partes de la canción: se corta en frases (del largo de la progresión principal, o de 4
 * compases), las frases parecidas reciben la misma letra y las seguidas iguales se agrupan.
 */
export function songSections(bars: string[], phrase = 4): SongbookSection[] {
  if (!bars.length) return [];
  const phrases: string[][] = [];
  for (let i = 0; i < bars.length; i += phrase) phrases.push(bars.slice(i, i + phrase));
  const labels: { letter: string; model: string[] }[] = [];
  const labelOf = (p: string[]) => {
    const found = labels.find((l) => similarity(l.model, p) >= 0.6);
    if (found) return found;
    const created = { letter: String.fromCharCode(65 + Math.min(labels.length, 25)), model: p };
    labels.push(created);
    return created;
  };
  const out: SongbookSection[] = [];
  let prev: string | null = null;
  for (const p of phrases) {
    const l = labelOf(p);
    const last = out[out.length - 1];
    if (last && prev === l.letter) last.repeat = (last.repeat ?? 1) + 1;
    else out.push({ name: `Parte ${l.letter}`, bars: l.model });
    prev = l.letter;
  }
  return out;
}

export interface PlayableSong {
  main: MainProgression | null;
  /** Las progresiones de cada parte (la principal primero). */
  loops: MainProgression[];
  /** Compases por frase (el largo de la progresión principal si es de 4 u 8; si no, 4). */
  phrase: number;
  sections: SongbookSection[];
  /** Acordes distintos, en orden de aparición. */
  chords: string[];
}

/** Todo lo que hace falta para tocar una canción a partir de sus compases. */
export function playableSong(bars: string[]): PlayableSong {
  const loops = mainProgressions(bars);
  const main = loops[0] ?? null;
  const phrase = main && (main.bars.length === 4 || main.bars.length === 8) ? main.bars.length : 4;
  const chords = [...new Set(bars.flatMap((b) => b.split(/\s+/).filter(Boolean)))];
  return { main, loops, phrase, sections: songSections(bars, phrase), chords };
}

/* ------------------------------------------------------------------ *
 *  Cejilla para la guitarra
 * ------------------------------------------------------------------ */

const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
/** Formas abiertas que cualquiera toca sin cejilla. */
const EASY = new Set([
  'C', 'A', 'G', 'E', 'D', 'Am', 'Em', 'Dm', 'E7', 'A7', 'D7', 'G7', 'C7', 'B7', 'Am7', 'Em7', 'Dm7',
  'Cmaj7', 'Fmaj7', 'Gmaj7', 'Amaj7', 'Dmaj7', 'Asus2', 'Asus4', 'Dsus2', 'Dsus4', 'Esus4', 'Csus2', 'Gsus4', 'A5', 'E5', 'D5', 'G5',
]);
/** La F con cejilla es la primera que se aprende: cuenta como medio fácil. */
const ALMOST = new Set(['F', 'Bm', 'F#m', 'Fm', 'Bb', 'B']);

/** Un acorde subido o bajado `semis` semitonos, con nombres de guitarrista (sostenidos y bemoles habituales). */
export function transposeSymbol(symbol: string, semis: number): string {
  const c = parseChordSymbol(symbol);
  if (!c) return symbol;
  const root = NAMES[(chroma(c.root) + semis + 120) % 12]!;
  const type = CHORD_TYPES[c.type]?.symbols[0] ?? '';
  const bass = c.bass ? `/${NAMES[(chroma(c.bass) + semis + 120) % 12]}` : '';
  return `${root}${type}${bass}`;
}

export interface CapoSuggestion {
  capo: number;
  /** Formas a tocar con esa cejilla (en el orden de los acordes recibidos). */
  shapes: string[];
  /** Parte de acordes con forma abierta (0–1). */
  easy: number;
}

/**
 * La cejilla con la que más acordes se tocan con formas abiertas (a igualdad, la más baja).
 * Los acordes repetidos pesan más (pasa la lista entera de la canción); solo se propone
 * cejilla si de verdad facilita la canción.
 */
export function suggestCapo(symbols: string[], maxCapo = 7): CapoSuggestion {
  const weight = new Map<string, number>();
  for (const s of symbols) weight.set(s, (weight.get(s) ?? 0) + 1);
  const distinct = [...weight.keys()];
  const total = symbols.length || 1;
  const evaluate = (capo: number) => {
    const shapes = distinct.map((s) => transposeSymbol(s, -capo).replace(/\/.*$/, ''));
    // La F es la cejilla que todos saben: casi fácil; Bm, F#m… cuestan más. Las quintas
    // (power chords) se tocan igual en cualquier traste: cuentan por la tríada.
    const ease = (s: string) => {
      const triad = s.endsWith('5') ? s.slice(0, -1) : s;
      return EASY.has(s) || EASY.has(triad) ? 1 : triad === 'F' ? 0.8 : ALMOST.has(triad) ? 0.5 : 0;
    };
    const score = shapes.reduce((sum, s, i) => sum + ease(s) * weight.get(distinct[i]!)!, 0) / total;
    return { capo, shapes, easy: shapes.filter((s) => ease(s) === 1).length / Math.max(1, shapes.length), score };
  };
  const open = evaluate(0);
  let best = open;
  for (let capo = 1; capo <= maxCapo; capo++) {
    const e = evaluate(capo);
    if (e.score - capo * 0.01 > best.score - best.capo * 0.01 + 1e-9) best = e;
  }
  // Una cejilla tiene que ganar algo claro (15 % de la canción más fácil).
  if (best.capo > 0 && best.score - open.score < 0.15) best = open;
  return { capo: best.capo, shapes: best.shapes, easy: best.easy };
}
