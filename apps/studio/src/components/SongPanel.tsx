import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  type Song,
  type Section,
  type SectionType,
  type Key,
  type Chord,
  type Mode,
  type Note,
  type Contour,
  type DrumVoice,
  DRUM_VOICES,
  DRUM_PRESETS,
  STEPS_PER_BEAT,
  createDrumPattern,
  toggleDrumHit,
  hasDrumHit,
  resizeDrumPattern,
  createSong,
  createSection,
  addSection,
  updateSection,
  removeSection,
  duplicateSection,
  moveInArrangement,
  removeFromArrangement,
  appendToArrangement,
  arrangedSections,
  sectionKey,
  sectionProgression,
  sectionBeats,
  songBeats,
  songSeconds,
  setSectionChords,
  serializeSong,
  deserializeSong,
  key as makeKey,
  parseNote,
  noteToString,
  keyToString,
  chordSymbol,
  romansFromProgression,
  progressionFrom,
  detectCadence,
  scale,
  generateMelody,
  PROGRESSION_TEMPLATES,
} from '@imelody/core';
import { renderMelody } from '@imelody/notation';
import { songToMidi, midiToMelody, downloadMidi, renderSongToWav, downloadWav } from '@imelody/audio';
import { usePlayer } from '../usePlayer';
import { sendToFlStudio } from '../desktop';
import { useHistory } from '../useHistory';

const STORAGE_KEY = 'imelody.song.v1';

const SECTION_TYPES: { type: SectionType; label: string }[] = [
  { type: 'intro', label: 'Intro' },
  { type: 'verse', label: 'Estrofa' },
  { type: 'pre-chorus', label: 'Pre-estribillo' },
  { type: 'chorus', label: 'Estribillo' },
  { type: 'bridge', label: 'Puente' },
  { type: 'solo', label: 'Solo' },
  { type: 'outro', label: 'Outro' },
  { type: 'custom', label: 'Sección' },
];

const TONICS = ['C', 'G', 'D', 'A', 'E', 'B', 'F#', 'Db', 'Ab', 'Eb', 'Bb', 'F'];

const CADENCE_LABEL: Record<string, string> = {
  authentic: 'cadencia auténtica (V–I)',
  plagal: 'cadencia plagal (IV–I)',
  half: 'semicadencia (→V)',
  deceptive: 'cadencia rota',
  none: '',
};

/**
 * Añade una sección con estos acordes a la canción guardada, o a una nueva si no hay
 * ninguna. Devuelve el nombre de la sección. El Compositor lee la canción al abrirse.
 */
export function appendSectionToSavedSong(chords: Chord[], beatsEach: number, k: Key, tempo: number): string {
  let song: Song | null = null;
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) song = deserializeSong(saved);
  } catch {
    /* guardado corrupto: empezamos una canción nueva */
  }
  if (!song) song = createSong({ title: 'Mi canción', key: k, tempo });
  const count = song.sections.filter((x) => x.name.startsWith('Guitarra')).length + 1;
  const section = setSectionChords(createSection('custom', `Guitarra ${count}`), chords, beatsEach);
  // Conserva la tonalidad detectada aunque la canción esté en otra.
  const withKey = { ...section, key: k };
  localStorage.setItem(STORAGE_KEY, serializeSong(addSection(song, withKey)));
  return withKey.name;
}

function fmtSeconds(s: number): string {
  const m = Math.floor(s / 60);
  const sec = Math.round(s % 60);
  return `${m}:${sec.toString().padStart(2, '0')}`;
}

/** Crea una canción de ejemplo para que el panel no arranque vacío. */
function starterSong(defaultKey: Key): Song {
  let song = createSong({ title: 'Mi canción', key: defaultKey, tempo: 110 });
  const verse = setSectionChords(
    createSection('verse'),
    progressionFrom(defaultKey, ['I', 'V', 'vi', 'IV']).chords,
    2,
  );
  const chorus = setSectionChords(
    createSection('chorus'),
    progressionFrom(defaultKey, ['vi', 'IV', 'I', 'V']).chords,
    2,
  );
  song = addSection(song, verse);
  song = addSection(song, chorus);
  return song;
}

