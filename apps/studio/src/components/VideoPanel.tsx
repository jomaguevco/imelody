import { mascot } from '../mascot/store';
import { SectionCardFlat } from './SectionCard';
import type { SongInstrument } from '../desktop';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type Chord, barChordSegments, beatClock, chordSymbol, chroma, fromMidi, keyScalePcs, keyToString, noteToString, parseChordSymbol, simplifyChord, suggestCapo, transposeSymbol } from '@imelody/core';
import { desktop, type HqStatus, type MediaMeta, type StemId } from '../desktop';
import { STOP_PLAYBACK_EVENT } from '../usePlayer';
import { getMasterVolume, onMasterVolume, perceptualGain, setMasterVolume } from '../masterVolume';
import type { MediaAnalysisRequest, MediaAnalysisResult } from '../mediaAnalysis.worker';
import { BassGuide } from './BassGuide';
import { CHORD_PLAYING_INSTRUMENTS, type DiagramKind, InstrumentChord } from './InstrumentChord';
import { SHARED_PROGRESSION_KEY } from './ProgressionPanel';
import { PlayableProgression } from './PlayableProgression';
import { VideoInstruments, type MixMode, type StemNotes } from './VideoInstruments';
import { TAB_REQUEST_KEY, type TabRequest } from './TabsPanel';
import { LyricsChords, useLyrics } from './LyricsChords';
import { SingPractice } from './SingPractice';
import { lyricsDataLines, voiceActivity } from '@imelody/core';
import { VIDEO_ANALYSIS_VERSION, loadUserSongs, songFromVideo, upsertUserSong, videoSongOutdated } from '../userSongs';

const STEM_LABEL: Record<StemId, string> = {
  vocals: 'Voz',
  drums: 'Batería',
  bass: 'Bajo',
  guitar: 'Guitarra',
  piano: 'Piano',
  other: 'Otros',
};
const STATUS_TEXT: Record<MediaMeta['status'], string> = { pending: 'En cola', working: 'Procesando…', ready: 'Listo', failed: 'Falló' };
type VideoSection = 'instruments' | 'progression' | 'stems';
const VIDEO_SECTIONS: { id: VideoSection; label: string; hint: string }[] = [
  { id: 'instruments', label: 'Partituras y tablaturas', hint: 'cada instrumento' },
  { id: 'progression', label: 'Progresión para tocar', hint: 'partes y diagramas' },
  { id: 'stems', label: 'Pistas por separado', hint: 'quitar o dejar solo uno' },
];
/** Píxeles por segundo en la línea de acordes. */
const PX_PER_SECOND = 36;

/**
 * Las pistas separadas sonando juntas, con volumen, silencio y solo por pista. Cada pista suena
 * con un elemento de audio del navegador, que cambia la velocidad SIN cambiar el tono (para sacar
 * un riff despacio). Para sonar no hace falta descomprimir nada: el MP3 se reproduce tal cual. Las
 * pistas solo se descomprimen (`decode`) cuando hacen falta: para analizar un vídeo nuevo o para el
 * karaoke. Antes se descomprimían las seis cada vez que se abría un vídeo, y eso era lo que tardaba.
 */
class StemPlayer {
  readonly ctx = new AudioContext();
  readonly buffers = new Map<StemId, AudioBuffer>();
  private readonly mp3 = new Map<StemId, Uint8Array>();
  private readonly decoding = new Map<StemId, Promise<AudioBuffer | undefined>>();
  private readonly els = new Map<StemId, HTMLAudioElement>();
  private readonly gains = new Map<StemId, GainNode>();
  /** Volumen general: todas las pistas pasan por aquí antes de los altavoces. */
  readonly out = (() => {
    const g = this.ctx.createGain();
    g.connect(this.ctx.destination);
    return g;
  })();
  /** Lo que suena (la canción con sus volúmenes): para restarlo del sonido del PC al cantar con amigos. */
  readonly stream = (() => {
    const d = this.ctx.createMediaStreamDestination();
    this.out.connect(d);
    return d.stream;
  })();
  private readonly offVolume = onMasterVolume((v) => this.out.gain.setTargetAtTime(perceptualGain(v), this.ctx.currentTime, 0.03));
  private readonly urls: string[] = [];
  /** Última resincronización de cada pista (para no buscar en bucle mientras termina de buscar). */
  private readonly resyncAt = new Map<HTMLAudioElement, number>();
  private closed = false;
  private offset = 0;
  playing = false;
  rate = 1;
  /** Tramo que se repite (segundos), o null. */
  loop: { start: number; end: number } | null = null;
  onEnded: (() => void) | null = null;

  /** La pista descomprimida (solo la primera vez se descomprime; luego queda guardada). */
  decode(stem: StemId): Promise<AudioBuffer | undefined> {
    const have = this.buffers.get(stem);
    if (have) return Promise.resolve(have);
    let p = this.decoding.get(stem);
    if (!p) {
      const bytes = this.mp3.get(stem);
      p = bytes
        ? this.ctx
            .decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
            .then((b) => {
              this.buffers.set(stem, b);
              return b;
            })
            .catch(() => undefined)
        : Promise.resolve(undefined);
      this.decoding.set(stem, p);
    }
    return p;
  }

  add(stem: StemId, mp3: Uint8Array): void {
    this.mp3.set(stem, mp3);
    const url = URL.createObjectURL(new Blob([mp3 as unknown as BlobPart], { type: 'audio/mpeg' }));
    this.urls.push(url);
    const el = new Audio(url);
    el.preload = 'auto';
    el.preservesPitch = true;
    const gain = this.ctx.createGain();
    this.ctx.createMediaElementSource(el).connect(gain);
    gain.connect(this.out);
    this.els.set(stem, el);
    this.gains.set(stem, gain);
  }

  get duration(): number {
    // Del propio audio (en cuanto lee la cabecera); si no, de lo ya descomprimido.
    const fromEls = [...this.els.values()].map((e) => (Number.isFinite(e.duration) ? e.duration : 0));
    return Math.max(0, ...fromEls, ...[...this.buffers.values()].map((b) => b.duration));
  }

  private get master(): HTMLAudioElement | undefined {
    return this.els.values().next().value;
  }

  position(): number {
    return this.master ? this.master.currentTime : this.offset;
  }

  async play(from?: number): Promise<void> {
    await this.ctx.resume();
    const t = from ?? this.position();
    for (const el of this.els.values()) {
      el.currentTime = t;
      el.playbackRate = this.rate;
    }
    await Promise.all([...this.els.values()].map((el) => el.play().catch(() => {})));
    this.playing = true;
  }

  pause(): void {
    this.offset = this.position();
    for (const el of this.els.values()) el.pause();
    this.playing = false;
  }

  seek(t: number): void {
    const target = Math.max(0, Math.min(this.duration, t));
    this.offset = target;
    for (const el of this.els.values()) el.currentTime = target;
  }

  setRate(rate: number): void {
    this.rate = rate;
    for (const el of this.els.values()) el.playbackRate = rate;
  }

  /** Cada pocos ms: mantiene las pistas juntas, repite el tramo del bucle y avisa del final. */
  tick(): void {
    const m = this.master;
    if (!m || !this.playing) return;
    const t = m.currentTime;
    // Un bucle que llega al final de la canción: el audio «termina» antes de llegar a loop.end.
    if (this.loop && m.ended) {
      void this.play(this.loop.start);
      return;
    }
    if (this.loop && (t >= this.loop.end || t < this.loop.start - 0.5)) {
      this.seek(this.loop.start);
      return;
    }
    // Una pista que se separa más de 0,12 s se recoloca, salvo si ya está buscando o se recolocó
    // hace menos de medio segundo (buscar en un MP3 tarda; repetirlo daría tirones).
    const now = performance.now();
    for (const el of this.els.values()) {
      if (el === m || el.seeking || el.readyState < 3) continue;
      if (Math.abs(el.currentTime - t) > 0.12 && now - (this.resyncAt.get(el) ?? 0) > 500) {
        el.currentTime = t;
        this.resyncAt.set(el, now);
      }
    }
    if (m.ended) {
      this.playing = false;
      this.offset = 0;
      // Al terminar, todo vuelve al principio (para que ▶ empiece de nuevo, no en el final).
      for (const el of this.els.values()) {
        el.pause();
        el.currentTime = 0;
      }
      this.onEnded?.();
    }
  }

