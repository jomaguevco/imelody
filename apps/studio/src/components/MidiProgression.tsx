import { useMemo, useRef, useState } from 'react';
import {
  type Chord,
  type Key,
  type Note,
  chordLabel,
  chordSymbol,
  chroma,
  detectChords,
  fromMidi,
  noteToString,
  romansFromProgression,
  spellPitchClass,
  withBass,
} from '@imelody/core';
import { MINILAB3 } from '@imelody/audio';
import { midiKeyboardState, useMidiCc, useMidiKeyboard, useMidiNotes, useMidiPads } from '../useMidiKeyboard';
import { MidiStatus, PadLegend } from './MidiStatus';
import '../midi.css';

const STORAGE_KEY = 'imelody.progressions.midi';
const MODE_KEY = 'imelody.progressions.midiMode';

/** Pads en Progresiones (banco A o B, igual). */
const PADS = ['Añadir acorde', 'Borrar el último', 'Escuchar', 'Parar', null, null, null, null];

type CaptureMode = 'release' | 'manual';

/**
 * Reconoce el acorde de un conjunto de teclas MIDI, escrito según la tonalidad.
 * La nota más grave decide el bajo: si no es la fundamental, sale como acorde con barra (C/E).
 */
export function chordFromMidis(midis: Iterable<number>, k: Key): Chord | null {
  const sorted = [...new Set(midis)].sort((a, b) => a - b);
  if (sorted.length < 2) return null;
  // Notas sin repetir clase de altura, con la más grave primero (se prueba antes como fundamental).
  const seen = new Set<number>();
  const notes: Note[] = [];
  for (const m of sorted) {
    const pc = ((m % 12) + 12) % 12;
    if (seen.has(pc)) continue;
    seen.add(pc);
    notes.push(spellPitchClass(pc, k));
  }
  if (notes.length < 2) return null;
  const match = detectChords(notes)[0];
  if (!match) return null;
  const bassPc = ((sorted[0]! % 12) + 12) % 12;
  if (chroma(match.root) === bassPc) return match;
  const bass = match.notes.find((n) => chroma(n) === bassPc) ?? notes[0]!;
  return withBass(match, bass);
}

function loadChords(): Chord[] {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]') as Chord[];
    return Array.isArray(saved) ? saved.filter((c) => c && c.root && Array.isArray(c.notes)) : [];
  } catch {
    return [];
  }
}
function saveChords(chords: Chord[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(chords));
  } catch {
    /* sin almacenamiento */
  }
}

