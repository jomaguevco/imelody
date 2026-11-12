import { useEffect, useMemo, useState } from 'react';
import {
  type Chord,
  chordHighlight,
  chordLabel,
  chordSymbol,
  checkAgainstChord,
  chroma,
  getStringInstrument,
  guitarFretsToMidi,
  noteToString,
  rankGuitarShapes,
  shapeFromFrets,
  spellPitchClass,
  suggestChordShape,
  fromMidi,
} from '@imelody/core';
import { usePlayer } from '../usePlayer';
import { ChordDiagram } from './InstrumentPanel';
import { type DiagramKind, InstrumentChord } from './InstrumentChord';

export interface Heard {
  pc: number;
  strength: number;
}

/** Frase con lo que hay que corregir, o null si no hay nada que decir. */
function adviceFor(check: ReturnType<typeof checkAgainstChord>, chord: Chord): string | null {
  const name = (pc: number) => {
    const inChord = chord.notes.find((n) => chroma(n) === pc);
    return noteToString(inChord ?? spellPitchClass(pc));
  };
  const parts: string[] = [];
  if (check.missing.length) parts.push(`Falta ${check.missing.map(name).join(' y ')}`);
  if (check.extra.length) parts.push(`sobra ${check.extra.map(name).join(' y ')}`);
  if (parts.length === 0) return null;
  const text = parts.join(', ');
  return `${text[0]!.toUpperCase()}${text.slice(1)}. Revisa que esa cuerda suene limpia.`;
}

/**
 * Tarjeta de práctica: muestra exactamente cómo tocar un acorde y, mientras escuchas,
 * dice si suena bien y qué nota falta o sobra.
 */
export function ChordStudy({
  chord,
  played,
  heard,
  listening,
  onClose,
  kind = 'guitar',
}: {
  chord: Chord;
  /** Notas que sonaron cuando lo capturaste (para deducir la posición). */
  played: number[];
  heard: Heard[];
  listening: boolean;
  onClose: () => void;
  /** Instrumento en el que se enseña: la deducción de la posición solo existe para guitarra. */
  kind?: DiagramKind;
}) {
  const isGuitar = kind === 'guitar';
  const player = usePlayer();
  const guitar = getStringInstrument('guitar');
  const highlight = useMemo(() => chordHighlight(chord), [chord]);
  const shapes = useMemo(() => (isGuitar ? rankGuitarShapes(chroma(chord.root), chord.type, played) : []), [chord, played, isGuitar]);
  const [index, setIndex] = useState(0);
  useEffect(() => setIndex(0), [chord]);

  const frets = shapes[index] ?? null;
  const shape = useMemo(() => {
    if (!guitar) return null;
    if (frets) return shapeFromFrets(guitar, frets, highlight);
    return suggestChordShape(guitar, chroma(chord.root), chord.type, highlight);
  }, [guitar, frets, highlight, chord]);

  const check = checkAgainstChord(chord, listening ? heard : []);
  const advice = adviceFor(check, chord);
  const fretted = frets?.filter((f): f is number => f !== null && f > 0) ?? [];
  const position = fretted.length ? Math.min(...fretted) : 0;
  const isOpen = !!frets && frets.some((f) => f === 0);

  const statusText: Record<typeof check.status, string> = {
    silent: listening ? (kind === 'piano' ? 'Toca este acorde y te digo cómo suena.' : 'Rasguea este acorde y te digo cómo suena.') : 'Pulsa “Empezar a escuchar” para que te corrija.',
    correct: `✓ ¡Suena bien! Es ${chordSymbol(chord)}.`,
    close: 'Casi.',
    wrong: 'Todavía no.',
  };

  const hear = () => {
    player.stop();
    player.playChord(chord, 1.4).catch(() => {/* el audio se activará en la siguiente interacción */});
  };
  const strum = () => {
    if (!frets || !isGuitar) return hear();
    player.stop();
    const pitches = guitarFretsToMidi(frets).map((m) => fromMidi(m));
    player.playNoteSequence(pitches, 0.12).catch(() => {/* el audio se activará en la siguiente interacción */});
  };

  return (
    <div className="card listen-study">
      <div className="row">
        <h3 style={{ margin: 0 }}>Practica {chordSymbol(chord)}</h3>
        <span className="muted" style={{ fontSize: 13 }}>{chordLabel(chord)}</span>
        <div className="spacer" />
        <button className="btn ghost small" onClick={onClose}>✕ Cerrar y seguir capturando</button>
      </div>

      <div className="listen-study-body">
        <div className="listen-study-diagram">
          {isGuitar ? guitar && shape && <ChordDiagram inst={guitar} shape={shape} highlight={highlight} labelMode="note" /> : <InstrumentChord chord={chord} kind={kind} />}
          {shapes.length > 1 && (
            <div className="row" style={{ justifyContent: 'center', gap: 6, marginTop: 6 }}>
              <button
                className="btn ghost small"
                aria-label="Posición anterior"
                onClick={() => setIndex((index + shapes.length - 1) % shapes.length)}
              >‹</button>
              <span className="muted" style={{ fontSize: 12 }}>{index + 1} de {shapes.length}</span>
              <button
                className="btn ghost small"
                aria-label="Posición siguiente"
                onClick={() => setIndex((index + 1) % shapes.length)}
              >›</button>
            </div>
          )}
        </div>

        <div className="listen-study-info">
          <p className="listen-study-position">
            {frets
              ? isOpen && position <= 3
                ? 'Posición abierta'
                : `Cejilla en el traste ${position}`
              : kind === 'piano' ? 'Teclas del acorde' : 'Digitación sugerida'}
            {played.length > 0 && index === 0 && <span className="muted"> · la más parecida a lo que tocaste</span>}
          </p>

          <div className="listen-study-notes">
            {chord.notes.map((n) => {
              const pc = chroma(n);
              const sounding = check.played.includes(pc);
              const required = check.missing.includes(pc);
              return (
                <span key={pc} className={`listen-note ${sounding ? 'ok' : required ? 'missing' : ''}`}>
                  {noteToString(n)}
                </span>
              );
            })}
            {check.extra.map((pc) => (
              <span key={`x${pc}`} className="listen-note extra">{noteToString(spellPitchClass(pc))} ✕</span>
            ))}
          </div>

          <p className={`listen-study-status ${check.status}`} aria-live="polite">{statusText[check.status]}</p>
          {check.status !== 'correct' && advice && <p className="listen-study-advice">{advice}</p>}

          {played.length > 0 && isGuitar && (
            <p className="muted" style={{ fontSize: 12, margin: '8px 0 0' }}>
              Notas que oí al guardarlo: {played.map((m) => noteToString(fromMidi(m))).join(' · ')}.
              Las mismas notas se pueden tocar en otra cuerda, así que la posición es una estimación: usa ‹ › si tocaste otra.
            </p>
          )}

          <div className="row" style={{ marginTop: 10 }}>
            <button className="btn ghost small" onClick={hear}>▶ Escuchar</button>
            {isGuitar && <button className="btn ghost small" onClick={strum}>▶ Cuerda por cuerda</button>}
          </div>
          <p className="muted" style={{ fontSize: 12, margin: '8px 0 0' }}>
            Mientras practicas no se guarda nada en tu progresión.
          </p>
        </div>
      </div>
    </div>
  );
}
