/**
 * Puente con FL Studio. Abrir un programa del sistema solo es posible desde la app
 * de escritorio (Electron); en el navegador se descarga el .mid para arrastrarlo.
 */
import { downloadMidi } from '@imelody/audio';

interface DesktopBridge {
  flStudioStatus(): Promise<{ installed: boolean; running: boolean; path: string | null }>;
  openInFlStudio(bytes: Uint8Array, name: string): Promise<SendResult>;
  saveMidi(bytes: Uint8Array, name: string): Promise<{ ok: boolean; path?: string; message?: string }>;
  startDragMidi(path: string): void;
  updateFlScript(text: string): Promise<{ ok: boolean; path?: string; message?: string }>;
  openSoundSettings(): Promise<void>;
  saveRecording(bytes: Uint8Array, name: string): Promise<{ ok: boolean; path?: string; message?: string }>;
  scores?: ScoresBridge;
  media?: MediaBridge;
  downloads?: DownloadsBridge;
  /** Dyli en el escritorio (ventana aparte, siempre encima). */
  buddy?: {
    toggle(): Promise<boolean>;
    isOpen(): Promise<boolean>;
    close(): void;
    openApp(tab?: string): void;
    interactive(on: boolean): void;
    move(dx: number, dy: number): void;
  };
  /** Dyli pide abrir una sección de la app. */
  onGoto?(fn: (tab: string) => void): () => void;
}

export interface HqStatus {
  available: boolean;
  state: 'none' | 'working' | 'done';
  started: number | null;
}

export interface ToolsStatus {
  audiveris: boolean;
  python: boolean;
  ffmpeg: boolean;
  ytdlp: boolean;
}

/** Una partitura de la biblioteca (Documentos\iMelody\Partituras). */
export interface ScoreMeta {
  id: string;
  title: string;
  source: string;
  kind: 'pdf' | 'image' | 'musicxml' | 'midi';
  status: 'pending' | 'converting' | 'ready' | 'failed';
  progress: string;
  pages: number;
  failedPages: number[];
  error: string | null;
  added: string;
  deleted?: boolean;
}

interface ScoresBridge {
  list(): Promise<ScoreMeta[]>;
  tools(): Promise<ToolsStatus>;
  read(id: string): Promise<string[]>;
  add(): Promise<ScoreMeta[]>;
  /** Guarda en la biblioteca una partitura hecha por la app; la misma `key` la actualiza. */
  addXml?(data: { title: string; xml: string; source: string; key: string }): Promise<ScoreMeta>;
  importDesktop(): Promise<{ folders: string[]; count: number; already?: number }>;
  retry(id: string): Promise<boolean>;
  remove(id: string): Promise<boolean>;
  reveal(id?: string): Promise<boolean>;
  openOriginal(id: string): Promise<boolean>;
  onChanged(fn: (meta: ScoreMeta) => void): () => void;
}

/** Una obra encontrada en Mutopia o en el corpus de music21. */
export interface ScoreResult {
  source: 'mutopia' | 'corpus';
  title: string;
  composer: string;
  opus?: string;
  instrument?: string;
  style?: string;
  license: string;
  page?: string | null;
  preview?: string | null;
  /** Corpus: dónde está la obra. */
  path?: string;
  number?: string | null;
  formats: { format: 'pdf' | 'midi' | 'musicxml'; url?: string }[];
}

/** Una pista de un archivo de Guitar Pro: cada nota con su cuerda (0 = la más grave) y traste. */
export interface GpTrack {
  name: string;
  /** MIDI de cada cuerda al aire, de la más grave a la más aguda. */
  tuning: number[];
  capo: number;
  beats: number;
  /** [inicio (negras), duración, cuerda, traste]. */
  notes: [number, number, number, number][];
}

/** Lo que había en un enlace o archivo. */
export type FetchedItem =
  | { kind: 'score'; meta: ScoreMeta }
  | { kind: 'gp'; title: string; gp: { title: string; artist: string; tempo: number; tracks: GpTrack[] } }
  | { kind: 'text'; title: string; text: string; ext?: string }
  | { kind: 'page'; title: string; text: string; links: { url: string; label: string; ext: string }[] };

export type BrowserSearchSite = 'imslp' | 'musescore' | 'cpdl' | 'songsterr' | 'ultimateguitar' | 'cifraclub' | 'lacuerda';

