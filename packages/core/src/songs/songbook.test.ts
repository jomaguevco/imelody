import { describe, expect, it } from 'vitest';
import { parseChordSymbol } from '../theory/chord.js';
import { SONGBOOK, barsFromChordTimes, parseSectionsText, sectionsToText, songChordSymbols, songChords, songMelody, songTimeline } from './songbook.js';

describe('canciones propias', () => {
  it('lee secciones escritas a mano, con repeticiones, y avisa de acordes raros', () => {
    const { sections, invalid } = parseSectionsText('Estrofa: C G | Am F x2\nEstribillo: F G | C\n\nG | Xyz');
    expect(sections).toEqual([
      { name: 'Estrofa', bars: ['C G', 'Am F'], repeat: 2 },
      { name: 'Estribillo', bars: ['F G', 'C'] },
      { name: 'Parte 3', bars: ['G', 'Xyz'] },
    ]);
    expect(invalid).toEqual(['Xyz']);
    expect(parseSectionsText(sectionsToText(sections.slice(0, 2))).sections).toEqual(sections.slice(0, 2));
  });

  it('pasa los acordes de un vídeo a compases según el tempo', () => {
    // 120 BPM: un compás de 4/4 dura 2 s. G 0-2, Am 2-3 y D 3-4 (medio compás cada uno), Em 4-8.
    const sections = barsFromChordTimes(
      [
        { start: 0, end: 2, symbol: 'G' },
        { start: 2, end: 3, symbol: 'Am' },
        { start: 3, end: 4, symbol: 'D' },
        { start: 4, end: 8, symbol: 'Em' },
      ],
      120,
    );
    expect(sections[0]!.bars).toEqual(['G', 'Am D', 'Em', 'Em']);
  });
});

describe('cancionero', () => {
  it('todos los acordes se entienden', () => {
    for (const song of SONGBOOK) {
      for (const s of songChordSymbols(song)) expect(parseChordSymbol(s), `${song.title}: ${s}`).not.toBeNull();
      expect(songChords(song).length, song.title).toBeGreaterThan(0);
    }
  });

  it('cada compás de melodía dura lo que su compás, y la melodía cabe en los acordes', () => {
    for (const song of SONGBOOK.filter((s) => s.melody)) {
      const bars = song.melody!.split('|');
      bars.forEach((bar, i) => {
        const total = bar.trim().split(/\s+/).reduce((sum, t) => sum + Number(t.split(':')[1] ?? 1), 0);
        expect(total, `${song.title}, compás ${i + 1}`).toBeCloseTo(song.beats, 5);
      });
      expect(bars.length, song.title).toBeLessThanOrEqual(songTimeline(song).length);
      expect(songMelody(song).length).toBeGreaterThan(4);
    }
  });

  it('las melodías solo están en canciones de dominio público', () => {
    for (const song of SONGBOOK.filter((s) => s.melody)) expect(song.publicDomain, song.title).toBe(true);
  });

  it('la línea de tiempo despliega las repeticiones', () => {
    const song = SONGBOOK.find((s) => s.id === 'la-bamba')!;
    const timeline = songTimeline(song);
    expect(timeline).toHaveLength(16);
    expect(timeline[0]!.chords.map((c) => [c.symbol, c.beats])).toEqual([['C', 2], ['F', 2]]);
    expect(timeline[15]!.start).toBe(60);
  });

  it('la Oda a la alegría empieza en Mi y termina en Do', () => {
    const notes = songMelody(SONGBOOK.find((s) => s.id === 'oda-alegria')!);
    expect(notes[0]!.midi).toBe(64);
    expect(notes[notes.length - 1]!.midi).toBe(60);
  });
});
