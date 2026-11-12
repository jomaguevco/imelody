import { describe, it, expect } from 'vitest';
import { parseNote, noteToAscii, type Note } from './note.js';
import { scale, scaleToString, scaleContains } from './scale.js';
import {
  chord,
  chordSymbol,
  parseChordSymbol,
  detectChords,
  invert,
} from './chord.js';
import {
  key,
  keySignature,
  keyAccidentals,
  diatonicChords,
  relativeKey,
  parallelKey,
} from './key.js';
import { circleOfFifths, neighborKeys, circleDistance } from './circle-of-fifths.js';
import { chordFromRoman, romanNumeralOf, progressionFromRomans } from './roman-numeral.js';
import { chordFunction, harmonizeNote, secondaryDominants } from './harmony.js';
import { suggestProgressions, detectCadence, progressionFrom } from './progression.js';

const C: Note = { letter: 'C', accidental: 0 };
const asciiList = (notes: Note[]) => notes.map(noteToAscii);

describe('scale', () => {
  it('escala de C mayor', () => {
    expect(scaleToString(scale(C, 'major'))).toBe('C D E F G A B');
  });
  it('escala de A menor natural', () => {
    expect(asciiList(scale(parseNote('A')!, 'minor').notes)).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'G']);
  });
  it('escala de G mayor usa F#', () => {
    expect(asciiList(scale(parseNote('G')!, 'major').notes)).toContain('F#');
  });
  it('pentatónica mayor de C', () => {
    expect(asciiList(scale(C, 'majorPentatonic').notes)).toEqual(['C', 'D', 'E', 'G', 'A']);
  });
  it('contención de notas', () => {
    expect(scaleContains(scale(C, 'major'), parseNote('F#')!)).toBe(false);
    expect(scaleContains(scale(C, 'major'), parseNote('F')!)).toBe(true);
  });
});

describe('chord', () => {
  it('construye tríadas y cifra', () => {
    expect(chordSymbol(chord(C, 'major'))).toBe('C');
    expect(chordSymbol(chord(C, 'minor'))).toBe('Cm');
    expect(chordSymbol(chord(C, 'dominant7'))).toBe('C7');
    expect(asciiList(chord(C, 'major').notes)).toEqual(['C', 'E', 'G']);
  });
  it('parsea cifrado', () => {
    expect(asciiList(parseChordSymbol('Cmaj7')!.notes)).toEqual(['C', 'E', 'G', 'B']);
    expect(asciiList(parseChordSymbol('F#m7b5')!.notes)).toEqual(['F#', 'A', 'C', 'E']);
  });
  it('detecta acordes desde notas', () => {
    const detected = detectChords([parseNote('C')!, parseNote('E')!, parseNote('G')!]);
    expect(chordSymbol(detected[0]!)).toBe('C');
  });
  it('invierte acordes', () => {
    const firstInv = invert(chord(C, 'major'), 1);
    expect(asciiList(firstInv.notes)).toEqual(['E', 'G', 'C']);
  });
});

describe('key', () => {
  it('armaduras de clave', () => {
    expect(keySignature(key(C, 'major'))).toBe(0);
    expect(keySignature(key(parseNote('G')!, 'major'))).toBe(1);
    expect(keySignature(key(parseNote('F')!, 'major'))).toBe(-1);
    expect(keySignature(key(parseNote('A')!, 'minor'))).toBe(0);
    expect(keySignature(key(parseNote('E')!, 'minor'))).toBe(1);
  });
  it('alteraciones en orden', () => {
    expect(asciiList(keyAccidentals(key(parseNote('D')!, 'major')))).toEqual(['F#', 'C#']);
    expect(asciiList(keyAccidentals(key(parseNote('Bb')!, 'major')))).toEqual(['Bb', 'Eb']);
  });
  it('acordes diatónicos de C mayor', () => {
    expect(diatonicChords(key(C, 'major')).map(chordSymbol)).toEqual([
      'C', 'Dm', 'Em', 'F', 'G', 'Am', 'B°',
    ]);
  });
  it('relativa y paralela', () => {
    expect(noteToAscii(relativeKey(key(C, 'major')).tonic)).toBe('A');
    expect(parallelKey(key(C, 'major')).mode).toBe('minor');
  });
});

