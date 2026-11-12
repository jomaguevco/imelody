import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type Chord,
  type Key,
  type Melody,
  type NoteFit,
  chordSymbol,
  chroma,
  fromMidi,
  chordsWithNote,
  noteToString,
  spellPitchClass,
} from '@imelody/core';
import { melodyToMidi } from '@imelody/audio';
import { usePlayer } from '../usePlayer';
import { sendToFlStudio } from '../desktop';

export interface MelodyNoteEntry {
  midi: number;
  /** Acorde de la progresión sobre el que se tocó. */
  chordIndex: number;
  fit: NoteFit;
}


/**
 * Convierte lo tocado en una melodía. Reparte las notas de cada acorde a partes iguales
 * dentro de su duración: conserva qué notas y sobre qué acorde, pero no el ritmo exacto.
 */
export function buildMelody(entries: MelodyNoteEntry[], chordCount: number, beatsPerChord: number): Melody {
  const notes: Melody['notes'] = [];
  for (let i = 0; i < chordCount; i++) {
    const own = entries.filter((e) => e.chordIndex === i);
    const step = own.length ? beatsPerChord / own.length : 0;
    own.forEach((e, j) => notes.push({ pitch: fromMidi(e.midi), start: i * beatsPerChord + j * step, duration: step }));
  }
  return { notes, beatsPerBar: 4, bars: Math.max(1, Math.ceil((chordCount * beatsPerChord) / 4)), seed: 0 };
}

/**
 * Entrenador de melodía: con la progresión ya elegida, tocas notas sueltas y te dice si
 * encajan con el acorde que suena. Lo que tocas se va guardando como melodía.
 */