interface DownloadsBridge {
  searchScores(query: string, page?: number): Promise<{ results: ScoreResult[]; more: boolean; errors: string[] }>;
  /** Descarga una obra (en el formato elegido) a la biblioteca de partituras, que la convierte sola. */
  getScore(item: ScoreResult & { format: 'pdf' | 'midi' | 'musicxml'; url?: string }): Promise<ScoreMeta>;
  fetchUrl(url: string): Promise<FetchedItem>;
  pickFile(): Promise<FetchedItem | null>;
  /** Letra en LRCLIB (sin acordes), o null. */
  lyrics(query: { artist: string; track: string }): Promise<{ title: string; artist: string; album?: string; text: string } | null>;
  openSearch(site: BrowserSearchSite, query: string): Promise<boolean>;
  openInbox(): Promise<boolean>;
  /** Guarda un texto en disco (diálogo); devuelve la ruta o null si se canceló. */
  saveText(name: string, text: string, ext: 'txt' | 'cho'): Promise<string | null>;
}

export type StemId = 'vocals' | 'drums' | 'bass' | 'guitar' | 'piano' | 'other';

/** Un vídeo o audio analizado (Documentos\iMelody\Videos). */
export interface MediaMeta {
  id: string;
  title: string;
  source: string;
  kind: 'url' | 'file';
  video: string | null;
  status: 'pending' | 'working' | 'ready' | 'failed';
  progress: string;
  /** Avance total del procesado (0-85; el resto lo pone la preparación de la app). */
  percent?: number;
  stems: StemId[];
  error: string | null;
  added: string;
  deleted?: boolean;
  /** Qué se pidió analizar (sin plan: todo, como los vídeos de antes). */
  plan?: import('./analysisPlan').AnalysisPlan;
  /** Se están analizando cosas añadidas después (el vídeo sigue abierto y usable). */
  extending?: boolean;
}

/** Lo guardado de la letra oficial de un vídeo (lyrics-official.json). `match` es null si no se encontró. */
export interface OfficialLyricsRecord {
  source?: 'lrclib';
  fetchedAt?: string;
  duration?: number;
  match?: import('@imelody/core').OfficialLyricsMatch | null;
  query?: { artist?: string; track?: string; q?: string } | null;
  /** Cuál quiere ver el usuario (por defecto la oficial). */
  use?: 'official' | 'transcribed';
  /** La búsqueda a mano no encontró nada (se mantiene lo que había). */
  notFound?: boolean;
}

