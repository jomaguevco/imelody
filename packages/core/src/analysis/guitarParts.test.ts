import { describe, expect, it } from 'vitest';
import { guitarPassages, guitarTabEvents, guitarVoicing, hitsFromNotes, type GuitarHit } from './guitarParts.js';

// 8 compases de 2 s: 4 rasgueando Am, 2 punteando Am nota a nota, 2 con un solo fuera del acorde.
const bars = Array.from({ length: 8 }, (_, i) => ({ start: i * 2, end: (i + 1) * 2, bar: i < 6 ? 'Am' : 'C' }));
const hits: GuitarHit[] = [];
for (let b = 0; b < 4; b++) for (let k = 0; k < 8; k++) hits.push({ time: b * 2 + k * 0.25, midis: [45, 52, 57, 60, 64], sounding: 5 });
const arp = [45, 52, 57, 60, 64, 60, 57, 52];
for (let b = 4; b < 6; b++) arp.forEach((m, k) => hits.push({ time: b * 2 + k * 0.25, midis: [m], sounding: 2 }));
const solo = [74, 76, 77, 79, 81, 79, 77, 74, 71, 69, 67, 66];
for (let b = 6; b < 8; b++) solo.slice(0, 6).forEach((m, k) => hits.push({ time: b * 2 + k * 0.33, midis: [m + (b - 6)], sounding: 1 }));

describe('qué hace la guitarra', () => {
  it('separa rasgueo, arpegio y solo', () => {
    const { passages } = guitarPassages(hits, bars);
    expect(passages.map((p) => [p.kind, p.fromBar, p.toBar])).toEqual([
      ['acordes', 0, 4],
      ['arpegio', 4, 6],
      ['notas', 6, 8],
    ]);
  });

  it('en el rasgueo escribe la forma del acorde; en el solo, sus notas', () => {
    const { barKinds } = guitarPassages(hits, bars);
    const events = guitarTabEvents(hits, bars, barKinds, 4);
    expect(events[0]!.midis).toEqual(guitarVoicing('Am'));
    const soloEvents = guitarTabEvents(hits, bars, barKinds, 4, { fromBar: 6, toBar: 8 });
    expect(soloEvents[0]!.midis).toEqual([74]);
    expect(soloEvents[0]!.start).toBe(0);
  });

  it('las formas de guitarra son las de siempre', () => {
    expect(guitarVoicing('C')).toEqual([48, 52, 55, 60, 64]); // x32010
    expect(guitarVoicing('Em')).toEqual([40, 47, 52, 55, 59, 64]); // 022000
  });

  it('agrupa en golpes las notas transcritas que empiezan a la vez', () => {
    const hs = hitsFromNotes([[1.0, 1.5, 52, 0.8], [1.01, 1.5, 45, 0.8], [1.02, 1.5, 57, 0.7], [1.5, 1.8, 64, 0.6]]);
    expect(hs.map((h) => h.midis)).toEqual([[45, 52, 57], [64]]);
    expect(hs[0]!.sounding).toBe(3);
  });
});
/* ---------------- Dos guitarras en la misma pista ---------------- */
import { separateGuitars, splitGuitarLayers } from './guitarParts.js';

type Note = [number, number, number, number];
const PROG = ['Am', 'C', 'G', 'F'];
const SHAPES: Record<string, number[]> = { Am: [45, 52, 57, 60, 64], C: [48, 52, 55, 60, 64], G: [43, 47, 50, 55, 59], F: [41, 48, 53, 57, 60] };
const sixteenBars = Array.from({ length: 16 }, (_, i) => ({ start: i * 2, end: (i + 1) * 2, bar: PROG[i % 4]! }));

/** Acompañamiento: rasgueo (corcheas) o arpegio dejando sonar las cuerdas. */
function rhythm(style: 'strum' | 'arpeggio', from = 0, to = 16): Note[] {
  const out: Note[] = [];
  for (let b = from; b < to; b++) {
    const shape = SHAPES[PROG[b % 4]!]!;
    for (let k = 0; k < 8; k++) {
      const t = b * 2 + k * 0.25;
      if (style === 'strum') shape.forEach((m, j) => out.push([t + j * 0.008, t + 0.24, m, 0.6]));
      else out.push([t, t + 0.6, shape[[0, 2, 3, 4, 3, 2, 1, 2][k]!]!, 0.5]);
    }
  }
  return out;
}

/** Solista: una línea por grados encima del acompañamiento, a contratiempo y con notas fuera del acorde. */
function leadLine(from = 0, to = 16, seed = 3): Note[] {
  let s = seed;
  const rand = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const scale = [69, 71, 72, 74, 76, 77, 79, 81];
  const out: Note[] = [];
  let idx = 3;
  for (let b = from; b < to; b++) {
    for (const off of [0.125, 0.625, 0.875, 1.375, 1.625]) {
      idx = Math.max(0, Math.min(scale.length - 1, idx + [-1, 1, 1, -2, 2][Math.floor(rand() * 5)]!));
      const t = b * 2 + off;
      out.push([t, t + 0.2, scale[idx]!, 0.7]);
    }
  }
  return out;
}

/** Qué parte de la solista acaba en la solista (y del acompañamiento, en el acompañamiento). */
function accuracy(sep: { main: GuitarHit[]; lead: GuitarHit[] }, lead: Note[]) {
  const leadTimes = new Set(lead.map((n) => n[0].toFixed(3)));
  const leadOk = sep.lead.filter((h) => leadTimes.has(h.time.toFixed(3))).length / lead.length;
  const mainOk = sep.main.filter((h) => !leadTimes.has(h.time.toFixed(3))).length / Math.max(1, sep.main.length);
  return { leadOk, mainOk };
}

