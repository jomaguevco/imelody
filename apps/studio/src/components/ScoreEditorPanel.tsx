import { useEffect, useMemo, useRef, useState } from 'react';
import {
  type Pitch,
  type Melody,
  type Letter,
  LETTERS,
  noteToString,
} from '@imelody/core';
import { renderScore, type ScoreLayout } from '@imelody/notation';
import { melodyToMidi, downloadMidi, renderMelodyToWav, downloadWav } from '@imelody/audio';
import { usePlayer } from '../usePlayer';

interface EditNote {
  pitch: Pitch;
  duration: number;
}

const DURATIONS: { beats: number; label: string; name: string }[] = [
  { beats: 4, label: '𝅝', name: 'Redonda' },
  { beats: 2, label: '𝅗𝅥', name: 'Blanca' },
  { beats: 1.5, label: '♩.', name: 'Negra c/puntillo' },
  { beats: 1, label: '♩', name: 'Negra' },
  { beats: 0.5, label: '♪', name: 'Corchea' },
  { beats: 0.25, label: '𝅘𝅥𝅯', name: 'Semicorchea' },
];

const ACCIDENTALS: { value: number; label: string }[] = [
  { value: -1, label: '♭' },
  { value: 0, label: '♮' },
  { value: 1, label: '♯' },
];

// F5 está en la línea superior de la clave de sol. Valor diatónico = octava*7 + grado (C=0).
const F5_DIATONIC = 5 * 7 + 3;

/** Melodía de ejemplo: escala de Do mayor con solfeo, para no arrancar en vacío. */
function starterNotes(): { notes: EditNote[]; lyrics: string[] } {
  const seq: [Letter, number][] = [['C', 4], ['D', 4], ['E', 4], ['F', 4], ['G', 4], ['A', 4], ['B', 4], ['C', 5]];
  return {
    notes: seq.map(([letter, octave]) => ({ pitch: { letter, accidental: 0, octave }, duration: 1 })),
    lyrics: ['do', 're', 'mi', 'fa', 'sol', 'la', 'si', 'do'],
  };
}

