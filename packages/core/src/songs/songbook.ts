/**
 * Cancionero para explorar y tocar: progresiones de canciones conocidas y ejercicios, y la
 * melodía nota a nota de las que son de dominio público.
 *
 * De las canciones con derechos de autor solo se guarda la progresión de acordes (las
 * progresiones no tienen derechos; las letras y las melodías sí): ni letra ni melodía.
 */
import { type Chord, parseChordSymbol } from '../theory/chord.js';
import { fromMidi } from '../theory/note.js';
import type { MelodyNote } from '../melody/generator.js';

export interface SongbookSection {
  name: string;
  /** Un compás por elemento; varios acordes en un compás se reparten a partes iguales. */
  bars: string[];
  /** Veces que se toca la sección seguida. */
  repeat?: number;
}

export interface SongbookEntry {
  id: string;
  title: string;
  artist: string;
  year?: number;
  genre: string;
  /** Tonalidad tal como suena (con la cejilla puesta, si la lleva). */
  key: string;
  tempo: number;
  beats: number;
  /** 1 fácil, 2 intermedia, 3 avanzada (por los acordes: cejillas, cambios rápidos). */
  difficulty: 1 | 2 | 3;
  /** Cejilla recomendada para tocarla con las formas escritas. */
  capo?: number;
  /** Rasgueo sugerido: A = abajo, R = arriba, · = no tocar. */
  strum?: string;
  sections: SongbookSection[];
  /**
   * Melodía (solo dominio público): compases separados por "|", notas "Nota:duración" en
   * negras, "R" para silencio. Ej.: "E4 E4 F4 G4 | G4:2 R:2".
   */
  melody?: string;
  /** Instrumentos para los que es especialmente buena. */
  goodFor: string[];
  publicDomain: boolean;
  tip?: string;
}

