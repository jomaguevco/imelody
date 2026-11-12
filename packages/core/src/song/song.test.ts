import { describe, it, expect } from 'vitest';
import {
  createSong,
  createSection,
  addSection,
  setSectionChords,
  sectionBeats,
  songBeats,
  songSeconds,
  serializeSong,
  deserializeSong,
  updateSection,
  removeSection,
  duplicateSection,
  moveInArrangement,
  removeFromArrangement,
  appendToArrangement,
  arrangedSections,
  sectionKey,
  sectionProgression,
} from './song.js';
import { key } from '../theory/key.js';
import { progressionFromRomans } from '../theory/roman-numeral.js';
import { type Note } from '../theory/note.js';

const C: Note = { letter: 'C', accidental: 0 };

describe('song', () => {
  it('crea una canción con valores por defecto', () => {
    const song = createSong({ title: 'Demo', key: key(C, 'major') });
    expect(song.tempo).toBe(120);
    expect(song.timeSignature).toEqual({ numerator: 4, denominator: 4 });
  });

  it('añade secciones con progresión y calcula duraciones', () => {
    let song = createSong({ title: 'Demo', key: key(C, 'major'), tempo: 120 });
    const chords = progressionFromRomans(key(C, 'major'), ['I', 'V', 'vi', 'IV']);
    const verse = setSectionChords(createSection('verse'), chords, 4);
    song = addSection(song, verse);

    expect(sectionBeats(verse)).toBe(16); // 4 acordes × 4 pulsos
    expect(songBeats(song)).toBe(16);
    expect(songSeconds(song)).toBeCloseTo(8, 5); // 16 pulsos a 120 BPM = 8 s
    expect(song.arrangement).toEqual([verse.id]);
  });

  it('serializa y deserializa sin pérdida', () => {
    let song = createSong({ title: 'Demo', key: key(C, 'major') });
    song = addSection(song, createSection('chorus'));
    const round = deserializeSong(serializeSong(song));
    expect(round.title).toBe('Demo');
    expect(round.sections[0]!.type).toBe('chorus');
  });

  it('actualiza, elimina y duplica secciones', () => {
    let song = createSong({ title: 'Demo', key: key(C, 'major') });
    const verse = createSection('verse');
    song = addSection(song, verse);

    song = updateSection(song, { ...verse, name: 'Estrofa 1' });
    expect(song.sections[0]!.name).toBe('Estrofa 1');

    song = duplicateSection(song, verse.id);
    expect(song.sections).toHaveLength(2);
    expect(song.arrangement).toHaveLength(2);
    // El duplicado tiene un id distinto e independiente.
    expect(song.sections[1]!.id).not.toBe(verse.id);

    song = removeSection(song, verse.id);
    expect(song.sections).toHaveLength(1);
    expect(song.arrangement).not.toContain(verse.id);
  });

  it('reordena y repite en el arreglo', () => {
    let song = createSong({ title: 'Demo', key: key(C, 'major') });
    const a = createSection('verse', 'A');
    const b = createSection('chorus', 'B');
    song = addSection(song, a);
    song = addSection(song, b);
    expect(song.arrangement).toEqual([a.id, b.id]);

    song = moveInArrangement(song, 0, 1);
    expect(song.arrangement).toEqual([b.id, a.id]);

    song = appendToArrangement(song, b.id); // repetir B
    expect(arrangedSections(song).map((s) => s.name)).toEqual(['B', 'A', 'B']);

    song = removeFromArrangement(song, 1); // quita la A del arreglo
    expect(arrangedSections(song).map((s) => s.name)).toEqual(['B', 'B']);
    // La sección A sigue existiendo aunque no esté en el arreglo.
    expect(song.sections).toHaveLength(2);
  });

  it('deriva la tonalidad y la progresión de una sección', () => {
    const song = createSong({ title: 'Demo', key: key(C, 'major') });
    const chords = progressionFromRomans(key(C, 'major'), ['I', 'V', 'vi', 'IV']);
    const verse = setSectionChords(createSection('verse'), chords, 2);

    expect(sectionKey(song, verse)).toEqual(key(C, 'major'));
    const prog = sectionProgression(song, verse);
    expect(prog.chords).toHaveLength(4);
    expect(prog.romans).toEqual(['I', 'V', 'vi', 'IV']);
  });
});