export function ScoreEditorPanel({ tempo, onError }: { tempo: number; onError?: (m: string) => void }) {
  const player = usePlayer();
  const starter = useMemo(starterNotes, []);
  const [notes, setNotes] = useState<EditNote[]>(starter.notes);
  const [lyrics, setLyrics] = useState<string[]>(starter.lyrics);
  const [lyricsText, setLyricsText] = useState(starter.lyrics.join(' '));
  const [beatsPerBar, setBeatsPerBar] = useState(4);
  const [duration, setDuration] = useState(1);
  const [accidental, setAccidental] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [rendering, setRendering] = useState(false);
  const [geom, setGeom] = useState<{
    width: number; height: number; cursorTop: number; cursorHeight: number; lyricsTop: number; noteXs: number[];
  } | null>(null);

  const staffRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const layoutRef = useRef<ScoreLayout | null>(null);
  const rafRef = useRef<number | null>(null);
  const startRef = useRef(0);
  const activeIdxRef = useRef(-1);

  // Construye la melodía secuencial (los inicios se acumulan por duración).
  const melody = useMemo<Melody>(() => {
    let start = 0;
    const mn = notes.map((n) => {
      const note = { pitch: n.pitch, start, duration: n.duration };
      start += n.duration;
      return note;
    });
    return { notes: mn, beatsPerBar, bars: Math.max(1, Math.ceil(start / beatsPerBar)), seed: 0 };
  }, [notes, beatsPerBar]);

  // Render del pentagrama + cálculo de geometría para cursor y letra.
  useEffect(() => {
    const el = staffRef.current;
    if (!el) return;
    const layout = renderScore(el, melody, { clef: 'treble' });
    layoutRef.current = layout;
    setGeom({
      width: layout.width,
      height: layout.height,
      cursorTop: layout.topLineY - layout.lineSpacing,
      cursorHeight: layout.lineSpacing * 6,
      lyricsTop: layout.topLineY + layout.lineSpacing * 5.4,
      noteXs: layout.noteXs,
    });
  }, [melody]);

  useEffect(() => () => { if (rafRef.current) cancelAnimationFrame(rafRef.current); }, []);

  const addNoteAt = (clientY: number) => {
    const svg = staffRef.current?.querySelector('svg');
    const layout = layoutRef.current;
    if (!svg || !layout) return;
    const rect = svg.getBoundingClientRect();
    const y = clientY - rect.top;
    const stepFromTop = Math.round((y - layout.topLineY) / (layout.lineSpacing / 2));
    const value = Math.max(3 * 7, Math.min(7 * 7, F5_DIATONIC - stepFromTop)); // C3..C7
    const octave = Math.floor(value / 7);
    const letter = LETTERS[value % 7]!;
    setNotes((ns) => [...ns, { pitch: { letter, accidental, octave }, duration }]);
  };

  const handleStaffClick = (e: React.MouseEvent) => {
    if (playing) return;
    addNoteAt(e.clientY);
  };

  const removeLast = () => setNotes((ns) => ns.slice(0, -1));
  const clearAll = () => { setNotes([]); };

  const applyLyrics = (text: string) => {
    setLyricsText(text);
    setLyrics(text.trim().length ? text.trim().split(/\s+/) : []);
  };

  const finishPlayback = () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    activeIdxRef.current = -1;
    setActiveIndex(-1);
    setPlaying(false);
    if (cursorRef.current) cursorRef.current.style.opacity = '0';
  };

  const stopPlayback = () => { player.stop(); finishPlayback(); };

  const playScore = async () => {
    if (!melody.notes.length) return;
    const total = melody.notes.reduce((s, n) => Math.max(s, n.start + n.duration), 0);
    const starts = melody.notes.map((n) => n.start);
    const durs = melody.notes.map((n) => n.duration);
    const xs = layoutRef.current?.noteXs ?? [];
    const endX = layoutRef.current?.staveEndX ?? 0;

    setPlaying(true);
    setActiveIndex(-1);
    activeIdxRef.current = -1;
    startRef.current = performance.now();
    player.playMelody(melody, tempo).catch((e) => onError?.(e instanceof Error ? e.message : String(e)));

    const tick = () => {
      const elapsed = (performance.now() - startRef.current) / 1000;
      const beat = (elapsed * tempo) / 60;
      if (beat >= total) { finishPlayback(); return; }
      let i = starts.length - 1;
      for (let j = 0; j < starts.length; j++) {
        if (beat < starts[j]! + durs[j]!) { i = j; break; }
      }
      const frac = Math.min(1, Math.max(0, (beat - starts[i]!) / durs[i]!));
      const x0 = xs[i] ?? 0;
      const x1 = xs[i + 1] ?? endX;
      if (cursorRef.current) {
        cursorRef.current.style.transform = `translateX(${x0 + frac * (x1 - x0)}px)`;
        cursorRef.current.style.opacity = '1';
      }
      if (i !== activeIdxRef.current) { activeIdxRef.current = i; setActiveIndex(i); }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  const exportAudio = async () => {
    if (!melody.notes.length) return;
    setRendering(true);
    try {
      downloadWav(await renderMelodyToWav(melody, tempo, { instrumentId: player.instrument }), 'partitura');
    } catch (e) {
      onError?.(e instanceof Error ? e.message : 'No se pudo renderizar el audio.');
    } finally {
      setRendering(false);
    }
  };

  const lastPitch = notes.length ? noteToString(notes[notes.length - 1]!.pitch) : '—';

  return (
    <div className="panel">
      <h2>Editor de partitura</h2>
      <p className="hint">
        Compón clicando sobre el pentagrama: la <strong>altura</strong> la marca dónde pinchas y la
        <strong> figura</strong> la eliges abajo. Escribe la letra (una sílaba por nota) y pulsa
        reproducir: el <strong>cursor recorre la partitura</strong> y la sílaba activa se ilumina, como en
        un editor de partituras.
      </p>

      {/* Paleta de figuras y alteraciones */}
      <div className="row gap" style={{ marginBottom: 12, alignItems: 'center' }}>
        <div className="field">
          <label>Figura</label>
          <div className="seg">
            {DURATIONS.map((d) => (
              <button
                key={d.beats}
                className={duration === d.beats ? 'active' : ''}
                title={d.name}
                onClick={() => setDuration(d.beats)}
              >
                {d.label}
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <label>Alteración</label>
          <div className="seg">
            {ACCIDENTALS.map((a) => (
              <button key={a.value} className={accidental === a.value ? 'active' : ''} onClick={() => setAccidental(a.value)}>
                {a.label}
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <label>Compás</label>
          <select value={beatsPerBar} onChange={(e) => setBeatsPerBar(Number(e.target.value))}>
            {[2, 3, 4, 6].map((b) => <option key={b} value={b}>{b}/4</option>)}
          </select>
        </div>
        <div className="spacer" />
        <span className="muted" style={{ fontSize: 13 }}>{notes.length} notas · última: {lastPitch}</span>
      </div>

      {/* Pentagrama interactivo con cursor y letra */}
      <div className="score-scroll">
        <div className="score-inner" style={{ width: geom?.width ?? 540, height: (geom?.height ?? 210) + 30 }}>
          <div className="notation score-staff" ref={staffRef} onClick={handleStaffClick} title="Clic para añadir una nota a esa altura" />
          <div
            ref={cursorRef}
            className="score-cursor"
            style={{ top: geom?.cursorTop ?? 0, height: geom?.cursorHeight ?? 0, opacity: 0 }}
          />
          {geom && lyrics.map((syl, i) => (
            i < geom.noteXs.length ? (
              <span
                key={i}
                className={`score-syllable${i === activeIndex ? ' active' : ''}`}
                style={{ left: geom.noteXs[i], top: geom.lyricsTop }}
              >
                {syl}
              </span>
            ) : null
          ))}
        </div>
      </div>

      {/* Transporte y edición */}
      <div className="row" style={{ marginTop: 14 }}>
        {playing ? (
          <button className="btn" onClick={stopPlayback}>■ Detener</button>
        ) : (
          <button className="btn" onClick={playScore} disabled={!notes.length}>▶ Reproducir</button>
        )}
        <button className="btn ghost" onClick={removeLast} disabled={!notes.length || playing}>⌫ Borrar última</button>
        <button className="btn ghost" onClick={clearAll} disabled={!notes.length || playing}>Vaciar</button>
        <div className="spacer" />
        <button className="btn ghost" onClick={() => downloadMidi(melodyToMidi(melody, tempo), 'partitura')} disabled={!notes.length}>
          MIDI
        </button>
        <button className="btn ghost" onClick={exportAudio} disabled={!notes.length || rendering}>
          {rendering ? 'Audio…' : 'Audio'}
        </button>
      </div>

      {/* Letra */}
      <div className="field" style={{ marginTop: 14 }}>
        <label>Letra · una sílaba por nota (separa con espacios)</label>
        <textarea
          value={lyricsText}
          onChange={(e) => applyLyrics(e.target.value)}
          rows={2}
          placeholder="do re mi fa sol…"
          style={{ width: '100%' }}
        />
      </div>
    </div>
  );
}
