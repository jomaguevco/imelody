/**
 * Tablaturas para instrumentos de cuerda: afinaciones, digitación automática de cualquier
 * sucesión de notas o acordes, y tablatura en texto (exportar y leer las de internet).
 */

/** Una afinación. Las cuerdas van de la que se dibuja abajo en la tablatura a la de arriba. */
export interface Tuning {
  id: string;
  label: string;
  instrument: 'guitar' | 'bass' | 'ukulele' | 'charango' | 'violin' | 'mandolin';
  /** MIDI de cada cuerda al aire. */
  strings: number[];
  /** Nombre corto de cada cuerda para la tablatura. */
  names: string[];
  /** Trastes (o posiciones, en el violín). */
  frets: number;
  /** Sin trastes: los números son semitonos sobre la cuerda al aire. */
  fretless?: boolean;
}

export const TUNINGS: Tuning[] = [
  { id: 'guitar', label: 'Guitarra · estándar (EADGBE)', instrument: 'guitar', strings: [40, 45, 50, 55, 59, 64], names: ['E', 'A', 'D', 'G', 'B', 'e'], frets: 19 },
  { id: 'guitar-dropd', label: 'Guitarra · Drop D (DADGBE)', instrument: 'guitar', strings: [38, 45, 50, 55, 59, 64], names: ['D', 'A', 'D', 'G', 'B', 'e'], frets: 19 },
  { id: 'guitar-half', label: 'Guitarra · medio tono abajo (Eb)', instrument: 'guitar', strings: [39, 44, 49, 54, 58, 63], names: ['Eb', 'Ab', 'Db', 'Gb', 'Bb', 'eb'], frets: 19 },
  { id: 'guitar-dadgad', label: 'Guitarra · DADGAD', instrument: 'guitar', strings: [38, 45, 50, 55, 57, 62], names: ['D', 'A', 'D', 'G', 'A', 'd'], frets: 19 },
  { id: 'guitar-openg', label: 'Guitarra · Sol abierto (DGDGBD)', instrument: 'guitar', strings: [38, 43, 50, 55, 59, 62], names: ['D', 'G', 'D', 'G', 'B', 'd'], frets: 19 },
  { id: 'guitar-opend', label: 'Guitarra · Re abierto (DADF#AD)', instrument: 'guitar', strings: [38, 45, 50, 54, 57, 62], names: ['D', 'A', 'D', 'F#', 'A', 'd'], frets: 19 },
  { id: 'bass', label: 'Bajo · 4 cuerdas (EADG)', instrument: 'bass', strings: [28, 33, 38, 43], names: ['E', 'A', 'D', 'G'], frets: 20 },
  { id: 'bass5', label: 'Bajo · 5 cuerdas (BEADG)', instrument: 'bass', strings: [23, 28, 33, 38, 43], names: ['B', 'E', 'A', 'D', 'G'], frets: 20 },
  { id: 'bass-dropd', label: 'Bajo · Drop D (DADG)', instrument: 'bass', strings: [26, 33, 38, 43], names: ['D', 'A', 'D', 'G'], frets: 20 },
  { id: 'ukulele', label: 'Ukelele · GCEA (Sol agudo)', instrument: 'ukulele', strings: [67, 60, 64, 69], names: ['G', 'C', 'E', 'A'], frets: 15 },
  { id: 'ukulele-lowg', label: 'Ukelele · GCEA (Sol grave)', instrument: 'ukulele', strings: [55, 60, 64, 69], names: ['G', 'C', 'E', 'A'], frets: 15 },
  { id: 'ukulele-baritone', label: 'Ukelele barítono · DGBE', instrument: 'ukulele', strings: [50, 55, 59, 64], names: ['D', 'G', 'B', 'E'], frets: 15 },
  { id: 'charango', label: 'Charango · GCEAE', instrument: 'charango', strings: [67, 72, 76, 69, 76], names: ['G', 'C', 'E', 'A', 'e'], frets: 12 },
  { id: 'violin', label: 'Violín · GDAE (semitonos sobre la cuerda)', instrument: 'violin', strings: [55, 62, 69, 76], names: ['G', 'D', 'A', 'E'], frets: 12, fretless: true },
  { id: 'mandolin', label: 'Mandolina · GDAE', instrument: 'mandolin', strings: [55, 62, 69, 76], names: ['G', 'D', 'A', 'E'], frets: 17 },
];

