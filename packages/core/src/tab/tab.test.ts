import { describe, expect, it } from 'vitest';
import { bestOctaveShift, fingerTab, parseTabText, tabToText, tuningById, type TabEvent } from './tab.js';

const ev = (start: number, ...midis: number[]): TabEvent => ({ start, duration: 1, midis });

describe('digitación automática', () => {
  it('un acorde de Sol en primera posición: la forma abierta de siempre', () => {
    // G2 B2 D3 G3 B3 G4
    const [col] = fingerTab([ev(0, 43, 47, 50, 55, 59, 67)], tuningById('guitar'));
    const byString = Object.fromEntries(col!.positions.map((p) => [p.string, p.fret]));
    expect(byString).toEqual({ 0: 3, 1: 2, 2: 0, 3: 0, 4: 0, 5: 3 });
    expect(col!.missing).toEqual([]);
  });

  it('una escala no salta por el mástil: se queda en una posición', () => {
    // Do mayor desde C3.
    const scale = [48, 50, 52, 53, 55, 57, 59, 60].map((m, i) => ev(i, m));
    const cols = fingerTab(scale, tuningById('guitar'));
    const frets = cols.map((c) => c.positions[0]!.fret);
    expect(Math.max(...frets)).toBeLessThanOrEqual(3);
    expect(cols.every((c) => c.missing.length === 0)).toBe(true);
  });

  it('con cejilla los trastes se cuentan desde la cejilla', () => {
    const [col] = fingerTab([ev(0, 45)], tuningById('guitar'), { capo: 2 });
    // A2 con cejilla en el 2: la 6.ª cuerda en el traste 3 (5 real) o la 5.ª "al aire"... no: la 5.ª al aire es A2 sin cejilla.
    expect(col!.positions[0]).toEqual({ string: 0, fret: 3, midi: 45 });
  });

  it('dice qué notas no caben', () => {
    const [col] = fingerTab([ev(0, 30)], tuningById('guitar'));
    expect(col!.missing).toEqual([30]);
  });

  it('ukelele reentrante: el Sol agudo se usa al aire', () => {
    // Acorde de Do: G4 C4 E4 C5.
    const [col] = fingerTab([ev(0, 67, 60, 64, 72)], tuningById('ukulele'));
    const byString = Object.fromEntries(col!.positions.map((p) => [p.string, p.fret]));
    expect(byString).toEqual({ 0: 0, 1: 0, 2: 0, 3: 3 });
  });
});

describe('octava cómoda', () => {
  it('una melodía aguda de piano baja una octava en la guitarra; en el violín se queda', () => {
    const melody = [79, 77, 76, 74, 72, 74, 76, 79, 81].map((m, i) => ev(i, m));
    expect(bestOctaveShift(melody, tuningById('guitar'))).toBe(-12);
    expect(bestOctaveShift(melody, tuningById('violin'))).toBe(0);
    // Lo que ya cabe cómodo se queda donde está.
    expect(bestOctaveShift([40, 43, 45].map((m, i) => ev(i, m)), tuningById('bass'))).toBe(0);
  });
});

describe('tablatura en texto', () => {
  it('exporta y vuelve a leer lo mismo', () => {
    const tuning = tuningById('guitar');
    const cols = fingerTab([ev(0, 52), ev(1, 55), ev(2, 59), ev(3, 64), ev(4, 43, 47, 50, 55, 59, 67)], tuning);
    const text = tabToText(cols, tuning);
    expect(text.split('\n').filter((l) => l.includes('|')).length).toBe(6);
    const parsed = parseTabText(text);
    expect(parsed.columns.map((c) => [...c.midis].sort((a, b) => a - b))).toEqual(cols.map((c) => [...c.midis].sort((a, b) => a - b)));
    expect(parsed.columns.map((c) => Math.round(c.start))).toEqual([0, 1, 2, 3, 4]);
  });

  it('lee una tablatura de internet con técnicas y números de dos cifras', () => {
    const text = `Intro (Am - C)
e|-------0-------|-------0-------|
B|-----1---1-----|-----1---1-----|
G|---2-------2---|---0-------0---|
D|-2-------------|---------------|
A|0h2------------|-3-------------|
E|---------------|---------------|

e|--12--10/12----|
B|---------------|
G|---------------|
D|---------------|
A|---------------|
E|---------------|`;
    const parsed = parseTabText(text);
    expect(parsed.tuning.id).toBe('guitar');
    expect(parsed.measures).toBe(3);
    // Arpegio: A2 al aire y, en la columna siguiente, E3 (cuerda D, traste 2).
    expect(parsed.columns[0]!.midis).toEqual([45]);
    expect(parsed.columns[1]!.midis).toEqual([52]);
    // Último compás: e12 (E5 = 76), e10, e12.
    expect(parsed.columns.slice(-3).map((c) => c.midis[0])).toEqual([76, 74, 76]);
  });

  it('avisa si el texto no es una tablatura', () => {
    expect(() => parseTabText('hola, esto no es una tab')).toThrow(/tablatura/);
  });
});
