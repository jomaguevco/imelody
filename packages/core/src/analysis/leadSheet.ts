/**
 * Partitura de la melodía de una canción grabada (la voz), con los acordes encima: lo que en
 * música popular se llama *lead sheet*. Sirve para tocar la canción con cualquier instrumento.
 *
 *  1. `vocalLine`: la transcripción de la red (Basic Pitch) trae armónicos, octavas falsas y
 *     notas pisadas; se reduce a una sola línea, la más continua (Viterbi cada 20 ms).
 *  2. `leadSheet`: la línea pasa a la rejilla de compases del vídeo, en tres niveles de
 *     dificultad, con silencios y ligaduras donde una nota cruza la barra o el cambio de acorde.
 *  3. `leadSheetXml`: MusicXML (armadura, compás, tempo, cifrado de acordes) para dibujarla.
 */
import { parseChordSymbol } from '../theory/chord.js';
import { keyScale, keySignature, type Key } from '../theory/key.js';
import { chroma, type Note } from '../theory/note.js';
import { spellPitchClass } from './listen.js';
import { beatClock } from './songExport.js';

/** Una nota de la melodía: [inicio s, fin s, midi]. */
export type LineNote = [number, number, number];

const STEP = 0.02;

/**
 * La melodía como una sola línea a partir de notas transcritas ([inicio, fin, midi, intensidad]).
 * En cada instante suena como mucho una nota: la que mejor continúa la línea. Saltar de octava
 * cuesta mucho (casi siempre es un armónico), cambiar poco cuesta poco y callar cuesta algo.
 */
export function vocalLine(notes: [number, number, number, number][], options: { minLength?: number } = {}): LineNote[] {
  const minLength = options.minLength ?? 0.1;
  const usable = notes.filter((n) => n[1] - n[0] >= 0.06).sort((a, b) => a[0] - b[0]);
  if (!usable.length) return [];
  const end = Math.max(...usable.map((n) => n[1]));
  const frames = Math.ceil(end / STEP) + 1;
  // Candidatos en cada instante: índices de las notas que suenan.
  const active: number[][] = Array.from({ length: frames }, () => []);
  usable.forEach((n, i) => {
    for (let f = Math.floor(n[0] / STEP); f < Math.min(frames, Math.ceil(n[1] / STEP)); f++) active[f]!.push(i);
  });
  // Viterbi: estado = nota que suena (o -1, silencio).
  const REST = -1;
  let prevStates: number[] = [REST];
  let prevCost: number[] = [0];
  const backs: { states: number[]; from: number[] }[] = [];
  const jump = (a: number, b: number) => {
    if (a === REST || b === REST) return a === b ? 0 : 0.15;
    if (a === b) return 0;
    const d = Math.abs(usable[a]![2] - usable[b]![2]);
    return 0.05 + (d % 12 === 0 && d > 0 ? 1.5 : d > 7 ? 0.08 * d : 0.02 * d);
  };
  for (let f = 0; f < frames; f++) {
    const states = [REST, ...active[f]!];
    const cost: number[] = [];
    const from: number[] = [];
    for (const s of states) {
      // Lo que suena y no se elige cuesta según su fuerza; el silencio, según lo que deja sin cantar.
      const strongest = active[f]!.reduce((m, i) => Math.max(m, usable[i]![3]), 0);
      const emit = s === REST ? strongest * 0.6 : (strongest - usable[s]![3]) * 0.6;
      let best = Infinity;
      let arg = 0;
      prevStates.forEach((p, k) => {
        const c = prevCost[k]! + jump(p, s);
        if (c < best) {
          best = c;
          arg = k;
        }
      });
      cost.push(best + emit);
      from.push(arg);
    }
    backs.push({ states, from });
    prevStates = states;
    prevCost = cost;
  }
  let k = prevCost.indexOf(Math.min(...prevCost));
  const path = new Array<number>(frames);
  for (let f = frames - 1; f >= 0; f--) {
    path[f] = backs[f]!.states[k]!;
    k = backs[f]!.from[k]!;
  }
  // De vuelta a notas: tramos seguidos de la misma nota transcrita.
  const out: LineNote[] = [];
  for (let f = 0; f < frames; ) {
    const s = path[f]!;
    let e = f + 1;
    while (e < frames && path[e] === s) e++;
    if (s !== REST) {
      const n = usable[s]!;
      const start = Math.max(n[0], f * STEP);
      const stop = Math.min(n[1], e * STEP);
      if (stop - start >= minLength) out.push([start, stop, n[2]]);
    }
    f = e;
  }
  return out;
}

