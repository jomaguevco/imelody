/**
 * La voz de quien canta contigo por Discord (u otra llamada): sale por los altavoces del PC, así que
 * se captura el sonido del PC («loopback» de Windows) y se le quita la canción que pone la propia app
 * (SongCanceller: se conoce exacta, solo hay que medir su retraso y su volumen). Lo que queda es la voz
 * del amigo, y se mide su altura igual que la del micrófono.
 *
 * Para que funcione bien: el amigo con auriculares (si no, su micro también manda la canción, con el
 * retraso de la llamada, y eso no se puede restar) y tú también (si no, tu micro oye al amigo).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { SongCanceller, estimatePitch } from '@imelody/core';
import type { VoiceReading } from './useVoiceInput';
import { captureSystemAudio } from './pcAudio';

export function useFriendVoice(onReading: (r: VoiceReading) => void, getReference: () => MediaStream | null) {
  const handler = useRef(onReading);
  handler.current = onReading;
  const refGetter = useRef(getReference);
  refGetter.current = getReference;
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Cuánto de la canción se está quitando (0-1) y con qué retraso (ms): para enseñarlo. */
  const [cancel, setCancel] = useState({ confidence: 0, delayMs: 0, levelDb: -120 });
  const live = useRef<{ ctx: AudioContext; streams: MediaStream[]; proc: ScriptProcessorNode } | null>(null);

  const stop = useCallback(() => {
    const l = live.current;
    live.current = null;
    if (l) {
      l.proc.onaudioprocess = null;
      for (const s of l.streams) for (const t of s.getTracks()) t.stop();
      void l.ctx.close().catch(() => {});
    }
    setListening(false);
  }, []);

  /** `source`: la voz ya llega como flujo (un móvil con «Dyli Mic»); si no, se captura el sonido del PC. */
  const start = useCallback(async (source?: MediaStream) => {
    stop();
    setError(null);
    try {
      const display = source ?? (await captureSystemAudio());
      // Solo interesa el sonido: la imagen de la pantalla se descarta al momento.
      if (!source) for (const t of display.getVideoTracks()) t.stop();
      const audioTracks = display.getAudioTracks();
      if (!audioTracks.length) throw new Error('no-audio');
      const ctx = new AudioContext();
      const mono = () => {
        const g = ctx.createGain();
        g.channelCount = 1;
        g.channelCountMode = 'explicit';
        g.channelInterpretation = 'speakers';
        return g;
      };
      const capture = mono();
      ctx.createMediaStreamSource(new MediaStream(audioTracks)).connect(capture);
      const reference = mono();
      const refStream = refGetter.current();
      if (refStream) ctx.createMediaStreamSource(refStream).connect(reference);
      const merger = ctx.createChannelMerger(2);
      capture.connect(merger, 0, 0);
      reference.connect(merger, 0, 1);
      const proc = ctx.createScriptProcessor(2048, 2, 1);
      merger.connect(proc);
      // Un procesador solo funciona conectado a la salida: con volumen 0 (no se oye nada).
      const silent = ctx.createGain();
      silent.gain.value = 0;
      proc.connect(silent);
      silent.connect(ctx.destination);
      const canceller = new SongCanceller(ctx.sampleRate);
      let floorDb = -60;
      let lastPaint = 0;
      proc.onaudioprocess = (e) => {
        const cap = e.inputBuffer.getChannelData(0);
        const ref = e.inputBuffer.getChannelData(1);
        const voice = canceller.process(cap, ref);
        let peak = 0;
        for (let i = 0; i < voice.length; i++) peak = Math.max(peak, Math.abs(voice[i]!));
        const level = 20 * Math.log10(peak + 1e-9);
        floorDb = level < floorDb ? floorDb + (level - floorDb) * 0.3 : floorDb + (level - floorDb) * 0.005;
        const now = performance.now();
        if (now - lastPaint > 250) {
          lastPaint = now;
          setCancel({ confidence: canceller.confidence, delayMs: Math.round((canceller.delay / ctx.sampleRate) * 1000), levelDb: level });
        }
        let refPeak = 0;
        for (let i = 0; i < ref.length; i++) refPeak = Math.max(refPeak, Math.abs(ref[i]!));
        const refDb = 20 * Math.log10(refPeak + 1e-9);
        if (level < -50 || level < floorDb + 10) {
          handler.current({ midi: null, level, refDb });
          return;
        }
        const p = estimatePitch(voice, ctx.sampleRate);
        const midi = p && p.clarity >= 0.72 && p.frequency > 75 && p.frequency < 1050 ? 69 + 12 * Math.log2(p.frequency / 440) : null;
        // Lo que quede de la canción tras restarla lo filtra el karaoke (aprende en los huecos).
        handler.current({ midi, level, refDb });
      };
      live.current = { ctx, streams: source ? [] : [display], proc };
      setListening(true);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(
        msg === 'no-audio'
          ? 'No se pudo capturar el sonido del PC (Windows no dio el audio).'
          : /denied|Permission|NotAllowed/i.test(msg)
            ? 'No se dio permiso para capturar el sonido del PC.'
            : 'No se pudo capturar el sonido del PC: esto funciona en la app de escritorio, en Windows.',
      );
      setListening(false);
    }
  }, [stop]);

  useEffect(() => () => stop(), [stop]);
  return { listening, error, cancel, start, stop };
}
