import { describe, expect, it } from 'vitest';
import {
  addNote,
  deleteNote,
  doubtReason,
  durationName,
  editedNotesFile,
  fromEditNotes,
  mergeWithNext,
  notePlace,
  notesHash,
  parseEditedNotes,
  resizeNote,
  reviewProgress,
  setChecked,
  sixteenthAt,
  solfegeName,
  splitNote,
  toEditNotes,
  transposeNote,
} from './noteEdit.js';
import type { TimedNote } from './songExport.js';

// 4 compases de 2 s (120 BPM).
const bars = [0, 1, 2, 3].map((i) => ({ start: i * 2, end: (i + 1) * 2, bar: 'C' }));
const auto: TimedNote[] = [
  [0.5, 1.0, 69, 0.3],
  [0.0, 0.5, 67, 0.01],
  [1.0, 2.0, 71, 0.2],
];

describe('editar las notas del violín', () => {
  it('ordena, quita solapes y vuelve al formato de siempre', () => {
    const list = toEditNotes([...auto, [1.5, 2.5, 72, 0.5]]);
    expect(list.map((n) => n.midi)).toEqual([67, 69, 71, 72]);
    expect(list[2]!.end).toBe(1.5);
    expect(fromEditNotes(list)[0]).toEqual([0, 0.5, 67, 0.01]);
  });

  it('sube y baja semitonos y octavas, y la da por revisada', () => {
    const list = toEditNotes(auto);
    const id = list[0]!.id;
    const up = transposeNote(list, id, 1);
    expect(up[0]!.midi).toBe(68);
    expect(up[0]!.checked).toBe(true);
    expect(transposeNote(up, id, -12)[0]!.midi).toBe(56);
    expect(list[0]!.midi).toBe(67); // no cambia la lista original
  });

  it('alarga sin pisar la siguiente y acorta sin dejarla en nada', () => {
    const list = toEditNotes(auto);
    const id = list[1]!.id; // 0.5–1.0, la siguiente empieza en 1.0
    expect(resizeNote(list, id, 0.5).find((n) => n.id === id)!.end).toBe(1);
    expect(resizeNote(list, id, -0.25).find((n) => n.id === id)!.end).toBe(0.75);
    expect(resizeNote(list, id, -5).find((n) => n.id === id)!.end).toBeCloseTo(0.54);
  });

  it('parte una nota en dos y une con la siguiente', () => {
    const list = toEditNotes(auto);
    const id = list[2]!.id; // 1.0–2.0
    const { notes, secondId } = splitNote(list, id);
    expect(notes).toHaveLength(4);
    expect(notes.find((n) => n.id === id)!.end).toBe(1.5);
    expect(notes.find((n) => n.id === secondId)!.start).toBe(1.5);
    const merged = mergeWithNext(notes, id);
    expect(merged).toHaveLength(3);
    expect(merged.find((n) => n.id === id)).toMatchObject({ start: 1, end: 2, midi: 71 });
    expect(mergeWithNext(merged, id)).toBe(merged); // la última no tiene siguiente
  });

  it('borra y elige la siguiente; añade sin solapar', () => {
    const list = toEditNotes(auto);
    const del = deleteNote(list, list[1]!.id);
    expect(del.notes).toHaveLength(2);
    expect(del.selected).toBe(list[2]!.id);
    const added = addNote(del.notes, 0.6, 1, 74)!;
    expect(added.notes.find((n) => n.id === added.id)).toMatchObject({ start: 0.6, end: 1, midi: 74, checked: true });
    // Dentro de otra nota: esa se acorta.
    const inside = addNote(list, 1.5, 0.25, 60)!;
    expect(inside.notes.find((n) => n.midi === 71)!.end).toBe(1.5);
    // Justo donde ya empieza otra: no cabe.
    expect(addNote(list, 1.0, 0.5, 60)).toBeNull();
  });

  it('marca dudosas y cuenta las revisadas', () => {
    const list = toEditNotes([
      [0, 0.5, 67, 0.01],
      [0.5, 1, 69, 0.3],
      [1, 1.1, 70, 0.04],
      [1.1, 1.5, 84, 0.3],
      [1.5, 2, 71, 0.3],
    ]);
    expect(doubtReason(list, 0)).toBe('confianza baja');
    expect(doubtReason(list, 1)).toBeNull();
    expect(doubtReason(list, 2)).toBe('muy corta');
    expect(doubtReason(list, 3)).toBe('salto de octava');
    const checked = setChecked(list, list[0]!.id, true);
    expect(doubtReason(checked, 0)).toBeNull();
    expect(reviewProgress(checked)).toEqual({ checked: 1, total: 5 });
  });

  it('guarda y lee las correcciones con su huella', () => {
    const list = setChecked(toEditNotes(auto), 1, true);
    const file = editedNotesFile(list, notesHash(auto), 'x');
    const back = parseEditedNotes(JSON.parse(JSON.stringify(file)))!;
    expect(back.base).toBe(notesHash(auto));
    expect(toEditNotes(back.notes, back.checked).map((n) => n.checked)).toEqual(list.map((n) => n.checked));
    expect(parseEditedNotes({ nope: 1 })).toBeNull();
    expect(notesHash(auto)).not.toBe(notesHash([...auto.slice(0, 2), [1, 2, 72, 0.2]]));
  });

  it('nombres, figuras y lugar en el compás', () => {
    expect(solfegeName(69)).toBe('La4');
    expect(solfegeName(61)).toBe('Do♯4');
    expect(durationName(0.5)).toBe('corchea');
    expect(durationName(1.4)).toBe('negra con puntillo');
    expect(notePlace(bars, { start: 2.5, end: 3 })).toEqual({ bar: 2, beat: 2, beats: 1, figure: 'negra' });
    expect(sixteenthAt(bars, 1)).toBe(0.125);
  });
});
