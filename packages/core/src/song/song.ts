/**
 * Modelo de canción.
 *
 * Estructura una composición completa: metadatos (título, tonalidad, tempo,
 * compás), secciones (intro, estrofa, estribillo...) cada una con su
 * progresión de acordes y melodías. Es el documento que se guarda/carga y que
 * la app edita y reproduce.
 */

import { type Key } from '../theory/key.js';
import { type Chord } from '../theory/chord.js';
import { type Melody } from '../melody/generator.js';
import { type Progression } from '../theory/progression.js';
import { romansFromProgression } from '../theory/roman-numeral.js';
import { type DrumPattern, cloneDrumPattern } from './drums.js';

export interface TimeSignature {
  numerator: number;
  denominator: number;
}

export type SectionType =
  | 'intro'
  | 'verse'
  | 'pre-chorus'
  | 'chorus'
  | 'bridge'
  | 'solo'
  | 'outro'
  | 'custom';

export interface ChordSlot {
  chord: Chord;
  /** Duración en pulsos (beats). */
  beats: number;
}

export interface Section {
  id: string;
  type: SectionType;
  name: string;
  /** Tonalidad de la sección (puede modular respecto a la canción). */
  key?: Key;
  chords: ChordSlot[];
  melodies: Melody[];
  /** Patrón de batería opcional, que se repite en bucle por la sección. */
  drums?: DrumPattern;
  /** Letra opcional asociada a la sección. */
  lyrics?: string;
}

export interface Song {
  id: string;
  title: string;
  artist?: string;
  key: Key;
  tempo: number; // BPM
  timeSignature: TimeSignature;
  sections: Section[];
  /** Orden de reproducción por id de sección (permite repetir secciones). */
  arrangement: string[];
  createdAt?: string;
  updatedAt?: string;
}

let idCounter = 0;
function genId(prefix: string): string {
  idCounter += 1;
  return `${prefix}_${idCounter}`;
}

/**
 * Asegura que el contador de ids quede por encima de los ids ya presentes en
 * una canción cargada, para que las nuevas secciones no colisionen con las
 * existentes. Llamar tras `deserializeSong`.
 */
export function reseedIds(song: Song): void {
  const ids = [song.id, ...song.sections.map((s) => s.id)];
  for (const id of ids) {
    const n = Number(id.split('_').pop());
    if (Number.isFinite(n) && n > idCounter) idCounter = n;
  }
}

/** Crea una canción vacía con valores por defecto sensatos. */
export function createSong(params: {
  title: string;
  key: Key;
  tempo?: number;
  timeSignature?: TimeSignature;
  artist?: string;
}): Song {
  return {
    id: genId('song'),
    title: params.title,
    artist: params.artist,
    key: params.key,
    tempo: params.tempo ?? 120,
    timeSignature: params.timeSignature ?? { numerator: 4, denominator: 4 },
    sections: [],
    arrangement: [],
  };
}

/** Crea una sección. */
export function createSection(type: SectionType, name?: string): Section {
  return {
    id: genId('sec'),
    type,
    name: name ?? defaultSectionName(type),
    chords: [],
    melodies: [],
  };
}

function defaultSectionName(type: SectionType): string {
  const names: Record<SectionType, string> = {
    intro: 'Intro',
    verse: 'Estrofa',
    'pre-chorus': 'Pre-estribillo',
    chorus: 'Estribillo',
    bridge: 'Puente',
    solo: 'Solo',
    outro: 'Outro',
    custom: 'Sección',
  };
  return names[type];
}

/** Añade una sección a la canción y la incluye al final del arreglo. */
export function addSection(song: Song, section: Section): Song {
  return {
    ...song,
    sections: [...song.sections, section],
    arrangement: [...song.arrangement, section.id],
  };
}

/** Rellena una sección con una progresión de acordes (n pulsos cada uno). */
export function setSectionChords(
  section: Section,
  chords: Chord[],
  beatsEach = 4,
): Section {
  return {
    ...section,
    chords: chords.map((chord) => ({ chord, beats: beatsEach })),
  };
}

