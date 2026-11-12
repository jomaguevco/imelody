/** Lo que Dyli usa del núcleo y del audio (un solo sitio para las importaciones del escritorio). */
export { DrumDetector, TUNINGS, analyzeFrame, fromMidi, keyFromChroma, noteToString, parseChordSymbol, recommendedFrameSize, type FrameAnalysis, type ListenInstrument } from '@imelody/core';
export { takeToMidi as takeToMidiSafe } from '@imelody/audio';