  setGain(stem: StemId, value: number): void {
    this.gains.get(stem)?.gain.setTargetAtTime(value, this.ctx.currentTime, 0.02);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.offVolume();
    for (const el of this.els.values()) {
      el.pause();
      el.removeAttribute('src');
    }
    for (const u of this.urls) URL.revokeObjectURL(u);
    void this.ctx.close().catch(() => {});
  }
}
/** Mezcla a mono las pistas indicadas. */
function monoMix(buffers: AudioBuffer[]): Float32Array | null {
  if (!buffers.length) return null;
  const length = Math.max(...buffers.map((b) => b.length));
  const out = new Float32Array(length);
  for (const b of buffers) {
    for (let c = 0; c < b.numberOfChannels; c++) {
      const data = b.getChannelData(c);
      const g = 1 / b.numberOfChannels;
      for (let i = 0; i < data.length; i++) out[i] = out[i]! + data[i]! * g;
    }
  }
  return out;
}

const analysisCache = new Map<string, MediaAnalysisResult>();
/** Notas de guitarra, bajo y piano ya transcritas, por vídeo (sobreviven a cambiar de vídeo). */
const stemNotesCache = new Map<string, StemNotes>();
/** Transcripciones en marcha: si se pide otra vez la misma (al reabrir el vídeo), se espera esa. */
const stemNotesInFlight = new Map<string, Promise<{ notes: [number, number, number, number][]; lead?: [number, number, number, number][]; layers?: { split?: string } } | null>>();
function fetchStemNotes(bridge: NonNullable<NonNullable<ReturnType<typeof desktop>>['media']>, id: string, stem: 'guitar' | 'bass' | 'piano' | 'vocals' | 'other' | 'violin', background = false) {
  const key = `${id}|${stem}`;
  let p = stemNotesInFlight.get(key);
  if (!p) {
    p = (bridge.stemNotes?.(id, stem, background) ?? Promise.resolve(null)).catch(() => null).finally(() => stemNotesInFlight.delete(key));
    stemNotesInFlight.set(key, p);
  }
  return p;
}
/** Pausa del procesado de canciones (botón de la lista): lo que se prepara detrás espera aquí. */
let pausedNow = false;
let resumeWaiters: (() => void)[] = [];
function setPausedNow(p: boolean) {
  pausedNow = p;
  if (!p) for (const r of resumeWaiters.splice(0)) r();
}
function untilResumed(say?: (msg: string) => void): Promise<void> {
  if (!pausedNow) return Promise.resolve();
  say?.('En pausa');
  return new Promise((r) => resumeWaiters.push(r));
}
const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

type MediaBridge = NonNullable<NonNullable<ReturnType<typeof desktop>>['media']>;
/** Análisis en marcha por vídeo: abrirlo mientras se prepara en segundo plano espera a ese, no empieza otro. */
const analysisInFlight = new Map<string, { promise: Promise<MediaAnalysisResult | null>; listeners: Set<(p: number) => void> }>();

/**
 * Acordes, tempo y compases de un vídeo, en un hilo aparte, y guardado en disco (analysis.json) para no
 * repetirlo nunca. Primero las notas de bajo, guitarra y piano (la red neuronal; guardadas también),
 * que afinan los acordes. `decode` da cada pista descomprimida.
 */
function analyzeVideo(
  bridge: MediaBridge,
  id: string,
  stems: StemId[],
  decode: (s: StemId) => Promise<AudioBuffer | undefined>,
  hooks: { onProgress?: (p: number) => void; onNotes?: (notes: StemNotes) => void; onWorking?: (msg: string | null) => void } = {},
): Promise<MediaAnalysisResult | null> {
  const running = analysisInFlight.get(id);
  if (running) {
    if (hooks.onProgress) running.listeners.add(hooks.onProgress);
    return running.promise;
  }
  const listeners = new Set<(p: number) => void>(hooks.onProgress ? [hooks.onProgress] : []);
  const promise = (async () => {
    const neural: Partial<Record<'bass' | 'guitar' | 'piano', [number, number, number, number][]>> = {};
    if (bridge.stemNotes) {
      const LABEL = { bass: 'el bajo', guitar: 'la guitarra', piano: 'el piano' } as const;
      const current = { ...(stemNotesCache.get(id) ?? {}) };
      for (const stem of ['bass', 'guitar', 'piano'] as const) {
        if (!stems.includes(stem)) continue;
        if (current[stem]?.status === 'done' && current[stem]!.notes) {
          neural[stem] = current[stem]!.notes;
          continue;
        }
        if (current[stem]?.status === 'none') continue;
        hooks.onWorking?.(`La red neuronal escucha ${LABEL[stem]} nota a nota (ya puedes reproducir)…`);
        current[stem] = { status: 'working' };
        hooks.onNotes?.({ ...current });
        const res = await fetchStemNotes(bridge, id, stem);
        current[stem] = res?.notes.length ? { status: 'done', notes: res.notes, lead: res.lead, layers: res.layers } : { status: 'none' };
        stemNotesCache.set(id, { ...current });
        if (res?.notes.length) neural[stem] = res.notes;
        hooks.onNotes?.({ ...current });
      }
      hooks.onWorking?.(null);
    }
    const bassNotes = neural.bass ?? null;
    const harmonyNotes = [...(neural.guitar ?? []), ...(neural.piano ?? [])].sort((x, y) => x[0] - y[0]);
    const wanted = (['guitar', 'piano', 'other', 'bass', 'drums', 'vocals'] as StemId[]).filter((s) => stems.includes(s));
    const decoded = await Promise.all(wanted.map(decode));
    const buf = new Map<StemId, AudioBuffer>();
    wanted.forEach((s, i) => decoded[i] && buf.set(s, decoded[i]!));
    const pick = (list: StemId[]) => list.map((s) => buf.get(s)).filter((b): b is AudioBuffer => !!b);
    // Acordes con guitarra, piano y resto; el bajo aparte (marca la raíz). Sin esas pistas, todo junto.
    const harmonic = monoMix(pick(['guitar', 'piano', 'other'])) ?? monoMix(pick(['bass']));
    if (!harmonic) return null;
    const bass = monoMix(pick(['bass']));
    const guitar = monoMix(pick(['guitar']));
    const drums = monoMix(pick(['drums']));
    const vocals = monoMix(pick(['vocals']));
    const sampleRate = buf.values().next().value!.sampleRate;
    // Pulsos y compases de la red neuronal (beats.json; la primera vez tarda unos segundos en la GPU).
    hooks.onWorking?.('La red neuronal busca el pulso y los compases…');
    const nb = await bridge.beats?.(id).catch(() => null);
    hooks.onWorking?.(null);
    const neuralBeats = nb?.beats?.length ? { beats: nb.beats, downbeats: nb.downbeats ?? [], meter: nb.meter === 3 ? 3 : 4 } : null;
    const result = await new Promise<MediaAnalysisResult>((resolve, reject) => {
      const worker = new Worker(new URL('../mediaAnalysis.worker.ts', import.meta.url), { type: 'module' });
      worker.onerror = (ev) => {
        worker.terminate();
        reject(new Error(ev.message || 'error en el análisis'));
      };
      worker.onmessage = (e: MessageEvent<{ progress?: number; result?: MediaAnalysisResult }>) => {
        if (e.data.progress !== undefined) for (const l of listeners) l(e.data.progress);
        if (e.data.result) {
          worker.terminate();
          resolve(e.data.result);
        }
      };
      const request: MediaAnalysisRequest = { sampleRate, harmonic, bass, bassNotes, harmonyNotes: harmonyNotes.length ? harmonyNotes : null, guitar, drums, vocals, neuralBeats };
      worker.postMessage(request, [harmonic.buffer, ...(bass ? [bass.buffer] : []), ...(guitar ? [guitar.buffer] : []), ...(drums ? [drums.buffer] : []), ...(vocals ? [vocals.buffer] : [])]);
    });
    analysisCache.set(id, result);
    await bridge.saveAnalysis?.(id, { version: VIDEO_ANALYSIS_VERSION, result }).catch(() => undefined);
    return result;
  })().finally(() => analysisInFlight.delete(id));
  analysisInFlight.set(id, { promise, listeners });
  return promise;
}

