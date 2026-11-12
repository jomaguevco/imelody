import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type Chord,
  type ChordFilter,
  type ListenInstrument,
  type Key,
  type QuantizeGrid,
  type Take,
  type TakeChord,
  type TakeNote,
  ChordTracker,
  MelodyTracker,
  candidateToChord,
  chordAtBeat,
  chordSymbol,
  closeChordLengths,
  closeNoteLengths,
  fromMidi,
  chordsWithNote,
  msToBeat,
  noteToString,
  quantizeTake,
  takeBeats,
  uniformTakeChords,
} from '@imelody/core';
import { type LiveInput, type TakeSchedule, type TakeSoundEvent, scheduleTake, takeToMidi, loadSampleSet, loadedSampleSet, sampleSetOf, adaptMidisForInstrument } from '@imelody/audio';
import { sendToFlStudio } from '../desktop';
import { guitarVoicing } from '../flScript';
import { STOP_PLAYBACK_EVENT, usePlayer } from '../usePlayer';
import { getMasterVolume, perceptualGain } from '../masterVolume';
import type { FrameEvent } from './ListenPanel';

type Phase = 'idle' | 'countin' | 'recording';
type TakeMode = 'chords' | 'melody';

const LATENCY_KEY = 'imelody.take.latency';
const GRID_KEY = 'imelody.take.grid';

/** Tras terminar la toma aún puede llegar un acorde detectado con retraso. */
const TAIL_SECONDS = 0.9;
/** Margen para juzgar una nota: quien se adelanta un poco ya apunta al acorde siguiente. */
const EARLY_NOTE_BEATS = 0.2;

function readNumber(key: string, fallback: number): number {
  try {
    const value = Number(localStorage.getItem(key));
    return localStorage.getItem(key) !== null && Number.isFinite(value) ? value : fallback;
  } catch {
    return fallback;
  }
}
function writeValue(key: string, value: number): void {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    /* sin almacenamiento: se volverá al valor por defecto */
  }
}

const eventsOf = (take: Take, what: { chords: boolean; notes: boolean }): TakeSoundEvent[] => [
  ...(what.chords ? take.chords.map((c) => ({ midis: guitarVoicing(c.chord, c.played), beat: c.beat, length: c.length })) : []),
  ...(what.notes ? take.notes.map((n) => ({ midis: [n.midi], beat: n.beat, length: n.length })) : []),
];

/** Línea de tiempo de la toma: acordes arriba y notas debajo, como un piano roll. */
function TakeTimeline({ take, playhead }: { take: Take; playhead: number | null }) {
  const total = takeBeats(take);
  const midis = take.notes.map((n) => n.midi);
  const low = midis.length ? Math.min(...midis) : 60;
  const high = midis.length ? Math.max(...midis) : 72;
  const rows = Math.max(8, high - low + 1);
  const width = 1000;
  const chordHeight = 30;
  const rowHeight = midis.length ? Math.max(5, Math.min(10, 110 / rows)) : 0;
  const height = chordHeight + (midis.length ? rows * rowHeight + 6 : 0);
  const x = (beat: number) => (beat / total) * width;

  return (
    <div className="take-timeline">
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label="Línea de tiempo de la toma" style={{ height }}>
        {Array.from({ length: total + 1 }, (_, b) => (
          <line
            key={b}
            x1={x(b)}
            x2={x(b)}
            y1={0}
            y2={height}
            className={b % take.beatsPerBar === 0 ? 'take-bar' : 'take-beat'}
            vectorEffect="non-scaling-stroke"
          />
        ))}
        {take.chords.map((c, i) => (
          <rect key={`c${i}`} x={x(c.beat) + 1} y={2} width={Math.max(2, x(c.length) - 2)} height={chordHeight - 4} rx={2} className="take-chord" />
        ))}
        {take.notes.map((n, i) => (
          <rect
            key={`n${i}`}
            x={x(n.beat)}
            y={chordHeight + (high - n.midi) * rowHeight + 2}
            width={Math.max(4, x(n.length) - 1)}
            height={Math.max(3, rowHeight - 1)}
            className={`take-note ${n.fit}`}
          >
            <title>{noteToString(fromMidi(n.midi))}</title>
          </rect>
        ))}
        {playhead !== null && playhead >= 0 && (
          <line x1={x(playhead)} x2={x(playhead)} y1={0} y2={height} className="take-playhead" vectorEffect="non-scaling-stroke" />
        )}
      </svg>
      <div className="take-labels" style={{ height: chordHeight }}>
        {take.chords.map((c, i) => (
          <span key={i} style={{ left: `${(c.beat / total) * 100}%`, width: `${(c.length / total) * 100}%` }}>
            {chordSymbol(c.chord)}
          </span>
        ))}
      </div>
    </div>
  );
}