describe('circle of fifths', () => {
  it('tiene 12 posiciones y C en 0', () => {
    const circle = circleOfFifths();
    expect(circle).toHaveLength(12);
    expect(noteToAscii(circle[0]!.major.tonic)).toBe('C');
    expect(circle[1]!.signature).toBe(1); // G mayor
  });
  it('tonalidades vecinas', () => {
    const n = neighborKeys(key(C, 'major'));
    expect(noteToAscii(n.dominant.tonic)).toBe('G');
    expect(noteToAscii(n.subdominant.tonic)).toBe('F');
    expect(noteToAscii(n.relative.tonic)).toBe('A');
  });
  it('distancia en el círculo', () => {
    expect(circleDistance(key(C, 'major'), key(parseNote('G')!, 'major'))).toBe(1);
  });
});

describe('roman numerals', () => {
  it('construye acordes desde romanos', () => {
    const k = key(C, 'major');
    expect(chordSymbol(chordFromRoman(k, 'I')!)).toBe('C');
    expect(chordSymbol(chordFromRoman(k, 'V7')!)).toBe('G7');
    expect(chordSymbol(chordFromRoman(k, 'vi')!)).toBe('Am');
    expect(chordSymbol(chordFromRoman(k, 'bVII')!)).toBe('Bb');
  });
  it('analiza acordes a romanos', () => {
    const k = key(C, 'major');
    expect(romanNumeralOf(k, chord(parseNote('G')!, 'major'))).toBe('V');
    expect(romanNumeralOf(k, chord(parseNote('D')!, 'minor'))).toBe('ii');
  });
  it('dominante secundaria de la dominante', () => {
    const k = key(C, 'major');
    // V/V es la tríada mayor sobre la dominante de la dominante (D).
    expect(chordSymbol(chordFromRoman(k, 'V/V')!)).toBe('D');
    // El acorde de séptima dominante se escribe explícitamente V7/V => D7.
    expect(chordSymbol(chordFromRoman(k, 'V7/V')!)).toBe('D7');
  });
  it('progresión desde romanos', () => {
    const chords = progressionFromRomans(key(C, 'major'), ['I', 'V', 'vi', 'IV']);
    expect(chords.map(chordSymbol)).toEqual(['C', 'G', 'Am', 'F']);
  });
});

describe('harmony', () => {
  it('función tonal', () => {
    const k = key(C, 'major');
    expect(chordFunction(k, chord(C, 'major'))).toBe('tonic');
    expect(chordFunction(k, chord(parseNote('G')!, 'major'))).toBe('dominant');
    expect(chordFunction(k, chord(parseNote('F')!, 'major'))).toBe('subdominant');
  });
  it('armoniza una nota', () => {
    const options = harmonizeNote(key(C, 'major'), parseNote('E')!);
    expect(options.map(chordSymbol)).toContain('C');
  });
  it('genera dominantes secundarias', () => {
    const secs = secondaryDominants(key(C, 'major'));
    expect(secs.length).toBeGreaterThan(0);
    expect(secs.every((s) => s.dominant.type === 'dominant7')).toBe(true);
  });
});

describe('progression', () => {
  it('sugiere progresiones por mood', () => {
    const happy = suggestProgressions(key(C, 'major'), { mood: 'happy' });
    expect(happy.length).toBeGreaterThan(0);
  });
  it('detecta cadencia auténtica V-I', () => {
    const p = progressionFrom(key(C, 'major'), ['IV', 'V', 'I']);
    expect(detectCadence(p)).toBe('authentic');
  });
  it('detecta cadencia plagal IV-I', () => {
    const p = progressionFrom(key(C, 'major'), ['I', 'IV', 'I']);
    expect(detectCadence(p)).toBe('plagal');
  });
});