interface MediaBridge {
  list(): Promise<MediaMeta[]>;
  addFile(): Promise<MediaMeta[]>;
  /** Elegir archivos (solo las rutas): después se eligen las opciones y se añaden con addFiles. */
  pickFiles?(): Promise<string[]>;
  addFiles?(paths: string[], plan: import('./analysisPlan').AnalysisPlan): Promise<MediaMeta[]>;
  addUrl(url: string, plan?: import('./analysisPlan').AnalysisPlan): Promise<MediaMeta>;
  /** Analizar más cosas de un vídeo que ya estaba (se suman a las que tenía). */
  extendPlan?(id: string, plan: import('./analysisPlan').AnalysisPlan): Promise<MediaMeta>;
  read(id: string, stem: StemId | 'mix'): Promise<Uint8Array>;
  videoUrl(id: string): Promise<string | null>;
  /** Notas de guitarra, bajo o piano transcritas con Basic Pitch ([inicio, fin, midi, intensidad]), o null si no se puede. */
  /** Carpeta «FL Studio» del vídeo con el MIDI y cada pista en WAV; devuelve su ruta. */
  exportDaw?(id: string, midi: Uint8Array, name: string, padSeconds: number, bpm: number): Promise<string>;
  /** Pulsos y comienzos de compás de la red «Beat This!» (s); null si no se pudo. */
  beats?(id: string): Promise<{ version: string; beats: number[]; downbeats: number[]; meter?: number } | null>;
  /** Bajo y guitarra en alta calidad (MuScriptor, lento): estado, pedirlo, volver a la versión rápida y avisos. */
  hqStatus?(id: string): Promise<HqStatus>;
  hqNotes?(id: string): Promise<HqStatus>;
  hqReset?(id: string): Promise<HqStatus>;
  onHqChanged?(fn: (st: HqStatus & { id: string }) => void): () => void;
  stemNotes?(id: string, stem: 'guitar' | 'bass' | 'piano' | 'vocals' | 'other' | 'violin' | 'ukulele', background?: boolean): Promise<{
    model: string;
    notes: [number, number, number, number][];
    /** Guitarra: las notas de la solista, si el estéreo permitió separarla. */
    lead?: [number, number, number, number][];
    /** Guitarra: cómo se separó por el estéreo («pan», «center-sides» o «none»). */
    layers?: { split?: string };
  } | null>;
  /** Letra de la voz (Whisper). Sin `create` solo devuelve la guardada; con `force` la rehace. */
  lyrics?(id: string, options?: { create?: boolean; force?: boolean; language?: string; background?: boolean }): Promise<import('@imelody/core').LyricsData | null>;
  saveLyrics?(id: string, lyrics: import('@imelody/core').LyricsData): Promise<boolean>;
  /**
   * Letra oficial (LRCLIB): la guardada o, si falta, la busca. `cachedOnly` no busca; `use` elige cuál
   * se muestra; `artist`/`track` buscan otra a mano.
   */
  /** Qué instrumentos suenan en la canción y cuándo (clasificador AudioSet sobre las pistas separadas). */
  instruments?(id: string, background?: boolean): Promise<{ instruments: SongInstrument[] } | null>;
  /** La tablatura que se ve en la imagen del vídeo (leída de los fotogramas), o { found: false }. */
  videoTab?(id: string): Promise<import('@imelody/core').VideoTabFile | null>;
  /** Qué suena de verdad en el vídeo: notas transcritas por pista, segundos de violín y si su TAB es de ukelele. */
  plays?(id: string): Promise<{ piano: number; guitar: number; bass: number; vocals: number; violinSeconds: number; ukulele: boolean }>;
  /** Análisis guardado (acordes, tempo, compases…) con la versión que lo hizo, o null. */
  analysis?(id: string): Promise<{ version: number; result: import('./mediaAnalysis.worker').MediaAnalysisResult } | null>;
  saveAnalysis?(id: string, data: { version: number; result: import('./mediaAnalysis.worker').MediaAnalysisResult }): Promise<boolean>;
  /** Notas corregidas a mano de una pista (<pista>-notes-edited.json), o null si no hay. */
  savedNotes?(id: string, name: 'violin' | 'piano'): Promise<unknown>;
  /** Guarda las notas corregidas; null vuelve a la automática (las correcciones quedan en un .bak). */
  saveNotes?(id: string, name: 'violin' | 'piano', data: import('@imelody/core').EditedNotesFile | null): Promise<boolean>;
  officialLyrics?(id: string, options?: { cachedOnly?: boolean; refresh?: boolean; use?: 'official' | 'transcribed'; artist?: string; track?: string }): Promise<OfficialLyricsRecord | null>;
  onLyricsProgress?(cb: (p: { id?: string; message: string; done?: boolean }) => void): () => void;
  retry(id: string): Promise<boolean>;
  /** Pausa del procesado de canciones en segundo plano (para que el karaoke vaya fluido). */
  pauseState?(): Promise<{ paused: boolean; pending: number }>;
  setPaused?(paused: boolean): Promise<{ paused: boolean; pending: number }>;
  onPaused?(fn: (st: { paused: boolean; pending: number }) => void): () => void;
  remove(id: string): Promise<boolean>;
  reveal(id: string): Promise<boolean>;
  onChanged(fn: (meta: MediaMeta) => void): () => void;
}

declare global {
  interface Window {
    imelodyDesktop?: DesktopBridge;
  }
}

export type SendResult =
  | { ok: true; mode: 'opened' | 'saved' | 'downloaded'; path?: string; message: string }
  | { ok: false; message: string };

export const desktop = (): DesktopBridge | null =>
  typeof window !== 'undefined' ? (window.imelodyDesktop ?? null) : null;

/**
 * Abre el MIDI en FL Studio si es posible. En el navegador lo descarga, y el usuario
 * lo arrastra a FL Studio: el resultado en el proyecto es el mismo.
 */
export async function sendToFlStudio(bytes: Uint8Array, name: string): Promise<SendResult> {
  const bridge = desktop();
  if (bridge) {
    try {
      return await bridge.openInFlStudio(bytes, name);
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  }
  downloadMidi(bytes, name);
  return {
    ok: true,
    mode: 'downloaded',
    message: 'MIDI descargado. Arrástralo desde Descargas al Channel Rack de FL Studio.',
  };
}

/** Un instrumento reconocido en una canción. */
export interface SongInstrument {
  id: string;
  label: string;
  /** En qué pistas separadas se oyó («other», «piano», «drums»). */
  stems: string[];
  /** Probabilidad media del clasificador en los tramos en que suena (0-1). */
  confidence: number;
  seconds: number;
  segments: [number, number][];
}
