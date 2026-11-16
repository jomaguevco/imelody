import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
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
  type SongbookEntry,
  parseChordSymbol,
  key as makeKey,
  relativeKey,
  transposeSymbol,
  chroma,
  PROGRESSION_TEMPLATES,
  PRACTICE_TEMPLATE,
  noteToString,
} from '@imelody/core';

/**
 * Progresiones para practicar (antes estaban en Explorar como si fueran canciones): cada una con su tono,
 * su ritmo y su consejo, y la práctica escuchándote (metrónomo y micro) que vive en Explorar.
 */
const PRACTICE = SONGBOOK.filter((s) => /Ejercicio/.test(s.artist));
import { progressionToMidi, downloadMidi, PROGRESSION_STYLES, type ProgressionStyle } from '@imelody/audio';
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
const STYLE_KEY = 'imelody.progressions.style';

/** Canciones de ejemplo de una progresión de estudio del cancionero (las de su plantilla). */
function practiceSongs(id: string): string[] {
  const t = PROGRESSION_TEMPLATES.find((x) => x.id === PRACTICE_TEMPLATE[id]);
  return t?.songs ?? [];
}

/** El tono escrito en el cancionero («Am», «Bb») como tonalidad. */
function entryKey(s: SongbookEntry): Key | null {
  const c = parseChordSymbol(s.key);
  if (!c) return null;
  return makeKey(c.root, /m$/.test(s.key) && !/maj/i.test(s.key) ? 'minor' : 'major');
}

/**
 * Las progresiones de estudio, en TU tonalidad (14-nov: «hay algunas que no cambian, progresión real…»: venían
 * escritas con acordes fijos). Se pasan a grados en su tono y se rehacen en el tuyo (las menores, en tu relativa
 * menor si estás en mayor, y al revés), con la ortografía correcta.
 */
