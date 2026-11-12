/**
 * La canción de un vídeo vista desde Explorar: su análisis guardado (compases, acordes, tono), las
 * notas de cada instrumento, la letra y la mezcla original para escucharla. Nada se recalcula aquí:
 * se lee lo que dejó el vídeo al procesarse (si aún no se abrió nunca, se dice).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SongBar } from '@imelody/core';
import { desktop, type MediaMeta, type SongInstrument } from './desktop';
import type { MediaAnalysisResult } from './mediaAnalysis.worker';
import type { StemNotes } from './components/VideoInstruments';
import { STOP_PLAYBACK_EVENT } from './usePlayer';
import { getMasterVolume, onMasterVolume, perceptualGain } from './masterVolume';

export interface VideoSongState {
  status: 'loading' | 'ready' | 'missing' | 'none';
  meta: MediaMeta | null;
  analysis: MediaAnalysisResult | null;
  notes: StemNotes;
  instruments: SongInstrument[] | null;
  /** Compases de la grabación como los de Explorar (4 negras cada uno), para seguir los acordes. */
  timeline: SongBar[];
  playing: boolean;
  position: number;
  duration: number;
  audioReady: boolean;
  toggle: () => void;
  seek: (t: number) => void;
  pause: () => void;
  getPosition: () => number;
  /** Negra de la grabación que suena (según sus compases), o null fuera de ellos / parada. */
  getBeat: () => number | null;
}