export const SONGBOOK: SongbookEntry[] = [
  /* --- Dominio público: con melodía --- */
  {
    id: 'oda-alegria', title: 'Oda a la alegría', artist: 'L. van Beethoven (9.ª sinfonía)', year: 1824, genre: 'Clásica', key: 'C', tempo: 100, beats: 4, difficulty: 1,
    strum: 'A · A · A · A ·',
    sections: [{ name: 'Tema', bars: ['C', 'G', 'C', 'G', 'C', 'G', 'C', 'G C'] }],
    melody: 'E4 E4 F4 G4 | G4 F4 E4 D4 | C4 C4 D4 E4 | E4:1.5 D4:0.5 D4:2 | E4 E4 F4 G4 | G4 F4 E4 D4 | C4 C4 D4 E4 | D4:1.5 C4:0.5 C4:2',
    goodFor: ['piano', 'violin', 'guitar', 'ukulele', 'charango'], publicDomain: true,
    tip: 'La melodía casi solo se mueve por grados vecinos: ideal para empezar a leer.',
  },
  {
    id: 'estrellita', title: 'Estrellita, ¿dónde estás?', artist: 'Tradicional (variaciones de Mozart)', year: 1761, genre: 'Infantil', key: 'C', tempo: 96, beats: 4, difficulty: 1,
    strum: 'A · A · A · A ·',
    sections: [{ name: 'Canción', bars: ['C', 'F C', 'F C', 'G C', 'C F', 'C G', 'C F', 'C G', 'C', 'F C', 'F C', 'G C'] }],
    melody: 'C4 C4 G4 G4 | A4 A4 G4:2 | F4 F4 E4 E4 | D4 D4 C4:2 | G4 G4 F4 F4 | E4 E4 D4:2 | G4 G4 F4 F4 | E4 E4 D4:2 | C4 C4 G4 G4 | A4 A4 G4:2 | F4 F4 E4 E4 | D4 D4 C4:2',
    goodFor: ['piano', 'violin', 'ukulele', 'guitar', 'charango'], publicDomain: true,
  },
  {
    id: 'cumpleanos', title: 'Cumpleaños feliz', artist: 'Mildred y Patty Hill', year: 1893, genre: 'Celebración', key: 'C', tempo: 110, beats: 3, difficulty: 1,
    strum: 'A · A A',
    sections: [{ name: 'Canción', bars: ['C', 'C', 'G', 'G7', 'C', 'C', 'F', 'C G7', 'C'] }],
    melody: 'R:2 G4:0.75 G4:0.25 | A4 G4 C5 | B4:2 G4:0.75 G4:0.25 | A4 G4 D5 | C5:2 G4:0.75 G4:0.25 | G5 E5 C5 | B4 A4 F5:0.75 F5:0.25 | E5 C5 D5 | C5:3',
    goodFor: ['piano', 'violin', 'guitar', 'ukulele', 'charango'], publicDomain: true,
    tip: 'Empieza con dos notas de anacrusa antes del primer acorde.',
  },
  {
    id: 'canon', title: 'Canon en Re', artist: 'J. Pachelbel', year: 1680, genre: 'Clásica', key: 'D', tempo: 60, beats: 4, difficulty: 2,
    strum: 'A · · · A · · ·',
    sections: [{ name: 'Tema', bars: ['D A', 'Bm F#m', 'G D', 'G A', 'D A', 'Bm F#m', 'G D', 'G A'] }],
    melody: 'F#5:2 E5:2 | D5:2 C#5:2 | B4:2 A4:2 | B4:2 C#5:2 | D5 C#5 B4 A4 | G4 F#4 G4 E4 | F#5:2 E5:2 | D5:4',
    goodFor: ['violin', 'piano', 'guitar'], publicDomain: true,
    tip: 'El bajo repite siempre los mismos ocho acordes: aprende la progresión y luego improvisa encima.',
  },
  {
    id: 'amazing-grace', title: 'Amazing Grace', artist: 'J. Newton (himno tradicional)', year: 1779, genre: 'Gospel', key: 'G', tempo: 80, beats: 3, difficulty: 1,
    strum: 'A A A',
    sections: [{ name: 'Estrofa', bars: ['G', 'G', 'C', 'G', 'G', 'G', 'D', 'D', 'G', 'G', 'C', 'G', 'G', 'D', 'G', 'G'] }],
    goodFor: ['guitar', 'ukulele', 'piano', 'charango'], publicDomain: true,
  },
  {
    id: 'la-bamba', title: 'La Bamba', artist: 'Tradicional mexicano (versión de Ritchie Valens)', year: 1958, genre: 'Rock / son jarocho', key: 'C', tempo: 150, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [{ name: 'Todo el tema', bars: ['C F', 'G', 'C F', 'G'], repeat: 4 }],
    goodFor: ['guitar', 'ukulele', 'charango', 'bass'], publicDomain: true,
    tip: 'Tres acordes rápidos: practica el cambio de F a G sin parar el rasgueo.',
  },
  {
    id: 'guantanamera', title: 'Guantanamera', artist: 'Joseíto Fernández (tradicional cubano)', genre: 'Son cubano', key: 'G', tempo: 120, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Intro', bars: ['G C', 'D', 'G C', 'D'], repeat: 2 },
      { name: 'Estrofa', bars: ['G C', 'D', 'G C', 'D'], repeat: 4 },
      { name: 'Estribillo', bars: ['G C', 'D', 'G C', 'D'], repeat: 4 },
      { name: 'Estrofa', bars: ['G C', 'D', 'G C', 'D'], repeat: 4 },
      { name: 'Estribillo', bars: ['G C', 'D', 'G C', 'D'], repeat: 4 },
      { name: 'Estrofa', bars: ['G C', 'D', 'G C', 'D'], repeat: 4 },
      { name: 'Estribillo', bars: ['G C', 'D', 'G C', 'D'], repeat: 4 },
      { name: 'Final', bars: ['G C', 'D', 'G'] },
    ],
    goodFor: ['guitar', 'ukulele', 'charango', 'bass'], publicDomain: false,
  },

  /* --- Canciones conocidas: solo progresión --- */
  {
    id: 'let-it-be', title: 'Let It Be', artist: 'The Beatles', year: 1970, genre: 'Pop / rock', key: 'C', tempo: 72, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Intro', bars: ['C G', 'Am F', 'C G', 'F C'] },
      { name: 'Estrofa', bars: ['C G', 'Am F', 'C G', 'F C'], repeat: 2 },
      { name: 'Estribillo', bars: ['Am G', 'F C', 'C G', 'F C'] },
      { name: 'Estrofa', bars: ['C G', 'Am F', 'C G', 'F C'], repeat: 2 },
      { name: 'Estribillo', bars: ['Am G', 'F C', 'C G', 'F C'], repeat: 2 },
      { name: 'Interludio', bars: ['F C/E', 'Dm7 C', 'Bb F/A', 'G F', 'C'] },
      { name: 'Solo', bars: ['C G', 'Am F', 'C G', 'F C'], repeat: 2 },
      { name: 'Estribillo', bars: ['Am G', 'F C', 'C G', 'F C'] },
      { name: 'Estrofa', bars: ['C G', 'Am F', 'C G', 'F C'], repeat: 2 },
      { name: 'Estribillo', bars: ['Am G', 'F C', 'C G', 'F C'], repeat: 2 },
      { name: 'Final', bars: ['F C/E', 'Dm7 C', 'Bb F/A', 'G F', 'C'] },
    ],
    goodFor: ['piano', 'guitar', 'ukulele'], publicDomain: false,
  },
  {
    id: 'knockin', title: "Knockin' on Heaven's Door", artist: 'Bob Dylan', year: 1973, genre: 'Folk rock', key: 'G', tempo: 68, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Intro', bars: ['G', 'D', 'Am', 'Am', 'G', 'D', 'C', 'C'] },
      { name: 'Estrofa', bars: ['G', 'D', 'Am', 'Am', 'G', 'D', 'C', 'C'], repeat: 2 },
      { name: 'Estribillo', bars: ['G', 'D', 'Am', 'Am', 'G', 'D', 'C', 'C'], repeat: 2 },
      { name: 'Estrofa', bars: ['G', 'D', 'Am', 'Am', 'G', 'D', 'C', 'C'], repeat: 2 },
      { name: 'Estribillo', bars: ['G', 'D', 'Am', 'Am', 'G', 'D', 'C', 'C'], repeat: 2 },
      { name: 'Final', bars: ['G', 'D', 'Am', 'Am', 'G', 'D', 'C', 'C', 'G'] },
    ],
    goodFor: ['guitar', 'ukulele', 'charango', 'bass'], publicDomain: false,
  },
  {
    id: 'stand-by-me', title: 'Stand by Me', artist: 'Ben E. King', year: 1961, genre: 'Soul', key: 'A', tempo: 118, beats: 4, difficulty: 2,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Intro', bars: ['A', 'A', 'F#m', 'F#m', 'D', 'E', 'A', 'A'] },
      { name: 'Estrofa', bars: ['A', 'A', 'F#m', 'F#m', 'D', 'E', 'A', 'A'], repeat: 2 },
      { name: 'Estribillo', bars: ['A', 'A', 'F#m', 'F#m', 'D', 'E', 'A', 'A'], repeat: 2 },
      { name: 'Estrofa', bars: ['A', 'A', 'F#m', 'F#m', 'D', 'E', 'A', 'A'], repeat: 2 },
      { name: 'Estribillo', bars: ['A', 'A', 'F#m', 'F#m', 'D', 'E', 'A', 'A'], repeat: 2 },
      { name: 'Solo', bars: ['A', 'A', 'F#m', 'F#m', 'D', 'E', 'A', 'A'], repeat: 2 },
      { name: 'Estribillo', bars: ['A', 'A', 'F#m', 'F#m', 'D', 'E', 'A', 'A'], repeat: 2 },
      { name: 'Final', bars: ['A', 'A', 'F#m', 'F#m', 'D', 'E', 'A', 'A'] },
    ],
    goodFor: ['bass', 'guitar', 'piano', 'ukulele'], publicDomain: false,
    tip: 'El bajo es famoso: toca las notas de cada acorde una a una.',
  },
  {
    id: 'despacito', title: 'Despacito', artist: 'Luis Fonsi', year: 2017, genre: 'Reguetón / pop latino', key: 'Bm', tempo: 89, beats: 4, difficulty: 2,
    strum: 'A · · A · · A ·',
    sections: [
      { name: 'Intro', bars: ['Bm', 'G', 'D', 'A'], repeat: 2 },
      { name: 'Estrofa', bars: ['Bm', 'G', 'D', 'A'], repeat: 4 },
      { name: 'Pre-estribillo', bars: ['Bm', 'G', 'D', 'A'], repeat: 2 },
      { name: 'Estribillo', bars: ['Bm', 'G', 'D', 'A'], repeat: 4 },
      { name: 'Estrofa 2', bars: ['Bm', 'G', 'D', 'A'], repeat: 4 },
      { name: 'Pre-estribillo', bars: ['Bm', 'G', 'D', 'A'], repeat: 2 },
      { name: 'Estribillo', bars: ['Bm', 'G', 'D', 'A'], repeat: 4 },
      { name: 'Puente', bars: ['Bm', 'G', 'D', 'A'], repeat: 2 },
      { name: 'Estribillo', bars: ['Bm', 'G', 'D', 'A'], repeat: 4 },
      { name: 'Final', bars: ['Bm', 'G', 'D', 'A'], repeat: 2 },
    ],
    goodFor: ['guitar', 'ukulele', 'charango', 'piano'], publicDomain: false,
    tip: 'El rasgueo de reguetón: tres golpes que dejan hueco (tresillo) por compás.',
  },
  {
    id: 'riptide', title: 'Riptide', artist: 'Vance Joy', year: 2013, genre: 'Indie folk', key: 'Am', tempo: 101, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Intro', bars: ['Am', 'G', 'C', 'C'], repeat: 2 },
      { name: 'Estrofa', bars: ['Am', 'G', 'C', 'C'], repeat: 4 },
      { name: 'Estribillo', bars: ['Am', 'G', 'C', 'C'], repeat: 4 },
      { name: 'Estrofa', bars: ['Am', 'G', 'C', 'C'], repeat: 4 },
      { name: 'Estribillo', bars: ['Am', 'G', 'C', 'C'], repeat: 4 },
      { name: 'Puente', bars: ['Am', 'G', 'C', 'F'], repeat: 4 },
      { name: 'Estribillo', bars: ['Am', 'G', 'C', 'C'], repeat: 6 },
      { name: 'Final', bars: ['Am', 'G', 'C'] },
    ],
    goodFor: ['ukulele', 'guitar', 'charango'], publicDomain: false,
  },
  {
    id: 'im-yours', title: "I'm Yours", artist: 'Jason Mraz', year: 2008, genre: 'Pop', key: 'B', tempo: 151, beats: 4, difficulty: 1, capo: 4,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Intro', bars: ['C', 'G', 'Am', 'F'], repeat: 2 },
      { name: 'Estrofa', bars: ['C', 'G', 'Am', 'F'], repeat: 4 },
      { name: 'Pre-estribillo', bars: ['C', 'G', 'Am', 'F'], repeat: 2 },
      { name: 'Estribillo', bars: ['C', 'G', 'Am', 'F'], repeat: 2 },
      { name: 'Interludio', bars: ['C', 'G', 'Am', 'F'], repeat: 2 },
      { name: 'Estrofa', bars: ['C', 'G', 'Am', 'F'], repeat: 4 },
      { name: 'Pre-estribillo', bars: ['C', 'G', 'Am', 'F'], repeat: 2 },
      { name: 'Estribillo', bars: ['C', 'G', 'Am', 'F'], repeat: 2 },
      { name: 'Puente', bars: ['C', 'G', 'Am', 'F'], repeat: 4 },
      { name: 'Estribillo', bars: ['C', 'G', 'Am', 'F'], repeat: 4 },
      { name: 'Final', bars: ['C', 'G', 'Am', 'F', 'C'] },
    ],
    goodFor: ['ukulele', 'guitar'], publicDomain: false,
    tip: 'Con cejilla en el 4.º traste y formas de Do. Sin cejilla suena en Do.',
  },
  {
    id: 'hallelujah', title: 'Hallelujah', artist: 'Leonard Cohen', year: 1984, genre: 'Folk', key: 'C', tempo: 56, beats: 3, difficulty: 1,
    strum: 'A A R A R',
    sections: [
      { name: 'Intro', bars: ['C', 'Am', 'C', 'Am'] },
      { name: 'Estrofa', bars: ['C', 'Am', 'C', 'Am', 'F', 'G', 'C', 'G', 'C', 'F', 'G', 'Am', 'F', 'G', 'E7', 'Am'] },
      { name: 'Estribillo', bars: ['F', 'Am', 'F', 'C', 'G', 'C'] },
      { name: 'Estrofa', bars: ['C', 'Am', 'C', 'Am', 'F', 'G', 'C', 'G', 'C', 'F', 'G', 'Am', 'F', 'G', 'E7', 'Am'] },
      { name: 'Estribillo', bars: ['F', 'Am', 'F', 'C', 'G', 'C'] },
      { name: 'Estrofa', bars: ['C', 'Am', 'C', 'Am', 'F', 'G', 'C', 'G', 'C', 'F', 'G', 'Am', 'F', 'G', 'E7', 'Am'] },
      { name: 'Estribillo', bars: ['F', 'Am', 'F', 'C', 'G', 'C'] },
      { name: 'Estrofa', bars: ['C', 'Am', 'C', 'Am', 'F', 'G', 'C', 'G', 'C', 'F', 'G', 'Am', 'F', 'G', 'E7', 'Am'] },
      { name: 'Estribillo', bars: ['F', 'Am', 'F', 'C', 'G', 'C'], repeat: 2 },
    ],
    goodFor: ['guitar', 'piano', 'ukulele'], publicDomain: false,
  },
  {
    id: 'wonderwall', title: 'Wonderwall', artist: 'Oasis', year: 1995, genre: 'Britpop', key: 'F#m', tempo: 87, beats: 4, difficulty: 2, capo: 2,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Intro', bars: ['Em7 G', 'Dsus4 Asus4'], repeat: 4 },
      { name: 'Estrofa', bars: ['Em7 G', 'Dsus4 Asus4'], repeat: 8 },
      { name: 'Pre-estribillo', bars: ['C D', 'Em7', 'C D', 'Em7', 'C D', 'G D/F#', 'Em7', 'Asus4'] },
      { name: 'Estribillo', bars: ['C Em7', 'G Em7', 'C Em7', 'G Em7'] },
      { name: 'Estrofa', bars: ['Em7 G', 'Dsus4 Asus4'], repeat: 4 },
      { name: 'Pre-estribillo', bars: ['C D', 'Em7', 'C D', 'Em7', 'C D', 'G D/F#', 'Em7', 'Asus4'] },
      { name: 'Estribillo', bars: ['C Em7', 'G Em7', 'C Em7', 'G Em7'], repeat: 2 },
      { name: 'Final', bars: ['C Em7', 'G Em7', 'C Em7', 'G Em7', 'Em7 G', 'Dsus4 Asus4', 'Em7'] },
    ],
    goodFor: ['guitar'], publicDomain: false,
    tip: 'Con cejilla en el 2.º traste. Los dedos 3 y 4 se quedan fijos en las cuerdas 1 y 2 (el último es un A7sus4: Asus4 con la 3.ª cuerda al aire).',
  },
  {
    id: 'zombie', title: 'Zombie', artist: 'The Cranberries', year: 1994, genre: 'Rock alternativo', key: 'Em', tempo: 84, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Intro', bars: ['Em', 'C', 'G', 'D/F#'], repeat: 2 },
      { name: 'Estrofa', bars: ['Em', 'C', 'G', 'D/F#'], repeat: 4 },
      { name: 'Estribillo', bars: ['Em', 'C', 'G', 'D/F#'], repeat: 4 },
      { name: 'Interludio', bars: ['Em', 'C', 'G', 'D/F#'], repeat: 2 },
      { name: 'Estrofa', bars: ['Em', 'C', 'G', 'D/F#'], repeat: 4 },
      { name: 'Estribillo', bars: ['Em', 'C', 'G', 'D/F#'], repeat: 4 },
      { name: 'Solo', bars: ['Em', 'C', 'G', 'D/F#'], repeat: 4 },
      { name: 'Estribillo', bars: ['Em', 'C', 'G', 'D/F#'], repeat: 4 },
      { name: 'Final', bars: ['Em', 'C', 'G', 'D/F#', 'Em'] },
    ],
    goodFor: ['guitar', 'bass', 'piano'], publicDomain: false,
  },
  {
    id: 'hotel-california', title: 'Hotel California', artist: 'Eagles', year: 1976, genre: 'Rock', key: 'Bm', tempo: 74, beats: 4, difficulty: 3,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Intro', bars: ['Bm', 'F#', 'A', 'E', 'G', 'D', 'Em', 'F#'], repeat: 2 },
      { name: 'Estrofa', bars: ['Bm', 'F#', 'A', 'E', 'G', 'D', 'Em', 'F#'], repeat: 2 },
      { name: 'Estribillo', bars: ['G', 'D', 'F#', 'Bm', 'G', 'D', 'Em', 'F#'] },
      { name: 'Estrofa', bars: ['Bm', 'F#', 'A', 'E', 'G', 'D', 'Em', 'F#'], repeat: 2 },
      { name: 'Estribillo', bars: ['G', 'D', 'F#', 'Bm', 'G', 'D', 'Em', 'F#'] },
      { name: 'Estrofa', bars: ['Bm', 'F#', 'A', 'E', 'G', 'D', 'Em', 'F#'], repeat: 4 },
      { name: 'Solo', bars: ['Bm', 'F#', 'A', 'E', 'G', 'D', 'Em', 'F#'], repeat: 6 },
    ],
    goodFor: ['guitar', 'bass'], publicDomain: false,
    tip: 'Cejillas en Bm y F#: si cuestan, ponte la cejilla en el 7.º traste y toca con formas de Em.',
  },
  {
    id: 'no-woman', title: 'No Woman, No Cry', artist: 'Bob Marley & The Wailers', year: 1974, genre: 'Reggae', key: 'C', tempo: 78, beats: 4, difficulty: 1,
    strum: '· A · A · A · A',
    sections: [
      { name: 'Intro', bars: ['C G', 'Am F', 'C F', 'C G'], repeat: 2 },
      { name: 'Estribillo', bars: ['C G', 'Am F', 'C F', 'C G'], repeat: 2 },
      { name: 'Estrofa', bars: ['C G', 'Am F', 'C F', 'C G'], repeat: 4 },
      { name: 'Estribillo', bars: ['C G', 'Am F', 'C F', 'C G'], repeat: 2 },
      { name: 'Estrofa 2', bars: ['C G', 'Am F', 'C F', 'C G'], repeat: 4 },
      { name: 'Puente', bars: ['C G', 'Am F', 'C F', 'C G'], repeat: 4 },
      { name: 'Estribillo', bars: ['C G', 'Am F', 'C F', 'C G'], repeat: 2 },
      { name: 'Solo', bars: ['C G', 'Am F', 'C F', 'C G'], repeat: 2 },
      { name: 'Estrofa', bars: ['C G', 'Am F', 'C F', 'C G'], repeat: 4 },
      { name: 'Estribillo', bars: ['C G', 'Am F', 'C F', 'C G'], repeat: 4 },
      { name: 'Final', bars: ['C G', 'Am F', 'C F', 'C G', 'C'] },
    ],
    goodFor: ['guitar', 'ukulele', 'piano', 'bass'], publicDomain: false,
    tip: 'Reggae: el rasgueo va en los contratiempos (entre los pulsos).',
  },
  {
    id: 'hey-jude', title: 'Hey Jude', artist: 'The Beatles', year: 1968, genre: 'Pop / rock', key: 'F', tempo: 74, beats: 4, difficulty: 2,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Estrofa', bars: ['F', 'C', 'C7', 'F', 'Bb', 'F', 'C7', 'F'], repeat: 2 },
      { name: 'Puente', bars: ['F7', 'Bb Bb/A', 'Gm7', 'C7', 'F', 'F7', 'Bb Bb/A', 'Gm7', 'C7', 'F', 'F7', 'C7'] },
      { name: 'Estrofa', bars: ['F', 'C', 'C7', 'F', 'Bb', 'F', 'C7', 'F'] },
      { name: 'Puente', bars: ['F7', 'Bb Bb/A', 'Gm7', 'C7', 'F', 'F7', 'Bb Bb/A', 'Gm7', 'C7', 'F', 'F7', 'C7'] },
      { name: 'Estrofa', bars: ['F', 'C', 'C7', 'F', 'Bb', 'F', 'C7', 'F'] },
      { name: 'Final', bars: ['F', 'Eb', 'Bb', 'F'], repeat: 16 },
    ],
    goodFor: ['piano', 'guitar', 'ukulele'], publicDomain: false,
  },
  {
    id: 'imagine', title: 'Imagine', artist: 'John Lennon', year: 1971, genre: 'Pop', key: 'C', tempo: 75, beats: 4, difficulty: 1,
    strum: 'A · A A · A A ·',
    sections: [
      { name: 'Intro', bars: ['C Cmaj7', 'F', 'C Cmaj7', 'F'] },
      { name: 'Estrofa', bars: ['C Cmaj7', 'F', 'C Cmaj7', 'F'], repeat: 2 },
      { name: 'Pre-estribillo', bars: ['F Am', 'Dm F', 'G', 'G7'] },
      { name: 'Estrofa', bars: ['C Cmaj7', 'F', 'C Cmaj7', 'F'], repeat: 2 },
      { name: 'Pre-estribillo', bars: ['F Am', 'Dm F', 'G', 'G7'] },
      { name: 'Estribillo', bars: ['F G', 'C E7', 'F G', 'C E7', 'F G', 'C E7', 'F G', 'C'] },
      { name: 'Estrofa', bars: ['C Cmaj7', 'F', 'C Cmaj7', 'F'], repeat: 2 },
      { name: 'Pre-estribillo', bars: ['F Am', 'Dm F', 'G', 'G7'] },
      { name: 'Estribillo', bars: ['F G', 'C E7', 'F G', 'C E7', 'F G', 'C E7', 'F G', 'C'] },
    ],
    goodFor: ['piano', 'guitar', 'ukulele'], publicDomain: false,
  },
  {
    id: 'sweet-home', title: 'Sweet Home Alabama', artist: 'Lynyrd Skynyrd', year: 1974, genre: 'Rock sureño', key: 'D', tempo: 98, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Intro', bars: ['D C', 'G', 'D C', 'G'], repeat: 2 },
      { name: 'Estrofa', bars: ['D C', 'G', 'D C', 'G'], repeat: 4 },
      { name: 'Estribillo', bars: ['D C', 'G', 'D C', 'G'], repeat: 2 },
      { name: 'Interludio', bars: ['D C', 'G', 'D C', 'G'], repeat: 2 },
      { name: 'Estrofa', bars: ['D C', 'G', 'D C', 'G'], repeat: 4 },
      { name: 'Estribillo', bars: ['D C', 'G', 'D C', 'G'], repeat: 2 },
      { name: 'Solo', bars: ['D C', 'G', 'D C', 'G'], repeat: 4 },
      { name: 'Estrofa', bars: ['D C', 'G', 'D C', 'G'], repeat: 4 },
      { name: 'Estribillo', bars: ['D C', 'G', 'D C', 'G'], repeat: 2 },
      { name: 'Estrofa', bars: ['D C', 'G', 'D C', 'G'], repeat: 4 },
      { name: 'Estribillo', bars: ['D C', 'G', 'D C', 'G'], repeat: 4 },
      { name: 'Solo', bars: ['D C', 'G', 'D C', 'G'], repeat: 4 },
    ],
    goodFor: ['guitar', 'bass'], publicDomain: false,
  },
  {
    id: 'teen-spirit', title: 'Smells Like Teen Spirit', artist: 'Nirvana', year: 1991, genre: 'Grunge', key: 'F', tempo: 117, beats: 4, difficulty: 2,
    strum: 'A A R R A A R R',
    sections: [
      { name: 'Intro', bars: ['F5 Bb5', 'Ab5 Db5'], repeat: 8 },
      { name: 'Estrofa', bars: ['F5 Bb5', 'Ab5 Db5'], repeat: 4 },
      { name: 'Pre-estribillo', bars: ['F5 Bb5', 'Ab5 Db5'], repeat: 2 },
      { name: 'Estribillo', bars: ['F5 Bb5', 'Ab5 Db5'], repeat: 4 },
      { name: 'Interludio', bars: ['F5 Bb5', 'Ab5 Db5'], repeat: 2 },
      { name: 'Estrofa', bars: ['F5 Bb5', 'Ab5 Db5'], repeat: 4 },
      { name: 'Pre-estribillo', bars: ['F5 Bb5', 'Ab5 Db5'], repeat: 2 },
      { name: 'Estribillo', bars: ['F5 Bb5', 'Ab5 Db5'], repeat: 4 },
      { name: 'Solo', bars: ['F5 Bb5', 'Ab5 Db5'], repeat: 4 },
      { name: 'Estrofa', bars: ['F5 Bb5', 'Ab5 Db5'], repeat: 4 },
      { name: 'Pre-estribillo', bars: ['F5 Bb5', 'Ab5 Db5'], repeat: 2 },
      { name: 'Estribillo', bars: ['F5 Bb5', 'Ab5 Db5'], repeat: 4 },
      { name: 'Final', bars: ['F5 Bb5', 'Ab5 Db5'], repeat: 4 },
    ],
    goodFor: ['guitar', 'bass'], publicDomain: false,
    tip: 'Acordes de quinta (power chords): misma forma moviéndose por el mástil, con distorsión.',
  },
  {
    id: 'rainbow', title: 'Somewhere over the Rainbow', artist: "Israel Kamakawiwo'ole", year: 1993, genre: 'Pop hawaiano', key: 'C', tempo: 84, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Intro', bars: ['C', 'Em', 'Am', 'F', 'C', 'G', 'Am', 'F'] },
      { name: 'Estrofa', bars: ['C', 'Em', 'Am', 'F', 'C', 'G', 'Am', 'F'], repeat: 2 },
      { name: 'Puente', bars: ['C', 'G', 'Am', 'F', 'C', 'G', 'Am', 'F'] },
      { name: 'Estrofa', bars: ['C', 'Em', 'Am', 'F', 'C', 'G', 'Am', 'F'] },
      { name: 'Estrofa 2', bars: ['C', 'Em', 'F', 'C', 'E7', 'Am', 'F', 'G', 'Am', 'F'] },
      { name: 'Estrofa 3', bars: ['C', 'Em', 'F', 'C', 'E7', 'Am', 'F', 'G', 'C', 'C'] },
      { name: 'Puente 2', bars: ['G', 'C', 'G', 'C', 'F', 'C', 'F', 'C', 'F', 'C', 'Dm', 'G'] },
      { name: 'Estrofa 2', bars: ['C', 'Em', 'F', 'C', 'E7', 'Am', 'F', 'G', 'Am', 'F'] },
      { name: 'Puente', bars: ['C', 'G', 'Am', 'F', 'C', 'G', 'Am', 'F'] },
      { name: 'Estrofa', bars: ['C', 'Em', 'Am', 'F', 'C', 'G', 'Am', 'F'] },
      { name: 'Final', bars: ['C', 'Em', 'Am', 'F', 'C', 'G', 'Am', 'F', 'C'] },
    ],
    goodFor: ['ukulele', 'guitar', 'charango'], publicDomain: false,
  },
  {
    id: 'perfect', title: 'Perfect', artist: 'Ed Sheeran', year: 2017, genre: 'Pop', key: 'Ab', tempo: 63, beats: 3, difficulty: 1, capo: 1,
    strum: 'A A R A R',
    sections: [
      { name: 'Intro', bars: ['G', 'Em', 'C', 'D'] },
      { name: 'Estrofa', bars: ['G', 'Em', 'C', 'D'], repeat: 4 },
      { name: 'Pre-estribillo', bars: ['Em', 'C', 'G', 'D', 'Em', 'C', 'G', 'G', 'Em', 'C', 'D', 'D'] },
      { name: 'Estribillo', bars: ['Em', 'C', 'G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'C', 'D', 'G'] },
      { name: 'Estrofa', bars: ['G', 'Em', 'C', 'D'], repeat: 4 },
      { name: 'Pre-estribillo', bars: ['Em', 'C', 'G', 'D', 'Em', 'C', 'G', 'G', 'Em', 'C', 'D', 'D'] },
      { name: 'Estribillo', bars: ['Em', 'C', 'G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'C', 'D', 'G'] },
      { name: 'Estribillo', bars: ['Em', 'C', 'G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'C', 'D', 'G'] },
    ],
    goodFor: ['guitar', 'piano', 'ukulele'], publicDomain: false,
    tip: 'Cejilla en el 1.er traste con formas de Sol.',
  },

  /* --- Japón --- */
  {
    id: 'sakura', title: 'Sakura Sakura', artist: 'Canción tradicional japonesa', year: 1888, genre: 'Japonesa tradicional', key: 'Am', tempo: 66, beats: 4, difficulty: 1,
    strum: 'A · · · A · · ·',
    sections: [{ name: 'Canción', bars: ['Am', 'Am', 'Am', 'Dm', 'Am', 'E', 'Am', 'Dm', 'Am', 'E', 'Am', 'Am', 'E Dm', 'Am'] }],
    melody: 'A4 A4 B4:2 | A4 A4 B4:2 | A4 B4 C5 B4 | A4 B4:0.5 A4:0.5 F4:2 | E4 C4 E4 F4 | E4 E4:0.5 C4:0.5 B3:2 | A4 B4 C5 B4 | A4 B4:0.5 A4:0.5 F4:2 | E4 C4 E4 F4 | E4 E4:0.5 C4:0.5 B3:2 | A4 A4 B4:2 | A4 A4 B4:2 | E4 F4 B4:0.5 A4:0.5 F4 | E4:4',
    goodFor: ['violin', 'piano', 'guitar', 'ukulele', 'charango'], publicDomain: true,
    tip: 'Escala japonesa miyako-bushi (La, Si, Do, Mi, Fa): sin Sol ni Re. La armonía es una sugerencia occidental.',
  },
  {
    id: 'odo', title: 'Progresión real japonesa (王道進行)', artist: 'Ejercicio · J-pop y anime', genre: 'J-pop / anime', key: 'C', tempo: 120, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [{ name: 'Vuelta', bars: ['F', 'G', 'Em', 'Am'], repeat: 4 }],
    goodFor: ['guitar', 'piano', 'ukulele', 'bass', 'charango'], publicDomain: true,
    tip: 'IV–V–iii–vi, la progresión más usada en estribillos de J-pop y openings de anime. Pruébala con cejilla en otros tonos.',
  },
  {
    id: 'komuro', title: 'Progresión Komuro (小室進行)', artist: 'Ejercicio · J-pop de los 90', genre: 'J-pop / anime', key: 'Am', tempo: 128, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [{ name: 'Vuelta', bars: ['Am', 'F', 'G', 'C'], repeat: 4 }],
    goodFor: ['guitar', 'piano', 'ukulele', 'bass'], publicDomain: true,
    tip: 'vi–IV–V–I, la firma del productor Tetsuya Komuro: suena épica y nostálgica a la vez.',
  },
  {
    id: 'marusa', title: 'Progresión Marunouchi Sadistic (丸サ進行)', artist: 'Ejercicio · city pop y J-pop', genre: 'J-pop / anime', key: 'C', tempo: 96, beats: 4, difficulty: 2,
    strum: 'A · · R · R A ·',
    sections: [{ name: 'Vuelta', bars: ['Fmaj7', 'E7', 'Am7', 'Gm7 C7'], repeat: 4 }],
    goodFor: ['piano', 'guitar', 'bass'], publicDomain: true,
    tip: 'IVmaj7–III7–vim7–(v7–I7): el sonido jazzy del city pop. Se llama así por la canción de Ringo Sheena.',
  },

  /* --- Rock y pop --- */
  {
    id: 'creep', title: 'Creep', artist: 'Radiohead', year: 1992, genre: 'Rock alternativo', key: 'G', tempo: 92, beats: 4, difficulty: 2,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Intro', bars: ['G', 'B', 'C', 'Cm'] },
      { name: 'Estrofa', bars: ['G', 'B', 'C', 'Cm'], repeat: 2 },
      { name: 'Estribillo', bars: ['G', 'B', 'C', 'Cm'], repeat: 2 },
      { name: 'Estrofa', bars: ['G', 'B', 'C', 'Cm'], repeat: 2 },
      { name: 'Estribillo', bars: ['G', 'B', 'C', 'Cm'], repeat: 2 },
      { name: 'Puente', bars: ['G', 'B', 'C', 'Cm'], repeat: 2 },
      { name: 'Estrofa', bars: ['G', 'B', 'C', 'Cm'], repeat: 2 },
      { name: 'Estribillo', bars: ['G', 'B', 'C', 'Cm'], repeat: 2 },
      { name: 'Final', bars: ['G'] },
    ],
    goodFor: ['guitar', 'piano', 'bass'], publicDomain: false,
    tip: 'El paso de C a Cm (Do mayor a Do menor) es lo que le da su tristeza.',
  },
  {
    id: 'boulevard', title: 'Boulevard of Broken Dreams', artist: 'Green Day', year: 2004, genre: 'Rock / punk', key: 'Em', tempo: 83, beats: 4, difficulty: 1,
    strum: 'A · A A R A A R',
    sections: [
      { name: 'Intro', bars: ['Em', 'G', 'D', 'A'], repeat: 2 },
      { name: 'Estrofa', bars: ['Em', 'G', 'D', 'A'], repeat: 8 },
      { name: 'Estribillo', bars: ['C', 'G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'C', 'G', 'B7', 'B7'] },
      { name: 'Interludio', bars: ['Em', 'G', 'D', 'A'], repeat: 2 },
      { name: 'Estrofa', bars: ['Em', 'G', 'D', 'A'], repeat: 8 },
      { name: 'Estribillo', bars: ['C', 'G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'C', 'G', 'B7', 'B7'] },
      { name: 'Interludio', bars: ['Em', 'G', 'D', 'A'], repeat: 2 },
      { name: 'Solo', bars: ['C', 'G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'C', 'G', 'B7', 'B7'] },
      { name: 'Estrofa', bars: ['Em', 'G', 'D', 'A'], repeat: 4 },
      { name: 'Estribillo', bars: ['C', 'G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'C', 'G', 'B7', 'B7'] },
      { name: 'Final', bars: ['Em', 'G', 'D', 'A'], repeat: 2 },
    ],
    goodFor: ['guitar', 'bass'], publicDomain: false,
  },
  {
    id: 'sweet-child', title: "Sweet Child o' Mine", artist: "Guns N' Roses", year: 1987, genre: 'Hard rock', key: 'D', tempo: 125, beats: 4, difficulty: 2,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Intro', bars: ['D', 'C', 'G', 'D'], repeat: 4 },
      { name: 'Estrofa', bars: ['D', 'C', 'G', 'D'], repeat: 4 },
      { name: 'Estribillo', bars: ['A', 'C', 'D', 'D'], repeat: 2 },
      { name: 'Interludio', bars: ['D', 'C', 'G', 'D'], repeat: 2 },
      { name: 'Estrofa', bars: ['D', 'C', 'G', 'D'], repeat: 4 },
      { name: 'Estribillo', bars: ['A', 'C', 'D', 'D'], repeat: 2 },
    ],
    goodFor: ['guitar', 'bass'], publicDomain: false,
  },
  {
    id: 'back-in-black', title: 'Back in Black', artist: 'AC/DC', year: 1980, genre: 'Hard rock', key: 'E', tempo: 94, beats: 4, difficulty: 2,
    strum: 'A · · · A · A ·',
    sections: [
      { name: 'Intro', bars: ['E', 'D A', 'E', 'D A'], repeat: 2 },
      { name: 'Estrofa', bars: ['E', 'D A', 'E', 'D A'], repeat: 2 },
      { name: 'Estrofa', bars: ['E', 'D A', 'E', 'D A'], repeat: 2 },
      { name: 'Solo', bars: ['E', 'D A', 'E', 'D A'], repeat: 4 },
      { name: 'Estrofa', bars: ['E', 'D A', 'E', 'D A'], repeat: 2 },
    ],
    goodFor: ['guitar', 'bass'], publicDomain: false,
    tip: 'Golpes secos y silencios: lo importante es apagar las cuerdas entre acordes.',
  },
  {
    id: 'smoke', title: 'Smoke on the Water', artist: 'Deep Purple', year: 1972, genre: 'Hard rock', key: 'G', tempo: 114, beats: 4, difficulty: 1,
    strum: 'A · A · A · · ·',
    sections: [
      { name: 'Intro', bars: ['G5 Bb5', 'C5', 'G5 Bb5', 'Db5 C5'], repeat: 4 },
      { name: 'Estrofa', bars: ['G5', 'G5', 'G5', 'G5', 'G5', 'G5', 'G5', 'G5'], repeat: 2 },
      { name: 'Estribillo', bars: ['C5', 'Ab5', 'G5', 'G5', 'C5', 'Ab5', 'G5', 'G5'] },
      { name: 'Interludio', bars: ['G5 Bb5', 'C5', 'G5 Bb5', 'Db5 C5'], repeat: 2 },
      { name: 'Estrofa', bars: ['G5', 'G5', 'G5', 'G5', 'G5', 'G5', 'G5', 'G5'], repeat: 2 },
      { name: 'Estribillo', bars: ['C5', 'Ab5', 'G5', 'G5', 'C5', 'Ab5', 'G5', 'G5'] },
      { name: 'Interludio', bars: ['G5 Bb5', 'C5', 'G5 Bb5', 'Db5 C5'], repeat: 2 },
      { name: 'Solo', bars: ['G5', 'G5', 'G5', 'G5', 'G5', 'G5', 'G5', 'G5'], repeat: 2 },
      { name: 'Interludio', bars: ['G5 Bb5', 'C5', 'G5 Bb5', 'Db5 C5'], repeat: 2 },
      { name: 'Estrofa', bars: ['G5', 'G5', 'G5', 'G5', 'G5', 'G5', 'G5', 'G5'], repeat: 2 },
      { name: 'Estribillo', bars: ['C5', 'Ab5', 'G5', 'G5', 'C5', 'Ab5', 'G5', 'G5'] },
      { name: 'Final', bars: ['G5 Bb5', 'C5', 'G5 Bb5', 'Db5 C5'], repeat: 4 },
    ],
    goodFor: ['guitar', 'bass'], publicDomain: false,
    tip: 'Todo con la misma forma de quinta moviéndose por el mástil.',
  },
  {
    id: 'wish', title: 'Wish You Were Here', artist: 'Pink Floyd', year: 1975, genre: 'Rock progresivo', key: 'G', tempo: 60, beats: 4, difficulty: 2,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Intro', bars: ['Em7', 'G', 'Em7', 'G', 'Em7', 'Asus4', 'Em7', 'Asus4', 'G'], repeat: 2 },
      { name: 'Estrofa', bars: ['C', 'D', 'Am', 'G', 'D', 'C', 'Am', 'G'], repeat: 4 },
      { name: 'Interludio', bars: ['Em7', 'G', 'Em7', 'G', 'Em7', 'Asus4', 'Em7', 'Asus4', 'G'] },
      { name: 'Estrofa', bars: ['C', 'D', 'Am', 'G', 'D', 'C', 'Am', 'G'], repeat: 2 },
      { name: 'Final', bars: ['Em7', 'G', 'Em7', 'G', 'Em7', 'Asus4', 'Em7', 'Asus4', 'G'], repeat: 2 },
    ],
    goodFor: ['guitar'], publicDomain: false,
  },
  {
    id: 'every-breath', title: 'Every Breath You Take', artist: 'The Police', year: 1983, genre: 'Pop / rock', key: 'A', tempo: 117, beats: 4, difficulty: 2,
    strum: 'A A A A A A A A',
    sections: [
      { name: 'Intro', bars: ['A', 'A', 'F#m', 'F#m', 'A', 'A', 'F#m', 'F#m'] },
      { name: 'Estrofa', bars: ['A', 'A', 'F#m', 'F#m', 'D', 'E', 'F#m', 'F#m'] },
      { name: 'Estrofa 2', bars: ['A', 'A', 'F#m', 'F#m', 'D', 'E', 'A', 'A'] },
      { name: 'Puente', bars: ['D', 'D', 'A', 'A', 'B', 'B', 'E', 'E'] },
      { name: 'Estrofa', bars: ['A', 'A', 'F#m', 'F#m', 'D', 'E', 'F#m', 'F#m'] },
      { name: 'Puente 2', bars: ['F', 'G', 'F', 'F', 'G', 'G', 'F', 'F', 'A', 'A'] },
      { name: 'Interludio', bars: ['A', 'A', 'F#m', 'F#m', 'D', 'E', 'A', 'A'] },
      { name: 'Puente', bars: ['D', 'D', 'A', 'A', 'B', 'B', 'E', 'E'] },
      { name: 'Estrofa 3', bars: ['A', 'A', 'F#m', 'F#m', 'D', 'E', 'F#m', 'F#m', 'D', 'E', 'F#m', 'F#m'] },
      { name: 'Final', bars: ['A', 'F#m D'], repeat: 8 },
    ],
    goodFor: ['guitar', 'bass', 'piano'], publicDomain: false,
    tip: 'En el original se arpegian los acordes en corcheas constantes.',
  },
  {
    id: 'yellow', title: 'Yellow', artist: 'Coldplay', year: 2000, genre: 'Pop / rock', key: 'B', tempo: 87, beats: 4, difficulty: 2,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Intro', bars: ['B', 'B', 'F#', 'F#', 'E', 'E', 'B', 'B'] },
      { name: 'Estrofa', bars: ['B', 'B', 'F#', 'F#', 'E', 'E', 'B', 'B'], repeat: 3 },
      { name: 'Estribillo', bars: ['E', 'G#m F#', 'E', 'G#m F#', 'E', 'G#m F#', 'E', 'E'] },
      { name: 'Interludio', bars: ['B', 'B', 'F#', 'F#', 'E', 'E', 'B', 'Bsus4'] },
      { name: 'Estrofa', bars: ['B', 'B', 'F#', 'F#', 'E', 'E', 'B', 'B'], repeat: 2 },
      { name: 'Estribillo', bars: ['E', 'G#m F#', 'E', 'G#m F#', 'E', 'G#m F#', 'E', 'E'] },
      { name: 'Interludio', bars: ['B', 'B', 'F#', 'F#', 'E', 'E', 'B', 'Bsus4'] },
      { name: 'Puente', bars: ['B', 'F#', 'E', 'E', 'B', 'F#', 'E', 'E'] },
      { name: 'Final', bars: ['B', 'B', 'F#m', 'F#m', 'E', 'E', 'B', 'B'] },
    ],
    goodFor: ['guitar', 'piano'], publicDomain: false,
  },
  {
    id: 'viva', title: 'Viva la Vida', artist: 'Coldplay', year: 2008, genre: 'Pop', key: 'Ab', tempo: 138, beats: 4, difficulty: 1, capo: 1,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Intro', bars: ['C', 'D', 'G', 'Em'], repeat: 2 },
      { name: 'Estrofa', bars: ['C', 'D', 'G', 'Em'], repeat: 2 },
      { name: 'Interludio', bars: ['C', 'D', 'G', 'Em'] },
      { name: 'Estrofa', bars: ['C', 'D', 'G', 'Em'], repeat: 4 },
      { name: 'Estribillo', bars: ['C', 'D', 'G', 'Em', 'C', 'D', 'G', 'Em', 'C', 'D', 'G', 'Em', 'C', 'D', 'Bm', 'Em'] },
      { name: 'Interludio', bars: ['C', 'D', 'G', 'Em'] },
      { name: 'Estrofa', bars: ['C', 'D', 'G', 'Em'], repeat: 4 },
      { name: 'Estribillo', bars: ['C', 'D', 'G', 'Em', 'C', 'D', 'G', 'Em', 'C', 'D', 'G', 'Em', 'C', 'D', 'Bm', 'Em'] },
      { name: 'Interludio', bars: ['C', 'D', 'G', 'Em'], repeat: 2 },
      { name: 'Estribillo', bars: ['C', 'D', 'G', 'Em', 'C', 'D', 'G', 'Em', 'C', 'D', 'G', 'Em', 'C', 'D', 'Bm', 'Em'] },
      { name: 'Final', bars: ['C', 'D', 'Bm', 'Em'], repeat: 2 },
    ],
    goodFor: ['guitar', 'piano', 'ukulele'], publicDomain: false,
    tip: 'Cejilla en el 1.er traste con formas de C, D, G y Em.',
  },
  {
    id: 'counting', title: 'Counting Stars', artist: 'OneRepublic', year: 2013, genre: 'Pop', key: 'C#m', tempo: 122, beats: 4, difficulty: 1, capo: 4,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Estribillo', bars: ['Am', 'C', 'G', 'F'], repeat: 4 },
      { name: 'Interludio', bars: ['Am', 'C', 'G', 'F'] },
      { name: 'Estrofa', bars: ['Am', 'C', 'G', 'F'], repeat: 2 },
      { name: 'Pre-estribillo', bars: ['Am', 'C', 'G', 'F'], repeat: 4 },
      { name: 'Estribillo', bars: ['Am', 'C', 'G', 'F'], repeat: 4 },
      { name: 'Interludio', bars: ['Am', 'C', 'G', 'F'] },
      { name: 'Estrofa', bars: ['Am', 'C', 'G', 'F'], repeat: 2 },
      { name: 'Pre-estribillo', bars: ['Am', 'C', 'G', 'F'], repeat: 4 },
      { name: 'Estribillo', bars: ['Am', 'C', 'G', 'F'], repeat: 4 },
      { name: 'Puente', bars: ['Am', 'C', 'G', 'F'], repeat: 4 },
      { name: 'Estribillo', bars: ['Am', 'C', 'G', 'F'], repeat: 4 },
      { name: 'Final', bars: ['Am', 'C', 'G', 'F'], repeat: 2 },
    ],
    goodFor: ['guitar', 'ukulele', 'piano'], publicDomain: false,
    tip: 'Cejilla en el 4.º traste con formas de Am, C, G y F.',
  },
  {
    id: 'shape-of-you', title: 'Shape of You', artist: 'Ed Sheeran', year: 2017, genre: 'Pop', key: 'C#m', tempo: 96, beats: 4, difficulty: 2,
    strum: 'A · · A · · A ·',
    sections: [
      { name: 'Intro', bars: ['C#m', 'F#m', 'A', 'B'], repeat: 2 },
      { name: 'Estrofa', bars: ['C#m', 'F#m', 'A', 'B'], repeat: 4 },
      { name: 'Pre-estribillo', bars: ['C#m', 'F#m', 'A', 'B'], repeat: 4 },
      { name: 'Estribillo', bars: ['C#m', 'F#m', 'A', 'B'], repeat: 8 },
      { name: 'Estrofa', bars: ['C#m', 'F#m', 'A', 'B'], repeat: 4 },
      { name: 'Pre-estribillo', bars: ['C#m', 'F#m', 'A', 'B'], repeat: 4 },
      { name: 'Estribillo', bars: ['C#m', 'F#m', 'A', 'B'], repeat: 8 },
      { name: 'Puente', bars: ['C#m', 'F#m', 'A', 'B'], repeat: 2 },
      { name: 'Estribillo', bars: ['C#m', 'F#m', 'A', 'B'], repeat: 4 },
      { name: 'Final', bars: ['C#m', 'F#m', 'A', 'B'], repeat: 4 },
    ],
    goodFor: ['guitar', 'piano', 'bass', 'ukulele'], publicDomain: false,
  },
  {
    id: 'someone-like-you', title: 'Someone Like You', artist: 'Adele', year: 2011, genre: 'Pop / balada', key: 'A', tempo: 67, beats: 4, difficulty: 1,
    strum: 'A A A A A A A A',
    sections: [
      { name: 'Intro', bars: ['A', 'E', 'F#m', 'D'], repeat: 2 },
      { name: 'Estrofa', bars: ['A', 'E', 'F#m', 'D'], repeat: 3 },
      { name: 'Pre-estribillo', bars: ['E', 'F#m', 'D', 'D', 'E', 'F#m', 'D', 'D'] },
      { name: 'Estribillo', bars: ['A', 'E', 'F#m', 'D'], repeat: 5 },
      { name: 'Estrofa', bars: ['A', 'E', 'F#m', 'D'], repeat: 2 },
      { name: 'Pre-estribillo', bars: ['E', 'F#m', 'D', 'D', 'E', 'F#m', 'D E', 'F#m E'] },
      { name: 'Estribillo', bars: ['A', 'E', 'F#m', 'D'], repeat: 4 },
      { name: 'Puente', bars: ['E', 'E', 'F#m', 'F#m', 'D Bm', 'A D', 'E', 'E'] },
      { name: 'Estribillo', bars: ['A', 'E', 'F#m', 'D'], repeat: 4 },
      { name: 'Estribillo', bars: ['A', 'E', 'F#m', 'D'], repeat: 5 },
      { name: 'Final', bars: ['E', 'A'] },
    ],
    goodFor: ['piano', 'guitar', 'ukulele'], publicDomain: false,
    tip: 'En el piano, arpegio en corcheas con la mano derecha.',
  },
  {
    id: 'cant-help', title: "Can't Help Falling in Love", artist: 'Elvis Presley', year: 1961, genre: 'Balada', key: 'C', tempo: 100, beats: 3, difficulty: 1,
    strum: 'A A R A R',
    sections: [
      { name: 'Estrofa', bars: ['C', 'Em', 'Am', 'Am', 'F', 'C', 'G', 'G', 'F', 'G', 'Am', 'F', 'C', 'G', 'C', 'C'], repeat: 2 },
      { name: 'Puente', bars: ['Em', 'B7', 'Em', 'B7', 'Em', 'B7', 'Em', 'A7', 'Dm', 'G7'] },
      { name: 'Estrofa', bars: ['C', 'Em', 'Am', 'Am', 'F', 'C', 'G', 'G', 'F', 'G', 'Am', 'F', 'C', 'G', 'C', 'C'] },
      { name: 'Puente', bars: ['Em', 'B7', 'Em', 'B7', 'Em', 'B7', 'Em', 'A7', 'Dm', 'G7'] },
      { name: 'Estrofa', bars: ['C', 'Em', 'Am', 'Am', 'F', 'C', 'G', 'G', 'F', 'G', 'Am', 'F', 'C', 'G', 'C', 'C'] },
      { name: 'Final', bars: ['F', 'G', 'Am', 'F', 'C', 'G', 'C', 'C'] },
    ],
    goodFor: ['ukulele', 'guitar', 'piano'], publicDomain: false,
  },
  {
    id: 'thinking-out-loud', title: 'Thinking Out Loud', artist: 'Ed Sheeran', year: 2014, genre: 'Pop / soul', key: 'D', tempo: 79, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Intro', bars: ['D D/F#', 'G A'], repeat: 2 },
      { name: 'Estrofa', bars: ['D D/F#', 'G A'], repeat: 8 },
      { name: 'Pre-estribillo', bars: ['Em A', 'D', 'Em', 'A', 'Em A', 'Bm', 'Em', 'A', 'D D/F#'] },
      { name: 'Estribillo', bars: ['G A', 'D D/F#', 'G A', 'D D/F#', 'G A', 'D D/F#', 'G A', 'Bm A', 'G D/F#', 'Em A', 'D'] },
      { name: 'Estrofa', bars: ['D D/F#', 'G A'], repeat: 8 },
      { name: 'Pre-estribillo', bars: ['Em A', 'D', 'Em', 'A', 'Em A', 'Bm', 'Em', 'A', 'D D/F#'] },
      { name: 'Estribillo', bars: ['G A', 'D D/F#', 'G A', 'D D/F#', 'G A', 'D D/F#', 'G A', 'Bm A', 'G D/F#', 'Em A', 'D'] },
      { name: 'Solo', bars: ['D D/F#', 'G A'], repeat: 4 },
      { name: 'Estribillo', bars: ['G A', 'D D/F#', 'G A', 'D D/F#', 'G A', 'D D/F#', 'G A', 'Bm A', 'G D/F#', 'Em A', 'D'] },
      { name: 'Final', bars: ['Bm A', 'G D/F#', 'Em A', 'D'], repeat: 2 },
    ],
    goodFor: ['guitar', 'piano'], publicDomain: false,
  },
  {
    id: 'radioactive', title: 'Radioactive', artist: 'Imagine Dragons', year: 2012, genre: 'Rock alternativo', key: 'Bm', tempo: 136, beats: 4, difficulty: 2,
    strum: 'A · · A · · A ·',
    sections: [
      { name: 'Intro', bars: ['Bm', 'D', 'A', 'A'], repeat: 2 },
      { name: 'Estrofa', bars: ['Bm', 'D', 'A', 'E'], repeat: 4 },
      { name: 'Estribillo', bars: ['Bm', 'D', 'A', 'E'], repeat: 4 },
      { name: 'Estrofa', bars: ['Bm', 'D', 'A', 'E'], repeat: 4 },
      { name: 'Estribillo', bars: ['Bm', 'D', 'A', 'E'], repeat: 4 },
      { name: 'Puente', bars: ['Bm', 'Dmaj7', 'A', 'E'], repeat: 2 },
      { name: 'Estribillo', bars: ['Bm', 'D', 'A', 'E'], repeat: 4 },
    ],
    goodFor: ['guitar', 'bass', 'piano'], publicDomain: false,
  },

  /* --- Más canciones --- */
  {
    id: "jingle-bells",
    title: "Jingle Bells",
    artist: "J. L. Pierpont",
    year: 1857,
    genre: "Navidad",
    key: "C",
    tempo: 120,
    beats: 4,
    difficulty: 1,
    strum: "A · A · A · A ·",
    sections: [{ name: 'Estribillo', bars: ['C', 'C', 'C', 'C', 'F', 'C', 'D7', 'G7', 'C', 'C', 'C', 'C', 'F', 'C', 'G7', 'C'] }],
    melody: "E4 E4 E4:2 | E4 E4 E4:2 | E4 G4 C4:1.5 D4:0.5 | E4:4 | F4 F4 F4:1.5 F4:0.5 | F4 E4 E4 E4:0.5 E4:0.5 | E4 D4 D4 E4 | D4:2 G4:2 | E4 E4 E4:2 | E4 E4 E4:2 | E4 G4 C4:1.5 D4:0.5 | E4:4 | F4 F4 F4:1.5 F4:0.5 | F4 E4 E4 E4:0.5 E4:0.5 | G4 G4 F4 D4 | C4:4",
    goodFor: ['piano', 'violin', 'guitar', 'ukulele', 'charango'],
    publicDomain: true,
  },
  {
    id: "martinillo",
    title: "Martinillo (Frère Jacques)",
    artist: "Canción tradicional francesa",
    genre: "Infantil",
    key: "C",
    tempo: 100,
    beats: 4,
    difficulty: 1,
    strum: "A · A · A · A ·",
    sections: [{ name: 'Canción', bars: ['C', 'C', 'C', 'C', 'C', 'C', 'C G', 'C G'] }],
    melody: "C4 D4 E4 C4 | C4 D4 E4 C4 | E4 F4 G4:2 | E4 F4 G4:2 | G4:0.5 A4:0.5 G4:0.5 F4:0.5 E4 C4 | G4:0.5 A4:0.5 G4:0.5 F4:0.5 E4 C4 | C4 G3 C4:2 | C4 G3 C4:2",
    goodFor: ['piano', 'violin', 'ukulele', 'guitar', 'charango'],
    publicDomain: true,
    tip: "Es un canon: cuando termines la primera línea, otro puede empezar desde el principio.",
  },
  {
    id: "minueto-sol",
    title: "Minueto en Sol",
    artist: "C. Petzold (Cuaderno de Ana Magdalena Bach)",
    year: 1725,
    genre: "Clásica",
    key: "G",
    tempo: 100,
    beats: 3,
    difficulty: 2,
    strum: "A · ·",
    sections: [{ name: 'Primera parte', bars: ['G', 'G', 'C', 'G', 'C', 'G', 'D', 'D', 'G', 'G', 'C', 'G', 'C', 'G', 'D7', 'G'] }],
    melody: "D5 G4:0.5 A4:0.5 B4:0.5 C5:0.5 | D5 G4 G4 | E5 C5:0.5 D5:0.5 E5:0.5 F#5:0.5 | G5 G4 G4 | C5 D5:0.5 C5:0.5 B4:0.5 A4:0.5 | B4 C5:0.5 B4:0.5 A4:0.5 G4:0.5 | F#4 G4:0.5 A4:0.5 B4:0.5 G4:0.5 | A4:3 | D5 G4:0.5 A4:0.5 B4:0.5 C5:0.5 | D5 G4 G4 | E5 C5:0.5 D5:0.5 E5:0.5 F#5:0.5 | G5 G4 G4 | C5 D5:0.5 C5:0.5 B4:0.5 A4:0.5 | B4 C5:0.5 B4:0.5 A4:0.5 G4:0.5 | A4 B4:0.5 A4:0.5 G4:0.5 F#4:0.5 | G4:3",
    goodFor: ['piano', 'violin', 'guitar'],
    publicDomain: true,
    tip: "Una de las primeras piezas que aprende cualquier pianista o violinista.",
  },
  {
    id: "saints",
    title: "When the Saints Go Marching In",
    artist: "Espiritual tradicional",
    genre: "Jazz / gospel",
    key: "C",
    tempo: 110,
    beats: 4,
    difficulty: 1,
    strum: "A · A · A · A ·",
    sections: [{ name: 'Estrofa', bars: ['C', 'C', 'C', 'C', 'C', 'C', 'C', 'G'] }],
    melody: "R C4 E4 F4 | G4:4 | R C4 E4 F4 | G4:4 | R C4 E4 F4 | G4:2 E4:2 | C4:2 E4:2 | D4:4",
    goodFor: ['piano', 'violin', 'guitar', 'ukulele', 'bass'],
    publicDomain: true,
  },
  {
    id: "hey-soul-sister",
    title: "Hey, Soul Sister",
    artist: "Train",
    year: 2009,
    genre: "Pop",
    key: "E",
    tempo: 97,
    beats: 4,
    difficulty: 1,
    tip: "Un clásico del ukelele.",
    strum: "A · A R · R A R",
    sections: [
      { name: 'Intro', bars: ['E', 'B', 'C#m', 'A'], repeat: 2 },
      { name: 'Estrofa', bars: ['E', 'B', 'C#m', 'A', 'E', 'B', 'C#m', 'A B'], repeat: 2 },
      { name: 'Estribillo', bars: ['A', 'B', 'E', 'B', 'A', 'B', 'E', 'B', 'A', 'B', 'E', 'B', 'A', 'B'] },
      { name: 'Interludio', bars: ['E', 'B', 'C#m', 'A'], repeat: 2 },
      { name: 'Estrofa', bars: ['E', 'B', 'C#m', 'A', 'E', 'B', 'C#m', 'A B'], repeat: 2 },
      { name: 'Estribillo', bars: ['A', 'B', 'E', 'B', 'A', 'B', 'E', 'B', 'A', 'B', 'E', 'B', 'A', 'B'] },
      { name: 'Puente', bars: ['E', 'B', 'C#m', 'A', 'E', 'B', 'C#m', 'A B'] },
      { name: 'Estribillo', bars: ['A', 'B', 'E', 'B', 'A', 'B', 'E', 'B', 'A', 'B', 'E', 'B', 'A', 'B'], repeat: 2 },
      { name: 'Final', bars: ['E', 'B', 'C#m', 'A B', 'E', 'B', 'C#m', 'A B', 'E'] },
    ],
    goodFor: ['ukulele', 'guitar'],
    publicDomain: false,
  },
  {
    id: "brown-eyed-girl",
    title: "Brown Eyed Girl",
    artist: "Van Morrison",
    year: 1967,
    genre: "Pop / rock",
    key: "G",
    tempo: 150,
    beats: 4,
    difficulty: 1,
    strum: "A · A R · R A R",
    sections: [
      { name: 'Intro', bars: ['G', 'C', 'G', 'D'], repeat: 2 },
      { name: 'Estrofa', bars: ['G', 'C', 'G', 'D', 'G', 'C', 'G', 'D', 'G', 'C', 'G', 'D', 'G', 'C', 'G', 'D', 'C', 'D', 'G', 'Em', 'C', 'D', 'G', 'D'], repeat: 2 },
      { name: 'Estribillo', bars: ['D7', 'D7', 'G', 'C', 'G', 'D', 'G', 'C', 'G', 'D', 'G'] },
      { name: 'Interludio', bars: ['G', 'C', 'G', 'D'], repeat: 2 },
      { name: 'Estrofa', bars: ['G', 'C', 'G', 'D', 'G', 'C', 'G', 'D', 'G', 'C', 'G', 'D', 'G', 'C', 'G', 'D', 'C', 'D', 'G', 'Em', 'C', 'D', 'G', 'D'] },
      { name: 'Estribillo', bars: ['D7', 'D7', 'G', 'C', 'G', 'D', 'G', 'C', 'G', 'D', 'G', 'C', 'G', 'D', 'G', 'C', 'G', 'D', 'G'] },
    ],
    goodFor: ['guitar', 'ukulele', 'bass'],
    publicDomain: false,
  },
  {
    id: "twist-and-shout",
    title: "Twist and Shout",
    artist: "The Beatles",
    year: 1963,
    genre: "Rock and roll",
    key: "D",
    tempo: 124,
    beats: 4,
    difficulty: 1,
    strum: "A · A R · R A R",
    sections: [
      { name: 'Intro', bars: ['D G', 'A A7'], repeat: 2 },
      { name: 'Estrofa', bars: ['D G', 'A', 'D G', 'A', 'D G', 'A', 'D G', 'A'], repeat: 4 },
      { name: 'Interludio', bars: ['D G', 'A G'], repeat: 4 },
      { name: 'Puente', bars: ['A', 'A', 'A', 'A7'] },
      { name: 'Estrofa', bars: ['D G', 'A', 'D G', 'A', 'D G', 'A', 'D G', 'A'], repeat: 2 },
      { name: 'Final', bars: ['D G', 'A', 'D G', 'A', 'D G', 'A', 'A', 'A', 'A7', 'D9'] },
    ],
    goodFor: ['guitar', 'bass', 'ukulele'],
    publicDomain: false,
  },
  {
    id: "good-riddance",
    title: "Good Riddance (Time of Your Life)",
    artist: "Green Day",
    year: 1997,
    genre: "Punk / acústico",
    key: "G",
    tempo: 95,
    beats: 4,
    difficulty: 1,
    strum: "A · A R · R A R",
    sections: [
      { name: 'Intro', bars: ['G', 'G', 'C', 'D'], repeat: 2 },
      { name: 'Estrofa', bars: ['G', 'G', 'C', 'D', 'G', 'G', 'C', 'D', 'Em', 'D', 'C', 'G', 'Em', 'D', 'C', 'G'] },
      { name: 'Estribillo', bars: ['Em', 'G', 'Em', 'G', 'Em', 'D', 'G', 'G'] },
      { name: 'Interludio', bars: ['G', 'G', 'C', 'D'], repeat: 2 },
      { name: 'Estrofa', bars: ['G', 'G', 'C', 'D', 'G', 'G', 'C', 'D', 'Em', 'D', 'C', 'G', 'Em', 'D', 'C', 'G'] },
      { name: 'Estribillo', bars: ['Em', 'G', 'Em', 'G', 'Em', 'D', 'G', 'G'] },
      { name: 'Solo', bars: ['G', 'G', 'C', 'D', 'G', 'G', 'C', 'D', 'G', 'G', 'C', 'D', 'G', 'G', 'C', 'D', 'Em', 'D', 'C', 'G', 'Em', 'D', 'C', 'G'] },
      { name: 'Estribillo', bars: ['Em', 'G', 'Em', 'G', 'Em', 'D', 'G', 'G'] },
      { name: 'Interludio', bars: ['G', 'G', 'C', 'D'], repeat: 2 },
      { name: 'Estribillo', bars: ['Em', 'G', 'Em', 'G', 'Em', 'D', 'G', 'G'] },
      { name: 'Final', bars: ['G', 'G', 'C', 'D', 'G', 'G', 'C', 'D', 'G'] },
    ],
    goodFor: ['guitar'],
    publicDomain: false,
  },
  {
    id: "rising-sun",
    title: "The House of the Rising Sun",
    artist: "The Animals (tradicional)",
    year: 1964,
    genre: "Folk rock",
    key: "Am",
    tempo: 117,
    beats: 3,
    difficulty: 2,
    strum: "A R A R A R",
    tip: "En el original se arpegia nota a nota.",
    sections: [
      { name: 'Intro', bars: ['Am', 'C', 'D', 'F', 'Am', 'E', 'Am', 'E'] },
      { name: 'Estrofa', bars: ['Am', 'C', 'D', 'F', 'Am', 'C', 'E', 'E', 'Am', 'C', 'D', 'F', 'Am', 'E', 'Am', 'E'] },
      { name: 'Interludio', bars: ['Am', 'C', 'D', 'F', 'Am', 'E', 'Am', 'E'] },
      { name: 'Estrofa', bars: ['Am', 'C', 'D', 'F', 'Am', 'C', 'E', 'E', 'Am', 'C', 'D', 'F', 'Am', 'E', 'Am', 'E'] },
      { name: 'Interludio', bars: ['Am', 'C', 'D', 'F', 'Am', 'E', 'Am', 'E'] },
      { name: 'Estrofa', bars: ['Am', 'C', 'D', 'F', 'Am', 'C', 'E', 'E', 'Am', 'C', 'D', 'F', 'Am', 'E', 'Am', 'E'] },
      { name: 'Interludio', bars: ['Am', 'C', 'D', 'F', 'Am', 'E', 'Am', 'E'] },
      { name: 'Solo', bars: ['Am', 'C', 'D', 'F', 'Am', 'C', 'E', 'E', 'Am', 'C', 'D', 'F', 'Am', 'E', 'Am', 'C', 'D', 'F', 'Am', 'E', 'Am', 'E'] },
      { name: 'Estrofa', bars: ['Am', 'C', 'D', 'F', 'Am', 'C', 'E', 'E', 'Am', 'C', 'D', 'F', 'Am', 'E', 'Am', 'E'] },
      { name: 'Interludio', bars: ['Am', 'C', 'D', 'F', 'Am', 'E', 'Am', 'E'] },
      { name: 'Estrofa', bars: ['Am', 'C', 'D', 'F', 'Am', 'C', 'E', 'E', 'Am', 'C', 'D', 'F', 'Am', 'E', 'Am', 'E'] },
      { name: 'Interludio', bars: ['Am', 'C', 'D', 'F', 'Am', 'E', 'Am', 'E'] },
      { name: 'Estrofa', bars: ['Am', 'C', 'D', 'F', 'Am', 'C', 'E', 'E', 'Am', 'C', 'D', 'F', 'Am', 'E', 'Am', 'E'] },
      { name: 'Final', bars: ['Am', 'C', 'D', 'F7', 'Am', 'E7', 'Am', 'Dm', 'Am', 'Dm', 'Am', 'Dm', 'Am', 'Dm', 'Am', 'Dm', 'Am'] },
    ],
    goodFor: ['guitar', 'piano'],
    publicDomain: false,
  },
  {
    id: "hit-the-road",
    title: "Hit the Road Jack",
    artist: "Ray Charles",
    year: 1961,
    genre: "Rhythm and blues",
    key: "Am",
    tempo: 172,
    beats: 4,
    difficulty: 1,
    tip: "La cadencia andaluza, a toda velocidad.",
    strum: "A · A R · R A R",
    sections: [
      { name: 'Intro', bars: ['Am G', 'F E7'], repeat: 2 },
      { name: 'Estribillo', bars: ['Am G', 'F E7'], repeat: 8 },
      { name: 'Estrofa', bars: ['Am G', 'F E7'], repeat: 4 },
      { name: 'Estribillo', bars: ['Am G', 'F E7'], repeat: 8 },
      { name: 'Estrofa', bars: ['Am G', 'F E7'], repeat: 6 },
      { name: 'Estribillo', bars: ['Am G', 'F E7'], repeat: 8 },
      { name: 'Final', bars: ['Am G', 'F E7'], repeat: 6 },
    ],
    goodFor: ['piano', 'guitar', 'bass'],
    publicDomain: false,
  },
  {
    id: "oye-como-va",
    title: "Oye cómo va",
    artist: "Tito Puente (versión de Santana)",
    year: 1962,
    genre: "Latin rock / cha-cha-chá",
    key: "Am",
    tempo: 120,
    beats: 4,
    difficulty: 1,
    strum: "· A · A · A · A",
    tip: "Solo dos acordes: todo el sabor está en el ritmo.",
    sections: [
      { name: 'Intro', bars: ['Am7 D7'], repeat: 8 },
      { name: 'Estrofa', bars: ['Am7 D7'], repeat: 8 },
      { name: 'Solo', bars: ['Am7 D7'], repeat: 16 },
      { name: 'Estrofa', bars: ['Am7 D7'], repeat: 8 },
      { name: 'Final', bars: ['Am7 D7'], repeat: 16 },
    ],
    goodFor: ['piano', 'guitar', 'bass'],
    publicDomain: false,
  },
  {
    id: "get-lucky",
    title: "Get Lucky",
    artist: "Daft Punk",
    year: 2013,
    genre: "Funk / disco",
    key: "F#m",
    tempo: 116,
    beats: 4,
    difficulty: 2,
    strum: "A R A R A R A R",
    tip: "Rasgueo funk en semicorcheas, muy apagado.",
    sections: [
      { name: 'Intro', bars: ['Bm', 'D', 'F#m', 'E'], repeat: 2 },
      { name: 'Estrofa', bars: ['Bm', 'D', 'F#m', 'E'], repeat: 2 },
      { name: 'Pre-estribillo', bars: ['Bm', 'D', 'F#m', 'E'], repeat: 2 },
      { name: 'Estribillo', bars: ['Bm', 'D', 'F#m', 'E'], repeat: 4 },
      { name: 'Estrofa', bars: ['Bm', 'D', 'F#m', 'E'], repeat: 2 },
      { name: 'Pre-estribillo', bars: ['Bm', 'D', 'F#m', 'E'], repeat: 2 },
      { name: 'Estribillo', bars: ['Bm', 'D', 'F#m', 'E'], repeat: 6 },
      { name: 'Pre-estribillo', bars: ['Bm', 'D', 'F#m', 'E'], repeat: 2 },
      { name: 'Estribillo', bars: ['Bm', 'D', 'F#m', 'E'], repeat: 4 },
      { name: 'Final', bars: ['Bm', 'D', 'F#m', 'E'], repeat: 2 },
    ],
    goodFor: ['guitar', 'bass', 'piano'],
    publicDomain: false,
  },
  {
    id: "losing-religion",
    title: "Losing My Religion",
    artist: "R.E.M.",
    year: 1991,
    genre: "Rock alternativo",
    key: "Am",
    tempo: 125,
    beats: 4,
    difficulty: 1,
    strum: "A · A R · R A R",
    sections: [
      { name: 'Intro', bars: ['F', 'Dm', 'G', 'Am', 'F', 'Dm', 'G', 'Am G'] },
      { name: 'Estrofa', bars: ['Am', 'Em', 'Am', 'Em', 'Am', 'Em', 'Dm', 'G'] },
      { name: 'Estribillo', bars: ['Am', 'Em', 'Am', 'Em', 'Am', 'Em', 'Dm', 'G'] },
      { name: 'Puente', bars: ['F', 'Dm', 'G', 'Am', 'F', 'Dm', 'G', 'Am G'] },
      { name: 'Estrofa', bars: ['Am', 'Em', 'Am', 'Em', 'Am', 'Em', 'Dm', 'G'], repeat: 2 },
      { name: 'Puente', bars: ['F', 'Dm', 'G', 'Am', 'F', 'Dm', 'G', 'Am G'] },
      { name: 'Interludio', bars: ['Am', 'G', 'F', 'G', 'C', 'Dm', 'C', 'Dm'] },
      { name: 'Estribillo', bars: ['Am', 'Em', 'Am', 'Em', 'Am', 'Em', 'Dm', 'G'] },
      { name: 'Puente', bars: ['F', 'Dm', 'G', 'Am', 'F', 'Dm', 'G', 'Am', 'F', 'Dm', 'G', 'Am', 'F', 'Dm', 'G', 'Am G'] },
      { name: 'Final', bars: ['Am'] },
    ],
    goodFor: ['guitar', 'ukulele'],
    publicDomain: false,
  },
  {
    id: "wake-me-up",
    title: "Wake Me Up",
    artist: "Avicii",
    year: 2013,
    genre: "Pop / folk",
    key: "Bm",
    tempo: 124,
    beats: 4,
    difficulty: 1,
    strum: "A · A R · R A R",
    sections: [
      { name: 'Intro', bars: ['Bm G', 'D A', 'Bm G', 'D F#'], repeat: 2 },
      { name: 'Estrofa', bars: ['Bm G', 'D'], repeat: 8 },
      { name: 'Estribillo', bars: ['Bm G', 'D A', 'Bm G', 'D F#'], repeat: 4 },
      { name: 'Interludio', bars: ['Bm G', 'D A', 'Bm G', 'D F#'], repeat: 6 },
      { name: 'Estrofa', bars: ['Bm G', 'D'], repeat: 8 },
      { name: 'Estribillo', bars: ['Bm G', 'D A', 'Bm G', 'D F#'], repeat: 4 },
      { name: 'Puente', bars: ['Bm G', 'D A', 'Bm G', 'D F#'], repeat: 2 },
      { name: 'Final', bars: ['Bm G', 'D A', 'Bm G', 'D F#'], repeat: 6 },
    ],
    goodFor: ['guitar', 'piano', 'ukulele'],
    publicDomain: false,
  },
  {
    id: "faded",
    title: "Faded",
    artist: "Alan Walker",
    year: 2015,
    genre: "Electrónica / pop",
    key: "Ebm",
    tempo: 90,
    beats: 4,
    difficulty: 2,
    strum: "A · · · A · · ·",
    tip: "En guitarra, cejilla en el 6.º traste con formas de Am, F, C y G.",
    sections: [
      { name: 'Intro', bars: ['Ebm', 'B', 'Gb', 'Db'], repeat: 2 },
      { name: 'Estrofa', bars: ['Ebm', 'B', 'Gb', 'Db'], repeat: 2 },
      { name: 'Pre-estribillo', bars: ['Ebm', 'B', 'Gb', 'Db'], repeat: 2 },
      { name: 'Estribillo', bars: ['Ebm', 'B', 'Gb', 'Db'], repeat: 4 },
      { name: 'Estrofa', bars: ['Ebm', 'B', 'Gb', 'Db'], repeat: 2 },
      { name: 'Pre-estribillo', bars: ['Ebm', 'B', 'Gb', 'Db'], repeat: 2 },
      { name: 'Estribillo', bars: ['Ebm', 'B', 'Gb', 'Db'], repeat: 4 },
      { name: 'Final', bars: ['Ebm', 'B', 'Gb', 'Db'], repeat: 2 },
    ],
    goodFor: ['piano', 'guitar'],
    publicDomain: false,
  },
  {
    id: "mad-world",
    title: "Mad World",
    artist: "Gary Jules (Tears for Fears)",
    year: 2001,
    genre: "Pop / balada",
    key: "Em",
    tempo: 87,
    beats: 4,
    difficulty: 1,
    strum: "A · A R · R A R",
    sections: [
      { name: 'Intro', bars: ['Em', 'A'], repeat: 2 },
      { name: 'Estrofa', bars: ['Em', 'G', 'D', 'A'], repeat: 4 },
      { name: 'Estribillo', bars: ['Em', 'A'], repeat: 6 },
      { name: 'Estrofa', bars: ['Em', 'G', 'D', 'A'], repeat: 4 },
      { name: 'Estribillo', bars: ['Em', 'A'], repeat: 8 },
    ],
    goodFor: ['piano', 'guitar'],
    publicDomain: false,
  },
  {
    id: "all-of-me",
    title: "All of Me",
    artist: "John Legend",
    year: 2013,
    genre: "Pop / soul",
    key: "Ab",
    tempo: 63,
    beats: 4,
    difficulty: 2,
    tip: "En guitarra, cejilla en el 1.er traste con formas de Em, C, G y D.",
    strum: "A · A R · R A R",
    sections: [
      { name: 'Intro', bars: ['Fm Db', 'Ab Eb'], repeat: 2 },
      { name: 'Estrofa', bars: ['Fm Db', 'Ab Eb'], repeat: 4 },
      { name: 'Pre-estribillo', bars: ['Bbm Ab', 'Eb Bbm', 'Ab', 'Eb'] },
      { name: 'Estribillo', bars: ['Ab', 'Fm', 'Bbm/Db', 'Eb', 'Ab', 'Fm', 'Bbm/Db', 'Eb', 'Fm Db', 'Ab Eb', 'Fm Db', 'Ab Eb'] },
      { name: 'Estrofa', bars: ['Fm Db', 'Ab Eb'], repeat: 4 },
      { name: 'Pre-estribillo', bars: ['Bbm Ab', 'Eb Bbm', 'Ab', 'Eb'] },
      { name: 'Estribillo', bars: ['Ab', 'Fm', 'Bbm/Db', 'Eb', 'Ab', 'Fm', 'Bbm/Db', 'Eb', 'Fm Db', 'Ab Eb', 'Fm Db', 'Ab Eb'] },
      { name: 'Pre-estribillo', bars: ['Bbm Ab', 'Eb Bbm', 'Ab', 'Eb'] },
      { name: 'Estribillo', bars: ['Ab', 'Fm', 'Bbm/Db', 'Eb', 'Ab', 'Fm', 'Bbm/Db', 'Eb', 'Fm Db', 'Ab Eb', 'Fm Db', 'Ab Eb'] },
      { name: 'Final', bars: ['Fm Db', 'Ab Eb'], repeat: 2 },
    ],
    goodFor: ['piano', 'guitar'],
    publicDomain: false,
  },
  {
    id: "clocks",
    title: "Clocks",
    artist: "Coldplay",
    year: 2002,
    genre: "Pop / rock",
    key: "Eb",
    tempo: 131,
    beats: 4,
    difficulty: 2,
    strum: "A A A A A A A A",
    tip: "El famoso arpegio de piano en corcheas con acentos de 3+3+2.",
    sections: [
      { name: 'Intro', bars: ['Eb', 'Bbm', 'Bbm', 'Fm'], repeat: 4 },
      { name: 'Estrofa', bars: ['Eb', 'Bbm', 'Bbm', 'Fm'], repeat: 4 },
      { name: 'Estribillo', bars: ['Eb', 'Bbm', 'Bbm', 'Fm'], repeat: 3 },
      { name: 'Estrofa', bars: ['Eb', 'Bbm', 'Bbm', 'Fm'], repeat: 4 },
      { name: 'Estribillo', bars: ['Eb', 'Bbm', 'Bbm', 'Fm'], repeat: 6 },
      { name: 'Puente', bars: ['Gbmaj7', 'Db', 'Ab', 'Ab'], repeat: 3 },
      { name: 'Estribillo', bars: ['Eb', 'Bbm', 'Bbm', 'Fm'], repeat: 4 },
      { name: 'Final', bars: ['Eb', 'Bbm', 'Bbm', 'Fm/Ab'], repeat: 4 },
    ],
    goodFor: ['piano'],
    publicDomain: false,
  },
  {
    id: "fix-you",
    title: "Fix You",
    artist: "Coldplay",
    year: 2005,
    genre: "Pop / balada",
    key: "Eb",
    tempo: 69,
    beats: 4,
    difficulty: 2,
    strum: "A · A R · R A R",
    sections: [
      { name: 'Intro', bars: ['Eb Gm', 'Cm7 Bb'], repeat: 2 },
      { name: 'Estrofa', bars: ['Eb Gm', 'Cm7 Bb'], repeat: 8 },
      { name: 'Estribillo', bars: ['Ab', 'Eb', 'Bb', 'Bbsus4', 'Ab', 'Eb', 'Bb', 'Bbsus4', 'Ab', 'Eb', 'Bb', 'Bbsus4'] },
      { name: 'Interludio', bars: ['Eb Gm', 'Cm7 Bb'] },
      { name: 'Estrofa', bars: ['Eb Gm', 'Cm7 Bb'], repeat: 4 },
      { name: 'Estribillo', bars: ['Ab', 'Eb', 'Bb', 'Bbsus4', 'Ab', 'Eb', 'Bb', 'Bbsus4', 'Ab', 'Eb', 'Bb', 'Bbsus4'] },
      { name: 'Solo', bars: ['Eb Ab', 'Eb Bb', 'Cm7 Ab', 'Eb Bb', 'Eb Ab', 'Eb Gm', 'Cm7 Ab', 'Eb Bb'] },
      { name: 'Puente', bars: ['Eb Ab', 'Eb Bb', 'Cm7 Ab', 'Eb Bb', 'Eb Ab', 'Eb Gm', 'Cm7 Ab', 'Eb Bb'] },
      { name: 'Estribillo', bars: ['Ab', 'Eb', 'Bb', 'Bbsus4', 'Ab', 'Eb', 'Bb', 'Bbsus4', 'Ab', 'Eb', 'Bb', 'Eb'] },
    ],
    goodFor: ['piano', 'guitar'],
    publicDomain: false,
  },
  {
    id: "the-scientist",
    title: "The Scientist",
    artist: "Coldplay",
    year: 2002,
    genre: "Pop / balada",
    key: "F",
    tempo: 74,
    beats: 4,
    difficulty: 1,
    strum: "A · A R · R A R",
    sections: [
      { name: 'Intro', bars: ['Dm', 'Bb', 'F', 'Fsus4 F'], repeat: 2 },
      { name: 'Estrofa', bars: ['Dm', 'Bb', 'F', 'Fsus4 F'], repeat: 4 },
      { name: 'Estribillo', bars: ['Bb', 'F', 'C', 'C'], repeat: 3 },
      { name: 'Interludio', bars: ['Dm', 'Bb', 'F', 'Fsus4 F'], repeat: 2 },
      { name: 'Estrofa 2', bars: ['Dm', 'Bb', 'F', 'Fsus4 F'], repeat: 4 },
      { name: 'Estribillo', bars: ['Bb', 'F', 'C', 'C'], repeat: 3 },
      { name: 'Final', bars: ['Dm', 'Bb', 'F', 'Fsus4 F'], repeat: 4 },
    ],
    goodFor: ['piano', 'guitar'],
    publicDomain: false,
  },
  {
    id: "chasing-cars",
    title: "Chasing Cars",
    artist: "Snow Patrol",
    year: 2006,
    genre: "Pop / rock",
    key: "A",
    tempo: 104,
    beats: 4,
    difficulty: 1,
    strum: "A A A A A A A A",
    sections: [
      { name: 'Intro', bars: ['A', 'E', 'D', 'D'], repeat: 2 },
      { name: 'Estrofa', bars: ['A', 'E', 'D', 'D'], repeat: 4 },
      { name: 'Estribillo', bars: ['A', 'E', 'D', 'D'], repeat: 4 },
      { name: 'Estrofa', bars: ['A', 'E', 'D', 'D'], repeat: 4 },
      { name: 'Estribillo', bars: ['A', 'E', 'D', 'D'], repeat: 4 },
      { name: 'Puente', bars: ['A', 'E', 'D', 'D'], repeat: 4 },
      { name: 'Estribillo', bars: ['A', 'E', 'D', 'D'], repeat: 4 },
      { name: 'Final', bars: ['A', 'E', 'D', 'D'], repeat: 2 },
    ],
    goodFor: ['guitar', 'piano'],
    publicDomain: false,
  },
  {
    id: "californication",
    title: "Californication",
    artist: "Red Hot Chili Peppers",
    year: 1999,
    genre: "Rock alternativo",
    key: "Am",
    tempo: 96,
    beats: 4,
    difficulty: 2,
    strum: "A · A R · R A R",
    sections: [
      { name: 'Intro', bars: ['Am', 'F', 'Am', 'F'], repeat: 2 },
      { name: 'Estrofa', bars: ['Am', 'F', 'Am', 'F'], repeat: 2 },
      { name: 'Pre-estribillo', bars: ['C', 'G', 'F', 'Dm'], repeat: 2 },
      { name: 'Estrofa', bars: ['Am', 'F', 'Am', 'F'], repeat: 2 },
      { name: 'Pre-estribillo', bars: ['C', 'G', 'F', 'Dm'], repeat: 2 },
      { name: 'Estribillo', bars: ['C', 'G', 'Dm', 'Am'], repeat: 2 },
      { name: 'Interludio', bars: ['Am', 'F', 'Am', 'F'] },
      { name: 'Estrofa', bars: ['Am', 'F', 'Am', 'F'], repeat: 2 },
      { name: 'Pre-estribillo', bars: ['C', 'G', 'F', 'Dm'], repeat: 2 },
      { name: 'Estribillo', bars: ['C', 'G', 'Dm', 'Am'], repeat: 2 },
      { name: 'Solo', bars: ['Am', 'F', 'Am', 'F'], repeat: 2 },
      { name: 'Estribillo', bars: ['C', 'G', 'Dm', 'Am'], repeat: 2 },
      { name: 'Final', bars: ['Am', 'F', 'Am', 'F'], repeat: 2 },
    ],
    goodFor: ['guitar', 'bass'],
    publicDomain: false,
  },
  {
    id: "otherside",
    title: "Otherside",
    artist: "Red Hot Chili Peppers",
    year: 1999,
    genre: "Rock alternativo",
    key: "Am",
    tempo: 123,
    beats: 4,
    difficulty: 1,
    strum: "A · A R · R A R",
    sections: [
      { name: 'Intro', bars: ['Am', 'F', 'C', 'G'], repeat: 2 },
      { name: 'Estribillo', bars: ['Am', 'F', 'C', 'G'], repeat: 2 },
      { name: 'Estrofa', bars: ['Am', 'F', 'C', 'G'], repeat: 4 },
      { name: 'Estribillo', bars: ['Am', 'F', 'C', 'G'], repeat: 2 },
      { name: 'Estrofa', bars: ['Am', 'F', 'C', 'G'], repeat: 4 },
      { name: 'Estribillo', bars: ['Am', 'F', 'C', 'G'], repeat: 2 },
    ],
    goodFor: ['guitar', 'bass'],
    publicDomain: false,
  },
  {
    id: "basket-case",
    title: "Basket Case",
    artist: "Green Day",
    year: 1994,
    genre: "Punk rock",
    key: "Eb",
    tempo: 176,
    beats: 4,
    difficulty: 2,
    strum: "A A A A A A A A",
    tip: "Afina medio tono abajo (Eb) para sonar como el disco; las formas están en Re.",
    sections: [
      { name: 'Estrofa', bars: ['D', 'A', 'Bm', 'F#m', 'G', 'D', 'A', 'A'], repeat: 2 },
      { name: 'Estribillo', bars: ['G', 'A', 'D', 'Bm', 'G', 'A', 'D', 'D', 'G', 'A', 'D', 'Bm', 'G', 'A', 'A', 'A'] },
      { name: 'Estrofa', bars: ['D', 'A', 'Bm', 'F#m', 'G', 'D', 'A', 'A'], repeat: 2 },
      { name: 'Estribillo', bars: ['G', 'A', 'D', 'Bm', 'G', 'A', 'D', 'D', 'G', 'A', 'D', 'Bm', 'G', 'A', 'A', 'A'] },
      { name: 'Estribillo', bars: ['G', 'A', 'D', 'Bm', 'G', 'A', 'D', 'D', 'G', 'A', 'D', 'Bm', 'G', 'A', 'A', 'A'] },
    ],
    goodFor: ['guitar', 'bass'],
    publicDomain: false,
  },
  {
    id: "johnny-b-goode",
    title: "Johnny B. Goode",
    artist: "Chuck Berry",
    year: 1958,
    genre: "Rock and roll",
    key: "Bb",
    tempo: 168,
    beats: 4,
    difficulty: 2,
    tip: "Un blues de 12 compases en Si bemol.",
    strum: "A · A R · R A R",
    sections: [
      { name: 'Intro', bars: ['Bb', 'Bb', 'Bb', 'Bb', 'Eb', 'Eb', 'Bb', 'Bb', 'F', 'F', 'Bb', 'Bb'] },
      { name: 'Estrofa', bars: ['Bb', 'Bb', 'Bb', 'Bb', 'Eb', 'Eb', 'Bb', 'Bb', 'F', 'F', 'Bb', 'Bb'] },
      { name: 'Estribillo', bars: ['Bb', 'Bb', 'Bb', 'Bb', 'Eb', 'Eb', 'Bb', 'Bb', 'F', 'F', 'Bb', 'Bb'] },
      { name: 'Estrofa 2', bars: ['Bb', 'Bb', 'Bb', 'Bb', 'Eb', 'Eb', 'Bb', 'Bb', 'F', 'F', 'Bb', 'Bb'] },
      { name: 'Estribillo', bars: ['Bb', 'Bb', 'Bb', 'Bb', 'Eb', 'Eb', 'Bb', 'Bb', 'F', 'F', 'Bb', 'Bb'] },
      { name: 'Solo', bars: ['Bb', 'Bb', 'Bb', 'Bb', 'Eb', 'Eb', 'Bb', 'Bb', 'F', 'F', 'Bb', 'Bb'], repeat: 2 },
      { name: 'Estrofa 3', bars: ['Bb', 'Bb', 'Bb', 'Bb', 'Eb', 'Eb', 'Bb', 'Bb', 'F', 'F', 'Bb', 'Bb'] },
      { name: 'Estribillo', bars: ['Bb', 'Bb', 'Bb', 'Bb', 'Eb', 'Eb', 'Bb', 'Bb', 'F', 'F', 'Bb', 'Bb'] },
    ],
    goodFor: ['guitar', 'bass', 'piano'],
    publicDomain: false,
  },
  {
    id: "rock-around-the-clock",
    title: "Rock Around the Clock",
    artist: "Bill Haley & His Comets",
    year: 1954,
    genre: "Rock and roll",
    key: "A",
    tempo: 182,
    beats: 4,
    difficulty: 1,
    strum: "A · A R · R A R",
    sections: [
      { name: 'Intro', bars: ['A', 'A', 'A', 'A', 'A', 'A', 'E7', 'E7'] },
      { name: 'Estrofa', bars: ['A', 'A', 'A', 'A', 'D', 'D', 'A', 'A', 'E', 'D', 'A', 'E'], repeat: 2 },
      { name: 'Solo', bars: ['A', 'A', 'A', 'A', 'D', 'D', 'A', 'A', 'E', 'D', 'A', 'E'] },
      { name: 'Estrofa', bars: ['A', 'A', 'A', 'A', 'D', 'D', 'A', 'A', 'E', 'D', 'A', 'E'], repeat: 2 },
      { name: 'Solo', bars: ['A', 'A', 'A', 'A', 'D', 'D', 'A', 'A', 'E', 'D', 'A', 'E'] },
      { name: 'Estrofa', bars: ['A', 'A', 'A', 'A', 'D', 'D', 'A', 'A', 'E', 'D', 'A', 'A'] },
    ],
    goodFor: ['guitar', 'bass', 'piano'],
    publicDomain: false,
  },

  /* --- Dominio público: más melodías --- */
  {
    id: 'noche-de-paz', title: 'Noche de paz (Silent Night)', artist: 'F. X. Gruber', year: 1818, genre: 'Navidad', key: 'C', tempo: 80, beats: 3, difficulty: 1,
    strum: 'A · ·',
    sections: [{ name: 'Canción', bars: ['C', 'C', 'C', 'C', 'G7', 'G7', 'C', 'C', 'F', 'F', 'C', 'C', 'F', 'F', 'C', 'C', 'G7', 'G7', 'C', 'C', 'C', 'G7', 'C'] }],
    melody: 'G4:1.5 A4:0.5 G4 | E4:3 | G4:1.5 A4:0.5 G4 | E4:3 | D5:2 D5 | B4:3 | C5:2 C5 | G4:3 | A4:2 A4 | C5:1.5 B4:0.5 A4 | G4:1.5 A4:0.5 G4 | E4:3 | A4:2 A4 | C5:1.5 B4:0.5 A4 | G4:1.5 A4:0.5 G4 | E4:3 | D5:2 D5 | F5:1.5 D5:0.5 B4 | C5:3 | E5:3 | C5 G4 E4 | G4:1.5 F4:0.5 D4 | C4:3',
    goodFor: ['piano', 'violin', 'guitar', 'ukulele', 'charango'], publicDomain: true,
  },
  {
    id: 'mary-lamb', title: 'Mary Had a Little Lamb', artist: 'Canción infantil tradicional', year: 1830, genre: 'Infantil', key: 'C', tempo: 100, beats: 4, difficulty: 1,
    strum: 'A · A · A · A ·',
    sections: [{ name: 'Canción', bars: ['C', 'C', 'G', 'C', 'C', 'C', 'G', 'C'] }],
    melody: 'E4 D4 C4 D4 | E4 E4 E4:2 | D4 D4 D4:2 | E4 G4 G4:2 | E4 D4 C4 D4 | E4 E4 E4 E4 | D4 D4 E4 D4 | C4:4',
    goodFor: ['piano', 'violin', 'ukulele', 'guitar', 'charango'], publicDomain: true,
    tip: 'Solo tres notas (Do, Re, Mi): perfecta para la primera melodía.',
  },
  {
    id: 'london-bridge', title: 'London Bridge Is Falling Down', artist: 'Canción infantil tradicional', genre: 'Infantil', key: 'C', tempo: 100, beats: 4, difficulty: 1,
    strum: 'A · A · A · A ·',
    sections: [{ name: 'Canción', bars: ['C', 'C', 'G', 'C', 'C', 'C', 'G', 'C'] }],
    melody: 'G4:1.5 A4:0.5 G4 F4 | E4 F4 G4:2 | D4 E4 F4:2 | E4 F4 G4:2 | G4:1.5 A4:0.5 G4 F4 | E4 F4 G4:2 | D4:2 G4:2 | E4 C4:3',
    goodFor: ['piano', 'violin', 'ukulele', 'guitar', 'charango'], publicDomain: true,
  },
  {
    id: 'row-boat', title: 'Row, Row, Row Your Boat', artist: 'Canción infantil tradicional', year: 1852, genre: 'Infantil', key: 'C', tempo: 90, beats: 3, difficulty: 1,
    strum: 'A · ·',
    sections: [{ name: 'Canción', bars: ['C', 'C', 'C', 'C', 'C', 'C', 'G', 'C'] }],
    melody: 'C4:1.5 C4:1.5 | C4 D4:0.5 E4:1.5 | E4 D4:0.5 E4 F4:0.5 | G4:3 | C5:0.5 C5:0.5 C5:0.5 G4:0.5 G4:0.5 G4:0.5 | E4:0.5 E4:0.5 E4:0.5 C4:0.5 C4:0.5 C4:0.5 | G4 F4:0.5 E4 D4:0.5 | C4:3',
    goodFor: ['piano', 'violin', 'ukulele', 'guitar'], publicDomain: true,
    tip: 'En 6/8 (cada pulso se divide en tres). También se canta en canon.',
  },
  {
    id: 'joy-world', title: 'Joy to the World (primera frase)', artist: 'G. F. Händel / L. Mason', year: 1839, genre: 'Navidad', key: 'C', tempo: 90, beats: 2, difficulty: 1,
    strum: 'A A',
    sections: [{ name: 'Primera frase', bars: ['C', 'C', 'F G', 'C'] }],
    melody: 'C5 B4:0.75 A4:0.25 | G4:1.5 F4:0.5 | E4 D4 | C4:2',
    goodFor: ['piano', 'violin', 'guitar', 'ukulele'], publicDomain: true,
    tip: 'La frase es la escala de Do mayor bajando entera: buen ejercicio de escala con música.',
  },

  /* --- Más pop, rock, country y soul (solo progresión) --- */
  {
    id: 'someone-you-loved', title: 'Someone You Loved', artist: 'Lewis Capaldi', year: 2018, genre: 'Pop / balada', key: 'Db', tempo: 110, beats: 4, difficulty: 1, capo: 1,
    strum: 'A · · · A · · ·',
    sections: [
      { name: 'Estrofa', bars: ['C', 'G', 'Am', 'F'], repeat: 4 },
      { name: 'Pre-estribillo', bars: ['C', 'G', 'Am', 'F'], repeat: 2 },
      { name: 'Estribillo', bars: ['C', 'G', 'Am', 'F'], repeat: 4 },
      { name: 'Estrofa', bars: ['C', 'G', 'Am', 'F'], repeat: 2 },
      { name: 'Pre-estribillo', bars: ['C', 'G', 'Am', 'F'], repeat: 2 },
      { name: 'Estribillo', bars: ['C', 'G', 'Am', 'F'], repeat: 4 },
      { name: 'Puente', bars: ['C', 'G', 'Am', 'F'], repeat: 2 },
      { name: 'Estribillo', bars: ['C', 'G', 'Am', 'F'], repeat: 4 },
      { name: 'Final', bars: ['C'] },
    ],
    goodFor: ['piano', 'guitar', 'ukulele'], publicDomain: false,
    tip: 'En guitarra, cejilla en el 1.er traste con formas de C, G, Am y F.',
  },
  {
    id: 'stay-with-me', title: 'Stay with Me', artist: 'Sam Smith', year: 2014, genre: 'Soul / pop', key: 'C', tempo: 84, beats: 4, difficulty: 1,
    strum: 'A · · · A · · ·',
    sections: [
      { name: 'Estrofa', bars: ['Am', 'F', 'C', 'C'], repeat: 4 },
      { name: 'Estribillo', bars: ['Am', 'F', 'C', 'C'], repeat: 4 },
      { name: 'Estrofa', bars: ['Am', 'F', 'C', 'C'], repeat: 4 },
      { name: 'Estribillo', bars: ['Am', 'F', 'C', 'C'], repeat: 4 },
      { name: 'Estribillo', bars: ['Am', 'F', 'C', 'C'], repeat: 4 },
    ],
    goodFor: ['piano', 'guitar'], publicDomain: false,
  },
  {
    id: 'hello-adele', title: 'Hello', artist: 'Adele', year: 2015, genre: 'Pop / balada', key: 'Fm', tempo: 79, beats: 4, difficulty: 2,
    strum: 'A · · · A · · ·',
    sections: [
      { name: 'Intro', bars: ['Fm', 'Ab', 'Eb', 'Db'] },
      { name: 'Estrofa', bars: ['Fm', 'Ab', 'Eb', 'Db'], repeat: 4 },
      { name: 'Pre-estribillo', bars: ['Fm', 'Eb', 'Db', 'Db'] },
      { name: 'Estribillo', bars: ['Fm', 'Db', 'Ab', 'Eb'], repeat: 4 },
      { name: 'Estrofa 2', bars: ['Fm', 'Ab', 'Eb', 'Db'], repeat: 2 },
      { name: 'Pre-estribillo', bars: ['Fm', 'Eb', 'Db', 'Db'] },
      { name: 'Estribillo', bars: ['Fm', 'Db', 'Ab', 'Eb'], repeat: 4 },
      { name: 'Puente', bars: ['Fm', 'Db', 'Ab', 'Eb'], repeat: 2 },
      { name: 'Estribillo', bars: ['Fm', 'Db', 'Ab', 'Eb'], repeat: 4 },
      { name: 'Final', bars: ['Fm'] },
    ],
    goodFor: ['piano'], publicDomain: false,
    tip: 'En guitarra, cejilla en el 1.er traste con formas de Em, G, D y C.',
  },
  {
    id: 'set-fire', title: 'Set Fire to the Rain', artist: 'Adele', year: 2011, genre: 'Pop', key: 'Dm', tempo: 108, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Estrofa', bars: ['Dm', 'Bb', 'F', 'C'], repeat: 4 },
    ],
    goodFor: ['piano', 'guitar'], publicDomain: false,
  },
  {
    id: 'royals', title: 'Royals', artist: 'Lorde', year: 2013, genre: 'Pop', key: 'D', tempo: 85, beats: 4, difficulty: 1,
    strum: 'A · · · A · · ·',
    sections: [
      { name: 'Intro', bars: ['D', 'D', 'D', 'D'] },
      { name: 'Estrofa', bars: ['D', 'D', 'D', 'D', 'D', 'D', 'D', 'D'], repeat: 2 },
      { name: 'Pre-estribillo', bars: ['C', 'C', 'C', 'G'], repeat: 2 },
      { name: 'Estribillo', bars: ['D', 'D', 'C', 'G'], repeat: 2 },
      { name: 'Estrofa 2', bars: ['D', 'D', 'D', 'D', 'D', 'D', 'D', 'D'], repeat: 2 },
      { name: 'Pre-estribillo', bars: ['C', 'C', 'C', 'G'], repeat: 2 },
      { name: 'Estribillo', bars: ['D', 'D', 'C', 'G'], repeat: 2 },
      { name: 'Puente', bars: ['D', 'D', 'C', 'G'], repeat: 2 },
      { name: 'Estribillo', bars: ['D', 'D', 'C', 'G'], repeat: 2 },
    ],
    goodFor: ['piano', 'guitar', 'bass'], publicDomain: false,
  },
  {
    id: 'demons', title: 'Demons', artist: 'Imagine Dragons', year: 2012, genre: 'Pop / rock', key: 'Eb', tempo: 90, beats: 4, difficulty: 1, capo: 3,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Intro', bars: ['C', 'G', 'Am', 'F'], repeat: 2 },
      { name: 'Estrofa', bars: ['C', 'G', 'Am', 'F'], repeat: 2 },
      { name: 'Pre-estribillo', bars: ['C', 'G', 'Am', 'F'] },
      { name: 'Estribillo', bars: ['C', 'G', 'Am', 'F'], repeat: 2 },
      { name: 'Estrofa', bars: ['C', 'G', 'Am', 'F'], repeat: 2 },
      { name: 'Pre-estribillo', bars: ['C', 'G', 'Am', 'F'] },
      { name: 'Estribillo', bars: ['C', 'G', 'Am', 'F'], repeat: 2 },
      { name: 'Puente', bars: ['C', 'G', 'Am', 'F'], repeat: 2 },
      { name: 'Estribillo', bars: ['C', 'G', 'Am', 'F'], repeat: 2 },
      { name: 'Final', bars: ['C'] },
    ],
    goodFor: ['guitar', 'piano', 'ukulele'], publicDomain: false,
    tip: 'Cejilla en el 3.er traste con formas de C, G, Am y F (suena en Mi bemol).',
  },
  {
    id: 'believer', title: 'Believer', artist: 'Imagine Dragons', year: 2017, genre: 'Pop / rock', key: 'Bbm', tempo: 125, beats: 4, difficulty: 2,
    strum: 'A · · A · · A ·',
    sections: [
      { name: 'Intro', bars: ['Bbm', 'Gb', 'Db', 'Ab'], repeat: 2 },
      { name: 'Estrofa', bars: ['Bbm', 'Gb', 'Db', 'Ab'], repeat: 2 },
      { name: 'Pre-estribillo', bars: ['Bbm', 'Gb', 'Db', 'Ab'], repeat: 2 },
      { name: 'Estribillo', bars: ['Bbm', 'Gb', 'Db', 'Ab'], repeat: 2 },
      { name: 'Estrofa', bars: ['Bbm', 'Gb', 'Db', 'Ab'], repeat: 2 },
      { name: 'Pre-estribillo', bars: ['Bbm', 'Gb', 'Db', 'Ab'], repeat: 2 },
      { name: 'Estribillo', bars: ['Bbm', 'Gb', 'Db', 'Ab'], repeat: 2 },
      { name: 'Puente', bars: ['Bbm', 'Gb', 'Db', 'Ab'], repeat: 4 },
      { name: 'Estribillo', bars: ['Bbm', 'Gb', 'Db', 'Ab'], repeat: 2 },
    ],
    goodFor: ['piano', 'guitar', 'bass'], publicDomain: false,
    tip: 'En guitarra, cejilla en el 1.er traste con formas de Am, F, C y G.',
  },
  {
    id: 'dont-look-back', title: "Don't Look Back in Anger", artist: 'Oasis', year: 1996, genre: 'Britpop', key: 'C', tempo: 82, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Intro', bars: ['C', 'F', 'C', 'F'] },
      { name: 'Estrofa', bars: ['C', 'G', 'Am', 'E', 'F', 'G', 'C Am', 'G'], repeat: 2 },
      { name: 'Pre-estribillo', bars: ['F', 'Fm', 'C', 'C', 'F', 'Fm', 'C', 'C', 'F', 'G', 'E', 'Am', 'G', 'F', 'G', 'F', 'G', 'G'] },
      { name: 'Estribillo', bars: ['C', 'G', 'Am', 'E', 'F', 'G', 'C Am', 'G'], repeat: 2 },
      { name: 'Estrofa 2', bars: ['C', 'G', 'Am', 'E', 'F', 'G', 'C Am', 'G'], repeat: 2 },
      { name: 'Pre-estribillo', bars: ['F', 'Fm', 'C', 'C', 'F', 'Fm', 'C', 'C', 'F', 'G', 'E', 'Am', 'G', 'F', 'G', 'F', 'G', 'G'] },
      { name: 'Estribillo', bars: ['C', 'G', 'Am', 'E', 'F', 'G', 'C Am', 'G'], repeat: 2 },
      { name: 'Solo', bars: ['C', 'G', 'Am', 'E', 'F', 'G', 'C Am', 'G'], repeat: 2 },
      { name: 'Estribillo', bars: ['C', 'G', 'Am', 'E', 'F', 'G', 'C Am', 'G'], repeat: 4 },
      { name: 'Final', bars: ['F', 'Fm', 'C'] },
    ],
    goodFor: ['guitar', 'piano'], publicDomain: false,
  },
  {
    id: 'where-is-my-mind', title: 'Where Is My Mind?', artist: 'Pixies', year: 1988, genre: 'Rock alternativo', key: 'E', tempo: 81, beats: 4, difficulty: 2,
    strum: 'A · A A · A A ·',
    sections: [
      { name: 'Intro', bars: ['E', 'C#m', 'G#', 'A'], repeat: 2 },
      { name: 'Estribillo', bars: ['E', 'C#m', 'G#', 'A'], repeat: 2 },
      { name: 'Estrofa', bars: ['E', 'C#m', 'G#', 'A'], repeat: 4 },
      { name: 'Estribillo', bars: ['E', 'C#m', 'G#', 'A'], repeat: 3 },
      { name: 'Interludio', bars: ['E', 'C#m', 'G#', 'A'], repeat: 2 },
      { name: 'Estrofa', bars: ['E', 'C#m', 'G#', 'A'], repeat: 4 },
      { name: 'Estribillo', bars: ['E', 'C#m', 'G#', 'A'], repeat: 3 },
      { name: 'Final', bars: ['E', 'C#m', 'G#', 'A'], repeat: 4 },
    ],
    goodFor: ['guitar', 'bass', 'piano'], publicDomain: false,
  },
  {
    id: 'fast-car', title: 'Fast Car', artist: 'Tracy Chapman', year: 1988, genre: 'Folk / pop', key: 'D', tempo: 104, beats: 4, difficulty: 2, capo: 2,
    strum: 'A A A A A A A A',
    sections: [
      { name: 'Intro', bars: ['C', 'G', 'Em', 'D'], repeat: 2 },
      { name: 'Estrofa', bars: ['C', 'G', 'Em', 'D'], repeat: 4 },
      { name: 'Estrofa', bars: ['C', 'G', 'Em', 'D'], repeat: 4 },
      { name: 'Estribillo', bars: ['C', 'G', 'Em', 'D'], repeat: 4 },
      { name: 'Estrofa', bars: ['C', 'G', 'Em', 'D'], repeat: 4 },
      { name: 'Estribillo', bars: ['C', 'G', 'Em', 'D'], repeat: 4 },
      { name: 'Estrofa', bars: ['C', 'G', 'Em', 'D'], repeat: 4 },
      { name: 'Final', bars: ['C', 'G', 'Em', 'D'], repeat: 2 },
    ],
    goodFor: ['guitar'], publicDomain: false,
    tip: 'Cejilla en el 2.º traste; en el original se arpegia (C con la 1.ª cuerda en el traste 3).',
  },
  {
    id: 'hurt', title: 'Hurt', artist: 'Nine Inch Nails (versión de Johnny Cash)', year: 1994, genre: 'Rock / country', key: 'Am', tempo: 92, beats: 4, difficulty: 1,
    strum: 'A · · · A · · ·',
    sections: [
      { name: 'Intro', bars: ['Am', 'C', 'D', 'D'] },
      { name: 'Estrofa', bars: ['Am', 'C', 'D', 'D', 'Am', 'C', 'D', 'D'], repeat: 2 },
      { name: 'Estribillo', bars: ['G', 'Am', 'F', 'C', 'G', 'Am', 'F', 'C'] },
      { name: 'Estrofa 2', bars: ['Am', 'C', 'D', 'D', 'Am', 'C', 'D', 'D'], repeat: 2 },
      { name: 'Estribillo', bars: ['G', 'Am', 'F', 'C', 'G', 'Am', 'F', 'C'] },
      { name: 'Estribillo', bars: ['G', 'Am', 'F', 'C', 'G', 'Am', 'F', 'C'] },
    ],
    goodFor: ['guitar', 'piano'], publicDomain: false,
  },
  {
    id: 'ring-of-fire', title: 'Ring of Fire', artist: 'Johnny Cash', year: 1963, genre: 'Country', key: 'G', tempo: 105, beats: 4, difficulty: 1,
    strum: 'A · R A · R A ·',
    sections: [
      { name: 'Intro', bars: ['G', 'C G', 'G', 'D G'] },
      { name: 'Estrofa', bars: ['G', 'C G', 'G', 'D G'], repeat: 2 },
      { name: 'Estribillo', bars: ['D', 'C G', 'D', 'C G', 'G', 'C G', 'D G', 'G'] },
      { name: 'Interludio', bars: ['G', 'C G', 'G', 'D G'] },
      { name: 'Estrofa', bars: ['G', 'C G', 'G', 'D G'], repeat: 2 },
      { name: 'Estribillo', bars: ['D', 'C G', 'D', 'C G', 'G', 'C G', 'D G', 'G'] },
      { name: 'Interludio', bars: ['G', 'C G', 'G', 'D G'] },
      { name: 'Estribillo', bars: ['D', 'C G', 'D', 'C G', 'G', 'C G', 'D G', 'G'] },
      { name: 'Final', bars: ['G', 'C G', 'D G', 'G'] },
    ],
    goodFor: ['guitar', 'bass', 'ukulele'], publicDomain: false,
    tip: 'Ritmo de country: bajo en el pulso y rasgueo arriba en el contratiempo.',
  },
  {
    id: 'jolene', title: 'Jolene', artist: 'Dolly Parton', year: 1973, genre: 'Country', key: 'Am', tempo: 111, beats: 4, difficulty: 1,
    strum: 'A R A R A R A R',
    sections: [
      { name: 'Intro', bars: ['Am', 'Am', 'Am', 'Am'] },
      { name: 'Estribillo', bars: ['Am', 'C', 'G', 'Am', 'G', 'Em', 'Am', 'Am'], repeat: 2 },
      { name: 'Estrofa', bars: ['Am', 'C', 'G', 'Am', 'G', 'Em', 'Am', 'Am'], repeat: 4 },
      { name: 'Estribillo', bars: ['Am', 'C', 'G', 'Am', 'G', 'Em', 'Am', 'Am'], repeat: 2 },
      { name: 'Estrofa', bars: ['Am', 'C', 'G', 'Am', 'G', 'Em', 'Am', 'Am'], repeat: 2 },
      { name: 'Estribillo', bars: ['Am', 'C', 'G', 'Am', 'G', 'Em', 'Am', 'Am'], repeat: 2 },
      { name: 'Final', bars: ['Am', 'Am', 'Am', 'Am'] },
    ],
    goodFor: ['guitar', 'ukulele', 'charango'], publicDomain: false,
  },
  {
    id: 'country-roads', title: 'Take Me Home, Country Roads', artist: 'John Denver', year: 1971, genre: 'Country / folk', key: 'G', tempo: 82, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Estrofa', bars: ['G', 'Em', 'D', 'C G', 'G', 'Em', 'D', 'C G'] },
      { name: 'Estribillo', bars: ['G', 'D', 'Em', 'C', 'G', 'D', 'C', 'G'] },
      { name: 'Estrofa', bars: ['G', 'Em', 'D', 'C G', 'G', 'Em', 'D', 'C G'] },
      { name: 'Estribillo', bars: ['G', 'D', 'Em', 'C', 'G', 'D', 'C', 'G'] },
      { name: 'Puente', bars: ['Em', 'D', 'G', 'G', 'C', 'G', 'D', 'D', 'Em', 'F', 'C', 'G', 'D', 'D7'] },
      { name: 'Estribillo', bars: ['G', 'D', 'Em', 'C', 'G', 'D', 'C', 'G'], repeat: 2 },
      { name: 'Final', bars: ['D', 'G', 'D', 'G'] },
    ],
    goodFor: ['guitar', 'ukulele', 'charango'], publicDomain: false,
  },
  {
    id: 'delilah', title: 'Hey There Delilah', artist: "Plain White T's", year: 2006, genre: 'Pop / acústico', key: 'D', tempo: 104, beats: 4, difficulty: 2,
    strum: 'A R A R A R A R',
    sections: [
      { name: 'Intro', bars: ['D', 'F#m', 'D', 'F#m'] },
      { name: 'Estrofa', bars: ['D', 'F#m', 'D', 'F#m', 'Bm', 'G', 'A', 'Bm'], repeat: 2 },
      { name: 'Estribillo', bars: ['D', 'Bm', 'D', 'Bm', 'D', 'Bm', 'D', 'D'] },
      { name: 'Estrofa', bars: ['D', 'F#m', 'D', 'F#m', 'Bm', 'G', 'A', 'Bm'], repeat: 2 },
      { name: 'Estribillo', bars: ['D', 'Bm', 'D', 'Bm', 'D', 'Bm', 'D', 'D'] },
      { name: 'Puente', bars: ['G', 'A', 'Bm', 'Bm', 'G', 'A', 'Bm', 'Bm', 'G', 'A', 'Bm', 'Bm', 'G', 'A', 'A', 'A'] },
      { name: 'Estrofa', bars: ['D', 'F#m', 'D', 'F#m', 'Bm', 'G', 'A', 'Bm'], repeat: 2 },
      { name: 'Estribillo', bars: ['D', 'Bm', 'D', 'Bm', 'D', 'Bm', 'D', 'D'], repeat: 2 },
      { name: 'Final', bars: ['D'] },
    ],
    goodFor: ['guitar', 'ukulele'], publicDomain: false,
  },
  {
    id: 'feeling-good', title: 'Feeling Good', artist: 'Nina Simone', year: 1965, genre: 'Soul / jazz', key: 'Gm', tempo: 70, beats: 4, difficulty: 2,
    strum: 'A · · · A · · ·',
    sections: [
      { name: 'Estrofa', bars: ['Gm Gm/F', 'Eb D'], repeat: 4 },
      { name: 'Estrofa 2', bars: ['Gm Gm/F', 'Eb D'], repeat: 4 },
      { name: 'Estrofa 3', bars: ['Gm Gm/F', 'Eb D'], repeat: 4 },
      { name: 'Estrofa 4', bars: ['Gm Gm/F', 'Eb D'], repeat: 4 },
      { name: 'Final', bars: ['Gm'] },
    ],
    goodFor: ['piano', 'bass', 'guitar'], publicDomain: false,
    tip: 'El bajo baja por grados: Sol, Fa, Mi bemol, Re.',
  },

  /* --- Jazz y bossa (estándares: solo los acordes) --- */
  {
    id: 'autumn-leaves', title: 'Autumn Leaves (Les feuilles mortes)', artist: 'Joseph Kosma', year: 1945, genre: 'Jazz', key: 'Gm', tempo: 120, beats: 4, difficulty: 3,
    strum: 'A · A · A · A ·',
    sections: [
      { name: 'A', bars: ['Cm7', 'F7', 'Bbmaj7', 'Ebmaj7', 'Am7b5', 'D7', 'Gm', 'Gm'], repeat: 2 },
      { name: 'B', bars: ['Am7b5', 'D7', 'Gm', 'Gm', 'Cm7', 'F7', 'Bbmaj7', 'Ebmaj7'] },
      { name: 'C', bars: ['Am7b5', 'D7', 'Gm7 Gb7', 'Fm7 E7', 'Ebmaj7', 'Am7b5 D7', 'Gm', 'Gm'] },
    ],
    goodFor: ['piano', 'guitar', 'bass'], publicDomain: false,
    tip: 'Dos ii–V–I: uno en Si bemol mayor y otro en Sol menor. El estándar con el que se aprende jazz.',
  },
  {
    id: 'fly-me', title: 'Fly Me to the Moon', artist: 'Bart Howard', year: 1954, genre: 'Jazz', key: 'C', tempo: 120, beats: 4, difficulty: 3,
    strum: 'A · A · A · A ·',
    sections: [
      { name: 'A', bars: ['Am7', 'Dm7', 'G7', 'Cmaj7 C7', 'Fmaj7', 'Bm7b5', 'E7', 'Am7 A7'] },
      { name: 'B', bars: ['Dm7', 'G7', 'Cmaj7', 'Am7', 'Dm7', 'G7', 'Cmaj7', 'Bm7b5 E7'] },
      { name: 'A', bars: ['Am7', 'Dm7', 'G7', 'Cmaj7 C7', 'Fmaj7', 'Bm7b5', 'E7', 'Am7 A7'] },
      { name: 'B2', bars: ['Dm7', 'G7', 'Em7', 'A7', 'Dm7', 'G7', 'Cmaj7', 'Bm7b5 E7'] },
    ],
    goodFor: ['piano', 'guitar', 'bass'], publicDomain: false,
    tip: 'Una cadena de quintas: cada acorde lleva al siguiente.',
  },
  {
    id: 'blue-bossa', title: 'Blue Bossa', artist: 'Kenny Dorham', year: 1963, genre: 'Bossa nova / jazz', key: 'Cm', tempo: 140, beats: 4, difficulty: 3,
    strum: 'A · R A · R A ·',
    sections: [
      { name: 'Tema', bars: ['Cm7', 'Cm7', 'Fm7', 'Fm7', 'Dm7b5', 'G7', 'Cm7', 'Cm7', 'Ebm7', 'Ab7', 'Dbmaj7', 'Dbmaj7', 'Dm7b5', 'G7', 'Cm7', 'Dm7b5 G7'], repeat: 2 },
    ],
    goodFor: ['piano', 'guitar', 'bass'], publicDomain: false,
    tip: 'Ritmo de bossa: bajo en 1 y 3, acorde sincopado. Modula a Re bemol a mitad del tema.',
  },
  {
    id: 'take-five', title: 'Take Five', artist: 'The Dave Brubeck Quartet', year: 1959, genre: 'Jazz', key: 'Ebm', tempo: 172, beats: 5, difficulty: 2,
    strum: 'A · · A ·',
    sections: [
      { name: 'Intro', bars: ['Ebm Bbm7'], repeat: 4 },
      { name: 'A', bars: ['Ebm Bbm7'], repeat: 8 },
      { name: 'A2', bars: ['Ebm Bbm7'], repeat: 8 },
      { name: 'B', bars: ['Bmaj7', 'Abm7', 'Bbm7', 'Ebm7', 'Abm7', 'Db7', 'Gbmaj7', 'Gbmaj7', 'Bmaj7', 'Abm7', 'Bbm7', 'Ebm7', 'Abm7', 'Db7', 'Gbmaj7', 'Gbmaj7'] },
      { name: 'A', bars: ['Ebm Bbm7'], repeat: 8 },
    ],
    goodFor: ['piano', 'bass', 'guitar'], publicDomain: false,
    tip: 'En 5/4: cuenta 3 + 2. Dos acordes que se repiten bajo el tema.',
  },

  /* --- Dominio público: melodías infantiles --- */
  {
    id: 'old-macdonald', title: 'Old MacDonald Had a Farm (primera frase)', artist: 'Canción infantil tradicional', genre: 'Infantil', key: 'G', tempo: 110, beats: 4, difficulty: 1,
    strum: 'A · A · A · A ·',
    sections: [{ name: 'Primera frase', bars: ['G', 'C G', 'G D', 'G'] }],
    melody: 'G4 G4 G4 D4 | E4 E4 D4:2 | B4 B4 A4 A4 | G4:4',
    goodFor: ['piano', 'violin', 'ukulele', 'guitar', 'charango'], publicDomain: true,
  },
  {
    id: 'yankee-doodle', title: 'Yankee Doodle', artist: 'Canción tradicional', year: 1775, genre: 'Tradicional', key: 'C', tempo: 120, beats: 4, difficulty: 1,
    strum: 'A · A · A · A ·',
    sections: [{ name: 'Estrofa', bars: ['C', 'C G', 'C', 'G', 'C', 'F', 'G', 'C'] }],
    melody: 'C4 C4 D4 E4 | C4 E4 D4 G3 | C4 C4 D4 E4 | C4:2 B3:2 | C4 C4 D4 E4 | F4 E4 D4 C4 | B3 G3 A3 B3 | C4:2 C4:2',
    goodFor: ['piano', 'violin', 'guitar', 'ukulele'], publicDomain: true,
  },
  {
    id: 'hot-cross-buns', title: 'Hot Cross Buns', artist: 'Canción infantil tradicional', genre: 'Infantil', key: 'C', tempo: 100, beats: 4, difficulty: 1,
    strum: 'A · A · A · A ·',
    sections: [{ name: 'Canción', bars: ['C', 'C', 'C G', 'C'] }],
    melody: 'E4 D4 C4:2 | E4 D4 C4:2 | C4:0.5 C4:0.5 C4:0.5 C4:0.5 D4:0.5 D4:0.5 D4:0.5 D4:0.5 | E4 D4 C4:2',
    goodFor: ['violin', 'piano', 'ukulele', 'guitar'], publicDomain: true,
    tip: 'La primera canción de muchos métodos de violín y flauta: solo Mi, Re y Do.',
  },
  {
    id: 'la-cucaracha', title: 'La Cucaracha', artist: 'Canción tradicional mexicana', genre: 'Tradicional mexicana', key: 'C', tempo: 160, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [{ name: 'Estrofa', bars: ['C', 'C', 'G7', 'G7', 'G7', 'G7', 'C', 'C'], repeat: 2 }],
    goodFor: ['guitar', 'ukulele', 'charango', 'piano'], publicDomain: true,
    tip: 'Tónica y dominante: el primer cambio de acordes de muchísimas canciones populares.',
  },

  /* --- Clásicos de los 50 y 60 --- */
  {
    id: 'heart-and-soul', title: "Heart and Soul", artist: "Hoagy Carmichael", year: 1938, genre: "Pop clásico", key: 'C', tempo: 110, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    tip: 'La pieza que todo el mundo toca a cuatro manos en el piano.',
    sections: [
      { name: 'Estrofa', bars: ['C', 'Am', 'F', 'G'], repeat: 4 },
      { name: 'Estrofa', bars: ['C', 'Am', 'F', 'G'], repeat: 4 },
    ],
    goodFor: ['piano', 'ukulele', 'guitar'], publicDomain: false,
  },
  {
    id: 'earth-angel', title: "Earth Angel", artist: "The Penguins", year: 1954, genre: "Doo-wop", key: 'C', tempo: 64, beats: 4, difficulty: 1,
    strum: 'A A A A A A A A',
    sections: [
      { name: 'Estrofa', bars: ['C', 'Am', 'F', 'G'], repeat: 2 },
      { name: 'Estrofa', bars: ['C', 'Am', 'F', 'G'], repeat: 2 },
      { name: 'Puente', bars: ['F', 'F', 'C', 'C', 'F', 'F', 'D7', 'G7'] },
      { name: 'Estrofa', bars: ['C', 'Am', 'F', 'G'], repeat: 2 },
      { name: 'Puente', bars: ['F', 'F', 'C', 'C', 'F', 'F', 'D7', 'G7'] },
      { name: 'Estrofa', bars: ['C', 'Am', 'F', 'G'], repeat: 2 },
      { name: 'Final', bars: ['C'] },
    ],
    goodFor: ['piano', 'guitar', 'ukulele'], publicDomain: false,
  },
  {
    id: 'blue-moon', title: "Blue Moon", artist: "Rodgers & Hart", year: 1934, genre: "Pop clásico", key: 'C', tempo: 90, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'A', bars: ['C', 'Am', 'F', 'G'], repeat: 2 },
      { name: 'A2', bars: ['C', 'Am', 'F', 'G'], repeat: 2 },
      { name: 'B', bars: ['Dm7 G7', 'C', 'Dm7 G7', 'C', 'Fm7 Bb7', 'Eb', 'Dm7', 'G7'] },
      { name: 'A', bars: ['C', 'Am', 'F', 'G', 'C', 'Am', 'F G', 'C'] },
    ],
    goodFor: ['piano', 'guitar', 'ukulele'], publicDomain: false,
  },
  {
    id: 'unchained', title: "Unchained Melody", artist: "The Righteous Brothers", year: 1965, genre: "Balada", key: 'C', tempo: 70, beats: 4, difficulty: 1,
    strum: 'A A A A A A A A',
    sections: [
      { name: 'Estrofa', bars: ['C', 'Am', 'F', 'G', 'C', 'Am', 'G', 'G'], repeat: 2 },
      { name: 'Estribillo', bars: ['C', 'G', 'Am', 'Em', 'F', 'G', 'C', 'C'] },
      { name: 'Puente', bars: ['F', 'G', 'F', 'Eb', 'F', 'G', 'C', 'C', 'F', 'G', 'F', 'Eb', 'F', 'G', 'C', 'G'] },
      { name: 'Estrofa', bars: ['C', 'Am', 'F', 'G', 'C', 'Am', 'G', 'G'], repeat: 2 },
      { name: 'Estribillo', bars: ['C', 'G', 'Am', 'Em', 'F', 'G', 'C', 'C'] },
    ],
    goodFor: ['piano', 'guitar'], publicDomain: false,
  },
  {
    id: 'love-me-do', title: "Love Me Do", artist: "The Beatles", year: 1962, genre: "Pop / rock", key: 'G', tempo: 147, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Intro', bars: ['G', 'C', 'G', 'C'] },
      { name: 'Estrofa', bars: ['G', 'C', 'G', 'C', 'G', 'C', 'G', 'G'], repeat: 2 },
      { name: 'Puente', bars: ['D', 'D', 'C', 'G', 'D', 'D', 'G', 'G'] },
      { name: 'Estrofa', bars: ['G', 'C', 'G', 'C', 'G', 'C', 'G', 'G'] },
      { name: 'Solo', bars: ['D', 'D', 'C', 'G', 'D', 'D', 'G', 'G'] },
      { name: 'Estrofa', bars: ['G', 'C', 'G', 'C', 'G', 'C', 'G', 'G'] },
      { name: 'Final', bars: ['G', 'C', 'G', 'C', 'G'] },
    ],
    goodFor: ['guitar', 'ukulele', 'bass'], publicDomain: false,
  },
  {
    id: 'wild-thing', title: "Wild Thing", artist: "The Troggs", year: 1966, genre: "Rock", key: 'A', tempo: 105, beats: 4, difficulty: 1,
    strum: 'A · A A · A A ·',
    tip: 'Tres acordes y mucha actitud: ideal para empezar con el rock.',
    sections: [
      { name: 'Intro', bars: ['A D', 'E D'], repeat: 2 },
      { name: 'Estribillo', bars: ['A D', 'E D', 'A D', 'E D', 'D E', 'D E', 'A D', 'E D'] },
      { name: 'Puente', bars: ['A G', 'A G', 'A G', 'A G'] },
      { name: 'Estribillo', bars: ['A D', 'E D', 'A D', 'E D', 'D E', 'D E', 'A D', 'E D'] },
      { name: 'Solo', bars: ['A D', 'E D'], repeat: 4 },
      { name: 'Estribillo', bars: ['A D', 'E D', 'A D', 'E D', 'D E', 'D E', 'A D', 'E D'] },
      { name: 'Puente', bars: ['A G', 'A G', 'A G', 'A G'] },
      { name: 'Final', bars: ['A D', 'E D', 'A'] },
    ],
    goodFor: ['guitar', 'bass'], publicDomain: false,
  },
  {
    id: 'louie-louie', title: "Louie Louie", artist: "The Kingsmen", year: 1963, genre: "Rock and roll", key: 'A', tempo: 120, beats: 4, difficulty: 1,
    strum: 'A A A · A A ·',
    sections: [
      { name: 'Intro', bars: ['A D', 'Em D'], repeat: 4 },
      { name: 'Estribillo', bars: ['A D', 'Em D'], repeat: 4 },
      { name: 'Estrofa', bars: ['A D', 'Em D'], repeat: 8 },
      { name: 'Estribillo', bars: ['A D', 'Em D'], repeat: 4 },
      { name: 'Estrofa', bars: ['A D', 'Em D'], repeat: 8 },
      { name: 'Estribillo', bars: ['A D', 'Em D'], repeat: 4 },
      { name: 'Solo', bars: ['A D', 'Em D'], repeat: 8 },
      { name: 'Estrofa', bars: ['A D', 'Em D'], repeat: 8 },
      { name: 'Estribillo', bars: ['A D', 'Em D'], repeat: 4 },
      { name: 'Final', bars: ['A D', 'Em D', 'A'] },
    ],
    goodFor: ['guitar', 'bass', 'piano'], publicDomain: false,
  },
  {
    id: 'gloria', title: "Gloria", artist: "Them", year: 1964, genre: "Rock", key: 'E', tempo: 140, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Intro', bars: ['E D', 'A A'], repeat: 4 },
      { name: 'Estrofa', bars: ['E D', 'A A'], repeat: 8 },
      { name: 'Estribillo', bars: ['E D', 'A A'], repeat: 4 },
      { name: 'Estrofa', bars: ['E D', 'A A'], repeat: 8 },
      { name: 'Estribillo', bars: ['E D', 'A A'], repeat: 4 },
      { name: 'Final', bars: ['E D', 'A A', 'E'] },
    ],
    goodFor: ['guitar', 'bass'], publicDomain: false,
  },
  {
    id: 'hey-joe', title: "Hey Joe", artist: "The Jimi Hendrix Experience", year: 1966, genre: "Rock", key: 'E', tempo: 82, beats: 4, difficulty: 2,
    strum: 'A · A R · R A R',
    tip: 'Una vuelta entera al círculo de quintas: C, G, D, A, E.',
    sections: [
      { name: 'Intro', bars: ['E', 'E', 'E', 'E'] },
      { name: 'Estrofa', bars: ['C G', 'D A', 'E', 'E'], repeat: 4 },
      { name: 'Estrofa', bars: ['C G', 'D A', 'E', 'E'], repeat: 4 },
      { name: 'Solo', bars: ['C G', 'D A', 'E', 'E'], repeat: 4 },
      { name: 'Estrofa', bars: ['C G', 'D A', 'E', 'E'], repeat: 4 },
      { name: 'Final', bars: ['C G', 'D A', 'E', 'E'], repeat: 2 },
    ],
    goodFor: ['guitar', 'bass'], publicDomain: false,
  },

  /* --- Rock y pop de los 70 a hoy --- */
  {
    id: 'watchtower', title: "All Along the Watchtower", artist: "Bob Dylan / Jimi Hendrix", year: 1967, genre: "Rock", key: 'C#m', tempo: 113, beats: 4, difficulty: 2,
    strum: 'A · A R · R A R',
    tip: 'Con cejilla en el 4.º traste son las formas de Am, G, F y G.',
    sections: [
      { name: 'Intro', bars: ['C#m B', 'A B'], repeat: 4 },
      { name: 'Estrofa', bars: ['C#m B', 'A B'], repeat: 8 },
      { name: 'Solo', bars: ['C#m B', 'A B'], repeat: 8 },
      { name: 'Estrofa', bars: ['C#m B', 'A B'], repeat: 8 },
      { name: 'Solo', bars: ['C#m B', 'A B'], repeat: 8 },
      { name: 'Estrofa', bars: ['C#m B', 'A B'], repeat: 8 },
      { name: 'Final', bars: ['C#m B', 'A B'], repeat: 4 },
    ],
    goodFor: ['guitar', 'bass'], publicDomain: false,
  },
  {
    id: 'heart-of-gold', title: "Heart of Gold", artist: "Neil Young", year: 1972, genre: "Folk rock", key: 'Em', tempo: 85, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Intro', bars: ['Em C', 'D G'], repeat: 4 },
      { name: 'Interludio', bars: ['Em', 'D', 'Em', 'Em'] },
      { name: 'Estrofa', bars: ['Em C', 'D G'], repeat: 4 },
      { name: 'Estribillo', bars: ['C', 'G', 'C', 'G'] },
      { name: 'Intro', bars: ['Em C', 'D G'], repeat: 2 },
      { name: 'Estrofa', bars: ['Em C', 'D G'], repeat: 4 },
      { name: 'Estribillo', bars: ['C', 'G', 'C', 'G'] },
      { name: 'Solo', bars: ['Em C', 'D G'], repeat: 4 },
      { name: 'Interludio', bars: ['Em', 'D', 'Em', 'Em'] },
      { name: 'Final', bars: ['Em C', 'D G'], repeat: 4 },
      { name: 'Final', bars: ['Em', 'D', 'Em'] },
    ],
    goodFor: ['guitar'], publicDomain: false,
  },
  {
    id: 'blowin', title: "Blowin' in the Wind", artist: "Bob Dylan", year: 1963, genre: "Folk", key: 'G', tempo: 85, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Intro', bars: ['G C', 'D G'] },
      { name: 'Estrofa', bars: ['G C', 'D G', 'G C', 'D'], repeat: 2 },
      { name: 'Estribillo', bars: ['C D', 'G Em', 'C D', 'G'] },
      { name: 'Interludio', bars: ['G C', 'D G'] },
      { name: 'Estrofa', bars: ['G C', 'D G', 'G C', 'D'], repeat: 2 },
      { name: 'Estribillo', bars: ['C D', 'G Em', 'C D', 'G'] },
      { name: 'Interludio', bars: ['G C', 'D G'] },
      { name: 'Estrofa', bars: ['G C', 'D G', 'G C', 'D'], repeat: 2 },
      { name: 'Estribillo', bars: ['C D', 'G Em', 'C D', 'G'] },
      { name: 'Final', bars: ['G C', 'D G'] },
    ],
    goodFor: ['guitar', 'ukulele', 'charango'], publicDomain: false,
  },
  {
    id: 'aint-no-sunshine', title: "Ain't No Sunshine", artist: "Bill Withers", year: 1971, genre: "Soul", key: 'Am', tempo: 78, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Estrofa', bars: ['Am', 'Em G', 'Am', 'Am'], repeat: 3 },
      { name: 'Estrofa', bars: ['Am', 'Em G', 'Am', 'Am'], repeat: 3 },
      { name: 'Puente', bars: ['Am'], repeat: 8 },
      { name: 'Estrofa', bars: ['Am', 'Em G', 'Am', 'Am'], repeat: 3 },
    ],
    goodFor: ['guitar', 'piano', 'bass'], publicDomain: false,
  },
  {
    id: 'i-will-survive', title: "I Will Survive", artist: "Gloria Gaynor", year: 1978, genre: "Disco", key: 'Am', tempo: 117, beats: 4, difficulty: 2,
    strum: 'A A A A A A A A',
    tip: 'Una cadena de quintas completa que vuelve a La menor.',
    sections: [
      { name: 'Intro', bars: ['Am', 'Dm', 'G', 'C', 'F', 'Bm7b5', 'E', 'E'] },
      { name: 'Estrofa', bars: ['Am', 'Dm', 'G', 'C', 'F', 'Bm7b5', 'E', 'E'], repeat: 4 },
      { name: 'Estribillo', bars: ['Am', 'Dm', 'G', 'C', 'F', 'Bm7b5', 'E', 'E'], repeat: 2 },
      { name: 'Estrofa', bars: ['Am', 'Dm', 'G', 'C', 'F', 'Bm7b5', 'E', 'E'], repeat: 4 },
      { name: 'Estribillo', bars: ['Am', 'Dm', 'G', 'C', 'F', 'Bm7b5', 'E', 'E'], repeat: 2 },
      { name: 'Interludio', bars: ['Am', 'Dm', 'G', 'C', 'F', 'Bm7b5', 'E', 'E'], repeat: 2 },
      { name: 'Estrofa', bars: ['Am', 'Dm', 'G', 'C', 'F', 'Bm7b5', 'E', 'E'], repeat: 4 },
      { name: 'Estribillo', bars: ['Am', 'Dm', 'G', 'C', 'F', 'Bm7b5', 'E', 'E'], repeat: 4 },
      { name: 'Final', bars: ['Am'] },
    ],
    goodFor: ['piano', 'bass', 'guitar'], publicDomain: false,
  },
  {
    id: 'sultans', title: "Sultans of Swing", artist: "Dire Straits", year: 1978, genre: "Rock", key: 'Dm', tempo: 148, beats: 4, difficulty: 2,
    strum: 'A · A R · R A R',
    tip: 'La cadencia andaluza en Re menor.',
    sections: [
      { name: 'Intro', bars: ['Dm C', 'Bb A'], repeat: 2 },
      { name: 'Estrofa', bars: ['Dm C', 'Bb A', 'Dm C', 'Bb A', 'F C', 'Bb', 'F C', 'Bb', 'Dm C', 'Bb A', 'Dm C', 'Bb A'] },
      { name: 'Interludio', bars: ['Dm C', 'Bb A'], repeat: 2 },
      { name: 'Estrofa', bars: ['Dm C', 'Bb A', 'Dm C', 'Bb A', 'F C', 'Bb', 'F C', 'Bb', 'Dm C', 'Bb A', 'Dm C', 'Bb A'] },
      { name: 'Solo', bars: ['Dm C', 'Bb A'], repeat: 4 },
      { name: 'Estrofa', bars: ['Dm C', 'Bb A', 'Dm C', 'Bb A', 'F C', 'Bb', 'F C', 'Bb', 'Dm C', 'Bb A', 'Dm C', 'Bb A'] },
      { name: 'Estrofa', bars: ['Dm C', 'Bb A', 'Dm C', 'Bb A', 'F C', 'Bb', 'F C', 'Bb', 'Dm C', 'Bb A', 'Dm C', 'Bb A'] },
      { name: 'Solo', bars: ['Dm C', 'Bb A'], repeat: 8 },
      { name: 'Final', bars: ['Dm C', 'Bb C', 'Dm'] },
    ],
    goodFor: ['guitar', 'bass'], publicDomain: false,
  },
  {
    id: 'wonderful-tonight', title: "Wonderful Tonight", artist: "Eric Clapton", year: 1977, genre: "Balada rock", key: 'G', tempo: 95, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Intro', bars: ['G', 'D', 'C', 'D'], repeat: 2 },
      { name: 'Estrofa', bars: ['G', 'D', 'C', 'D'], repeat: 2 },
      { name: 'Estribillo', bars: ['C', 'D', 'G D/F#', 'Em', 'C', 'D', 'G', 'D'] },
      { name: 'Interludio', bars: ['G', 'D', 'C', 'D'], repeat: 2 },
      { name: 'Estrofa', bars: ['G', 'D', 'C', 'D'], repeat: 2 },
      { name: 'Estribillo', bars: ['C', 'D', 'G D/F#', 'Em', 'C', 'D', 'G', 'D'] },
      { name: 'Interludio', bars: ['G', 'D', 'C', 'D'], repeat: 2 },
      { name: 'Puente', bars: ['C', 'D', 'G D/F#', 'Em', 'C', 'D', 'G D/F#', 'Em', 'C', 'D', 'G', 'D'] },
      { name: 'Solo', bars: ['G', 'D', 'C', 'D'], repeat: 2 },
      { name: 'Estrofa', bars: ['G', 'D', 'C', 'D'], repeat: 2 },
      { name: 'Estribillo', bars: ['C', 'D', 'G D/F#', 'Em', 'C', 'D', 'G', 'D'] },
      { name: 'Final', bars: ['G', 'D', 'C', 'D', 'G'] },
    ],
    goodFor: ['guitar', 'piano'], publicDomain: false,
  },
  {
    id: 'dont-stop-believin', title: "Don't Stop Believin'", artist: "Journey", year: 1981, genre: "Rock", key: 'E', tempo: 119, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [
      { name: 'Intro', bars: ['E', 'B', 'C#m', 'A', 'E', 'B', 'G#m', 'A'], repeat: 2 },
      { name: 'Estrofa', bars: ['E', 'B', 'C#m', 'A', 'E', 'B', 'G#m', 'A'], repeat: 2 },
      { name: 'Interludio', bars: ['E', 'B', 'C#m', 'A', 'E', 'B', 'G#m', 'A'] },
      { name: 'Estrofa', bars: ['E', 'B', 'C#m', 'A', 'E', 'B', 'G#m', 'A'], repeat: 2 },
      { name: 'Pre-estribillo', bars: ['A', 'E', 'A', 'E', 'A', 'E', 'B', 'B'], repeat: 2 },
      { name: 'Interludio', bars: ['E', 'B', 'C#m', 'A', 'E', 'B', 'G#m', 'A'] },
      { name: 'Estrofa', bars: ['E', 'B', 'C#m', 'A', 'E', 'B', 'G#m', 'A'], repeat: 2 },
      { name: 'Pre-estribillo', bars: ['A', 'E', 'A', 'E', 'A', 'E', 'B', 'B'], repeat: 2 },
      { name: 'Solo', bars: ['E', 'B', 'C#m', 'A', 'E', 'B', 'G#m', 'A'], repeat: 2 },
      { name: 'Estribillo', bars: ['E', 'B', 'C#m', 'A', 'E', 'B', 'G#m', 'A'], repeat: 4 },
      { name: 'Final', bars: ['E'] },
    ],
    goodFor: ['piano', 'guitar', 'bass'], publicDomain: false,
  },
  {
    id: 'whats-up', title: "What's Up?", artist: "4 Non Blondes", year: 1992, genre: "Rock", key: 'A', tempo: 134, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    tip: 'En el original, cejilla en el 2.º traste (suena en La).',
    capo: 2,
    sections: [
      { name: 'Intro', bars: ['G', 'Am', 'C', 'G'], repeat: 2 },
      { name: 'Estrofa', bars: ['G', 'Am', 'C', 'G'], repeat: 4 },
      { name: 'Pre-estribillo', bars: ['G', 'Am', 'C', 'G'], repeat: 2 },
      { name: 'Estribillo', bars: ['G', 'Am', 'C', 'G'], repeat: 4 },
      { name: 'Estrofa', bars: ['G', 'Am', 'C', 'G'], repeat: 4 },
      { name: 'Pre-estribillo', bars: ['G', 'Am', 'C', 'G'], repeat: 2 },
      { name: 'Estribillo', bars: ['G', 'Am', 'C', 'G'], repeat: 4 },
      { name: 'Puente', bars: ['G', 'Am', 'C', 'G'], repeat: 2 },
      { name: 'Estribillo', bars: ['G', 'Am', 'C', 'G'], repeat: 4 },
      { name: 'Final', bars: ['G', 'Am', 'C', 'G'], repeat: 2 },
    ],
    goodFor: ['guitar', 'ukulele'], publicDomain: false,
  },
  {
    id: 'havana', title: "Havana", artist: "Camila Cabello", year: 2017, genre: "Pop latino", key: 'Gm', tempo: 105, beats: 4, difficulty: 1,
    strum: 'A · · A · · A ·',
    sections: [
      { name: 'Intro', bars: ['Gm', 'Eb', 'D7', 'D7'], repeat: 2 },
      { name: 'Estribillo', bars: ['Gm', 'Eb', 'D7', 'D7'], repeat: 4 },
      { name: 'Estrofa', bars: ['Gm', 'Eb', 'D7', 'D7'], repeat: 4 },
      { name: 'Pre-estribillo', bars: ['Gm', 'Eb', 'D7', 'D7'], repeat: 2 },
      { name: 'Estribillo', bars: ['Gm', 'Eb', 'D7', 'D7'], repeat: 4 },
      { name: 'Estrofa', bars: ['Gm', 'Eb', 'D7', 'D7'], repeat: 4 },
      { name: 'Pre-estribillo', bars: ['Gm', 'Eb', 'D7', 'D7'], repeat: 2 },
      { name: 'Estribillo', bars: ['Gm', 'Eb', 'D7', 'D7'], repeat: 4 },
      { name: 'Puente', bars: ['Gm', 'Eb', 'D7', 'D7'], repeat: 4 },
      { name: 'Estribillo', bars: ['Gm', 'Eb', 'D7', 'D7'], repeat: 4 },
      { name: 'Final', bars: ['Gm'] },
    ],
    goodFor: ['piano', 'guitar'], publicDomain: false,
  },
  {
    id: 'blinding-lights', title: "Blinding Lights", artist: "The Weeknd", year: 2019, genre: "Synth-pop", key: 'Fm', tempo: 171, beats: 4, difficulty: 2,
    strum: 'A · A · A · A ·',
    sections: [
      { name: 'Intro', bars: ['Fm', 'Cm', 'Eb', 'Bb'], repeat: 4 },
      { name: 'Estrofa', bars: ['Fm', 'Cm', 'Eb', 'Bb'], repeat: 4 },
      { name: 'Pre-estribillo', bars: ['Fm', 'Cm', 'Eb', 'Bb'], repeat: 2 },
      { name: 'Estribillo', bars: ['Fm', 'Cm', 'Eb', 'Bb'], repeat: 4 },
      { name: 'Interludio', bars: ['Fm', 'Cm', 'Eb', 'Bb'], repeat: 2 },
      { name: 'Estrofa', bars: ['Fm', 'Cm', 'Eb', 'Bb'], repeat: 4 },
      { name: 'Pre-estribillo', bars: ['Fm', 'Cm', 'Eb', 'Bb'], repeat: 2 },
      { name: 'Estribillo', bars: ['Fm', 'Cm', 'Eb', 'Bb'], repeat: 4 },
      { name: 'Interludio', bars: ['Fm', 'Cm', 'Eb', 'Bb'], repeat: 2 },
      { name: 'Estribillo', bars: ['Fm', 'Cm', 'Eb', 'Bb'], repeat: 4 },
      { name: 'Final', bars: ['Fm', 'Cm', 'Eb', 'Bb'], repeat: 2 },
    ],
    goodFor: ['piano', 'guitar', 'bass'], publicDomain: false,
  },

  /* --- Progresiones de estudio --- */
  {
    id: 'ii-v-i', title: 'ii–V–I en Do (la base del jazz)', artist: 'Ejercicio', genre: 'Jazz', key: 'C', tempo: 100, beats: 4, difficulty: 2,
    strum: 'A · A · A · A ·',
    sections: [{ name: 'Vuelta', bars: ['Dm7', 'G7', 'Cmaj7', 'Cmaj7'], repeat: 4 }],
    goodFor: ['piano', 'guitar', 'bass'], publicDomain: true,
    tip: 'Casi todo el jazz se construye con esta cadencia. Practícala en todos los tonos con el botón de tono.',
  },
  {
    id: 'minor-blues', title: 'Blues menor en La', artist: 'Ejercicio', genre: 'Blues', key: 'Am', tempo: 80, beats: 4, difficulty: 2,
    strum: 'A · A R A · A R',
    sections: [{ name: 'Vuelta', bars: ['Am7', 'Am7', 'Am7', 'Am7', 'Dm7', 'Dm7', 'Am7', 'Am7', 'F7', 'E7', 'Am7', 'E7'], repeat: 2 }],
    goodFor: ['guitar', 'piano', 'bass'], publicDomain: true,
    tip: 'El blues de 12 compases en menor: más oscuro y melancólico.',
  },
  {
    id: 'rhythm-changes', title: 'Rhythm changes (sección A)', artist: 'Ejercicio · jazz', genre: 'Jazz', key: 'Bb', tempo: 160, beats: 4, difficulty: 3,
    strum: 'A · A · A · A ·',
    sections: [{ name: 'A', bars: ['Bbmaj7 G7', 'Cm7 F7', 'Dm7 G7', 'Cm7 F7'], repeat: 2 }],
    goodFor: ['piano', 'guitar', 'bass'], publicDomain: true,
    tip: 'La armonía del bebop: I–VI–ii–V a toda velocidad.',
  },
  {
    id: 'circle-1625', title: 'Progresión I–vi–ii–V', artist: 'Ejercicio', genre: 'Pop / jazz', key: 'C', tempo: 100, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [{ name: 'Vuelta', bars: ['C', 'Am', 'Dm', 'G7'], repeat: 4 }],
    goodFor: ['piano', 'guitar', 'ukulele', 'bass'], publicDomain: true,
    tip: 'El "turnaround": vuelve siempre al inicio y sirve para encadenar canciones.',
  },
  {
    id: 'mixolydian-rock', title: 'Rock mixolidio (I–bVII–IV)', artist: 'Ejercicio', genre: 'Rock', key: 'D', tempo: 110, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [{ name: 'Vuelta', bars: ['D', 'C', 'G', 'D'], repeat: 4 }],
    goodFor: ['guitar', 'bass'], publicDomain: true,
    tip: 'El acorde de Do "prestado" da el sonido del rock clásico.',
  },
  {
    id: 'epic-cadence', title: 'Cadencia épica (bVI–bVII–I)', artist: 'Ejercicio', genre: 'Rock / bandas sonoras', key: 'C', tempo: 100, beats: 4, difficulty: 1,
    strum: 'A · · · A · · ·',
    sections: [{ name: 'Vuelta', bars: ['Ab', 'Bb', 'C', 'C'], repeat: 4 }],
    goodFor: ['piano', 'guitar', 'bass'], publicDomain: true,
    tip: 'El final triunfal de videojuegos, bandas sonoras y rock épico.',
  },
  {
    id: 'gypsy-minor', title: 'Swing menor de jazz manouche', artist: 'Ejercicio', genre: 'Jazz manouche', key: 'Am', tempo: 180, beats: 4, difficulty: 2,
    strum: 'A · A · A · A ·',
    sections: [{ name: 'Vuelta', bars: ['Am', 'Am', 'Dm', 'Dm', 'E7', 'E7', 'Am', 'Am'], repeat: 2 }],
    goodFor: ['guitar', 'violin', 'bass'], publicDomain: true,
    tip: 'La "pompe": golpe seco en cada pulso, más fuerte en el 2 y el 4.',
  },

  /* --- Progresiones para practicar --- */
  {
    id: 'blues-a', title: 'Blues de 12 compases en La', artist: 'Ejercicio', genre: 'Blues', key: 'A', tempo: 90, beats: 4, difficulty: 2,
    strum: 'A · A R A · A R',
    sections: [{ name: 'Vuelta', bars: ['A7', 'A7', 'A7', 'A7', 'D7', 'D7', 'A7', 'A7', 'E7', 'D7', 'A7', 'E7'], repeat: 2 }],
    goodFor: ['guitar', 'bass', 'piano'], publicDomain: true,
    tip: 'La base del blues y del rock: I, IV y V con séptima.',
  },
  {
    id: 'pop-4', title: 'Los cuatro acordes del pop (I–V–vi–IV)', artist: 'Ejercicio', genre: 'Pop', key: 'C', tempo: 100, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [{ name: 'Vuelta', bars: ['C', 'G', 'Am', 'F'], repeat: 4 }],
    goodFor: ['guitar', 'ukulele', 'piano', 'charango', 'bass'], publicDomain: true,
    tip: 'Cientos de canciones usan estos cuatro acordes en este orden.',
  },
  {
    id: 'doowop', title: 'Progresión de los 50 (I–vi–IV–V)', artist: 'Ejercicio', genre: 'Doo-wop', key: 'C', tempo: 90, beats: 4, difficulty: 1,
    strum: 'A · A R · R A R',
    sections: [{ name: 'Vuelta', bars: ['C', 'Am', 'F', 'G'], repeat: 4 }],
    goodFor: ['guitar', 'ukulele', 'piano', 'charango'], publicDomain: true,
  },
  {
    id: 'andaluza', title: 'Cadencia andaluza', artist: 'Ejercicio', genre: 'Flamenco', key: 'Am', tempo: 100, beats: 4, difficulty: 1,
    strum: 'A A R A R A A R',
    sections: [{ name: 'Vuelta', bars: ['Am', 'G', 'F', 'E'], repeat: 4 }],
    goodFor: ['guitar', 'charango', 'piano'], publicDomain: true,
    tip: 'El sonido del flamenco y de mucha música latina: baja por grados hasta E.',
  },
];

