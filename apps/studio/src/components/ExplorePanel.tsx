import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type Chord,
  type FrameAnalysis,
  type Key,
  type ListenInstrument,
  type Melody,
  type PracticeStep,
  type SongbookEntry,
  ChordTracker,
  ProgressionPractice,
  SONGBOOK,
  ScoreFollower,
  barChordSegments,
  simplifyChord,
  transposeSymbol,
  chordSheetToChordPro,
  chordSheetToText,
  chord as makeChord,
  chordSymbol,
  chroma,
  fingerTab,
  fromMidi,
  noteToString,
  parseChordSymbol,
  parseSectionsText,
  sectionsToText,
  songChordSymbols,
  songMelody,
  songTimeline,
  spellPitchClass,
  tuningById,
} from '@imelody/core';
import { usePlayer, stopAllPlayback, STOP_PLAYBACK_EVENT } from '../usePlayer';
import { useInstrumentInput } from '../useInstrumentInput';
import { desktop, type ScoreMeta } from '../desktop';
import { loadLibraryScore, scoreEvents } from '../scoreLoader';
import { type UserSong, USER_SONGS_EVENT, keySymbol, loadUserSongs, newSongId, removeUserSong, saveUserSongs, upsertUserSong } from '../userSongs';
import { DIAGRAM_INSTRUMENTS, type DiagramKind, InstrumentChord } from './InstrumentChord';
import { SHARED_PROGRESSION_KEY } from './ProgressionPanel';
import { TAB_REQUEST_KEY, type TabRequest } from './TabsPanel';
import { TabView } from './TabView';
import { ChordFollow, strumTokens } from './ChordFollow';
import { SongParts } from './SongParts';
import { SectionCardFlat } from './SectionCard';
import { VideoInstruments } from './VideoInstruments';
import { LyricsChords, useLyrics } from './LyricsChords';
import { ChordSheetView } from './ChordSheetView';
import { useVideoSong } from '../useVideoSong';
import { SmoothFill } from './SmoothBar';

type Kind = Exclude<DiagramKind, null>;
/** Del diagrama al nombre del cancionero y a lo que escucha la práctica. */
const GOOD_FOR: Record<Kind, string> = { guitar: 'guitar', ukelele: 'ukulele', bass: 'bass', charango: 'charango', violin: 'violin', piano: 'piano' };
const LISTEN: Record<Kind, ListenInstrument> = { guitar: 'acoustic', ukelele: 'ukulele', bass: 'bass', charango: 'charango', violin: 'violin', piano: 'piano' };
const TUNING: Partial<Record<Kind, string>> = { guitar: 'guitar', ukelele: 'ukulele', bass: 'bass', charango: 'charango', violin: 'violin' };
const KNOWN_KEY = 'imelody.explore.known';
const KIND_KEY = 'imelody.explore.instrument';
const DIFF = ['', 'Fácil', 'Intermedia', 'Avanzada'];
const LISTEN_SESSION_KEY = 'imelody.listen.session';
const SONG_TAB_KEY = 'imelody.explore.songTab';
type SongTab = 'chords' | 'lyrics' | 'parts' | 'melody';
const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** Una tarjeta de Explorar: del cancionero, tuya, de un vídeo o una partitura de tu biblioteca. */
type Entry =
  | { origin: 'book'; song: SongbookEntry }
  | { origin: 'user' | 'video' | 'listen'; song: UserSong }
  | { origin: 'score'; meta: ScoreMeta; song: SongbookEntry | null };

const ORIGIN_LABEL: Record<Entry['origin'], string> = { book: '', user: 'Tuya', listen: 'Tuya', video: 'De un vídeo', score: 'Partitura' };

/**
 * Los apartados de Explorar, según cómo se toca cada cosa (y qué se exporta luego a un DAW):
 * canciones = acordes para acompañar; obras = notas escritas; progresiones = ciclos de acordes.
 */
type Category = 'songs' | 'works' | 'exercises';
const CATEGORIES: { id: Category; label: string; hint: string }[] = [
  { id: 'songs', label: 'Canciones', hint: 'Para acompañar con acordes: el cancionero, las tuyas y las que salen de tus vídeos.' },
  {
    id: 'works',
    label: 'Obras y partituras',
    hint: 'Piezas escritas nota a nota (clásica y tus partituras): se tocan leyendo la melodía. Si una obra tiene armonía, se muestra aparte, solo para acompañar.',
  },
  // Las progresiones de práctica (ii–V–I, blues, cadencia andaluza, J-pop…) están en la pestaña Progresiones.
];
const CATEGORY_KEY = 'imelody.explore.category';

/** Una partitura de la biblioteca ya abierta: si es una sola línea melódica, no tiene acordes que acompañar. */
type ScoreSong = SongbookEntry & { melodic?: boolean; partsText?: string };

function categoryOf(e: Entry): Category {
  if (e.origin === 'score') return 'works';
  if (e.origin !== 'book') return 'songs';
  if (/Ejercicio/.test(e.song.artist)) return 'exercises';
  if (/Clásica/i.test(e.song.genre)) return 'works';
  return 'songs';
}

/** Los estilos, agrupados (el cancionero tiene decenas de géneros sueltos). */
const FAMILIES: { id: string; label: string; test: RegExp }[] = [
  { id: 'rockroll', label: 'Blues y rock and roll', test: /rock and roll|^blues|rhythm and blues|doo-wop/i },
  { id: 'japan', label: 'Japonesa y anime', test: /j-pop|japonesa|anime/i },
  { id: 'latin', label: 'Latina y flamenco', test: /latin|regguet|reguet|son |son$|cubano|mexican|jarocho|flamenco|cha-cha|bossa|reggae/i },
  { id: 'kids', label: 'Infantil y tradicional', test: /infantil|navidad|celebraci|tradicional|gospel/i },
  { id: 'jazz', label: 'Jazz', test: /jazz/i },
  { id: 'folk', label: 'Folk y country', test: /folk|country/i },
  { id: 'electro', label: 'Electrónica, disco y funk', test: /electr|disco|synth|funk/i },
  { id: 'ballad', label: 'Baladas y soul', test: /balada|soul/i },
  { id: 'rock', label: 'Rock', test: /rock|grunge|punk|britpop/i },
  { id: 'pop', label: 'Pop', test: /pop/i },
];
function familyOf(genre: string): string {
  // Manda el primer género («Pop / rock» es pop; «Rock / country», rock).
  const first = genre.split('/')[0]!.trim();
  return (FAMILIES.find((f) => f.test.test(first)) ?? FAMILIES.find((f) => f.test.test(genre)))?.id ?? 'other';
}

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

/** Tonalidad de la canción transportada, para escribir bien sostenidos y bemoles. */
function songKey(song: SongbookEntry, semis: number): Key {
  const c = parseChordSymbol(song.key) ?? parseChordSymbol('C')!;
  const pc = (chroma(c.root) + semis + 120) % 12;
  const mode = c.type === 'minor' ? 'minor' : 'major';
  return { tonic: spellPitchClass(pc, { tonic: c.root, mode }), mode };
}

/** Un acorde del cancionero, transportado `semis` semitonos. */
function transposed(symbol: string, semis: number, k: Key): Chord | null {
  const c = parseChordSymbol(symbol);
  if (!c) return null;
  if (!semis) return c;
  const root = spellPitchClass((chroma(c.root) + semis + 120) % 12, k);
  const out = makeChord(root, c.type);
  return c.bass ? { ...out, bass: spellPitchClass((chroma(c.bass) + semis + 120) % 12, k) } : out;
}

