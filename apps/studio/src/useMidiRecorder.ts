/**
 * Grabación de melodías desde el teclado MIDI (o el teclado en pantalla), cuantizada
 * al tempo actual. La comparten el panel MIDI y el descubridor de melodías.
 *
 * Con el metrónomo activado, la grabación empieza tras un compás de cuenta atrás y la
 * rejilla queda alineada con los clics. Si el metrónomo de la barra superior ya está
 * sonando, se respeta tal cual (no se toca) y se graba desde ese momento.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Melody, MelodyNote, Pitch } from '@imelody/core';
import { usePlayer } from './usePlayer';
import { useMidiNotes } from './useMidiKeyboard';

export interface MidiRecorderOptions {
  tempo: number;
  beatsPerBar?: number;
  /** Rejilla en pulsos (0.25 = semicorchea, 0.5 = corchea). */
  grid?: number;
  /** Clic de metrónomo con un compás de cuenta atrás. */
  metronome?: boolean;
}

export interface MidiRecorder {
  recording: boolean;
  /** Pulsos que quedan de cuenta atrás (0 si ya se graba). */
  countIn: number;
  noteCount: number;
  melody: Melody | null;
  setMelody(m: Melody | null): void;
  start(): Promise<void>;
  stop(): void;
  toggle(): void;
}

/** Duración mínima que se respeta; por debajo se iguala a la rejilla. */
const MIN_BEATS = 1 / 16;

export function useMidiRecorder({ tempo, beatsPerBar = 4, grid = 0.25, metronome = false }: MidiRecorderOptions): MidiRecorder {
  const player = usePlayer();
  const [recording, setRecording] = useState(false);
  const [countIn, setCountIn] = useState(0);
  const [noteCount, setNoteCount] = useState(0);
  const [melody, setMelody] = useState<Melody | null>(null);

  const recordingRef = useRef(false);
  const recStartRef = useRef(0);
  const activeRef = useRef<Map<number, { startMs: number; pitch: Pitch }>>(new Map());
  const recordedRef = useRef<MelodyNote[]>([]);
  const ownMetronomeRef = useRef(false);
  const countTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // Valores actuales en refs: la grabación siempre usa el tempo y la rejilla del momento.
  const tempoRef = useRef(tempo);
  tempoRef.current = tempo;
  const gridRef = useRef(grid);
  gridRef.current = grid;

  const msToBeats = (ms: number) => (ms * tempoRef.current) / 60000;
  const quantize = (beats: number) => {
    const g = gridRef.current;
    return g > 0 ? Math.round(beats / g) * g : beats;
  };

  const closeNote = (open: { startMs: number; pitch: Pitch }, endMs: number) => {
    const g = gridRef.current;
    const rawStart = msToBeats(open.startMs - recStartRef.current);
    // Lo tocado claramente antes del primer pulso (durante la cuenta atrás) no cuenta.
    if (rawStart < -(g || 0.25) / 2) return;
    const start = Math.max(0, quantize(rawStart));
    const duration = Math.max(g || MIN_BEATS, quantize(msToBeats(endMs - open.startMs)));
    recordedRef.current.push({ pitch: open.pitch, start, duration });
    setNoteCount(recordedRef.current.length);
  };

  useMidiNotes((e) => {
    if (!recordingRef.current) return;
    if (e.type === 'on') {
      if (!activeRef.current.has(e.midi)) activeRef.current.set(e.midi, { startMs: performance.now(), pitch: e.pitch });
    } else {
      const open = activeRef.current.get(e.midi);
      if (open) {
        activeRef.current.delete(e.midi);
        closeNote(open, performance.now());
      }
    }
  });

  const clearCountTimer = () => {
    if (countTimerRef.current !== null) clearInterval(countTimerRef.current);
    countTimerRef.current = null;
  };

  const releaseMetronome = useCallback(() => {
    if (ownMetronomeRef.current) {
      player.stopMetronome();
      ownMetronomeRef.current = false;
    }
  }, [player]);

  const start = useCallback(async () => {
    if (recordingRef.current) return;
    recordedRef.current = [];
    activeRef.current.clear();
    setNoteCount(0);
    setMelody(null);
    let startAt = performance.now();
    if (metronome && !player.metronomeRunning) {
      try {
        await player.startMetronome({ bpm: tempoRef.current, beatsPerBar });
        ownMetronomeRef.current = true;
        // El primer clic suena ~120 ms después; se graba tras un compás de cuenta atrás.
        const beatMs = 60000 / tempoRef.current;
        startAt = performance.now() + 120 + beatsPerBar * beatMs;
        setCountIn(beatsPerBar);
        clearCountTimer();
        countTimerRef.current = setInterval(() => {
          const left = Math.ceil((startAt - performance.now()) / beatMs);
          if (left <= 0) {
            setCountIn(0);
            clearCountTimer();
          } else setCountIn(left);
        }, 40);
      } catch {
        /* sin audio: se graba sin clic */
      }
    }
    recStartRef.current = startAt;
    recordingRef.current = true;
    setRecording(true);
  }, [metronome, player, beatsPerBar]);

  const stop = useCallback(() => {
    if (!recordingRef.current) return;
    recordingRef.current = false;
    clearCountTimer();
    setCountIn(0);
    const now = performance.now();
    for (const [, open] of activeRef.current) closeNote(open, now);
    activeRef.current.clear();
    releaseMetronome();
    setRecording(false);
    const notes = [...recordedRef.current].sort((a, b) => a.start - b.start);
    setNoteCount(notes.length);
    if (notes.length) {
      const end = notes.reduce((m, n) => Math.max(m, n.start + n.duration), 0);
      setMelody({ notes, beatsPerBar, bars: Math.max(1, Math.ceil(end / beatsPerBar)), seed: 0 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [beatsPerBar, releaseMetronome]);

  const toggle = useCallback(() => {
    if (recordingRef.current) stop();
    else void start();
  }, [start, stop]);

  // Al salir del panel: se deja de grabar y se apaga el clic si lo encendimos nosotros.
  useEffect(
    () => () => {
      recordingRef.current = false;
      clearCountTimer();
      releaseMetronome();
    },
    [releaseMetronome],
  );

  return { recording, countIn, noteCount, melody, setMelody, start, stop, toggle };
}
