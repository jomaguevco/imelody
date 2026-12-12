import { mascot } from '../mascot/store';
import { instrumentInfo, useMyInstrument } from '../myInstrument';
import { useVideoPlays, videoInstruments } from '../scoreTags';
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
import { AnalysisOptions } from './AnalysisOptions';
import { type AnalysisPlan, EMPTY_PLAN, PARTS, type PartId, explicitPlan, needsInstruments, needsLyrics, needsNotes, normalizePlan, planAdds, planHasAny, planOf } from '../analysisPlan';
import { lyricsDataLines, voiceActivity } from '@imelody/core';
import { bestTitleMatch, registerVideoControl, takePendingCommand, type DyliCommand } from '../mascot/dyliCommands';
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
/* 17-nov: UN SOLO nivel de pestañas, por lo que más se usa (antes dos niveles: Acordes/Letra/Cantar junto al vídeo y
   Partituras/Progresión/Pistas debajo, que confundía). La progresión vive ahora dentro de «Acordes». */
type VideoTab = 'chords' | 'lyrics' | 'sing' | 'scores' | 'stems';
const VIDEO_TABS: { id: VideoTab; label: string; hint: string }[] = [
  { id: 'chords', label: 'Acordes', hint: 'Toca con el acorde que suena y la progresión' },
  { id: 'lyrics', label: 'Letra', hint: 'La letra con los acordes encima' },
  { id: 'sing', label: 'Cantar', hint: 'Karaoke con tu micrófono' },
  { id: 'scores', label: 'Partituras', hint: 'Partitura y tablatura de cada instrumento' },
  { id: 'stems', label: 'Pistas', hint: 'Sube, baja o quita cada instrumento' },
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
  /** Los elementos con el MP3 tal cual (tono original), para volver a ellos. */
  private readonly origEls = new Map<StemId, HTMLAudioElement>();
  /** Los de la versión en otro tono (WAV hecho al momento), y sus URL para liberarlos. */
  private shiftedEls = new Map<StemId, HTMLAudioElement>();
  private shiftedUrls: string[] = [];
  private readonly gains = new Map<StemId, GainNode>();
  /** Semitonos que se sube (+) o baja (−) la canción, y su factor de frecuencia (2^(n/12)). */
  semis = 0;
  private factor = 1;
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
    this.origEls.set(stem, el);
    this.gains.set(stem, gain);
  }

  /**
   * Sube o baja el tono sin cambiar el tempo (15-nov: «añade el control de tono»). Cada pista se descomprime, se
   * guarda como WAV diciendo que va a una frecuencia de muestreo ×factor (suena más aguda Y más rápida) y se
   * reproduce a velocidad 1/factor CONSERVANDO el tono (el estirado de tiempo del propio navegador): queda el tono
   * nuevo con el tempo de siempre. Dentro de la clase el tiempo de los elementos va en «tiempo de archivo»;
   * position()/seek()/play() siguen hablando en segundos de la canción.
   */
  async setPitch(semis: number): Promise<void> {
    const n = Math.max(-12, Math.min(12, Math.round(semis)));
    if (n === this.semis) return;
    const wasPlaying = this.playing;
    const at = this.position();
    let next = new Map<StemId, HTMLAudioElement>();
    const urls: string[] = [];
    const factor = 2 ** (n / 12);
    if (n !== 0) {
      for (const stem of this.origEls.keys()) {
        const buf = await this.decode(stem);
        if (this.closed) return;
        if (!buf) continue;
        const url = URL.createObjectURL(wavBlob(buf, Math.round(buf.sampleRate * factor)));
        urls.push(url);
        const el = new Audio(url);
        el.preload = 'auto';
        el.preservesPitch = true;
        this.ctx.createMediaElementSource(el).connect(this.gains.get(stem)!);
        next.set(stem, el);
      }
      if (next.size < this.origEls.size) next = new Map(); // alguna pista no se pudo: mejor no mezclar tonos
      if (!next.size) return;
    }
    if (this.closed) return;
    for (const el of this.els.values()) el.pause();
    const oldShifted = this.shiftedEls;
    const oldUrls = this.shiftedUrls;
    this.semis = next.size ? n : 0;
    this.factor = next.size ? factor : 1;
    this.shiftedEls = next;
    this.shiftedUrls = urls;
    this.els.clear();
    for (const [stem, el] of this.origEls) this.els.set(stem, next.get(stem) ?? el);
    for (const el of oldShifted.values()) el.removeAttribute('src');
    for (const u of oldUrls) URL.revokeObjectURL(u);
    this.playing = false;
    this.offset = at;
    for (const el of this.els.values()) el.currentTime = at / this.factor;
    if (wasPlaying) await this.play(at);
  }

  get duration(): number {
    // Del propio audio (en cuanto lee la cabecera); si no, de lo ya descomprimido.
    const fromEls = [...this.els.values()].map((e) => (Number.isFinite(e.duration) ? e.duration * this.factor : 0));
    return Math.max(0, ...fromEls, ...[...this.buffers.values()].map((b) => b.duration));
  }

  private get master(): HTMLAudioElement | undefined {
    return this.els.values().next().value;
  }

  position(): number {
    return this.master ? this.master.currentTime * this.factor : this.offset;
  }

  async play(from?: number): Promise<void> {
    await this.ctx.resume();
    const t = from ?? this.position();
    for (const el of this.els.values()) {
      el.currentTime = t / this.factor;
      el.playbackRate = this.rate / this.factor;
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
    for (const el of this.els.values()) el.currentTime = target / this.factor;
  }

  setRate(rate: number): void {
    this.rate = rate;
    for (const el of this.els.values()) el.playbackRate = rate / this.factor;
  }

  /** Cada pocos ms: mantiene las pistas juntas, repite el tramo del bucle y avisa del final. */
  tick(): void {
    const m = this.master;
    if (!m || !this.playing) return;
    const t = m.currentTime; // en tiempo de archivo (song = t × factor)
    const song = t * this.factor;
    // Un bucle que llega al final de la canción: el audio «termina» antes de llegar a loop.end.
    if (this.loop && m.ended) {
      void this.play(this.loop.start);
      return;
    }
    if (this.loop && (song >= this.loop.end || song < this.loop.start - 0.5)) {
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
    for (const el of [...this.origEls.values(), ...this.shiftedEls.values()]) {
      el.pause();
      el.removeAttribute('src');
    }
    for (const u of [...this.urls, ...this.shiftedUrls]) URL.revokeObjectURL(u);
    void this.ctx.close().catch(() => {});
  }
}
/** Una pista como WAV de 16 bits, con la frecuencia de muestreo que se indique en la cabecera. */
function wavBlob(buf: AudioBuffer, rate: number): Blob {
  const ch = Math.min(2, buf.numberOfChannels);
  const n = buf.length;
  const data = new ArrayBuffer(44 + n * ch * 2);
  const v = new DataView(data);
  const str = (o: number, t: string) => {
    for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i));
  };
  str(0, 'RIFF');
  v.setUint32(4, 36 + n * ch * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, ch, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * ch * 2, true);
  v.setUint16(32, ch * 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, n * ch * 2, true);
  const pcm = new Int16Array(data, 44);
  const chans = Array.from({ length: ch }, (_, c) => buf.getChannelData(c));
  for (let i = 0, k = 0; i < n; i++) {
    for (let c = 0; c < ch; c++, k++) {
      const x = chans[c]![i]!;
      pcm[k] = x <= -1 ? -32768 : x >= 1 ? 32767 : Math.round(x * 32767);
    }
  }
  return new Blob([data], { type: 'audio/wav' });
}

