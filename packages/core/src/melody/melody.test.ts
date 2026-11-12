import { describe, it, expect } from 'vitest';
import { createRNG } from './random.js';
import {
  generateMelody,
  transposeMotif,
  invertMotif,
  retrogradeMotif,
  scaleTime,
  type MelodyNote,
} from './generator.js';
import { scale } from '../theory/scale.js';
import { toMidi, noteToAscii, type Note } from '../theory/note.js';

const C: Note = { letter: 'C', accidental: 0 };

describe('rng', () => {
  it('es determinista con la misma semilla', () => {
    const a = createRNG(42);
    const b = createRNG(42);
    expect([a.next(), a.next(), a.next()]).toEqual([b.next(), b.next(), b.next()]);
  });
  it('weighted respeta pesos cero', () => {
    const rng = createRNG(1);
    const picks = Array.from({ length: 50 }, () => rng.weighted([0, 1, 0]));
    expect(picks.every((p) => p === 1)).toBe(true);
  });
});

describe('generateMelody', () => {
  it('produce notas dentro de la escala y la duración pedida', () => {
    const s = scale(C, 'major');
    const m = generateMelody({ scale: s, bars: 2, beatsPerBar: 4, seed: 7 });
    expect(m.notes.length).toBeGreaterThan(0);
    const totalBeats = 2 * 4;
    // Las notas caen dentro del total de pulsos.
    expect(m.notes.every((n) => n.start < totalBeats)).toBe(true);
    // Todas pertenecen a la escala.
    const chromas = new Set(s.notes.map((n) => ((n.accidental + ({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[n.letter])) % 12 + 12) % 12));
    expect(m.notes.every((n) => chromas.has(((toMidi(n.pitch) % 12) + 12) % 12))).toBe(true);
  });

  it('es reproducible con la misma semilla', () => {
    const s = scale(C, 'major');
    const a = generateMelody({ scale: s, seed: 99 });
    const b = generateMelody({ scale: s, seed: 99 });
    expect(a.notes.map((n) => noteToAscii(n.pitch))).toEqual(b.notes.map((n) => noteToAscii(n.pitch)));
  });
});

describe('motif development', () => {
  const motif: MelodyNote[] = [
    { pitch: { letter: 'C', accidental: 0, octave: 4 }, start: 0, duration: 1 },
    { pitch: { letter: 'E', accidental: 0, octave: 4 }, start: 1, duration: 1 },
    { pitch: { letter: 'G', accidental: 0, octave: 4 }, start: 2, duration: 1 },
  ];

  it('transpone por semitonos', () => {
    const up = transposeMotif(motif, 2);
    expect(up.map((m) => toMidi(m.pitch))).toEqual([62, 66, 69]);
  });
  it('invierte alrededor de la primera nota', () => {
    const inv = invertMotif(motif);
    expect(toMidi(inv[0]!.pitch)).toBe(60); // eje fijo
    expect(toMidi(inv[1]!.pitch)).toBe(56); // E4(64) -> 2*60-64 = 56
  });
  it('retrograda conservando duraciones', () => {
    const retro = retrogradeMotif(motif);
    expect(retro.map((m) => toMidi(m.pitch))).toEqual([67, 64, 60]);
  });
  it('escala el tiempo (aumentación)', () => {
    const aug = scaleTime(motif, 2);
    expect(aug.map((m) => m.duration)).toEqual([2, 2, 2]);
    expect(aug[1]!.start).toBe(2);
  });
});
