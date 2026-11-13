/**
 * El micrófono para cantar. Tiene su propia elección de interfaz y entrada (por defecto la
 * entrada 1, la del micro en una UMC22), aparte de la de «Escuchar instrumento»: la misma entrada
 * se usa a veces para otros instrumentos y no conviene que una práctica cambie la otra.
 * Solo mide la altura de la voz (YIN, ~40 ms): responde enseguida.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { SongBleedGate, estimatePitch } from '@imelody/core';
import { type InputChannel, LiveInput, LiveInputError, isVirtualInput, listAudioInputs, pickWorkingAudioInput } from '@imelody/audio';
import { useDeviceChanges } from './useDeviceChanges';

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

  /** Falta la interfaz elegida (p. ej. la UMC22 desenchufada) y se está usando el micro predeterminado. */
  const [fallback, setFallback] = useState(false);
  /** El micro que se abrió de verdad (para decirlo en pantalla). */
  const [using, setUsing] = useState<string | null>(null);
  /** El micro oye mucho la canción (altavoces cerca, sin auriculares): mejor con auriculares. */
  const [leaky, setLeaky] = useState(false);
  /** Lo que está abierto ahora: la entrada (undefined = la predeterminada) y si es un móvil. */
  const openRef = useRef<{ id: string | undefined; external: boolean } | null>(null);
  const deviceGen = useDeviceChanges();

  useEffect(() => {
    listAudioInputs()
      .then((list) => setDevices(list.filter((d) => !isVirtualInput(d)).map((d) => ({ id: d.id, label: d.label }))))
      .catch(() => setDevices([]));
  }, [deviceGen]);

  const stop = useCallback(() => {
    inputRef.current?.stop();
    inputRef.current = null;
    openRef.current = null;
    void refLive.current?.ctx.close().catch(() => {});
    refLive.current = null;
    setListening(false);
  }, []);

  /** Vuelve a abrir el micro con lo que haya conectado ahora, sin parar la canción. */
  const reopen = useRef<() => void>(() => {});

  const start = useCallback(async () => {
    setError(null);
    inputRef.current?.stop();
    const input = new LiveInput();
    inputRef.current = input;
    try {
      // Mirando lo conectado AHORA: sin la UMC22 se canta con el micro predeterminado (el del portátil, unos
      // auriculares…) y, al enchufarla, se vuelve a ella sola.
      const resolved = await pickWorkingAudioInput(deviceLabel);
      if (inputRef.current !== input) return;
      setFallback(resolved.missing);
      setUsing(resolved.label ?? null);
      const phone = streamGetter.current?.() ?? undefined;
      openRef.current = { id: resolved.id, external: !!phone };
      // «Entrada 1/2» es de la interfaz elegida; en otro micro se usa el canal que suene.
      const useChannel: InputChannel = resolved.missing ? 'auto' : channel;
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
      /* Cuánto oye el micro de la canción: (nivel del micro − nivel de la canción) cuando suena y el micro no oye una
         voz, por lo ALTO (percentil 90: lo más que se cuela; antes percentil 10, y con la cancelación de eco, que a veces
         baja mucho el micro, salía tan bajo que todo parecía «tu voz»). Con auriculares o el micro lejos sale muy
         bajo (en una sesión real, −55 dB: el micro oía la canción a −65 dB) y entonces una voz a −5 dB no puede ser
         «canción colada», aunque el espectro se parezca (cantas lo mismo que la voz original): antes el filtro de
         espectro tiraba ahí el 45 % de las lecturas de tu voz. */
      const coupling: number[] = [];
      /** Búfer reutilizado para la voz a media frecuencia (sin crear uno nuevo 50 veces por segundo). */
      let halfBuf = new Float32Array(1024);
      let leakCheck = 0;
      setLeaky(false);
      const couplingDb = () => {
        if (coupling.length < 30) return null;
        const c = coupling.slice().sort((a, b) => a - b);
        return c[Math.floor(c.length * 0.9)]!;
      };
      await input.start({
        deviceId: resolved.id,
        channel: useChannel,
        voice: echo,
        // Un móvil por la wifi («Dyli Mic»), si se eligió: su voz en vez del micro del PC.
        stream: phone,
        frameSize: () => 2048,
        // Una lectura cada 20 ms (antes 50): la bola reacciona antes a la voz.
        hopMs: 20,
        onInterrupted: () => {
          if (inputRef.current !== input) return;
          // Se cortó el micro. Si es porque se desenchufó, se sigue con lo que haya; si sigue ahí, alguien lo acaparó.
          void pickWorkingAudioInput(deviceLabel).then((now) => {
            if (inputRef.current !== input) return;
            if (now.id !== resolved.id || now.missing) reopen.current();
            else {
              setError(ERRORS.busy!);
              stop();
            }
          });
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
          /* Se canta si se oye por encima del fondo (8 dB) y de −48 dBFS. Antes 12 dB: con el micro del portátil
             (fondo a −27 dB) se perdía el 20 % de las notas; la claridad de YIN ya descarta el ruido. */
          if (level < -48 || level < floorDb + 8) {
            if (refDb !== undefined && refDb > -40) {
              coupling.push(level - refDb);
              if (coupling.length > 500) coupling.shift();
            }
            handler.current({ midi: null, level, refDb });
            return;
          }
          /* A media frecuencia de muestreo (24 kHz): la voz no pasa de ~1 kHz y el detector cuesta ~3,5 veces menos (era
             el 14 % del hilo principal, 50 veces por segundo, compitiendo con el dibujo del karaoke). Medido con el
             micro del portátil: 99 % de lecturas y 98 % correctas (a 48 kHz, 99 % y 99 %). */
          const src = frame.samples;
          if (halfBuf.length !== src.length >> 1) halfBuf = new Float32Array(src.length >> 1);
          const half = halfBuf;
          for (let k = 0; k < half.length; k++) half[k] = 0.5 * (src[2 * k]! + src[2 * k + 1]!);
          const p = estimatePitch(half, frame.sampleRate / 2);
          // Una voz afinada es muy periódica; el ruido, la respiración o las consonantes, no.
          const midi = p && p.clarity >= 0.75 && p.frequency > 75 && p.frequency < 1050 ? 69 + 12 * Math.log2(p.frequency / 440) : null;
          // Solo se aprende de lo que no tiene altura de voz (la música colada, ruido): así tu canto no lo falsea.
          if (midi === null && refDb !== undefined && refDb > -40) {
            coupling.push(level - refDb);
            if (coupling.length > 500) coupling.shift();
          }
          const cpl = couplingDb();
          // Cada ~2 s: ¿se cuela mucho la canción? (lo más que se cuela, a menos de 20 dB por debajo de la canción).
          if (++leakCheck % 100 === 0 && cpl !== null) setLeaky(cpl > -20);
          const diff = refDb !== undefined && refDb > -40 ? level - refDb : null;
          // Muy por encima (8 dB) de lo más que se cuela de la canción: es tu voz, sin más.
          const clearlyVoice = cpl !== null && diff !== null && diff > cpl + 8;
          // Dentro de lo que se cuela normalmente de la canción (altavoces del portátil): es la canción, no tú. Medido en
          // una sesión del usuario sin cantar: 84 lecturas de la canción tomadas por voz; con esto, 8 (las demás, al
          // filtro de espectro).
          if (midi !== null && cpl !== null && diff !== null && diff < cpl + 2) {
            handler.current({ midi: null, level, refDb, blocked: true });
            return;
          }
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
      if (inputRef.current !== input) return;
      setListening(true);
    } catch (e) {
      if (inputRef.current !== input) return;
      inputRef.current = null;
      openRef.current = null;
      const kind = e instanceof LiveInputError ? e.kind : 'unknown';
      setError(ERRORS[kind] ?? 'No se pudo abrir el micrófono.');
      setListening(false);
    }
  }, [deviceLabel, channel, echo, stop]);
  reopen.current = () => void start();
  /** Para saber si arrancó (start no lanza errores: los deja en `error`). */
  const isListening = useCallback(() => inputRef.current !== null, []);

  // Se enchufó o desenchufó algo mientras se canta: si ahora toca otra entrada (vuelve la UMC22, o se fue), se cambia.
  useEffect(() => {
    if (deviceGen === 0) return;
    const open = openRef.current;
    if (!open || open.external || !inputRef.current) return;
    void pickWorkingAudioInput(deviceLabel).then((now) => {
      const cur = openRef.current;
      if (!cur || cur !== open) return;
      // Con la predeterminada también: Windows puede haber cambiado cuál es.
      if (now.id !== cur.id) reopen.current();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceGen]);

  // Cambiar el micro o «quitar la música» cantando: se vuelve a abrir al momento (antes estaban bloqueados).
  const firstPick = useRef(true);
  useEffect(() => {
    if (firstPick.current) {
      firstPick.current = false;
      return;
    }
    const open = openRef.current;
    if (open && !open.external && inputRef.current) reopen.current();
  }, [deviceLabel, echo]);
  // La entrada (1, 2 o la que suene) se cambia sin reabrir nada; sin la interfaz se sigue con «la que suene».
  useEffect(() => {
    if (!fallback) inputRef.current?.setChannel(channel);
  }, [channel, fallback]);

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
  /** Antes de cantar: la interfaz elegida no aparece entre lo conectado. */
  const missingNow = !!deviceLabel && devices.length > 0 && !devices.some((d) => d.label === deviceLabel);
  return { listening, error, start, stop, devices, deviceLabel, setDevice, channel, setChannel, echo, setEcho, fallback: listening ? fallback : missingNow, isListening, using: listening ? using : null, leaky: listening && leaky };
}