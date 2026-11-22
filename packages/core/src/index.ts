/**
 * @imelody/core — Motor de teoría musical.
 *
 * Punto de entrada público. Todo lo que la app, el audio o la notación
 * necesitan se exporta desde aquí. TypeScript puro, sin dependencias de
 * plataforma: funciona en Node, navegador, Tauri/Electron y React Native.
 */

// Primitivas
export * from './theory/constants.js';
export * from './theory/note.js';
export * from './theory/interval.js';
export * from './theory/scale.js';
export * from './theory/chord.js';
export * from './theory/instrument.js';
export * from './theory/chord-shapes.js';

// Tonalidad y armonía
export * from './theory/key.js';
export * from './theory/circle-of-fifths.js';
export * from './theory/roman-numeral.js';
export * from './theory/harmony.js';
export * from './theory/progression.js';

// Melodía
export * from './melody/random.js';
export * from './melody/generator.js';

// Análisis de audio: notas y acordes a partir de una señal
export * from './analysis/listen.js';
export * from './analysis/pitch.js';
export * from './analysis/drums.js';
export * from './score/xml.js';
export * from './score/musicxml.js';
export * from './score/analysis.js';
export * from './score/follower.js';
export * from './score/perform.js';
export * from './tab/tab.js';
export * from './tab/exercises.js';
export * from './songs/songbook.js';
export * from './songs/structure.js';
export * from './analysis/songChords.js';
export * from './analysis/guitarParts.js';
export * from './analysis/leadSheet.js';
export * from './analysis/pianoScore.js';
export * from './analysis/arrange.js';
export * from './analysis/pianoPractice.js';
export * from './analysis/pianoPlayable.js';
export * from './analysis/songCanceller.js';
export * from './analysis/barCheck.js';
export * from './analysis/oneEuro.js';
export * from './analysis/bleedGate.js';
export * from './analysis/gapGate.js';
export * from './analysis/lyrics.js';
export * from './analysis/singing.js';
export * from './analysis/drumParts.js';
export * from './analysis/songExport.js';
export * from './analysis/take.js';
export * from './analysis/noteEdit.js';

// Canción
export * from './song/song.js';
export * from './song/drums.js';
export * from './analysis/songBleed.js';
export * from './analysis/micBleedCanceller.js';
export * from './analysis/videoTab.js';
export * from './analysis/waveMotion.js';
export * from './analysis/karaokeVoice.js';
export * from './analysis/voiceCoach.js';
export * from './analysis/ownVoice.js';
export * from './analysis/voiceProfile.js';
export * from './songs/chordSheet.js';