const CloseIcon = () => (
  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
    <path d="M1 1l8 8M9 1L1 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

/**
 * Construye una progresión tocando acordes en el teclado MIDI: el acorde que mantienes
 * se reconoce en vivo y se añade al soltarlo (o con un pad / el pedal, en modo manual).
 */
export function MidiProgression({
  musicKey,
  onPlay,
  onStop,
  onHowTo,
  onExport,
}: {
  musicKey: Key;
  onPlay: (chords: Chord[]) => void;
  onStop: () => void;
  onHowTo: (chords: Chord[]) => void;
  onExport: (chords: Chord[]) => void;
}) {
  const kb = useMidiKeyboard();
  const [chords, setChordsState] = useState<Chord[]>(loadChords);
  const [mode, setModeState] = useState<CaptureMode>(() => {
    try {
      return localStorage.getItem(MODE_KEY) === 'manual' ? 'manual' : 'release';
    } catch {
      return 'release';
    }
  });
  const [open, setOpen] = useState(false);
  const [padHit, setPadHit] = useState(-1);
  const [lastChord, setLastChord] = useState<Chord | null>(null);

  // Mejor acorde reconocido durante la pulsación en curso (el de más notas).
  const gestureRef = useRef<Chord | null>(null);
  const sustainRef = useRef(false);
  const keyRef = useRef(musicKey);
  keyRef.current = musicKey;
  const modeRef = useRef(mode);
  modeRef.current = mode;

  const setChords = (update: (prev: Chord[]) => Chord[]) => {
    setChordsState((prev) => {
      const next = update(prev);
      saveChords(next);
      return next;
    });
  };
  const setMode = (m: CaptureMode) => {
    setModeState(m);
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {
      /* sin almacenamiento */
    }
  };

  const live = useMemo(() => chordFromMidis(kb.held, musicKey), [kb.held, musicKey]);

  const add = (c: Chord | null) => {
    if (!c) return;
    setChords((prev) => [...prev, c]);
  };
  /** En modo manual: el acorde que suena ahora o, si ya se soltó, el último reconocido. */
  const addCurrent = () => add(chordFromMidis(midiKeyboardState().held, keyRef.current) ?? gestureRef.current ?? lastChord);
  const removeLast = () => setChords((prev) => prev.slice(0, -1));

  useMidiNotes((e) => {
    const held = midiKeyboardState().held;
    if (e.type === 'on') {
      const c = chordFromMidis(held, keyRef.current);
      if (c && (!gestureRef.current || c.notes.length >= gestureRef.current.notes.length)) gestureRef.current = c;
      return;
    }
    if (held.size > 0) return;
    // Se soltó todo: fin del gesto.
    const g = gestureRef.current;
    gestureRef.current = null;
    if (g) {
      setLastChord(g);
      if (modeRef.current === 'release') add(g);
    }
  });

  useMidiPads((e) => {
    if (e.type !== 'on') {
      setPadHit(-1);
      return;
    }
    setPadHit(e.index);
    if (e.index === 0) addCurrent();
    else if (e.index === 1) removeLast();
    else if (e.index === 2) onPlay(chords);
    else if (e.index === 3) onStop();
  });

  useMidiCc((e) => {
    if (e.controller !== MINILAB3.sustain) return;
    const down = e.value >= 64;
    if (down && !sustainRef.current && modeRef.current === 'manual') addCurrent();
    sustainRef.current = down;
  });

  const connected = kb.status === 'connected' && kb.ports.length > 0;
  const expanded = open || connected || chords.length > 0;
  const romans = romansFromProgression(musicKey, chords);
  const heldNames = [...kb.held].sort((a, b) => a - b).map((m) => noteToString(fromMidi(m))).join(' ');

  if (!expanded) {
    return (
      <div className="row" style={{ marginTop: 14 }}>
        <strong>Desde el teclado MIDI</strong>
        <span className="muted" style={{ fontSize: 13 }}>Toca acordes en tu teclado y se añaden a una progresión.</span>
        <MidiStatus compact />
        <button className="btn ghost small" onClick={() => setOpen(true)}>Abrir</button>
      </div>
    );
  }

  return (
    <div className="card" style={{ marginTop: 14 }}>
      <div className="row">
        <h3 style={{ margin: 0 }}>Desde el teclado MIDI</h3>
        <MidiStatus compact />
        <div className="spacer" />
        <span className="muted" style={{ fontSize: 13 }}>Añadir al</span>
        <div className="seg" role="group" aria-label="Cuándo se añade el acorde">
          <button type="button" className={mode === 'release' ? 'active' : ''} onClick={() => setMode('release')}
            title="El acorde se añade al soltar todas las teclas">
            Soltar
          </button>
          <button type="button" className={mode === 'manual' ? 'active' : ''} onClick={() => setMode('manual')}
            title="El acorde se añade con el pad 1, el pedal de sustain o el botón Añadir">
            Pad o pedal
          </button>
        </div>
      </div>

      <div className="midi-live" aria-live="polite">
        {live ? (
          <>
            <span className="midi-live-chord">{chordSymbol(live)}</span>
            <span className="midi-live-sub">{romansFromProgression(musicKey, [live])[0]} · {chordLabel(live)}</span>
          </>
        ) : (
          <span className="midi-live-chord none">
            {kb.held.size === 1
              ? `Nota ${heldNames}: añade al menos otra para formar un acorde`
              : kb.held.size > 1
                ? `${heldNames}: no se reconoce como acorde`
                : mode === 'release'
                  ? 'Mantén un acorde y suéltalo para añadirlo'
                  : 'Mantén un acorde y pulsa el pad 1 o el pedal para añadirlo'}
          </span>
        )}
        <div className="spacer" />
        {mode === 'manual' && (
          <button className="btn small" onClick={addCurrent} disabled={!live && !lastChord}>
            Añadir {live ? chordSymbol(live) : lastChord ? chordSymbol(lastChord) : ''}
          </button>
        )}
      </div>

      <div className="midi-prog">
        {chords.map((c, i) => (
          <span className="midi-prog-chord" key={`${i}-${chordSymbol(c)}`}>
            {chordSymbol(c)} <small>{romans[i]}</small>
            <button type="button" onClick={() => setChords((prev) => prev.filter((_, j) => j !== i))}
              aria-label={`Quitar ${chordSymbol(c)}`} title="Quitar">
              <CloseIcon />
            </button>
          </span>
        ))}
        {chords.length === 0 && <span className="muted" style={{ fontSize: 13 }}>Aún no hay acordes.</span>}
      </div>

      <div className="row">
        <button className="btn small" onClick={() => onPlay(chords)} disabled={!chords.length}>Escuchar</button>
        <button className="btn ghost small" onClick={() => onHowTo(chords)} disabled={!chords.length}>Cómo tocarla</button>
        <button className="btn ghost small" onClick={() => onExport(chords)} disabled={!chords.length}>Exportar MIDI</button>
        <button className="btn ghost small" onClick={removeLast} disabled={!chords.length}>Borrar el último</button>
        <button className="btn ghost small" onClick={() => setChords(() => [])} disabled={!chords.length}>Vaciar</button>
      </div>

      <div style={{ marginTop: 12 }}>
        <PadLegend items={PADS} active={padHit} />
      </div>
    </div>
  );
}
