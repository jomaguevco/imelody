/**
 * Partituras (rehecha el 18-nov).
 *
 * Biblioteca: tarjetas, filtradas por el instrumento que tocas (o todas), con buscador.
 * Obra abierta: UNA sola obra con un solo reloj y varias vistas que se mueven a la par:
 *   Partitura (con cursor) · Piano (notas que caen) · Tablatura (que corre) · Acordes · Detalles.
 * Cambiar de vista no para la música ni pierde el sitio. La vista con la que se abre depende de tu instrumento.
 *
 * Arreglado: al escuchar, la PÁGINA entera subía y bajaba (cada nota hacía scrollIntoView suave de la ventana); ahora
 * solo se desplaza la caja de la partitura, y solo cuando el cursor cambia de renglón. El tempo respeta los cambios
 * de cada compás y las notas ligadas suenan enteras.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import {
  type Chord,
  type FrameAnalysis,
  type ListenInstrument,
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
  performScore,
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
import { PianoFall } from './PianoFall';
import { FollowTab } from './FollowTab';
import { scoreClock, soundingNotes, uniformEvents } from '../scoreTime';
import { type MyInstrument, INSTRUMENT_PATH, instrumentInfo, useMyInstrument } from '../myInstrument';
import { useScoreTags } from '../scoreTags';

/** Instrumentos con los que se puede practicar una partitura por el micro. */
const PRACTICE_INSTRUMENTS: ListenInstrument[] = ['piano', 'violin', 'acoustic', 'electric', 'bass', 'ukulele', 'charango'];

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
    const finger = fret <= 2 ? 1 : fret <= 4 ? 2 : fret === 5 ? 3 : fret <= 7 ? 4 : null;
    return finger ? `cuerda ${s.names[string]}, dedo ${finger}` : `cuerda ${s.names[string]}, ${fret} semitonos (sube de posición)`;
  }
  return `cuerda ${s.names[string]}, traste ${fret}`;
}

const noteName = (m: number) => noteToString(fromMidi(m));
/** Instrumentos de un solo pentagrama en clave de sol: una clave de fa leída ahí es un error. */
const TREBLE_HINT = /viol[ií]n(?!ch)|vln|flaut|flute|ukel|ukul|charango|oboe|clarinet|sax|trompet|trumpet|soprano/i;
const STATUS_TEXT: Record<ScoreMeta['status'], string> = { pending: 'En cola', converting: 'Leyendo…', ready: 'Lista', failed: 'No se pudo leer' };

/** «Bach - Minueto en Sol (piano)» → título y etiqueta. */
function splitTitle(t: string): { name: string; composer: string; tag: string } {
  const m = /^(.*?)\s*\(([^()]+)\)\s*$/.exec(t);
  const base = m ? m[1]! : t;
  const dash = base.indexOf(' - ');
  return { name: dash > 0 ? base.slice(dash + 3) : base, composer: dash > 0 ? base.slice(0, dash) : '', tag: m ? m[2]! : '' };
}

export type SheetView = 'sheet' | 'piano' | 'tab' | 'chords' | 'info';
const VIEWS: { id: SheetView; label: string }[] = [
  { id: 'sheet', label: 'Partitura' },
  { id: 'piano', label: 'Piano' },
  { id: 'tab', label: 'Tablatura' },
  { id: 'chords', label: 'Acordes' },
  { id: 'info', label: 'Detalles' },
];
/** Con qué vista se abre una obra según tu instrumento. */
const DEFAULT_VIEW: Record<MyInstrument, SheetView> = { piano: 'piano', guitar: 'tab', bass: 'tab', ukulele: 'tab', violin: 'sheet', voice: 'sheet' };
const LISTEN_OF: Record<MyInstrument, ListenInstrument> = { piano: 'piano', guitar: 'acoustic', bass: 'bass', ukulele: 'ukulele', violin: 'violin', voice: 'violin' };
const TUNING_OF: Record<MyInstrument, string> = { piano: 'guitar', guitar: 'guitar', bass: 'bass', ukulele: 'ukulele', violin: 'violin', voice: 'guitar' };

export interface SheetRequest {
  id: string;
  n: number;
  returnSongId?: string;
  returnTo?: 'videos' | 'works';
  view?: SheetView;
}