/**
 * Graba lo que tocas con metrónomo, en su tiempo real: primero los acordes y después la melodía
 * sobre ellos. El metrónomo y la captura comparten reloj, y por eso cada cosa queda en su sitio.
 */
export function TakeRecorder({
  listening,
  input,
  registerFrameHandler,
  chords,
  playedOf,
  musicKey,
  filter,
  tempo,
  beatsPerBar,
  beatsPerChord,
  take,
  onTake,
  onBusy,
  busyElsewhere,
  onUseChords,
  onMessage,
  onError,
  instrument,
}: {
  listening: boolean;
  input: () => LiveInput | null;
  registerFrameHandler: (handler: (event: FrameEvent) => void) => () => void;
  chords: Chord[];
  playedOf: (c: Chord) => number[];
  musicKey: Key;
  filter: () => ChordFilter | undefined;
  tempo: number;
  beatsPerBar: number;
  beatsPerChord: number;
  take: Take | null;
  onTake: (take: Take | null) => void;
  onBusy: (busy: boolean) => void;
  busyElsewhere: boolean;
  onUseChords: (take: Take) => void;
  onMessage: (m: string) => void;
  /** Instrumento que se escucha: cambia cómo se lee el bajo del acorde. */
  instrument?: ListenInstrument;
  onError?: (m: string) => void;
}) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [bars, setBars] = useState(8);
  const [click, setClick] = useState(true);
  const [grid, setGrid] = useState<QuantizeGrid>(() => {
    const saved = readNumber(GRID_KEY, 0.5);
    return saved === 0 || saved === 0.25 || saved === 1 ? saved : 0.5;
  });
  const [latencyMs, setLatencyMs] = useState(() => readNumber(LATENCY_KEY, 0));
  const [position, setPosition] = useState<number | null>(null);
  const [draft, setDraft] = useState<Take | null>(null);
  const [liveNote, setLiveNote] = useState<TakeNote | null>(null);
  const [playing, setPlaying] = useState(false);

  const recordingRef = useRef<{
    mode: TakeMode;
    schedule: TakeSchedule;
    take: Take;
    chordTracker: ChordTracker;
    melodyTracker: MelodyTracker;
    compensationMs: number;
  } | null>(null);
  const previewRef = useRef<{ context: AudioContext; schedule: TakeSchedule } | null>(null);
  const rafRef = useRef(0);

  const finish = useCallback(() => {
    const rec = recordingRef.current;
    if (!rec) return;
    recordingRef.current = null;
    rec.schedule.stop();
    cancelAnimationFrame(rafRef.current);
    const total = takeBeats(rec.take);
    const result: Take = {
      ...rec.take,
      chords: closeChordLengths(rec.take.chords, total),
      notes: closeNoteLengths(rec.take.notes, total),
    };
    setDraft(null);
    setPhase('idle');
    setPosition(null);
    setLiveNote(null);
    onBusy(false);
    onTake(result);
  }, [onBusy, onTake]);

  const onFrame = useCallback(
    ({ frame, analysis }: FrameEvent) => {
      const rec = recordingRef.current;
      if (!rec) return;
      const f = filter();
      // Pasa de la base de tiempo del frame al reloj de audio, descontando la latencia.
      const toBeat = (timeMs: number) => {
        const contextMs = frame.contextTime * 1000 - (frame.timeMs - timeMs) - rec.compensationMs;
        return msToBeat(contextMs, rec.schedule.startTime * 1000, rec.take.bpm);
      };
      const total = takeBeats(rec.take);

      if (rec.mode === 'chords') {
        const state = rec.chordTracker.update(analysis, frame.timeMs, { key: musicKey, filter: f, instrument });
        if (state.commit) {
          const beat = toBeat(state.commitOnsetMs);
          if (beat >= -1 && beat < total) {
            const chord = candidateToChord(state.commit, musicKey);
            rec.take = {
              ...rec.take,
              chords: [...rec.take.chords, { chord, played: state.commitNotes, beat: Math.max(0, beat), length: 0 }],
            };
            setDraft({ ...rec.take, chords: closeChordLengths(rec.take.chords, total) });
          }
        }
      } else {
        const midi = rec.melodyTracker.update(analysis, frame.timeMs);
        if (midi !== null) {
          const beat = toBeat(rec.melodyTracker.lastNoteOnsetMs);
          if (beat >= -0.5 && beat < total) {
            const progression = rec.take.chords.map((c) => c.chord);
            const note: TakeNote = {
              midi,
              beat: Math.max(0, beat),
              length: 0,
              fit: progression.length === 0 ? 'scale' : chordsWithNote(midi, progression).length ? 'chord' : 'outside',
            };
            rec.take = { ...rec.take, notes: [...rec.take.notes, note] };
            setDraft({ ...rec.take, notes: closeNoteLengths(rec.take.notes, total) });
            setLiveNote(note);
          }
        }
      }

      if (frame.contextTime > rec.schedule.endTime + TAIL_SECONDS) finish();
    },
    [filter, finish, musicKey, instrument],
  );

  useEffect(() => registerFrameHandler(onFrame), [registerFrameHandler, onFrame]);
  // Las tomas suenan con el instrumento elegido arriba (sus grabaciones se cargan ya, para tenerlas al
  // darle a grabar); con un sintetizador elegido, suena un sintetizador.
  const player = usePlayer();
  const takeSamples = () => {
    const set = sampleSetOf(player.instrument);
    return set ? loadedSampleSet(set) : null;
  };
  /** Lo que suena de la toma, tocado como lo tocaría el instrumento elegido (un bajo, la raíz en el grave). */
  const voiced = (events: TakeSoundEvent[]) => events.map((e) => ({ ...e, midis: adaptMidisForInstrument(player.instrument, e.midis) }));
  useEffect(() => {
    const set = sampleSetOf(player.instrument);
    if (set) loadSampleSet(set).catch(() => {/* sin muestras suena un sintetizador */});
  }, [player]);

  // Si se deja de escuchar en plena toma, se conserva lo grabado hasta ahí.
  useEffect(() => {
    if (!listening && recordingRef.current) finish();
  }, [listening, finish]);

  const stopPreview = useCallback(() => {
    const preview = previewRef.current;
    if (!preview) return;
    previewRef.current = null;
    preview.schedule.stop();
    void preview.context.close();
    cancelAnimationFrame(rafRef.current);
    setPlaying(false);
    setPosition(null);
  }, []);
  // Si se vuelve atrás o se cambia de pestaña, la toma deja de sonar.
  useEffect(() => {
    window.addEventListener(STOP_PLAYBACK_EVENT, stopPreview);
    return () => window.removeEventListener(STOP_PLAYBACK_EVENT, stopPreview);
  }, [stopPreview]);

  useEffect(
    () => () => {
      cancelAnimationFrame(rafRef.current);
      recordingRef.current?.schedule.stop();
      stopPreview();
    },
    [stopPreview],
  );

  const follow = (context: AudioContext, schedule: TakeSchedule, onTick?: (beat: number) => void) => {
    const tick = () => {
      const beat = (context.currentTime - schedule.startTime) / schedule.secondsPerBeat;
      setPosition(beat);
      onTick?.(beat);
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  const record = (mode: TakeMode) => {
    const live = input();
    const clock = live?.clock;
    if (!clock) {
      onError?.('Pulsa primero “Empezar a escuchar”.');
      return;
    }
    stopPreview();

    // La melodía se graba sobre los acordes de la toma o, si no hay, sobre tu progresión.
    const totalBeats = (mode === 'melody' && take?.chords.length ? take.bars : bars) * beatsPerBar;
    const backing: TakeChord[] =
      mode === 'melody'
        ? take?.chords.length
          ? quantizeTake(take, grid).chords
          : uniformTakeChords(chords.map((chord) => ({ chord, played: playedOf(chord) })), beatsPerChord, totalBeats)
        : [];
    if (mode === 'melody' && backing.length === 0) {
      onError?.('Necesitas acordes: toca una progresión o graba una toma de acordes primero.');
      return;
    }

    const base: Take =
      mode === 'melody' && take?.chords.length
        ? { ...take, notes: [], chords: backing }
        : { bpm: tempo, beatsPerBar, bars: totalBeats / beatsPerBar, chords: backing, notes: [] };

    const schedule = scheduleTake(clock.context, {
      bpm: base.bpm,
      beatsPerBar: base.beatsPerBar,
      countInBars: 1,
      bars: base.bars,
      click,
      events: mode === 'melody' ? voiced(eventsOf(base, { chords: true, notes: false })) : [],
      samples: takeSamples(),
      volume: perceptualGain(getMasterVolume()),
    });

    recordingRef.current = {
      mode,
      schedule,
      take: base,
      chordTracker: new ChordTracker({ commitMs: 350, newNotesCommitMs: 350, commitAfterOnsetMs: 300 }),
      melodyTracker: new MelodyTracker(),
      compensationMs: clock.latencySeconds * 1000 + latencyMs,
    };
    onBusy(true);
    setDraft(base);
    setLiveNote(null);
    setPhase('countin');
    follow(clock.context, schedule, (beat) => {
      setPhase(beat < 0 ? 'countin' : 'recording');
    });
  };

  const shown = useMemo(() => (take ? quantizeTake(take, grid) : null), [take, grid]);

  const play = (what: { chords: boolean; notes: boolean }) => {
    if (!shown) return;
    stopPreview();
    const context = new AudioContext({ latencyHint: 'interactive' });
    void context.resume();
    const schedule = scheduleTake(context, {
      bpm: shown.bpm,
      beatsPerBar: shown.beatsPerBar,
      countInBars: 0,
      bars: shown.bars,
      click: false,
      events: voiced(eventsOf(shown, what)),
      samples: takeSamples(),
      volume: perceptualGain(getMasterVolume()),
    });
    previewRef.current = { context, schedule };
    setPlaying(true);
    follow(context, schedule, (beat) => {
      if (beat > takeBeats(shown)) stopPreview();
    });
  };

  const toFl = async () => {
    if (!shown) return;
    const bytes = takeToMidi(
      {
        chords: shown.chords.map((c) => ({ midis: guitarVoicing(c.chord, c.played), beat: c.beat, length: c.length })),
        notes: shown.notes,
      },
      shown.bpm,
    );
    const name = `Toma ${shown.bpm} BPM - ${shown.chords.map((c) => chordSymbol(c.chord)).join(' ')}`.replace(/\//g, '-').slice(0, 70);
    const result = await sendToFlStudio(bytes, name);
    onMessage(result.message);
    if (!result.ok) onError?.(result.message);
  };

  const recording = phase !== 'idle';
  const current = recording ? draft : shown;
  const beatIndex = position === null ? 0 : Math.floor(position);
  const countdown = position !== null && position < 0 ? Math.ceil(-position) : null;
  const barLabel =
    position !== null && position >= 0
      ? `${Math.floor(position / (current?.beatsPerBar ?? beatsPerBar)) + 1}.${(beatIndex % (current?.beatsPerBar ?? beatsPerBar)) + 1}`
      : '--';
  const beatsNow = current?.beatsPerBar ?? beatsPerBar;
  const activeLed = position === null ? -1 : ((beatIndex % beatsNow) + beatsNow) % beatsNow;
  const counts = shown
    ? {
        chord: shown.notes.filter((n) => n.fit === 'chord').length,
        scale: shown.notes.filter((n) => n.fit === 'scale').length,
        outside: shown.notes.filter((n) => n.fit === 'outside').length,
      }
    : null;
  const canRecordMelody = (take?.chords.length ?? 0) > 0 || chords.length > 0;
  const noteLabel = (midi: number) => noteToString(fromMidi(midi));

  return (
    <>
      <p className="muted" style={{ fontSize: 13, margin: '6px 0 10px' }}>
        Primero graba los acordes con el metrónomo y después la melodía encima. Se guarda cuándo tocaste cada cosa.
      </p>

      <div className="row" style={{ alignItems: 'flex-end' }}>
        {recording ? (
          <button className="btn" onClick={finish}>■ Terminar toma</button>
        ) : (
          <>
            <button className="btn" disabled={!listening || busyElsewhere} onClick={() => record('chords')}>● Grabar acordes</button>
            <button className="btn ghost" disabled={!listening || busyElsewhere || !canRecordMelody} onClick={() => record('melody')}>● Grabar melodía</button>
          </>
        )}
        <div className="field">
          <label htmlFor="take-bars">Compases</label>
          <select id="take-bars" value={bars} disabled={recording} onChange={(e) => setBars(Number(e.target.value))}>
            {[4, 8, 12, 16, 24, 32].map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="take-grid">Ajustar a</label>
          <select
            id="take-grid"
            value={grid}
            onChange={(e) => {
              const value = Number(e.target.value) as QuantizeGrid;
              setGrid(value);
              writeValue(GRID_KEY, value);
            }}
          >
            <option value={1}>Negras</option>
            <option value={0.5}>Corcheas</option>
            <option value={0.25}>Semicorcheas</option>
            <option value={0}>Sin ajustar</option>
          </select>
        </div>
        <label className="muted" style={{ fontSize: 13, display: 'inline-flex', gap: 6, alignItems: 'center', paddingBottom: 5 }}>
          <input type="checkbox" checked={click} disabled={recording} onChange={(e) => setClick(e.target.checked)} />
          Metrónomo
        </label>
        <div className="field">
          <label htmlFor="take-latency" title="Si todo queda corrido, ajusta aquí. Positivo: adelanta lo grabado.">Sincronía (ms)</label>
          <input
            id="take-latency"
            type="number"
            step={10}
            min={-300}
            max={300}
            value={latencyMs}
            disabled={recording}
            style={{ width: 76 }}
            onChange={(e) => {
              const value = Math.max(-300, Math.min(300, Number(e.target.value) || 0));
              setLatencyMs(value);
              writeValue(LATENCY_KEY, value);
            }}
          />
        </div>
        <div className="spacer" />
        {(recording || playing) && (
          <div className="take-status">
            <output className={`lcd ${phase === 'recording' ? 'take-rec' : ''}`}>{countdown ?? barLabel}</output>
            <div className="beats" aria-hidden>
              {Array.from({ length: beatsNow }, (_, i) => (
                <span key={i} className={`beat ${i === 0 ? 'accent' : ''} ${i === activeLed ? 'on' : ''}`} />
              ))}
            </div>
            <span className="muted" style={{ fontSize: 12 }}>
              {phase === 'countin' ? 'Prepárate…' : phase === 'recording' ? 'Grabando' : 'Reproduciendo'}
            </span>
          </div>
        )}
      </div>

      {!listening && <p className="muted" style={{ fontSize: 13, margin: '8px 0 0' }}>Pulsa “Empezar a escuchar” para poder grabar.</p>}

      {liveNote && recording && (
        <p className={`take-live ${liveNote.fit}`} aria-live="polite">
          {noteLabel(liveNote.midi)} · {liveNote.fit === 'chord' ? '✓ está en tu progresión' : liveNote.fit === 'scale' ? 'sin acordes con los que comparar' : '✕ no está en tu progresión'}
        </p>
      )}

      {current && (current.chords.length > 0 || current.notes.length > 0 || recording) && (
        <TakeTimeline take={current} playhead={recording || playing ? position : null} />
      )}

      {shown && !recording && (
        <>
          <p className="muted" style={{ fontSize: 13, margin: '8px 0 0' }}>
            {shown.bars} compases a {shown.bpm} BPM · {shown.chords.length} acordes · {shown.notes.length} notas
            {counts && shown.notes.length > 0 && ` (${counts.chord} en la progresión, ${counts.outside} fuera)`}
          </p>
          <div className="row" style={{ marginTop: 10 }}>
            {playing ? (
              <button className="btn ghost small" onClick={stopPreview}>■ Parar</button>
            ) : (
              <>
                <button className="btn ghost small" onClick={() => play({ chords: true, notes: true })}>▶ Escuchar toma</button>
                {shown.notes.length > 0 && (
                  <button className="btn ghost small" onClick={() => play({ chords: false, notes: true })}>▶ Solo melodía</button>
                )}
              </>
            )}
            <button className="btn small" onClick={() => void toFl()}>Toma a FL Studio</button>
            {shown.chords.length > 0 && (
              <button className="btn ghost small" onClick={() => onUseChords(shown)}>Copiar a mi progresión</button>
            )}
            <button className="btn ghost small" onClick={() => onTake(null)}>Borrar toma</button>
          </div>
          <p className="muted" style={{ fontSize: 12, margin: '8px 0 0' }}>
            Pon FL a {shown.bpm} BPM para que coincida. Si todo queda corrido por igual, ajusta “Sincronía”.
          </p>
        </>
      )}
    </>
  );
}