export const tuningById = (id: string): Tuning => TUNINGS.find((t) => t.id === id) ?? TUNINGS[0]!;

/** Algo que tocar: una o varias notas a la vez. */
export interface TabEvent {
  /** En negras desde el principio. */
  start: number;
  duration: number;
  midis: number[];
  /**
   * Dónde está la mano (la forma del acorde que suena): las notas que caen en esas cuerdas
   * se tocan ahí. Así un arpegio sale de la forma del acorde, como lo toca un guitarrista.
   */
  hint?: { string: number; midi: number }[];
  /** Las notas con `hint` van EXACTAMENTE en esa cuerda (una TAB leída de un vídeo: no se reinterpreta). */
  exact?: boolean;
}

export interface TabPosition {
  /** Índice de cuerda en `Tuning.strings`. */
  string: number;
  /** Traste sobre la cejilla (0 = al aire o la cejilla). */
  fret: number;
  midi: number;
}

export interface TabColumn extends TabEvent {
  positions: TabPosition[];
  /** Notas que no caben en el instrumento con esta afinación y cejilla. */
  missing: number[];
}

export interface TabOptions {
  /** Traste de la cejilla (capo). */
  capo?: number;
  /** Lo más alto que se quiere subir por el mástil (sobre la cejilla). */
  maxFret?: number;
  /** Apertura máxima de la mano en un acorde, en trastes. */
  maxSpan?: number;
}

interface Candidate {
  positions: TabPosition[];
  missing: number[];
  /** Posición de la mano (traste medio de lo pisado), o null si todo es al aire. */
  hand: number | null;
  cost: number;
}

/** Posiciones posibles de una nota. */
function placesFor(midi: number, tuning: Tuning, capo: number, maxFret: number): TabPosition[] {
  const out: TabPosition[] = [];
  tuning.strings.forEach((open, string) => {
    const fret = midi - open - capo;
    if (fret >= 0 && fret <= maxFret) out.push({ string, fret, midi });
  });
  return out;
}

/** Digitaciones de un acorde: una cuerda por nota y que quepa en la mano. */
function candidatesFor(event: TabEvent, tuning: Tuning, capo: number, maxFret: number, maxSpan: number): Candidate[] {
  const notes = [...new Set(event.midis)].sort((a, b) => a - b);
  const places = notes.map((m) => {
    const all = placesFor(m, tuning, capo, maxFret);
    if (!event.exact) return all;
    // Una cuerda impuesta (la TAB del vídeo) se respeta aunque pase del traste 15: hasta el último del mástil.
    const fixed = placesFor(m, tuning, capo, tuning.frets - capo).filter((p) => (event.hint ?? []).some((h) => h.midi === m && h.string === p.string));
    return fixed.length ? fixed : all;
  });
  const hint = new Set((event.hint ?? []).map((h) => `${h.string}:${h.midi}`));
  const out: Candidate[] = [];
  const chosen: TabPosition[] = [];
  const missing: number[] = [];
  const used = new Set<number>();
  const walk = (k: number) => {
    if (out.length > 400) return;
    if (k === notes.length) {
      const fretted = chosen.filter((p) => p.fret > 0).map((p) => p.fret);
      const span = fretted.length ? Math.max(...fretted) - Math.min(...fretted) : 0;
      if (span > maxSpan) return;
      // Cuatro dedos: las notas en el traste más bajo pueden ir con cejilla (un dedo para todas).
      const lowest = fretted.length ? Math.min(...fretted) : 0;
      const atLowest = fretted.filter((f) => f === lowest).length;
      const fingers = fretted.length - (atLowest > 1 ? atLowest - 1 : 0);
      if (fingers > 4) return;
      const hand = fretted.length ? fretted.reduce((a, b) => a + b, 0) / fretted.length : null;
      // Un acorde con cuerdas sin tocar en medio no se puede rasguear (habría que apagarlas).
      const strings = chosen.map((p) => p.string);
      const gaps = chosen.length >= 3 ? Math.max(...strings) - Math.min(...strings) + 1 - chosen.length : 0;
      const hinted = hint.size ? chosen.filter((p) => hint.has(`${p.string}:${p.midi}`)).length : 0;
      // Más arriba del mástil y más abierta la mano cuesta más; las cuerdas al aire ayudan un poco,
      // y lo que cae en la forma de la mano, mucho.
      const cost =
        fretted.reduce((s, f) => s + f * 0.12, 0) +
        span * 0.6 +
        gaps * 0.8 +
        missing.length * 50 +
        chosen.filter((p) => p.fret === 0).length * -0.15 -
        hinted * 0.9;
      out.push({ positions: [...chosen], missing: [...missing], hand, cost });
      return;
    }
    const options = places[k]!.filter((p) => !used.has(p.string));
    if (!options.length) {
      missing.push(notes[k]!);
      walk(k + 1);
      missing.pop();
      return;
    }
    for (const p of options) {
      used.add(p.string);
      chosen.push(p);
      walk(k + 1);
      chosen.pop();
      used.delete(p.string);
    }
  };
  walk(0);
  return out.sort((a, b) => a.cost - b.cost).slice(0, 24);
}

