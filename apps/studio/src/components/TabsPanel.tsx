import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type FrameAnalysis,
  type ListenInstrument,
  type Melody,
  type PracticeStep,
  type TabColumn,
  type TabEvent,
  type Tuning,
  SONGBOOK,
  ScoreFollower,
  bestOctaveShift,
  fingerTab,
  fromMidi,
  noteToString,
  parseTabText,
  songMelody,
  tabExercises,
  tabToText,
  tuningById,
} from '@imelody/core';
import { desktop, type ScoreMeta } from '../desktop';
import { usePlayer, stopAllPlayback } from '../usePlayer';
import { useInstrumentInput } from '../useInstrumentInput';
import { loadLibraryScore, scoreEvents } from '../scoreLoader';
import { TabControls, TabView } from './TabView';

/** Lo que otras pestañas mandan para ver como tablatura. */
export const TAB_REQUEST_KEY = 'imelody.tabs.request';
export interface TabRequest {
  title: string;
  events: TabEvent[];
  beats: number;
  tempo: number;
  tuningId?: string;
  capo?: number;
  /** De dónde viene: «Volver» lleva allí (al vídeo, a la canción o a la partitura), no a la biblioteca. */
  returnTo?: TabReturn;
  /** Si vuelve a Explorar: la canción que estaba abierta (y si a ella se llegó desde un vídeo). */
  returnSongId?: string;
  returnChain?: 'videos' | 'progressions';
}

export type TabReturn = 'videos' | 'explore' | 'sheets';
const RETURN_LABEL: Record<TabReturn, string> = { videos: '← Volver al vídeo', explore: '← Volver a la canción', sheets: '← Volver a la partitura' };

const TUNING_KEY = 'imelody.tabs.tuning';
const SAVED_KEY = 'imelody.tabs.saved';

/** Una tablatura abierta: de dónde viene y, si la trae, su digitación exacta. */
interface Source {
  id: string;
  title: string;
  subtitle?: string;
  events: TabEvent[];
  beats: number;
  tempo: number;
  tip?: string;
  fixed?: TabColumn[];
  fixedTuning?: string;
}

export interface SavedTab {
  id: string;
  title: string;
  events: TabEvent[];
  beats: number;
  tempo: number;
  tuningId: string;
  capo: number;
  saved: string;
  /** Digitación exacta (si la corregiste a mano en el editor). */
  fixed?: TabColumn[];
}

type Family = Tuning['instrument'];
const FAMILIES: { id: Family; label: string; tuning: string }[] = [
  { id: 'guitar', label: 'Guitarra', tuning: 'guitar' },
  { id: 'bass', label: 'Bajo', tuning: 'bass' },
  { id: 'ukulele', label: 'Ukelele', tuning: 'ukulele' },
  { id: 'charango', label: 'Charango', tuning: 'charango' },
  { id: 'violin', label: 'Violín', tuning: 'violin' },
  { id: 'mandolin', label: 'Mandolina', tuning: 'mandolin' },
];

/** Instrumento que escucha la práctica según la afinación. */
const listenFor = (t: Tuning): ListenInstrument =>
  t.instrument === 'bass' ? 'bass' : t.instrument === 'ukulele' ? 'ukulele' : t.instrument === 'charango' ? 'charango' : t.instrument === 'violin' || t.instrument === 'mandolin' ? 'violin' : 'acoustic';

