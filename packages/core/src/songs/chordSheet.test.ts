import { describe, expect, it } from 'vitest';
import {
  chordSheetChordCount,
  chordSheetSections,
  chordSheetToChordPro,
  chordSheetToText,
  isChordLine,
  looksLikeChordPro,
  normalizeChordSymbol,
  parseChordPro,
  parseChordSheet,
  parseChordsOverLyrics,
  sectionHeading,
} from './chordSheet.js';
import { transposeSymbol } from './structure.js';

describe('acordes', () => {
  it('reconoce cifrado americano y latino', () => {
    expect(normalizeChordSymbol('Am7')).toBe('Am7');
    expect(normalizeChordSymbol('F#m7b5')).toBe('F#m7b5');
    expect(normalizeChordSymbol('D/F#')).toBe('D/F#');
    expect(normalizeChordSymbol('Cadd9')).toBe('Cadd9');
    expect(normalizeChordSymbol('Rem')).toBe('Dm');
    expect(normalizeChordSymbol('Sol7')).toBe('G7');
    expect(normalizeChordSymbol('La#m')).toBe('A#m');
    expect(normalizeChordSymbol('Sib/Re')).toBe('Bb/D');
    expect(normalizeChordSymbol('(G)')).toBe('G');
  });
  it('no confunde palabras con acordes', () => {
    for (const w of ['Hola', 'la', 'Amor', 'Dame', 'Sola', 'Cielo', 'Bien']) expect(normalizeChordSymbol(w)).toBeNull();
  });
  it('distingue líneas de acordes de la letra', () => {
    expect(isChordLine('   Am      F     C   G')).toBe(true);
    expect(isChordLine('| C  G | Am  F | x2')).toBe(true);
    expect(isChordLine('Intro: Do Sol Lam Fa')).toBe(true);
    expect(isChordLine('A veces te veo')).toBe(false);
    expect(isChordLine('Mi amor')).toBe(false);
  });
  it('encabezados de sección', () => {
    expect(sectionHeading('[Chorus]')).toBe('Coro');
    expect(sectionHeading('ESTROFA 2:')).toBe('Estrofa 2');
    expect(sectionHeading('[Verse 1]')).toBe('Estrofa 1');
    expect(sectionHeading('Pre-Chorus')).toBe('Pre-coro');
    expect(sectionHeading('Solo quiero verte')).toBeNull();
  });
});

describe('acordes sobre la letra', () => {
  const text = [
    'Canción de prueba - Grupo Inventado',
    'Tono: Am',
    'Cejilla: 2',
    '',
    'Intro: Am F C G',
    '',
    '[Verse 1]',
    'Am          F',
    'Hoy te vi pasar',
    '   C            G',
    'por la calle mayor',
    '',
    '[Chorus]',
    'F     G      Am',
    'Y no sé qué hacer',
  ].join('\n');
  const sheet = parseChordsOverLyrics(text);

  it('lee título, tono, cejilla y secciones', () => {
    expect(sheet.title).toBe('Canción de prueba');
    expect(sheet.artist).toBe('Grupo Inventado');
    expect(sheet.key).toBe('Am');
    expect(sheet.capo).toBe(2);
    expect(sheet.sections.map((s) => s.name)).toEqual(['Intro', 'Estrofa 1', 'Coro']);
  });
  it('cada acorde cae en su sílaba', () => {
    const verse = sheet.sections[1]!;
    expect(verse.lines[0]).toEqual({ lyric: 'Hoy te vi pasar', chords: [{ at: 0, symbol: 'Am' }, { at: 12, symbol: 'F' }] });
    expect(verse.lines[1]!.chords.map((c) => c.at)).toEqual([3, 16]);
  });
  it('da las partes para tocar', () => {
    expect(chordSheetSections(sheet)).toEqual([
      { name: 'Intro', bars: ['Am', 'F', 'C', 'G'] },
      { name: 'Estrofa 1', bars: ['Am', 'F', 'C', 'G'] },
      { name: 'Coro', bars: ['F', 'G', 'Am'] },
    ]);
  });
  it('ida y vuelta por ChordPro sin perder nada', () => {
    const pro = chordSheetToChordPro(sheet);
    expect(pro).toContain('{title: Canción de prueba}');
    expect(pro).toContain('[Am]Hoy te vi pa[F]sar');
    expect(looksLikeChordPro(pro)).toBe(true);
    const back = parseChordSheet(pro);
    expect(chordSheetSections(back)).toEqual(chordSheetSections(sheet));
    expect(back.sections[1]!.lines[0]).toEqual(sheet.sections[1]!.lines[0]);
    expect(back.capo).toBe(2);
  });
  it('vuelve a texto y transporta', () => {
    const t = chordSheetToText(sheet, (s) => transposeSymbol(s, 2));
    expect(t).toContain('Bm          G\nHoy te vi pasar');
  });
});

describe('ChordPro', () => {
  it('directivas y coro', () => {
    const s = parseChordPro('{t: Otra}\n{st: Alguien}\n{key: G}\n\n[G]Uno [D]dos\n\n{soc}\n[C]Coro [G]aquí\n{eoc}\n# comentario');
    expect(s.title).toBe('Otra');
    expect(s.artist).toBe('Alguien');
    expect(s.sections.map((x) => x.name)).toEqual(['', 'Coro']);
    expect(s.sections[0]!.lines[0]).toEqual({ lyric: 'Uno dos', chords: [{ at: 0, symbol: 'G' }, { at: 4, symbol: 'D' }] });
    expect(chordSheetChordCount(s)).toBe(4);
  });
  it('un acorde al final de la línea no se pierde', () => {
    const s = parseChordPro('[Am]Fin[E7]');
    const pro = chordSheetToChordPro(s);
    expect(pro.trim()).toBe('[Am]Fin[E7]');
  });
});
