import { useEffect, useMemo, useState } from 'react';
import {
  type Chord,
  type Key,
  type Mood,
  type Progression,
  suggestProgressions,
  progressionFrom,
  detectCadence,
  chordLabel,
  chordSymbol,
  romansFromProgression,
  progressionGenres,
  keyToString,
  SONGBOOK,
  songChords,
} from '@imelody/core';

/**
 * Progresiones para practicar (antes estaban en Explorar como si fueran canciones): cada una con su tono,
 * su ritmo y su consejo, y la práctica escuchándote (metrónomo y micro) que vive en Explorar.
 */
const PRACTICE = SONGBOOK.filter((s) => /Ejercicio/.test(s.artist));
import { progressionToMidi, downloadMidi } from '@imelody/audio';
import { usePlayer } from '../usePlayer';
import { DIAGRAM_INSTRUMENTS, type DiagramKind, InstrumentChord } from './InstrumentChord';
import { MidiProgression } from './MidiProgression';

const MOODS: { id: Mood; label: string }[] = [
  { id: 'happy', label: 'Alegre' },
  { id: 'sad', label: 'Triste' },
  { id: 'epic', label: 'Épico' },
  { id: 'tense', label: 'Tenso' },
  { id: 'dreamy', label: 'Soñador' },
  { id: 'nostalgic', label: 'Nostálgico' },
  { id: 'dark', label: 'Oscuro' },
  { id: 'jazzy', label: 'Jazz' },
];

const CADENCE_LABEL: Record<string, string> = {
  authentic: 'Cadencia auténtica (V–I)',
  plagal: 'Cadencia plagal (IV–I)',
  half: 'Semicadencia (→V)',
  deceptive: 'Cadencia rota',
  none: '',
};

const INSTRUMENT_KEY = 'imelody.progressions.instrument';
/** Progresión que otras pestañas (Escuchar, Partituras, Vídeos) mandan a esta para tocarla. */
export const SHARED_PROGRESSION_KEY = 'imelody.progressions.shared';
const LISTEN_SESSION_KEY = 'imelody.listen.session';

/** Notas de cómo tocar cada instrumento que no se ven en el diagrama. */
const INSTRUMENT_TIPS: Record<Exclude<DiagramKind, null>, string> = {
  guitar: 'Rasguea de la cuerda marcada hacia la aguda; las cuerdas marcadas con una cruz no se tocan.',
  ukelele: 'La 4.ª cuerda (Sol) es aguda: el acorde suena "abierto" aunque la toques.',
  bass: 'En el bajo se toca sobre todo la fundamental (la marcada en lila): prueba fundamental + quinta, o un arpegio.',
  charango: 'Cada orden son dos cuerdas: pisa las dos a la vez. Rasguea suave y rápido.',
  violin: 'Toca las notas marcadas como arpegio o en dobles cuerdas (dos cuerdas vecinas a la vez).',
  piano: 'Mano derecha: las teclas marcadas. Mano izquierda: la fundamental (en lila) una o dos octavas más abajo.',
};

function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function storageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* sin almacenamiento */
  }
}

/** La progresión que guardaste escuchando tu instrumento. */
function listenedChords(): Chord[] {
  try {
    const saved = JSON.parse(storageGet(LISTEN_SESSION_KEY) ?? '{}') as { chords?: { chord: Chord }[] };
    return (saved.chords ?? []).map((c) => c.chord);
  } catch {
    return [];
  }
}

/** La que mandó otra pestaña (desglose de una partitura o de un vídeo). */
function sharedProgression(): { title: string; chords: Chord[]; pending?: boolean } | null {
  try {
    const saved = JSON.parse(storageGet(SHARED_PROGRESSION_KEY) ?? 'null') as { title: string; chords: Chord[]; pending?: boolean } | null;
    return saved && Array.isArray(saved.chords) && saved.chords.length ? saved : null;
  } catch {
    return null;
  }
}

interface Selected {
  title: string;
  chords: Chord[];
}

