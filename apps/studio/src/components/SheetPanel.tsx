import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import {
  type Chord,
  type FrameAnalysis,
  type ListenInstrument,
  type Melody,
  type PracticeStep,
  type Score,
  type ScoreBreakdown,
  LISTEN_PROFILES,
  ScoreFollower,
  analyzeScore,
  chordSymbol,
  fromMidi,
  mergeMusicXml,
  noteToString,
  parseMusicXml,
  practiceSteps,
  prepareForDisplay,
  repairOmrPages,
} from '@imelody/core';
import { desktop, type ScoreMeta, type ToolsStatus } from '../desktop';
import { usePlayer, stopAllPlayback } from '../usePlayer';
import { useInstrumentInput } from '../useInstrumentInput';
import { SHARED_PROGRESSION_KEY } from './ProgressionPanel';
import { TAB_REQUEST_KEY, type TabRequest } from './TabsPanel';
import { scoreEvents } from '../scoreLoader';
import { SmoothFill } from './SmoothBar';

/** Instrumentos con los que se puede practicar una partitura. */
const PRACTICE_INSTRUMENTS: ListenInstrument[] = ['violin', 'piano', 'electric', 'acoustic', 'bass', 'ukulele', 'charango'];

/** Cuerdas al aire (MIDI) de cada instrumento de cuerda, de grave a aguda. */
const STRINGS: Partial<Record<ListenInstrument, { names: string[]; open: number[]; frets: number; fretless?: boolean }>> = {
  violin: { names: ['Sol', 'Re', 'La', 'Mi'], open: [55, 62, 69, 76], frets: 7, fretless: true },
  electric: { names: ['6.ª (Mi)', '5.ª (La)', '4.ª (Re)', '3.ª (Sol)', '2.ª (Si)', '1.ª (Mi)'], open: [40, 45, 50, 55, 59, 64], frets: 12 },
  acoustic: { names: ['6.ª (Mi)', '5.ª (La)', '4.ª (Re)', '3.ª (Sol)', '2.ª (Si)', '1.ª (Mi)'], open: [40, 45, 50, 55, 59, 64], frets: 12 },
  bass: { names: ['4.ª (Mi)', '3.ª (La)', '2.ª (Re)', '1.ª (Sol)'], open: [28, 33, 38, 43], frets: 12 },
  ukulele: { names: ['4.ª (Sol)', '3.ª (Do)', '2.ª (Mi)', '1.ª (La)'], open: [67, 60, 64, 69], frets: 12 },
  charango: { names: ['5.ª (Sol)', '4.ª (Do)', '3.ª (Mi)', '2.ª (La)', '1.ª (Mi)'], open: [67, 72, 76, 69, 76], frets: 10 },
};

/** Dónde tocar una nota: la cuerda que la da en la posición más baja. */
function whereToPlay(midi: number, instrument: ListenInstrument): string {
  const s = STRINGS[instrument];
  if (!s) return '';
  let best: { string: number; fret: number } | null = null;
  s.open.forEach((open, i) => {
    const fret = midi - open;
    if (fret < 0 || fret > (s.fretless ? 12 : s.frets)) return;
    if (!best || fret < best.fret || (fret === best.fret && i > best.string)) best = { string: i, fret };
  });
  if (!best) return 'fuera del registro';
  const { string, fret } = best as { string: number; fret: number };
  if (fret === 0) return `cuerda ${s.names[string]} al aire`;
  if (s.fretless) {
    // Primera posición del violín: 1 = 1.er dedo (1-2 semitonos), 2 (3-4), 3 (5), 4 (6-7).
    const finger = fret <= 2 ? 1 : fret <= 4 ? 2 : fret === 5 ? 3 : fret <= 7 ? 4 : null;
    return finger ? `cuerda ${s.names[string]}, dedo ${finger}` : `cuerda ${s.names[string]}, ${fret} semitonos (sube de posición)`;
  }
  return `cuerda ${s.names[string]}, traste ${fret}`;
}