describe('dos guitarras en la misma pista', () => {
  it('saca la solista por encima de un rasgueo', () => {
    const lead = leadLine();
    const sep = separateGuitars([...rhythm('strum'), ...lead], sixteenBars);
    const { leadOk, mainOk } = accuracy(sep, lead);
    expect(leadOk).toBeGreaterThan(0.9);
    expect(mainOk).toBeGreaterThan(0.95);
  });

  it('también sobre un arpegio, donde el método anterior no veía ninguna', () => {
    const lead = leadLine();
    const notes = [...rhythm('arpeggio'), ...lead];
    const before = splitGuitarLayers(hitsFromNotes(notes), sixteenBars);
    expect(before.lead).toHaveLength(0);
    const sep = separateGuitars(notes, sixteenBars);
    const { leadOk, mainOk } = accuracy(sep, lead);
    expect(leadOk).toBeGreaterThan(0.8);
    expect(mainOk).toBeGreaterThan(0.9);
    expect(sep.barRole.every((r) => r === 'dos')).toBe(true);
  });

  it('una guitarra sola arpegiando no se parte en dos', () => {
    const sep = separateGuitars(rhythm('arpeggio'), sixteenBars);
    expect(sep.lead).toHaveLength(0);
    expect(sep.barRole.every((r) => r === 'una')).toBe(true);
  });

  it('la solista solo donde suena: entra a mitad de canción', () => {
    const lead = leadLine(8, 16);
    const sep = separateGuitars([...rhythm('strum'), ...lead], sixteenBars);
    expect(sep.barRole.slice(0, 8).every((r) => r === 'una')).toBe(true);
    expect(sep.barRole.slice(8).every((r) => r === 'dos')).toBe(true);
  });

  it('encuentra el solo: sin voz, la guitarra al frente y punteando', () => {
    // Estrofas cantadas con rasgueo (0–11) y un solo sin voz y más fuerte (12–15).
    const lead = leadLine(12, 16).map(([a, b, m, v]): Note => [a, b, m + 5, v]);
    const notes = [...rhythm('strum', 0, 12), ...lead];
    const vocals = sixteenBars.map((_, i) => (i < 12 ? 0.3 : 0.01));
    const guitarLevel = sixteenBars.map((_, i) => (i < 12 ? 0.2 : 0.35));
    const sep = separateGuitars(notes, sixteenBars, { vocals, guitarLevel });
    expect(sep.solos).toEqual([{ fromBar: 12, toBar: 16, start: 24, end: 32, kind: 'final' }]);
    expect(sep.lead.length).toBe(lead.length);
  });
});

/* ---------------- Tablaturas que se pueden tocar ---------------- */
import { fingerTab, tuningById } from '../tab/tab.js';

describe('tablatura tocable', () => {
  const twoBars = [{ start: 0, end: 2, bar: 'C' }, { start: 2, end: 4, bar: 'C' }];

  it('un rasgueo y una nota a la vez no se mezclan: queda el acorde', () => {
    const hs: GuitarHit[] = [
      { time: 0, midis: [48, 52, 55, 60, 64], sounding: 5, spread: 0.01 },
      { time: 0.02, midis: [79], sounding: 6, spread: 0 },
    ];
    const events = guitarTabEvents(hs, twoBars, ['acordes', 'acordes'], 4);
    expect(events).toHaveLength(1);
    expect(events[0]!.midis).toEqual([48, 52, 55, 60, 64]);
  });

  it('la solista es una línea: una nota cada vez (o una doble cuerda tocable)', () => {
    const hs: GuitarHit[] = [
      { time: 0, midis: [55, 62, 67, 71], sounding: 4, spread: 0.07 },
      { time: 0.5, midis: [67, 71], sounding: 2, spread: 0 },
      { time: 1, midis: [60, 73], sounding: 2, spread: 0 },
    ];
    const events = guitarTabEvents(hs, twoBars, ['notas', 'notas'], 4, undefined, { lead: true });
    expect(events.map((e) => e.midis)).toEqual([[71], [67, 71], [73]]);
  });

  it('un arpegio sale de la forma del acorde, como lo toca un guitarrista', () => {
    // C abierto (x32010) nota a nota: C3 E3 G3 C4 E4.
    const hs: GuitarHit[] = [48, 52, 55, 60, 64].map((m, i) => ({ time: i * 0.25, midis: [m], sounding: 1, spread: 0 }));
    const events = guitarTabEvents(hs, twoBars, ['arpegio', 'arpegio'], 4);
    const cols = fingerTab(events, tuningById('guitar'));
    expect(cols.map((c) => `${c.positions[0]!.string}:${c.positions[0]!.fret}`)).toEqual(['1:3', '2:2', '3:0', '4:1', '5:0']);
  });

  it('ningún acorde pide más de cuatro dedos', () => {
    const cols = fingerTab([{ start: 0, duration: 1, midis: [41, 46, 51, 56, 60, 65] }], tuningById('guitar'));
    const fretted = cols[0]!.positions.filter((p) => p.fret > 0).map((p) => p.fret);
    const low = Math.min(...fretted);
    const fingers = fretted.length - Math.max(0, fretted.filter((f) => f === low).length - 1);
    expect(fingers).toBeLessThanOrEqual(4);
  });
});
