import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type Chord,
  type ChordCheck,
  type TransitionStat,
  ProgressionPractice,
  chordHighlight,
  chordSymbol,
  chroma,
  getStringInstrument,
  noteToString,
  rankGuitarShapes,
  shapeFromFrets,
  spellPitchClass,
  suggestChordShape,
} from '@imelody/core';
import type { FrameEvent } from './ListenPanel';
import { ChordDiagram } from './InstrumentPanel';
import { type DiagramKind, InstrumentChord } from './InstrumentChord';
import { SmoothFill } from './SmoothBar';

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/**
 * Práctica guiada: te marca un acorde, espera a que suene bien y pasa al siguiente, midiendo
 * cuánto tardas en cada cambio. Los cambios más lentos dicen exactamente qué practicar.
 */
export function GuidedPractice({
  chords,
  playedOf,
  listening,
  registerFrameHandler,
  onBusy,
  busyElsewhere,
  kind = 'guitar',
}: {
  chords: Chord[];
  playedOf: (c: Chord) => number[];
  listening: boolean;
  registerFrameHandler: (handler: (event: FrameEvent) => void) => () => void;
  onBusy: (busy: boolean) => void;
  busyElsewhere: boolean;
  /** Instrumento en el que se enseña cada acorde. */
  kind?: DiagramKind;
}) {
  const [running, setRunning] = useState(false);
  /** Acordes que se recorren: toda la progresión o un cambio concreto. */
  const [loop, setLoop] = useState<Chord[]>([]);
  const [index, setIndex] = useState(0);
  const [round, setRound] = useState(0);
  const [check, setCheck] = useState<ChordCheck | null>(null);
  const [holding, setHolding] = useState(0);
  const [lastChange, setLastChange] = useState<number | null>(null);
  const [flash, setFlash] = useState(false);
  const [stats, setStats] = useState<TransitionStat[]>([]);
  const practiceRef = useRef<ProgressionPractice | null>(null);
  const flashTimer = useRef(0);

  const onFrame = useCallback(({ frame, state }: FrameEvent) => {
    const practice = practiceRef.current;
    if (!practice) return;
    const result = practice.update(state.heard, state.onset, frame.timeMs);
    setCheck(result.check);
    setHolding(result.holding);
    if (result.advanced) {
      setIndex(result.index);
      setRound(result.round);
      setLastChange(result.lastChangeMs);
      setStats(practice.stats());
      setFlash(true);
      window.clearTimeout(flashTimer.current);
      flashTimer.current = window.setTimeout(() => setFlash(false), 350);
    }
  }, []);

  useEffect(() => registerFrameHandler(onFrame), [registerFrameHandler, onFrame]);
  useEffect(() => () => window.clearTimeout(flashTimer.current), []);

  const begin = (list: Chord[]) => {
    practiceRef.current = new ProgressionPractice(list);
    setLoop(list);
    setIndex(0);
    setRound(0);
    setCheck(null);
    setHolding(0);
    setLastChange(null);
    setStats([]);
    setRunning(true);
    onBusy(true);
  };

  const end = useCallback(() => {
    practiceRef.current = null;
    setRunning(false);
    onBusy(false);
  }, [onBusy]);

  useEffect(() => {
    if (running && !listening) end();
  }, [running, listening, end]);

  const guitar = getStringInstrument('guitar');
  const target = loop[index] ?? null;
  const next = loop.length ? loop[(index + 1) % loop.length]! : null;

  const diagram = useMemo(() => {
    if (!target) return null;
    if (kind !== 'guitar') return <InstrumentChord chord={target} kind={kind} />;
    if (!guitar) return null;
    const highlight = chordHighlight(target);
    const frets = rankGuitarShapes(chroma(target.root), target.type, playedOf(target))[0];
    const shape = frets
      ? shapeFromFrets(guitar, frets, highlight)
      : suggestChordShape(guitar, chroma(target.root), target.type, highlight);
    return shape ? <ChordDiagram inst={guitar} shape={shape} highlight={highlight} labelMode="note" /> : null;
  }, [target, guitar, playedOf, kind]);

  const name = (pc: number) => {
    const own = target?.notes.find((n) => chroma(n) === pc);
    return noteToString(own ?? spellPitchClass(pc));
  };

  if (chords.length < 2 && !running) {
    return <p className="muted" style={{ fontSize: 13, margin: '6px 0 0' }}>Necesitas al menos dos acordes en tu progresión.</p>;
  }

  if (!running) {
    return (
      <div style={{ marginTop: 6 }}>
        <p className="muted" style={{ fontSize: 13, margin: '0 0 10px' }}>
          Te marca cada acorde y solo avanza cuando suena bien. Al terminar sabrás qué cambio te cuesta más.
        </p>
        <div className="row">
          <button className="btn" disabled={!listening || busyElsewhere} onClick={() => begin(chords)}>▶ Empezar práctica</button>
          {!listening && <span className="muted" style={{ fontSize: 13 }}>Pulsa “Empezar a escuchar” primero.</span>}
        </div>
        {stats.length > 0 && <Results stats={stats} onDrill={(s) => begin([loop[s.from]!, loop[s.to]!])} />}
      </div>
    );
  }

  return (
    <div style={{ marginTop: 8 }}>
      <div className="practice-strip">
        {loop.map((c, i) => (
          <span key={i} className={`practice-step ${i === index ? 'current' : i < index ? 'done' : ''}`}>{chordSymbol(c)}</span>
        ))}
      </div>

      <div className={`practice-stage ${flash ? 'flash' : ''} ${check?.status ?? ''}`}>
        <div className="practice-now">
          <span className="listen-eyebrow">Toca ahora</span>
          <span className="practice-chord">{target ? chordSymbol(target) : ''}</span>
          <span className="practice-hold"><SmoothFill value={holding} /></span>
          <p className="practice-feedback" aria-live="polite">
            {!check || check.status === 'silent'
              ? 'Rasguea el acorde'
              : check.status === 'correct'
                ? '✓ Suena bien, déjalo sonar'
                : [
                    check.missing.length ? `Falta ${check.missing.map(name).join(' y ')}` : '',
                    check.extra.length ? `sobra ${check.extra.map(name).join(' y ')}` : '',
                  ].filter(Boolean).join(', ') || 'Casi'}
          </p>
          <p className="muted" style={{ fontSize: 13, margin: '6px 0 0' }}>
            Después: <strong>{next ? chordSymbol(next) : ''}</strong>
            {lastChange !== null && <> · último cambio: <strong>{seconds(lastChange)}</strong></>}
            {round > 0 && <> · {round} {round === 1 ? 'vuelta' : 'vueltas'}</>}
          </p>
        </div>
        <div className="listen-diagram">{diagram}</div>
      </div>

      <div className="row" style={{ marginTop: 10 }}>
        <button className="btn ghost small" onClick={end}>■ Terminar práctica</button>
        <span className="muted" style={{ fontSize: 12 }}>Mientras practicas no se guarda nada en tu progresión.</span>
      </div>

      {stats.length > 0 && <Results stats={stats} onDrill={(s) => begin([loop[s.from]!, loop[s.to]!])} />}
    </div>
  );
}

function Results({ stats, onDrill }: { stats: TransitionStat[]; onDrill: (s: TransitionStat) => void }) {
  const slowest = stats[0]!;
  const max = Math.max(...stats.map((s) => s.averageMs), 1);
  return (
    <div className="practice-results">
      <h4>Tus cambios</h4>
      {stats.map((s) => (
        <div className="practice-row" key={s.label}>
          <span className="practice-label">{s.label}</span>
          <div className="practice-bar"><i style={{ width: `${(s.averageMs / max) * 100}%` }} /></div>
          <span className="practice-time">{seconds(s.averageMs)}</span>
          <span className="muted practice-best">mejor {seconds(s.bestMs)}</span>
        </div>
      ))}
      {stats.length > 1 && (
        <div className="row" style={{ marginTop: 8 }}>
          <span style={{ fontSize: 13 }}>El que más te cuesta: <strong>{slowest.label}</strong></span>
          <button className="btn small" onClick={() => onDrill(slowest)}>Practicar solo este cambio</button>
        </div>
      )}
    </div>
  );
}