/* ------------------------------------------------------------------ *
 *  Canciones propias
 * ------------------------------------------------------------------ */

/**
 * Lee secciones escritas a mano: una por línea, "Nombre: C G | Am F | ...". Sin nombre, se
 * numeran. "x2" al final repite la sección. Devuelve también los acordes que no se entienden.
 */
export function parseSectionsText(text: string): { sections: SongbookSection[]; invalid: string[] } {
  const sections: SongbookSection[] = [];
  const invalid: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line) continue;
    let repeat = 1;
    const rep = /\s*[x×](\d+)\s*$/i.exec(line);
    if (rep) {
      repeat = Number(rep[1]);
      line = line.slice(0, rep.index).trim();
    }
    const colon = line.indexOf(':');
    const name = colon > 0 ? line.slice(0, colon).trim() : `Parte ${sections.length + 1}`;
    const body = colon > 0 ? line.slice(colon + 1) : line;
    const bars = body
      .split('|')
      .map((b) => b.trim().split(/\s+/).filter(Boolean).join(' '))
      .filter(Boolean);
    for (const bar of bars) for (const sym of bar.split(' ')) if (!parseChordSymbol(sym)) invalid.push(sym);
    if (bars.length) sections.push({ name, bars, ...(repeat > 1 ? { repeat } : {}) });
  }
  return { sections, invalid: [...new Set(invalid)] };
}