export type SheetLevel = 'facil' | 'medio' | 'completo';

export const SHEET_LEVEL_LABEL: Record<SheetLevel, string> = {
  facil: 'Fácil',
  medio: 'Media',
  completo: 'Completa',
};

/** Una figura del compás: nota (midi) o silencio (null), en negras. */
export interface SheetEvent {
  beat: number;
  length: number;
  midi: number | null;
  /** Ligada con la siguiente (la nota sigue sonando). */
  tie?: boolean;
}

export interface SheetMeasure {
  events: SheetEvent[];
  /** Acordes del compás: dónde empiezan (en negras desde el comienzo del compás). */
  chords: { beat: number; symbol: string }[];
}

export interface LeadSheet {
  measures: SheetMeasure[];
  beatsPerBar: number;
  /** Octavas que se ha movido la melodía para leerla en su clave (una voz grave se escribe una octava arriba). */
  octaveShift: number;
  /** Clave: sol (voz, guitarra, violín, piano) o fa (bajo). */
  clef: 'G' | 'F';
}

/** Figuras que se escriben sin ligadura (en negras), de mayor a menor. */
const FIGURES = [4, 3, 2, 1.5, 1, 0.75, 0.5, 0.25];

/**
 * Parte una duración en figuras legibles: cada figura empieza en un sitio en el que se puede
 * leer (una blanca, en la parte fuerte del tiempo; una negra, en el tiempo) y no cruza la
 * mitad del compás si no empieza en ella.
 */
export function figures(beat: number, length: number, beatsPerBar: number, rest = false): number[] {
  const out: number[] = [];
  let at = beat;
  let left = length;
  const half = beatsPerBar % 2 === 0 ? beatsPerBar / 2 : beatsPerBar;
  while (left > 1e-6) {
    const fit = FIGURES.find((v) => {
      if (v > left + 1e-6) return false;
      if (v > beatsPerBar) return false;
      const dotted = v === 3 || v === 1.5 || v === 0.75;
      // Los silencios no llevan puntillo: corchea y silencio de negra se leen mejor que 𝄿. 𝄿.
      if (rest && dotted) return false;
      // Cada figura empieza donde se lee: blanca en la parte fuerte, negra en el tiempo, corchea en
      // la mitad del tiempo; la negra con puntillo, en la mitad de un tiempo; la corchea con
      // puntillo, en el tiempo o justo después (nunca en su mitad).
      // La negra de una nota puede ir a contratiempo (corchea-negra-corchea, la síncopa de siempre) en
      // vez de dos corcheas ligadas; los silencios de negra, solo en el tiempo.
      const grid = v === 4 ? beatsPerBar : v === 3 || v === 2 ? half : v === 1.5 ? 0.5 : v === 1 ? (rest ? 1 : 0.5) : v === 0.75 ? 0.25 : v;
      if (Math.abs(at / grid - Math.round(at / grid)) > 1e-6) return false;
      if (v === 0.75 && Math.abs((at % 1) - 0.5) < 1e-6) return false;
      // No cruzar la mitad del compás salvo si se empieza en el comienzo del compás.
      const crossesHalf = at < half - 1e-6 && at + v > half + 1e-6 && Math.abs(at) > 1e-6;
      return !crossesHalf;
    }) ?? 0.25;
    out.push(fit);
    at += fit;
    left -= fit;
  }
  return out;
}

/**
 * La melodía en compases, lista para escribir. Niveles:
 *  - completa: semicorcheas, tal cual se cantó;
 *  - media: corcheas, sin adornos más cortos que una corchea;
 *  - fácil: negras y corcheas, las notas repetidas se juntan en una más larga y los adornos fuera.
 */