/** Una partitura de la biblioteca como canción de Explorar: sus acordes compás a compás. */
async function songFromScore(meta: ScoreMeta): Promise<ScoreSong> {
  const loaded = await loadLibraryScore(meta);
  const b = loaded.breakdown;
  const beats = Number(b.timeSignature.split('/')[0]) || 4;
  const byMeasure = new Map<number, string[]>();
  for (const c of b.chords) {
    if (!c.chord) continue;
    const list = byMeasure.get(c.measure) ?? [];
    list.push(chordSymbol(c.chord));
    byMeasure.set(c.measure, list);
  }
  const bars: string[] = [];
  let previous = '';
  for (let m = 0; m < b.measures; m++) {
    const list = byMeasure.get(m);
    const bar = list?.length ? list.join(' ') : previous;
    if (!bar) continue;
    bars.push(bar);
    previous = list?.[list.length - 1] ?? previous;
  }
  const sections = [];
  for (let i = 0; i < bars.length; i += 8) sections.push({ name: `Compases ${i + 1}–${Math.min(bars.length, i + 8)}`, bars: bars.slice(i, i + 8) });
  return {
    id: `score-${meta.id}`,
    title: b.title || meta.title,
    artist: b.composer || 'Tu biblioteca de partituras',
    genre: 'Partitura',
    key: keySymbol(b.key),
    tempo: Math.round(b.tempo),
    beats,
    difficulty: b.difficulty <= 2 ? 1 : b.difficulty <= 3 ? 2 : 3,
    sections,
    goodFor: b.fits.filter((f) => f.outside === 0).map((f) => f.id),
    publicDomain: false,
    // Una línea melódica (violín solo, flauta…) no tiene acordes: los que se deducirían de sus
    // notas no los toca nadie. Con casi siempre una nota por ataque, se trata como melodía.
    melodic: b.maxChord <= 2 || b.meanChord < 1.35,
    partsText: b.parts.map((p) => p.name).filter(Boolean).join(', '),
    tip:
      b.maxChord <= 2 || b.meanChord < 1.35
        ? 'Es una línea melódica escrita nota a nota: se toca leyendo la partitura o la tablatura, no con acordes.'
        : 'La armonía está deducida de las notas de la partitura y sirve para acompañar; la obra se toca leyendo sus notas.',
  };
}

const EMPTY_DRAFT = { id: '', title: '', artist: '', key: 'C', tempo: 90, beats: 4, capo: 0, strum: 'A · A R · R A R', text: 'Estrofa: C G | Am F x2\nEstribillo: F G | C', tip: '' };

