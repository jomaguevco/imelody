/**
 * Tus canciones en Explorar: las que escribes, la progresión que guardaste escuchando y las que
 * salen de analizar un vídeo. Se guardan en este equipo y se pueden exportar e importar.
 */
import { type ChordSheet, type Key, type SongbookEntry, chordSheetSections, playableSong, timedBars, noteToAscii } from '@imelody/core';

export interface UserSong extends SongbookEntry {
  origin: 'user' | 'video' | 'listen';
  /** Vídeo del que salió (id de la carpeta en Documentos\iMelody\Videos). */
  sourceId?: string;
  /** La corregiste a mano: un análisis nuevo no la pisa. */
  edited?: boolean;
  /** Versión del análisis de vídeo que la creó. */
  analysis?: number;
  created: string;
  /** Letra con acordes (descargada, abierta de un archivo o pegada). Solo en este equipo. */
  sheet?: ChordSheet;
  /** De dónde se descargó (enlace o «LRCLIB»), para poder volver a la fuente. */
  downloadedFrom?: string;
}

/** Una canción con su letra y acordes (de «Descargar»): sus acordes también se tocan en «Acordes». */
export function songFromSheet(sheet: ChordSheet, info: { title: string; artist: string; from?: string }): UserSong {
  const sections = chordSheetSections(sheet);
  return {
    id: newSongId(),
    title: info.title.trim() || 'Canción',
    artist: info.artist.trim() || 'Desconocido',
    genre: 'Descargadas',
    key: sheet.key ?? sections[0]?.bars[0]?.split(/\s+/)[0] ?? 'C',
    tempo: sheet.tempo ?? 90,
    beats: 4,
    difficulty: 2,
    capo: sheet.capo,
    strum: 'A · A R · R A R',
    sections: sections.length ? sections : [{ name: 'Canción', bars: ['C'] }],
    goodFor: ['guitar', 'piano', 'ukulele', 'bass', 'charango'],
    publicDomain: false,
    tip: 'Letra con acordes descargada: en un cifrado cada acorde ocupa un compás; ajusta el ritmo con «Editar» si hace falta.',
    origin: 'user',
    sheet,
    downloadedFrom: info.from,
    created: new Date().toISOString(),
  };
}

/** Sube cuando mejora el análisis de vídeos: las canciones creadas antes se rehacen solas. */
// 9: pulsos y compases de la red «Beat This!» (antes, sin batería, pulsos fijos a 100 BPM).
// 10: compás de 3 o 4 tiempos según la red (valses y boleros dejan de forzarse a 4/4).
export const VIDEO_ANALYSIS_VERSION = 10;

const KEY = 'imelody.songbook.user';
/** Aviso a las pestañas abiertas de que el cancionero propio cambió. */
export const USER_SONGS_EVENT = 'imelody-user-songs';

export function loadUserSongs(): UserSong[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? '[]') as UserSong[];
    return Array.isArray(list) ? list.filter((s) => s && s.id && Array.isArray(s.sections)) : [];
  } catch {
    return [];
  }
}

export function saveUserSongs(list: UserSong[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* sin almacenamiento */
  }
  window.dispatchEvent(new Event(USER_SONGS_EVENT));
}

export function upsertUserSong(song: UserSong): void {
  const list = loadUserSongs().filter((s) => s.id !== song.id);
  saveUserSongs([song, ...list]);
}

/** ¿Hay que (re)crear la canción de este vídeo? Sí si no existe o salió de un análisis viejo y no la tocaste. */
export function videoSongOutdated(id: string): boolean {
  const s = loadUserSongs().find((x) => x.id === id);
  return !s || (s.origin === 'video' && !s.edited && (s.analysis ?? 1) < VIDEO_ANALYSIS_VERSION);
}

export function removeUserSong(id: string): void {
  saveUserSongs(loadUserSongs().filter((s) => s.id !== id));
}

export const newSongId = () => `mia-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

export const keySymbol = (k: Key) => `${noteToAscii(k.tonic)}${k.mode === 'minor' ? 'm' : ''}`;

/** La canción que sale de analizar un vídeo: sus acordes en compases según el tempo detectado. */
export function songFromVideo(
  video: { id: string; title: string },
  analysis: { segments: { start: number; end: number; symbol: string }[]; bars?: { bar: string }[]; bpm: number | null; key: Key | null; beatsPerBar?: number },
): UserSong | null {
  const bpm = analysis.bpm ?? 100;
  // Partes de la canción (A, B… con repeticiones) en vez de bloques de 8 compases.
  const bars = (analysis.bars?.length ? analysis.bars : timedBars(analysis.segments, bpm, analysis.beatsPerBar ?? 4)).map((b) => b.bar);
  if (!bars.length) return null;
  const { sections } = playableSong(bars);
  return {
    id: `video-${video.id}`,
    title: video.title,
    artist: 'Analizada de un vídeo',
    genre: 'De tus vídeos',
    key: analysis.key ? keySymbol(analysis.key) : 'C',
    tempo: Math.round(bpm),
    beats: analysis.beatsPerBar ?? 4,
    difficulty: 2,
    strum: 'A · A R · R A R',
    sections,
    goodFor: ['guitar', 'piano', 'ukulele', 'bass', 'charango'],
    publicDomain: false,
    tip: 'Acordes detectados automáticamente del audio: revísalos con «Editar» si alguno no cuadra.',
    origin: 'video',
    sourceId: video.id,
    analysis: VIDEO_ANALYSIS_VERSION,
    created: new Date().toISOString(),
  };
}
