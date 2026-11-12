import { useEffect, useMemo, useRef, useState } from 'react';
import {
  type Key,
  scale,
  scaleToString,
  listScaleTypes,
  diatonicChords,
  chordSymbol,
  chordLabel,
  romanNumeralOf,
  noteToString,
  chroma,
  type Pitch,
  type Note,
} from '@imelody/core';
import { renderPitches } from '@imelody/notation';
import { usePlayer } from '../usePlayer';

export function ScalePanel({ musicKey }: { musicKey: Key }) {
  const player = usePlayer();
  const [scaleType, setScaleType] = useState(musicKey.mode === 'major' ? 'major' : 'minor');
  const [sevenths, setSevenths] = useState(false);
  const staffRef = useRef<HTMLDivElement>(null);

  // El tipo de escala sigue al modo de la tonalidad: al cambiar mayor/menor en
  // la barra superior, la escala mostrada se actualiza (puedes luego explorar
  // otros modos sin que se reinicie hasta que vuelvas a cambiar el modo).
  useEffect(() => {
    setScaleType(musicKey.mode === 'major' ? 'major' : 'minor');
  }, [musicKey.mode]);

  const theScale = useMemo(() => scale(musicKey.tonic, scaleType), [musicKey.tonic, scaleType]);
  const chords = useMemo(() => diatonicChords(musicKey, sevenths), [musicKey, sevenths]);

  // Alturas concretas de la escala (una octava ascendente desde C4).
  const scalePitches = useMemo<Pitch[]>(() => {
    let oct = 4;
    let prevChroma = -1;
    return theScale.notes.map((n) => {
      const c = chroma(n);
      if (c <= prevChroma) oct += 1;
      prevChroma = c;
      return { ...n, octave: oct };
    });
  }, [theScale]);

  useEffect(() => {
    if (staffRef.current) renderPitches(staffRef.current, scalePitches, { clef: 'treble' });
  }, [scalePitches]);

  const playNote = (n: Note, octave = 4) => player.playPitches([{ ...n, octave }], 0.6);
  const playScale = () => player.playNoteSequence(scalePitches, 0.42);

  return (
    <div className="panel">
      <h2>Escalas y acordes diatónicos</h2>
      <p className="hint">Explora cualquier escala desde la tónica elegida y los acordes que genera.</p>

      <div className="row gap" style={{ marginBottom: 12 }}>
        <div className="field">
          <label>Tipo de escala</label>
          <select value={scaleType} onChange={(e) => setScaleType(e.target.value)}>
            {listScaleTypes().map((s) => (
              <option key={s.type} value={s.type}>{s.label}</option>
            ))}
          </select>
        </div>
        <button className="btn" onClick={playScale}>▶ Escuchar escala</button>
        <label className="row" style={{ gap: 6 }}>
          <input type="checkbox" checked={sevenths} onChange={(e) => setSevenths(e.target.checked)} />
          <span className="muted">Acordes con séptima</span>
        </label>
      </div>

      <div className="notation" ref={staffRef} />

      <div className="chips">
        {theScale.notes.map((n, i) => (
          <div className="chip" key={i} onClick={() => playNote(n, 4)}>
            {noteToString(n)}
            <span className="sub">grado {i + 1}</span>
          </div>
        ))}
      </div>
      <p className="muted">Notas: {scaleToString(theScale)}</p>

      <h3 style={{ marginTop: 20 }}>Acordes de {noteToString(musicKey.tonic)} {musicKey.mode === 'major' ? 'mayor' : 'menor'}</h3>
      <div className="chips">
        {chords.map((c, i) => (
          <div
            className="chip"
            key={i}
            title={chordLabel(c)}
            onClick={() => player.playChord(c, 1.1)}
          >
            {chordSymbol(c)}
            <span className="sub romans">{romanNumeralOf(musicKey, c)}</span>
          </div>
        ))}
      </div>
      <button
        className="btn ghost small"
        onClick={() => player.playChordSequence(chords, 0.6)}
      >
        ▶ Escuchar todos los grados
      </button>
    </div>
  );
}