function practiceIn(s: SongbookEntry, k: Key): { chords: Chord[]; key: Key } {
  const chords = songChords(s);
  const from = entryKey(s);
  if (!from) return { chords, key: k };
  const to = from.mode === k.mode ? k : relativeKey(k);
  const prog = progressionFrom(to, romansFromProgression(from, chords));
  if (prog.chords.length === chords.length) return { chords: prog.chords, key: to };
  // Algún acorde sin grado claro: se transporta por semitonos.
  const semis = (((chroma(to.tonic) - chroma(from.tonic)) % 12) + 12) % 12;
  const moved = chords.map((c) => parseChordSymbol(transposeSymbol(chordSymbol(c), semis)) ?? c);
  return { chords: moved, key: to };
}
/** El título sin el tono fijo («ii–V–I en Do» → «ii–V–I»): ahora suena en el tuyo. */
const titleWithoutKey = (t: string) => t.replace(/ en (Do|Re|Mi|Fa|Sol|La|Si)( ?(♭|♯|#|b|bemol|sostenido))?( menor| mayor)?(?=$| \(|\))/, '');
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

  const [style, setStyle] = useState<ProgressionStyle>(() => {
    const saved = storageGet(STYLE_KEY);
    return PROGRESSION_STYLES.some((x) => x.id === saved) ? (saved as ProgressionStyle) : 'pop';
  });
  const changeStyle = (st: ProgressionStyle) => {
    setStyle(st);
    storageSet(STYLE_KEY, st);
  };

  // Rasgueos y arpegio: un compás por acorde; en bloque, 2 pulsos (como antes).
  const play = (chords: Chord[]) => {
    if (!chords.length) return;
    player.stop();
    void player.playProgressionStyled(chords, tempo, style, { beatsPerChord: style === 'bloque' ? 2 : 4 });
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

  // Qué fila está sonando (para el botón ▶/■).
  const [playing, setPlaying] = useState<string | null>(null);
  useEffect(() => {
    if (!playing) return undefined;
    const id = window.setTimeout(() => setPlaying(null), playLen.current);
    return () => window.clearTimeout(id);
  }, [playing]);
  const playLen = useRef(0);
  const toggle = (id: string, chords: Chord[]) => {
    if (playing === id) {
      player.stop();
      setPlaying(null);
      return;
    }
    play(chords);
    playLen.current = chords.length * (style === 'bloque' ? 2 : 4) * (60 / tempo) * 1000 + 600;
    setPlaying(id);
  };

  const [tab, setTab] = useState<'popular' | 'all' | 'mine' | 'create'>('popular');
  const hasMine = mine.length > 0 || !!shared;
  useEffect(() => {
    if (shared?.pending) setTab('mine');
  }, [shared]);

  // Todas, ordenadas por estilo (el primero de cada plantilla) y dentro, por fama (el orden del catálogo).
  const groups = useMemo(() => {
    const m = new Map<string, Progression[]>();
    for (const p of suggestions) {
      const g = genre !== 'all' ? genre : (p.template?.genres[0] ?? 'otras');
      if (!m.has(g)) m.set(g, []);
      m.get(g)!.push(p);
    }
    const order = genres;
    return [...m.entries()].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
  }, [suggestions, genre, genres]);
  const cap = (g: string) => g.charAt(0).toUpperCase() + g.slice(1);
  const styleHint = PROGRESSION_STYLES.find((x) => x.id === style)?.hint;

  return (
    <div className="panel prog-panel">
      <div className="row prog-top">
        <h2 style={{ margin: 0 }}>Progresiones</h2>
        <span className="muted" style={{ fontSize: 13 }}>en {keyToString(musicKey)} · {tempo} BPM</span>
        <div className="spacer" />
        <label className="prog-pick">
          <span>Tocar con</span>
          <select value={kind} onChange={(e) => changeKind(e.target.value as Exclude<DiagramKind, null>)}>
            {DIAGRAM_INSTRUMENTS.map((i) => (
              <option key={i.kind} value={i.kind}>{i.label}</option>
            ))}
          </select>
        </label>
        <label className="prog-pick" title={styleHint}>
          <span>Ritmo</span>
          <select value={style} onChange={(e) => changeStyle(e.target.value as ProgressionStyle)}>
            {PROGRESSION_STYLES.map((x) => (
              <option key={x.id} value={x.id}>{x.label}</option>
            ))}
          </select>
        </label>
      </div>
      {styleHint && <p className="muted prog-stylehint">{styleHint}</p>}

      {selected && (
        <div className="card prog-howto" id="prog-howto" style={{ marginTop: 10 }}>
          <div className="row">
            <h3 style={{ margin: 0 }}>{selected.title}</h3>
            <span className="muted" style={{ fontSize: 13 }}>en {DIAGRAM_INSTRUMENTS.find((i) => i.kind === kind)?.label.toLowerCase()}</span>
            <div className="spacer" />
            <button className="btn small" onClick={() => toggle('howto', selected.chords)}>{playing === 'howto' ? '■ Parar' : '▶ Escuchar todo'}</button>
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

      <div className="seg prog-tabs" role="tablist">
        <button className={tab === 'popular' ? 'active' : ''} onClick={() => setTab('popular')}>Para practicar</button>
        <button className={tab === 'all' ? 'active' : ''} onClick={() => setTab('all')}>Todas ({suggestions.length})</button>
        {hasMine && <button className={tab === 'mine' ? 'active' : ''} onClick={() => setTab('mine')}>Las mías</button>}
        <button className={tab === 'create' ? 'active' : ''} onClick={() => setTab('create')}>Crear</button>
      </div>

      {tab === 'popular' && (
        <div className="prog-list">
          {PRACTICE.map((s) => {
            const { chords, key: inKey } = practiceIn(s, musicKey);
            const title = titleWithoutKey(s.title);
            return (
              <ProgRow
                key={s.id}
                title={title}
                tip={s.tip}
                meta={`${s.genre} · en ${keyToString(inKey)}`}
                romans={romansFromProgression(inKey, chords)}
                chords={chords}
                songs={practiceSongs(s.id)}
                songKey={inKey}
                playing={playing === s.id}
                onPlay={() => toggle(s.id, chords)}
                onHowTo={() => choose(title, chords)}
                extra={onPractice && <button className="btn small ghost" onClick={() => onPractice(s.id)} title="Con metrónomo, escuchándote por el micro">Practicar</button>}
              />
            );
          })}
        </div>
      )}

      {tab === 'all' && (
        <>
          <div className="row prog-filters">
            <label className="prog-pick">
              <span>Estilo</span>
              <select value={genre} onChange={(e) => setGenre(e.target.value)}>
                <option value="all">Todos</option>
                {genres.map((g) => (
                  <option key={g} value={g}>{cap(g)}</option>
                ))}
              </select>
            </label>
            <label className="prog-pick">
              <span>Ánimo</span>
              <select value={mood} onChange={(e) => setMood(e.target.value as Mood | 'all')}>
                <option value="all">Todos</option>
                {MOODS.map((m) => (
                  <option key={m.id} value={m.id}>{m.label}</option>
                ))}
              </select>
            </label>
          </div>
          {groups.map(([g, list]) => (
            <div key={g}>
              <h4 className="prog-group">{cap(g)}</h4>
              <div className="prog-list">
                {list.map((p) => {
                  const id = `t-${p.template?.id ?? ''}`;
                  const name = p.template?.name ?? 'Progresión';
                  const cad = CADENCE_LABEL[detectCadence(p)];
                  return (
                    <ProgRow
                      key={id}
                      title={name}
                      tip={[p.template?.description, cad].filter(Boolean).join(' · ')}
                      meta={p.key.mode !== musicKey.mode ? `en ${keyToString(p.key)}` : ''}
                      romans={romansFromProgression(p.key, p.chords)}
                      chords={p.chords}
                      songs={p.template?.songs ?? []}
                      songKey={p.key}
                      playing={playing === id}
                      onPlay={() => toggle(id, p.chords)}
                      onHowTo={() => choose(name, p.chords)}
                      extra={<button className="btn small ghost" onClick={() => exportMidi(p, p.template?.id ?? 'progresion')} title="Exportar MIDI">MIDI</button>}
                    />
                  );
                })}
              </div>
            </div>
          ))}
          {suggestions.length === 0 && <p className="muted">No hay progresiones con ese estilo y ese ánimo.</p>}
        </>
      )}

      {tab === 'mine' && hasMine && (
        <div className="prog-list">
          {mine.length > 0 && (
            <ProgRow title="Tu progresión (de Escuchar)" romans={romansFromProgression(musicKey, mine)} chords={mine} songs={[]} songKey={musicKey} playing={playing === 'mine'} onPlay={() => toggle('mine', mine)} onHowTo={() => choose('Tu progresión', mine)} />
          )}
          {shared && (
            <ProgRow title={shared.title} romans={romansFromProgression(musicKey, shared.chords)} chords={shared.chords} songs={[]} songKey={musicKey} playing={playing === 'shared'} onPlay={() => toggle('shared', shared.chords)} onHowTo={() => choose(shared.title, shared.chords)} />
          )}
        </div>
      )}

      {tab === 'create' && (
        <>
          <MidiProgression
            musicKey={musicKey}
            onPlay={play}
            onStop={() => player.stop()}
            onHowTo={(chords) => choose('Tu progresión del teclado', chords)}
            onExport={(chords) => exportMidi({ key: musicKey, chords, romans: romansFromProgression(musicKey, chords) }, 'progresion-teclado')}
          />
          <div className="card" style={{ marginTop: 14 }}>
            <h3 style={{ marginTop: 0 }}>Escribir con grados</h3>
            <p className="muted">Números romanos, por ejemplo <code>ii7 V7 Imaj7</code> o <code>i bVII bVI V</code>.</p>
            <div className="row">
              <input type="text" value={custom} onChange={(e) => setCustom(e.target.value)} style={{ flex: 1, minWidth: 220 }} />
              <button className="btn" onClick={() => toggle('custom', customProgression.chords)}>{playing === 'custom' ? '■ Parar' : '▶ Tocar'}</button>
              <button className="btn ghost" onClick={() => choose('Progresión personalizada', customProgression.chords)} disabled={!customProgression.chords.length}>Cómo tocarla</button>
              <button className="btn ghost" onClick={() => exportMidi(customProgression, 'progresion-custom')} disabled={!customProgression.chords.length}>MIDI</button>
            </div>
            <p className="romans" style={{ marginTop: 10 }}>{customProgression.chords.map(chordSymbol).join('  ·  ') || '—'}</p>
          </div>
        </>
      )}
    </div>
  );
}

/** Abre la canción en YouTube (en el navegador del sistema) para escucharla. */
function openSong(song: string) {
  window.open(`https://www.youtube.com/results?search_query=${encodeURIComponent(song.replace(/\s*\(.*?\)\s*/g, ' '))}`, '_blank');
}

interface SongEx {
  title: string;
  /** Tono en que suena grabada (en el modo de la progresión); null en los ejemplos generales. */
  key: Key | null;
  here: boolean;
  /** Semitonos hasta tu tono (para ordenar). */
  dist: number;
}

/**
 * Las canciones de la progresión vistas desde un tono (15-nov: «cuando cambio de tonalidad también debería cambiar
 * la canción»): primero las que suenan en ese tono, luego las de tonos más cercanos y al final los ejemplos generales.
 */
function songsIn(songs: string[], k: Key): SongEx[] {
  return songs
    .map((raw): SongEx => {
      const m = / @([A-G][b#]?)(m?)$/.exec(raw);
      const c = m ? parseChordSymbol(m[1]!) : null;
      if (!m || !c) return { title: raw, key: null, here: false, dist: 99 };
      const sk = makeKey(c.root, m[2] ? 'minor' : 'major');
      const d = (((chroma(sk.tonic) - chroma(k.tonic)) % 12) + 12) % 12;
      return { title: raw.slice(0, m.index), key: sk, here: d === 0 && sk.mode === k.mode, dist: Math.min(d, 12 - d) };
    })
    .sort((a, b) => a.dist - b.dist);
}

function SongList({ songs, k }: { songs: string[]; k: Key }) {
  const list = songsIn(songs, k);
  const keyed = list.filter((x) => x.key);
  const none = keyed.length > 0 && !keyed.some((x) => x.here);
  return (
    <div className="prog-songs">
      {none && <span className="muted prog-song-note">Ninguna conocida en {keyToString(k)}; en otros tonos:</span>}
      {list.map((x) =>
        x.key ? (
          <button
            key={x.title}
            className={`prog-song${x.here ? ' here' : ''}`}
            onClick={() => openSong(x.title)}
            title={x.here ? `Suena en ${keyToString(x.key)}, tu tono: tócala encima. Clic: escucharla en YouTube` : `Suena en ${keyToString(x.key)}. Clic: escucharla en YouTube`}
          >
            ♪ {x.title}
            <span className="prog-song-key">{x.here ? 'en tu tono' : `${noteToString(x.key.tonic)}${x.key.mode === 'minor' ? 'm' : ''}`}</span>
          </button>
        ) : (
          <span key={x.title} className="prog-song plain">{x.title}</span>
        ),
      )}
    </div>
  );
}

/** Una progresión en una fila: ▶, nombre, acordes, grados y canciones de ejemplo. */
function ProgRow({
  title,
  tip,
  meta,
  romans,
  chords,
  songs,
  songKey,
  playing,
  onPlay,
  onHowTo,
  extra,
}: {
  title: string;
  tip?: string;
  meta?: string;
  romans: string[];
  chords: Chord[];
  songs: string[];
  /** El tono en que suena la progresión aquí: primero las canciones que suenan en él. */
  songKey: Key;
  playing: boolean;
  onPlay: () => void;
  onHowTo: () => void;
  extra?: ReactNode;
}) {
  return (
    <div className={`prog-row${playing ? ' playing' : ''}`}>
      <button className="prog-play" onClick={onPlay} aria-label={playing ? 'Parar' : `Escuchar ${title}`} title={playing ? 'Parar' : 'Escuchar'}>
        {playing ? '■' : '▶'}
      </button>
      <div className="prog-body">
        <div className="prog-line">
          <strong title={tip || undefined}>{title}</strong>
          {meta && <span className="muted prog-meta">{meta}</span>}
        </div>
        <div className="prog-line">
          <span className="prog-chords">{chords.map(chordSymbol).join('  ')}</span>
          <span className="muted prog-romans">{romans.join(' – ')}</span>
        </div>
        {songs.length > 0 && <SongList songs={songs} k={songKey} />}
      </div>
      <div className="prog-actions">
        <button className="btn small ghost" onClick={onHowTo}>Cómo tocarla</button>
        {extra}
      </div>
    </div>
  );
}
