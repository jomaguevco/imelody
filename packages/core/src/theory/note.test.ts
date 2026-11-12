import { describe, it, expect } from 'vitest';
import {
  parseNote,
  noteToString,
  noteToAscii,
  chroma,
  toMidi,
  toFrequency,
  fromMidi,
  isEnharmonic,
  type Pitch,
} from './note.js';

describe('note', () => {
  it('parsea notas ASCII y Unicode', () => {
    expect(parseNote('C')).toEqual({ letter: 'C', accidental: 0 });
    expect(parseNote('F#')).toEqual({ letter: 'F', accidental: 1 });
    expect(parseNote('Gb')).toEqual({ letter: 'G', accidental: -1 });
    expect(parseNote('Bbb')).toEqual({ letter: 'B', accidental: -2 });
    expect(parseNote('C#4')).toEqual({ letter: 'C', accidental: 1, octave: 4 });
    expect(parseNote('A♯5')).toEqual({ letter: 'A', accidental: 1, octave: 5 });
  });

  it('rechaza entradas inválidas', () => {
    expect(parseNote('H')).toBeNull();
    expect(parseNote('')).toBeNull();
  });

  it('calcula la clase de altura', () => {
    expect(chroma({ letter: 'C', accidental: 0 })).toBe(0);
    expect(chroma({ letter: 'B', accidental: 1 })).toBe(0); // B# = C
    expect(chroma({ letter: 'C', accidental: -1 })).toBe(11); // Cb = B
  });

  it('calcula MIDI con C4 = 60 y A4 = 69', () => {
    expect(toMidi({ letter: 'C', accidental: 0, octave: 4 })).toBe(60);
    expect(toMidi({ letter: 'A', accidental: 0, octave: 4 })).toBe(69);
    expect(toMidi({ letter: 'B', accidental: 1, octave: 4 })).toBe(72); // B#4 = C5
  });

  it('calcula frecuencia (A4 = 440)', () => {
    const a4: Pitch = { letter: 'A', accidental: 0, octave: 4 };
    expect(toFrequency(a4)).toBeCloseTo(440, 5);
  });

  it('reconstruye desde MIDI con sostenidos o bemoles', () => {
    expect(noteToAscii(fromMidi(61, false))).toBe('C#4');
    expect(noteToAscii(fromMidi(61, true))).toBe('Db4');
    expect(noteToAscii(fromMidi(60))).toBe('C4');
  });

  it('detecta enarmonía', () => {
    expect(isEnharmonic({ letter: 'F', accidental: 1 }, { letter: 'G', accidental: -1 })).toBe(true);
    expect(isEnharmonic({ letter: 'C', accidental: 0 }, { letter: 'D', accidental: 0 })).toBe(false);
  });

  it('renderiza con símbolos Unicode', () => {
    expect(noteToString({ letter: 'F', accidental: 1 })).toBe('F♯');
    expect(noteToString({ letter: 'B', accidental: -1, octave: 3 })).toBe('B♭3');
  });
});