export function SheetPanel({
  onOpenProgressions,
  onOpenTabs,
  requested,
  active = true,
  onReturnExplore,
  onReturnVideos,
  onReturnWorks,
}: {
  onOpenProgressions: () => void;
  onOpenTabs?: () => void;
  requested?: SheetRequest | null;
  active?: boolean;
  onReturnExplore?: (songId: string) => void;
  onReturnVideos?: () => void;
  onReturnWorks?: () => void;
}) {
  const [returnSong, setReturnSong] = useState<string | null>(null);
  const [returnTo, setReturnTo] = useState<'videos' | 'works' | null>(null);
  const bridge = desktop()?.scores;
  const player = usePlayer();
  const [myInst] = useMyInstrument();
  const [library, setLibrary] = useState<ScoreMeta[]>([]);
  const [tools, setTools] = useState<ToolsStatus | null>(null);
  const [filter, setFilter] = useState('');
  const [onlyMine, setOnlyMine] = useState(true);
  const [openId, setOpenId] = useState<string | null>(null);
  const [score, setScore] = useState<{ xml: string; score: Score; breakdown: ScoreBreakdown } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [view, setView] = useState<SheetView>(DEFAULT_VIEW[myInst]);

  // Lo que se toca
  const [part, setPart] = useState(0);
  const [hand, setHand] = useState<'both' | 'right' | 'left'>('both');
  const [instrument, setInstrument] = useState<ListenInstrument>(LISTEN_OF[myInst]);
  const [anyOctave, setAnyOctave] = useState(false);
  const [practicing, setPracticing] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [status, setStatus] = useState<'waiting' | 'correct' | 'wrong' | 'done'>('waiting');
  const [heard, setHeard] = useState<number[]>([]);
  const [zoom, setZoom] = useState(0.8);
  // Cambiar «Yo toco» cambia con qué se practica y la vista de la obra.
  useEffect(() => {
    setInstrument(LISTEN_OF[myInst]);
    setView(DEFAULT_VIEW[myInst]);
  }, [myInst]);
  const followerRef = useRef<ScoreFollower | null>(null);
  const osmdRef = useRef<OpenSheetMusicDisplay | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const sheetBoxRef = useRef<HTMLDivElement | null>(null);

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

  // Para qué instrumento es cada partitura (título, carpeta y lo que hay dentro).
  const tagsOf = useScoreTags(library);
  const openMeta = library.find((m) => m.id === openId) ?? null;

  /* ---------- Navegación: la biblioteca o una obra abierta, nunca las dos ---------- */
  const listScroll = useRef(0);
  const mainEl = () => document.querySelector('main.workspace-main') as HTMLElement | null;
  const openItem = (id: string) => {
    if (!openId) listScroll.current = mainEl()?.scrollTop ?? 0;
    setOpenId(id);
    setView(DEFAULT_VIEW[myInst]);
    requestAnimationFrame(() => mainEl()?.scrollTo({ top: 0 }));
  };
  const backToList = useCallback(() => {
    stopAllPlayback();
    setOpenId(null);
    setReturnSong(null);
    setReturnTo(null);
    requestAnimationFrame(() => mainEl()?.scrollTo({ top: listScroll.current }));
  }, []);

  // Otra página (Obras, Explorar, un vídeo) pide abrir una partitura concreta.
  useEffect(() => {
    if (requested?.id) {
      setOpenId(requested.id);
      setView(requested.view ?? DEFAULT_VIEW[myInst]);
      setReturnSong(requested.returnSongId ?? null);
      setReturnTo(requested.returnTo ?? null);
      requestAnimationFrame(() => mainEl()?.scrollTo({ top: 0 }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requested]);

  // Esc vuelve atrás (solo con esta pestaña a la vista).
  useEffect(() => {
    if (!active || !openId) return;
    const onKey = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      if (ev.key === 'Escape' && !document.fullscreenElement && !(target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) goBack();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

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
        const read = openMeta.kind === 'musicxml' ? pages : repairOmrPages(pages, { treble: TREBLE_HINT.test(`${openMeta.title} ${openMeta.source}`) });
        const merged = read.length > 1 ? mergeMusicXml(read) : read[0]!;
        const parsed = parseMusicXml(merged);
        if (!parsed.title) parsed.title = openMeta.title;
        const breakdown = analyzeScore(parsed);
        const [beats, beatType] = breakdown.timeSignature.split('/').map(Number);
        const xml = prepareForDisplay(merged, parsed.title, parsed.meterCorrected && beats && beatType ? { beats, beatType } : null);
        if (cancelled) return;
        setScore({ xml, score: parsed, breakdown });
        // La parte que más se parece a tu instrumento.
        const info = instrumentInfo(myInst);
        const pi = parsed.parts.findIndex((p) => info.match.test(p.name));
        setPart(pi >= 0 ? pi : 0);
        setHand('both');
        setInstrument(LISTEN_OF[myInst]);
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, openId, openMeta?.status, openMeta?.kind]);

  /* ---------- Reloj compartido por todas las vistas ---------- */
  const clock = useMemo(() => (score ? scoreClock(score.score, score.breakdown) : null), [score]);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const posRef = useRef(0);
  const playFrom = useRef<{ from: number; rate: number } | null>(null);
  const [posLabel, setPosLabel] = useState(0);
  const getPosition = useCallback(() => {
    const p = playFrom.current;
    const t = player.sequencePosition;
    if (p && t !== null) posRef.current = p.from + t * p.rate;
    return posRef.current;
  }, [player]);
  const pianoHand = hand === 'right' ? [1] : hand === 'left' ? [2] : null;

  const stopPlayback = useCallback(() => {
    getPosition();
    playFrom.current = null;
    player.stop();
    setPlaying(false);
  }, [getPosition, player]);

  const play = useCallback(
    async (from = posRef.current) => {
      if (!score || !clock) return;
      player.stop();
      if (from >= clock.total - 0.05) from = 0;
      posRef.current = from;
      // Suena la obra entera, «tocada»: matices, reguladores, acentos, pedal, rit. y calderones de la partitura
      // (antes: todas las notas igual de fuertes, a metrónomo y sin pedal).
      const notes = performScore(score.score, { secAt: clock.secAt })
        .filter((n) => n.start + n.duration > from + 0.02)
        .map((n) => ({ midi: n.midi, start: Math.max(0, n.start - from) / rate, duration: (n.start + n.duration - Math.max(n.start, from)) / rate, velocity: n.velocity }));
      await player.playPerformance(notes);
      playFrom.current = { from, rate };
      setPlaying(true);
    },
    [score, clock, player, rate],
  );
  const togglePlay = useCallback(() => {
    if (playing) stopPlayback();
    else void play();
  }, [playing, play, stopPlayback]);
  const seek = useCallback(
    (t: number) => {
      posRef.current = Math.max(0, t);
      if (playing) void play(posRef.current);
      else setPosLabel(posRef.current);
    },
    [playing, play],
  );
  // Al cambiar la velocidad sonando, se sigue desde donde iba.
  useEffect(() => {
    if (playing) void play(getPosition());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rate]);
  // Fin de la obra y reloj visible.
  useEffect(() => {
    if (!playing) return;
    let started = false;
    let raf = 0;
    let lastLabel = 0;
    const tick = () => {
      const t = player.sequencePosition;
      if (t === null) {
        if (started) {
          playFrom.current = null;
          setPlaying(false);
          posRef.current = 0;
          setPosLabel(0);
          return;
        }
      } else started = true;
      const now = performance.now();
      if (now - lastLabel > 250) {
        lastLabel = now;
        setPosLabel(getPosition());
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, player, getPosition]);

  /* ---------- Partitura (OSMD) ---------- */
  useEffect(() => {
    const el = sheetRef.current;
    if (!el || !score) return;
    el.innerHTML = '';
    const osmd = new OpenSheetMusicDisplay(el, {
      autoResize: true,
      backend: 'svg',
      drawTitle: true,
      drawComposer: true,
      // Nunca dejar que OSMD desplace la ventana: el seguimiento lo hace la caja de la partitura (ver followCursor).
      followCursor: false,
      cursorsOptions: [{ type: 0, color: '#a8c8e8', alpha: 0.45, follow: false }],
    });
    osmdRef.current = osmd;
    let alive = true;
    osmd
      .load(score.xml)
      .then(() => {
        if (!alive) return;
        osmd.zoom = zoom;
        // Oculta (se abrió en otra vista) no tiene ancho: se dibuja al enseñarla.
        if (!el.offsetParent) return;
        osmd.render();
        osmd.cursor.show();
      })
      .catch((e: unknown) => setLoadError(`No se pudo dibujar: ${e instanceof Error ? e.message : String(e)}`));
    return () => {
      alive = false;
      osmdRef.current = null;
      try {
        osmd.setOptions({ autoResize: false });
        osmd.clear();
      } catch {
        /* ya liberada */
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [score]);

  useEffect(() => {
    const osmd = osmdRef.current;
    if (!osmd || !osmd.IsReadyToRender()) return;
    osmd.zoom = zoom;
    if (sheetRef.current?.offsetParent) osmd.render();
  }, [zoom]);
  // La partitura se dibuja con el ancho de su caja: si estaba oculta (otra vista), se redibuja al volver.
  useEffect(() => {
    if (view !== 'sheet') return;
    const osmd = osmdRef.current;
    if (osmd?.IsReadyToRender()) requestAnimationFrame(() => {
      try {
        osmd.render();
        osmd.cursor.show();
        lastLine.current = -1;
      } catch {
        /* aún cargando */
      }
    });
  }, [view]);

  const octaveDown = useMemo(() => {
    if (!score || (instrument !== 'electric' && instrument !== 'acoustic')) return false;
    const midis = score.score.parts[part]?.notes.map((n) => n.midi) ?? [];
    return midis.length > 0 && Math.min(...midis) - 12 >= 40 && Math.max(...midis) - 12 <= 88;
  }, [score, part, instrument]);

  const steps: PracticeStep[] = useMemo(() => {
    if (!score) return [];
    return practiceSteps(score.score, { part, staves: pianoHand ?? [], transpose: octaveDown ? -12 : 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [score, part, hand, octaveDown]);

  /** Lleva el cursor de la partitura a un paso; la caja sigue al cursor solo si cambia de renglón. */
  const lastLine = useRef(-1);
  const cursorAt = useRef(-1);
  const moveCursor = useCallback(
    (index: number) => {
      const osmd = osmdRef.current;
      const step = steps[index];
      if (!osmd || !step || !score || cursorAt.current === index) return;
      cursorAt.current = index;
      const measureStart = score.score.measures[step.measure]?.start ?? 0;
      const rel = step.start - measureStart;
      const cursor = osmd.cursor;
      const it = cursor.iterator;
      const position = () => ({ m: it.CurrentMeasureIndex, r: (it.currentTimeStamp.RealValue - (it.CurrentMeasure?.AbsoluteTimestamp.RealValue ?? 0)) * 4 });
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
      const el = cursor.cursorElement as HTMLElement | undefined;
      const box = sheetBoxRef.current;
      if (!el || !box || view !== 'sheet') return;
      const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
      if (Math.abs(top - lastLine.current) > 8) {
        lastLine.current = top;
        const inView = top > box.scrollTop + 20 && top + el.clientHeight < box.scrollTop + box.clientHeight - 20;
        if (!inView || top > box.scrollTop + box.clientHeight * 0.55) box.scrollTo({ top: Math.max(0, top - box.clientHeight * 0.2), behavior: 'smooth' });
      }
    },
    [steps, score, view],
  );
  useEffect(() => {
    cursorAt.current = -1;
  }, [steps, view, zoom]);

  // Mientras suena, el cursor va con la música (solo en la vista Partitura y sin practicar).
  useEffect(() => {
    if (!playing || view !== 'sheet' || practicing || !clock) return;
    let raf = 0;
    const tick = () => {
      const beat = clock.beatAt(getPosition());
      let lo = 0;
      let hi = steps.length - 1;
      let i = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (steps[mid]!.start <= beat + 1e-3) {
          i = mid;
          lo = mid + 1;
        } else hi = mid - 1;
      }
      if (i >= 0) moveCursor(i);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, view, practicing, clock, steps, moveCursor, getPosition]);

  /* ---------- Práctica nota a nota con el micro (Partitura y Tablatura) ---------- */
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
        const s = steps[st.index];
        if (s && clock) posRef.current = clock.secAt(s.start);
      }
    },
    [moveCursor, steps, clock],
  );
  const input = useInstrumentInput(instrument, onAnalysis);

  const startPractice = async (from = 0) => {
    stopPlayback();
    followerRef.current = new ScoreFollower(steps, { instrument, anyOctave });
    followerRef.current.goTo(from);
    setStepIndex(from);
    setStatus('waiting');
    setHeard([]);
    setPracticing(true);
    osmdRef.current?.cursor.reset();
    cursorAt.current = -1;
    lastLine.current = -1;
    moveCursor(from);
    const s = steps[from];
    if (s && clock) posRef.current = clock.secAt(s.start);
    if (!input.listening) await input.start();
  };
  const stopPractice = () => {
    input.stop();
    setPracticing(false);
  };

  // Al salir de la obra o de la pestaña: se para todo.
  useEffect(() => {
    if (active && openId) return;
    followerRef.current = null;
    setPracticing(false);
    input.stop();
    stopPlayback();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, openId]);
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
  // Otra obra: desde el principio.
  useEffect(() => {
    stopPlayback();
    posRef.current = 0;
    setPosLabel(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [score]);

  /* ---------- Lo que ven Piano y Tablatura ---------- */
  const fallNotes = useMemo(() => {
    if (!score || !clock) return [];
    const p = score.score.parts[part];
    const twoStaves = (p?.staves ?? 1) >= 2;
    return soundingNotes(score.score, [part], null).map(
      (n) => (twoStaves ? [clock.secAt(n.start), clock.secAt(n.end), n.midi, 0.8, n.staff === 2 ? 0 : 1] : [clock.secAt(n.start), clock.secAt(n.end), n.midi, 0.8]) as [number, number, number, number] | [number, number, number, number, 0 | 1],
    );
  }, [score, clock, part]);
  const tabTuning = useMemo(() => {
    if (instrument === 'violin') return 'violin';
    if (instrument === 'bass') return 'bass';
    if (instrument === 'ukulele') return 'ukulele';
    if (instrument === 'charango') return 'charango';
    return TUNING_OF[myInst] === 'guitar' || instrument === 'acoustic' || instrument === 'electric' ? 'guitar' : TUNING_OF[myInst];
  }, [instrument, myInst]);
  const tabEvents = useMemo(() => {
    if (!score || !clock) return [];
    const ev = scoreEvents(score.score, part, pianoHand ?? undefined).map((e) => (octaveDown ? { ...e, midis: e.midis.map((m) => m - 12) } : e));
    return uniformEvents(score.score, ev, clock.beatsPerBar);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [score, clock, part, hand, octaveDown]);

  const sendProgression = (chords: Chord[]) => {
    try {
      localStorage.setItem(SHARED_PROGRESSION_KEY, JSON.stringify({ title: `Acordes de «${score?.breakdown.title || openMeta?.title}»`, chords, pending: true }));
    } catch {
      /* sin almacenamiento */
    }
    onOpenProgressions();
  };

  /** Manda la parte (o la mano) a Tablaturas para editarla y guardarla. */
  const openAsTab = () => {
    if (!score || !onOpenTabs) return;
    const [beats] = score.breakdown.timeSignature.split('/').map(Number);
    const req: TabRequest = { title: score.breakdown.title || openMeta?.title || 'Partitura', events: scoreEvents(score.score, part, pianoHand ?? undefined), beats: beats || 4, tempo: score.breakdown.tempo, tuningId: tabTuning, returnTo: 'sheets' };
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

  function goBack() {
    if (returnTo === 'videos' && onReturnVideos) {
      backToList();
      onReturnVideos();
    } else if (returnTo === 'works' && onReturnWorks) {
      backToList();
      onReturnWorks();
    } else if (returnSong && onReturnExplore) {
      const id = returnSong;
      backToList();
      onReturnExplore(id);
    } else backToList();
  }

  if (!bridge) {
    return (
      <div className="panel">
        <h2>Partituras</h2>
        <p className="hint">Esta función necesita la app de escritorio: lee PDF con un programa instalado en tu PC.</p>
      </div>
    );
  }

  const info = instrumentInfo(myInst);
  const working = library.filter((m) => m.status === 'converting' || m.status === 'pending').length;
  const shown = library.filter((m) => (!filter || m.title.toLowerCase().includes(filter.toLowerCase())) && (!onlyMine || tagsOf(m).includes(myInst)));
  const step = steps[stepIndex] ?? null;
  const hard = followerRef.current?.hardestMeasures() ?? [];
  const finished = practicing && stepIndex >= steps.length && steps.length > 0;
  const b = score?.breakdown;
  const partInfo = score?.score.parts[part];
  const isPianoPart = (partInfo?.staves ?? 1) >= 2;
  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const backLabel = returnTo === 'videos' ? '← Volver al vídeo' : returnTo === 'works' ? `← Obras ${info.of}` : returnSong ? '← Volver a la canción' : '← Partituras';

  /* ============================ Biblioteca ============================ */
  if (!openId) {
    return (
      <div className="panel sheet-panel">
        <div className="lib-head">
          <div>
            <h2>Partituras</h2>
            <p className="hint" style={{ margin: 0 }}>
              PDF, foto o MusicXML convertidos en notas. Al abrir una se ve como partitura, piano, tablatura o acordes, con un solo ▶.
            </p>
          </div>
          <div className="spacer" />
          <button className="btn" onClick={() => void bridge.add()}>＋ Añadir partitura</button>
          <button className="btn ghost" onClick={() => void importDesktop()}>Importar del escritorio</button>
          <button className="btn ghost" onClick={() => void bridge.reveal()} title="Lo que dejes en esta carpeta se lee solo">Carpeta</button>
        </div>
        {tools && !tools.audiveris && <p className="notice-warn">Falta el lector de PDF (Audiveris): solo se pueden abrir archivos MusicXML.</p>}
        {notice && <p className="muted" style={{ fontSize: 13 }}>{notice}</p>}
        <div className="lib-filters">
          <div className="seg seg-small" role="group" aria-label="Qué partituras">
            <button className={onlyMine ? 'active' : ''} onClick={() => setOnlyMine(true)}>
              <InstIcon id={myInst} /> Para {info.label.toLowerCase()}
            </button>
            <button className={!onlyMine ? 'active' : ''} onClick={() => setOnlyMine(false)}>Todas ({library.length})</button>
          </div>
          {working > 0 && <span className="muted" style={{ fontSize: 13 }}>Leyendo {working} partitura{working > 1 ? 's' : ''}…</span>}
          <div className="spacer" />
          <input type="text" placeholder="Buscar obra o compositor…" value={filter} onChange={(e) => setFilter(e.target.value)} style={{ width: 240 }} />
        </div>
        <div className="lib-grid">
          {shown.length === 0 && <p className="muted">{library.length ? 'Ninguna coincide. Prueba con «Todas».' : 'Aún no hay partituras. Pulsa «＋ Añadir partitura».'}</p>}
          {shown.map((m) => {
            const t = splitTitle(m.title);
            const insts = tagsOf(m);
            return (
              <div key={m.id} className={`lib-card status-${m.status}`}>
                <button className="lib-card-main" onClick={() => openItem(m.id)} disabled={m.status !== 'ready'} title={m.source}>
                  <span className="lib-card-icons">{insts.length ? insts.slice(0, 3).map((i) => <InstIcon key={i} id={i} />) : <span className="lib-any">{m.status === 'ready' ? 'Instrumento sin reconocer' : ''}</span>}</span>
                  <strong>{t.name}</strong>
                  <span className="muted">{t.composer}{t.tag ? ` · ${t.tag}` : ''}</span>
                  <span className={`lib-status ${m.status}`}>
                    {m.status === 'converting' ? m.progress || STATUS_TEXT[m.status] : m.status === 'ready' ? (m.failedPages.length ? `Falta la página ${m.failedPages.join(', ')}` : 'Abrir') : STATUS_TEXT[m.status]}
                    {m.status === 'failed' && m.error ? ` · ${m.error}` : ''}
                  </span>
                </button>
                <div className="lib-card-actions">
                  {m.status === 'failed' && <button className="btn ghost small" onClick={() => void bridge.retry(m.id)}>Reintentar</button>}
                  <button className="btn ghost small" onClick={() => void bridge.openOriginal(m.id)} title="Abrir el archivo original">Original</button>
                  <button className="btn ghost small" onClick={() => void bridge.remove(m.id).catch((e: unknown) => setNotice(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)))} aria-label={`Quitar ${m.title}`}>×</button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  /* ============================ Obra abierta ============================ */
  // Solo las vistas de tu instrumento, la suya primero (piano: cascada; cuerdas: tablatura; violín y voz: partitura).
  const VIEWS_OF: Record<MyInstrument, SheetView[]> = {
    piano: ['piano', 'sheet', 'chords', 'info'],
    guitar: ['tab', 'sheet', 'chords', 'info'],
    bass: ['tab', 'sheet', 'chords', 'info'],
    ukulele: ['tab', 'sheet', 'chords', 'info'],
    violin: ['sheet', 'tab', 'info'],
    voice: ['sheet', 'info'],
  };
  const views = VIEWS_OF[myInst].map((id) => VIEWS.find((v) => v.id === id)!).filter((v) => v.id !== 'chords' || (b?.progression.length ?? 0) > 0);
  return (
    <div className="panel sheet-panel sheet-work">
      <div className="work-head">
        <div className="work-head-row">
          <button className="btn small" onClick={goBack}>{backLabel}</button>
          <div className="work-title">
            <strong>{b?.title || openMeta?.title || ''}</strong>
            {b?.composer && <span className="muted">{b.composer}</span>}
          </div>
          <div className="spacer" />
          {b && (
            <div className="work-chips">
              <span>{b.keyName}</span>
              <span>{b.timeSignature}</span>
              <span>{Math.round(b.tempo)} BPM{b.tempoWritten ? '' : '*'}</span>
              <span title={b.difficultyText}>{'★'.repeat(b.difficulty)}<i>{'★'.repeat(5 - b.difficulty)}</i></span>
            </div>
          )}
        </div>
        {score && b && (
          <div className="work-head-row">
            <div className="seg" role="tablist" aria-label="Vista">
              {views.map((v) => (
                <button key={v.id} role="tab" aria-selected={view === v.id} className={view === v.id ? 'active' : ''} onClick={() => setView(v.id)}>{v.label}</button>
              ))}
            </div>
            <div className="spacer" />
            {score.score.parts.length > 1 && (
              <select value={part} onChange={(e) => setPart(Number(e.target.value))} aria-label="Parte que tocas" title="La parte que se ve en Piano y Tablatura y la que practicas">
                {score.score.parts.map((p, i) => (
                  <option key={p.id} value={i}>{p.name || `Parte ${i + 1}`}</option>
                ))}
              </select>
            )}
            {isPianoPart && view !== 'piano' && (
              <select value={hand} onChange={(e) => setHand(e.target.value as typeof hand)} aria-label="Mano">
                <option value="both">Las dos manos</option>
                <option value="right">Mano derecha</option>
                <option value="left">Mano izquierda</option>
              </select>
            )}
            <div className="work-transport">
              <button className="tb-icon" onClick={() => seek(0)} title="Al principio" aria-label="Al principio">⏮</button>
              <button className="btn small work-play" onClick={togglePlay} disabled={practicing}>{playing ? '❚❚ Pausa' : '▶ Escuchar'}</button>
              <span className="work-time">{fmt(posLabel)} / {fmt(clock?.total ?? 0)}</span>
              <select value={rate} onChange={(e) => setRate(Number(e.target.value))} aria-label="Velocidad" title="Velocidad (no cambia el tono)">
                {[0.5, 0.75, 1, 1.25].map((r) => <option key={r} value={r}>{r === 1 ? 'Velocidad normal' : `${Math.round(r * 100)} %`}</option>)}
              </select>
            </div>
          </div>
        )}
        {!score && !loadError && (
          <p className="muted" style={{ margin: '6px 0 0' }}>
            {openMeta && openMeta.status !== 'ready' ? (
              <>
                {STATUS_TEXT[openMeta.status] ?? openMeta.status}{openMeta.error ? `: ${openMeta.error}` : ''}
                {openMeta.status === 'failed' && <button className="btn ghost small" style={{ marginLeft: 8 }} onClick={() => void bridge.retry(openMeta.id)}>Reintentar</button>}
              </>
            ) : !openMeta && library.length ? 'Esta partitura ya no está en la biblioteca.' : 'Abriendo…'}
          </p>
        )}
      </div>
      {loadError && <p className="notice-warn">{loadError}</p>}

      {score && b && (
        <>
          {/* Práctica nota a nota con el micro: en Partitura y Tablatura (el Piano tiene la suya). */}
          {(view === 'sheet' || view === 'tab') && (
            <div className="card work-practice">
              <div className="row">
                <strong>Practicar nota a nota</strong>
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
                  <button className="btn" onClick={() => void startPractice(0)} disabled={!steps.length}>🎤 Empezar a practicar</button>
                )}
              </div>
              {input.error && <p className="notice-warn">{input.error}</p>}
              {practicing && step && (
                <div className={`sheet-now status-${status}`} aria-live="polite">
                  <div>
                    <span className="listen-eyebrow">Compás {step.label} · {stepIndex + 1} de {steps.length}</span>
                    <span className="sheet-target">{step.midis.map(noteName).join(' · ')}</span>
                    <span className="muted">{step.midis.length === 1 ? whereToPlay(step.midis[0]!, instrument) : `${step.midis.length} notas a la vez`}</span>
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
              {!practicing && <p className="muted" style={{ fontSize: 13, margin: '6px 0 0' }}>La marca no avanza hasta que suena bien la nota (o el acorde) que toca.</p>}
            </div>
          )}

          {/* La partitura sigue montada aunque se vea otra vista: así no se vuelve a dibujar ni pierde su cursor. */}
          <div className="work-sheet" style={{ display: view === 'sheet' ? undefined : 'none' }}>
            <div className="row work-sheet-bar">
              <span className="muted" style={{ fontSize: 13 }}>Tamaño</span>
              <button className="btn ghost small" onClick={() => setZoom((z) => Math.max(0.4, +(z - 0.1).toFixed(2)))}>−</button>
              <button className="btn ghost small" onClick={() => setZoom((z) => Math.min(1.6, +(z + 0.1).toFixed(2)))}>＋</button>
              <span className="muted" style={{ fontSize: 12 }}>La partitura se desplaza sola, renglón a renglón, mientras suena.</span>
            </div>
            <div className="sheet-box" ref={sheetBoxRef}>
              <div className="sheet-view" ref={sheetRef} />
            </div>
          </div>

          {view === 'piano' && (
            fallNotes.length ? (
              <PianoFall notes={fallNotes} exact ownClock bars={clock!.bars} getPosition={getPosition} playing={playing} onTogglePlay={togglePlay} onSeek={seek} rate={rate} />
            ) : (
              <p className="muted">Esta parte no tiene notas.</p>
            )
          )}

          {view === 'tab' && clock && (
            <div className="card work-tab">
              <div className="row" style={{ marginBottom: 8 }}>
                <strong>Tablatura de {tabTuning === 'guitar' ? 'guitarra' : tabTuning === 'bass' ? 'bajo' : tabTuning === 'violin' ? 'violín (cuerda · semitonos)' : tabTuning}</strong>
                <span className="muted" style={{ fontSize: 13 }}>Pulsa un compás para ir ahí.</span>
                <div className="spacer" />
                {onOpenTabs && <button className="btn ghost small" onClick={openAsTab} title="Para editarla, imprimirla o guardarla">Editar en Tablaturas</button>}
              </div>
              {tabEvents.length ? (
                <FollowTab events={tabEvents} tuningId={tabTuning} bars={clock.bars} position={posRef.current} getPosition={getPosition} onSeek={seek} beatsPerBar={clock.beatsPerBar} />
              ) : (
                <p className="muted">Esta parte no tiene notas.</p>
              )}
            </div>
          )}

          {view === 'chords' && clock && (
            <div className="card">
              <div className="row">
                <strong>Acordes por compás</strong>
                <span className="muted" style={{ fontSize: 13 }}>Pulsa uno para escuchar desde ahí.</span>
                <div className="spacer" />
                <button className="btn small" onClick={() => sendProgression(b.progression)}>Tocarlos en Progresiones</button>
              </div>
              <div className="sheet-chords" style={{ marginTop: 10 }}>
                {b.chords.map((c, i) => (
                  <button key={i} className="sheet-chord" title={`Compás ${c.label}`} onClick={() => seek(clock.secAt(c.start))}>
                    <small>{c.label}</small>
                    {c.chord ? chordSymbol(c.chord) : '·'}
                  </button>
                ))}
              </div>
              <p className="muted" style={{ fontSize: 13, margin: '10px 0 0' }}>
                Progresión: {b.progression.slice(0, 16).map(chordSymbol).join(' – ')}{b.progression.length > 16 ? '…' : ''}
              </p>
              <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>Se deducen de las notas escritas: en una melodía sola son una sugerencia de armonía.</p>
            </div>
          )}

          {view === 'info' && (
            <div className="card">
              <div className="sheet-facts">
                <span><b>Tonalidad</b>{b.keyName}</span>
                <span><b>Compás</b>{b.timeSignature}{b.meterCorrected ? ' (corregido)' : ''}</span>
                <span><b>Tempo</b>{Math.round(b.tempo)} BPM{b.tempoWritten ? '' : ' (supuesto)'}</span>
                <span><b>Duración</b>{fmt(clock?.total ?? b.seconds)}</span>
                <span><b>Compases</b>{b.measures}</span>
                <span><b>Notas</b>{b.notes}</span>
                <span><b>Dificultad</b>{'★'.repeat(b.difficulty)}{'☆'.repeat(5 - b.difficulty)} {b.difficultyText}</span>
              </div>
              <h4 style={{ margin: '14px 0 6px' }}>Partes</h4>
              <ul className="work-parts">
                {b.parts.map((p, i) => (
                  <li key={i}>
                    <b>{p.name || `Parte ${i + 1}`}</b>{p.staves > 1 ? ' · dos pentagramas (dos manos)' : ''} · {p.notes} notas{p.low !== null ? `, de ${noteName(p.low)} a ${noteName(p.high!)}` : ''}
                  </li>
                ))}
              </ul>
              <h4 style={{ margin: '14px 0 6px' }}>¿Con qué se puede tocar?</h4>
              <p className="muted" style={{ fontSize: 13, margin: 0 }}>
                Cabe entera en: {b.fits.filter((f) => f.outside === 0).map((f) => f.label).join(', ') || '—'}
                {b.fits.some((f) => f.outside > 0) && <> · se sale del registro en {b.fits.filter((f) => f.outside > 0).map((f) => `${f.label} (${f.outside} notas)`).join(', ')}: al practicar marca «Vale cualquier octava».</>}
              </p>
              <div className="row" style={{ marginTop: 12 }}>
                <button className="btn ghost small" onClick={() => void bridge.openOriginal(openMeta!.id)}>Abrir el original</button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function InstIcon({ id, size = 16 }: { id: MyInstrument; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={INSTRUMENT_PATH[id]} />
    </svg>
  );
}