/**
 * Digitación de una sucesión de notas y acordes: entre todas las posiciones posibles elige la
 * secuencia que menos mueve la mano (programación dinámica), como haría un guitarrista.
 */
export function fingerTab(events: TabEvent[], tuning: Tuning, options: TabOptions = {}): TabColumn[] {
  const capo = options.capo ?? 0;
  const maxFret = Math.min(options.maxFret ?? 15, tuning.frets - capo);
  const maxSpan = options.maxSpan ?? (tuning.instrument === 'bass' ? 5 : 4);
  const layers = events.map((e) => candidatesFor(e, tuning, capo, maxFret, maxSpan));
  // Viterbi: coste acumulado, de dónde viene y dónde está la mano (una cuerda al aire no la mueve:
  // sigue donde estaba para la nota siguiente).
  const totals: number[][] = [];
  const back: number[][] = [];
  const hands: (number | null)[][] = [];
  layers.forEach((layer, i) => {
    totals[i] = [];
    back[i] = [];
    hands[i] = [];
    // Saltar deprisa cuesta más: a semicorcheas, el doble que con tiempo de sobra.
    const gap = i > 0 ? Math.max(0, events[i]!.start - events[i - 1]!.start) : 1;
    const hurry = 1 + 0.25 / Math.max(0.125, gap);
    layer.forEach((c, j) => {
      if (i === 0 || !layers[i - 1]!.length) {
        totals[i]![j] = c.cost + (c.hand ?? 0) * 0.05;
        back[i]![j] = -1;
        hands[i]![j] = c.hand;
        return;
      }
      let best = Infinity;
      let from = 0;
      layers[i - 1]!.forEach((_, k) => {
        const prevHand = hands[i - 1]![k]!;
        // Saltar con la mano cuesta; ir y venir de cuerdas al aire, casi nada.
        const move = c.hand !== null && prevHand !== null ? Math.abs(c.hand - prevHand) : 0;
        const t = totals[i - 1]![k]! + c.cost + move * 0.8 * hurry;
        if (t < best) {
          best = t;
          from = k;
        }
      });
      totals[i]![j] = best;
      back[i]![j] = from;
      hands[i]![j] = c.hand ?? hands[i - 1]![from]!;
    });
  });
  const result: TabColumn[] = events.map((e) => ({ ...e, positions: [], missing: [...e.midis] }));
  let j = -1;
  for (let i = layers.length - 1; i >= 0; i--) {
    if (!layers[i]!.length) {
      j = -1;
      continue;
    }
    if (j < 0) {
      let best = Infinity;
      totals[i]!.forEach((t, k) => {
        if (t < best) {
          best = t;
          j = k;
        }
      });
    }
    const c = layers[i]![j]!;
    result[i] = { ...events[i]!, positions: c.positions, missing: c.missing };
    j = back[i]![j]!;
  }
  return result;
}