/** Lo contrario: secciones como texto editable. */
export function sectionsToText(sections: SongbookSection[]): string {
  return sections.map((s) => `${s.name}: ${s.bars.join(' | ')}${s.repeat && s.repeat > 1 ? ` x${s.repeat}` : ''}`).join('\n');
}

/**
 * Compases a partir de acordes con tiempo (los de un vídeo): en cada medio compás manda el
 * acorde que más suena; se agrupan de 8 en 8 compases.
 */
export function barsFromChordTimes(segments: { start: number; end: number; symbol: string }[], bpm: number, beats = 4): SongbookSection[] {
  const bars = timedBars(segments, bpm, beats).map((b) => b.bar);
  const sections: SongbookSection[] = [];
  for (let i = 0; i < bars.length; i += 8) sections.push({ name: `Compases ${i + 1}–${Math.min(bars.length, i + 8)}`, bars: bars.slice(i, i + 8) });
  return sections;
}

/** Los compases de un audio con su momento: cada uno, el acorde más fuerte de cada mitad. */
export function timedBars(segments: { start: number; end: number; symbol: string }[], bpm: number, beats = 4): { start: number; end: number; bar: string }[] {
  if (!segments.length) return [];
  const barSeconds = (60 / bpm) * beats;
  if (!(barSeconds > 0) || !Number.isFinite(barSeconds)) return [];
  const first = segments[0]!.start;
  const last = segments[segments.length - 1]!.end;
  const count = Math.max(1, Math.ceil((last - first) / barSeconds));
  const strongest = (from: number, to: number): string | null => {
    let best: string | null = null;
    let most = 0;
    for (const s of segments) {
      const overlap = Math.min(to, s.end) - Math.max(from, s.start);
      if (overlap > most) {
        most = overlap;
        best = s.symbol;
      }
    }
    return most >= (to - from) * 0.25 ? best : null;
  };
  const bars: { start: number; end: number; bar: string }[] = [];
  let previous = '';
  for (let b = 0; b < count; b++) {
    const from = first + b * barSeconds;
    const halves = [strongest(from, from + barSeconds / 2), strongest(from + barSeconds / 2, from + barSeconds)];
    const a = halves[0] ?? halves[1] ?? previous;
    const c = halves[1] ?? a;
    const bar = a && c && a !== c ? `${a} ${c}` : a || c;
    if (!bar) continue;
    bars.push({ start: from, end: from + barSeconds, bar });
    previous = c || a;
  }
  return bars;
}