export function ExplorePanel({
  onOpenProgressions,
  onOpenTabs,
  onOpenScore,
  request,
  onRequestHandled,
  onReturn,
}: {
  onOpenProgressions: () => void;
  onOpenTabs: () => void;
  /** Abre una partitura en Partituras; `returnSongId` es la canción a la que volver. */
  onOpenScore?: (id: string, returnSongId?: string) => void;
  /** Abrir directamente esta canción (viene de otra pestaña). */
  request?: { id: string; returnTo?: 'videos' | 'progressions' | null } | null;
  onRequestHandled?: () => void;
  onReturn?: (to: 'videos' | 'progressions') => void;
}) {
  const [returnTo, setReturnTo] = useState<'videos' | 'progressions' | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const player = usePlayer();
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<Kind>(() => (DIAGRAM_INSTRUMENTS.some((i) => i.kind === storageGet(KIND_KEY)) ? (storageGet(KIND_KEY) as Kind) : 'guitar'));
  const [difficulty, setDifficulty] = useState(0);
  const [origin, setOrigin] = useState<'all' | 'book' | 'mine' | 'video' | 'score'>('all');
  const [category, setCategory] = useState<Category>(() => (CATEGORIES.some((c) => c.id === storageGet(CATEGORY_KEY)) ? (storageGet(CATEGORY_KEY) as Category) : 'songs'));
  const [family, setFamily] = useState('all');
  useEffect(() => storageSet(CATEGORY_KEY, category), [category]);
  const [onlyKnown, setOnlyKnown] = useState(false);
  const [known, setKnown] = useState<string[]>(() => {
    try {
      const list = JSON.parse(storageGet(KNOWN_KEY) ?? '[]') as unknown;
      return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });
  const [userSongs, setUserSongs] = useState<UserSong[]>(loadUserSongs);
  const [scores, setScores] = useState<ScoreMeta[]>([]);
  /** La biblioteca de partituras ya llegó (una petición de abrir una obra debe esperarla). */
  const [scoresLoaded, setScoresLoaded] = useState(false);
  const [scoreSongs, setScoreSongs] = useState<Record<string, ScoreSong>>({});
  const [openId, setOpenId] = useState<string | null>(null);
  const [loadingScore, setLoadingScore] = useState<string | null>(null);
  const [semis, setSemis] = useState(0);
  const [playingBar, setPlayingBar] = useState(-1);
  const [draft, setDraft] = useState<typeof EMPTY_DRAFT | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const playTimer = useRef(0);

  useEffect(() => storageSet(KIND_KEY, kind), [kind]);
  useEffect(() => storageSet(KNOWN_KEY, JSON.stringify(known)), [known]);
  useEffect(() => {
    const refresh = () => setUserSongs(loadUserSongs());
    window.addEventListener(USER_SONGS_EVENT, refresh);
    const lib = desktop()?.scores;
    if (lib) void lib.list().then((l) => { setScores(l.filter((m) => m.status === 'ready')); setScoresLoaded(true); }).catch(() => setScoresLoaded(true));
    else setScoresLoaded(true);
    return () => window.removeEventListener(USER_SONGS_EVENT, refresh);
  }, []);

  const entries: Entry[] = useMemo(
    () => [
      ...userSongs.map((song) => ({ origin: song.origin, song }) as Entry),
      ...SONGBOOK.map((song) => ({ origin: 'book', song }) as Entry),
      ...scores.map((meta) => ({ origin: 'score', meta, song: scoreSongs[meta.id] ?? null }) as Entry),
    ],
    [userSongs, scores, scoreSongs],
  );
  const idOf = (e: Entry) => (e.origin === 'score' ? `score-${e.meta.id}` : e.song.id);
  const titleOf = (e: Entry) => (e.origin === 'score' ? e.song?.title ?? e.meta.title : e.song.title);

  const allChords = useMemo(() => [...new Set([...SONGBOOK, ...userSongs].flatMap(songChordSymbols))].sort((a, b) => a.localeCompare(b)), [userSongs]);
  const shown = useMemo(
    () =>
      entries
        .filter((e) => {
          const q = query.trim().toLowerCase();
          const text = e.origin === 'score' ? `${e.meta.title} partitura` : `${e.song.title} ${e.song.artist} ${e.song.genre}`;
          if (q && !text.toLowerCase().includes(q)) return false;
          // Buscando, se mira en todos los apartados; si no, solo en el elegido.
          // Las progresiones de estudio viven en Progresiones (se abren aquí solo para practicarlas escuchándote).
    if (categoryOf(e) === 'exercises') return false;
    if (!q && categoryOf(e) !== category) return false;
          if (origin === 'book' && e.origin !== 'book') return false;
          if (origin === 'mine' && !['user', 'listen'].includes(e.origin)) return false;
          if (origin === 'video' && e.origin !== 'video') return false;
          if (origin === 'score' && e.origin !== 'score') return false;
          if (family !== 'all' && (e.origin === 'score' || familyOf(e.song.genre) !== family)) return false;
          if (e.origin !== 'score' || e.song) {
            const s = e.song!;
            if (difficulty && s.difficulty !== difficulty) return false;
            if (onlyKnown && !songChordSymbols(s).every((c) => known.includes(c))) return false;
          } else if (onlyKnown) return false;
          return true;
        })
        .sort((a, b) => {
          const fit = (e: Entry) => (e.origin !== 'score' && e.song.goodFor.includes(GOOD_FOR[kind]) ? 1 : 0);
          const mine = (e: Entry) => (['user', 'video', 'listen'].includes(e.origin) ? 1 : 0);
          return mine(b) - mine(a) || fit(b) - fit(a) || (a.song?.difficulty ?? 2) - (b.song?.difficulty ?? 2);
        }),
    [entries, query, origin, difficulty, onlyKnown, known, kind, category, family],
  );

  const entry = entries.find((e) => idOf(e) === openId) ?? null;

  // Una canción pedida desde otra pestaña (la de un vídeo): se abre directamente.
  useEffect(() => {
    if (!request) return;
    const e = entries.find((x) => idOf(x) === request.id);
    // Una obra de la biblioteca aparece cuando llega la lista de partituras: hay que esperarla.
    if (!e && !scoresLoaded) return;
    if (e) {
      setCategory(categoryOf(e));
      setReturnTo(request.returnTo ?? null);
      void open(e);
    } else setNotice('Esa canción ya no está en Explorar (¿la borraste?). Vuelve a abrir el vídeo para crearla de nuevo.');
    onRequestHandled?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, scoresLoaded]);

  /* ---------- Navegación: la lista o una canción, nunca las dos ---------- */
  const listScroll = useRef(0);
  const mainEl = () => document.querySelector('main.workspace-main') as HTMLElement | null;
  const toTop = () => requestAnimationFrame(() => mainEl()?.scrollTo({ top: 0 }));
  const goTo = (e: Entry) => {
    if (!openId && !draft) listScroll.current = mainEl()?.scrollTop ?? 0;
    // Otra canción: el «Volver al vídeo» era de la anterior.
    if (idOf(e) !== openId) setReturnTo(null);
    if (idOf(e) !== openId) stopAllPlayback();
    void open(e);
    toTop();
  };
  const back = useCallback(() => {
    stopAllPlayback();
    setOpenId(null);
    setDraft(null);
    setReturnTo(null);
    requestAnimationFrame(() => mainEl()?.scrollTo({ top: listScroll.current }));
  }, []);
  const position = entry ? shown.findIndex((e) => idOf(e) === openId) : -1;
  const neighbour = (d: number) => (position >= 0 ? shown[position + d] ?? null : null);
  // Esc vuelve a la lista (si no estás escribiendo).
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      if (ev.key !== 'Escape' || (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      if (draft) cancelDraft();
      else if (openId) back();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, draft, back]);
  const listMode = !openId && !draft;
  /** Salir del editor: a la canción que editabas, o a la lista si era nueva. */
  const cancelDraft = () => (draft?.id ? setDraft(null) : back());
  const song = entry?.song ?? null;
  const key = useMemo(() => (song ? songKey(song, semis) : null), [song, semis]);
  /** El acorde tal como se toca ahora (con el transporte de tono aplicado). */
  const chordOf = useCallback((s: string) => (key ? transposed(s, semis, key) : null), [key, semis]);

  /* ---------- Canción de un vídeo: la grabación original, su letra y sus partituras ---------- */
  const videoId = entry && entry.origin === 'video' ? ((entry.song as UserSong).sourceId ?? null) : null;
  const vs = useVideoSong(videoId);
  // La letra solo se carga al mirarla (si falta, se saca sola, como en el vídeo).
  const [lyricsWanted, setLyricsWanted] = useState(false);
  const lyricsState = useLyrics(vs.status === 'ready' && lyricsWanted ? videoId : null);
  const videoChordLine = useMemo(() => (vs.analysis?.bars?.length ? barChordSegments(vs.analysis.bars, simplifyChord) : []), [vs.analysis]);
  const toggleOriginal = () => {
    // El acompañamiento sintetizado y la grabación no suenan a la vez.
    if (!vs.playing) stopPlay();
    vs.toggle();
  };
  /** Una canción del cancionero que también analizaste de un vídeo (esa sí tiene letra). */
  const videoTwin = useMemo(() => {
    if (!entry || entry.origin !== 'book') return null;
    const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    const t = norm(entry.song.title);
    return entries.find((e) => e.origin === 'video' && t.length > 3 && norm(e.song!.title).includes(t)) ?? null;
  }, [entry, entries]);

  /* ---------- Pestañas de la canción ---------- */
  const [songTab, setSongTab] = useState<SongTab>(() => {
    const v = storageGet(SONG_TAB_KEY);
    return v === 'chords' || v === 'lyrics' || v === 'parts' || v === 'melody' ? v : 'chords';
  });
  const chooseSongTab = (t: SongTab) => {
    setSongTab(t);
    storageSet(SONG_TAB_KEY, t);
  };
  const timeline = useMemo(() => (song ? songTimeline(song) : []), [song]);
  const distinct = useMemo(() => (song && key ? songChordSymbols(song).map((s) => transposed(s, semis, key)).filter((c): c is Chord => !!c) : []), [song, semis, key]);
  const sequence = useMemo(() => {
    if (!song || !key) return [] as Chord[];
    const out: Chord[] = [];
    for (const bar of timeline) for (const c of bar.chords) {
      const ch = transposed(c.symbol, semis, key);
      if (ch && (!out.length || chordSymbol(out[out.length - 1]!) !== chordSymbol(ch))) out.push(ch);
    }
    return out;
  }, [song, key, timeline, semis]);

  const open = async (e: Entry) => {
    const id = idOf(e);
    setOpenId(id);
    if (e.origin === 'score' && !e.song) {
      setLoadingScore(e.meta.title);
      try {
        const s = await songFromScore(e.meta);
        setScoreSongs((m) => ({ ...m, [e.meta.id]: s }));
      } catch (err) {
        setNotice(err instanceof Error ? err.message : String(err));
      } finally {
        setLoadingScore(null);
      }
    }
  };

  /* ---------- Entrenador de velocidad ---------- */
  const [trainer, setTrainer] = useState(false);
  const [startPct, setStartPct] = useState(70);
  const [stepPct, setStepPct] = useState(5);
  const [pct, setPct] = useState(100);
  const [metronome, setMetronome] = useState(false);
  const bpmAt = (p: number) => Math.round(((song?.tempo ?? 90) * p) / 100);

  /* ---------- Acompañamiento: los acordes a tempo, con el compás resaltado ---------- */
  /** Tempo de lo que suena (para saber en qué negra va, con el reloj del propio audio). */
  const playClock = useRef<{ tempo: number } | null>(null);
  const getBeat = useCallback(() => {
    const sp = player.sequencePosition;
    const c = playClock.current;
    return c && sp !== null ? (sp * c.tempo) / 60 : null;
  }, [player]);
  const stopPlay = useCallback(() => {
    player.stop();
    window.clearInterval(playTimer.current);
    playClock.current = null;
    setPlayingBar(-1);
  }, [player]);
  const playAlong = async (atPct = trainer ? startPct : 100) => {
    if (!song || !key) return;
    vs.pause();
    player.stop();
    window.clearInterval(playTimer.current);
    setPct(atPct);
    const tempo = bpmAt(atPct);
    const voicingOf = (symbol: string) => {
      const ch = transposed(symbol, semis, key);
      if (!ch) return null;
      const rootMidi = 48 + chroma(ch.root);
      const tones = ch.notes.map((n) => {
        let m = 60 + chroma(n);
        while (m < rootMidi + 12) m += 12;
        return m;
      });
      return { rootMidi, tones };
    };
    // Con rasgueo escrito, los acordes suenan con su ritmo (abajo: entero; arriba: solo los agudos),
    // para oír cómo va la canción; sin él, un acorde largo por cada cambio.
    const tokens = strumTokens(song.strum);
    const hits = tokens.map((t, k) => ({ t, k })).filter((x) => x.t === 'A' || x.t === 'R');
    const notes = timeline.flatMap((bar) => {
      if (!hits.length) {
        return bar.chords.flatMap((c) => {
          const v = voicingOf(c.symbol);
          return v ? [v.rootMidi, ...v.tones].map((m) => ({ pitch: fromMidi(m), start: c.start, duration: c.beats * 0.95 })) : [];
        });
      }
      const slot = song.beats / tokens.length;
      return hits.flatMap((h, i) => {
        const start = bar.start + h.k * slot;
        const c = bar.chords.find((x) => start >= x.start - 1e-6 && start < x.start + x.beats - 1e-6) ?? bar.chords[bar.chords.length - 1];
        const v = c ? voicingOf(c.symbol) : null;
        if (!v) return [];
        const nextK = hits[i + 1]?.k ?? tokens.length;
        const duration = Math.max(0.2, (nextK - h.k) * slot * 0.95);
        const pitches = h.t === 'A' ? [v.rootMidi, ...v.tones] : v.tones;
        return pitches.map((m) => ({ pitch: fromMidi(m), start, duration }));
      });
    });
    playClock.current = { tempo };
    const melody: Melody = { notes, beatsPerBar: song.beats, bars: timeline.length, seed: 0 };
    // El compás que suena sale del reloj del audio (no de un temporizador aparte, que se desfasaba).
    let started = false;
    let waited = 0;
    playTimer.current = window.setInterval(() => {
      const beat = getBeat();
      // La primera vez el instrumento tarda en cargar: se espera hasta 30 s a que empiece a sonar.
      if (beat === null && !started && ++waited < 300) {
        setPlayingBar(0);
        return;
      }
      if (beat !== null) started = true;
      const bar = beat === null ? timeline.length : Math.floor(beat / song.beats);
      if (bar < timeline.length) {
        setPlayingBar(bar);
        return;
      }
      // Una vuelta más, un poco más rápida, hasta llegar al tempo original.
      if (trainer && atPct < 100) void playAlong(Math.min(100, atPct + stepPct));
      else stopPlay();
    }, 100);
    await player.playMelody(melody, tempo);
  };
  useEffect(() => () => window.clearInterval(playTimer.current), []);
  // Si se vuelve atrás o se cambia de pestaña, deja de sonar.
  useEffect(() => {
    const onStop = () => stopPlay();
    window.addEventListener(STOP_PLAYBACK_EVENT, onStop);
    return () => window.removeEventListener(STOP_PLAYBACK_EVENT, onStop);
  }, [stopPlay]);

  /* ---------- Práctica escuchándote ---------- */
  const [practice, setPractice] = useState<'chords' | 'melody' | null>(null);
  const [chordIndex, setChordIndex] = useState(0);
  const [chordStatus, setChordStatus] = useState<string>('silent');
  const [holding, setHolding] = useState(0);
  const [melodyIndex, setMelodyIndex] = useState(-1);
  const [melodyStatus, setMelodyStatus] = useState<'waiting' | 'correct' | 'wrong' | 'done'>('waiting');
  const trackerRef = useRef(new ChordTracker());
  const progressRef = useRef<ProgressionPractice | null>(null);
  const followerRef = useRef<ScoreFollower | null>(null);
  const roundRef = useRef(0);
  const pctRef = useRef(100);

  const melodyNotes = useMemo(() => (song ? songMelody(song).map((n) => ({ ...n, midi: n.midi + semis })) : []), [song, semis]);
  const tuning = TUNING[kind] ? tuningById(TUNING[kind]!) : null;
  const melodyColumns = useMemo(
    () => (tuning && melodyNotes.length ? fingerTab(melodyNotes.map((n) => ({ start: n.start, duration: n.duration, midis: [n.midi] })), tuning) : []),
    [tuning, melodyNotes],
  );
  const melodySteps: PracticeStep[] = useMemo(
    () => melodyNotes.map((n, index) => ({ index, start: n.start, measure: n.bar, label: String(n.bar + 1), midis: [n.midi] })),
    [melodyNotes],
  );

  const startMetronomeAt = async (p: number) => {
    pctRef.current = p;
    setPct(p);
    if (metronome && song) await player.startMetronome({ bpm: bpmAt(p), beatsPerBar: song.beats });
  };

  const onAnalysis = useCallback(
    (analysis: FrameAnalysis, frame: { timeMs: number }) => {
      if (progressRef.current) {
        const st = trackerRef.current.update(analysis, frame.timeMs, { instrument: LISTEN[kind] });
        const r = progressRef.current.update(st.heard, st.onset, frame.timeMs);
        setChordIndex(r.index);
        setChordStatus(r.check.status);
        setHolding(r.holding);
        // Cada vuelta completa a la progresión, el metrónomo sube un poco.
        if (r.round > roundRef.current) {
          roundRef.current = r.round;
          if (trainer && pctRef.current < 100 && song) {
            pctRef.current = Math.min(100, pctRef.current + stepPct);
            setPct(pctRef.current);
            if (metronome) player.updateMetronome(bpmAt(pctRef.current), song.beats);
          }
        }
      }
      if (followerRef.current) {
        const st = followerRef.current.update(analysis, frame.timeMs);
        if (st.advanced || st.status !== 'waiting') setMelodyStatus(st.status);
        if (st.advanced) setMelodyIndex(st.index);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [kind, trainer, stepPct, metronome, song],
  );
  const input = useInstrumentInput(LISTEN[kind], onAnalysis);

  const startChords = async () => {
    if (!sequence.length) return;
    followerRef.current = null;
    trackerRef.current = new ChordTracker();
    progressRef.current = new ProgressionPractice(sequence);
    roundRef.current = 0;
    setChordIndex(0);
    setChordStatus('silent');
    setPractice('chords');
    await startMetronomeAt(trainer ? startPct : 100);
    if (!input.listening) await input.start();
  };
  const startMelody = async () => {
    progressRef.current = null;
    followerRef.current = new ScoreFollower(melodySteps, { instrument: LISTEN[kind] });
    setMelodyIndex(0);
    setMelodyStatus('waiting');
    setPractice('melody');
    await startMetronomeAt(trainer ? startPct : 100);
    if (!input.listening) await input.start();
  };
  const stopPractice = () => {
    input.stop();
    player.stopMetronome();
    progressRef.current = null;
    followerRef.current = null;
    setPractice(null);
    setMelodyIndex(-1);
  };
  useEffect(() => {
    stopPractice();
    stopPlay();
    setSemis(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId]);
  useEffect(() => {
    stopPractice();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, semis]);

  /* ---------- Enviar a otras pestañas ---------- */
  const toProgressions = () => {
    if (!song) return;
    storageSet(SHARED_PROGRESSION_KEY, JSON.stringify({ title: `${song.title} — ${song.artist}`, chords: sequence, pending: true }));
    onOpenProgressions();
  };
  const toTabs = async () => {
    if (!song) return;
    let events = melodyNotes.map((n) => ({ start: n.start, duration: n.duration, midis: [n.midi] }));
    if (!events.length && entry?.origin === 'score') {
      const loaded = await loadLibraryScore(entry.meta);
      events = scoreEvents(loaded.score, 0).map((e) => ({ ...e, midis: e.midis.map((m) => m + semis) }));
    }
    if (!events.length) return;
    const req: TabRequest = { title: song.title, events, beats: song.beats, tempo: song.tempo, tuningId: TUNING[kind] ?? 'guitar', returnTo: 'explore', returnSongId: openId ?? undefined, returnChain: returnTo ?? undefined };
    storageSet(TAB_REQUEST_KEY, JSON.stringify(req));
    onOpenTabs();
  };

  /* ---------- Editor de canciones propias ---------- */
  const editSong = (s: UserSong) =>
    setDraft({ id: s.id, title: s.title, artist: s.artist, key: s.key, tempo: s.tempo, beats: s.beats, capo: s.capo ?? 0, strum: s.strum ?? '', text: sectionsToText(s.sections), tip: s.tip ?? '' });
  const importListen = () => {
    try {
      const saved = JSON.parse(storageGet(LISTEN_SESSION_KEY) ?? '{}') as { chords?: { chord: Chord }[] };
      const chords = (saved.chords ?? []).map((c) => chordSymbol(c.chord));
      if (!chords.length) {
        setNotice('No hay progresión guardada en «Escuchar instrumento».');
        return;
      }
      setDraft((d) => ({ ...(d ?? EMPTY_DRAFT), title: d?.title || 'Mi progresión', text: `Progresión: ${chords.join(' | ')}` }));
    } catch {
      setNotice('No se pudo leer la progresión de Escuchar.');
    }
  };
  const parsedDraft = draft ? parseSectionsText(draft.text) : null;
  const saveDraft = () => {
    if (!draft || !parsedDraft) return;
    if (!draft.title.trim()) {
      setNotice('Ponle un título.');
      return;
    }
    if (!parsedDraft.sections.length) {
      setNotice('Escribe al menos una sección con acordes.');
      return;
    }
    if (parsedDraft.invalid.length) {
      setNotice(`No entiendo estos acordes: ${parsedDraft.invalid.join(', ')}`);
      return;
    }
    const existing = userSongs.find((s) => s.id === draft.id);
    const s: UserSong = {
      id: draft.id || newSongId(),
      title: draft.title.trim(),
      artist: draft.artist.trim() || 'Yo',
      genre: existing?.genre ?? 'Mis canciones',
      key: parseChordSymbol(draft.key) ? draft.key : 'C',
      tempo: Math.max(30, Math.min(260, Number(draft.tempo) || 90)),
      beats: Math.max(2, Math.min(12, Number(draft.beats) || 4)),
      difficulty: existing?.difficulty ?? 1,
      ...(draft.capo ? { capo: draft.capo } : {}),
      strum: draft.strum || undefined,
      sections: parsedDraft.sections,
      goodFor: existing?.goodFor ?? ['guitar', 'ukulele', 'piano', 'bass', 'charango', 'violin'],
      publicDomain: false,
      tip: draft.tip || undefined,
      ...(existing?.analysis !== undefined ? { analysis: existing.analysis } : {}),
      origin: existing?.origin ?? 'user',
      sourceId: existing?.sourceId,
      // Editar los acordes no borra la letra descargada.
      sheet: existing?.sheet,
      downloadedFrom: existing?.downloadedFrom,
      edited: true,
      created: existing?.created ?? new Date().toISOString(),
    };
    upsertUserSong(s);
    setDraft(null);
    setCategory('songs');
    setOpenId(s.id);
    setNotice(`Guardada «${s.title}».`);
  };
  const exportMine = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(userSongs, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'mi-cancionero-imelody.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };
  const importMine = async (file: File) => {
    try {
      const list = JSON.parse(await file.text()) as UserSong[];
      if (!Array.isArray(list)) throw new Error();
      const valid = list.filter((s) => s && s.title && Array.isArray(s.sections));
      const byId = new Map(userSongs.map((s) => [s.id, s]));
      for (const s of valid) {
        const id = s.id || newSongId();
        byId.set(id, { ...s, id, origin: s.origin ?? 'user' });
      }
      saveUserSongs([...byId.values()]);
      setNotice(`Importadas ${valid.length} canciones.`);
    } catch {
      setNotice('Ese archivo no es un cancionero de iMelody.');
    }
  };

  const toggleKnown = (c: string) => setKnown((k) => (k.includes(c) ? k.filter((x) => x !== c) : [...k, c]));
  const STATUS: Record<string, string> = { silent: 'Toca este acorde…', correct: '✓ ¡Bien!', close: 'Casi: revisa alguna cuerda', wrong: '✕ Ese no es' };
  const isMine = entry && ['user', 'video', 'listen'].includes(entry.origin);
  const isWork = !!entry && categoryOf(entry) === 'works';
  /** Partitura de una sola línea: no hay acordes que tocar, solo sus notas. */
  const melodicScore = entry?.origin === 'score' && !!(entry.song as ScoreSong | null)?.melodic;
  /** Letra con acordes descargada (de «Descargar»). */
  const sheet = entry && entry.origin === 'user' ? (entry.song as UserSong).sheet ?? null : null;
  const exportSheet = async (ext: 'cho' | 'txt') => {
    const dl = desktop()?.downloads;
    if (!sheet || !entry || !dl) return;
    const song = entry.song as UserSong;
    const named = { ...sheet, title: song.title, artist: song.artist };
    const shift = semis ? (x: string) => transposeSymbol(x, semis) : undefined;
    try {
      const file = await dl.saveText(`${song.title} - ${song.artist}`, ext === 'cho' ? chordSheetToChordPro(named, shift) : chordSheetToText(named, shift), ext);
      if (file) setNotice(`Guardado en ${file}`);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    }
  };
  const songTabs: { id: SongTab; label: string; hint: string }[] = [
    ...(!melodicScore ? [{ id: 'chords' as const, label: 'Acordes', hint: 'diagramas y partes' }] : []),
    ...(!isWork && entry?.origin !== 'score' ? [{ id: 'lyrics' as const, label: 'Letra y acordes', hint: videoId ? 'sincronizada' : sheet ? 'descargada' : 'desde tus vídeos' }] : []),
    { id: 'parts', label: 'Partituras y tablaturas', hint: videoId ? 'cada instrumento' : 'bajo, guitarra, piano…' },
    ...(melodyNotes.length ? [{ id: 'melody' as const, label: 'Melodía', hint: 'nota a nota' }] : []),
  ];
  const shownTab: SongTab = songTabs.some((t) => t.id === songTab) ? songTab : songTabs[0]!.id;
  if (shownTab === 'lyrics' && !lyricsWanted) setLyricsWanted(true);

  return (
    <div className="panel explore-panel">
      <h2>Explorar canciones</h2>
      {!openId && (
      <p className="hint">
        Canciones y progresiones para tocar con tu instrumento, las tuyas, las que analizas en «Vídeos» (entran solas) y las
        partituras de tu biblioteca. De las canciones con derechos de autor solo se incluye la progresión de acordes; las de
        dominio público traen también la melodía.
      </p>
      )}

      <div className="row prog-instruments">
        <span className="muted" style={{ fontSize: 13 }}>Tocar con:</span>
        {DIAGRAM_INSTRUMENTS.map((i) => (
          <button key={i.kind} className={`btn small ${kind === i.kind ? '' : 'ghost'}`} onClick={() => setKind(i.kind)}>{i.label}</button>
        ))}
      </div>
      {listMode && (
      <>
      <div className="explore-categories" role="tablist">
        {CATEGORIES.map((c) => {
          const count = entries.filter((e) => categoryOf(e) === c.id).length;
          return (
            <button key={c.id} role="tab" aria-selected={category === c.id} className={`explore-category ${category === c.id ? 'active' : ''}`}
              onClick={() => { setCategory(c.id); setOrigin('all'); setFamily('all'); }}>
              {c.label} <small>{count}</small>
            </button>
          );
        })}
      </div>
      <p className="muted" style={{ fontSize: 13, margin: '6px 0 0' }}>{CATEGORIES.find((c) => c.id === category)!.hint}</p>
      <div className="row" style={{ marginTop: 8 }}>
        <input type="text" placeholder="Buscar en todo: canción, obra, artista o estilo…" value={query} onChange={(e) => setQuery(e.target.value)} style={{ flex: '1 1 220px' }} />
        {category === 'songs' && (
          <select value={origin} onChange={(e) => setOrigin(e.target.value as typeof origin)} aria-label="Origen">
            <option value="all">Todas</option>
            <option value="book">Del cancionero</option>
            <option value="mine">Escritas por mí</option>
            <option value="video">De mis vídeos</option>
          </select>
        )}
        {category === 'songs' && (
          <select value={family} onChange={(e) => setFamily(e.target.value)} aria-label="Estilo">
            <option value="all">Todos los estilos</option>
            {FAMILIES.filter((f) => entries.some((e) => e.origin !== 'score' && categoryOf(e) === 'songs' && familyOf(e.song.genre) === f.id)).map((f) => (
              <option key={f.id} value={f.id}>{f.label}</option>
            ))}
            {entries.some((e) => e.origin !== 'score' && categoryOf(e) === 'songs' && familyOf(e.song.genre) === 'other') && <option value="other">Otros</option>}
          </select>
        )}
        {category === 'works' && (
          <select value={origin} onChange={(e) => setOrigin(e.target.value as typeof origin)} aria-label="Origen">
            <option value="all">Todas</option>
            <option value="score">Mis partituras</option>
            <option value="book">Clásicas del cancionero</option>
          </select>
        )}
        <select value={difficulty} onChange={(e) => setDifficulty(Number(e.target.value))} aria-label="Dificultad">
          <option value={0}>Todas las dificultades</option>
          <option value={1}>Fácil</option>
          <option value={2}>Intermedia</option>
          <option value={3}>Avanzada</option>
        </select>
        <label className="muted" style={{ fontSize: 13, display: 'inline-flex', gap: 6, alignItems: 'center' }}>
          <input type="checkbox" checked={onlyKnown} onChange={(e) => setOnlyKnown(e.target.checked)} />
          Solo con los acordes que sé
        </label>
      </div>
      <div className="row" style={{ marginTop: 8 }}>
        <button className="btn small" onClick={() => { listScroll.current = mainEl()?.scrollTop ?? 0; setDraft({ ...EMPTY_DRAFT }); toTop(); }}>＋ Nueva canción</button>
        <button className="btn ghost small" onClick={exportMine} disabled={!userSongs.length}>Exportar mis canciones</button>
        <label className="btn ghost small" style={{ cursor: 'pointer' }}>
          Importar
          <input type="file" accept=".json,application/json" style={{ display: 'none' }} onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void importMine(f);
            e.target.value = '';
          }} />
        </label>
        <span className="muted" style={{ fontSize: 12 }}>{SONGBOOK.length} del cancionero · {userSongs.length} tuyas · {scores.length} partituras</span>
      </div>
      {onlyKnown && (
        <div className="chips" style={{ marginTop: 6 }}>
          <span className="muted" style={{ fontSize: 12, alignSelf: 'center' }}>Marca los que sabes:</span>
          {allChords.map((c) => (
            <button key={c} className={`chip ${known.includes(c) ? 'chip-on' : ''}`} onClick={() => toggleKnown(c)}>{c}</button>
          ))}
        </div>
      )}


      <div className="explore-grid">
        {shown.map((e) => {
          const s = e.song;
          return (
            <button key={idOf(e)} className={`explore-card origin-${e.origin} ${idOf(e) === openId ? 'active' : ''}`} onClick={() => goTo(e)}>
              <strong>{titleOf(e)}</strong>
              {/* Lo de un vídeo se dice una sola vez (antes salía en el autor, en una etiqueta y en el estilo). */}
              <span className={e.origin === 'video' ? 'explore-from-video' : 'muted'}>
                {e.origin === 'video' ? 'De tus vídeos' : s ? `${s.artist}${s.year ? ` · ${s.year}` : ''}` : 'Partitura de tu biblioteca'}
              </span>
              <span className="explore-tags">
                {query.trim() && categoryOf(e) !== category && <em className="tag-origin">{CATEGORIES.find((c) => c.id === categoryOf(e))!.label}</em>}
                {ORIGIN_LABEL[e.origin] && e.origin !== 'video' && <em className="tag-origin">{ORIGIN_LABEL[e.origin]}</em>}
                {e.origin === 'score' && (e.song as ScoreSong | null)?.melodic && <em className="tag-melody">♪ solo melodía</em>}
                {s && <em>{DIFF[s.difficulty]}</em>}
                {s && e.origin !== 'video' && <em>{s.genre}</em>}
                {s?.melody && <em className="tag-melody">♪ melodía</em>}
                {s?.capo ? <em>cejilla {s.capo}</em> : null}
              </span>
              {s && categoryOf(e) !== 'works' && <span className="explore-chords">{songChordSymbols(s).slice(0, 10).join(' · ')}{songChordSymbols(s).length > 10 ? '…' : ''}</span>}
              {categoryOf(e) === 'works' && <span className="explore-chords">{e.origin === 'score' ? 'Partitura de tu biblioteca · se toca nota a nota' : s?.melody ? 'Melodía escrita + armonía para acompañar' : ''}</span>}
            </button>
          );
        })}
        {shown.length === 0 && (
          <p className="muted">
            Nada cumple el filtro.{' '}
            <button className="btn ghost small" onClick={() => { setQuery(''); setOrigin('all'); setFamily('all'); setDifficulty(0); setOnlyKnown(false); }}>Quitar los filtros</button>
          </p>
        )}
      </div>
      </>
      )}
      {draft && (
        <div className="card explore-editor" style={{ marginTop: 12 }}>
          <div className="row">
            <button className="btn ghost small" onClick={cancelDraft}>← Volver</button>
            <h3 style={{ margin: 0 }}>{draft.id ? 'Editar canción' : 'Nueva canción'}</h3>
            <div className="spacer" />
            <button className="btn ghost small" onClick={importListen}>Usar mi progresión de «Escuchar»</button>
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            <input type="text" placeholder="Título" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} style={{ flex: '2 1 200px' }} />
            <input type="text" placeholder="Artista" value={draft.artist} onChange={(e) => setDraft({ ...draft, artist: e.target.value })} style={{ flex: '1 1 140px' }} />
            <label className="muted" style={{ fontSize: 13 }}>Tono <input type="text" value={draft.key} onChange={(e) => setDraft({ ...draft, key: e.target.value })} style={{ width: 56 }} /></label>
            <label className="muted" style={{ fontSize: 13 }}>BPM <input type="number" value={draft.tempo} onChange={(e) => setDraft({ ...draft, tempo: Number(e.target.value) })} style={{ width: 64 }} /></label>
            <label className="muted" style={{ fontSize: 13 }}>Pulsos <input type="number" value={draft.beats} onChange={(e) => setDraft({ ...draft, beats: Number(e.target.value) })} style={{ width: 52 }} /></label>
            <label className="muted" style={{ fontSize: 13 }}>Cejilla <input type="number" min={0} max={9} value={draft.capo} onChange={(e) => setDraft({ ...draft, capo: Number(e.target.value) })} style={{ width: 52 }} /></label>
          </div>
          <textarea rows={5} value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} style={{ width: '100%', marginTop: 8, fontFamily: 'monospace' }}
            aria-label="Secciones" />
          <p className="muted" style={{ fontSize: 12, margin: '4px 0' }}>
            Una sección por línea: <code>Estrofa: C G | Am F x2</code>. Cada <code>|</code> separa compases; dos acordes en un compás se reparten el tiempo.
            {parsedDraft && parsedDraft.invalid.length > 0 && <span style={{ color: 'var(--warn)' }}> No entiendo: {parsedDraft.invalid.join(', ')}</span>}
          </p>
          <div className="row">
            <input type="text" placeholder="Rasgueo (A = abajo, R = arriba)" value={draft.strum} onChange={(e) => setDraft({ ...draft, strum: e.target.value })} style={{ flex: '1 1 200px' }} />
            <input type="text" placeholder="Notas o consejo" value={draft.tip} onChange={(e) => setDraft({ ...draft, tip: e.target.value })} style={{ flex: '2 1 240px' }} />
            <button className="btn" onClick={saveDraft}>Guardar</button>
            <button className="btn ghost" onClick={cancelDraft}>Cancelar</button>
          </div>
        </div>
      )}
      {notice && <p className="muted" style={{ fontSize: 13 }} onClick={() => setNotice(null)}>{notice}</p>}

      {openId && !song && (
        <div className="explore-nav">
          <button className="btn ghost small" onClick={back}>← Volver a canciones</button>
          <span className="muted">{loadingScore ? `Abriendo «${loadingScore}»…` : 'Cargando…'}</span>
        </div>
      )}

      {song && key && entry && !draft && (
        <>
        <div className="explore-nav">
          {returnTo && onReturn ? (
            <>
              <button className="btn small" onClick={() => { setReturnTo(null); back(); onReturn(returnTo); }}>{returnTo === 'progressions' ? '← Volver a Progresiones' : '← Volver al vídeo'}</button>
              <button className="btn ghost small" onClick={() => { setReturnTo(null); back(); }}>Lista de canciones</button>
            </>
          ) : (
            <button className="btn small" onClick={back}>← Volver a canciones</button>
          )}
          <span className="explore-nav-title">{song.title}</span>
          <div className="spacer" />
          <span className="muted" style={{ fontSize: 12 }}>{position + 1} de {shown.length}</span>
          <button className="btn ghost small" disabled={!neighbour(-1)} onClick={() => { const n = neighbour(-1); if (n) goTo(n); }}>‹ Anterior</button>
          <button className="btn ghost small" disabled={!neighbour(1)} onClick={() => { const n = neighbour(1); if (n) goTo(n); }}>Siguiente ›</button>
        </div>
        <div className="card explore-song" style={{ marginTop: 10 }}>
          <div className="row">
            <h3 style={{ margin: 0 }}>{song.title}</h3>
            <span className="muted">{song.artist}</span>
            <div className="spacer" />
            {isMine && (
              <>
                <button className="btn ghost small" onClick={() => editSong(entry.song as UserSong)}>Editar</button>
                {confirmDelete === song.id ? (
                  <>
                    <button className="btn small" onClick={() => { removeUserSong(song.id); setConfirmDelete(null); back(); setNotice(`Borrada «${song.title}».`); }}>Sí, borrar</button>
                    <button className="btn ghost small" onClick={() => setConfirmDelete(null)}>No</button>
                  </>
                ) : (
                  <button className="btn ghost small" onClick={() => setConfirmDelete(song.id)}>Borrar</button>
                )}
              </>
            )}
            {entry.origin === 'score' && onOpenScore && !melodicScore && <button className="btn small" onClick={() => onOpenScore(entry.meta.id)}>Practicar con la partitura</button>}
            <span className="muted" style={{ fontSize: 13 }}>
              Tono: <strong>{noteToString(key.tonic)}{key.mode === 'minor' ? 'm' : ''}</strong>
            </span>
            <button className="btn ghost small" onClick={() => setSemis(semis - 1)} aria-label="Bajar un semitono">−</button>
            <button className="btn ghost small" onClick={() => setSemis(semis + 1)} aria-label="Subir un semitono">＋</button>
            {semis !== 0 && <button className="btn ghost small" onClick={() => setSemis(0)}>Original</button>}
          </div>
          <p className="muted" style={{ fontSize: 13, margin: '6px 0 0' }}>
            {song.beats}/4 · {song.tempo} BPM{song.capo && kind === 'guitar' ? ` · cejilla en el traste ${song.capo}` : ''}
            {song.strum ? ` · rasgueo: ${song.strum}` : ''}
          </p>
          {song.tip && <p style={{ fontSize: 13, margin: '6px 0 0' }}>{song.tip}</p>}

          {melodicScore && entry.origin === 'score' && (
            <div className="explore-work-box">
              <strong>Obra melódica: se toca nota a nota</strong>
              <p className="muted" style={{ margin: '4px 0 8px', fontSize: 13 }}>
                {(entry.song as ScoreSong).partsText ? `Escrita para ${(entry.song as ScoreSong).partsText}. ` : ''}
                No lleva acordes: es una línea melódica, así que aquí no se inventan acordes. Practícala leyendo la partitura
                (la app te escucha y espera a que aciertes cada nota) o con su tablatura.
              </p>
              <div className="row">
                {onOpenScore && <button className="btn" onClick={() => onOpenScore(entry.meta.id)}>Practicar con la partitura</button>}
                {tuning && <button className="btn ghost" onClick={() => void toTabs()}>Ver como tablatura ({DIAGRAM_INSTRUMENTS.find((i) => i.kind === kind)?.label})</button>}
              </div>
            </div>
          )}
          {!melodicScore && (
          <>
          {/* Escuchar: la canción original (si viene de un vídeo) o el acompañamiento con sus acordes. */}
          <div className="explore-toolbar">
            {videoId && vs.status === 'ready' && (
              <div className="explore-original">
                <button className="video-play-btn" onClick={toggleOriginal} disabled={!vs.audioReady} aria-label={vs.playing ? 'Pausa' : 'Reproducir la canción original'} title={vs.playing ? 'Pausa' : 'La grabación original, con los acordes, la letra y las partituras siguiéndola'}>
                  {vs.playing ? (
                    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden><path fill="currentColor" d="M7 5h3.5v14H7zm6.5 0H17v14h-3.5z" /></svg>
                  ) : (
                    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden><path fill="currentColor" d="M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" /></svg>
                  )}
                </button>
                <span className="explore-original-label">{vs.audioReady ? 'Canción original' : 'Cargando la canción…'}</span>
                <span className="video-time">{fmtTime(vs.position)}</span>
                <input className="video-seek" type="range" min={0} max={vs.duration || 1} step={0.1} value={vs.position} onChange={(e) => vs.seek(Number(e.target.value))} aria-label="Posición en la canción original" />
                <span className="video-time muted">{fmtTime(vs.duration)}</span>
              </div>
            )}
            <div className="row" style={{ marginTop: videoId && vs.status === 'ready' ? 8 : 0 }}>
              {playingBar >= 0 ? (
                <button className="btn" onClick={stopPlay}>■ Parar</button>
              ) : (
                <button className={`btn ${videoId && vs.status === 'ready' ? 'ghost' : ''}`} onClick={() => void playAlong()} title="Los acordes sintetizados a tempo, con el rasgueo de la canción">
                  ▶ {videoId && vs.status === 'ready' ? 'Solo los acordes' : 'Acompañamiento a tempo'}
                </button>
              )}
              {practice === 'chords' ? (
                <button className="btn ghost" onClick={stopPractice}>■ Parar práctica</button>
              ) : (
                <button className="btn ghost" onClick={() => void startChords()}>Practicar los acordes escuchándome</button>
              )}
              <button className="btn ghost" onClick={toProgressions}>Mandar a Progresiones</button>
              {(melodyNotes.length > 0 || entry.origin === 'score') && tuning && <button className="btn ghost" onClick={() => void toTabs()}>Abrir en Tablaturas</button>}
            </div>
            <details className="explore-trainer-box">
              <summary>Entrenador de velocidad{trainer ? ` · empieza al ${startPct} %` : ''}{(playingBar >= 0 || practice) ? ` · ahora ${pct} % (${bpmAt(pct)} BPM)` : ''}</summary>
              <div className="row" style={{ marginTop: 8 }}>
                <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                  <input type="checkbox" checked={trainer} onChange={(e) => setTrainer(e.target.checked)} />
                  <strong>Activado</strong>
                </label>
                <label className="muted" style={{ fontSize: 13 }}>
                  Empezar al{' '}
                  <select value={startPct} onChange={(e) => setStartPct(Number(e.target.value))} disabled={!trainer} aria-label="Tempo inicial">
                    {[50, 60, 70, 80, 90].map((p) => (
                      <option key={p} value={p}>{p} % ({bpmAt(p)} BPM)</option>
                    ))}
                  </select>
                </label>
                <label className="muted" style={{ fontSize: 13 }}>
                  y subir{' '}
                  <select value={stepPct} onChange={(e) => setStepPct(Number(e.target.value))} disabled={!trainer} aria-label="Subida por vuelta">
                    {[2, 5, 10].map((p) => (
                      <option key={p} value={p}>{p} % por vuelta</option>
                    ))}
                  </select>
                </label>
                <label className="muted" style={{ fontSize: 13, display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                  <input type="checkbox" checked={metronome} onChange={(e) => setMetronome(e.target.checked)} />
                  Metrónomo al practicar
                </label>
              </div>
            </details>
          </div>
          {input.error && <p className="notice-warn">{input.error}</p>}
          {playingBar >= 0 && (
            <ChordFollow timeline={timeline} beats={song.beats} strum={song.strum} getBeat={getBeat} chordOf={chordOf} kind={kind} />
          )}
          {vs.playing && playingBar < 0 && (
            <ChordFollow timeline={vs.timeline} beats={4} getBeat={vs.getBeat} chordOf={chordOf} kind={kind} waitingText="Introducción: los acordes empiezan enseguida…" />
          )}
          {practice === 'chords' && sequence[chordIndex] && (
            <div className={`sheet-now status-${chordStatus === 'correct' ? 'correct' : chordStatus === 'wrong' ? 'wrong' : 'waiting'}`}>
              <div>
                <span className="listen-eyebrow">Acorde {chordIndex + 1} de {sequence.length}</span>
                <span className="sheet-target">{chordSymbol(sequence[chordIndex]!)}</span>
                <span className="muted">Siguiente: {chordSymbol(sequence[(chordIndex + 1) % sequence.length]!)}</span>
              </div>
              <div className="sheet-verdict">
                <span className={chordStatus === 'correct' ? 'good' : chordStatus === 'wrong' ? 'bad' : 'muted'}>{STATUS[chordStatus] ?? ''}</span>
                <div className="listen-confirm"><SmoothFill value={holding} /></div>
              </div>
            </div>
          )}
          </>
          )}

          {/* El resto, en pestañas. */}
          <div className="page-tabs" role="tablist" aria-label="Apartados de la canción">
            {songTabs.map((t) => (
              <button key={t.id} role="tab" aria-selected={shownTab === t.id} className={`page-tab ${shownTab === t.id ? 'active' : ''}`} onClick={() => chooseSongTab(t.id)}>
                {t.label}
                <small>{t.hint}</small>
              </button>
            ))}
          </div>

          <div className="page-tab-body">
          {shownTab === 'chords' && !melodicScore && (
            <>
              <h4 style={{ margin: '4px 0 6px' }}>{isWork ? 'Armonía para acompañar (la obra se toca con su melodía)' : 'Cómo se toca cada acorde'}</h4>
              <div className="prog-shapes">
                {distinct.slice(0, 16).map((c) => (
                  <div className="prog-shape" key={chordSymbol(c)}>
                    <strong>{chordSymbol(c)}</strong>
                    <InstrumentChord chord={c} kind={kind} compact />
                    <button className="btn ghost small" onClick={() => { player.stop(); void player.playChord(c, 1.2); }} aria-label={`Escuchar ${chordSymbol(c)}`}>▶</button>
                  </div>
                ))}
              </div>
              {song.sections.map((sec, si) => {
                const firstIndex = timeline.findIndex((t) => t.section === sec.name);
                return (
                  <div key={`${sec.name}-${si}`} style={{ marginTop: 10 }}>
                    <span className="listen-eyebrow">{sec.name}{sec.repeat && sec.repeat > 1 ? ` ×${sec.repeat}` : ''}</span>
                    <div className="explore-bars">
                      {sec.bars.map((bar, i) => {
                        const active = playingBar >= 0 && timeline[playingBar]?.section === sec.name && (playingBar - firstIndex) % sec.bars.length === i;
                        return (
                          <span key={i} className={`explore-bar ${active ? 'active' : ''}`}>
                            {bar.split(/\s+/).map((sym) => {
                              const c = transposed(sym, semis, key);
                              return c ? chordSymbol(c) : sym;
                            }).join('  ')}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </>
          )}

          {shownTab === 'lyrics' && (
            sheet ? (
              <div className="explore-lyrics">
                <div className="row" style={{ marginBottom: 8 }}>
                  <span className="muted" style={{ fontSize: 13 }}>
                    {(entry.song as UserSong).downloadedFrom ? `Descargada de ${(entry.song as UserSong).downloadedFrom}. ` : ''}Los acordes siguen el tono elegido arriba.
                  </span>
                  {desktop()?.downloads && (
                    <>
                      <button className="btn ghost small" style={{ marginLeft: 'auto' }} onClick={() => void exportSheet('cho')}>Guardar .cho</button>
                      <button className="btn ghost small" onClick={() => void exportSheet('txt')}>Guardar .txt</button>
                    </>
                  )}
                </div>
                <ChordSheetView sheet={sheet} shapeOf={semis ? (x) => transposeSymbol(x, semis) : undefined} />
              </div>
            ) : videoId && vs.status === 'ready' && vs.analysis ? (
              <div className="explore-lyrics">
                <p className="muted" style={{ margin: '0 0 8px', fontSize: 13 }}>
                  La misma letra que en «Letra y acordes» del vídeo, con cada acorde encima de la sílaba en la que cambia. Pulsa ▶ arriba
                  (canción original) y la letra avanza con ella; clic en una línea para ir ahí.
                </p>
                <LyricsChords lyricsState={lyricsState} chords={videoChordLine} position={vs.position} onSeek={(t) => { vs.seek(t); if (!vs.playing) toggleOriginal(); }} shapeOf={(s) => (semis ? transposeSymbol(s, semis) : s)} />
              </div>
            ) : videoId ? (
              <p className="muted tab-empty">{vs.status === 'loading' ? 'Cargando la letra…' : 'Abre esta canción una vez en «Vídeos y canciones» para preparar su letra con acordes.'}</p>
            ) : (
              <div className="tab-empty">
                <p className="muted" style={{ marginTop: 0 }}>
                  Las canciones del cancionero no traen la letra (tiene derechos de autor). La letra con acordes sale del mismo sistema que
                  «Letra y acordes» de los vídeos: analiza un vídeo o audio de esta canción en «Vídeos y canciones» y aparecerá aquí, sincronizada.
                  Mientras, pulsa «▶ Acompañamiento a tempo»: el panel de arriba te va diciendo el acorde, los tiempos y cuándo cambia.
                </p>
                {videoTwin && <button className="btn small" onClick={() => goTo(videoTwin)}>Abrir «{titleOf(videoTwin)}» de tus vídeos (con letra)</button>}
              </div>
            )
          )}

          {shownTab === 'parts' && (
            videoId ? (
              vs.status === 'ready' && vs.analysis && vs.meta ? (
                <SectionCardFlat.Provider value={true}>
                  <VideoInstruments songId={videoId} analysis={vs.analysis} stems={vs.meta.stems} notes={vs.notes} position={vs.position} title={song.title} onSeek={vs.seek}
                    playing={vs.playing} getPosition={vs.getPosition} onTogglePlay={toggleOriginal} songInstruments={vs.instruments}
                    onOpenScore={onOpenScore ? (id) => onOpenScore(id, openId ?? undefined) : undefined} />
                </SectionCardFlat.Provider>
              ) : (
                <p className="muted tab-empty">{vs.status === 'loading' ? 'Cargando las partituras…' : 'Abre esta canción una vez en «Vídeos y canciones» para preparar las partituras y tablaturas de cada instrumento.'}</p>
              )
            ) : !melodicScore && key ? (
              <SongParts timeline={timeline} beats={song.beats} tempo={song.tempo} strum={song.strum} songKey={key} title={song.title} chordOf={chordOf} initial={kind} getBeat={getBeat} />
            ) : (
              <p className="muted tab-empty">Esta obra se toca con su partitura: ábrela con «Practicar con la partitura».</p>
            )
          )}

          {shownTab === 'melody' && melodyNotes.length > 0 && (
            <>
              <p className="muted" style={{ fontSize: 13, margin: '0 0 6px' }}>{melodyNotes.map((n) => noteToString(fromMidi(n.midi))).join(' ')}</p>
              <div className="row" style={{ marginBottom: 6 }}>
                {practice === 'melody' ? (
                  <button className="btn ghost small" onClick={stopPractice}>■ Parar práctica</button>
                ) : (
                  <button className="btn small" onClick={() => void startMelody()}>Practicar la melodía escuchándome</button>
                )}
              </div>
              {practice === 'melody' && (
                <div className={`sheet-now status-${melodyStatus}`}>
                  <div>
                    <span className="listen-eyebrow">Nota {Math.min(melodyIndex + 1, melodySteps.length)} de {melodySteps.length}</span>
                    <span className="sheet-target">{melodyNotes[melodyIndex] ? noteToString(fromMidi(melodyNotes[melodyIndex]!.midi)) : '✓'}</span>
                  </div>
                  <div className="sheet-verdict">
                    {melodyStatus === 'wrong' && <span className="bad">✕ Prueba otra vez</span>}
                    {melodyStatus === 'correct' && <span className="good">✓ ¡Bien!</span>}
                    {melodyStatus === 'done' && <span className="good">✓ ¡Terminaste!</span>}
                  </div>
                </div>
              )}
              {tuning ? (
                <TabView columns={melodyColumns} tuning={tuning} beatsPerMeasure={song.beats} current={practice === 'melody' ? melodyIndex : -1} onSelect={(i) => { player.stop(); void player.playPitches([fromMidi(melodyNotes[i]!.midi)], 0.6); }} />
              ) : (
                <p className="muted" style={{ fontSize: 12 }}>En piano: sigue los nombres de las notas (la tablatura es para instrumentos de cuerda).</p>
              )}
            </>
          )}
          </div>
        </div>
        </>
      )}
    </div>
  );
}
