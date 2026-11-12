/**
 * @imelody/notation — Render de notación musical con VexFlow.
 *
 * Dibuja escalas, acordes y melodías en un pentagrama dentro de un elemento
 * del DOM. Pensado para el navegador (requiere DOM/SVG).
 */

import {
  Renderer,
  Stave,
  StaveNote,
  Accidental,
  Formatter,
  Voice,
  Dot,
  BarNote,
  Beam,
  Fraction,
  type Tickable,
} from 'vexflow';
import {
  type Pitch,
  type Note,
  type Melody,
  ACCIDENTAL_ASCII,
} from '@imelody/core';

export interface RenderOptions {
  width?: number;
  height?: number;
  clef?: 'treble' | 'bass' | 'alto' | 'tenor';
  /** Compás como [numerador, denominador], p. ej. [4, 4]. */
  timeSignature?: [number, number];
}

/** Convierte una altura a la clave que entiende VexFlow ("c#/4"). */
function pitchToVexKey(p: Pitch): string {
  const acc = ACCIDENTAL_ASCII[p.accidental] ?? '';
  return `${p.letter.toLowerCase()}${acc}/${p.octave}`;
}

function accidentalToken(n: Note): string | null {
  return n.accidental === 0 ? null : (ACCIDENTAL_ASCII[n.accidental] ?? null);
}

function clearContainer(el: HTMLElement): void {
  el.innerHTML = '';
}

/**
 * Renderiza una lista de alturas como negras en un pentagrama.
 * Útil para mostrar escalas o un arpegio.
 */
export function renderPitches(
  container: HTMLElement,
  pitches: Pitch[],
  options: RenderOptions = {},
): void {
  clearContainer(container);
  const width = options.width ?? Math.max(300, pitches.length * 60 + 80);
  const height = options.height ?? 160;

  const renderer = new Renderer(container as HTMLDivElement, Renderer.Backends.SVG);
  renderer.resize(width, height);
  const context = renderer.getContext();

  const stave = new Stave(10, 20, width - 30);
  stave.addClef(options.clef ?? 'treble');
  if (options.timeSignature) {
    stave.addTimeSignature(`${options.timeSignature[0]}/${options.timeSignature[1]}`);
  }
  stave.setContext(context).draw();

  if (pitches.length === 0) return;

  const notes = pitches.map((p) => {
    const note = new StaveNote({
      keys: [pitchToVexKey(p)],
      duration: 'q',
      clef: options.clef ?? 'treble',
    });
    const acc = accidentalToken(p);
    if (acc) note.addModifier(new Accidental(acc), 0);
    return note;
  });

  Formatter.FormatAndDraw(context, stave, notes);
}

/** Renderiza un acorde como un único bloque (todas las notas a la vez). */
export function renderChordStack(
  container: HTMLElement,
  pitches: Pitch[],
  options: RenderOptions = {},
): void {
  clearContainer(container);
  const width = options.width ?? 220;
  const height = options.height ?? 160;

  const renderer = new Renderer(container as HTMLDivElement, Renderer.Backends.SVG);
  renderer.resize(width, height);
  const context = renderer.getContext();
  const stave = new Stave(10, 20, width - 30);
  stave.addClef(options.clef ?? 'treble').setContext(context).draw();

  if (pitches.length === 0) return;

  const chord = new StaveNote({
    keys: pitches.map(pitchToVexKey),
    duration: 'w',
    clef: options.clef ?? 'treble',
  });
  pitches.forEach((p, i) => {
    const acc = accidentalToken(p);
    if (acc) chord.addModifier(new Accidental(acc), i);
  });

  Formatter.FormatAndDraw(context, stave, [chord]);
}

const DURATION_MAP: { beats: number; code: string }[] = [
  { beats: 4, code: 'w' },
  { beats: 2, code: 'h' },
  { beats: 1.5, code: 'qd' },
  { beats: 1, code: 'q' },
  { beats: 0.5, code: '8' },
  { beats: 0.25, code: '16' },
];


const DOTTED_MAP: { beats: number; code: string }[] = [
  { beats: 3, code: 'hd' },
  { beats: 0.75, code: '8d' },
];