export function useVideoSong(mediaId: string | null): VideoSongState {
  const bridge = desktop()?.media;
  const [status, setStatus] = useState<VideoSongState['status']>(mediaId ? 'loading' : 'none');
  const [meta, setMeta] = useState<MediaMeta | null>(null);
  const [analysis, setAnalysis] = useState<MediaAnalysisResult | null>(null);
  const [notes, setNotes] = useState<StemNotes>({});
  const [instruments, setInstruments] = useState<SongInstrument[] | null>(null);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [audioReady, setAudioReady] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);

  // Análisis, notas e instrumentos guardados.
  useEffect(() => {
    setAnalysis(null);
    setNotes({});
    setInstruments(null);
    setMeta(null);
    if (!mediaId || !bridge) {
      setStatus('none');
      return;
    }
    setStatus('loading');
    let gone = false;
    void (async () => {
      const list = await bridge.list().catch(() => [] as MediaMeta[]);
      const m = list.find((x) => x.id === mediaId) ?? null;
      if (gone) return;
      setMeta(m);
      const saved = await bridge.analysis?.(mediaId).catch(() => null);
      if (gone) return;
      if (!m || m.status !== 'ready' || !saved?.result?.bars?.length) {
        setStatus('missing');
        return;
      }
      setAnalysis(saved.result);
      setStatus('ready');
      const inst = await bridge.instruments?.(mediaId).catch(() => null);
      if (gone) return;
      setInstruments(inst?.instruments ?? null);
      const wanted = (['guitar', 'bass', 'piano', 'vocals', 'other'] as const).filter((s) => m.stems.includes(s));
      const all: StemNotes = {};
      for (const s of wanted) all[s] = { status: 'working' };
      if (inst?.instruments?.some((i) => i.id === 'violin')) all.violin = { status: 'working' };
      setNotes({ ...all });
      for (const s of Object.keys(all) as (keyof StemNotes)[]) {
        const res = await bridge.stemNotes?.(mediaId, s).catch(() => null);
        if (gone) return;
        all[s] = res?.notes.length ? { status: 'done', notes: res.notes, lead: res.lead, layers: res.layers } : { status: 'none' };
        setNotes({ ...all });
      }
    })();
    return () => {
      gone = true;
    };
  }, [mediaId, bridge]);

  // La mezcla original, para escucharla con los acordes, la letra y las partituras.
  useEffect(() => {
    setAudioReady(false);
    setPlaying(false);
    setPosition(0);
    if (!mediaId || !bridge || status !== 'ready') return;
    let gone = false;
    let url = '';
    let ctx: AudioContext | null = null;
    let offVolume = () => {};
    void bridge
      .read(mediaId, 'mix')
      .then((bytes) => {
        if (gone) return;
        url = URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: 'audio/mpeg' }));
        const el = new Audio(url);
        el.preload = 'auto';
        el.preservesPitch = true;
        // Por el volumen general de la app, como todo lo demás.
        ctx = new AudioContext();
        ctxRef.current = ctx;
        const gain = ctx.createGain();
        gain.gain.value = perceptualGain(getMasterVolume());
        ctx.createMediaElementSource(el).connect(gain);
        gain.connect(ctx.destination);
        offVolume = onMasterVolume((v) => gain.gain.setTargetAtTime(perceptualGain(v), ctx!.currentTime, 0.03));
        el.onloadedmetadata = () => setDuration(el.duration || 0);
        el.onended = () => setPlaying(false);
        audioRef.current = el;
        setAudioReady(true);
      })
      .catch(() => undefined);
    return () => {
      gone = true;
      offVolume();
      const el = audioRef.current;
      audioRef.current = null;
      if (el) {
        el.pause();
        el.removeAttribute('src');
      }
      if (url) URL.revokeObjectURL(url);
      void ctx?.close().catch(() => {});
    };
  }, [mediaId, bridge, status]);

  // Posición en pantalla mientras suena.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = 0;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (now - last < 60) return;
      last = now;
      setPosition(audioRef.current?.currentTime ?? 0);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const pause = useCallback(() => {
    audioRef.current?.pause();
    setPlaying(false);
  }, []);
  // Otra cosa pide silencio (volver atrás, otra pestaña, el acompañamiento sintetizado).
  useEffect(() => {
    window.addEventListener(STOP_PLAYBACK_EVENT, pause);
    return () => window.removeEventListener(STOP_PLAYBACK_EVENT, pause);
  }, [pause]);

  const toggle = useCallback(() => {
    const el = audioRef.current;
    if (!el) return;
    if (!el.paused) {
      pause();
      return;
    }
    // El contexto de audio se creó sin un clic: hay que reanudarlo al reproducir.
    void ctxRef.current?.resume().catch(() => {});
    void el.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
  }, [pause]);
  const seek = useCallback((t: number) => {
    const el = audioRef.current;
    if (el) el.currentTime = Math.max(0, t);
    setPosition(Math.max(0, t));
  }, []);
  const getPosition = useCallback(() => audioRef.current?.currentTime ?? 0, []);

  const timeline = useMemo<SongBar[]>(
    () =>
      (analysis?.bars ?? []).map((b, i) => {
        const symbols = b.bar.split(/\s+/).filter(Boolean);
        const bpb = analysis?.beatsPerBar ?? 4;
        const beats = bpb / Math.max(1, symbols.length);
        return { index: i, section: 'Canción original', start: i * bpb, chords: symbols.map((symbol, k) => ({ symbol, start: i * bpb + k * beats, beats })) };
      }),
    [analysis],
  );
  const barsRef = useRef(analysis?.bars ?? []);
  barsRef.current = analysis?.bars ?? [];
  const bpbRef = useRef(4);
  bpbRef.current = analysis?.beatsPerBar ?? 4;
  const getBeat = useCallback(() => {
    const el = audioRef.current;
    if (!el || el.paused) return null;
    const t = el.currentTime;
    const bars = barsRef.current;
    // Búsqueda binaria del compás que suena.
    let lo = 0;
    let hi = bars.length - 1;
    if (!bars.length || t < bars[0]!.start) return -1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (bars[mid]!.start <= t) lo = mid;
      else hi = mid - 1;
    }
    const b = bars[lo]!;
    return lo * bpbRef.current + bpbRef.current * Math.min(0.999, Math.max(0, (t - b.start) / Math.max(0.01, b.end - b.start)));
  }, []);

  return { status, meta, analysis, notes, instruments, timeline, playing, position, duration, audioReady, toggle, seek, pause, getPosition, getBeat };
}
