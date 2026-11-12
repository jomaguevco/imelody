import { type Chord, type ListenInstrument, chordHighlight, chroma, getStringInstrument, suggestChordShape } from '@imelody/core';
import { ChordDiagram, Fretboard } from './InstrumentPanel';
import { PianoChord } from './PianoChord';

/** Qué diagrama dibujar para cada instrumento. */
export type DiagramKind = 'guitar' | 'bass' | 'ukelele' | 'charango' | 'violin' | 'piano' | null;

/** Instrumentos en los que se puede ver cómo se toca un acorde, en el orden del selector. */
export const DIAGRAM_INSTRUMENTS: { kind: Exclude<DiagramKind, null>; label: string }[] = [
  { kind: 'guitar', label: 'Guitarra' },
  { kind: 'ukelele', label: 'Ukelele' },
  { kind: 'bass', label: 'Bajo' },
  { kind: 'charango', label: 'Charango' },
  { kind: 'violin', label: 'Violín' },
  { kind: 'piano', label: 'Piano' },
];

/**
 * Los instrumentos que tocan los acordes de una canción (para «Acordes para» en los vídeos). Bajo y
 * violín no rasguean acordes: el bajo lleva la raíz y el violín la melodía; se siguen con su partitura
 * o tablatura en «Instrumentos de la canción». (En Progresiones sí están: allí el diagrama sirve para
 * ver dónde caen las notas del acorde y practicar arpegios.)
 */
export const CHORD_PLAYING_INSTRUMENTS = DIAGRAM_INSTRUMENTS.filter((i) => i.kind !== 'bass' && i.kind !== 'violin');

export function diagramKindOf(instrument: ListenInstrument): DiagramKind {
  switch (instrument) {
    case 'electric':
    case 'acoustic':
      return 'guitar';
    case 'bass':
      return 'bass';
    case 'ukulele':
      return 'ukelele';
    case 'charango':
      return 'charango';
    case 'violin':
      return 'violin';
    case 'piano':
      return 'piano';
    default:
      return null;
  }
}

/**
 * Cómo se toca un acorde en el instrumento elegido: digitación para guitarra, ukelele, charango
 * y bajo; teclado para el piano. El violín no tiene trastes ni rasgueo: se marcan las notas del
 * acorde en el diapasón, para tocarlas como arpegio o en dobles cuerdas. Si no hay digitación
 * cómoda (algunos acordes en el bajo), también se enseña el diapasón.
 */
export function InstrumentChord({ chord, kind, compact = false }: { chord: Chord; kind: DiagramKind; compact?: boolean }) {
  if (!kind) return null;
  if (kind === 'piano') return <PianoChord chord={chord} />;
  const inst = getStringInstrument(kind);
  if (!inst) return null;
  const highlight = chordHighlight(chord);
  const shape = inst.fretless ? null : suggestChordShape(inst, chroma(chord.root), chord.type, highlight);
  if (shape) return <ChordDiagram inst={inst} shape={shape} highlight={highlight} labelMode="note" />;
  // Primera posición del diapasón: lo que se toca sin desplazar la mano.
  const firstPosition = { ...inst, frets: compact ? 5 : 7 };
  return <Fretboard inst={firstPosition} highlight={highlight} labelMode="note" onPlay={() => {}} />;
}