const EXAMPLE = `e|-------0-------|-------0-------|-------0-------|-------0-------|
B|-----1---1-----|-----1---1-----|-----0---0-----|-----3---3-----|
G|---2-------2---|---0-------0---|---0-------0---|---2-------2---|
D|-2-------------|---------------|---------------|---------------|
A|0--------------|-3-------------|---------------|---------------|
E|---------------|---------------|-3-------------|-1-------------|`;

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
const loadSaved = (): SavedTab[] => {
  try {
    const list = JSON.parse(storageGet(SAVED_KEY) ?? '[]') as SavedTab[];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
};

/** Añade una tablatura a «Mis tablaturas» desde otra sección (las descargadas). */
export function addSavedTab(tab: Omit<SavedTab, 'id' | 'saved'>): SavedTab {
  const entry: SavedTab = { ...tab, id: `mia-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, saved: new Date().toISOString() };
  storageSet(SAVED_KEY, JSON.stringify([entry, ...loadSaved()]));
  return entry;
}


/**
 * Sigue lo que suena: llama a `onBeat` en cada fotograma con la negra que suena, hasta que la
 * secuencia termina o se para (entonces con -1). Devuelve cómo dejar de seguir.
 */
function followSequence(player: { sequencePosition: number | null }, bpm: number, onBeat: (beat: number) => void): () => void {
  let raf = 0;
  let started = false;
  let waited = 0;
  const frame = () => {
    const t = player.sequencePosition;
    if (t === null) {
      // Aún no ha empezado (unos fotogramas) o ya terminó.
      if (started || ++waited > 180) {
        onBeat(-1);
        return;
      }
    } else {
      started = true;
      onBeat((t * bpm) / 60);
    }
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
  return () => cancelAnimationFrame(raf);
}

export function TabsPanel({ active, tempo: appTempo, onReturn }: { active: boolean; tempo: number; onReturn?: (to: TabReturn, songId?: string, chain?: 'videos' | 'progressions') => void }) {
  const [returnTo, setReturnTo] = useState<{ to: TabReturn; songId?: string; chain?: 'videos' | 'progressions' } | null>(null);
  const player = usePlayer();
  const scores = desktop()?.scores;
  const [source, setSource] = useState<Source | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [library, setLibrary] = useState<ScoreMeta[]>([]);
  const [saved, setSaved] = useState<SavedTab[]>(loadSaved);
  const [query, setQuery] = useState('');
  const [tuningId, setTuningId] = useState(() => storageGet(TUNING_KEY) ?? 'guitar');
  const [capo, setCapo] = useState(0);
  const [transpose, setTranspose] = useState(0);
  const [practicing, setPracticing] = useState(false);
  const [cursor, setCursor] = useState(-1);
  const [status, setStatus] = useState<'waiting' | 'correct' | 'wrong' | 'done'>('waiting');
  const [heard, setHeard] = useState<number[]>([]);
  const followerRef = useRef<ScoreFollower | null>(null);
  const tuning = tuningById(tuningId);
  const family = tuning.instrument;

  useEffect(() => storageSet(TUNING_KEY, tuningId), [tuningId]);
  useEffect(() => storageSet(SAVED_KEY, JSON.stringify(saved)), [saved]);

  /* ---------- Navegación: la biblioteca o una tablatura abierta ---------- */
  const listScroll = useRef(0);
  const mainEl = () => document.querySelector('main.workspace-main') as HTMLElement | null;
  /** Cuenta cada tablatura que se abre: guardar o editar la misma no cuenta como abrir otra. */
  const [openKey, setOpenKey] = useState(0);
  const openSource = (s: Source, opts: { tuningId?: string; capo?: number; transpose?: number } = {}) => {
    if (!source) listScroll.current = mainEl()?.scrollTop ?? 0;
    setOpenKey((k) => k + 1);
    setSource(s);
    if (opts.tuningId) setTuningId(opts.tuningId);
    setCapo(opts.capo ?? 0);
    setTranspose(opts.transpose ?? 0);
    setError(null);
    requestAnimationFrame(() => mainEl()?.scrollTo({ top: 0 }));
  };
  const back = useCallback(() => {
    stopAllPlayback();
    setSource(null);
    setReturnTo(null);
    requestAnimationFrame(() => mainEl()?.scrollTo({ top: listScroll.current }));
  }, []);
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      if (ev.key === 'Escape' && source && !(target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) back();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [source, back]);

  // Al entrar: lo que manden otras pestañas y la lista de partituras.
  useEffect(() => {
    if (!active) return;
    try {
      const raw = localStorage.getItem(TAB_REQUEST_KEY);
      if (raw) {
        // Se quita antes de leerla: una petición estropeada no debe repetirse en cada visita.
        localStorage.removeItem(TAB_REQUEST_KEY);
        const req = JSON.parse(raw) as TabRequest;
        setReturnTo(req.returnTo ? { to: req.returnTo, songId: req.returnSongId, chain: req.returnChain } : null);
        const t = tuningById(req.tuningId ?? tuningId);
        openSource(
          { id: `req-${Date.now()}`, title: req.title, events: req.events, beats: req.beats, tempo: req.tempo },
          { tuningId: t.id, capo: req.capo ?? 0, transpose: bestOctaveShift(req.events, t, { capo: req.capo ?? 0 }) },
        );
      }
    } catch {
      /* petición corrupta */
    }
    if (scores) void scores.list().then((l) => setLibrary(l.filter((m) => m.status === 'ready')));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, scores]);

  /* ---------- Biblioteca de tablaturas ---------- */
  const exercises = useMemo(() => tabExercises(), []);
  const melodies = useMemo(() => SONGBOOK.filter((s) => s.melody), []);
  const q = query.trim().toLowerCase();
  const match = (title: string) => !q || title.toLowerCase().includes(q);
  const familyExercises = exercises.filter((e) => e.instrument === family && match(e.title));
  // La mandolina comparte afinación con el violín: sus ejercicios valen.
  const shownExercises = familyExercises.length || family !== 'mandolin' ? familyExercises : exercises.filter((e) => e.instrument === 'violin' && match(e.title));
  const categories = [...new Set(shownExercises.map((e) => e.category))];

  const openExercise = (id: string) => {
    const e = exercises.find((x) => x.id === id);
    if (!e) return;
    openSource({ id: e.id, title: e.title, subtitle: e.category, events: e.events, beats: e.beats, tempo: e.tempo, tip: e.tip, fixed: e.fixed, fixedTuning: e.tuningId }, { tuningId: family === e.instrument ? e.tuningId : tuningId });
  };
  const openMelody = (id: string) => {
    const s = melodies.find((x) => x.id === id);
    if (!s) return;
    const events = songMelody(s).map((n) => ({ start: n.start, duration: n.duration, midis: [n.midi] }));
    openSource({ id: s.id, title: s.title, subtitle: s.artist, events, beats: s.beats, tempo: s.tempo, tip: s.tip }, { transpose: bestOctaveShift(events, tuning) });
  };
  const openScore = async (meta: ScoreMeta, part = 0) => {
    try {
      const loaded = await loadLibraryScore(meta);
      const events = scoreEvents(loaded.score, part);
      const [beats] = loaded.breakdown.timeSignature.split('/').map(Number);
      openSource(
        { id: `score-${meta.id}-${part}`, title: loaded.breakdown.title || meta.title, subtitle: loaded.score.parts[part]?.name, events, beats: beats || 4, tempo: loaded.breakdown.tempo },
        { transpose: bestOctaveShift(events, tuning) },
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const openSaved = (id: string) => {
    const s = saved.find((x) => x.id === id);
    if (s) openSource({ id: s.id, title: s.title, subtitle: s.fixed ? 'Guardada (corregida a mano)' : 'Guardada', events: s.events, beats: s.beats, tempo: s.tempo, fixed: s.fixed, fixedTuning: s.fixed ? s.tuningId : undefined }, { tuningId: s.tuningId, capo: s.capo });
  };
  const fromText = (value: string) => {
    try {
      const parsed = parseTabText(value, tuning);
      openSource(
        { id: `text-${Date.now()}`, title: 'Tablatura pegada', events: parsed.columns.map(({ start, duration, midis }) => ({ start, duration, midis })), beats: 4, tempo: 80, fixed: parsed.columns, fixedTuning: parsed.tuning.id },
        { tuningId: parsed.tuning.id },
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  /* ---------- La tablatura abierta ---------- */
  const columns = useMemo(() => {
    if (!source) return [];
    // La digitación exacta solo vale tal cual: misma afinación, sin cejilla ni transporte.
    if (source.fixed && source.fixedTuning === tuningId && capo === 0 && transpose === 0) return source.fixed;
    const events = source.events.map((e) => ({ ...e, midis: e.midis.map((m) => m + transpose) }));
    return fingerTab(events, tuning, { capo });
  }, [source, tuning, tuningId, capo, transpose]);

  const asText = useMemo(
    () => (columns.length ? tabToText(columns, tuning, { beatsPerMeasure: source?.beats ?? 4, capo, title: source?.title }) : ''),
    [columns, tuning, capo, source],
  );

  const steps: PracticeStep[] = useMemo(
    () =>
      columns
        .filter((c) => c.positions.length)
        .map((c, index) => ({ index, start: c.start, measure: Math.floor(c.start / (source?.beats ?? 4)), label: String(Math.floor(c.start / (source?.beats ?? 4)) + 1), midis: c.positions.map((p) => p.midi).sort((a, b) => a - b) })),
    [columns, source],
  );
  const stepColumn = useMemo(() => columns.map((c, i) => (c.positions.length ? i : -1)).filter((i) => i >= 0), [columns]);

  const onAnalysis = useCallback(
    (analysis: FrameAnalysis, frame: { timeMs: number }) => {
      const f = followerRef.current;
      if (!f) return;
      const st = f.update(analysis, frame.timeMs);
      if (st.advanced || st.status !== 'waiting') {
        setStatus(st.status);
        setHeard(st.heard);
      }
      if (st.advanced) setCursor(stepColumn[st.index] ?? columns.length);
    },
    [stepColumn, columns.length],
  );
  const input = useInstrumentInput(listenFor(tuning), onAnalysis);

  const startPractice = async (fromColumn = 0) => {
    const fromStep = Math.max(0, stepColumn.findIndex((c) => c >= fromColumn));
    followerRef.current = new ScoreFollower(steps, { instrument: listenFor(tuning) });
    followerRef.current.goTo(fromStep);
    setCursor(stepColumn[fromStep] ?? 0);
    setStatus('waiting');
    setPracticing(true);
    if (!input.listening) await input.start();
  };
  const stopPractice = () => {
    input.stop();
    setPracticing(false);
  };
  // Abrir otra tablatura o cambiar afinación, cejilla o tono reinicia la práctica (guardar o corregir
  // una nota, no).
  useEffect(() => {
    followerRef.current = null;
    setPracticing(false);
    setCursor(-1);
    input.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openKey, tuningId, capo, transpose]);

  // Columna que suena al escucharla: el cursor avanza a la par del sonido.
  const [playCol, setPlayCol] = useState(-1);
  const stopFollow = useRef<() => void>(() => {});
  useEffect(() => () => stopFollow.current(), []);
  const play = async () => {
    if (!columns.length || !source) return;
    const notes = columns.flatMap((c) => c.positions.map((p) => ({ pitch: fromMidi(p.midi), start: c.start, duration: Math.max(0.25, c.duration) })));
    const last = columns[columns.length - 1]!;
    const melody: Melody = { notes, beatsPerBar: source.beats, bars: Math.ceil((last.start + last.duration) / source.beats), seed: 0 };
    player.stop();
    stopFollow.current();
    const bpm = source.tempo || appTempo;
    await player.playMelody(melody, bpm);
    stopFollow.current = followSequence(player, bpm, (beat) => {
      let i = -1;
      if (beat >= 0) for (let k = 0; k < columns.length && columns[k]!.start <= beat + 1e-3; k++) i = k;
      setPlayCol((prev) => (prev === i ? prev : i));
    });
  };
  const hearColumn = (i: number) => {
    const c = columns[i];
    if (!c) return;
    player.stop();
    void player.playPitches(c.positions.map((p) => fromMidi(p.midi)), 0.8);
    if (practicing && followerRef.current) {
      const k = stepColumn.indexOf(i);
      if (k >= 0) {
        followerRef.current.goTo(k);
        setCursor(i);
      }
    }
  };
  const saveCurrent = () => {
    if (!source) return;
    const id = source.id.startsWith('mia-') ? source.id : `mia-${Date.now().toString(36)}`;
    const entry: SavedTab = {
      id,
      title: source.title,
      events: source.events.map((e) => ({ ...e, midis: e.midis.map((m) => m + transpose) })),
      beats: source.beats,
      tempo: source.tempo,
      tuningId,
      capo,
      saved: new Date().toISOString(),
      // Lo corregido a mano se guarda con sus trastes exactos.
      ...(source.fixed && source.fixedTuning === tuningId && capo === 0 && transpose === 0 ? { fixed: source.fixed } : {}),
    };
    setSaved((list) => [entry, ...list.filter((x) => x.id !== id)]);
    // Desde ahora es «tu» tablatura: volver a guardar la actualiza, no crea otra.
    setSource((s) => (s ? { ...s, id } : s));
    setNotice(`Guardada en «Mis tablaturas» con ${tuning.label.toLowerCase()}${capo ? ` y cejilla en el ${capo}` : ''}.`);
  };

  /* ---------- Editor: corregir a mano una nota que salió mal ---------- */
  const [editing, setEditing] = useState(false);
  const [editCol, setEditCol] = useState(-1);
  useEffect(() => {
    setEditing(false);
    setEditCol(-1);
  }, [openKey]);
  const canEdit = capo === 0 && transpose === 0;
  // Cambiar cejilla o tono con el editor abierto mezclaría trastes y alturas: se sale de editar.
  useEffect(() => {
    if (!canEdit) {
      setEditing(false);
      setEditCol(-1);
    }
  }, [canEdit]);
  /** Aplica un cambio a una columna: la tablatura pasa a tener digitación fija (la tuya). */
  const editColumn = (i: number, change: (positions: TabColumn['positions']) => TabColumn['positions']) => {
    if (!source) return;
    const next = columns.map((c, k) => {
      if (k !== i) return c;
      const before = c.positions;
      const positions = change(c.positions.map((p) => ({ ...p })))
        // Un traste imposible (bajo el 0, sobre el último, o una nota que no llega a esa cuerda) no
        // borra la nota: se queda como estaba.
        // ...ni dos notas en la misma cuerda: la segunda vuelve a donde estaba.
        .map((p, j, all) => (p.fret >= 0 && p.fret <= tuning.frets && !all.some((q, k) => k < j && q.string === p.string) ? p : before[j] ?? null))
        .filter((p): p is TabColumn['positions'][number] => p !== null)
        .map((p) => ({ ...p, midi: tuning.strings[p.string]! + p.fret }))
        .sort((a, b) => b.string - a.string);
      return { ...c, positions, midis: positions.map((p) => p.midi).sort((a, b) => a - b), missing: [] };
    });
    setSource({ ...source, fixed: next, fixedTuning: tuningId, events: next.map(({ start, duration, midis }) => ({ start, duration, midis })) });
    const col = next[i];
    if (col?.positions.length) {
      player.stop();
      void player.playPitches(col.positions.map((p) => fromMidi(p.midi)), 0.6);
    }
  };
  const editTarget = editing && editCol >= 0 ? columns[editCol] : null;

  const target = practicing && cursor >= 0 ? columns[cursor] : null;
  const famLabel = FAMILIES.find((f) => f.id === family)?.label ?? '';

  /* ---------- Vista: tablatura abierta ---------- */
  if (source) {
    return (
      <div className="panel tabs-panel">
        <div className="explore-nav">
          {returnTo && onReturn ? (
            <>
              <button className="btn small" onClick={() => { const r = returnTo; back(); onReturn(r.to, r.songId, r.chain); }}>{RETURN_LABEL[returnTo.to]}</button>
              <button className="btn ghost small" onClick={back}>Biblioteca de tablaturas</button>
            </>
          ) : (
            <button className="btn small" onClick={back}>← Volver a tablaturas</button>
          )}
          <span className="explore-nav-title">{source.title}</span>
          <div className="spacer" />
          <button className="btn small" onClick={() => void play()}>▶ Escuchar</button>
          <button className="btn ghost small" onClick={() => player.stop()}>■</button>
          {practicing ? (
            <button className="btn ghost small" onClick={stopPractice}>■ Parar práctica</button>
          ) : (
            <button className="btn small" onClick={() => void startPractice(0)} disabled={!steps.length}>Practicar escuchándome</button>
          )}
        </div>
        <div className="card" style={{ marginTop: 10 }}>
          <div className="row">
            <h3 style={{ margin: 0 }}>{source.title}</h3>
            {source.subtitle && <span className="muted">{source.subtitle}</span>}
            <div className="spacer" />
            <button className="btn ghost small" onClick={saveCurrent}>☆ Guardar en mis tablaturas</button>
          </div>
          {source.tip && <p style={{ fontSize: 13, margin: '6px 0 0' }}>{source.tip}</p>}
          <TabControls tuningId={tuningId} capo={capo} transpose={transpose} onTuning={setTuningId} onCapo={setCapo} onTranspose={setTranspose} text={asText} fileName={source.title} />
          {notice && <p className="muted" style={{ fontSize: 13 }} onClick={() => setNotice(null)}>{notice}</p>}
          {input.error && <p className="notice-warn">{input.error}</p>}
          {practicing && (
            <div className={`sheet-now status-${status}`} style={{ marginBottom: 8 }} aria-live="polite">
              <div>
                <span className="listen-eyebrow">{target ? `Compás ${Math.floor(target.start / source.beats) + 1}` : 'Fin'}</span>
                <span className="sheet-target">{target ? target.positions.map((p) => `${tuning.names[p.string]}${p.fret}`).join(' · ') : '✓'}</span>
                <span className="muted">{target ? target.positions.map((p) => noteToString(fromMidi(p.midi))).join(' · ') : 'Terminaste'}</span>
              </div>
              <div className="sheet-verdict">
                {status === 'wrong' && <span className="bad">✕ Sonó {heard.map((m) => noteToString(fromMidi(m))).join(' · ') || 'otra nota'}</span>}
                {status === 'correct' && <span className="good">✓ ¡Bien!</span>}
                {status === 'waiting' && <span className="muted">Toca lo marcado…</span>}
                <span className="muted" style={{ fontSize: 12 }}>Clic en una nota para oírla y saltar ahí.</span>
              </div>
            </div>
          )}
          <div className="row" style={{ margin: '6px 0' }}>
            <button className={`btn small ${editing ? '' : 'ghost'}`} onClick={() => { setEditing(!editing); setEditCol(-1); }} disabled={!canEdit && !editing} title={canEdit ? 'Corrige a mano una nota' : 'Quita la cejilla y el transporte para editar'}>
              {editing ? '✓ Terminar de editar' : 'Editar'}
            </button>
            {editing && <span className="muted" style={{ fontSize: 12 }}>Toca una nota de la tablatura para cambiar su cuerda o su traste, borrarla o añadir otra. Luego «☆ Guardar».</span>}
            {!canEdit && !editing && <span className="muted" style={{ fontSize: 12 }}>Para editar, deja la cejilla en «no» y el tono en 0.</span>}
          </div>
          {editTarget && (
            <div className="tab-editor">
              <strong>Compás {Math.floor(editTarget.start / source.beats) + 1}, tiempo {((editTarget.start % source.beats) + 1).toFixed(2).replace(/\.00$/, '')}</strong>
              {editTarget.positions.map((p, k) => (
                <div key={k} className="row tab-editor-note">
                  <select value={p.string} aria-label="Cuerda" onChange={(e) => {
                    const s = Number(e.target.value);
                    editColumn(editCol, (ps) => ps.map((q, j) => (j === k ? { ...q, string: s, fret: q.midi - tuning.strings[s]! } : q)));
                  }}>
                    {tuning.names.map((nm, s) => <option key={s} value={s}>Cuerda {nm}</option>)}
                  </select>
                  <label className="muted" style={{ fontSize: 13 }}>Traste <input type="number" min={0} max={tuning.frets} value={p.fret} style={{ width: 56 }}
                    onChange={(e) => { const fr = Number(e.target.value); editColumn(editCol, (ps) => ps.map((q, j) => (j === k ? { ...q, fret: fr } : q))); }} /></label>
                  <button className="btn ghost small" onClick={() => editColumn(editCol, (ps) => ps.map((q, j) => (j === k ? { ...q, fret: q.fret - 1 } : q)))} aria-label="Un semitono abajo">−½</button>
                  <button className="btn ghost small" onClick={() => editColumn(editCol, (ps) => ps.map((q, j) => (j === k ? { ...q, fret: q.fret + 1 } : q)))} aria-label="Un semitono arriba">+½</button>
                  <span className="muted">{noteToString(fromMidi(p.midi))}</span>
                  <button className="btn ghost small" onClick={() => editColumn(editCol, (ps) => ps.filter((_, j) => j !== k))} aria-label="Borrar la nota">✕</button>
                </div>
              ))}
              <div className="row">
                <button className="btn ghost small" onClick={() => {
                  const free = tuning.strings.map((_, s) => s).find((s) => !editTarget.positions.some((p) => p.string === s));
                  if (free !== undefined) editColumn(editCol, (ps) => [...ps, { string: free, fret: 0, midi: tuning.strings[free]! }]);
                }} disabled={editTarget.positions.length >= tuning.strings.length}>＋ Nota en otra cuerda</button>
                <button className="btn ghost small" onClick={() => editColumn(editCol, () => [])}>Silencio aquí</button>
              </div>
            </div>
          )}
          <TabView columns={columns} tuning={tuning} beatsPerMeasure={source.beats} current={editing ? editCol : cursor >= 0 ? cursor : playCol} onSelect={(i) => (editing ? (setEditCol(i), hearColumn(i)) : hearColumn(i))} />
          <p className="muted" style={{ fontSize: 12, margin: '8px 0 0' }}>
            Cómo se lee: cada línea es una cuerda (la más aguda arriba) y el número es el traste{tuning.fretless ? ' (en el violín, semitonos sobre la cuerda al aire)' : ''}; 0 es la cuerda al aire. Esc vuelve a la biblioteca.
          </p>
        </div>
      </div>
    );
  }

  /* ---------- Vista: biblioteca de tablaturas ---------- */
  const card = (key: string, title: string, sub: string, onClick: () => void, extra?: React.ReactNode) => (
    <button key={key} className="explore-card" onClick={onClick}>
      <strong>{title}</strong>
      <span className="muted">{sub}</span>
      {extra}
    </button>
  );
  return (
    <div className="panel tabs-panel">
      <h2>Tablaturas</h2>
      <p className="hint">
        Elige tu instrumento y abre una tablatura: ejercicios de escalas, arpegios, fingerstyle y bajo, melodías del
        cancionero, tus partituras o una tablatura de internet. Todas se pueden escuchar, cambiar de afinación, cejilla o
        tono, guardar como texto y practicar nota a nota escuchándote.
      </p>
      <div className="row prog-instruments">
        <span className="muted" style={{ fontSize: 13 }}>Instrumento:</span>
        {FAMILIES.map((f) => (
          <button key={f.id} className={`btn small ${family === f.id ? '' : 'ghost'}`} onClick={() => setTuningId(f.tuning)}>{f.label}</button>
        ))}
        <input type="text" placeholder="Buscar…" value={query} onChange={(e) => setQuery(e.target.value)} style={{ marginLeft: 'auto', width: 200 }} />
      </div>
      {error && <p className="notice-warn">{error}</p>}

      {saved.length > 0 && (
        <>
          <h3 className="tabs-section">☆ Mis tablaturas</h3>
          <div className="explore-grid">
            {saved.filter((s) => match(s.title)).map((s) => (
              <div key={s.id} className="tabs-saved">
                {card(s.id, s.title, `${tuningById(s.tuningId).label}${s.capo ? ` · cejilla ${s.capo}` : ''}`, () => openSaved(s.id))}
                <button className="btn ghost small" onClick={() => setSaved((l) => l.filter((x) => x.id !== s.id))} aria-label={`Borrar ${s.title}`}>×</button>
              </div>
            ))}
          </div>
        </>
      )}

      {categories.map((cat) => (
        <div key={cat}>
          <h3 className="tabs-section">{cat} · {famLabel}</h3>
          <div className="explore-grid">
            {shownExercises.filter((e) => e.category === cat).map((e) =>
              card(e.id, e.title, `${e.tempo} BPM · ${e.events.length} notas`, () => openExercise(e.id), <span className="explore-chords" style={{ color: 'var(--muted)', fontWeight: 400 }}>{e.tip}</span>),
            )}
          </div>
        </div>
      ))}

      <h3 className="tabs-section">♪ Melodías del cancionero (dominio público)</h3>
      <div className="explore-grid">
        {melodies.filter((s) => match(s.title)).map((s) => card(s.id, s.title, s.artist, () => openMelody(s.id), <span className="explore-tags"><em>{s.genre}</em></span>))}
      </div>

      {library.length > 0 && (
        <>
          <h3 className="tabs-section">De tus partituras</h3>
          <p className="muted" style={{ fontSize: 12, margin: '0 0 6px' }}>
            Se usa la primera parte de cada partitura, en la octava más cómoda para tu instrumento. Las de una sola línea (violín, flauta, voz, melodías tradicionales) dan las tablaturas más tocables.
          </p>
          <div className="explore-grid">
            {library.filter((m) => match(m.title)).map((m) => card(m.id, m.title, 'Partitura de tu biblioteca', () => void openScore(m)))}
          </div>
        </>
      )}

      <h3 className="tabs-section">Pegar o abrir una tablatura</h3>
      <div className="card">
        <textarea rows={7} value={text} onChange={(e) => setText(e.target.value)} placeholder={EXAMPLE} style={{ width: '100%', fontFamily: 'monospace', fontSize: 12 }} />
        <div className="row" style={{ marginTop: 6 }}>
          <button className="btn small" onClick={() => fromText(text || EXAMPLE)}>{text ? 'Leer tablatura' : 'Probar con el ejemplo'}</button>
          <label className="btn ghost small" style={{ cursor: 'pointer' }}>
            Abrir .txt…
            <input type="file" accept=".txt,.tab,text/plain" style={{ display: 'none' }} onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void f.text().then((t) => { setText(t); fromText(t); });
              e.target.value = '';
            }} />
          </label>
          <span className="muted" style={{ fontSize: 12 }}>Copia una tablatura de cualquier web (las líneas con guiones y números) y pégala aquí.</span>
        </div>
      </div>
    </div>
  );
}