/**
 * La octava más cómoda para tocar algo en un instrumento: la que deja menos notas fuera y
 * menos trastes altos. Una partitura de piano o violín suele quedar alta para una guitarra.
 */
export function bestOctaveShift(events: TabEvent[], tuning: Tuning, options: TabOptions = {}): number {
  if (!events.length) return 0;
  let best = 0;
  let bestCost = Infinity;
  for (const shift of [0, -12, 12, -24, 24]) {
    const cols = fingerTab(events.map((e) => ({ ...e, midis: e.midis.map((m) => m + shift) })), tuning, options);
    const missing = cols.reduce((s, c) => s + c.missing.length, 0);
    const frets = cols.flatMap((c) => c.positions.map((p) => p.fret));
    const avg = frets.length ? frets.reduce((a, b) => a + b, 0) / frets.length : 99;
    // Solo compensa cambiar de octava si quedan trastes incómodos (más allá del 5.º de media),
    // y cuanto más se aleja de lo escrito, peor.
    const cost = missing * 10 + Math.max(0, avg - 5) + (Math.abs(shift) / 12) * 1.5;
    if (cost < bestCost - 0.5) {
      bestCost = cost;
      best = shift;
    }
  }
  return best;
}

/* ------------------------------------------------------------------ *
 *  Tablatura en texto
 * ------------------------------------------------------------------ */

/**
 * Tablatura en texto, como las de internet: una línea por cuerda (la aguda arriba), compases
 * separados por "|" y la separación entre números según la duración.
 */
export function tabToText(columns: TabColumn[], tuning: Tuning, options: { beatsPerMeasure?: number; measuresPerLine?: number; capo?: number; title?: string } = {}): string {
  const beatsPerMeasure = options.beatsPerMeasure ?? 4;
  const perLine = options.measuresPerLine ?? 4;
  const n = tuning.strings.length;
  const width = Math.max(...tuning.names.map((s) => s.length));
  const measures = new Map<number, TabColumn[]>();
  for (const c of columns) {
    const m = Math.floor(c.start / beatsPerMeasure + 1e-6);
    measures.set(m, [...(measures.get(m) ?? []), c]);
  }
  const count = columns.length ? Math.floor((columns[columns.length - 1]!.start) / beatsPerMeasure + 1e-6) + 1 : 0;
  // Dos caracteres por corchea: suficiente para leer el ritmo a ojo. Cada nota ocupa al menos sus
  // cifras y un guion: un 10 y un 0 seguidos no pueden leerse como 100 ni como 1 y 00.
  const CHARS_PER_BEAT = 4;
  const renderMeasure = (m: number): string[] => {
    const lines: string[][] = Array.from({ length: n }, () => ['-']);
    const cs = (measures.get(m) ?? []).slice().sort((a, b) => a.start - b.start);
    if (!cs.length) return lines.map(() => '-'.repeat(beatsPerMeasure * CHARS_PER_BEAT + 1));
    const origin = m * beatsPerMeasure;
    const lead = Math.round((cs[0]!.start - origin) * CHARS_PER_BEAT);
    for (const l of lines) l.push('-'.repeat(Math.max(0, lead)));
    cs.forEach((c, i) => {
      const next = cs[i + 1] ? cs[i + 1]!.start - origin : beatsPerMeasure;
      const span = Math.max(0, next - (c.start - origin));
      const digits = Math.max(1, ...c.positions.map((p) => String(p.fret).length));
      const w = Math.max(digits + 1, Math.round(span * CHARS_PER_BEAT));
      for (let row = 0; row < n; row++) {
        const p = c.positions.find((q) => q.string === n - 1 - row);
        lines[row]!.push((p ? String(p.fret) : '').padEnd(w, '-'));
      }
    });
    return lines.map((l) => l.join(''));
  };
  const out: string[] = [];
  if (options.title) out.push(options.title);
  out.push(`${tuning.label}${options.capo ? ` · cejilla en el traste ${options.capo}` : ''}`, '');
  for (let start = 0; start < count; start += perLine) {
    const blocks = Array.from({ length: Math.min(perLine, count - start) }, (_, k) => renderMeasure(start + k));
    for (let row = 0; row < n; row++) {
      const name = tuning.names[n - 1 - row]!.padEnd(width);
      out.push(`${name}|${blocks.map((b) => b[row]).join('|')}|`);
    }
    out.push('');
  }
  return out.join('\n');
}