export function SongPanel({ defaultKey, onError }: { defaultKey: Key; onError?: (m: string) => void }) {
  const player = usePlayer();
  const [song, setSong, history] = useHistory<Song>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) return deserializeSong(saved);
    } catch {
      /* arranque limpio si el guardado está corrupto */
    }
    return starterSong(defaultKey);
  });
  const [playing, setPlaying] = useState(false);
  const [rendering, setRendering] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  // Deshacer/rehacer con teclado (Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z o Ctrl+Y).
  // Ignoramos el atajo si el foco está en un campo de texto, para no pisar el
  // deshacer nativo de ese campo.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); history.undo(); }
      else if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); history.redo(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [history]);

  // Autoguardado en localStorage.
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, serializeSong(song));
    } catch {
      /* almacenamiento lleno o no disponible: lo ignoramos */
    }
  }, [song]);

  const beats = songBeats(song);
  const seconds = songSeconds(song);
  const beatsPerBar = song.timeSignature.numerator;

  const playSong = async () => {
    try {
      player.stop();
      setPlaying(true);
      const total = await player.playSong(song);
      window.setTimeout(() => setPlaying(false), total * 1000 + 300);
    } catch (e) {
      setPlaying(false);
      onError?.(e instanceof Error ? e.message : String(e));
    }
  };
  const stop = () => {
    player.stop();
    setPlaying(false);
  };

  const exportMidi = () => downloadMidi(songToMidi(song), song.title || 'cancion');
  const openInFl = async () => {
    const result = await sendToFlStudio(songToMidi(song), song.title || 'cancion');
    if (!result.ok) onError?.(result.message);
  };

  const exportAudio = async () => {
    setRendering(true);
    try {
      const bytes = await renderSongToWav(song, { instrumentId: player.instrument });
      downloadWav(bytes, song.title || 'cancion');
    } catch (e) {
      onError?.(e instanceof Error ? e.message : 'No se pudo renderizar el audio.');
    } finally {
      setRendering(false);
    }
  };

  const saveProject = () => {
    const blob = new Blob([serializeSong(song)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(song.title || 'cancion').replace(/\s+/g, '-').toLowerCase()}.imelody.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const openProject = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        history.reset(deserializeSong(String(reader.result)));
      } catch {
        onError?.('El archivo no es un proyecto iMelody válido.');
      }
    };
    reader.readAsText(file);
  };

  const newSong = () => {
    if (song.sections.length && !confirm('¿Empezar una canción nueva? Se perderá la actual no guardada.')) return;
    history.reset(starterSong(defaultKey));
  };

  const addNewSection = (type: SectionType) => {
    setSong((s) => addSection(s, createSection(type)));
  };

  return (
    <div className="panel">
      <h2>Compositor de canciones</h2>
      <p className="hint">
        Ensambla tu canción por secciones (estrofa, estribillo, puente…), pon acordes y melodías a cada
        una, ordénalas en el arreglo y escucha o exporta el resultado completo. Se guarda solo en tu navegador.
      </p>

      {/* Metadatos */}
      <div className="row gap" style={{ marginBottom: 14 }}>
        <div className="field" style={{ flex: 1, minWidth: 180 }}>
          <label>Título</label>
          <input
            type="text"
            value={song.title}
            onChange={(e) => setSong({ ...song, title: e.target.value })}
          />
        </div>
        <div className="field">
          <label>Tónica</label>
          <select
            value={noteToString(song.key.tonic)}
            onChange={(e) => {
              const n = parseNote(e.target.value);
              if (n) setSong({ ...song, key: makeKey(n, song.key.mode) });
            }}
          >
            {TONICS.map((t) => {
              const n = parseNote(t)!;
              return <option key={t} value={noteToString(n)}>{noteToString(n)}</option>;
            })}
          </select>
        </div>
        <div className="field">
          <label>Modo</label>
          <select
            value={song.key.mode}
            onChange={(e) => setSong({ ...song, key: makeKey(song.key.tonic, e.target.value as Mode) })}
          >
            <option value="major">Mayor</option>
            <option value="minor">Menor</option>
          </select>
        </div>
        <div className="field">
          <label>Tempo · {song.tempo} BPM</label>
          <input
            type="range" min={50} max={200} value={song.tempo}
            onChange={(e) => setSong({ ...song, tempo: Number(e.target.value) })}
          />
        </div>
        <div className="field">
          <label>Compás</label>
          <select
            value={`${song.timeSignature.numerator}/${song.timeSignature.denominator}`}
            onChange={(e) => {
              const [num, den] = e.target.value.split('/').map(Number);
              setSong({ ...song, timeSignature: { numerator: num!, denominator: den! } });
            }}
          >
            {['4/4', '3/4', '6/8', '2/4'].map((ts) => <option key={ts} value={ts}>{ts}</option>)}
          </select>
        </div>
      </div>

      {/* Transporte y proyecto */}
      <div className="row" style={{ marginBottom: 16 }}>
        {playing ? (
          <button className="btn" onClick={stop}>■ Detener</button>
        ) : (
          <button className="btn" onClick={playSong} disabled={beats === 0}>▶ Reproducir canción</button>
        )}
        <button className="btn ghost" onClick={exportMidi} disabled={beats === 0}>Exportar MIDI</button>
        <button className="btn ghost" onClick={() => void openInFl()} disabled={beats === 0}>FL Studio</button>
        <button className="btn ghost" onClick={exportAudio} disabled={beats === 0 || rendering}>
          {rendering ? 'Renderizando…' : 'Exportar audio (WAV)'}
        </button>
        <div className="spacer" />
        <button className="btn ghost small" onClick={history.undo} disabled={!history.canUndo} title="Deshacer (Ctrl+Z)">↶ Deshacer</button>
        <button className="btn ghost small" onClick={history.redo} disabled={!history.canRedo} title="Rehacer (Ctrl+Shift+Z)">↷ Rehacer</button>
        <button className="btn ghost small" onClick={saveProject}>Guardar</button>
        <button className="btn ghost small" onClick={() => fileRef.current?.click()}>Abrir</button>
        <button className="btn ghost small" onClick={newSong}>Nueva</button>
        <input
          ref={fileRef} type="file" accept=".json,application/json" style={{ display: 'none' }}
          onChange={(e) => { const f = e.target.files?.[0]; if (f) openProject(f); e.target.value = ''; }}
        />
      </div>

      <p className="muted" style={{ marginTop: -8 }}>
        {song.sections.length} secciones · {song.arrangement.length} en el arreglo · {beats} pulsos · ≈ {fmtSeconds(seconds)} a {song.tempo} BPM
      </p>

      {/* Arreglo (timeline) */}
      <Arrangement song={song} setSong={setSong} />

      {/* Añadir sección */}
      <div className="row gap" style={{ margin: '18px 0 10px', alignItems: 'center' }}>
        <span className="muted">Añadir sección:</span>
        {SECTION_TYPES.map((st) => (
          <button key={st.type} className="btn ghost small" onClick={() => addNewSection(st.type)}>
            + {st.label}
          </button>
        ))}
      </div>

      {/* Secciones */}
      {song.sections.length === 0 && (
        <p className="muted">Aún no hay secciones. Añade una estrofa o un estribillo para empezar.</p>
      )}
      {song.sections.map((section) => (
        <SectionCard
          key={section.id}
          song={song}
          section={section}
          beatsPerBar={beatsPerBar}
          onChange={(updated) => setSong((s) => updateSection(s, updated))}
          onRemove={() => setSong((s) => removeSection(s, section.id))}
          onDuplicate={() => setSong((s) => duplicateSection(s, section.id))}
          onPlay={() => playSectionPreview(player, song, section, onError)}
          onError={onError}
        />
      ))}
    </div>
  );
}

