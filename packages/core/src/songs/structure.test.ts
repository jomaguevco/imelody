import { describe, expect, it } from 'vitest';
import { mainProgression, simplifyBar, simplifyChord, songSections, suggestCapo, transposeSymbol } from './structure.js';

describe('progresión y estructura de una canción', () => {
  it('encuentra el ciclo que más se repite, aunque haya una intro', () => {
    const bars = ['Am', 'Am', 'C', 'G', 'Am', 'F', 'C', 'G', 'Am', 'F', 'C', 'G', 'Am', 'F', 'C', 'G', 'Am', 'F'];
    const main = mainProgression(bars)!;
    expect(main.bars).toEqual(['C', 'G', 'Am', 'F']);
    expect(main.count).toBe(4);
  });

  it('agrupa las frases en partes y cuenta las repeticiones', () => {
    const verse = ['Dm', 'C', 'Am', 'F'];
    const chorus = ['F', 'G', 'C', 'Am'];
    const bars = [...verse, ...verse, ...chorus, ...chorus, ...verse, ['Dm', 'C', 'Am', 'G']].flat();
    expect(songSections(bars)).toEqual([
      { name: 'Parte A', bars: verse, repeat: 2 },
      { name: 'Parte B', bars: chorus, repeat: 2 },
      { name: 'Parte A', bars: verse, repeat: 2 },
    ]);
  });

  it('simplifica a tríadas para tocar', () => {
    expect(['Dm7', 'Bb5', 'D/F#', 'Cmaj7', 'Asus4', 'Bm7b5', 'F#m9'].map(simplifyChord)).toEqual(['Dm', 'Bb5', 'D', 'C', 'A', 'Bdim', 'F#m']);
    expect(simplifyBar('Dm7 Dm')).toBe('Dm');
  });

  it('frases casi iguales (séptimas, un compás distinto) son la misma parte', () => {
    const bars = ['Dm', 'C', 'Am', 'F', 'Dm7', 'C', 'Am', 'F', 'Dm', 'C', 'Am7', 'G'];
    expect(songSections(bars)).toHaveLength(1);
  });

  it('con acordes repetidos, la cejilla depende de los que más suenan', () => {
    // Re menor con Bb y Gm: sin cejilla (Dm, F fáciles); un acorde raro suelto no la cambia.
    expect(suggestCapo(['Dm', 'Dm', 'Bb', 'F', 'Dm', 'C', 'F', 'Ebmaj7']).capo).toBe(0);
  });

  it('una sola nota repetida no es una progresión', () => {
    expect(mainProgression(['C', 'C', 'C', 'C', 'C', 'C', 'C', 'C'])).toBeNull();
  });
});

describe('cejilla para la guitarra', () => {
  it('transpone con nombres de guitarrista', () => {
    expect(transposeSymbol('Eb', -3)).toBe('C');
    expect(transposeSymbol('C#m7', 1)).toBe('Dm7');
    expect(transposeSymbol('D/F#', 2)).toBe('E/Ab');
  });

  it('en Mi bemol propone cejilla en el 3 con formas de Do', () => {
    const s = suggestCapo(['Eb', 'Bb', 'Cm', 'Ab']);
    expect(s.capo).toBe(3);
    expect(s.shapes).toEqual(['C', 'G', 'Am', 'F']);
  });

  it('si ya son formas abiertas, sin cejilla', () => {
    expect(suggestCapo(['G', 'D', 'Em', 'C']).capo).toBe(0);
  });

  it('Shape of You (C#m F#m A B): cejilla en el 4 con Am Dm F G', () => {
    const s = suggestCapo(['C#m', 'F#m', 'A', 'B']);
    expect(s.capo).toBe(4);
    expect(s.shapes).toEqual(['Am', 'Dm', 'F', 'G']);
  });
});