export interface ParsedTab {
  tuning: Tuning;
  columns: TabColumn[];
  /** Compases encontrados. */
  measures: number;
}

/**
 * Lee una tablatura en texto (las de internet): bloques de líneas con guiones y números, una por
 * cuerda. Las tablaturas no indican el ritmo: cada nota cae donde está dentro de su compás.
 * Los símbolos de técnica (h, p, /, \, b, ~, x) se ignoran.
 */
export function parseTabText(text: string, preferred?: Tuning): ParsedTab {
  const lines = text.replace(/\r/g, '').split('\n');
  const isTabLine = (l: string) => {
    const body = l.replace(/^\s*[A-Ga-g][#b]?\s*[|:]?/, '');
    const dashes = (body.match(/-/g) ?? []).length;
    return dashes >= 4 && dashes / Math.max(1, body.trim().length) > 0.4;
  };
  const blocks: string[][] = [];
  let current: string[] = [];
  for (const l of lines) {
    if (isTabLine(l)) current.push(l);
    else if (current.length) {
      blocks.push(current);
      current = [];
    }
  }
  if (current.length) blocks.push(current);
  if (!blocks.length) throw new Error('No encontré una tablatura: deben ser líneas con guiones y números, una por cuerda.');
  const strings = blocks[0]!.length;
  const tuning =
    preferred && preferred.strings.length === strings
      ? preferred
      : TUNINGS.find((t) => t.strings.length === strings && t.id === (strings === 4 ? 'bass' : strings === 5 ? 'charango' : 'guitar')) ??
        TUNINGS.find((t) => t.strings.length === strings) ??
        TUNINGS[0]!;

  const columns: TabColumn[] = [];
  let measureIndex = 0;
  for (const block of blocks) {
    if (block.length !== strings) continue;
    // Quita el nombre de la cuerda del principio.
    const bodies = block.map((l) => l.replace(/^\s*[A-Ga-g][#b]?\s*/, ''));
    const length = Math.max(...bodies.map((b) => b.length));
    // Compases: posiciones de "|" en la primera línea.
    const bars = [...bodies[0]!].map((ch, i) => (ch === '|' ? i : -1)).filter((i) => i >= 0);
    if (!bars.length || bars[0]! > 1) bars.unshift(-1);
    if (bars[bars.length - 1]! < length - 1) bars.push(length);
    for (let b = 0; b + 1 < bars.length; b++) {
      const from = bars[b]! + 1;
      const to = bars[b + 1]!;
      if (to - from < 2) continue;
      const hits = new Map<number, TabPosition[]>();
      bodies.forEach((body, row) => {
        const string = strings - 1 - row;
        let i = from;
        while (i < to) {
          if (/\d/.test(body[i] ?? '')) {
            let j = i;
            while (j < to && /\d/.test(body[j]!)) j++;
            const fret = Number(body.slice(i, j));
            const at = i;
            hits.set(at, [...(hits.get(at) ?? []), { string, fret, midi: tuning.strings[string]! + fret }]);
            i = j;
          } else i++;
        }
      });
      const keys = [...hits.keys()].sort((a, c) => a - c);
      keys.forEach((at, k) => {
        const start = measureIndex * 4 + ((at - from) / (to - from)) * 4;
        const next = k + 1 < keys.length ? measureIndex * 4 + ((keys[k + 1]! - from) / (to - from)) * 4 : (measureIndex + 1) * 4;
        const positions = hits.get(at)!;
        columns.push({ start, duration: Math.max(0.25, next - start), midis: positions.map((p) => p.midi), positions, missing: [] });
      });
      measureIndex += 1;
    }
  }
  if (!columns.length) throw new Error('La tablatura no tiene notas.');
  return { tuning, columns, measures: measureIndex };
}