/** Duración total de una sección en pulsos. */
export function sectionBeats(section: Section): number {
  return section.chords.reduce((sum, slot) => sum + slot.beats, 0);
}

/** Duración total de la canción (según el arreglo) en pulsos. */
export function songBeats(song: Song): number {
  const byId = new Map(song.sections.map((s) => [s.id, s]));
  return song.arrangement.reduce((sum, id) => {
    const sec = byId.get(id);
    return sum + (sec ? sectionBeats(sec) : 0);
  }, 0);
}

/** Duración aproximada de la canción en segundos, según el tempo. */
export function songSeconds(song: Song): number {
  return (songBeats(song) / song.tempo) * 60;
}

/** Tonalidad efectiva de una sección (la suya propia o la de la canción). */
export function sectionKey(song: Song, section: Section): Key {
  return section.key ?? song.key;
}

/** Construye una `Progression` reproducible/analizable a partir de una sección. */
export function sectionProgression(song: Song, section: Section): Progression {
  const k = sectionKey(song, section);
  const chords = section.chords.map((slot) => slot.chord);
  return { key: k, chords, romans: romansFromProgression(k, chords) };
}

/** Devuelve las secciones en el orden del arreglo (repeticiones incluidas). */
export function arrangedSections(song: Song): Section[] {
  const byId = new Map(song.sections.map((s) => [s.id, s]));
  return song.arrangement
    .map((id) => byId.get(id))
    .filter((s): s is Section => s !== undefined);
}

// --- Mutaciones inmutables (devuelven una nueva canción) -------------------

/** Reemplaza una sección por su versión actualizada (por id). */
export function updateSection(song: Song, section: Section): Song {
  return {
    ...song,
    sections: song.sections.map((s) => (s.id === section.id ? section : s)),
  };
}

/** Elimina una sección y todas sus apariciones en el arreglo. */
export function removeSection(song: Song, sectionId: string): Song {
  return {
    ...song,
    sections: song.sections.filter((s) => s.id !== sectionId),
    arrangement: song.arrangement.filter((id) => id !== sectionId),
  };
}

/** Duplica una sección (nuevo id) y la inserta tras la original en el arreglo. */
export function duplicateSection(song: Song, sectionId: string): Song {
  const original = song.sections.find((s) => s.id === sectionId);
  if (!original) return song;
  const copy: Section = {
    ...original,
    id: genId('sec'),
    name: `${original.name} (copia)`,
    chords: original.chords.map((c) => ({ ...c })),
    melodies: original.melodies.map((m) => ({ ...m })),
    drums: original.drums ? cloneDrumPattern(original.drums) : undefined,
  };
  const at = song.arrangement.lastIndexOf(sectionId);
  const arrangement = [...song.arrangement];
  arrangement.splice(at + 1, 0, copy.id);
  return { ...song, sections: [...song.sections, copy], arrangement };
}

/** Mueve una posición del arreglo (índice) en una dirección (-1 sube, +1 baja). */
export function moveInArrangement(song: Song, index: number, dir: -1 | 1): Song {
  const target = index + dir;
  if (target < 0 || target >= song.arrangement.length) return song;
  const arrangement = [...song.arrangement];
  [arrangement[index], arrangement[target]] = [arrangement[target]!, arrangement[index]!];
  return { ...song, arrangement };
}

/** Quita la entrada del arreglo en la posición dada (no borra la sección). */
export function removeFromArrangement(song: Song, index: number): Song {
  return { ...song, arrangement: song.arrangement.filter((_, i) => i !== index) };
}

/** Añade una referencia de sección al final del arreglo (permite repetir). */
export function appendToArrangement(song: Song, sectionId: string): Song {
  return { ...song, arrangement: [...song.arrangement, sectionId] };
}

/** Serializa la canción a JSON (para guardar en disco o enviar a la nube). */
export function serializeSong(song: Song): string {
  return JSON.stringify(song, null, 2);
}

/** Reconstruye una canción desde JSON y reserva sus ids. */
export function deserializeSong(json: string): Song {
  const song = JSON.parse(json) as Song;
  reseedIds(song);
  return song;
}