export function MelodyCoach({
  chords,
  musicKey,
  tempo,
  beats,
  listening,
  entries,
  onEntries,
  registerNoteHandler,
  onMessage,
  onError,
}: {
  chords: Chord[];
  musicKey: Key;
  tempo: number;
  beats: number;
  listening: boolean;
  entries: MelodyNoteEntry[];
  onEntries: (update: (prev: MelodyNoteEntry[]) => MelodyNoteEntry[]) => void;
  registerNoteHandler: (handler: ((midi: number) => void) | null) => void;
  onMessage: (m: string) => void;
  onError?: (m: string) => void;
}) {
  const player = usePlayer();
  const [active, setActive] = useState(0);
  const [backing, setBacking] = useState(false);
  const [saving, setSaving] = useState(true);
  const activeRef = useRef(active);
  const savingRef = useRef(saving);
  activeRef.current = active;
  savingRef.current = saving;

  const safeActive = Math.min(active, Math.max(0, chords.length - 1));
  const last = entries[entries.length - 1] ?? null;
  const [lastHeard, setLastHeard] = useState<{ midi: number; fit: NoteFit } | null>(null);

  const chordsRef = useRef(chords);
  const keyRef = useRef(musicKey);
  chordsRef.current = chords;
  keyRef.current = musicKey;

  const onNote = useCallback(
    (midi: number) => {
      const chord = chordsRef.current[activeRef.current];
      if (!chord) return;
      // Verde si la nota está en algún acorde de la progresión, rojo si no.
      const fit: NoteFit = chordsWithNote(midi, chordsRef.current).length ? 'chord' : 'outside';
      setLastHeard({ midi, fit });
      if (savingRef.current) onEntries((prev) => [...prev, { midi, chordIndex: activeRef.current, fit }]);
    },
    [onEntries],
  );

  useEffect(() => {
    registerNoteHandler(onNote);
    return () => registerNoteHandler(null);
  }, [onNote, registerNoteHandler]);

  // Acordes de fondo: suenan en bucle y el acorde activo avanza con ellos.
  useEffect(() => {
    if (!backing || chords.length === 0) return;
    const seconds = (60 / tempo) * beats;
    let index = activeRef.current % chords.length;
    const play = () => {
      setActive(index);
      player.playChord(chords[index]!, seconds * 0.95).catch(() => {/* se activará al interactuar */});
      index = (index + 1) % chords.length;
    };
    play();
    const timer = window.setInterval(play, seconds * 1000);
    return () => {
      window.clearInterval(timer);
      player.stop();
    };
  }, [backing, chords, tempo, beats, player]);

  /** Todas las notas que forman la progresión, una vez cada una. */
  const progressionNotes = useMemo(() => {
    const seen = new Map<number, string>();
    for (const c of chords) for (const n of c.notes) if (!seen.has(chroma(n))) seen.set(chroma(n), noteToString(n));
    return [...seen.values()];
  }, [chords]);
  const heardIn = lastHeard ? chordsWithNote(lastHeard.midi, chords) : [];

  const counts = useMemo(() => {
    const c: Record<NoteFit, number> = { chord: 0, scale: 0, outside: 0 };
    for (const e of entries) c[e.fit] += 1;
    return c;
  }, [entries]);

  const melody = useMemo(() => buildMelody(entries, chords.length, beats), [entries, chords.length, beats]);

  const listenBack = () => {
    setBacking(false);
    player.stop();
    player.playMelody(melody, tempo).catch((e) => onError?.(e instanceof Error ? e.message : String(e)));
  };
  const toFl = async () => {
    const result = await sendToFlStudio(melodyToMidi(melody, tempo), `Melodia sobre ${chords.map(chordSymbol).join(' ')}`.replace(/\//g, '-').slice(0, 70));
    onMessage(result.message);
  };

  if (chords.length === 0) {
    return <p className="muted" style={{ margin: 0 }}>Primero toca o elige los acordes de tu progresión.</p>;
  }

  const shownFit = lastHeard?.fit ?? null;
  return (
    <>
      <p className="muted" style={{ fontSize: 13, margin: '0 0 10px' }}>
        Toca notas sueltas: en verde las que están en tu progresión, en rojo las que no. Mientras tanto no se guardan acordes.
      </p>

      <div className="listen-prog" style={{ marginTop: 0 }}>
        {chords.map((c, i) => (
          <button
            key={i}
            className={`listen-melody-chord ${i === safeActive ? 'active' : ''}`}
            onClick={() => setActive(i)}
          >
            {chordSymbol(c)}
          </button>
        ))}
      </div>

      <div className="row" style={{ marginTop: 10 }}>
        <button className={`btn small ${backing ? '' : 'ghost'}`} onClick={() => setBacking(!backing)}>
          {backing ? '■ Parar acordes' : '▶ Acordes de fondo'}
        </button>
        <label className="muted" style={{ fontSize: 13, display: 'inline-flex', gap: 6, alignItems: 'center' }}>
          <input type="checkbox" checked={saving} onChange={(e) => setSaving(e.target.checked)} />
          Guardar lo que toco
        </label>
      </div>

      <div className={`listen-melody-verdict ${shownFit ?? ''}`} aria-live="polite">
        {lastHeard ? (
          <>
            <span className="listen-melody-note">{noteToString({ ...spellPitchClass(lastHeard.midi, musicKey), octave: Math.floor(lastHeard.midi / 12) - 1 } as never)}</span>
            <span>
              <strong>{lastHeard.fit === 'chord' ? '✓ Está en tu progresión' : '✕ No está en tu progresión'}</strong>
              <br />
              <span className="muted" style={{ fontSize: 13 }}>
                {heardIn.length ? `Aparece en ${[...new Set(heardIn.map(chordSymbol))].join(', ')}.` : 'No forma parte de ninguno de tus acordes.'}
              </span>
            </span>
          </>
        ) : (
          <span className="muted">{listening ? 'Toca una nota suelta…' : 'Pulsa “Empezar a escuchar” y toca una nota.'}</span>
        )}
      </div>

      <p style={{ fontSize: 14, margin: '10px 0 0' }}>
        Notas de tu progresión: <span className="listen-fit chord">{progressionNotes.join(' · ')}</span>
      </p>

      {entries.length > 0 && (
        <>
          <div className="listen-melody-notes">
            {entries.map((e, i) => (
              <button
                key={i}
                className={`listen-note ${e.fit === 'chord' ? 'ok' : e.fit === 'outside' ? 'extra' : 'pass'}`}
                title={`Quitar · sobre ${chords[e.chordIndex] ? chordSymbol(chords[e.chordIndex]!) : ''}`}
                onClick={() => onEntries((prev) => prev.filter((_, n) => n !== i))}
              >
                {noteToString({ ...spellPitchClass(e.midi, musicKey), octave: Math.floor(e.midi / 12) - 1 } as never)}
              </button>
            ))}
          </div>
          <p className="muted" style={{ fontSize: 13, margin: '8px 0 0' }}>
            {counts.chord} en la progresión · {counts.outside} fuera. Pulsa una nota para quitarla.
            {last && last.fit === 'outside' && ' La última está fuera: quítala si no te convence.'}
          </p>
          <div className="row" style={{ marginTop: 10 }}>
            <button className="btn ghost small" onClick={listenBack}>▶ Escuchar melodía</button>
            <button className="btn small" onClick={() => void toFl()}>Melodía a FL Studio</button>
            <button className="btn ghost small" onClick={() => onEntries(() => [])}>Borrar</button>
          </div>
          <p className="muted" style={{ fontSize: 12, margin: '8px 0 0' }}>
            Guarda qué notas tocaste y sobre qué acorde, repartidas a partes iguales: el ritmo lo ajustas en FL Studio.
          </p>
        </>
      )}
    </>
  );
}