/** Una tonalidad subida o bajada n semitonos (para enseñar el tono nuevo). */
function shiftKey<K extends { tonic: { letter: string; accidental: number }; mode: 'major' | 'minor' }>(k: K, n: number): K {
  if (!n) return k;
  const name = k.tonic.letter + (k.tonic.accidental > 0 ? '#'.repeat(k.tonic.accidental) : 'b'.repeat(-k.tonic.accidental));
  const c = parseChordSymbol(transposeSymbol(name, n));
  return c ? { ...k, tonic: c.root } : k;
}

/** Mezcla a mono las pistas indicadas. */
/** Notas por debajo de esta (C3) cuentan como bajo cuando solo hay la mezcla (medido en el banco: 48 da el mejor tono). */
const MIX_BASS_SPLIT = 48;
/** Basic Pitch sobre la mezcla, en un hilo aparte (basicPitch.worker.ts): la canción a mono y 22 050 Hz. */
async function notesOnDevice(buffer: AudioBuffer, onProgress: (p: number) => void): Promise<[number, number, number, number][]> {
  const SR = 22050;
  const ctx = new OfflineAudioContext(1, Math.ceil(buffer.duration * SR), SR);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.connect(ctx.destination);
  src.start();
  const audio = (await ctx.startRendering()).getChannelData(0).slice();
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../basicPitch.worker.ts', import.meta.url), { type: 'module' });
    // Si deja de avanzar 90 s, se abandona (los acordes salen igual, sin sus notas) y no bloquea la canción.
    let idle = 0;
    const fail = (msg: string) => {
      clearTimeout(idle);
      worker.terminate();
      reject(new Error(msg));
    };
    const arm = () => {
      clearTimeout(idle);
      idle = window.setTimeout(() => fail('Basic Pitch no avanza'), 90_000);
    };
    arm();
    worker.onerror = (ev) => fail(ev.message || 'Basic Pitch');
    worker.onmessageerror = () => fail('Basic Pitch: mensaje ilegible');
    worker.onmessage = (e: MessageEvent<import('../basicPitch.worker').BasicPitchReply>) => {
      const d = e.data;
      if ('progress' in d) {
        arm();
        return onProgress(d.progress);
      }
      clearTimeout(idle);
      worker.terminate();
      if ('error' in d) reject(new Error(d.error));
      else resolve(d.notes);
    };
    const base = new URL(`${import.meta.env.BASE_URL}models/`, location.href).href;
    const req: import('../basicPitch.worker').BasicPitchRequest = { audio, modelUrl: `${base}basic-pitch/model.json`, wasmUrl: `${base}tfjs-wasm/` };
    worker.postMessage(req, [audio.buffer]);
  });
}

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
/* 17-nov («bajones de FPS»): la preparación de fondo recorría TODOS los vídeos (179) en cada arranque y dejaba en
   estas dos cachés el análisis y las notas de cada uno: cientos de MB de arrays en memoria, y con eso pausas largas del
   recolector de basura en mitad del karaoke. Ahora solo se guardan en memoria los últimos vídeos abiertos; lo demás se
   vuelve a leer del disco (es inmediato) al abrirlo. */
const CACHE_KEEP = 3;
const recentOpened: string[] = [];
function keepInMemory(id: string) {
  const i = recentOpened.indexOf(id);
  if (i >= 0) recentOpened.splice(i, 1);
  recentOpened.unshift(id);
  recentOpened.length = Math.min(recentOpened.length, CACHE_KEEP);
  for (const k of [...analysisCache.keys()]) if (!recentOpened.includes(k)) analysisCache.delete(k);
  for (const k of [...stemNotesCache.keys()]) if (!recentOpened.includes(k)) stemNotesCache.delete(k);
}
function forgetBackground(id: string) {
  if (recentOpened.includes(id)) return;
  analysisCache.delete(id);
  stemNotesCache.delete(id);
}
/** Vídeos ya preparados del todo (con su plan y versión): en el siguiente arranque no se vuelven a recorrer. */
const PREPARED_KEY = 'imelody.video.prepared';
function loadPrepared(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(PREPARED_KEY) ?? '{}') as Record<string, string>;
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}
function savePrepared(id: string, key: string | null) {
  try {
    const all = loadPrepared();
    if (key) all[id] = key;
    else delete all[id];
    localStorage.setItem(PREPARED_KEY, JSON.stringify(all));
  } catch {
    /* sin almacenamiento */
  }
}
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
/** iMelody en Android (mobile-bridge.js): solo la mezcla, sin enlaces ni pistas separadas. */
const isMobile = typeof window !== 'undefined' && !!(window as { imelodyMobile?: boolean }).imelodyMobile;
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
  hooks: { onProgress?: (p: number) => void; onNotes?: (notes: StemNotes) => void; onWorking?: (msg: string | null) => void; plan?: AnalysisPlan } = {},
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
        // Las notas de la red afinan los acordes, pero solo se sacan si se pidió ese instrumento (si no, acordes del audio).
        if (!stems.includes(stem) || (hooks.plan && !needsNotes(hooks.plan, stem))) continue;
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
    // Sin batería separada (Android: solo la mezcla), el pulso sale de la mezcla: si no, quedaban 100 BPM fijos.
    const realDrums = monoMix(pick(['drums']));
    const drumsAreMix = !realDrums && !buf.has('drums');
    const drums = realDrums ?? (drumsAreMix ? harmonic.slice() : null);
    const vocals = monoMix(pick(['vocals']));
    const sampleRate = buf.values().next().value!.sampleRate;
    // Solo la mezcla (Android) y sin notas de la red del PC: Basic Pitch en el propio dispositivo saca las notas de
    // la canción entera; las graves hacen de bajo (marcan la raíz) y el resto afina los acordes.
    let harmonyFinal = harmonyNotes;
    let bassFinal = bassNotes;
    // Solo en Android: en el PC hay pistas y notas de la red propia, y Electron (file://) no deja cargar el modelo.
    if (isMobile && drumsAreMix && !harmonyNotes.length && !bassNotes) {
      const mixBuf = buf.get('other') ?? buf.values().next().value!;
      hooks.onWorking?.('Escuchando las notas de la canción (en este dispositivo)…');
      const notes = await notesOnDevice(mixBuf, (p) => { for (const l of listeners) l(p * 0.5); }).catch(() => null);
      hooks.onWorking?.(null);
      if (notes?.length) {
        harmonyFinal = notes.filter((n) => n[2] >= MIX_BASS_SPLIT && n[2] <= 84);
        bassFinal = notes.filter((n) => n[2] < MIX_BASS_SPLIT);
      }
    }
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
      const request: MediaAnalysisRequest = { sampleRate, harmonic, bass, bassNotes: bassFinal, harmonyNotes: harmonyFinal.length ? harmonyFinal : null, guitar, drums, drumsAreMix, vocals, neuralBeats };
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

/** Algo que no se pidió al añadir el vídeo: se dice y se puede pedir ahora. */
function NotAsked({ what, onAsk }: { what: string; onAsk?: () => void }) {
  return (
    <div className="ana-notasked">
      <p className="muted">No pediste {what} al analizar este vídeo.</p>
      {onAsk && <button className="btn small" onClick={onAsk}>Analizar {what} ahora</button>}
    </div>
  );
}