export function leadSheet(
  line: LineNote[],
  bars: { start: number; end: number; bar: string }[],
  options: { level?: SheetLevel; beatsPerBar?: number; chordSymbol?: (s: string) => string; key?: Key | null; clef?: 'G' | 'F' } = {},
): LeadSheet {
  const clef = options.clef ?? 'G';
  const level = options.level ?? 'medio';
  const beatsPerBar = options.beatsPerBar ?? 4;
  const grid = level === 'completo' ? 0.25 : 0.5;
  const minLen = level === 'completo' ? 0.25 : level === 'medio' ? 0.5 : 0.5;
  const clock = beatClock(bars, beatsPerBar);
  const total = bars.length * beatsPerBar;
  const q = (b: number) => Math.round(b / grid) * grid;

  // 1. A la rejilla: inicio y final redondeados; si dos caen juntas, gana la más larga.
  let notes = line
    .map(([s, e, m]) => ({ start: q(clock(s)), end: q(clock(e)), midi: m, real: clock(e) - clock(s) }))
    .filter((n) => n.start >= 0 && n.start < total);
  for (const n of notes) if (n.end - n.start < grid) n.end = n.start + grid;
  notes.sort((a, b) => a.start - b.start || b.real - a.real);
  notes = notes.filter((n, i) => i === 0 || n.start > notes[i - 1]!.start + 1e-6);
  // Adornos fuera: lo que dura menos que el mínimo del nivel (y en fácil, menos de una negra si
  // está entre dos notas largas), se lo queda la nota anterior.
  if (level !== 'completo') notes = notes.filter((n) => n.real >= minLen * 0.75 || n.start % 1 === 0);
  if (level === 'facil') {
    const merged: typeof notes = [];
    for (const n of notes) {
      const last = merged[merged.length - 1];
      // Notas repetidas seguidas (sílabas en la misma altura) o pegadas: una sola, más larga.
      if (last && last.midi === n.midi && n.start - last.end <= grid + 1e-6) last.end = Math.max(last.end, n.end);
      else merged.push({ ...n });
    }
    notes = merged;
  }
  // Cada nota dura hasta la siguiente como mucho; y dentro de una frase, hasta la siguiente: al
  // cantar, las sílabas se enlazan, y un hueco corto escrito como silencio solo ensucia la lectura.
  // Los silencios de verdad (entre frases) se quedan.
  const legato = level === 'facil' ? 1.5 : level === 'medio' ? 1 : 0.5;
  for (let i = 0; i < notes.length; i++) {
    const next = notes[i + 1];
    if (next && notes[i]!.end > next.start) notes[i]!.end = next.start;
    if (next && next.start - notes[i]!.end <= legato + 1e-6) notes[i]!.end = next.start;
    notes[i]!.end = Math.min(notes[i]!.end, total);
  }

  // Fácil y media: una nota fuera de la tonalidad que tampoco es del acorde casi siempre es un error
  // de la transcripción (el vibrato la deja a un semitono); se corrige a la nota de la escala más
  // cercana, hacia la nota anterior. La completa se queda tal cual se transcribió.
  if (level !== 'completo' && options.key) {
    const scale = new Set(keyScale(options.key).notes.map((n) => chroma(n)));
    const barOfBeat = (b: number) => bars[Math.min(bars.length - 1, Math.max(0, Math.floor(b / beatsPerBar)))]!;
    const tonesAt = (b: number) => {
      const out = new Set<number>();
      for (const sym of barOfBeat(b).bar.split(' ')) {
        const c = parseChordSymbol(sym);
        if (c) for (const n of c.notes) out.add(chroma(n));
      }
      return out;
    };
    notes.forEach((n, i) => {
      const pc = ((n.midi % 12) + 12) % 12;
      if (scale.has(pc) || tonesAt(n.start).has(pc)) return;
      const prev = notes[i - 1]?.midi ?? n.midi;
      const options2 = [n.midi - 1, n.midi + 1].filter((m) => scale.has(((m % 12) + 12) % 12));
      if (options2.length) n.midi = options2.sort((a, b) => Math.abs(a - prev) - Math.abs(b - prev))[0]!;
    });
  }

  // 2. Octava para la clave: el centro de la melodía, en sol entre Mi 4 y Re 5; en fa, entre Sol 2 y
  // Sol 3 (el bajo se escribe una octava más alto de lo que suena, como es costumbre).
  const sorted = notes.map((n) => n.midi).sort((a, b) => a - b);
  const [lowC, highC] = clef === 'F' ? [43, 55] : [64, 74];
  const median = sorted[Math.floor(sorted.length / 2)] ?? (lowC + highC) / 2;
  // En el bajo, una nota suelta muy por encima de la línea es casi siempre un armónico que la red
  // tomó por la nota: se baja de octava hasta quedar cerca del resto.
  if (clef === 'F') for (const n of notes) while (n.midi - median > 17) n.midi -= 12;
  let octaveShift = 0;
  while (median + octaveShift * 12 < lowC) octaveShift++;
  while (median + octaveShift * 12 > highC) octaveShift--;

  // 3. Compases: acordes, y la melodía partida en la barra y en el cambio de acorde.
  const map = options.chordSymbol ?? ((s: string) => s);
  // El acorde se escribe donde cambia (como en un cancionero), no en cada compás.
  let lastChord = '';
  const measures: SheetMeasure[] = bars.map((b, i) => {
    const syms = b.bar.split(' ').filter(Boolean).map(map);
    const all = syms.length > 1 && syms[1] !== syms[0] ? [{ beat: 0, symbol: syms[0]! }, { beat: beatsPerBar / 2, symbol: syms[1]! }] : syms.length ? [{ beat: 0, symbol: syms[0]! }] : [];
    const chords = all.filter((c) => {
      const changed = c.symbol !== lastChord;
      lastChord = c.symbol;
      return changed;
    });
    const from = i * beatsPerBar;
    const to = from + beatsPerBar;
    const cuts = new Set<number>([0, beatsPerBar, ...chords.map((c) => c.beat)]);
    const spans: { beat: number; length: number; midi: number | null; tie: boolean }[] = [];
    let at = 0;
    const push = (len: number, midi: number | null, tieToNext: boolean) => {
      // Partir en los cortes (cambio de acorde) y luego en figuras legibles.
      let s = at;
      const e = at + len;
      const marks = [...cuts].filter((c) => c > s + 1e-6 && c < e - 1e-6).sort((x, y) => x - y);
      for (const m of [...marks, e]) {
        const figs = figures(s, m - s, beatsPerBar, midi === null);
        let b = s;
        figs.forEach((f, k) => {
          const last = m === e && k === figs.length - 1;
          spans.push({ beat: b, length: f, midi, tie: midi !== null && (!last || tieToNext) });
          b += f;
        });
        s = m;
      }
      at = e;
    };
    for (const n of notes) {
      if (n.end <= from + 1e-6 || n.start >= to - 1e-6) continue;
      const s = Math.max(n.start, from) - from;
      const e = Math.min(n.end, to) - from;
      if (s > at + 1e-6) push(s - at, null, false);
      if (e - s > 1e-6) push(e - s, n.midi + octaveShift * 12, n.end > to + 1e-6);
    }
    if (at < beatsPerBar - 1e-6) push(beatsPerBar - at, null, false);
    return { events: spans.map((sp) => ({ beat: sp.beat, length: sp.length, midi: sp.midi, ...(sp.tie ? { tie: true } : {}) })), chords };
  });
  return { measures, beatsPerBar, octaveShift, clef };
}