/** El análisis guardado en disco, si es de esta versión. */
async function savedAnalysis(bridge: MediaBridge, id: string): Promise<MediaAnalysisResult | null> {
  if (analysisCache.has(id)) return analysisCache.get(id)!;
  const saved = await bridge.analysis?.(id).catch(() => null);
  if (saved?.version === VIDEO_ANALYSIS_VERSION && saved.result?.bars) {
    analysisCache.set(id, saved.result);
    return saved.result;
  }
  return null;
}

export function VideoPanel({ active = true, onOpenProgressions, onOpenTabs, onOpenExplore, onOpenScore }: { active?: boolean; onOpenProgressions: () => void; onOpenTabs?: () => void; onOpenExplore?: (songId?: string) => void; onOpenScore?: (id: string) => void }) {
  const bridge = desktop()?.media;
  const [items, setItems] = useState<MediaMeta[]>([]);
  const [url, setUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<MediaAnalysisResult | null>(null);
  const [analysisProgress, setAnalysisProgress] = useState<number | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [levels, setLevels] = useState<Record<StemId, { volume: number; mute: boolean; solo: boolean }>>(() =>
    Object.fromEntries((Object.keys(STEM_LABEL) as StemId[]).map((s) => [s, { volume: 1, mute: false, solo: false }])) as Record<StemId, { volume: number; mute: boolean; solo: boolean }>,
  );
  /** Para qué instrumento se dibujan los acordes; «bassGuide» es la guía de bajo (raíz, quinta y octava). */
  const [chordView, setKind] = useState<Exclude<DiagramKind, null> | 'bassGuide'>('guitar');
  const kind: Exclude<DiagramKind, null> = chordView === 'bassGuide' ? 'bass' : chordView;
  /** El panel de al lado del vídeo (acordes o letra) se puede plegar para dejar sitio. */
  const [sideOpen, setSideOpen] = useState(() => {
    try {
      return localStorage.getItem('imelody.video.side') !== 'closed';
    } catch {
      return true;
    }
  });
  const toggleSide = () =>
    setSideOpen((o) => {
      try {
        localStorage.setItem('imelody.video.side', o ? 'closed' : 'open');
      } catch {
        /* solo esta sesión */
      }
      return !o;
    });
  const [addedToExplore, setAddedToExplore] = useState(false);
  /** Qué pestaña se ve debajo de la reproducción (se recuerda). */
  const [section, setSection] = useState<VideoSection>(() => {
    try {
      const v = localStorage.getItem('imelody.video.section');
      return VIDEO_SECTIONS.some((s) => s.id === v) ? (v as VideoSection) : 'instruments';
    } catch {
      return 'instruments';
    }
  });
  const chooseSection = (s: VideoSection) => {
    setSection(s);
    try {
      localStorage.setItem('imelody.video.section', s);
    } catch {
      /* solo esta sesión */
    }
  };
  /** Acordes sencillos (tríadas) y formas con cejilla: los mismos junto al vídeo, en la línea de tiempo y al tocar la progresión. */
  const [simpleChords, setSimpleChords] = useState(true);
  /** Debajo del vídeo: nada, la letra con acordes o la práctica de canto. */
  const [view, setView] = useState<'none' | 'lyrics' | 'sing'>('none');
  const viewRef = useRef(view);
  viewRef.current = view;
  const lyrics = useLyrics(openId);
  // Al cantar, la voz original se quita (karaoke); al salir, vuelve como estaba.
  const voiceBeforeSing = useRef<number | null>(null);
  useEffect(() => {
    if (view === 'sing') {
      setLevels((l) => {
        if (!l.vocals) return l;
        voiceBeforeSing.current = l.vocals.volume;
        return { ...l, vocals: { ...l.vocals, volume: 0, mute: false, solo: false } };
      });
    } else if (voiceBeforeSing.current !== null) {
      const v = voiceBeforeSing.current;
      voiceBeforeSing.current = null;
      setLevels((l) => (l.vocals ? { ...l, vocals: { ...l.vocals, volume: v } } : l));
    }
  }, [view]);
  const [volume, setVolumeState] = useState(getMasterVolume());
  useEffect(() => onMasterVolume(setVolumeState), []);
  const playheadRef = useRef<HTMLElement>(null);
  const getPosition = useCallback(() => playerRef.current?.position() ?? 0, []);
  const lyricWords = useMemo(() => (lyrics.lyrics ? lyrics.lyrics.segments.flatMap((sg) => sg.words.map((w) => ({ start: w.start, end: w.end }))) : undefined), [lyrics.lyrics]);
  const [useCapo, setUseCapo] = useState(false);
  const [stemNotes, setStemNotes] = useState<StemNotes>({});
  // Bajo y guitarra en alta calidad (MuScriptor): estado del vídeo abierto.
  const [hq, setHq] = useState<HqStatus | null>(null);
  const [songInstruments, setSongInstruments] = useState<SongInstrument[] | null>(null);
  // Qué instrumentos suenan (se reconoce una vez y se guarda junto a las pistas).
  useEffect(() => {
    setSongInstruments(null);
    if (!openId || !bridge?.instruments) return;
    let gone = false;
    bridge.instruments(openId).then(async (r) => {
      if (gone) return;
      setSongInstruments(r?.instruments ?? null);
      // Con violín, su partitura (sale de la pista «otros»).
      if (r?.instruments?.some((i) => i.id === 'violin')) {
        setStemNotes((cur) => ({ ...cur, violin: { status: 'working' } }));
        const res = await fetchStemNotes(bridge, openId, 'violin');
        if (gone) return;
        const entry = res?.notes.length ? { status: 'done' as const, notes: res.notes } : { status: 'none' as const };
        stemNotesCache.set(openId, { ...(stemNotesCache.get(openId) ?? {}), violin: entry });
        setStemNotes((cur) => ({ ...cur, violin: entry }));
      }
    }).catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [openId, bridge]);
  /** Las pistas ya suenan (aunque la red neuronal o el análisis sigan trabajando). */
  const [playerReady, setPlayerReady] = useState(false);
  // Cuándo suena la voz (de su pista separada): el karaoke no pide cantar donde solo hay música.
  const [voiced, setVoiced] = useState<((t: number) => boolean) | null>(null);
  useEffect(() => {
    setVoiced(null);
    if (!playerReady || view !== 'sing') return;
    // La voz se descomprime solo al cantar (para saber cuándo hay voz).
    let gone = false;
    void playerRef.current?.decode('vocals').then((buf) => {
      if (gone || !buf) return;
      const mono = buf.getChannelData(0);
      setVoiced(() => voiceActivity(mono, buf.sampleRate));
    });
    return () => {
      gone = true;
    };
  }, [playerReady, view, openId]);
  /** Lo que se está haciendo en segundo plano (sin bloquear la reproducción). */
  const [working, setWorking] = useState<string | null>(null);
  const playableRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<StemPlayer | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const timelineRef = useRef<HTMLDivElement | null>(null);

  const [processingPaused, setProcessingPaused] = useState(false);
  useEffect(() => {
    if (!bridge?.pauseState) return;
    const apply = (st: { paused: boolean }) => {
      setPausedNow(st.paused);
      setProcessingPaused(st.paused);
    };
    void bridge.pauseState().then(apply);
    return bridge.onPaused?.(apply);
  }, [bridge]);
  const togglePaused = () => void bridge?.setPaused?.(!processingPaused).then((st) => {
    setPausedNow(st.paused);
    setProcessingPaused(st.paused);
  });

  useEffect(() => {
    if (!bridge) return;
    void bridge.list().then(setItems);
    return bridge.onChanged((meta) =>
      setItems((list) => (meta.deleted ? list.filter((m) => m.id !== meta.id) : [meta, ...list.filter((m) => m.id !== meta.id)].sort((a, b) => b.added.localeCompare(a.added)))),
    );
  }, [bridge]);

  const open = items.find((m) => m.id === openId) ?? null;

  /* ---------- Preparar cada vídeo una vez, en segundo plano, con todo guardado ---------- */
  // Acordes, notas de cada instrumento y letra: lo que falte se calcula una sola vez y queda en
  // disco junto al vídeo. Abrirlo después es inmediato. Se hace de uno en uno y no empieza otro
  // mientras tienes un vídeo abierto (para no quitarle potencia).
  const [prep, setPrep] = useState<Record<string, string>>({});
  const prepDone = useRef(new Set<string>());
  const prepRunning = useRef(false);
  const [prepTick, setPrepTick] = useState(0);
  // Si algo falla con un vídeo, Dyli se pone triste.
  useEffect(() => {
    if (error) mascot.react('sad');
  }, [error]);

  // Dyli cuenta lo que se está haciendo: con el vídeo abierto, lo de ese vídeo; si no, lo que se prepara detrás.
  useEffect(() => {
    const pct = analysisProgress !== null ? Math.round(analysisProgress * 100) : null;
    const msg = loading ?? working ?? (pct !== null ? `Analizando acordes, tempo y compases… ${pct} %` : null);
    mascot.status('video', msg, analysisProgress);
  }, [loading, working, analysisProgress]);
  const prepSeen = useRef(new Map<string, string>());
  useEffect(() => {
    let current: string | null = null;
    for (const [id, msg] of Object.entries(prep)) {
      const before = prepSeen.current.get(id);
      prepSeen.current.set(id, msg);
      const title = items.find((m) => m.id === id)?.title ?? 'un vídeo';
      if (msg.startsWith('✓')) {
        if (before && !before.startsWith('✓')) mascot.cheer(`¡«${title.slice(0, 40)}» ya está preparado!`);
      } else if (!/No se pudieron/.test(msg)) current = `${title.slice(0, 40)}: ${msg.charAt(0).toLowerCase()}${msg.slice(1)}`;
    }
    mascot.status('prep', current);
  }, [prep, items]);
  useEffect(() => () => {
    mascot.status('video', null);
    mascot.status('prep', null);
  }, []);
  useEffect(() => {
    if (!bridge || openId || prepRunning.current || processingPaused) return;
    const next = items.find((m) => m.status === 'ready' && !prepDone.current.has(m.id));
    if (!next) return;
    prepRunning.current = true;
    prepDone.current.add(next.id);
    const id = next.id;
    const say = (msg: string) => setPrep((p) => ({ ...p, [id]: msg }));
    void (async () => {
      try {
        let result = await savedAnalysis(bridge, id);
        if (!result) {
          say('Preparando los acordes…');
          const decode = async (s: StemId) => {
            const bytes = await bridge.read(id, s);
            // Sin altavoces: un contexto «fuera de línea» solo para descomprimir.
            return new OfflineAudioContext(1, 1, 44100).decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer).catch(() => undefined);
          };
          result = await analyzeVideo(bridge, id, next.stems, decode, {
            onProgress: (p) => say(`Preparando los acordes… ${Math.round(p * 100)} %`),
            onWorking: (m) => m && say('Escuchando cada instrumento nota a nota…'),
          });
        }
        if (result) ensureExploreSong(id, next.title, result);
        // Las notas de cada pista: si ya están (y son de esta versión), el disco las da al instante.
        const stems = (['guitar', 'bass', 'piano', 'vocals', 'other'] as const).filter((s) => next.stems.includes(s));
        const current = { ...(stemNotesCache.get(id) ?? {}) };
        for (const s of stems) {
          if (current[s]?.status === 'done' || current[s]?.status === 'none') continue;
          await untilResumed(say);
          say(`Preparando las partituras (${STEM_LABEL[s].toLowerCase()})…`);
          const res = await fetchStemNotes(bridge, id, s, true);
          current[s] = res?.notes.length ? { status: 'done', notes: res.notes, lead: res.lead, layers: res.layers } : { status: 'none' };
          stemNotesCache.set(id, { ...current });
        }
        await untilResumed(say);
        const inst = await bridge.instruments?.(id, true).catch(() => null);
        if (inst?.instruments?.some((i) => i.id === 'violin') && current.violin?.status !== 'done') {
          await untilResumed(say);
          say('Preparando la partitura del violín…');
          const res = await fetchStemNotes(bridge, id, 'violin', true);
          current.violin = res?.notes.length ? { status: 'done', notes: res.notes } : { status: 'none' };
          stemNotesCache.set(id, { ...current });
        }
        // La letra (si la canción tiene voz y aún no está).
        if (bridge.lyrics && next.stems.includes('vocals')) {
          const l = await bridge.lyrics(id).catch(() => null);
          if (!l) {
            await untilResumed(say);
            say('Preparando la letra…');
            await bridge.lyrics(id, { create: true, background: true }).catch(() => null);
          }
        }
        say(result ? '✓ Todo preparado' : 'No se pudieron sacar los acordes');
      } catch (e) {
        say(`No se pudo preparar: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        prepRunning.current = false;
        setPrepTick((t) => t + 1);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, openId, items, prepTick, processingPaused]);

  /* ---------- Navegación: la lista o un vídeo abierto, nunca las dos ---------- */
  const listScroll = useRef(0);
  const mainEl = () => document.querySelector('main.workspace-main') as HTMLElement | null;
  const openItem = (id: string) => {
    if (!openId) listScroll.current = mainEl()?.scrollTop ?? 0;
    setOpenId(id);
    requestAnimationFrame(() => mainEl()?.scrollTo({ top: 0 }));
  };
  const backToList = () => {
    // Fuera del vídeo no hace falta tener sus pistas en memoria (pueden ser cientos de MB).
    playerRef.current?.close();
    playerRef.current = null;
    videoRef.current?.pause();
    setPlaying(false);
    setPlayerReady(false);
    setOpenId(null);
    requestAnimationFrame(() => mainEl()?.scrollTo({ top: listScroll.current }));
  };

  // Esc vuelve a la lista de vídeos, como en las demás pestañas (solo con esta pestaña a la vista).
  useEffect(() => {
    if (!active || !openId) return;
    const onKey = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      if (ev.key === 'Escape' && !(target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) backToList();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, openId]);

  // Cargar las pistas y analizarlas. Todo comprueba `cancelled`: si cambias de vídeo a mitad, lo
  // del anterior no debe escribir en la pantalla del nuevo.
  useEffect(() => {
    if (!bridge || !openId || open?.status !== 'ready') return;
    let cancelled = false;
    playerRef.current?.close();
    const player = new StemPlayer();
    playerRef.current = player;
    player.onEnded = () => setPlaying(false);
    player.setRate(1);
    setRateState(1);
    setLoopState(null);
    setPlaying(false);
    setPlayerReady(false);
    setPosition(0);
    setVideoUrl(null);
    setWorking(null);
    setAnalysisProgress(null);
    setError(null);
    // Volúmenes, silencios y «solo» empiezan limpios en cada vídeo.
    setLevels(Object.fromEntries((Object.keys(STEM_LABEL) as StemId[]).map((s) => [s, { volume: 1, mute: false, solo: false }])) as typeof levels);
    setAnalysis(analysisCache.get(openId) ?? null);
    setStemNotes(stemNotesCache.get(openId) ?? {});
    setAddedToExplore(false);
    void (async () => {
      try {
        setLoading('Cargando pistas…');
        // Las seis pistas a la vez y sin descomprimir: el MP3 suena directamente (antes se
        // descomprimían una a una cada vez que se abría el vídeo, y era lo que más tardaba).
        const [all, url] = await Promise.all([Promise.all(open.stems.map((s) => bridge.read(openId, s))), bridge.videoUrl(openId)]);
        if (cancelled) return;
        open.stems.forEach((s, i) => player.add(s, all[i]!));
        setVideoUrl(url);
        setLoading(null);
        setPlayerReady(true);
        // Acordes: los guardados (si ya se prepararon) o, la primera vez, se calculan y se guardan.
        let result = await savedAnalysis(bridge, openId);
        if (cancelled) return;
        if (!result) {
          setAnalysisProgress(0);
          result = await analyzeVideo(bridge, openId, open.stems, (s) => player.decode(s), {
            onProgress: (p) => !cancelled && setAnalysisProgress(p),
            onWorking: (m) => !cancelled && setWorking(m),
            onNotes: (n) => !cancelled && setStemNotes(n),
          });
          if (cancelled) return;
          setAnalysisProgress(null);
          if (!result) {
            setError(`No se pudo analizar «${open.title}».`);
            return;
          }
        }
        setAnalysis(result);
        ensureExploreSong(openId, open.title, result);
        // Las notas de cada pista (guardadas en disco: si ya están, llegan al instante).
        void transcribeStems(openId, open.stems, () => cancelled);
      } catch (e) {
        if (cancelled) return;
        setLoading(null);
        setWorking(null);
        setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, openId, open?.status]);

  /** La canción del vídeo en Explorar: se crea (o se rehace si salió de un análisis viejo y no la tocaste). */
  const ensureExploreSong = (id: string, title: string, result: MediaAnalysisResult) => {
    const song = songFromVideo({ id, title }, result);
    if (song && videoSongOutdated(song.id)) upsertUserSong(song);
    setAddedToExplore(loadUserSongs().some((s) => s.id === `video-${id}`));
  };
  useEffect(() => () => playerRef.current?.close(), []);
  // Al cambiar de pestaña o abrir otra vista, las pistas se pausan (se puede seguir donde se quedó).
  useEffect(() => {
    const onStop = () => {
      if (playerRef.current?.playing) playerRef.current.pause();
      videoRef.current?.pause();
      setPlaying(false);
    };
    window.addEventListener(STOP_PLAYBACK_EVENT, onStop);
    return () => window.removeEventListener(STOP_PLAYBACK_EVENT, onStop);
  }, []);

  // Volúmenes: el solo manda sobre el resto.
  useEffect(() => {
    const player = playerRef.current;
    if (!player) return;
    const anySolo = Object.values(levels).some((l) => l.solo);
    for (const [stem, l] of Object.entries(levels) as [StemId, (typeof levels)[StemId]][]) {
      player.setGain(stem, l.mute || (anySolo && !l.solo) ? 0 : l.volume);
    }
  }, [levels, loading]);

  // Reloj: posición, vídeo sincronizado y línea de acordes que sigue la reproducción.
  useEffect(() => {
    let raf = 0;
    let last = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const player = playerRef.current;
      if (!player) return;
      // La línea de acordes se mueve en cada fotograma (fluida); el resto de la vista, 30 veces
      // por segundo, que basta para que letra y acordes vayan a la par sin cargar el equipo.
      const ph = playheadRef.current;
      if (ph && viewRef.current !== 'sing') ph.style.transform = `translateX(${player.position() * PX_PER_SECOND}px)`;
      const tl = timelineRef.current;
      // Cantando, la línea de acordes no se mueve (no se ve y cada desplazamiento obliga a repintar).
      if (tl && player.playing && viewRef.current !== 'sing') tl.scrollLeft = Math.max(0, player.position() * PX_PER_SECOND - tl.clientWidth / 3);
      // Cantando, el karaoke lleva su propio reloj a 60+ fps: el resto de la página (partituras,
      // tablaturas, batería…) se repinta solo 4 veces por segundo para no robarle fotogramas.
      const every = viewRef.current === 'sing' ? 1000 : 33;
      if (now - last < 33) return;
      player.tick();
      const video = videoRef.current;
      if (video) {
        if (video.playbackRate !== player.rate) video.playbackRate = player.rate;
        if (player.playing && Math.abs(video.currentTime - player.position()) > 0.2) video.currentTime = player.position();
        if (!player.playing && !video.paused) video.pause();
      }
      if (now - last < every) return;
      last = now;
      const pos = player.position();
      setPosition(pos);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const togglePlay = async () => {
    const player = playerRef.current;
    if (!player) return;
    if (player.playing) {
      player.pause();
      videoRef.current?.pause();
      setPlaying(false);
    } else {
      await player.play();
      const video = videoRef.current;
      if (video) {
        video.currentTime = player.position();
        void video.play().catch(() => {});
      }
      setPlaying(true);
    }
  };
  /* ---------- Practicar un tramo: más lento (sin cambiar el tono) y en bucle ---------- */
  const [rate, setRateState] = useState(1);
  const [loop, setLoopState] = useState<{ start: number; end: number; label: string } | null>(null);
  const setRate = (r: number) => {
    setRateState(r);
    playerRef.current?.setRate(r);
  };
  const setLoop = useCallback((l: { start: number; end: number; label: string } | null) => {
    setLoopState(l);
    const player = playerRef.current;
    if (!player) return;
    player.loop = l ? { start: l.start, end: l.end } : null;
    if (l) {
      player.seek(l.start);
      if (videoRef.current) videoRef.current.currentTime = l.start;
    }
  }, []);
  /** Repite `n` compases desde el que suena ahora. */
  const loopBars = (n: number) => {
    const bars = analysis?.bars ?? [];
    const pos = playerRef.current?.position() ?? 0;
    let i = bars.findIndex((b) => pos >= b.start && pos < b.end);
    if (i < 0) {
      const next = bars.findIndex((b) => b.start > pos);
      i = next >= 0 ? next : Math.max(0, bars.length - n);
    }
    const from = bars[i];
    const to = bars[Math.min(bars.length - 1, i + n - 1)];
    if (from && to) setLoop({ start: from.start, end: to.end, label: `${n} ${n > 1 ? 'compases' : 'compás'} desde el ${i + 1}` });
  };

  const seek = useCallback((t: number) => {
    playerRef.current?.seek(t);
    if (videoRef.current) videoRef.current.currentTime = t;
    setPosition(t);
  }, []);

  const addUrl = async () => {
    if (!bridge) return;
    setError(null);
    try {
      const meta = await bridge.addUrl(url);
      setUrl('');
      openItem(meta.id);
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));
    }
  };

  const sendProgression = (chords: Chord[], note = '') => {
    try {
      localStorage.setItem(SHARED_PROGRESSION_KEY, JSON.stringify({ title: `Acordes de «${open?.title ?? 'vídeo'}»${note ? ` (${note})` : ''}`, chords, pending: true }));
    } catch {
      /* sin almacenamiento */
    }
    onOpenProgressions();
  };

  useEffect(() => {
    if (!openId || !bridge?.hqStatus) {
      setHq(null);
      return undefined;
    }
    let alive = true;
    void bridge.hqStatus(openId).then((st) => alive && setHq(st)).catch(() => {});
    const off = bridge.onHqChanged?.((st) => {
      if (st.id !== openId || !alive) return;
      setHq(st);
      if (st.state === 'done' && open) {
        // Notas nuevas: se vuelven a pedir el bajo y la guitarra (ahora llegan las de alta calidad).
        const cur = { ...(stemNotesCache.get(openId) ?? {}) };
        delete cur.bass;
        delete cur.guitar;
        stemNotesCache.set(openId, cur);
        setStemNotes(cur);
        void transcribeStems(openId, open.stems as StemId[], () => !alive);
        mascot.cheer('¡Bajo y guitarra en alta calidad listos!');
      }
    });
    return () => {
      alive = false;
      off?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId]);
  const askHq = async () => {
    if (!openId || !bridge?.hqNotes) return;
    try {
      setHq(await bridge.hqNotes(openId));
    } catch (e) {
      mascot.say(e instanceof Error ? e.message : 'No se pudo empezar.', 5000);
    }
  };

  /** Pide a la red neuronal las notas de guitarra, bajo y piano (las que tenga el vídeo), en orden. */
  const transcribeStems = async (id: string, stems: StemId[], cancelled: () => boolean) => {
    if (!bridge?.stemNotes) return;
    const current = { ...(stemNotesCache.get(id) ?? {}) };
    // La voz va al final: su partitura no hace falta para los acordes.
    for (const stem of ['guitar', 'bass', 'piano', 'vocals', 'other'] as const) {
      // Lo que ya está, o lo que la red no pudo transcribir, no se repite (sería otra espera larga).
      if (!stems.includes(stem) || current[stem]?.status === 'done' || current[stem]?.status === 'none') continue;
      current[stem] = { status: 'working' };
      stemNotesCache.set(id, { ...current });
      if (!cancelled()) setStemNotes({ ...current });
      const res = await fetchStemNotes(bridge, id, stem);
      current[stem] = res?.notes.length ? { status: 'done', notes: res.notes, lead: res.lead, layers: res.layers } : { status: 'none' };
      stemNotesCache.set(id, { ...current });
      if (!cancelled()) setStemNotes({ ...current });
    }
  };

  /** Una tablatura sacada del vídeo, a la pestaña Tablaturas («Volver» trae de vuelta aquí). */
  const openTab = (title: string, events: TabRequest['events'], tuningId = 'guitar') => {
    if (!onOpenTabs || !events.length) return;
    const req: TabRequest = { title: `${title} · ${open?.title ?? ''}`, events, beats: analysis?.beatsPerBar ?? 4, tempo: analysis?.bpm ?? 100, tuningId, returnTo: 'videos' };
    try {
      localStorage.setItem(TAB_REQUEST_KEY, JSON.stringify(req));
    } catch {
      /* sin almacenamiento */
    }
    onOpenTabs();
  };

  /** La melodía de la voz, como tablatura: el tiempo real se pasa a pulsos con el tempo detectado. */
  const melodyToTab = () => {
    if (!analysis?.melody.length || !onOpenTabs) return;
    const bpm = analysis.bpm ?? 100;
    // La misma cuadrícula de compases que el resto (tablaturas de guitarra y bajo, MIDI).
    const beat = beatClock(analysis.bars, analysis.beatsPerBar ?? 4);
    const events = analysis.melody.map((n, i) => {
      const next = analysis.melody[i + 1];
      const start = Math.round(beat(n.time) * 4) / 4;
      const end = next ? Math.round(beat(next.time) * 4) / 4 : start + 1;
      return { start, duration: Math.max(0.25, Math.min(2, end - start)), midis: [n.midi] };
    });
    const req: TabRequest = { title: `Melodía de la voz · ${open?.title ?? ''}`, events, beats: 4, tempo: bpm, tuningId: kind === 'ukelele' ? 'ukulele' : kind === 'piano' ? 'guitar' : kind, returnTo: 'videos' };
    try {
      localStorage.setItem(TAB_REQUEST_KEY, JSON.stringify(req));
    } catch {
      /* sin almacenamiento */
    }
    onOpenTabs();
  };

  if (!bridge) {
    return (
      <div className="panel">
        <h2>Vídeos</h2>
        <p className="hint">Esta función necesita la app de escritorio.</p>
      </div>
    );
  }

  // Una sola línea de acordes para todo: sale de los compases, como la progresión para tocar.
  const chordLine = (() => {
    if (!analysis) return [] as { start: number; end: number; symbol: string }[];
    const map = simpleChords ? simplifyChord : (s: string) => s;
    return analysis.bars?.length ? barChordSegments(analysis.bars, map) : analysis.segments.map((s) => ({ start: s.start, end: s.end, symbol: map(s.symbol) }));
  })();
  const capo = kind === 'guitar' && useCapo ? suggestCapo(chordLine.map((s) => s.symbol)).capo : 0;
  /** Cómo se toca con la cejilla puesta (la forma), o el acorde tal cual sin ella. */
  const shapeOf = (sym: string) => (capo ? transposeSymbol(sym, -capo).replace(/\/.*$/, '') : sym);
  const current = chordLine.find((s) => position >= s.start && position < s.end) ?? null;
  const next = chordLine.find((s) => s.start > position) ?? null;
  const currentChord = current ? parseChordSymbol(shapeOf(current.symbol)) : null;
  const vocalNote = analysis?.melody.filter((n) => n.time <= position && position - n.time < 1.2).pop() ?? null;
  const duration = playerRef.current?.duration ?? 0;

  return (
    <div className="panel video-panel">
      <h2>Vídeos y canciones</h2>
      {!openId && (
      <p className="hint">
        Pega un enlace (YouTube y otros) o elige un vídeo o audio de tu PC: se separan voz, batería, bajo, guitarra, piano
        y el resto, puedes escuchar cada uno por separado y se sacan los acordes, la tonalidad, el tempo y la progresión.
        Usa solo vídeos que tengas derecho a descargar.
      </p>
      )}
      {!openId && (
      <>
      <div className="row">
        <input type="text" placeholder="https://www.youtube.com/watch?v=…" value={url} onChange={(e) => setUrl(e.target.value)} style={{ flex: '1 1 320px' }}
          onKeyDown={(e) => { if (e.key === 'Enter' && url.trim()) void addUrl(); }} />
        <button className="btn" onClick={() => void addUrl()} disabled={!url.trim()}>Analizar enlace</button>
        <button className="btn ghost" onClick={() => void bridge.addFile()}>＋ Archivo de mi PC…</button>
      </div>
      {error && <p className="notice-warn">{error}</p>}

      {bridge.setPaused && (processingPaused || items.some((m) => m.status === 'pending' || m.status === 'working') || Object.values(prep).some((p) => !p.startsWith('✓') && !/No se pud/.test(p))) && (
        <div className={`processing-bar ${processingPaused ? 'paused' : ''}`}>
          <span>
            {processingPaused
              ? '⏸ Procesado en pausa: las canciones pendientes esperan y la que iba a medias sigue donde se quedó al reanudar.'
              : 'Se están procesando canciones. Si el karaoke va lento, pausa el procesado.'}
          </span>
          <button className={processingPaused ? 'btn' : 'btn ghost'} onClick={togglePaused}>
            {processingPaused ? '▶ Reanudar procesado' : '⏸ Pausar procesado'}
          </button>
        </div>
      )}

      <div className="sheet-library" style={{ marginTop: 12 }}>
        {items.length === 0 && <p className="muted">Todavía no hay vídeos.</p>}
        {items.map((m) => (
          <div key={m.id} className={`sheet-item ${m.id === openId ? 'active' : ''} status-${m.status}`}>
            <button className="sheet-item-main" onClick={() => openItem(m.id)} disabled={m.status !== 'ready'} title={m.source}>
              <strong>{m.title}</strong>
              <span className="muted">
                {m.status === 'working' || m.status === 'pending' ? m.progress || STATUS_TEXT[m.status] : m.status === 'ready' ? (prep[m.id] ?? 'Listo') : STATUS_TEXT[m.status]}
                {m.status === 'failed' && m.error ? ` · ${m.error}` : ''}
              </span>
            </button>
            {m.status === 'failed' && <button className="btn ghost small" onClick={() => void bridge.retry(m.id)}>Reintentar</button>}
            <button className="btn ghost small" onClick={() => void bridge.reveal(m.id)} title="Abrir la carpeta con las pistas">Carpeta</button>
            <button className="btn ghost small" onClick={() => void bridge.remove(m.id)} aria-label={`Quitar ${m.title}`}>×</button>
          </div>
        ))}
      </div>
      </>
      )}

      {openId && (
        <div className="explore-nav">
          <button className="btn ghost small" onClick={backToList}>← Mis vídeos</button>
          <span className="explore-nav-title">{open?.title ?? ''}</span>
          <div className="spacer" />
          {open && open.status !== 'ready' && <span className="muted">{open.status === 'failed' ? `No se pudo: ${open.error ?? ''}` : open.progress || 'Procesando…'}</span>}
          {open?.status === 'failed' && <button className="btn ghost small" onClick={() => void bridge.retry(open.id)}>Reintentar</button>}
        </div>
      )}

      {open && open.status === 'ready' && (
        <div className="card video-work" style={{ marginTop: 12 }}>
          <div className="row video-meta">
            {analysis?.key && <span className="video-badge">Tonalidad <strong>{keyToString(analysis.key)}</strong></span>}
            {analysis?.bpm && <span className="video-badge"><strong>{analysis.bpm}</strong> BPM</span>}
            {(loading ?? working) && <span className="muted video-line">{loading ?? working}</span>}
            {analysisProgress !== null && <span className="muted video-line">Analizando acordes y tempo… {Math.round(analysisProgress * 100)} %</span>}
            <div className="spacer" />
            {onOpenExplore && addedToExplore && <button className="btn ghost small" onClick={() => onOpenExplore(`video-${openId}`)} title="La misma canción en Explorar, con su letra, sus partituras y la canción original">Abrir en Explorar</button>}
          </div>
          {error && <p className="notice-warn">{error}</p>}

          {/* Qué se ve junto al vídeo: los acordes, la letra con acordes o el karaoke. */}
          <div className="seg video-views" role="tablist">
            <button role="tab" aria-selected={view === 'none'} className={view === 'none' ? 'active' : ''} onClick={() => setView('none')}>Acordes</button>
            <button role="tab" aria-selected={view === 'lyrics'} className={view === 'lyrics' ? 'active' : ''} onClick={() => setView('lyrics')}>Letra y acordes</button>
            <button role="tab" aria-selected={view === 'sing'} className={view === 'sing' ? 'active' : ''} onClick={() => setView('sing')}>Cantar</button>
          </div>

          <div className={`video-stage-wrap view-${view} ${view !== 'sing' && !sideOpen ? 'side-closed' : ''}`}>
            {videoUrl && <video ref={videoRef} src={videoUrl} muted playsInline className={`video-el ${view === 'sing' ? 'video-hidden' : ''}`} />}
            {view !== 'sing' && !sideOpen && (
              <button className="video-side-reopen" onClick={toggleSide} title={view === 'none' ? 'Mostrar los acordes' : 'Mostrar la letra'}>
                <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden><path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" d="m15 6-6 6 6 6" /></svg>
                <span>{view === 'none' ? 'Acordes' : 'Letra'}</span>
              </button>
            )}
            {view === 'none' && sideOpen && (
              <div className="video-now">
                <div className="video-side-head">
                  <span className="listen-eyebrow">Suena</span>
                  <button className="icon-btn" onClick={toggleSide} title="Plegar este panel" aria-label="Plegar el panel de acordes">
                    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden><path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" d="m9 6 6 6-6 6" /></svg>
                  </button>
                </div>
                <span className="listen-chord">{current ? shapeOf(current.symbol) : '—'}</span>
                {capo > 0 && current && <span className="muted video-line">Forma con cejilla en el {capo} · suena {current.symbol}</span>}
                <span className="video-next">{next ? <>Luego <strong>{shapeOf(next.symbol)}</strong> en {Math.max(0, next.start - position).toFixed(1)} s</> : ' '}</span>
                {/* Espacio fijo: cambiar de acorde no debe mover lo de abajo. */}
                <div className="video-diagram">
                  {currentChord && (chordView === 'bassGuide'
                    ? <BassGuide chord={currentChord} next={next ? parseChordSymbol(shapeOf(next.symbol)) : null} />
                    : <InstrumentChord chord={currentChord} kind={kind} compact />)}
                </div>
                <span className="muted video-line">{vocalNote ? `Voz: ${noteToString(fromMidi(vocalNote.midi))}` : ' '}</span>
              </div>
            )}
            {view === 'lyrics' && sideOpen && (
              <div className="video-side">
                <div className="video-side-head">
                  <span className="listen-eyebrow">Letra y acordes</span>
                  <button className="icon-btn" onClick={toggleSide} title="Plegar este panel" aria-label="Plegar el panel de la letra">
                    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden><path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" d="m9 6 6 6-6 6" /></svg>
                  </button>
                </div>
                <LyricsChords lyricsState={lyrics} chords={chordLine} position={position} onSeek={seek} shapeOf={shapeOf} />
              </div>
            )}
            {view === 'sing' && (
              <div className="video-sing">
                {stemNotes.vocals?.notes?.length ? (
                  <SingPractice
                    title={open?.title ?? ""}
                    notes={stemNotes.vocals.notes as [number, number, number, number][]}
                    lyrics={lyrics.lyrics ? lyricsDataLines(lyrics.lyrics) : []}
                    getPosition={getPosition}
                    getVideo={() => videoRef.current}
                    playing={playing}
                    onPlay={() => {
                      // Del reproductor, no del estado de React: tras pausar y buscar en el mismo clic,
                      // el estado aún dice «sonando» y la canción no volvía a arrancar.
                      if (!playerRef.current?.playing) void togglePlay();
                    }}
                    onPause={() => {
                      if (playerRef.current?.playing) void togglePlay();
                    }}
                    words={lyricWords}
                    onSeek={seek}
                    getSongStream={() => playerRef.current?.stream ?? null}
                    voiced={voiced}
                    guide={levels.vocals?.volume ?? 1}
                    onGuide={(v) => setLevels((l) => ({ ...l, vocals: { ...l.vocals, volume: v, mute: false, solo: false } }))}
                  />
                ) : (
                  <p className="muted">{stemNotes.vocals?.status === 'working' ? 'La red está escuchando la voz para preparar la práctica…' : stemNotes.vocals?.status === 'none' ? 'Este vídeo no tiene una voz clara para cantar encima.' : 'Preparando la melodía de la voz…'}</p>
                )}
              </div>
            )}
          </div>

          {/* Reproducción y para qué instrumento se dibujan los acordes: pegadas arriba al bajar. */}
          <div className="video-transport-dock">
          {/* Para qué instrumento se dibujan los acordes: justo encima de la reproducción, siempre a mano. */}
          {view !== 'sing' && (
            <div className="video-instrument-bar" role="group" aria-label="Instrumento de los diagramas">
              <span className="field-label">Acordes para</span>
              <div className="seg seg-small">
                {CHORD_PLAYING_INSTRUMENTS.map((i) => (
                  <button key={i.kind} className={chordView === i.kind ? 'active' : ''} onClick={() => setKind(i.kind)}>{i.label}</button>
                ))}
                <button className={chordView === 'bassGuide' ? 'active' : ''} onClick={() => setKind('bassGuide')} title="Raíz, quinta y octava de cada acorde en el bajo: lo que toca un bajista para acompañar">Bajo (guía)</button>
              </div>
            </div>
          )}
          {/* Reproducción: lo importante grande; lo demás, a mano pero discreto. */}
          <div className="video-transport">
            <button className="video-play-btn" onClick={() => void togglePlay()} disabled={!playerReady} aria-label={playing ? 'Pausa' : 'Reproducir'} title={playing ? 'Pausa' : 'Reproducir'}>
              {playing ? (
                <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden><path fill="currentColor" d="M7 5h3.5v14H7zm6.5 0H17v14h-3.5z" /></svg>
              ) : (
                <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden><path fill="currentColor" d="M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" /></svg>
              )}
            </button>
            <span className="video-time">{fmt(position)}</span>
            <input className="video-seek" type="range" min={0} max={duration || 1} step={0.1} value={position} onChange={(e) => seek(Number(e.target.value))} aria-label="Posición" />
            <span className="video-time muted">{fmt(duration)}</span>
            <span className="video-vol" title={`Volumen: ${Math.round(volume * 100)} %`}>
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden><path fill="currentColor" d="M4 9h4l5-4v14l-5-4H4z" /></svg>
              <input type="range" min={0} max={1} step={0.01} value={volume} onChange={(e) => setMasterVolume(Number(e.target.value))} aria-label="Volumen general" />
            </span>
            <select className="video-mini-select" value={rate} onChange={(e) => setRate(Number(e.target.value))} aria-label="Velocidad" title="Velocidad (el tono no cambia)">
              {[1, 0.9, 0.8, 0.75, 0.65, 0.5].map((r) => (
                <option key={r} value={r}>{r === 1 ? 'Velocidad normal' : `${Math.round(r * 100)} %`}</option>
              ))}
            </select>
            <select className="video-mini-select" value={loop ? 'on' : ''} onChange={(e) => (e.target.value === '' ? setLoop(null) : e.target.value !== 'on' && loopBars(Number(e.target.value)))} disabled={!analysis?.bars?.length} aria-label="Repetir un tramo" title="Repetir desde el compás que suena ahora">
              <option value="">Sin repetir</option>
              {loop && <option value="on">Repitiendo: {loop.label}</option>}
              {[1, 2, 4, 8].map((n) => <option key={n} value={n}>Repetir {n} {n > 1 ? 'compases' : 'compás'}</option>)}
            </select>
          </div>
          {/* La línea de acordes, pegada a la reproducción (como en Chordify): siempre a la vista al bajar. */}
          {analysis && chordLine.length > 0 && (
            <div className="video-timeline video-timeline-dock" ref={timelineRef} title="Clic en un acorde para ir a ese momento">
              <div style={{ position: 'relative', width: Math.max(1, duration) * PX_PER_SECOND, height: 40 }}>
                {chordLine.map((s, i) => (
                  <button key={i} className={`video-seg ${current?.start === s.start ? 'active' : ''}`} style={{ left: s.start * PX_PER_SECOND, width: Math.max(18, (s.end - s.start) * PX_PER_SECOND - 2) }}
                    onClick={() => seek(s.start)} title={`${s.symbol} · ${fmt(s.start)}`}>
                    {shapeOf(s.symbol)}
                  </button>
                ))}
                <i ref={playheadRef} className="video-playhead" style={{ left: 0 }} />
              </div>
            </div>
          )}
          </div>

          {/* Cantando, lo de abajo no se dibuja: sus partituras y tablaturas seguían a la canción en cada
              fotograma aunque no se vieran (medido: ~10 % de la CPU y tirones en el karaoke). */}
          {view !== 'sing' && (<>
          {/* Todo lo demás, en pestañas: una cosa a la vez en vez de una página larguísima. */}
          <div className="page-tabs" role="tablist" aria-label="Apartados de la canción">
            {VIDEO_SECTIONS.map((s) => (
              <button key={s.id} role="tab" aria-selected={section === s.id} className={`page-tab ${section === s.id ? 'active' : ''}`} onClick={() => chooseSection(s.id)}>
                {s.label}
                <small>{s.hint}</small>
              </button>
            ))}
          </div>

          <SectionCardFlat.Provider value={true}>
          {section === 'instruments' && hq?.available && open?.stems.some((st) => st === 'bass' || st === 'guitar') && (
            <div className="hq-bar">
              {hq.state === 'done' ? (
                <span>Bajo y guitarra en <b>alta calidad</b> (MuScriptor).</span>
              ) : hq.state === 'working' ? (
                <span>Sacando bajo y guitarra en alta calidad… puede tardar de 15 a 45 min; sigue usando la app.</span>
              ) : (
                <>
                  <span>¿El bajo o la guitarra fallan? Hay una red más precisa pero lenta (15-45 min).</span>
                  <button className="btn small" onClick={() => void askHq()}>Alta calidad</button>
                </>
              )}
            </div>
          )}
          {section === 'instruments' && (
            analysis?.bars?.length && open ? (
              <VideoInstruments key={openId} songId={openId ?? undefined} analysis={analysis} stems={open.stems} notes={stemNotes} position={position} title={open.title} onSeek={seek}
                onOpenTab={onOpenTabs ? openTab : undefined} onVoiceTab={onOpenTabs && analysis.melody.length ? melodyToTab : undefined}
                scale={analysis.key ? keyScalePcs(chroma(analysis.key.tonic), analysis.key.mode === 'minor') : undefined}
                onLoop={(start, end, label) => setLoop({ start, end, label })}
                playing={playing} getPosition={getPosition} onTogglePlay={() => void togglePlay()}
                mixOf={(stem) => {
                  const l = levels[stem as StemId];
                  if (!l) return 'all';
                  if (l.solo && !Object.entries(levels).some(([k, v]) => k !== stem && v.solo)) return 'solo';
                  return l.mute ? 'without' : 'all';
                }}
                onMix={(stem, mode: MixMode) => setLevels((v) => {
                  if (!(stem in v)) return v;
                  // Los volúmenes se respetan; solo cambian «solo» y el silencio de esta pista.
                  const next = Object.fromEntries(Object.entries(v).map(([k, l]) => [k, { ...l, solo: false }])) as typeof v;
                  const me = next[stem as StemId];
                  next[stem as StemId] = { ...me, mute: mode === 'without', solo: mode === 'solo', volume: mode === 'solo' && me.volume === 0 ? 1 : me.volume };
                  return next;
                })}
                songInstruments={songInstruments}
                onOpenScore={onOpenScore}
                onExportDaw={bridge.exportDaw ? (midi, name, pad) => bridge.exportDaw!(open.id, midi, name, pad, analysis.bpm ?? 0) : undefined} />
            ) : (
              <p className="muted tab-empty">{analysisProgress !== null ? `Analizando la canción… ${Math.round(analysisProgress * 100)} %` : 'Preparando las partituras de cada instrumento…'}</p>
            )
          )}

          {section === 'progression' && (
            analysis ? (
              <div ref={playableRef}>
                <PlayableProgression key={openId} segments={analysis.segments} bars={analysis.bars} bpm={analysis.bpm} position={position} kind={kind} onSeek={seek}
                  simple={simpleChords} onSimple={setSimpleChords} useCapo={useCapo} onUseCapo={setUseCapo}
                  onSend={sendProgression} onOpenExplore={onOpenExplore && addedToExplore ? () => onOpenExplore(`video-${openId}`) : undefined} />
                <div className="row" style={{ marginTop: 10 }}>
                  <span className="muted" style={{ fontSize: 13 }}>
                    Toda la progresión: {analysis.progression.slice(0, 14).map(chordSymbol).join(' – ')}{analysis.progression.length > 14 ? '…' : ''}
                  </span>
                  <div className="spacer" />
                  <button className="btn small" onClick={() => sendProgression(analysis.progression.slice(0, 32))} disabled={!analysis.progression.length}>
                    Tocar estos acordes en Progresiones
                  </button>
                </div>
              </div>
            ) : (
              <p className="muted tab-empty">{analysisProgress !== null ? `Analizando acordes y tempo… ${Math.round(analysisProgress * 100)} %` : 'Preparando la progresión…'}</p>
            )
          )}

          {section === 'stems' && (
            <section className="section-card open flat">
              <div className="section-card-body">
                <div className="video-stems">
                  {open.stems.map((s) => {
                    const l = levels[s];
                    return (
                      <div key={s} className={`video-stem ${l.mute ? 'muted-stem' : ''} ${l.solo ? 'solo-stem' : ''}`}>
                        <strong>{STEM_LABEL[s]}</strong>
                        <input type="range" min={0} max={1.5} step={0.05} value={l.volume} aria-label={`Volumen de ${STEM_LABEL[s]}`}
                          onChange={(e) => setLevels((v) => ({ ...v, [s]: { ...v[s], volume: Number(e.target.value) } }))} />
                        <button className={`btn small ${l.mute ? '' : 'ghost'}`} title="Silenciar esta pista" onClick={() => setLevels((v) => ({ ...v, [s]: { ...v[s], mute: !v[s].mute } }))}>M</button>
                        <button className={`btn small ${l.solo ? '' : 'ghost'}`} title="Solo esta pista" onClick={() => setLevels((v) => ({ ...v, [s]: { ...v[s], solo: !v[s].solo } }))}>S</button>
                      </div>
                    );
                  })}
                </div>
                <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>M silencia una pista (por ejemplo, quita la guitarra para tocarla tú); S deja solo esa.</p>
              </div>
            </section>
          )}
          </SectionCardFlat.Provider>
          </>)}
        </div>
      )}
    </div>
  );
}