import { describe, it, expect } from 'vitest';
import { type Note } from './note.js';
import { chordSymbol } from './chord.js';
import { key } from './key.js';
import { chordFromRoman } from './roman-numeral.js';
import { explainNextChords, suggestNextChords, progressionFrom, type Progression } from './progression.js';

const C: Note = { letter: 'C', accidental: 0 };
const A: Note = { letter: 'A', accidental: 0 };
const simbolos = (p: Progression) => explainNextChords(p).map((s) => chordSymbol(s.chord));
const romanos = (p: Progression) => explainNextChords(p).map((s) => s.roman);

describe('explainNextChords', () => {
  it('progresión vacía: empieza en la tónica', () => {
    expect(simbolos(progressionFrom(key(C, 'major'), []))).toEqual(['C']);
    expect(simbolos(progressionFrom(key(A, 'minor'), []))).toEqual(['Am']);
    expect(explainNextChords(progressionFrom(key(C, 'major'), []))[0]!.effect).toBe('open');
  });

  it('en mayor, tras la dominante: resuelve, cadencia rota o retrocede', () => {
    const s = explainNextChords(progressionFrom(key(C, 'major'), ['I', 'IV', 'V']));
    expect(s.map((x) => chordSymbol(x.chord))).toEqual(['C', 'Am', 'F']);
    expect(s.map((x) => x.effect)).toEqual(['resolve', 'surprise', 'open']);
    expect(s[0]!.reason).toMatch(/tónica/);
  });

  it('en mayor, tras la subdominante: prepara la dominante o cierra plagal', () => {
    expect(simbolos(progressionFrom(key(C, 'major'), ['I', 'IV']))).toEqual(['G', 'G7', 'C']);
  });

  it('en menor usa la dominante mayor y los grados bemoles', () => {
    expect(simbolos(progressionFrom(key(A, 'minor'), ['i']))).toEqual(['Dm', 'E', 'F', 'G']);
    expect(romanos(progressionFrom(key(A, 'minor'), ['iv']))).toEqual(['V', 'V7', 'i']);
    expect(simbolos(progressionFrom(key(A, 'minor'), ['i', 'V']))).toEqual(['Am', 'F', 'Dm']);
  });

  it('un acorde prestado fuera de la tonalidad lleva de vuelta a ella', () => {
    // Bb en Do mayor (bVII prestado del modo menor)
    const bVII = chordFromRoman(key(C, 'major'), 'bVII')!;
    const p: Progression = { key: key(C, 'major'), chords: [bVII], romans: ['bVII'] };
    const s = explainNextChords(p);
    expect(s.map((x) => chordSymbol(x.chord))).toEqual(['G', 'C']);
    expect(s.every((x) => x.effect === 'return')).toBe(true);
  });

  it('es reproducible: la misma progresión da siempre lo mismo', () => {
    const p = progressionFrom(key(C, 'major'), ['I', 'V', 'vi', 'IV']);
    expect(explainNextChords(p)).toEqual(explainNextChords(p));
    expect(JSON.stringify(explainNextChords(p))).toBe(JSON.stringify(explainNextChords(progressionFrom(key(C, 'major'), ['I', 'V', 'vi', 'IV']))));
  });

  it('suggestNextChords devuelve los mismos acordes en el mismo orden', () => {
    for (const romans of [[], ['I'], ['I', 'IV'], ['I', 'V'], ['ii', 'V7']]) {
      const p = progressionFrom(key(C, 'major'), romans);
      expect(suggestNextChords(p)).toEqual(explainNextChords(p).map((s) => s.chord));
    }
  });

  it('cada sugerencia trae su razón', () => {
    for (const k of [key(C, 'major'), key(A, 'minor')]) {
      for (const romans of [[], [k.mode === 'major' ? 'I' : 'i'], ['IV'], ['V']]) {
        for (const s of explainNextChords(progressionFrom(k, romans))) expect(s.reason.length).toBeGreaterThan(20);
      }
    }
  });
});