/** Descompone una duración en figuras (de mayor a menor), para silencios y notas largas. */
function splitBeats(beats: number): string[] {
  const out: string[] = [];
  let left = beats;
  for (const d of DURATION_MAP) {
    while (left >= d.beats - 0.01) {
      out.push(d.code);
      left -= d.beats;
    }
  }
  return out;
}

function makeNote(code: string, keys: string[], clef: string, rest: boolean): StaveNote {
  const dotted = code.endsWith('d');
  const note = new StaveNote({
    keys,
    duration: (dotted ? code.slice(0, -1) : code) + (rest ? 'r' : ''),
    clef,
  });
  if (dotted) Dot.buildAndAttach([note], { all: true });
  return note;
}

/**
 * Convierte una melodía en figuras de VexFlow con silencios en los huecos, líneas
 * divisorias entre compases y corcheas unidas por barras dentro de cada pulso.
 * `noteIndex[i]` es la figura que corresponde a la nota i de la melodía.
 */
function buildMelodyTickables(melody: Melody, clef: string, highlightIndex?: number) {
  const bpb = melody.beatsPerBar;
  const tickables: Tickable[] = [];
  const notesOnly: StaveNote[] = [];
  const noteIndex: StaveNote[] = [];
  let cursor = 0;
  let nextBar = bpb;
  const restKey = clef === 'bass' ? 'd/3' : 'b/4';
  const pushRest = (beats: number) => {
    // Los silencios no cruzan la barra de compás.
    while (beats > 0.01) {
      if (cursor >= nextBar - 0.01) {
        tickables.push(new BarNote());
        nextBar += bpb;
      }
      const chunk = Math.min(beats, nextBar - cursor);
      for (const code of splitBeats(chunk)) {
        const r = makeNote(code, [restKey], clef, true);
        tickables.push(r);
        notesOnly.push(r);
      }
      cursor += chunk;
      beats -= chunk;
    }
  };
  const sorted = melody.notes.map((n, i) => ({ n, i })).sort((a, b) => a.n.start - b.n.start);
  const FIGURES = [...DURATION_MAP, ...DOTTED_MAP].sort((x, y) => y.beats - x.beats);
  sorted.forEach(({ n, i }, k) => {
    if (n.start < cursor - 0.01) return; // nota superpuesta a la anterior: no cabe en una sola voz
    if (n.start > cursor + 0.01) pushRest(n.start - cursor);
    while (cursor >= nextBar - 0.01) {
      tickables.push(new BarNote());
      nextBar += bpb;
    }
    // La figura no pasa de la siguiente nota ni de la barra de compás: así cada compás suma lo justo.
    const nextStart = sorted[k + 1]?.n.start ?? Infinity;
    const room = Math.min(n.duration, nextStart - cursor, nextBar - cursor);
    const exact = FIGURES.find((d) => d.beats <= room + 0.01) ?? DURATION_MAP[DURATION_MAP.length - 1]!;
    const code = exact.code;
    const note = makeNote(code, [pitchToVexKey(n.pitch)], clef, false);
    const acc = accidentalToken(n.pitch);
    if (acc) note.addModifier(new Accidental(acc), 0);
    if (highlightIndex === i) note.setStyle({ fillStyle: '#f472b6', strokeStyle: '#f472b6' });
    tickables.push(note);
    notesOnly.push(note);
    noteIndex[i] = note;
    cursor += exact.beats;
  });
  const total = Math.max(melody.bars * bpb, Math.ceil(cursor / bpb) * bpb);
  if (cursor < total - 0.01) pushRest(total - cursor);
  let beams: Beam[] = [];
  try {
    beams = Beam.generateBeams(notesOnly, { groups: [new Fraction(1, 4)] } as never);
  } catch {
    beams = [];
  }
  return { tickables, noteIndex, beams, totalBeats: total };
}

function beatsToDuration(beats: number): string {
  const found = DURATION_MAP.find((d) => Math.abs(d.beats - beats) < 0.01);
  return found?.code ?? 'q';
}

