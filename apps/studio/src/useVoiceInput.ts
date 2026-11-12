/**
 * El micrófono para cantar. Tiene su propia elección de interfaz y entrada (por defecto la
 * entrada 1, la del micro en una UMC22), aparte de la de «Escuchar instrumento»: la misma entrada
 * se usa a veces para otros instrumentos y no conviene que una práctica cambie la otra.
 * Solo mide la altura de la voz (YIN, ~40 ms): responde enseguida.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { SongBleedGate, estimatePitch } from '@imelody/core';
import { type InputChannel, LiveInput, LiveInputError, listAudioInputs } from '@imelody/audio';

const DEVICE_KEY = 'imelody.sing.device';
const CHANNEL_KEY = 'imelody.sing.channel';
const ECHO_KEY = 'imelody.sing.echo';

const get = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const set = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* sin almacenamiento */
  }
};

const ERRORS: Record<string, string> = {
  denied: 'No hay permiso para usar el micrófono.',
  'not-found': 'No se encontró la interfaz de audio. Revisa que esté conectada.',
  busy: 'Otro programa (FL Studio con ASIO4ALL) tiene ocupada la interfaz.',
  unsupported: 'Este navegador no permite capturar audio.',
};

/** Lo que se oye en un instante: la altura (MIDI con decimales) o null si no se canta. */
export type VoiceReading = {
  midi: number | null;
  level: number;
  /** Nivel de la canción en ese momento (si se conoce). */
  refDb?: number;
  /** Se oyó una altura, pero era la canción colándose por el micro (no tu voz). */
  blocked?: boolean;
};