export function ProgressionPanel({
  musicKey,
  tempo,
  active = true,
  onPractice,
}: {
  musicKey: Key;
  tempo: number;
  active?: boolean;
  /** Practicar una progresión escuchándote (abre su práctica en Explorar). */
  onPractice?: (songId: string) => void;
}) {
  const player = usePlayer();
  const [mood, setMood] = useState<Mood | 'all'>('all');
  const [genre, setGenre] = useState<string>('all');
  const genres = useMemo(() => progressionGenres(), []);
  const [custom, setCustom] = useState('I V vi IV');
  const [kind, setKind] = useState<Exclude<DiagramKind, null>>(() => {
    const saved = storageGet(INSTRUMENT_KEY);
    return DIAGRAM_INSTRUMENTS.some((i) => i.kind === saved) ? (saved as Exclude<DiagramKind, null>) : 'guitar';
  });
  const [selected, setSelected] = useState<Selected | null>(null);
  const [mine, setMine] = useState<Chord[]>(listenedChords);
  const [shared, setShared] = useState(sharedProgression);

  // Al volver a la pestaña se recoge lo último que guardaste escuchando o lo que mandó otra pestaña.
  useEffect(() => {
    if (!active) return;
    setMine(listenedChords());
    const s = sharedProgression();
    setShared(s);
    // Solo se abre sola si acaba de llegar de otra pestaña; luego queda como tarjeta, sin reabrirse.
    if (s?.pending) {
      setSelected(s);
      try {
        localStorage.setItem(SHARED_PROGRESSION_KEY, JSON.stringify({ ...s, pending: false }));
      } catch {
        /* sin almacenamiento */
      }
    }
  }, [active]);

  const suggestions = useMemo(
    () => suggestProgressions(musicKey, { ...(mood === 'all' ? {} : { mood }), ...(genre === 'all' ? {} : { genre }) }),
    [musicKey, mood, genre],
  );

  const customProgression = useMemo(
    () => progressionFrom(musicKey, custom.trim().split(/\s+/).filter(Boolean)),
    [musicKey, custom],
  );

  const secondsPerChord = (60 / tempo) * 2; // 2 pulsos por acorde

  const play = (chords: Chord[]) => {
    if (!chords.length) return;
    player.stop();
    player.playProgression({ key: musicKey, chords, romans: romansFromProgression(musicKey, chords) }, secondsPerChord);
  };
  const hear = (c: Chord) => {
    player.stop();
    void player.playChord(c, 1.2);
  };
  const exportMidi = (p: Progression, name: string) => downloadMidi(progressionToMidi(p, tempo, 2), name);
  const changeKind = (k: Exclude<DiagramKind, null>) => {
    setKind(k);
    storageSet(INSTRUMENT_KEY, k);
  };
  const choose = (title: string, chords: Chord[]) => {
    setSelected({ title, chords });
    requestAnimationFrame(() => document.getElementById('prog-howto')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  return (
    <div className="panel">
      <h2>Progresiones</h2>
      <p className="hint">
        Elige una progresión y el instrumento: verás cómo tocar cada acorde. Las sugerencias son de tu tonalidad; también
        aparecen la que guardaste escuchando y las que saques de una partitura o un vídeo.
      </p>

      <div className="row prog-instruments" role="group" aria-label="Instrumento">
        <span className="muted" style={{ fontSize: 13 }}>Tocar con:</span>
        {DIAGRAM_INSTRUMENTS.map((i) => (
          <button key={i.kind} className={`btn small ${kind === i.kind ? '' : 'ghost'}`} onClick={() => changeKind(i.kind)}>
            {i.label}
          </button>
        ))}
      </div>

      {selected && (
        <div className="card prog-howto" id="prog-howto" style={{ marginTop: 14 }}>
          <div className="row">
            <h3 style={{ margin: 0 }}>{selected.title}</h3>
            <span className="muted" style={{ fontSize: 13 }}>en {DIAGRAM_INSTRUMENTS.find((i) => i.kind === kind)?.label.toLowerCase()}</span>
            <div className="spacer" />
            <button className="btn small" onClick={() => play(selected.chords)}>Escuchar todo</button>
            <button className="icon-btn" onClick={() => setSelected(null)} aria-label="Cerrar" title="Cerrar">
              <svg width="12" height="12" viewBox="0 0 10 10" aria-hidden="true"><path d="M1 1l8 8M9 1L1 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
            </button>
          </div>
          <p className="muted" style={{ fontSize: 13, margin: '8px 0 0' }}>{INSTRUMENT_TIPS[kind]}</p>
          <div className="prog-shapes">
            {selected.chords.map((c, i) => (
              <div className="prog-shape" key={`${i}-${chordSymbol(c)}`}>
                <div className="row" style={{ justifyContent: 'space-between', gap: 6 }}>
                  <strong>{chordSymbol(c)}</strong>
                  <span className="muted" style={{ fontSize: 12 }}>{romansFromProgression(musicKey, [c])[0]}</span>
                </div>
                <span className="muted" style={{ fontSize: 11 }}>{chordLabel(c)}</span>
                <InstrumentChord chord={c} kind={kind} compact />
                <button className="btn ghost small" onClick={() => hear(c)} aria-label={`Escuchar ${chordSymbol(c)}`}>Escuchar</button>
              </div>
            ))}
          </div>
        </div>
      )}

      <MidiProgression
        musicKey={musicKey}
        onPlay={play}
        onStop={() => player.stop()}
        onHowTo={(chords) => choose('Tu progresión del teclado', chords)}
        onExport={(chords) => exportMidi({ key: musicKey, chords, romans: romansFromProgression(musicKey, chords) }, 'progresion-teclado')}
      />

      {(mine.length > 0 || shared) && (
        <div className="grid cols-2" style={{ marginTop: 14 }}>
          {mine.length > 0 && (
            <SimpleCard title="Tu progresión (de Escuchar)" chords={mine} onPlay={() => play(mine)} onHowTo={() => choose('Tu progresión', mine)} />
          )}
          {shared && (
            <SimpleCard title={shared.title} chords={shared.chords} onPlay={() => play(shared.chords)} onHowTo={() => choose(shared.title, shared.chords)} />
          )}
        </div>
      )}

      <h3 style={{ margin: '18px 0 0' }}>Para practicar</h3>
      <p className="muted" style={{ fontSize: 13, margin: '4px 0 0' }}>
        Progresiones de estudio con su tono y su ritmo. «Practicar escuchándote» las pone con metrónomo y te escucha por el micro.
      </p>
      <div className="grid cols-2" style={{ marginTop: 8 }}>
        {PRACTICE.map((s) => {
          const chords = songChords(s);
          const symbols = [...new Set(chords.map(chordSymbol))];
          return (
            <div className="card prog-practice" key={s.id}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <strong>{s.title}</strong>
                <span className="muted" style={{ fontSize: 12 }}>{s.genre} · {s.key} · {s.tempo} BPM</span>
              </div>
              <div className="chips" style={{ marginTop: 6 }}>
                {symbols.map((c) => (
                  <span className="chip" key={c}>{c}</span>
                ))}
              </div>
              {s.tip && <p className="muted" style={{ fontSize: 13, margin: '6px 0 0' }}>{s.tip}</p>}
              <div className="row" style={{ marginTop: 8 }}>
                <button className="btn small ghost" onClick={() => play(chords)}>Escuchar</button>
                <button className="btn small ghost" onClick={() => choose(s.title, chords)}>Cómo tocarla</button>
                {onPractice && <button className="btn small" onClick={() => onPractice(s.id)}>Practicar escuchándote</button>}
              </div>
            </div>
          );
        })}
      </div>

      <h3 style={{ margin: '18px 0 0' }}>Sugerencias</h3>
      <p className="muted" style={{ fontSize: 13, margin: '4px 0 0' }}>
        {suggestions.length} progresiones en tu tono; las del otro modo, en su relativa ({musicKey.mode === 'major' ? 'menor' : 'mayor'}).
      </p>
      <div className="chips">
        <div className="chip" onClick={() => setGenre('all')} style={{ borderColor: genre === 'all' ? 'var(--accent)' : undefined }}>
          Todos los estilos
        </div>
        {genres.map((g) => (
          <div key={g} className="chip" style={{ borderColor: genre === g ? 'var(--accent)' : undefined }} onClick={() => setGenre(g)}>
            {g.charAt(0).toUpperCase() + g.slice(1)}
          </div>
        ))}
      </div>
      <div className="chips">
        <div className="chip" onClick={() => setMood('all')} style={{ borderColor: mood === 'all' ? 'var(--accent)' : undefined }}>
          Todas
        </div>
        {MOODS.map((m) => (
          <div
            key={m.id}
            className="chip"
            style={{ borderColor: mood === m.id ? 'var(--accent)' : undefined }}
            onClick={() => setMood(m.id)}
          >
            {m.label}
          </div>
        ))}
      </div>

      <div className="grid cols-2" style={{ marginTop: 8 }}>
        {suggestions.map((p, i) => (
          <ProgressionCard
            key={i}
            title={`${p.template?.name ?? 'Progresión'}${p.key.mode !== musicKey.mode ? ` · en ${keyToString(p.key)}` : ''}`}
            progression={p}
            cadence={detectCadence(p)}
            onPlay={() => play(p.chords)}
            onExport={() => exportMidi(p, p.template?.id ?? 'progresion')}
            onHowTo={() => choose(p.template?.name ?? 'Progresión', p.chords)}
          />
        ))}
        {suggestions.length === 0 && (
          <p className="muted">No hay plantillas para ese filtro en modo {musicKey.mode}.</p>
        )}
      </div>

      <div className="card" style={{ marginTop: 18 }}>
        <h3 style={{ marginTop: 0 }}>Progresión personalizada</h3>
        <p className="muted">Escribe los grados en números romanos (ej.: <code>ii7 V7 Imaj7</code>, <code>i bVII bVI V</code>).</p>
        <div className="row">
          <input type="text" value={custom} onChange={(e) => setCustom(e.target.value)} style={{ flex: 1, minWidth: 220 }} />
          <button className="btn" onClick={() => play(customProgression.chords)}>Tocar</button>
          <button className="btn ghost" onClick={() => choose('Progresión personalizada', customProgression.chords)} disabled={!customProgression.chords.length}>
            Cómo tocarla
          </button>
          <button className="btn ghost" onClick={() => exportMidi(customProgression, 'progresion-custom')} disabled={!customProgression.chords.length}>Exportar MIDI</button>
        </div>
        <p className="romans" style={{ marginTop: 10 }}>
          {customProgression.chords.map(chordSymbol).join('  ·  ') || '—'}
        </p>
      </div>
    </div>
  );
}

function SimpleCard({ title, chords, onPlay, onHowTo }: { title: string; chords: Chord[]; onPlay: () => void; onHowTo: () => void }) {
  return (
    <div className="card">
      <div className="row">
        <strong>{title}</strong>
        <div className="spacer" />
        <button className="btn small" onClick={onPlay}>Escuchar</button>
        <button className="btn ghost small" onClick={onHowTo}>Cómo tocarla</button>
      </div>
      <p className="romans" style={{ margin: '10px 0 0' }}>{chords.map(chordSymbol).join('  ·  ')}</p>
    </div>
  );
}

function ProgressionCard({
  title,
  progression,
  cadence,
  onPlay,
  onExport,
  onHowTo,
}: {
  title: string;
  progression: Progression;
  cadence: string;
  onPlay: () => void;
  onExport: () => void;
  onHowTo: () => void;
}) {
  return (
    <div className="card">
      <div className="row">
        <strong>{title}</strong>
        <div className="spacer" />
        <button className="btn small" onClick={onPlay}>Escuchar</button>
        <button className="btn ghost small" onClick={onHowTo}>Cómo tocarla</button>
        <button className="btn ghost small" onClick={onExport}>Exportar MIDI</button>
      </div>
      <p className="romans" style={{ margin: '10px 0 4px' }}>
        {romansFromProgression(progression.key, progression.chords).join('  –  ')}
      </p>
      <p className="muted" style={{ margin: 0 }}>
        {progression.chords.map(chordSymbol).join('  ·  ')}
      </p>
      {CADENCE_LABEL[cadence] && (
        <p className="muted" style={{ marginTop: 8, fontSize: 12 }}>{CADENCE_LABEL[cadence]}</p>
      )}
    </div>
  );
}