export function VideoPanel({ active = true, onOpenProgressions, onOpenTabs, onOpenExplore, onOpenScore, onShow, openRequest, onReturnWorks }: { openRequest?: { id: string; n: number; tab?: string } | null; onReturnWorks?: () => void; active?: boolean; onOpenProgressions: () => void; onOpenTabs?: () => void; onOpenExplore?: (songId?: string) => void; onOpenScore?: (id: string) => void; onShow?: () => void }) {
  const bridge = desktop()?.media;
  /** La sección se ve (para que el reloj no trabaje escondido y en pausa). */
  const activeRef = useRef(active);
  activeRef.current = active;
  const [items, setItems] = useState<MediaMeta[]>([]);
  const [url, setUrl] = useState('');
  /** Pegar del portapapeles el enlace copiado (18-nov): lo pone en el campo y se abre «¿Qué quieres analizar?». */
  const pasteLink = async () => {
    let text: string | null = null;
    try {
      // En la app de escritorio se lee desde el proceso principal (sin pedir permiso); si no, con el del navegador.
      const b = (window as unknown as { imelodyDesktop?: { buddy?: { clipboardUrl?: () => Promise<string | null> } } }).imelodyDesktop?.buddy;
      text = b?.clipboardUrl ? await b.clipboardUrl() : null;
      if (!text) text = (await navigator.clipboard.readText().catch(() => '')).trim() || null;
    } catch {
      text = null;
    }
    const link = text?.match(/https?:\/\/\S+/)?.[0];
    if (!link) {
      setError('No hay ningún enlace copiado. Copia el enlace del vídeo (Ctrl+C) y vuelve a pulsar «Pegar enlace».');
      return;
    }
    setError(null);
    setUrl(link);
    setFiles([]);
  };
  /** Buscar en la lista y qué mostrar (con 100+ vídeos, sin esto no se encontraba nada). */
  const [query, setQuery] = useState('');
  // 18-nov: por defecto, solo los vídeos donde suena tu instrumento («Yo toco»).
  // Sin «qué suena en cada vídeo» (Android: no separa pistas) ese filtro escondería las canciones nuevas: todos.
  const [listFilter, setListFilter] = useState<'mine' | 'all' | 'busy' | 'failed'>(() => (desktop()?.media?.plays ? 'mine' : 'all'));
  const [myInst] = useMyInstrument();
  const playsOf = useVideoPlays(items.filter((m) => m.status === 'ready').map((m) => m.id));
  /** Vídeo pendiente de confirmar que se quita (antes la × lo borraba al momento, con horas de análisis). */
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  /* La cabecera del vídeo y la reproducción se quedan pegadas arriba al bajar: la reproducción va justo debajo de la
     cabecera midiendo su alto real (antes, con un alto fijo, se montaban o dejaban ver el contenido por el hueco). */
  const headObs = useRef<ResizeObserver | null>(null);
  const headRef = useCallback((el: HTMLDivElement | null) => {
    headObs.current?.disconnect();
    headObs.current = null;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => el.parentElement?.style.setProperty('--video-head-h', `${Math.ceil(el.getBoundingClientRect().height)}px`));
    ro.observe(el);
    headObs.current = ro;
  }, []);
  /** Archivos elegidos de tu PC, a la espera de elegir qué analizar. */
  const [files, setFiles] = useState<string[]>([]);
  /** Qué analizar del vídeo que se va a añadir: empieza vacío y «Analizar» no se activa hasta elegir algo. */
  const [plan, setPlan] = useState<AnalysisPlan>(EMPTY_PLAN);
  /** «Analizar más cosas» de un vídeo abierto. */
  const [morePlan, setMorePlan] = useState<AnalysisPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const open = items.find((m) => m.id === openId) ?? null;
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const lyricsWanted = !!open && needsLyrics(planOf(open));
  const lyrics = useLyrics(openId, lyricsWanted);
  const lyricWords = useMemo(() => (lyrics.lyrics ? lyrics.lyrics.segments.flatMap((sg) => sg.words.map((w) => ({ start: w.start, end: w.end }))) : undefined), [lyrics.lyrics]);
  /** Qué se pidió analizar de cada vídeo (los de antes: todo). Todo lo que se hace solo mira esto. */
  const planFor = (id: string) => planOf(itemsRef.current.find((m) => m.id === id) ?? {});
  const openPlan = open ? planOf(open) : null;
  const openPlanKey = openPlan ? JSON.stringify(openPlan) : '';
  const [loading, setLoading] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<MediaAnalysisResult | null>(null);
  const [analysisProgress, setAnalysisProgress] = useState<number | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const durationRef = useRef(0);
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
  /** La pestaña del vídeo (se recuerda). */
  const [vtab, setVtabState] = useState<VideoTab>(() => {
    // En el teléfono solo hay la mezcla: acordes, tono y tempo (partitura, letra, karaoke y pistas necesitan el PC).
    if (isMobile) return 'chords';
    try {
      const v = localStorage.getItem('imelody.video.tab');
      return VIDEO_TABS.some((t) => t.id === v) ? (v as VideoTab) : 'chords';
    } catch {
      return 'chords';
    }
  });
  const setVtab = (t: VideoTab) => {
    // En el teléfono solo existe Acordes (venga de donde venga la petición: Obras, enlaces…).
    if (isMobile) t = 'chords';
    setVtabState(t);
    try {
      localStorage.setItem('imelody.video.tab', t);
    } catch {
      /* solo esta sesión */
    }
  };  // Al cambiar «Yo toco»: la voz va al karaoke; los demás, a su instrumento (el karaoke no está en su menú).
  useEffect(() => {
    if (isMobile) return;
    if (myInst === 'voice' && (vtab === 'chords' || vtab === 'scores')) setVtab('sing');
    else if (myInst !== 'voice' && vtab === 'sing') setVtab('scores');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myInst]);

  /** Acordes sencillos (tríadas) y formas con cejilla: los mismos junto al vídeo, en la línea de tiempo y al tocar la progresión. */
  const [simpleChords, setSimpleChords] = useState(true);
  /** Debajo del vídeo: nada, la letra con acordes o la práctica de canto. */
  const view: 'none' | 'lyrics' | 'sing' = vtab === 'lyrics' ? 'lyrics' : vtab === 'sing' ? 'sing' : 'none';
  /** Junto al vídeo solo en Acordes y Letra; en Partituras y Pistas el vídeo se esconde (sigue cargado) y manda el contenido. */
  const showStage = vtab === 'chords' || vtab === 'lyrics' || vtab === 'sing';
  const viewRef = useRef(view);
  viewRef.current = view;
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
  const getVideoEl = useCallback(() => videoRef.current, []);
  const [useCapo, setUseCapo] = useState(false);
  const [stemNotes, setStemNotes] = useState<StemNotes>({});
  // Bajo y guitarra en alta calidad (MuScriptor): estado del vídeo abierto.
  const [hq, setHq] = useState<HqStatus | null>(null);
  const [songInstruments, setSongInstruments] = useState<SongInstrument[] | null>(null);
  // Qué instrumentos suenan (se reconoce una vez y se guarda junto a las pistas).
  useEffect(() => {
    setSongInstruments(null);
    if (!openId || !bridge?.instruments || !openPlan || !needsInstruments(openPlan)) return;
    let gone = false;
    const wantViolin = openPlan.parts.includes('violin');
    const explicit = !!open && explicitPlan(open);
    bridge.instruments(openId).then(async (r) => {
      if (gone) return;
      setSongInstruments(r?.instruments ?? null);
      // Con violín (y pedido), su partitura (sale de la pista «otros»).
      if (wantViolin && (explicit || r?.instruments?.some((i) => i.id === 'violin'))) {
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, bridge, openPlanKey]);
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


  /* ---------- Preparar cada vídeo una vez, en segundo plano, con todo guardado ---------- */
  // Acordes, notas de cada instrumento y letra: lo que falte se calcula una sola vez y queda en
  // disco junto al vídeo. Abrirlo después es inmediato. Se hace de uno en uno y no empieza otro
  // mientras tienes un vídeo abierto (para no quitarle potencia).
  const [prep, setPrep] = useState<Record<string, string>>({});
  /** Avance de la preparación (85-100 %: el procesado del vídeo llega hasta el 85 %). */
  const [prepPct, setPrepPct] = useState<Record<string, number>>({});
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
    // Cada vídeo una vez por plan: si le añades cosas («Analizar más cosas»), se prepara lo nuevo.
    const prepKey = (m: MediaMeta) => `${m.id}|${JSON.stringify(planOf(m))}|v${VIDEO_ANALYSIS_VERSION}`;
    // Los que ya quedaron preparados en otra sesión no se recorren otra vez (antes: todos en cada arranque).
    const persisted = loadPrepared();
    const already = items.filter((m) => m.status === 'ready' && !m.extending && !prepDone.current.has(prepKey(m)) && persisted[m.id] === prepKey(m));
    if (already.length) {
      for (const m of already) prepDone.current.add(prepKey(m));
      setPrep((p) => {
        const n = { ...p };
        for (const m of already) if (!n[m.id]) n[m.id] = '✓ Todo preparado';
        return n;
      });
    }
    const next = items.find((m) => m.status === 'ready' && !m.extending && !prepDone.current.has(prepKey(m)));
    if (!next) return;
    prepRunning.current = true;
    prepDone.current.add(prepKey(next));
    const id = next.id;
    const nplan = planOf(next);
    const say = (msg: string, pc?: number) => {
      setPrep((p) => ({ ...p, [id]: msg }));
      if (pc !== undefined) setPrepPct((p) => ({ ...p, [id]: Math.max(p[id] ?? 85, Math.round(pc)) }));
    };
    void (async () => {
      try {
        let result = await savedAnalysis(bridge, id);
        if (!result) {
          say('Preparando los acordes…', 85);
          const decode = async (s: StemId) => {
            const bytes = await bridge.read(id, s);
            // Sin altavoces: un contexto «fuera de línea» solo para descomprimir.
            return new OfflineAudioContext(1, 1, 44100).decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer).catch(() => undefined);
          };
          result = await analyzeVideo(bridge, id, next.stems, decode, {
            onProgress: (p) => say(`Preparando los acordes… ${Math.round(p * 100)} %`, 85 + 6 * p),
            onWorking: (m) => m && say('Escuchando cada instrumento nota a nota…'),
            plan: nplan,
          });
        }
        if (result) ensureExploreSong(id, next.title, result);
        // Las notas de cada pista: si ya están (y son de esta versión), el disco las da al instante.
        const stems = (['guitar', 'bass', 'piano', 'vocals', 'other'] as const).filter((s) => next.stems.includes(s) && needsNotes(nplan, s));
        const current = { ...(stemNotesCache.get(id) ?? {}) };
        for (const [k, s] of stems.entries()) {
          if (current[s]?.status === 'done' || current[s]?.status === 'none') continue;
          await untilResumed(say);
          say(`Preparando las partituras (${STEM_LABEL[s].toLowerCase()})…`, 91 + (5 * k) / stems.length);
          const res = await fetchStemNotes(bridge, id, s, true);
          current[s] = res?.notes.length ? { status: 'done', notes: res.notes, lead: res.lead, layers: res.layers } : { status: 'none' };
          stemNotesCache.set(id, { ...current });
        }
        await untilResumed(say);
        const inst = needsInstruments(nplan) ? await bridge.instruments?.(id, true).catch(() => null) : null;
        if (nplan.parts.includes('violin') && (explicitPlan(next) || inst?.instruments?.some((i) => i.id === 'violin')) && current.violin?.status !== 'done') {
          await untilResumed(say);
          say('Preparando la partitura del violín…', 96);
          const res = await fetchStemNotes(bridge, id, 'violin', true);
          current.violin = res?.notes.length ? { status: 'done', notes: res.notes } : { status: 'none' };
          stemNotesCache.set(id, { ...current });
        }
        // La letra (si la canción tiene voz y aún no está).
        if (bridge.lyrics && next.stems.includes('vocals') && needsLyrics(nplan)) {
          const l = await bridge.lyrics(id).catch(() => null);
          if (!l) {
            await untilResumed(say);
            say('Preparando la letra…', 97);
            await bridge.lyrics(id, { create: true, background: true }).catch(() => null);
          }
        }
        say(result ? '✓ Todo preparado' : 'No se pudieron sacar los acordes', 100);
        if (result) savePrepared(id, prepKey(next));
      } catch (e) {
        say(`No se pudo preparar: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        forgetBackground(id);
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
  /** Vino de «Obras»: el botón de volver lleva allí. */
  const [fromWorks, setFromWorks] = useState(false);
  useEffect(() => {
    if (!openRequest?.id) return;
    if (openId !== openRequest.id) openItem(openRequest.id);
    if (openRequest.tab && VIDEO_TABS.some((t) => t.id === openRequest.tab)) setVtab(openRequest.tab as VideoTab);
    setFromWorks(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest]);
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
    setSemisState(0);
    setPitchBusy(false);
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
    keepInMemory(openId);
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
            plan: planFor(openId),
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
    let lastTick = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const player = playerRef.current;
      if (!player) return;
      // Escondida (otra sección) y en pausa: no hay nada que mover (antes se recalculaba igual en cada fotograma).
      if (!player.playing && !activeRef.current) return;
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
      // 30 veces por segundo como mucho (antes dependía de `last`, que cantando solo cambia cada segundo: entonces
      // esto corría en todos los fotogramas y le quitaba fluidez al karaoke).
      if (now - lastTick < 33) return;
      lastTick = now;
      player.tick();
      // La duración llega cuando el audio ya cargó: antes se leía al dibujar y se quedaba en 0:00 (y la barra de
      // tiempo sin recorrido) hasta pulsar ▶.
      const d = player.duration || 0;
      if (Math.abs(d - durationRef.current) > 0.05) {
        durationRef.current = d;
        setDuration(d);
      }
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
  /** Tono: semitonos arriba/abajo (toda la canción, sin cambiar el tempo). */
  const [semis, setSemisState] = useState(0);
  const [pitchBusy, setPitchBusy] = useState(false);
  const setSemis = async (n: number) => {
    const player = playerRef.current;
    if (!player || pitchBusy) return;
    setPitchBusy(true);
    try {
      await player.setPitch(n);
      setSemisState(player.semis);
      const video = videoRef.current;
      if (video && player.playing) video.currentTime = player.position();
    } finally {
      if (playerRef.current === player) setPitchBusy(false);
    }
  };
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

  const canPickFiles = !!bridge?.pickFiles && !!bridge?.addFiles;
  const hasSource = !!url.trim() || files.length > 0;
  const canAnalyze = hasSource && planHasAny(plan);
  const pickFiles = async () => {
    if (!bridge?.pickFiles) return;
    const chosen = await bridge.pickFiles().catch(() => [] as string[]);
    if (chosen.length) {
      setFiles(chosen);
      setUrl('');
    }
  };
  /** Añade el enlace o los archivos con lo elegido (el botón no se activa sin elegir algo). */
  const analyzeNew = async () => {
    if (!bridge || !canAnalyze) return;
    setError(null);
    const chosen = normalizePlan(plan);
    try {
      if (url.trim()) {
        const meta = await bridge.addUrl(url, chosen);
        setUrl('');
        setPlan(EMPTY_PLAN);
        openItem(meta.id);
      } else {
        await bridge.addFiles!(files, chosen);
        setFiles([]);
        setPlan(EMPTY_PLAN);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));
    }
  };
  /** Lo pedido de un vídeo, en corto (en la lista). */
  const planSummary = (m: MediaMeta) => {
    if (!m.plan) return '';
    const p = m.plan;
    const bits = [p.chords && 'acordes', p.lyrics && !p.karaoke && 'letra', p.karaoke && 'karaoke', ...PARTS.filter((x) => p.parts.includes(x.id)).map((x) => x.label.toLowerCase()), p.videoTab && 'TAB del vídeo'].filter(Boolean);
    return bits.join(' · ');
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
    const wanted = planFor(id);
    for (const stem of ['guitar', 'bass', 'piano', 'vocals', 'other'] as const) {
      // Lo que ya está, o lo que la red no pudo transcribir, no se repite (sería otra espera larga). Lo no pedido, tampoco.
      if (!stems.includes(stem) || !needsNotes(wanted, stem) || current[stem]?.status === 'done' || current[stem]?.status === 'none') continue;
      current[stem] = { status: 'working' };
      stemNotesCache.set(id, { ...current });
      if (!cancelled()) setStemNotes({ ...current });
      const res = await fetchStemNotes(bridge, id, stem);
      current[stem] = res?.notes.length ? { status: 'done', notes: res.notes, lead: res.lead, layers: res.layers } : { status: 'none' };
      stemNotesCache.set(id, { ...current });
      if (!cancelled()) setStemNotes({ ...current });
    }
  };

  // Le añadiste cosas al vídeo abierto: se piden ya (no esperan a la cola) y se ven en cuanto estén.
  const planSeen = useRef<string>('');
  useEffect(() => {
    if (!openId || !open || open.status !== 'ready' || !analysis) return;
    const key = `${openId}|${openPlanKey}`;
    const before = planSeen.current;
    planSeen.current = key;
    if (!before.startsWith(`${openId}|`) || before === key) return;
    let gone = false;
    void transcribeStems(openId, open.stems, () => gone);
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, openPlanKey, !!analysis]);

  /** Añadir análisis al vídeo abierto (se suma a lo que tenía). */
  const askMore = async (add: Partial<AnalysisPlan>) => {
    if (!openId || !bridge?.extendPlan) return;
    try {
      await bridge.extendPlan(openId, normalizePlan({ ...EMPTY_PLAN, ...add }));
      setMorePlan(null);
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));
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

  /* ---------- Dyli maneja Vídeos: abrir una canción en una pestaña y controlar la que suena ---------- */
  const STEM_IDS = Object.keys(STEM_LABEL) as StemId[];
  const dyliRun = async (c: DyliCommand): Promise<string> => {
    if (c.kind === 'open_video') {
      const ready = items.filter((m) => m.status === 'ready');
      const hit = bestTitleMatch(ready, c.query);
      if (!hit) {
        const some = ready.slice(0, 12).map((m) => m.title).join(' | ');
        return `No encontré «${c.query}» en la biblioteca. Hay ${ready.length} vídeos, por ejemplo: ${some}`;
      }
      onShow?.();
      if (openId !== hit.id) openItem(hit.id);
      setVtab(c.tab);
      return `Abierto «${hit.title}» en ${VIDEO_TABS.find((t) => t.id === c.tab)?.label ?? c.tab}.`;
    }
    const player = playerRef.current;
    if (!open || !player) return 'No hay ningún vídeo abierto (o aún se está cargando).';
    onShow?.();
    const stem = STEM_IDS.includes(c.stem as StemId) ? (c.stem as StemId) : null;
    switch (c.action) {
      case 'play':
        if (!player.playing) await togglePlay();
        return 'Sonando.';
      case 'pause':
        if (player.playing) await togglePlay();
        return 'En pausa.';
      case 'restart':
        seek(0);
        if (!player.playing) await togglePlay();
        return 'Desde el principio.';
      case 'seek':
        seek(Math.max(0, Math.min(duration || c.value, c.value)));
        return `En el segundo ${Math.round(c.value)}.`;
      case 'pitch': {
        const n = Math.max(-7, Math.min(7, Math.round(c.value)));
        await setSemis(n);
        return n ? `Tono ${n > 0 ? '+' : ''}${n} semitonos.` : 'Tono original.';
      }
      case 'speed': {
        const allowed = [1, 0.9, 0.8, 0.75, 0.65, 0.5];
        const r = allowed.reduce((a, b) => (Math.abs(b - c.value) < Math.abs(a - c.value) ? b : a), 1);
        setRate(r);
        return `Velocidad ${Math.round(r * 100)} %.`;
      }
      case 'loop': {
        const n = Math.max(1, Math.min(16, Math.round(c.value) || 4));
        if (!analysis?.bars?.length) return 'Aún no tengo los compases de esta canción.';
        loopBars(n);
        return `Repitiendo ${n} ${n > 1 ? 'compases' : 'compás'}.`;
      }
      case 'stop_loop':
        setLoop(null);
        return 'Sin repetir.';
      case 'mute':
      case 'solo':
        if (!stem || !(stem in levels)) return 'Ese instrumento no está separado en este vídeo.';
        setLevels((v) => {
          const next = Object.fromEntries(Object.entries(v).map(([k, l]) => [k, { ...l, solo: false }])) as typeof v;
          next[stem] = c.action === 'mute' ? { ...next[stem], mute: true } : { ...next[stem], mute: false, solo: true, volume: next[stem].volume || 1 };
          return next;
        });
        return c.action === 'mute' ? `Quitado: ${STEM_LABEL[stem].toLowerCase()}.` : `Solo ${STEM_LABEL[stem].toLowerCase()}.`;
      case 'unmute_all':
        setLevels((v) => Object.fromEntries(Object.entries(v).map(([k, l]) => [k, { ...l, mute: false, solo: false, volume: l.volume || 1 }])) as typeof v);
        return 'Se oye todo.';
      case 'tab': {
        const t = VIDEO_TABS[Math.round(c.value)];
        if (!t) return 'Pestaña no válida.';
        setVtab(t.id);
        return `Pestaña ${t.label}.`;
      }
      default:
        return 'Acción no válida.';
    }
  };
  const dyliDescribe = () => {
    const parts = [`biblioteca de vídeos: ${items.filter((m) => m.status === 'ready').length} listos`];
    if (open) {
      parts.push(`vídeo abierto: «${open.title}», pestaña ${VIDEO_TABS.find((t) => t.id === vtab)?.label}`);
      parts.push(`${playerRef.current?.playing ? 'sonando' : 'en pausa'} en ${fmt(playerRef.current?.position() ?? 0)} de ${fmt(duration)}`);
      if (analysis?.key) parts.push(`tonalidad ${keyToString(shiftKey(analysis.key, semis))}${semis ? ` (original ${keyToString(analysis.key)}, tono ${semis > 0 ? '+' : ''}${semis})` : ''}`);
      if (analysis?.bpm) parts.push(`${analysis.bpm} BPM`);
      if (rate !== 1) parts.push(`velocidad ${Math.round(rate * 100)} %`);
      if (loop) parts.push(`repitiendo ${loop.label}`);
      const off = STEM_IDS.filter((st) => levels[st]?.mute).map((st) => STEM_LABEL[st].toLowerCase());
      if (off.length) parts.push(`sin ${off.join(', ')}`);
    } else parts.push('ningún vídeo abierto');
    return parts.join('; ');
  };
  const dyliRef = useRef({ run: dyliRun, describe: dyliDescribe });
  dyliRef.current = { run: dyliRun, describe: dyliDescribe };
  useEffect(() => registerVideoControl((c) => dyliRef.current.run(c), () => dyliRef.current.describe()), []);
  // Lo que pidió Dyli desde el escritorio antes de abrir la app: se hace en cuanto está la lista de vídeos.
  useEffect(() => {
    if (!items.length) return undefined;
    const check = () => {
      const c = takePendingCommand();
      if (c) void dyliRef.current.run(c);
    };
    check();
    window.addEventListener('focus', check);
    window.addEventListener('storage', check);
    return () => {
      window.removeEventListener('focus', check);
      window.removeEventListener('storage', check);
    };
  }, [items.length]);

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
    const line = analysis.bars?.length ? barChordSegments(analysis.bars, map) : analysis.segments.map((s) => ({ start: s.start, end: s.end, symbol: map(s.symbol) }));
    // Con el tono cambiado, los acordes que se ven son los que suenan ahora.
    return semis ? line.map((x) => ({ ...x, symbol: transposeSymbol(x.symbol, semis) })) : line;
  })();
  const capo = kind === 'guitar' && useCapo ? suggestCapo(chordLine.map((s) => s.symbol)).capo : 0;
  /** Cómo se toca con la cejilla puesta (la forma), o el acorde tal cual sin ella. */
  const shapeOf = (sym: string) => (capo ? transposeSymbol(sym, -capo).replace(/\/.*$/, '') : sym);
  const current = chordLine.find((s) => position >= s.start && position < s.end) ?? null;
  const next = chordLine.find((s) => s.start > position) ?? null;
  const currentChord = current ? parseChordSymbol(shapeOf(current.symbol)) : null;
  const vocalNote = analysis?.melody.filter((n) => n.time <= position && position - n.time < 1.2).pop() ?? null;
  /** Avance total de un vídeo (0-100): el procesado llega al 85 % y la preparación de la app hace el resto. */
  const percentOf = (m: MediaMeta): number => {
    if (m.status === 'pending' || m.status === 'working') return Math.min(85, m.percent ?? 0);
    if (m.status !== 'ready') return 100;
    const msg = prep[m.id];
    if (msg === undefined) return m.percent === 85 ? 85 : 100; // vídeos de antes, ya preparados
    if (msg.startsWith('✓') || /^No se pudo/.test(msg)) return 100;
    return Math.min(99, prepPct[m.id] ?? 85);
  };

  return (
    <div className="panel video-panel">
      {!openId && <h2>Vídeos y canciones</h2>}
      {!openId && (
      <p className="hint">
        {isMobile
          ? 'Elige una canción o un vídeo del dispositivo: salen sus acordes, tonalidad y tempo aquí mismo, sin internet. Separar instrumentos, letra y karaoke necesitan iMelody para PC.'
          : 'Pega un enlace o elige un archivo: se separan los instrumentos y salen acordes, letra y karaoke. Usa solo vídeos que tengas derecho a descargar.'}
      </p>
      )}
      {!openId && (
      <>
      <div className="row">
        {/* En el teléfono no se descargan enlaces (no se separan pistas): solo archivos del dispositivo. */}
        {!isMobile && <>
        <input type="text" placeholder="Pega un enlace: https://www.youtube.com/watch?v=…" value={url} onChange={(e) => { setUrl(e.target.value); if (e.target.value.trim()) setFiles([]); }} style={{ flex: '1 1 320px' }}
          onKeyDown={(e) => { if (e.key === 'Enter' && canAnalyze) void analyzeNew(); }} />
        <button className="btn ghost paste-btn" onClick={() => void pasteLink()} title="Pegar el enlace que copiaste">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="8" y="3" width="8" height="4" rx="1" /><path d="M8 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2" /></svg>
          Pegar enlace
        </button>
        </>}
        {canPickFiles
          ? <button className="btn ghost" onClick={() => void pickFiles()}>＋ Archivo de mi PC…</button>
          : <button className="btn ghost" onClick={() => void bridge.addFile()}>＋ Archivo de mi PC…</button>}
      </div>
      {files.length > 0 && (
        <div className="ana-files">
          {files.map((f) => <span key={f} className="ana-file">{f.split(/[\\/]/).pop()}</span>)}
          <button className="btn ghost small" onClick={() => setFiles([])} aria-label="Quitar los archivos elegidos">×</button>
        </div>
      )}
      {hasSource && (
        <div className="card ana-card">
          <h3>¿Qué quieres analizar?</h3>
          <p className="muted" style={{ margin: '0 0 8px', fontSize: 13 }}>Elige solo lo que vayas a usar: cuanto menos, antes está. Después puedes añadir más desde el vídeo.</p>
          <AnalysisOptions value={plan} onChange={setPlan} />
          <div className="row" style={{ marginTop: 10 }}>
            <button className="btn" onClick={() => void analyzeNew()} disabled={!canAnalyze}>{files.length > 1 ? `Analizar ${files.length} archivos` : 'Analizar'}</button>
            {!planHasAny(plan) && <span className="muted">Elige al menos una opción.</span>}
            <div className="spacer" />
            <button className="btn ghost small" onClick={() => { setUrl(''); setFiles([]); setPlan(EMPTY_PLAN); }}>Cancelar</button>
          </div>
        </div>
      )}
      {error && <p className="notice-warn">{error}</p>}

      {bridge.setPaused && (processingPaused || items.some((m) => m.status === 'pending' || m.status === 'working') || Object.values(prep).some((p) => !p.startsWith('✓') && !/No se pud/.test(p))) && (
        <div className={`processing-bar ${processingPaused ? 'paused' : ''}`}>
          <span>
            {processingPaused
              ? '⏸ Procesado en pausa: las canciones pendientes esperan y la que iba a medias sigue donde se quedó al reanudar.'
              : (() => {
                  const n = items.filter((m) => m.status === 'pending' || m.status === 'working' || m.extending).length;
                  return n ? `Procesando ${n === 1 ? '1 vídeo' : `${n} vídeos`}. Si el karaoke va lento, pausa el procesado.` : 'Preparando acordes y partituras. Si el karaoke va lento, pausa el procesado.';
                })()}
          </span>
          <button className={processingPaused ? 'btn' : 'btn ghost'} onClick={togglePaused}>
            {processingPaused ? '▶ Reanudar procesado' : '⏸ Pausar procesado'}
          </button>
        </div>
      )}

      {(() => {
        const busyOf = (m: MediaMeta) => m.status === 'pending' || m.status === 'working' || !!m.extending || (m.status === 'ready' && percentOf(m) < 100);
        const isMine = (m: MediaMeta) => m.status === 'ready' && videoInstruments(m.title, playsOf(m.id)).includes(myInst);
        const counts = { mine: items.filter(isMine).length, all: items.length, busy: items.filter(busyOf).length, failed: items.filter((m) => m.status === 'failed').length };
        const q = query.trim().toLowerCase();
        const shown = items.filter((m) => (listFilter === 'mine' ? isMine(m) : listFilter === 'busy' ? busyOf(m) : listFilter === 'failed' ? m.status === 'failed' : true) && (!q || m.title.toLowerCase().includes(q)));
        return (
          <>
            {items.length > 0 && (
              <div className="video-lib-bar">
                <input type="text" className="video-lib-search" placeholder={`Buscar entre ${items.length} vídeos…`} value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Buscar vídeo" />
                <div className="seg seg-small" role="tablist" aria-label="Qué vídeos ver">
                  <button className={listFilter === 'mine' ? 'active' : ''} onClick={() => setListFilter('mine')} title="Los vídeos donde suena tu instrumento">{myInst === 'voice' ? 'Para cantar' : `Con ${instrumentInfo(myInst).label.toLowerCase()}`} · {counts.mine}</button>
                  <button className={listFilter === 'all' ? 'active' : ''} onClick={() => setListFilter('all')}>Todos · {counts.all}</button>
                  {(counts.busy > 0 || listFilter === 'busy') && <button className={listFilter === 'busy' ? 'active' : ''} onClick={() => setListFilter('busy')}>Preparándose · {counts.busy}</button>}
                  {(counts.failed > 0 || listFilter === 'failed') && <button className={listFilter === 'failed' ? 'active' : ''} onClick={() => setListFilter('failed')}>Con fallo · {counts.failed}</button>}
                </div>
              </div>
            )}
            <div className="sheet-library video-library">
              {items.length === 0 && <p className="muted">Todavía no hay vídeos: pega un enlace arriba para empezar.</p>}
              {items.length > 0 && shown.length === 0 && <p className="muted">Ningún vídeo coincide{q ? ` con «${query.trim()}»` : ''}.</p>}
              {shown.map((m) => {
                const pct = percentOf(m);
                const pmsg = prep[m.id];
                const status =
                  m.status === 'failed'
                    ? `Falló${m.error ? ` · ${m.error}` : ''}`
                    : m.status === 'working' || m.status === 'pending'
                      ? m.progress || STATUS_TEXT[m.status]
                      : m.extending && m.progress
                        ? m.progress
                        : pct < 100
                          ? pmsg ?? 'Preparando…'
                          : pmsg && !pmsg.startsWith('✓')
                            ? pmsg
                            : '';
                return (
                  <div key={m.id} className={`sheet-item video-item ${m.id === openId ? 'active' : ''} status-${m.status}`}>
                    <button className="sheet-item-main" onClick={() => openItem(m.id)} disabled={m.status !== 'ready'} title={planSummary(m) ? `${m.title}\nAnalizado: ${planSummary(m)}` : m.title}>
                      <strong>{m.title}</strong>
                      {status && (
                        <span className="muted video-item-status">
                          {m.status !== 'failed' && m.status !== 'pending' && pct < 100 && <b className="video-pct">{pct} %</b>}
                          <span className="video-item-msg">{status.replace(/[\s…·:]*\d+\s*%\s*$/, '')}</span>
                        </span>
                      )}
                    </button>
                    {/* Una sola barra, fina, en el borde de abajo de la tarjeta: no empuja ni tapa nada. */}
                    {m.status !== 'failed' && m.status !== 'pending' && pct < 100 && <span className="video-item-bar" style={{ width: `${pct}%` }} aria-hidden />}
                    {confirmDel === m.id ? (
                      <div className="video-item-confirm" role="group" aria-label="Confirmar">
                        <span>¿Quitar?</span>
                        <button className="btn small danger" onClick={() => { setConfirmDel(null); savePrepared(m.id, null); void bridge.remove(m.id); }}>Sí</button>
                        <button className="btn ghost small" onClick={() => setConfirmDel(null)}>No</button>
                      </div>
                    ) : (
                      <div className="video-item-actions">
                        {m.status === 'failed' && <button className="btn small" onClick={() => void bridge.retry(m.id)}>Reintentar</button>}
{!isMobile && (
                        <button className="icon-btn" onClick={() => void bridge.reveal(m.id)} title="Abrir la carpeta con las pistas" aria-label={`Carpeta de ${m.title}`}>
                          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden><path fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg>
                        </button>
                        )}
                        <button className="icon-btn" onClick={() => setConfirmDel(m.id)} title="Quitar este vídeo" aria-label={`Quitar ${m.title}`}>
                          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden><path fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" d="M5 7h14M10 11v6M14 11v6M7 7l1 12h8l1-12M9 7V4h6v3" /></svg>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        );
      })()}
      </>
      )}

      {openId && (
        <div className="explore-nav video-head" ref={headRef}>
          {/* Fila 1: de dónde vienes y qué canción es (el título se corta si es largo, nunca empuja lo demás). */}
          <div className="video-head-row">
            {fromWorks && onReturnWorks ? (
              <button className="btn ghost small" onClick={() => { backToList(); setFromWorks(false); onReturnWorks(); }} title="Volver a tus obras">← Obras</button>
            ) : (
              <button className="btn ghost small" onClick={backToList} title="Volver a la lista (Esc)">← Mis vídeos</button>
            )}
            <span className="explore-nav-title" title={open?.title ?? ''}>{open?.title ?? ''}</span>
            {open?.status === 'ready' && analysis?.key && (
              <span className="video-badge" title={semis ? `Original: ${keyToString(analysis.key)}` : 'Tonalidad'}>
                <strong>{keyToString(shiftKey(analysis.key, semis))}</strong>
              </span>
            )}
            {open?.status === 'ready' && analysis?.bpm && <span className="video-badge"><strong>{analysis.bpm}</strong> BPM</span>}
            {open && open.status !== 'ready' && <span className="muted">{open.status === 'failed' ? `No se pudo: ${open.error ?? ''}` : `${percentOf(open)} % · ${open.progress || 'Procesando…'}`}</span>}
            {open?.status === 'failed' && <button className="btn ghost small" onClick={() => void bridge.retry(open.id)}>Reintentar</button>}
          </div>
          {/* Fila 2: qué ver (izquierda) y qué más hacer con el vídeo (derecha). */}
          {open?.status === 'ready' && (
            <div className="video-head-row">
              <div className="video-tabs" role="tablist" aria-label="Apartados del vídeo">
                {(isMobile ? (['chords'] as VideoTab[]) : myInst === 'voice' ? (['sing', 'lyrics', 'scores', 'stems'] as VideoTab[]) : (['scores', 'chords', 'lyrics', 'stems'] as VideoTab[])).map((id) => VIDEO_TABS.find((x) => x.id === id)!).map((t) => (
                  <button key={t.id} role="tab" aria-selected={vtab === t.id} className={`video-tab ${vtab === t.id ? 'active' : ''}`} onClick={() => setVtab(t.id)} title={t.hint}>
                    {t.id === 'scores' ? (myInst === 'voice' ? 'Melodía' : instrumentInfo(myInst).label) : t.label}
                  </button>
                ))}
              </div>
              <div className="spacer" />
              {onOpenExplore && addedToExplore && <button className="btn ghost small" onClick={() => onOpenExplore(`video-${openId}`)} title="La misma canción en Explorar, con su letra, sus partituras y la canción original">Abrir en Explorar</button>}
              {bridge.extendPlan && openPlan && (
                <button className={`btn small ${morePlan ? '' : 'ghost'}`} onClick={() => setMorePlan(morePlan ? null : openPlan)} title="Letra, karaoke o partituras que no pediste al añadir el vídeo">＋ Analizar más</button>
              )}
            </div>
          )}
        </div>
      )}

      {open && open.status === 'ready' && (
        <div className="card video-work">
          {((loading ?? working) || analysisProgress !== null || (open.extending && open.progress)) && (
            <div className="video-status-line muted">
              {loading ?? working ?? (analysisProgress !== null ? `Analizando acordes y tempo… ${Math.round(analysisProgress * 100)} %` : open.progress)}
            </div>
          )}
          {morePlan && openPlan && (
            <div className="card ana-card">
              <h3>Analizar más cosas de este vídeo</h3>
              <AnalysisOptions value={morePlan} onChange={setMorePlan} done={openPlan} />
              <div className="row" style={{ marginTop: 10 }}>
                <button className="btn" disabled={!planAdds(openPlan, morePlan)} onClick={() => void askMore(morePlan)}>Analizar lo elegido</button>
                {!planAdds(openPlan, morePlan) && <span className="muted">Marca algo que aún no esté analizado.</span>}
                <div className="spacer" />
                <button className="btn ghost small" onClick={() => setMorePlan(null)}>Cerrar</button>
              </div>
            </div>
          )}
          {error && <p className="notice-warn">{error}</p>}


          <div className={`video-stage-wrap view-${view} ${view !== 'sing' && !sideOpen ? 'side-closed' : ''} ${showStage ? '' : 'stage-hidden'}`}>
            {videoUrl && <video ref={videoRef} src={videoUrl} muted playsInline className={`video-el ${view === 'sing' || !showStage ? 'video-hidden' : ''}`} />}
            {showStage && view !== 'sing' && !sideOpen && (
              <button className="video-side-reopen" onClick={toggleSide} title={view === 'none' ? 'Mostrar los acordes' : 'Mostrar la letra'}>
                <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden><path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" d="m15 6-6 6 6 6" /></svg>
                <span>{view === 'none' ? 'Acordes' : 'Letra'}</span>
              </button>
            )}
            {vtab === 'chords' && sideOpen && (
              <div className="video-now">
                <div className="video-side-head">
                  <span className="listen-eyebrow">Suena</span>
                  {/* Para qué instrumento se dibuja el diagrama: junto a él (antes, lejos, encima de la reproducción). */}
                  <div className="seg seg-small video-diagram-kind" role="group" aria-label="Diagramas para">
                    {CHORD_PLAYING_INSTRUMENTS.map((i) => (
                      <button key={i.kind} className={chordView === i.kind ? 'active' : ''} onClick={() => setKind(i.kind)}>{i.label}</button>
                    ))}
                    <button className={chordView === 'bassGuide' ? 'active' : ''} onClick={() => setKind('bassGuide')} title="Raíz, quinta y octava de cada acorde en el bajo: lo que toca un bajista para acompañar">Bajo</button>
                  </div>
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
                {lyricsWanted || lyrics.lyrics ? (
                  <LyricsChords lyricsState={lyrics} chords={chordLine} position={position} onSeek={seek} shapeOf={shapeOf} />
                ) : (
                  <NotAsked what="la letra" onAsk={bridge.extendPlan ? () => void askMore({ lyrics: true }) : undefined} />
                )}
              </div>
            )}
            {view === 'sing' && (
              <div className="video-sing">
                {openPlan && !needsNotes(openPlan, 'vocals') && !stemNotes.vocals?.notes?.length ? (
                  <NotAsked what="el karaoke" onAsk={bridge.extendPlan ? () => void askMore({ karaoke: true }) : undefined} />
                ) : stemNotes.vocals?.notes?.length ? (
                  <SingPractice
                    title={open?.title ?? ""}
                    notes={stemNotes.vocals.notes as [number, number, number, number][]}
                    lyrics={lyrics.lyrics ? lyricsDataLines(lyrics.lyrics) : []}
                    getPosition={getPosition}
                    getVideo={getVideoEl}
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
            <span className="video-pitch" title="Tono: sube o baja toda la canción sin cambiar la velocidad (los acordes cambian con ella)">
              <button className="mini" onClick={() => void setSemis(semis - 1)} disabled={pitchBusy || semis <= -7} aria-label="Bajar medio tono">−</button>
              <span className="video-pitch-val">{pitchBusy ? 'Cambiando…' : semis === 0 ? 'Tono original' : `Tono ${semis > 0 ? '+' : '−'}${Math.abs(semis)}`}</span>
              <button className="mini" onClick={() => void setSemis(semis + 1)} disabled={pitchBusy || semis >= 7 || rate / 2 ** ((semis + 1) / 12) < 0.5} aria-label="Subir medio tono">+</button>
              {semis !== 0 && !pitchBusy && <button className="mini" onClick={() => void setSemis(0)} title="Volver al tono original">↺</button>}
            </span>
            <select className="video-mini-select" value={rate} onChange={(e) => setRate(Number(e.target.value))} aria-label="Velocidad" title="Velocidad (el tono no cambia)">
              {[1, 0.9, 0.8, 0.75, 0.65, 0.5].map((r) => (
                <option key={r} value={r} disabled={r / 2 ** (semis / 12) < 0.5}>{r === 1 ? 'Velocidad normal' : `${Math.round(r * 100)} %`}</option>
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
          <SectionCardFlat.Provider value={true}>
          {vtab === 'scores' && hq?.available && open?.stems.some((st) => (st === 'bass' || st === 'guitar') && (!openPlan || needsNotes(openPlan, st))) && (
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
          {vtab === 'scores' && (
            analysis?.bars?.length && open ? (
              <VideoInstruments key={openId} songId={openId ?? undefined} analysis={analysis} stems={open.stems} notes={stemNotes} position={position} title={open.title} onSeek={seek}
                onOpenTab={onOpenTabs ? openTab : undefined} onVoiceTab={onOpenTabs && analysis.melody.length ? melodyToTab : undefined}
                scale={analysis.key ? keyScalePcs(chroma(analysis.key.tonic), analysis.key.mode === 'minor') : undefined}
                onLoop={(start, end, label) => setLoop({ start, end, label })}
                playing={playing} getPosition={getPosition}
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
                plan={openPlan ?? undefined}
                onAskPart={bridge.extendPlan ? (part: PartId) => void askMore({ parts: [part] }) : undefined}
                onOpenScore={onOpenScore}
                onExportDaw={bridge.exportDaw ? (midi, name, pad) => bridge.exportDaw!(open.id, midi, name, pad, analysis.bpm ?? 0) : undefined} />
            ) : (
              <p className="muted tab-empty">{analysisProgress !== null ? `Analizando la canción… ${Math.round(analysisProgress * 100)} %` : 'Preparando las partituras de cada instrumento…'}</p>
            )
          )}

          {vtab === 'chords' && (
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

          {vtab === 'stems' && (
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