async function playSectionPreview(
  player: ReturnType<typeof usePlayer>,
  song: Song,
  section: Section,
  onError?: (m: string) => void,
) {
  try {
    player.stop();
    // Reproducimos una mini-canción con solo esta sección, reusando playSong.
    await player.playSong({ ...song, sections: [section], arrangement: [section.id] });
  } catch (e) {
    onError?.(e instanceof Error ? e.message : String(e));
  }
}

/** Tira del arreglo: orden de reproducción con repeticiones. */
function Arrangement({ song, setSong }: { song: Song; setSong: (u: (s: Song) => Song) => void }) {
  const sections = arrangedSections(song);
  return (
    <div className="card" style={{ marginTop: 8 }}>
      <div className="row" style={{ marginBottom: sections.length ? 10 : 0 }}>
        <strong>Arreglo</strong>
        <span className="muted" style={{ fontSize: 12 }}>orden de reproducción · puedes repetir secciones</span>
      </div>
      <div className="chips" style={{ margin: 0 }}>
        {sections.map((sec, i) => (
          <div key={`${sec.id}-${i}`} className="chip" style={{ cursor: 'default', textAlign: 'left' }}>
            <strong>{i + 1}. {sec.name}</strong>
            <span className="sub" style={{ display: 'flex', gap: 6, marginTop: 4, justifyContent: 'center' }}>
              <button className="mini" title="Subir" onClick={() => setSong((s) => moveInArrangement(s, i, -1))}>↑</button>
              <button className="mini" title="Bajar" onClick={() => setSong((s) => moveInArrangement(s, i, 1))}>↓</button>
              <button className="mini" title="Quitar del arreglo" onClick={() => setSong((s) => removeFromArrangement(s, i))}>✕</button>
            </span>
          </div>
        ))}
        {sections.length === 0 && <span className="muted">El arreglo está vacío. Añade secciones abajo.</span>}
      </div>
      {song.sections.length > 0 && (
        <div className="row" style={{ marginTop: 10, gap: 6 }}>
          <span className="muted" style={{ fontSize: 12 }}>Repetir/añadir al arreglo:</span>
          {song.sections.map((sec) => (
            <button key={sec.id} className="btn ghost small" onClick={() => setSong((s) => appendToArrangement(s, sec.id))}>
              + {sec.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function SectionCard({
  song,
  section,
  beatsPerBar,
  onChange,
  onRemove,
  onDuplicate,
  onPlay,
  onError,
}: {
  song: Song;
  section: Section;
  beatsPerBar: number;
  onChange: (s: Section) => void;
  onRemove: () => void;
  onDuplicate: () => void;
  onPlay: () => void;
  onError?: (m: string) => void;
}) {
  const k = sectionKey(song, section);
  const prog = useMemo(() => sectionProgression(song, section), [song, section]);
  const staffRef = useRef<HTMLDivElement>(null);
  const melodyFileRef = useRef<HTMLInputElement>(null);

  const importMelodyMidi = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const bytes = new Uint8Array(reader.result as ArrayBuffer);
        const { melody: imported } = midiToMelody(bytes);
        if (imported.notes.length === 0) {
          onError?.('El archivo MIDI no contenía notas.');
          return;
        }
        onChange({ ...section, melodies: [imported] });
      } catch (e) {
        onError?.(e instanceof Error ? e.message : 'No se pudo leer el archivo MIDI.');
      }
    };
    reader.onerror = () => onError?.('No se pudo leer el archivo.');
    reader.readAsArrayBuffer(file);
  };

  const [romanText, setRomanText] = useState(() =>
    romansFromProgression(k, section.chords.map((c) => c.chord)).join(' '),
  );
  const [beatsEach, setBeatsEach] = useState(section.chords[0]?.beats ?? 2);

  // Plantillas compatibles con el modo de la sección.
  const templates = useMemo(
    () => PROGRESSION_TEMPLATES.filter((t) => t.mode === 'any' || t.mode === k.mode),
    [k.mode],
  );

  const applyChords = (romans: string[], beats = beatsEach) => {
    const chords = progressionFrom(k, romans).chords;
    onChange(setSectionChords(section, chords, beats));
    setRomanText(romansFromProgression(k, chords).join(' '));
  };

  const melody = section.melodies[0];
  useEffect(() => {
    if (staffRef.current) {
      if (melody) renderMelody(staffRef.current, melody, { clef: 'treble' });
      else staffRef.current.innerHTML = '';
    }
  }, [melody]);

  const generateMelodyForSection = (seed: number, contour: Contour = 'wave') => {
    const chordBeats = sectionBeats(section);
    const bars = Math.max(1, Math.round((chordBeats || beatsPerBar * 4) / beatsPerBar));
    const m = generateMelody({
      scale: scale(k.tonic, k.mode === 'major' ? 'major' : 'minor'),
      progression: prog.chords.length ? prog : undefined,
      bars,
      beatsPerBar,
      density: 0.6,
      contour,
      seed,
    });
    onChange({ ...section, melodies: [m] });
  };

  const cadence = detectCadence(prog);

  // --- Batería ---
  const drumPlayer = usePlayer();
  const drumSteps = section.drums?.steps ?? beatsPerBar * STEPS_PER_BEAT;
  const addDrums = () =>
    onChange({ ...section, drums: resizeDrumPattern(DRUM_PRESETS[0]!.pattern, beatsPerBar * STEPS_PER_BEAT) });
  const removeDrums = () => onChange({ ...section, drums: undefined });
  const clearDrums = () => onChange({ ...section, drums: createDrumPattern(drumSteps) });
  const toggleHit = (voice: DrumVoice, step: number) =>
    section.drums && onChange({ ...section, drums: toggleDrumHit(section.drums, voice, step) });
  const applyPreset = (id: string) => {
    const preset = DRUM_PRESETS.find((p) => p.id === id);
    if (preset) onChange({ ...section, drums: resizeDrumPattern(preset.pattern, drumSteps) });
  };
  const previewDrums = () => { if (section.drums) drumPlayer.playDrumPattern(section.drums, song.tempo, 2); };

  return (
    <div className="card" style={{ marginTop: 12 }}>
      <div className="row">
        <select
          value={section.type}
          onChange={(e) => onChange({ ...section, type: e.target.value as SectionType })}
          style={{ width: 130 }}
        >
          {SECTION_TYPES.map((st) => <option key={st.type} value={st.type}>{st.label}</option>)}
        </select>
        <input
          type="text"
          value={section.name}
          onChange={(e) => onChange({ ...section, name: e.target.value })}
          style={{ flex: 1, minWidth: 120 }}
        />
        <button className="btn small" onClick={onPlay}>▶</button>
        <button className="btn ghost small" title="Duplicar" onClick={onDuplicate}>⧉</button>
        <button className="btn ghost small" title="Eliminar sección" onClick={onRemove}>Eliminar</button>
      </div>

      <div className="row gap" style={{ marginTop: 12, alignItems: 'flex-end' }}>
        <div className="field" style={{ flex: 1, minWidth: 220 }}>
          <label>Acordes (cifrado romano)</label>
          <input
            type="text"
            value={romanText}
            onChange={(e) => setRomanText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') applyChords(romanText.trim().split(/\s+/).filter(Boolean)); }}
            placeholder="ej.: I V vi IV"
          />
        </div>
        <div className="field">
          <label>Pulsos/acorde</label>
          <select value={beatsEach} onChange={(e) => { const b = Number(e.target.value); setBeatsEach(b); applyChords(romanText.trim().split(/\s+/).filter(Boolean), b); }}>
            {[1, 2, 3, 4].map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
        </div>
        <button className="btn ghost small" onClick={() => applyChords(romanText.trim().split(/\s+/).filter(Boolean))}>
          Aplicar
        </button>
        <div className="field">
          <label>Plantilla</label>
          <select
            value=""
            onChange={(e) => { const t = templates.find((x) => x.id === e.target.value); if (t) applyChords(t.romans); }}
          >
            <option value="">elegir…</option>
            {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </div>
      </div>

      {section.chords.length > 0 && (
        <p className="romans" style={{ margin: '10px 0 2px' }}>
          {section.chords.map((c) => chordSymbol(c.chord)).join('  ·  ')}
        </p>
      )}
      <p className="muted" style={{ margin: 0, fontSize: 12 }}>
        {keyToString(k)} · {sectionBeats(section)} pulsos
        {CADENCE_LABEL[cadence] ? ` · ${CADENCE_LABEL[cadence]}` : ''}
      </p>

      {/* Melodía */}
      <div className="row" style={{ marginTop: 12 }}>
        <button className="btn ghost small" onClick={() => generateMelodyForSection(Math.floor(Math.random() * 99999))}>
          {melody ? 'Regenerar melodía' : 'Generar melodía'}
        </button>
        <button className="btn ghost small" onClick={() => melodyFileRef.current?.click()}>
          Importar MIDI
        </button>
        <input
          ref={melodyFileRef}
          type="file"
          accept=".mid,.midi,audio/midi,audio/x-midi"
          style={{ display: 'none' }}
          onChange={(e) => { const f = e.target.files?.[0]; if (f) importMelodyMidi(f); e.target.value = ''; }}
        />
        {melody && (
          <>
            <button className="btn ghost small" onClick={() => generateMelodyForSection(Math.floor(Math.random() * 99999), 'arch')}>
              Variación
            </button>
            <button className="btn ghost small" onClick={() => onChange({ ...section, melodies: [] })}>
              Quitar melodía
            </button>
            <span className="muted" style={{ fontSize: 12 }}>{melody.notes.length} notas</span>
          </>
        )}
      </div>
      {melody && <div className="notation" ref={staffRef} style={{ marginTop: 10 }} />}

      {/* Batería */}
      <div style={{ marginTop: 14 }}>
        <div className="row" style={{ marginBottom: section.drums ? 10 : 0, alignItems: 'center' }}>
          <strong style={{ fontSize: 13 }}>Batería</strong>
          {!section.drums ? (
            <button className="btn ghost small" onClick={addDrums}>+ Añadir batería</button>
          ) : (
            <>
              <button className="btn small" onClick={previewDrums}>▶ Probar</button>
              <div className="field">
                <select value="" onChange={(e) => applyPreset(e.target.value)} style={{ padding: '6px 28px 6px 10px', fontSize: 13 }}>
                  <option value="">patrón…</option>
                  {DRUM_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>
              <button className="btn ghost small" onClick={clearDrums}>Vaciar</button>
              <button className="btn ghost small" onClick={removeDrums}>Quitar</button>
              <span className="muted" style={{ fontSize: 12 }}>el patrón se repite cada compás</span>
            </>
          )}
        </div>
        {section.drums && (
          <div
            className="drum-grid"
            style={{ gridTemplateColumns: `minmax(96px, auto) repeat(${drumSteps}, 1fr)` }}
          >
            {DRUM_VOICES.map((v) => (
              <Fragment key={v.id}>
                <div className="drum-label">{v.label}</div>
                {Array.from({ length: drumSteps }, (_, step) => (
                  <button
                    key={step}
                    type="button"
                    className={`drum-cell${hasDrumHit(section.drums!, v.id, step) ? ' on' : ''}${step % STEPS_PER_BEAT === 0 ? ' beat' : ''}`}
                    onClick={() => toggleHit(v.id, step)}
                    title={`${v.label} · paso ${step + 1}`}
                  />
                ))}
              </Fragment>
            ))}
          </div>
        )}
      </div>

      {/* Letra */}
      <details style={{ marginTop: 12 }}>
        <summary className="muted" style={{ cursor: 'pointer', fontSize: 13 }}>Letra</summary>
        <textarea
          value={section.lyrics ?? ''}
          onChange={(e) => onChange({ ...section, lyrics: e.target.value })}
          placeholder="Escribe la letra de esta sección…"
          rows={3}
          style={{ width: '100%', marginTop: 8, background: 'var(--panel-2)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 8, padding: 8, fontFamily: 'inherit', fontSize: 14, resize: 'vertical' }}
        />
      </details>
    </div>
  );
}