/* ------------------------------------------------------------------ *
 *  MusicXML
 * ------------------------------------------------------------------ */

export const XML_DIVISIONS = 4; // semicorcheas por negra
const DIVISIONS = XML_DIVISIONS;
/** Figura de MusicXML (y si lleva puntillo) de cada duración en semicorcheas. */
export const XML_TYPE: Record<number, [string, boolean]> = {
  16: ['whole', false],
  12: ['half', true],
  8: ['half', false],
  6: ['quarter', true],
  4: ['quarter', false],
  3: ['eighth', true],
  2: ['eighth', false],
  1: ['16th', false],
};
const TYPE = XML_TYPE;
export const XML_KIND: Record<string, string> = { major: 'major', minor: 'minor', power: 'power', dim: 'diminished', aug: 'augmented', '7': 'dominant', maj7: 'major-seventh', m7: 'minor-seventh', sus2: 'suspended-second', sus4: 'suspended-fourth' };

const KIND = XML_KIND;
export const xmlEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const esc = xmlEscape;

/**
 * Cómo se escriben las notas en una tonalidad: su armadura y la ortografía de cada altura (la de la
 * escala; fuera de ella, sostenidos con armadura de sostenidos y bemoles con la de bemoles).
 */
export function keySpeller(key: Key | null): { fifths: number; signature: Map<string, number>; spell: (pc: number) => Note; octaveOf: (midi: number, n: Note) => number } {
  const fifths = key ? keySignature(key) : 0;
  const SHARPS = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
  const signature = new Map<string, number>();
  if (fifths > 0) SHARPS.slice(0, fifths).forEach((l) => signature.set(l, 1));
  if (fifths < 0) SHARPS.slice().reverse().slice(0, -fifths).forEach((l) => signature.set(l, -1));
  const scaleNotes = key ? keyScale(key).notes : [];
  const spell = (pc: number): Note => {
    const inScale = scaleNotes.find((x) => chroma(x) === pc);
    if (inScale) return inScale;
    const n = spellPitchClass(pc, key ?? undefined);
    if (n.accidental === 0) return n;
    const sharp = spellPitchClass(pc);
    const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
    const asSharp: Note = sharp.accidental < 0 ? { letter: LETTERS[(LETTERS.indexOf(sharp.letter) + 6) % 7]! as Note['letter'], accidental: 1 } : sharp;
    const asFlat: Note = sharp.accidental < 0 ? sharp : { letter: LETTERS[(LETTERS.indexOf(sharp.letter) + 1) % 7]! as Note['letter'], accidental: -1 };
    return fifths >= 0 ? asSharp : asFlat;
  };
  const octaveOf = (midi: number, n: Note) => Math.floor(midi / 12) - 1 + (n.letter === 'C' && n.accidental < 0 ? 1 : n.letter === 'B' && n.accidental > 0 ? -1 : 0);
  return { fifths, signature, spell, octaveOf };
}

