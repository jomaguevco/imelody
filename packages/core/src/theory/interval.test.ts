import { describe, it, expect } from 'vitest';
import {
  fromQuality,
  parseInterval,
  intervalName,
  transpose,
  intervalBetween,
  INTERVALS,
} from './interval.js';
import { noteToAscii, type Pitch } from './note.js';

describe('interval', () => {
  it('construye intervalos por calidad', () => {
    expect(fromQuality(3, 'M')).toEqual({ steps: 2, semitones: 4 });
    expect(fromQuality(5, 'P')).toEqual({ steps: 4, semitones: 7 });
    expect(fromQuality(4, 'A')).toEqual({ steps: 3, semitones: 6 });
    expect(fromQuality(7, 'm')).toEqual({ steps: 6, semitones: 10 });
  });

  it('parsea y nombra intervalos (ida y vuelta)', () => {
    for (const name of ['P1', 'm2', 'M3', 'P5', 'A4', 'd5', 'm7', 'P8']) {
      expect(intervalName(parseInterval(name)!)).toBe(name);
    }
  });

  it('transpone notas conservando la ortografía', () => {
    const c: Pitch = { letter: 'C', accidental: 0, octave: 4 };
    expect(noteToAscii(transpose(c, INTERVALS.M3))).toBe('E4');
    expect(noteToAscii(transpose(c, INTERVALS.P5))).toBe('G4');
    // F# por una 3ª mayor da A#, no Bb.
    const fs: Pitch = { letter: 'F', accidental: 1, octave: 4 };
    expect(noteToAscii(transpose(fs, INTERVALS.M3))).toBe('A#4');
    // Tritono desde C: 4ª aumentada => F#.
    expect(noteToAscii(transpose(c, INTERVALS.A4))).toBe('F#4');
  });

  it('transpone hacia abajo cruzando octava', () => {
    const c: Pitch = { letter: 'C', accidental: 0, octave: 4 };
    const down = { steps: -4, semitones: -7 }; // 5ª justa abajo
    expect(noteToAscii(transpose(c, down))).toBe('F3');
  });

  it('mide el intervalo entre dos alturas', () => {
    const c4: Pitch = { letter: 'C', accidental: 0, octave: 4 };
    const g4: Pitch = { letter: 'G', accidental: 0, octave: 4 };
    expect(intervalName(intervalBetween(c4, g4))).toBe('P5');
  });
});