function guessInstrument(meta: ScoreMeta | null, partName: string): ListenInstrument {
  const text = `${partName} ${meta?.source ?? ''} ${meta?.title ?? ''}`.toLowerCase();
  if (/viol[ií]n|vln|violin/.test(text)) return 'violin';
  if (/piano|pno/.test(text)) return 'piano';
  if (/ukel|ukul/.test(text)) return 'ukulele';
  if (/charango/.test(text)) return 'charango';
  if (/bajo|bass/.test(text)) return 'bass';
  if (/guitar/.test(text)) return 'acoustic';
  return 'piano';
}

const noteName = (m: number) => noteToString(fromMidi(m));
/** Instrumentos de un solo pentagrama en clave de sol: una clave de fa leída ahí es un error. */
const TREBLE_HINT = /viol[ií]n(?!ch)|vln|flaut|flute|ukel|ukul|charango|oboe|clarinet|sax|trompet|trumpet|soprano/i;
const STATUS_TEXT: Record<ScoreMeta['status'], string> = {
  pending: 'En cola',
  converting: 'Leyendo…',
  ready: 'Lista',
  failed: 'No se pudo leer',
};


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

export function SheetPanel({
  onOpenProgressions,
  onOpenTabs,
  requested,
  active = true,
  onReturnExplore,
  onReturnVideos,
}: {
  onOpenProgressions: () => void;
  onOpenTabs?: () => void;
  /** Abrir esta partitura (pedida desde Explorar o desde un vídeo, que quieren poder volver). */
  requested?: { id: string; n: number; returnSongId?: string; returnTo?: 'videos' } | null;
  active?: boolean;
  onReturnExplore?: (songId: string) => void;
  onReturnVideos?: () => void;
}) {
  const [returnSong, setReturnSong] = useState<string | null>(null);
  const [returnVideo, setReturnVideo] = useState(false);
  const bridge = desktop()?.scores;
  const player = usePlayer();
  const [library, setLibrary] = useState<ScoreMeta[]>([]);
  const [tools, setTools] = useState<ToolsStatus | null>(null);
  const [filter, setFilter] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [score, setScore] = useState<{ xml: string; score: Score; breakdown: ScoreBreakdown } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Práctica
  const [part, setPart] = useState(0);
  const [hand, setHand] = useState<'both' | 'right' | 'left'>('both');
  const [instrument, setInstrument] = useState<ListenInstrument>('piano');
  const [anyOctave, setAnyOctave] = useState(false);
  const [practicing, setPracticing] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [status, setStatus] = useState<'waiting' | 'correct' | 'wrong' | 'done'>('waiting');
  const [heard, setHeard] = useState<number[]>([]);
  const [zoom, setZoom] = useState(0.8);
  const followerRef = useRef<ScoreFollower | null>(null);
  const osmdRef = useRef<OpenSheetMusicDisplay | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);

  const refresh = useCallback(async () => {
    if (!bridge) return;
    setLibrary(await bridge.list());
    setTools(await bridge.tools());
  }, [bridge]);

  useEffect(() => {
    void refresh();
    if (!bridge) return;
    return bridge.onChanged((meta) => {
      setLibrary((list) => {
        if (meta.deleted) return list.filter((m) => m.id !== meta.id);
        const others = list.filter((m) => m.id !== meta.id);
        return [...others, meta].sort((a, b) => a.title.localeCompare(b.title, 'es'));
      });
    });
  }, [bridge, refresh]);

  const openMeta = library.find((m) => m.id === openId) ?? null;

  /* ---------- Navegación: la biblioteca o una obra abierta, nunca las dos ---------- */
  const listScroll = useRef(0);
  const mainEl = () => document.querySelector('main.workspace-main') as HTMLElement | null;
  const openItem = (id: string) => {
    if (!openId) listScroll.current = mainEl()?.scrollTop ?? 0;
    setOpenId(id);
    requestAnimationFrame(() => mainEl()?.scrollTo({ top: 0 }));
  };
  const backToList = useCallback(() => {
    stopAllPlayback();
    setOpenId(null);
    setReturnSong(null);
    setReturnVideo(false);
    requestAnimationFrame(() => mainEl()?.scrollTo({ top: listScroll.current }));
  }, []);


  // Otra pestaña (Explorar) pide abrir una partitura concreta.
  useEffect(() => {
    if (requested?.id) {
      setOpenId(requested.id);
      setReturnSong(requested.returnSongId ?? null);
      setReturnVideo(requested.returnTo === 'videos');
    }
  }, [requested]);

  // Esc vuelve a la biblioteca, como en Explorar y Tablaturas (solo con esta pestaña a la vista).
  useEffect(() => {
    if (!active || !openId) return;
    const onKey = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      if (ev.key === 'Escape' && !(target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) backToList();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [active, openId, backToList]);

  // Otra obra (o la biblioteca): fuera la partitura anterior; si la nueva no está lista, se dice.
  useEffect(() => {
    setScore(null);
    setLoadError(null);
  }, [openId]);

  // Abrir una partitura: une sus páginas, la lee y la desglosa.
  useEffect(() => {
    if (!bridge || !openId || openMeta?.status !== 'ready') return;
    let cancelled = false;
    setLoadError(null);
    setScore(null);
    void (async () => {
      try {
        const pages = await bridge.read(openId);
        if (!pages.length) throw new Error('La partitura no tiene páginas leídas.');
        // Lo leído de un PDF trae errores típicos (armaduras perdidas, claves mal leídas): se reparan.
        const read = openMeta.kind === 'musicxml' ? pages : repairOmrPages(pages, { treble: TREBLE_HINT.test(`${openMeta.title} ${openMeta.source}`) });
        const merged = read.length > 1 ? mergeMusicXml(read) : read[0]!;
        const parsed = parseMusicXml(merged);
        if (!parsed.title) parsed.title = openMeta.title;
        const breakdown = analyzeScore(parsed);
        const [beats, beatType] = breakdown.timeSignature.split('/').map(Number);
        const xml = prepareForDisplay(merged, parsed.title, parsed.meterCorrected && beats && beatType ? { beats, beatType } : null);
        if (cancelled) return;
        setScore({ xml, score: parsed, breakdown });
        setPart(0);
        setHand('both');
        setInstrument(guessInstrument(openMeta, parsed.parts[0]?.name ?? ''));
        setPracticing(false);
        followerRef.current = null;
        setStepIndex(0);
      } catch (e) {
        if (!cancelled) setLoadError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bridge, openId, openMeta?.status, openMeta]);

  // Dibujar la partitura.
  useEffect(() => {
    const el = sheetRef.current;
    if (!el || !score) return;
    el.innerHTML = '';
    const osmd = new OpenSheetMusicDisplay(el, {
      autoResize: true,
      backend: 'svg',
      drawTitle: true,
      drawComposer: true,
      // La vista solo sigue al cursor mientras practicas: al abrir una obra se empieza arriba.
      followCursor: false,
      cursorsOptions: [{ type: 0, color: '#57534e', alpha: 0.35, follow: true }],
    });
    osmdRef.current = osmd;
    let alive = true;
    osmd
      .load(score.xml)
      .then(() => {
        if (!alive) return;
        osmd.zoom = zoom;
        osmd.render();
        osmd.cursor.show();
      })
      .catch((e: unknown) => setLoadError(`No se pudo dibujar: ${e instanceof Error ? e.message : String(e)}`));
    return () => {
      alive = false;
      osmdRef.current = null;
      // Sin esto, cada partitura abierta deja un «redibujar al cambiar el tamaño» vivo.
      try {
        osmd.setOptions({ autoResize: false });
        osmd.clear();
      } catch {
        /* ya liberada */
      }
    };
    // El zoom se aplica aparte para no recargar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [score]);

  useEffect(() => {
    const osmd = osmdRef.current;
    if (!osmd || !osmd.IsReadyToRender()) return;
    osmd.zoom = zoom;
    osmd.render();
  }, [zoom]);

  // La guitarra se escribe una octava por encima de como suena; el lector de PDF suele perder el
  // «8» de la clave. Si la parte cabe una octava más abajo en la guitarra, se toca ahí.
  const octaveDown = useMemo(() => {
    if (!score || (instrument !== 'electric' && instrument !== 'acoustic')) return false;
    const midis = score.score.parts[part]?.notes.map((n) => n.midi) ?? [];
    return midis.length > 0 && Math.min(...midis) - 12 >= 40 && Math.max(...midis) - 12 <= 88;
  }, [score, part, instrument]);

  const steps: PracticeStep[] = useMemo(() => {
    if (!score) return [];
    const staves = hand === 'right' ? [1] : hand === 'left' ? [2] : [];
    return practiceSteps(score.score, { part, staves, transpose: octaveDown ? -12 : 0 });
  }, [score, part, hand, octaveDown]);

  /** Lleva el cursor de la partitura al paso actual. */
  const moveCursor = useCallback(
    (index: number) => {
      const osmd = osmdRef.current;
      const step = steps[index];
      if (!osmd || !step || !score) return;
      const measureStart = score.score.measures[step.measure]?.start ?? 0;
      const rel = step.start - measureStart;
      const cursor = osmd.cursor;
      const it = cursor.iterator;
      const position = () => {
        const m = it.CurrentMeasureIndex;
        const r = (it.currentTimeStamp.RealValue - (it.CurrentMeasure?.AbsoluteTimestamp.RealValue ?? 0)) * 4;
        return { m, r };
      };
      let p = position();
      if (p.m > step.measure || (p.m === step.measure && p.r > rel + 1e-3)) {
        cursor.reset();
        p = position();
      }
      let guard = 0;
      while (!it.EndReached && (p.m < step.measure || (p.m === step.measure && p.r < rel - 1e-3)) && guard++ < 20000) {
        cursor.next();
        p = position();
      }
      cursor.update();
    },
    [steps, score],
  );

  const onAnalysis = useCallback(
    (analysis: FrameAnalysis, frame: { timeMs: number }) => {
      const follower = followerRef.current;
      if (!follower) return;
      const st = follower.update(analysis, frame.timeMs);
      if (st.advanced || st.status !== 'waiting') {
        setStatus(st.status);
        setHeard(st.heard);
      }
      if (st.advanced) {
        setStepIndex(st.index);
        moveCursor(st.index);
      }
    },
    [moveCursor],
  );
  const input = useInstrumentInput(instrument, onAnalysis);

  const startPractice = async (from = 0) => {
    followerRef.current = new ScoreFollower(steps, { instrument, anyOctave });
    followerRef.current.goTo(from);
    setStepIndex(from);
    setStatus('waiting');
    setHeard([]);
    setPracticing(true);
    if (osmdRef.current) osmdRef.current.FollowCursor = true;
    osmdRef.current?.cursor.reset();
    moveCursor(from);
    if (!input.listening) await input.start();
  };
  const stopPractice = () => {
    if (osmdRef.current) osmdRef.current.FollowCursor = false;
    input.stop();
    setPracticing(false);
  };

  // Al salir de la obra o de la pestaña: se para la práctica (y el micrófono) y lo que suene.
  useEffect(() => {
    if (active && openId) return;
    followerRef.current = null;
    if (osmdRef.current) osmdRef.current.FollowCursor = false;
    setPracticing(false);
    input.stop();
    player.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, openId]);
  // Si el micrófono no arranca, no se queda «practicando» con el error al lado.
  useEffect(() => {
    if (input.error && practicing) {
      followerRef.current = null;
      setPracticing(false);
    }
  }, [input.error, practicing]);

  // Cambiar de parte, mano o instrumento reinicia la práctica.
  useEffect(() => {
    followerRef.current = null;
    setPracticing(false);
    setStepIndex(0);
    input.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [part, hand, instrument, anyOctave, score]);

  const stopFollow = useRef<() => void>(() => {});
  useEffect(() => () => stopFollow.current(), []);
  const playScore = async () => {
    if (!score) return;
    const staves = hand === 'right' ? [1] : hand === 'left' ? [2] : null;
    const notes = score.score.parts
      .flatMap((p, i) => (i === part || part < 0 ? p.notes : []))
      .filter((n) => !n.grace && !n.tieStop && (!staves || staves.includes(n.staff)))
      .map((n) => ({ pitch: fromMidi(n.midi), start: n.start, duration: Math.max(0.25, n.duration) }));
    const last = score.score.measures[score.score.measures.length - 1];
    const melody: Melody = { notes, beatsPerBar: 4, bars: Math.ceil(((last?.start ?? 0) + (last?.length ?? 4)) / 4), seed: 0 };
    player.stop();
    stopFollow.current();
    const bpm = score.breakdown.tempo;
    await player.playMelody(melody, bpm);
    // El cursor de la partitura avanza a la par de lo que suena, y la vista lo sigue.
    let lastStep = -1;
    stopFollow.current = followSequence(player, bpm, (beat) => {
      if (beat < 0) return;
      let i = -1;
      for (let k = 0; k < steps.length && steps[k]!.start <= beat + 1e-3; k++) i = k;
      if (i < 0 || i === lastStep) return;
      lastStep = i;
      moveCursor(i);
      const el = osmdRef.current?.cursor?.cursorElement as HTMLElement | undefined;
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  };

  const sendProgression = (chords: Chord[]) => {
    try {
      localStorage.setItem(SHARED_PROGRESSION_KEY, JSON.stringify({ title: `Acordes de «${score?.breakdown.title || openMeta?.title}»`, chords, pending: true }));
    } catch {
      /* sin almacenamiento */
    }
    onOpenProgressions();
  };

  /** Manda la parte (o la mano) elegida a Tablaturas. */
  const openAsTab = () => {
    if (!score || !onOpenTabs) return;
    const staves = hand === 'right' ? [1] : hand === 'left' ? [2] : undefined;
    const [beats] = score.breakdown.timeSignature.split('/').map(Number);
    const tuningId = instrument === 'violin' ? 'violin' : instrument === 'bass' ? 'bass' : instrument === 'ukulele' ? 'ukulele' : instrument === 'charango' ? 'charango' : 'guitar';
    const req: TabRequest = { title: score.breakdown.title || openMeta?.title || 'Partitura', events: scoreEvents(score.score, part, staves), beats: beats || 4, tempo: score.breakdown.tempo, tuningId, returnTo: 'sheets' };
    try {
      localStorage.setItem(TAB_REQUEST_KEY, JSON.stringify(req));
    } catch {
      /* sin almacenamiento */
    }
    onOpenTabs();
  };

  const importDesktop = async () => {
    if (!bridge) return;
    const r = await bridge.importDesktop();
    setNotice(
      r.folders.length
        ? r.count
          ? `Añadidas ${r.count} partituras nuevas de ${r.folders.map((f) => f.split('\\').pop()).join(', ')}${r.already ? ` (${r.already} ya estaban)` : ''}. Se leen de una en una (unos 25 s por página); puedes seguir usando la app.`
          : `No hay partituras nuevas: las ${r.already ?? 0} de ${r.folders.map((f) => f.split('\\').pop()).join(', ')} ya estaban en la biblioteca.`
        : 'No encontré carpetas de partituras en el escritorio (deben llamarse "Partituras…").',
    );
  };

  if (!bridge) {
    return (
      <div className="panel">
        <h2>Leer partituras</h2>
        <p className="hint">Esta función necesita la app de escritorio: lee PDF con un programa instalado en tu PC.</p>
      </div>
    );
  }

  const shown = library.filter((m) => !filter || m.title.toLowerCase().includes(filter.toLowerCase()));
  const working = library.filter((m) => m.status === 'converting' || m.status === 'pending').length;
  const step = steps[stepIndex] ?? null;
  const hard = followerRef.current?.hardestMeasures() ?? [];
  const finished = practicing && stepIndex >= steps.length && steps.length > 0;
  const b = score?.breakdown;
  const partInfo = score?.score.parts[part];
  const isPianoPart = (partInfo?.staves ?? 1) >= 2;

  return (
    <div className="panel sheet-panel">
      <h2>Leer partituras</h2>
      {!openId && (
      <p className="hint">
        Tus partituras (PDF, foto o MusicXML) convertidas en notas: su desglose, sus acordes para tocarlos con cualquier
        instrumento y práctica nota a nota escuchando lo que tocas. Las nuevas que dejes en tus carpetas de partituras del
        escritorio, o en <em>Documentos\iMelody\Partituras\Añadir aquí</em>, se procesan solas.
      </p>
      )}
      {tools && !tools.audiveris && <p className="notice-warn">Falta el lector de PDF (Audiveris): solo se pueden abrir archivos MusicXML.</p>}

      {!openId && (
      <>
      <div className="row" style={{ marginBottom: 10 }}>
        <button className="btn" onClick={() => void importDesktop()}>Importar del escritorio</button>
        <button className="btn ghost" onClick={() => void bridge.add()}>＋ Añadir partitura…</button>
        <button className="btn ghost" onClick={() => void bridge.reveal()}>Abrir carpeta para nuevas</button>
        <div className="spacer" />
        {working > 0 && <span className="muted" style={{ fontSize: 13 }}>Leyendo {working} partitura{working > 1 ? 's' : ''}…</span>}
        <input type="text" placeholder="Buscar…" value={filter} onChange={(e) => setFilter(e.target.value)} style={{ width: 180 }} />
      </div>
      {notice && <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>{notice}</p>}

      <div className="sheet-library">
        {shown.length === 0 && <p className="muted">Aún no hay partituras. Pulsa «Importar del escritorio».</p>}
        {shown.map((m) => (
          <div key={m.id} className={`sheet-item ${m.id === openId ? 'active' : ''} status-${m.status}`}>
            <button className="sheet-item-main" onClick={() => openItem(m.id)} disabled={m.status !== 'ready'} title={m.source}>
              <strong>{m.title}</strong>
              <span className="muted">
                {m.status === 'converting' ? m.progress || STATUS_TEXT[m.status] : STATUS_TEXT[m.status]}
                {m.status === 'ready' && m.failedPages.length > 0 ? ` · no se leyó la página ${m.failedPages.join(', ')}` : ''}
                {m.status === 'failed' && m.error ? ` · ${m.error}` : ''}
              </span>
            </button>
            {m.status === 'failed' && <button className="btn ghost small" onClick={() => void bridge.retry(m.id)}>Reintentar</button>}
            <button className="btn ghost small" onClick={() => void bridge.openOriginal(m.id)} title="Abrir el archivo original (PDF, imagen o MusicXML)">Original</button>
            <button className="btn ghost small" onClick={() => void bridge.remove(m.id).catch((e: unknown) => setNotice(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)))} aria-label={`Quitar ${m.title}`}>×</button>
          </div>
        ))}
      </div>

      </>
      )}

      {openId && (
        <div className="explore-nav">
          {returnVideo && onReturnVideos ? (
            <>
              <button className="btn small" onClick={() => { backToList(); onReturnVideos(); }}>← Volver al vídeo</button>
              <button className="btn ghost small" onClick={backToList}>Biblioteca de partituras</button>
            </>
          ) : returnSong && onReturnExplore ? (
            <>
              <button className="btn small" onClick={() => { const id = returnSong; backToList(); onReturnExplore(id); }}>← Volver a la canción</button>
              <button className="btn ghost small" onClick={backToList}>Biblioteca de partituras</button>
            </>
          ) : (
            <button className="btn small" onClick={backToList}>← Volver a la biblioteca</button>
          )}
          <span className="explore-nav-title">{openMeta?.title ?? ''}</span>
          <div className="spacer" />
          {!score && !loadError && (
            openMeta && openMeta.status !== 'ready' ? (
              <span className="muted">
                {STATUS_TEXT[openMeta.status] ?? openMeta.status}{openMeta.error ? `: ${openMeta.error}` : ''}
                {openMeta.status === 'failed' && <button className="btn ghost small" style={{ marginLeft: 8 }} onClick={() => void bridge?.retry(openMeta.id)}>Reintentar</button>}
              </span>
            ) : !openMeta && library.length ? (
              <span className="muted">Esta partitura ya no está en la biblioteca.</span>
            ) : (
              <span className="muted">Abriendo…</span>
            )
          )}
        </div>
      )}
      {loadError && <p className="notice-warn">{loadError}</p>}

      {openId && score && b && (
        <>
          <div className="card sheet-breakdown" style={{ marginTop: 16 }}>
            <div className="row">
              <h3 style={{ margin: 0 }}>{b.title || openMeta?.title}</h3>
              {b.composer && <span className="muted">{b.composer}</span>}
              <div className="spacer" />
              <button className="btn small" onClick={() => void playScore()}>▶ Escuchar</button>
              {onOpenTabs && <button className="btn ghost small" onClick={openAsTab} title="Con la parte y la mano elegidas en Practicar">Ver como tablatura</button>}
              <button className="btn ghost small" onClick={() => player.stop()} aria-label="Parar" title="Parar">■</button>
            </div>
            <div className="sheet-facts">
              <span><b>Tonalidad</b>{b.keyName}</span>
              <span><b>Compás</b>{b.timeSignature}{b.meterCorrected ? ' (corregido)' : ''}</span>
              <span><b>Tempo</b>{Math.round(b.tempo)} BPM{b.tempoWritten ? '' : ' (supuesto)'}</span>
              <span><b>Duración</b>{Math.floor(b.seconds / 60)}:{String(Math.round(b.seconds % 60)).padStart(2, '0')}</span>
              <span><b>Compases</b>{b.measures}</span>
              <span><b>Notas</b>{b.notes}</span>
              <span><b>Dificultad</b>{'★'.repeat(b.difficulty)}{'☆'.repeat(5 - b.difficulty)} {b.difficultyText}</span>
            </div>
            <p className="muted" style={{ fontSize: 13, margin: '8px 0 0' }}>
              {b.parts.map((p) => `${p.name}${p.staves > 1 ? ' (2 pentagramas)' : ''}: ${p.notes} notas${p.low !== null ? `, de ${noteName(p.low)} a ${noteName(p.high!)}` : ''}`).join(' · ')}
            </p>
            <p className="muted" style={{ fontSize: 13, margin: '6px 0 0' }}>
              Se puede tocar con: {b.fits.filter((f) => f.outside === 0).map((f) => f.label).join(', ') || '—'}
              {b.fits.some((f) => f.outside > 0) && (
                <> · se sale del registro en {b.fits.filter((f) => f.outside > 0).map((f) => `${f.label} (${f.outside} notas)`).join(', ')}: usa «cualquier octava»</>
              )}
            </p>
            {b.progression.length > 0 && (
              <>
                <h4 style={{ margin: '12px 0 6px' }}>Acordes por compás</h4>
                <div className="sheet-chords">
                  {b.chords.map((c, i) => (
                    <span key={i} className="sheet-chord" title={`Compás ${c.label}`}>
                      <small>{c.label}</small>
                      {c.chord ? chordSymbol(c.chord) : '·'}
                    </span>
                  ))}
                </div>
                <div className="row" style={{ marginTop: 8 }}>
                  <span className="muted" style={{ fontSize: 13 }}>Progresión: {b.progression.slice(0, 16).map(chordSymbol).join(' – ')}{b.progression.length > 16 ? '…' : ''}</span>
                  <div className="spacer" />
                  <button className="btn small" onClick={() => sendProgression(b.progression)}>Tocar estos acordes en Progresiones</button>
                </div>
                <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>
                  Los acordes se deducen de las notas escritas: en una melodía sola son una sugerencia de armonía.
                </p>
              </>
            )}
          </div>

          <div className="card sheet-practice" style={{ marginTop: 14 }}>
            <div className="row">
              <h3 style={{ margin: 0 }}>Practicar</h3>
              {score.score.parts.length > 1 && (
                <select value={part} onChange={(e) => setPart(Number(e.target.value))} aria-label="Parte">
                  {score.score.parts.map((p, i) => (
                    <option key={p.id} value={i}>{p.name}</option>
                  ))}
                </select>
              )}
              {isPianoPart && (
                <select value={hand} onChange={(e) => setHand(e.target.value as typeof hand)} aria-label="Mano">
                  <option value="both">Las dos manos</option>
                  <option value="right">Mano derecha</option>
                  <option value="left">Mano izquierda</option>
                </select>
              )}
              <select value={instrument} onChange={(e) => setInstrument(e.target.value as ListenInstrument)} aria-label="Instrumento">
                {PRACTICE_INSTRUMENTS.map((i) => (
                  <option key={i} value={i}>Con {LISTEN_PROFILES[i].label.toLowerCase()}</option>
                ))}
              </select>
              <label className="muted" style={{ fontSize: 13, display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                <input type="checkbox" checked={anyOctave} onChange={(e) => setAnyOctave(e.target.checked)} />
                Vale cualquier octava
              </label>
              {octaveDown && <span className="muted" style={{ fontSize: 12 }}>La guitarra suena una octava más grave de lo escrito.</span>}
              <div className="spacer" />
              {practicing ? (
                <button className="btn ghost" onClick={stopPractice}>■ Parar</button>
              ) : (
                <button className="btn" onClick={() => void startPractice(0)} disabled={!steps.length}>Empezar a practicar</button>
              )}
            </div>
            {input.error && <p className="notice-warn">{input.error}</p>}
            {practicing && step && (
              <div className={`sheet-now status-${status}`} aria-live="polite">
                <div>
                  <span className="listen-eyebrow">Compás {step.label} · {stepIndex + 1} de {steps.length}</span>
                  <span className="sheet-target">{step.midis.map(noteName).join(' · ')}</span>
                  <span className="muted">
                    {step.midis.length === 1 ? whereToPlay(step.midis[0]!, instrument) : `${step.midis.length} notas a la vez`}
                  </span>
                </div>
                <div className="sheet-verdict">
                  {status === 'wrong' && <span className="bad">✕ Sonó {heard.map(noteName).join(' · ') || 'otra nota'}: prueba otra vez</span>}
                  {status === 'correct' && <span className="good">✓ ¡Bien!</span>}
                  {status === 'waiting' && <span className="muted">Toca {step.midis.length === 1 ? 'esta nota' : 'estas notas'}…</span>}
                  <div className="listen-meter" style={{ width: 160, marginTop: 6 }}>
                    <SmoothFill value={(input.peakDb + 60) / 60} />
                  </div>
                </div>
              </div>
            )}
            {finished && <p className="good" style={{ fontSize: 18 }}>✓ ¡Terminaste la pieza!</p>}
            {practicing && hard.length > 0 && (
              <div className="row" style={{ marginTop: 10 }}>
                <span className="muted" style={{ fontSize: 13 }}>Te cuestan:</span>
                {hard.map((h) => (
                  <button key={h.measure} className="btn ghost small" onClick={() => void startPractice(steps.findIndex((s) => s.measure === h.measure))}>
                    Compás {h.label} ({h.errors} fallo{h.errors === 1 ? '' : 's'})
                  </button>
                ))}
              </div>
            )}
            {!practicing && (
              <p className="muted" style={{ fontSize: 13, margin: '8px 0 0' }}>
                Se marca en la partitura lo que toca y no avanza hasta que suena bien. Usa la misma entrada que «Escuchar instrumento».
              </p>
            )}
          </div>

          <div className="row" style={{ marginTop: 14 }}>
            <span className="muted" style={{ fontSize: 13 }}>Tamaño</span>
            <button className="btn ghost small" onClick={() => setZoom((z) => Math.max(0.4, +(z - 0.1).toFixed(2)))}>−</button>
            <button className="btn ghost small" onClick={() => setZoom((z) => Math.min(1.6, +(z + 0.1).toFixed(2)))}>＋</button>
          </div>
          <div className="sheet-view" ref={sheetRef} />
        </>
      )}
    </div>
  );
}