/** Los acordes de una canción, en orden, sin repetir seguidos (lo que va a Progresiones). */
export function songChords(song: SongbookEntry): Chord[] {
  const out: Chord[] = [];
  for (const s of song.sections) {
    for (const bar of s.bars) {
      for (const sym of bar.split(/\s+/).filter(Boolean)) {
        const c = parseChordSymbol(sym);
        if (c && (!out.length || out[out.length - 1]!.type !== c.type || out[out.length - 1]!.root.letter !== c.root.letter || out[out.length - 1]!.root.accidental !== c.root.accidental)) out.push(c);
      }
    }
  }
  return out;
}

/** Todos los acordes distintos de una canción (para "puedo tocarla con los que sé"). */
export function songChordSymbols(song: SongbookEntry): string[] {
  return [...new Set(song.sections.flatMap((s) => s.bars.flatMap((b) => b.split(/\s+/).filter(Boolean))))];
}

export interface SongBar {
  /** Índice de compás desde el principio, con las repeticiones desplegadas. */
  index: number;
  section: string;
  start: number;
  chords: { symbol: string; start: number; beats: number }[];
}

/** Los compases tal como se tocan (repeticiones incluidas), con el tiempo de cada acorde. */
export function songTimeline(song: SongbookEntry): SongBar[] {
  const out: SongBar[] = [];
  let start = 0;
  for (const s of song.sections) {
    for (let r = 0; r < (s.repeat ?? 1); r++) {
      for (const bar of s.bars) {
        const symbols = bar.split(/\s+/).filter(Boolean);
        const beats = song.beats / symbols.length;
        out.push({ index: out.length, section: s.name, start, chords: symbols.map((symbol, k) => ({ symbol, start: start + k * beats, beats })) });
        start += song.beats;
      }
    }
  }
  return out;
}

const NOTE_RE = /^([A-G])(#|b)?(-?\d)$/;
const PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** Notas de la melodía (en negras desde el principio), o [] si la canción no la tiene. */
export function songMelody(song: SongbookEntry): (MelodyNote & { midi: number; bar: number })[] {
  if (!song.melody) return [];
  const out: (MelodyNote & { midi: number; bar: number })[] = [];
  let t = 0;
  song.melody.split('|').forEach((bar, b) => {
    for (const token of bar.trim().split(/\s+/).filter(Boolean)) {
      const [name, dur] = token.split(':');
      const duration = dur ? Number(dur) : 1;
      if (name !== 'R') {
        const m = NOTE_RE.exec(name!);
        if (!m) throw new Error(`Nota no válida en "${song.title}": ${token}`);
        const midi = (Number(m[3]) + 1) * 12 + PC[m[1]!]! + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
        out.push({ pitch: fromMidi(midi), start: t, duration, midi, bar: b });
      }
      t += duration;
    }
  });
  return out;
}