export function useVoiceInput(onReading: (r: VoiceReading) => void, options: { getReference?: () => MediaStream | null; getStream?: () => MediaStream | null } = {}) {
  const streamGetter = useRef(options.getStream);
  streamGetter.current = options.getStream;
  const refGetter = useRef(options.getReference);
  refGetter.current = options.getReference;
  const refLive = useRef<{ ctx: AudioContext; analyser: AnalyserNode } | null>(null);
  const inputRef = useRef<LiveInput | null>(null);
  const handler = useRef(onReading);
  handler.current = onReading;
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [devices, setDevices] = useState<{ id: string; label: string }[]>([]);
  const [deviceLabel, setDeviceLabelState] = useState<string>(() => get(DEVICE_KEY) ?? '');
  /** Quitar del micro la música que suena por los altavoces (cancelación de eco del sistema). */
  const [echo, setEchoState] = useState<boolean>(() => get(ECHO_KEY) !== 'off');
  const [channel, setChannelState] = useState<InputChannel>(() => {
    const c = get(CHANNEL_KEY);
    return c === '1' ? 1 : c === 'auto' ? 'auto' : 0;
  });

  useEffect(() => {
    listAudioInputs()
      .then((list) => setDevices(list.map((d) => ({ id: d.id, label: d.label }))))
      .catch(() => setDevices([]));
  }, []);

  const stop = useCallback(() => {
    inputRef.current?.stop();
    inputRef.current = null;
    void refLive.current?.ctx.close().catch(() => {});
    refLive.current = null;
    setListening(false);
  }, []);

  const start = useCallback(async () => {
    setError(null);
    inputRef.current?.stop();
    const input = new LiveInput();
    inputRef.current = input;
    try {
      const device = devices.find((d) => d.label === deviceLabel);
      // Suelo de ruido de la sala (incluida la música que se cuele): sube despacio y baja rápido.
      let floorDb = -60;
      // Lo que suena (la canción): para no confundir con tu voz la música que se cuela en el micro.
      void refLive.current?.ctx.close().catch(() => {});
      refLive.current = null;
      const refStream = refGetter.current?.();
      if (refStream) {
        const rctx = new AudioContext();
        const analyser = rctx.createAnalyser();
        analyser.fftSize = 2048;
        rctx.createMediaStreamSource(refStream).connect(analyser);
        void rctx.resume().catch(() => {});
        refLive.current = { ctx: rctx, analyser };
      }
      const refBuf = new Float32Array(2048);
      // ¿Tu voz o la canción colada? Comparando el espectro del micro con el de lo que suena (sin aprender nada).
      const bleed = new SongBleedGate(16);
      // Una voz puntúa alto lectura tras lectura; lo colado, a lo sumo en alguna suelta: cuenta la mediana de las 3 últimas.
      const scores: number[] = [];
      const debug = (() => { try { return localStorage.getItem('imelody.debug') === '1'; } catch { return false; } })();
      const recentRef: number[] = [];
      /* Cuánto oye el micro de la canción: (nivel del micro − nivel de la canción) cuando la canción suena, por lo
         bajo (percentil 10 de los últimos ~10 s: los momentos sin tu voz). Con auriculares o el micro lejos sale muy
         bajo (en una sesión real, −55 dB: el micro oía la canción a −65 dB) y entonces una voz a −5 dB no puede ser
         «canción colada», aunque el espectro se parezca (cantas lo mismo que la voz original): antes el filtro de
         espectro tiraba ahí el 45 % de las lecturas de tu voz. */
      const coupling: number[] = [];
      const couplingDb = () => {
        if (coupling.length < 50) return null;
        const c = coupling.slice().sort((a, b) => a - b);
        return c[Math.floor(c.length * 0.1)]!;
      };
      await input.start({
        deviceId: device?.id,
        channel,
        voice: echo,
        // Un móvil por la wifi («Dyli Mic»), si se eligió: su voz en vez del micro del PC.
        stream: streamGetter.current?.() ?? undefined,
        frameSize: () => 2048,
        // Una lectura cada 20 ms (antes 50): la bola reacciona antes a la voz.
        hopMs: 20,
        onInterrupted: () => {
          setError(ERRORS.busy!);
          stop();
        },
        onFrame: (frame) => {
          const level = frame.peakDb;
          floorDb = level < floorDb ? floorDb + (level - floorDb) * 0.3 : floorDb + (level - floorDb) * 0.005;
          // Nivel de la canción ahora (el máximo de las últimas lecturas: lo colado llega un poco tarde).
          let refDb: number | undefined;
          const ref = refLive.current;
          if (ref) {
            ref.analyser.getFloatTimeDomainData(refBuf);
            bleed.pushReference(refBuf, ref.ctx.sampleRate);
            let pk = 0;
            for (let i = 0; i < refBuf.length; i++) pk = Math.max(pk, Math.abs(refBuf[i]!));
            recentRef.push(20 * Math.log10(pk + 1e-9));
            if (recentRef.length > 4) recentRef.shift();
            refDb = Math.max(...recentRef);
          }
          // Se canta si se oye claramente por encima del fondo (12 dB) y por encima de −48 dBFS.
          if (level < -48 || level < floorDb + 12) {
            if (refDb !== undefined && refDb > -40) {
              coupling.push(level - refDb);
              if (coupling.length > 500) coupling.shift();
            }
            handler.current({ midi: null, level, refDb });
            return;
          }
          const p = estimatePitch(frame.samples, frame.sampleRate);
          // Una voz afinada es muy periódica; el ruido, la respiración o las consonantes, no.
          const midi = p && p.clarity >= 0.75 && p.frequency > 75 && p.frequency < 1050 ? 69 + 12 * Math.log2(p.frequency / 440) : null;
          if (refDb !== undefined && refDb > -40) {
            coupling.push(level - refDb);
            if (coupling.length > 500) coupling.shift();
          }
          const cpl = couplingDb();
          // Tu voz muy por encima (15 dB) de lo que el micro capta de la canción: es tu voz, sin más.
          const clearlyVoice = cpl !== null && refDb !== undefined && level - refDb > cpl + 15;
          const verdict = midi !== null && ref && !clearlyVoice ? bleed.judge(frame.samples, frame.sampleRate, p!.frequency) : null;
          if (debug && verdict) {
            const w = window as unknown as { __imelodyBleed?: unknown[] };
            (w.__imelodyBleed ??= []).push([Math.round(midi! * 10) / 10, Math.round(verdict.score * 100) / 100, verdict.gain === null ? null : Math.round(verdict.gain * 1000) / 1000, Math.round(level), Math.round(refDb ?? -100)]);
            if (w.__imelodyBleed.length > 600) w.__imelodyBleed.shift();
          }
          if (verdict) {
            scores.push(verdict.score);
            if (scores.length > 3) scores.shift();
          } else if (midi === null) scores.length = 0;
          const med = scores.length ? scores.slice().sort((a, b) => a - b)[scores.length >> 1]! : 1;
          if (verdict && med <= 0.2) {
            handler.current({ midi: null, level, refDb, blocked: true });
            return;
          }
          handler.current({ midi, level, refDb });
        },
      });
      setListening(true);
    } catch (e) {
      inputRef.current = null;
      const kind = e instanceof LiveInputError ? e.kind : 'unknown';
      setError(ERRORS[kind] ?? 'No se pudo abrir el micrófono.');
      setListening(false);
    }
  }, [devices, deviceLabel, channel, echo, stop]);

  const setDevice = (label: string) => {
    setDeviceLabelState(label);
    set(DEVICE_KEY, label);
  };
  const setEcho = (on: boolean) => {
    setEchoState(on);
    set(ECHO_KEY, on ? 'on' : 'off');
  };
  const setChannel = (c: InputChannel) => {
    setChannelState(c);
    set(CHANNEL_KEY, String(c));
  };

  useEffect(() => () => inputRef.current?.stop(), []);
  return { listening, error, start, stop, devices, deviceLabel, setDevice, channel, setChannel, echo, setEcho };
}