/** La partitura en MusicXML (una parte, clave de sol, cifrado americano encima). */
export function leadSheetXml(sheet: LeadSheet, options: { title: string; key: Key | null; tempo?: number | null; partName?: string }): string {
  const { key } = options;
  const fifths = key ? keySignature(key) : 0;
  // Alteraciones de la armadura, por letra.
  const SHARPS = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
  const signature = new Map<string, number>();
  if (fifths > 0) SHARPS.slice(0, fifths).forEach((l) => signature.set(l, 1));
  if (fifths < 0) SHARPS.slice().reverse().slice(0, -fifths).forEach((l) => signature.set(l, -1));
  // Ortografía: la de la escala; fuera de ella, sostenidos en tonalidades de sostenidos y bemoles en
  // las de bemoles (Re♯ en Re mayor, no Mi♭).
  const scaleNotes = key ? keyScale(key).notes : [];
  const spell = (pc: number): Note => {
    const inScale = scaleNotes.find((x) => chroma(x) === pc);
    if (inScale) return inScale;
    const n = spellPitchClass(pc, key ?? undefined);
    if (n.accidental === 0) return n;
    const sharp = spellPitchClass(pc);
    // spellPitchClass sin tonalidad da la última opción (bemol); el sostenido es la anterior letra.
    const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
    const asSharp: Note = sharp.accidental < 0 ? { letter: LETTERS[(LETTERS.indexOf(sharp.letter) + 6) % 7]! as Note['letter'], accidental: 1 } : sharp;
    const asFlat: Note = sharp.accidental < 0 ? sharp : { letter: LETTERS[(LETTERS.indexOf(sharp.letter) + 1) % 7]! as Note['letter'], accidental: -1 };
    return fifths >= 0 ? asSharp : asFlat;
  };
  const out: string[] = [];
  out.push('<?xml version="1.0" encoding="UTF-8"?>');
  out.push('<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">');
  out.push('<score-partwise version="4.0">');
  out.push(`<work><work-title>${esc(options.title)}</work-title></work>`);
  out.push(`<part-list><score-part id="P1"><part-name>${esc(options.partName ?? 'Voz')}</part-name></score-part></part-list>`);
  out.push('<part id="P1">');
  sheet.measures.forEach((m, mi) => {
    out.push(`<measure number="${mi + 1}">`);
    if (mi === 0) {
      out.push(`<attributes><divisions>${DIVISIONS}</divisions><key><fifths>${fifths}</fifths>${key ? `<mode>${key.mode}</mode>` : ''}</key>`);
      out.push(`<time><beats>${sheet.beatsPerBar}</beats><beat-type>4</beat-type></time><clef><sign>${sheet.clef === 'F' ? 'F' : 'G'}</sign><line>${sheet.clef === 'F' ? 4 : 2}</line></clef></attributes>`);
      if (options.tempo) out.push(`<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${Math.round(options.tempo)}</per-minute></metronome></direction-type><sound tempo="${Math.round(options.tempo)}"/></direction>`);
    }
    // Alteraciones que ya se han escrito en este compás (por letra y octava).
    const shown = new Map<string, number>();
    let tiedFrom: number | null = null;
    for (const e of m.events) {
      for (const c of m.chords) {
        if (Math.abs(c.beat - e.beat) > 1e-6) continue;
        const ch = parseChordSymbol(c.symbol);
        if (!ch) continue;
        const alter = ch.root.accidental ? `<root-alter>${ch.root.accidental}</root-alter>` : '';
        out.push(`<harmony print-frame="no"><root><root-step>${ch.root.letter}</root-step>${alter}</root><kind text="${esc(c.symbol.replace(/^[A-G][#b]?/, ''))}">${KIND[ch.type] ?? 'major'}</kind></harmony>`);
      }
      const dur = Math.round(e.length * DIVISIONS);
      const [type, dot] = TYPE[dur] ?? ['16th', false];
      if (e.midi === null) {
        out.push(`<note><rest/><duration>${dur}</duration><type>${type}</type>${dot ? '<dot/>' : ''}</note>`);
        tiedFrom = null;
        continue;
      }
      const n = spell(e.midi % 12);
      const octave = Math.floor(e.midi / 12) - 1 + (n.letter === 'C' && n.accidental < 0 ? 1 : n.letter === 'B' && n.accidental > 0 ? -1 : 0);
      const where = `${n.letter}${octave}`;
      const expected = shown.has(where) ? shown.get(where)! : (signature.get(n.letter) ?? 0);
      // Una nota ligada desde la anterior no repite la alteración.
      const continuing = tiedFrom === e.midi;
      const accidental = !continuing && expected !== n.accidental ? (n.accidental === 0 ? 'natural' : n.accidental > 0 ? (n.accidental > 1 ? 'double-sharp' : 'sharp') : n.accidental < -1 ? 'flat-flat' : 'flat') : null;
      shown.set(where, n.accidental);
      const alter = n.accidental ? `<alter>${n.accidental}</alter>` : '';
      const ties = `${continuing ? '<tie type="stop"/>' : ''}${e.tie ? '<tie type="start"/>' : ''}`;
      const notations = continuing || e.tie ? `<notations>${continuing ? '<tied type="stop"/>' : ''}${e.tie ? '<tied type="start"/>' : ''}</notations>` : '';
      out.push(`<note><pitch><step>${n.letter}</step>${alter}<octave>${octave}</octave></pitch><duration>${dur}</duration>${ties}<type>${type}</type>${dot ? '<dot/>' : ''}${accidental ? `<accidental>${accidental}</accidental>` : ''}${notations}</note>`);
      tiedFrom = e.tie ? e.midi : null;
    }
    out.push('</measure>');
  });
  out.push('</part></score-partwise>');
  return out.join('\n');
}