/**
 * Renderiza una melodía. Reparte las notas en compases según `beatsPerBar`.
 * Implementación de un solo pentagrama continuo (sin saltos de línea).
 */
export function renderMelody(
  container: HTMLElement,
  melody: Melody,
  options: RenderOptions = {},
): void {
  clearContainer(container);
  if (melody.notes.length === 0) return;

  const beatsPerBar = melody.beatsPerBar;
  const clef = options.clef ?? 'treble';
  const built = buildMelodyTickables(melody, clef);
  const width = options.width ?? Math.max(400, built.tickables.length * 42 + 120);
  const height = options.height ?? 180;

  const renderer = new Renderer(container as HTMLDivElement, Renderer.Backends.SVG);
  renderer.resize(width, height);
  const context = renderer.getContext();

  const stave = new Stave(10, 30, width - 30);
  stave.addClef(clef);
  stave.addTimeSignature(`${beatsPerBar}/4`);
  stave.setContext(context).draw();

  const voice = new Voice({ num_beats: built.totalBeats, beat_value: 4 });
  voice.setStrict(false);
  voice.addTickables(built.tickables);
  new Formatter().joinVoices([voice]).format([voice], width - 100);
  voice.draw(context, stave);
  built.beams.forEach((b) => b.setContext(context).draw());
}

/** Geometría devuelta por `renderScore`, para cursor de reproducción y edición. */
export interface ScoreLayout {
  width: number;
  height: number;
  /** X donde empiezan las notas (tras clave y compás). */
  staveStartX: number;
  /** X donde terminan las notas. */
  staveEndX: number;
  /** Y de la línea superior del pentagrama (en clave de sol, la nota F5). */
  topLineY: number;
  /** Distancia vertical entre líneas adyacentes (medio paso diatónico × 2). */
  lineSpacing: number;
  /** X absoluta de cada nota, en orden. */
  noteXs: number[];
}

export interface ScoreOptions extends RenderOptions {
  /** Índice de la nota a resaltar (p. ej. la que suena ahora). */
  highlightIndex?: number;
}

/**
 * Render de partitura para el editor: como `renderMelody`, pero devuelve la
 * geometría (posición de cada nota y métrica del pentagrama) para dibujar un
 * cursor de reproducción y traducir clics a alturas. Dibuja siempre el
 * pentagrama, aunque la melodía esté vacía, para poder empezar a escribir.
 */
export function renderScore(
  container: HTMLElement,
  melody: Melody,
  options: ScoreOptions = {},
): ScoreLayout {
  clearContainer(container);
  const beatsPerBar = melody.beatsPerBar;
  const totalBeats = Math.max(beatsPerBar, melody.bars * beatsPerBar);
  const width = options.width ?? Math.max(540, melody.notes.length * 52 + 40 * melody.bars + 150);
  const height = options.height ?? 210;

  const renderer = new Renderer(container as HTMLDivElement, Renderer.Backends.SVG);
  renderer.resize(width, height);
  const context = renderer.getContext();

  const stave = new Stave(10, 46, width - 30);
  stave.addClef(options.clef ?? 'treble');
  stave.addTimeSignature(`${beatsPerBar}/4`);
  stave.setContext(context).draw();

  const layout: ScoreLayout = {
    width,
    height,
    staveStartX: stave.getNoteStartX(),
    staveEndX: stave.getNoteEndX(),
    topLineY: stave.getYForLine(0),
    lineSpacing: stave.getYForLine(1) - stave.getYForLine(0),
    noteXs: [],
  };

  if (melody.notes.length === 0) return layout;

  const built = buildMelodyTickables(melody, options.clef ?? 'treble', options.highlightIndex);
  const voice = new Voice({ num_beats: Math.max(totalBeats, built.totalBeats), beat_value: 4 });
  voice.setStrict(false);
  voice.addTickables(built.tickables);
  new Formatter().joinVoices([voice]).format([voice], width - 100);
  voice.draw(context, stave);
  built.beams.forEach((b) => b.setContext(context).draw());

  layout.noteXs = melody.notes.map((_, i) => built.noteIndex[i]?.getAbsoluteX() ?? 0);
  return layout;
}
