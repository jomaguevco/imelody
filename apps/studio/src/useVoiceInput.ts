/**
 * El micrófono para cantar. Tiene su propia elección de interfaz y entrada (por defecto la
 * entrada 1, la del micro en una UMC22), aparte de la de «Escuchar instrumento»: la misma entrada
 * se usa a veces para otros instrumentos y no conviene que una práctica cambie la otra.
 * Solo mide la altura de la voz (YIN, ~40 ms): responde enseguida.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { type BleedProfile, MicBleedCanceller, SongBleedGate, VOICE_TEST, type VoiceProfile, type VoiceTestFrame, analyzeVoiceTest, estimatePitch, voiceSettings } from '@imelody/core';
import { type InputChannel, LiveInput, LiveInputError, isVirtualInput, listAudioInputs, pickWorkingAudioInput } from '@imelody/audio';
import { useDeviceChanges } from './useDeviceChanges';
import { VoiceRecorder, recordVoiceOn } from './voiceRecorder';

const DEVICE_KEY = 'imelody.sing.device';
const CHANNEL_KEY = 'imelody.sing.channel';
/** El resultado de la prueba de voz (ver voiceProfile.ts en el núcleo). */
const PROFILE_KEY = 'imelody.sing.voiceProfile';
const loadProfile = (): VoiceProfile | null => {
  try {
    return JSON.parse(localStorage.getItem(PROFILE_KEY) ?? 'null') as VoiceProfile | null;
  } catch {
    return null;
  }
};
/* Clave nueva (antes «imelody.sing.echo», encendida por defecto). Medido de punta a punta en el portátil del usuario
   (la canción por los altavoces y una voz desde otro programa, 4 pruebas de cada): con la cancelación de eco de
   Windows llegaban a la bola del 40 al 99 % de las notas (imprevisible: a veces se tragaba la voz, a veces dejaba
   pasar la canción, hasta 15 de 33 huecos); sin ella, 93-98 % y la canción no se coló (0-2 de 34): los filtros del
   karaoke (espectro y nivel frente a la canción) lo hacen mejor. Así que apagada por defecto. */
const ECHO_KEY = 'imelody.sing.echo2';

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

/** Una lectura cruda para el tutorial de voz (sin filtros: lo que oye el micro tal cual). */
export type CoachFrame = { t: number; midi: number | null; db: number; refDb: number | null };

export function useVoiceInput(
  onReading: (r: VoiceReading) => void,
  options: { getReference?: () => MediaStream | null; getStream?: () => MediaStream | null; getBleed?: () => BleedProfile | null } = {},
) {
  const bleedGetter = useRef(options.getBleed);
  bleedGetter.current = options.getBleed;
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
  const [echo, setEchoState] = useState<boolean>(() => get(ECHO_KEY) === 'on');
  const [channel, setChannelState] = useState<InputChannel>(() => {
    const c = get(CHANNEL_KEY);
    return c === '1' ? 1 : c === 'auto' ? 'auto' : 0;
  });

  /** Falta la interfaz elegida (p. ej. la UMC22 desenchufada) y se está usando el micro predeterminado. */
  const [fallback, setFallback] = useState(false);
  /** Tu prueba de voz (o null si aún no la hiciste) y los ajustes que salen de ella. */
  const [profile, setProfile] = useState<VoiceProfile | null>(loadProfile);
  const gateRef = useRef<number | null>(voiceSettings(profile).gateDb);
  gateRef.current = voiceSettings(profile).gateDb;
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

  /** Grabación opcional de la sesión (micro + canción) para ajustar el detector con la voz real (voiceRecorder.ts). */
  const recorderRef = useRef<VoiceRecorder | null>(null);
  const recLabel = useRef('Canción');
  const setRecordLabel = useCallback((label: string) => {
    recLabel.current = label.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 60) || 'Canción';
  }, []);
  const stop = useCallback(() => {
    const rec = recorderRef.current;
    recorderRef.current = null;
    if (rec) void rec.save(recLabel.current);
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
      recorderRef.current = recordVoiceOn() ? new VoiceRecorder() : null;
      // ¿Tu voz o la canción colada? Comparando el espectro del micro con el de lo que suena (sin aprender nada).
      const bleed = new SongBleedGate(16);
      /* Y además se RESTA la canción del micro antes de buscar tu nota (aviso + filtro, elegido por el usuario el
         13-nov-2026). Medido con un violín real como «voz» y otra pieza por altavoz + sala simulados (scratchpad
         bleed/bench.mjs, 6 mezclas): notas bien leídas con la voz tan fuerte como la canción colada 11-19 % → 67-85 %,
         6 dB por debajo 5-9 % → 48-62 %, sin más lecturas falsas en los silencios (0-5 %). Con auriculares restar
         quitaba 3-5 puntos, así que solo se usa si el micro oye la canción (acoplamiento > −35 dB). */
      const canceller = new MicBleedCanceller();
      const useCanceller = (sr: number) => {
        const r = refLive.current;
        const c = couplingDb();
        /* 18-nov, con 4 canciones grabadas de su voz (Muestras\Karaoke voz…, verdad = CREPE): con auriculares la resta se
           encendía el 59-91 % del tiempo porque el RUIDO de su micro (−47…−54 dB) frente a una canción floja parecía
           «canción colada» (−28…−35 dB). Ahora lo que está a menos de 6 dB del fondo cuenta como «no se cuela nada» (−90)
           y la resta pide más de −27 dB: con sus grabaciones, aciertos 77,7 → 86,7 % y notas equivocadas 6,6 → 0,8 %;
           con la canción mezclada en su micro a −26/−22/−20 dB la resta sigue ayudando (+4/+13/+18 pts) y a −30 da igual. */
        return !!r && c !== null && c > -27 && r.ctx.sampleRate === sr;
      };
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
      /* Lo aprendido en el tutorial de voz para esta forma de oír la canción (altavoces o auriculares): el filtro de
         nivel funciona desde el primer segundo (antes esperaba ~30 lecturas) y, si tu voz se oye muy por encima de lo
         que se cuela, el margen es más exigente con lo que llega flojo como la canción. */
      /* Solo se aprovecha si es creíble: lo colado claramente por debajo de tu voz (6 dB). Sesión real del 14-nov
         (auriculares): el tutorial guardó −13 dB con tu voz a −15 (imposible: en tus silencios la canción llegaba a
         −40) y se bloquearon 359 lecturas de tu voz, las más suaves, y se encendía la resta de la canción. */
      const learnedRaw = bleedGetter.current?.() ?? null;
      const learned = learnedRaw && learnedRaw.voiceOverDb - learnedRaw.couplingDb >= 6 ? learnedRaw : null;
      if (learned) for (let i = 0; i < 40; i++) coupling.push(learned.couplingDb);
      /** Cuándo se oyó por última vez una altura (tu voz): lo que suena poco después aún eres tú (consonantes, final de
          nota, respiración) y no sirve para medir cuánto se cuela la canción. */
      let lastPitchAt = -1e9;
      const quietNow = () => performance.now() - lastPitchAt > 500;
      const blockMargin = learned ? Math.max(-4, Math.min(4, 0.35 * (learned.voiceOverDb - learned.couplingDb) - 4)) : -4;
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
          /* 18-nov («que sea más sensible a la voz»): el fondo subía hacia TU VOZ mientras cantabas (0,5 % por lectura, ~4 s)
             y con él el umbral (fondo + 8 dB): en la sesión real de 202 s del 14-nov llegó a −16 dB y dejó fuera 408
             instantes de voz a más de −35 dB. Ahora solo sube deprisa con sonido cerca del fondo (ruido de la sala); lo
             que está claramente por encima (tu voz) apenas lo mueve (~1 min). Repetido con esa sesión: 408 → 54. */
          floorDb =
            level < floorDb
              ? floorDb + (level - floorDb) * 0.3
              : floorDb + (level - floorDb) * (level < floorDb + 6 ? 0.005 : 0.0003);
          // Nivel de la canción ahora (el máximo de las últimas lecturas: lo colado llega un poco tarde).
          let refDb: number | undefined;
          const ref = refLive.current;
          if (ref) {
            ref.analyser.getFloatTimeDomainData(refBuf);
            bleed.pushReference(refBuf, ref.ctx.sampleRate);
            if (ref.ctx.sampleRate === frame.sampleRate && frame.samples.length === refBuf.length) canceller.pushReference(refBuf);
            let pk = 0;
            for (let i = 0; i < refBuf.length; i++) pk = Math.max(pk, Math.abs(refBuf[i]!));
            recentRef.push(20 * Math.log10(pk + 1e-9));
            if (recentRef.length > 4) recentRef.shift();
            refDb = Math.max(...recentRef);
          }
          recorderRef.current?.push(frame.samples, ref && ref.ctx.sampleRate === frame.sampleRate ? refBuf : null, frame.sampleRate, frame.contextTime);
          /* Se canta si se oye por encima del fondo (8 dB) y de −48 dBFS. Antes 12 dB: con el micro del portátil
             (fondo a −27 dB) se perdía el 20 % de las notas; la claridad de YIN ya descarta el ruido. */
          // Con la prueba de voz hecha: tu umbral (entre tu ruido y tu voz), sin bajar del ruido que haya ahora.
          /* El umbral de la prueba de voz solo puede BAJAR el de siempre (una voz suave que se oiría), nunca subirlo: se
             midió con otro micro/volumen y en la sesión real del 14-nov (auriculares, voz a −32…−24 dB) dejaba fuera
             las notas suaves por debajo de −29 dB. El ruido sin altura ya lo descarta la claridad del detector. */
          const gate = gateRef.current;
          /* 18-nov: fondo + 7 dB (antes 8): en la sesión real de Babydoll, sobre una nota y a −40…−35 dB solo se leía la
             altura el 28 % de las veces. La claridad del detector sigue descartando el ruido sin altura. */
          const usual = Math.max(-50, floorDb + 7);
          if (level < (gate !== null ? Math.max(floorDb + 4, Math.min(gate, usual)) : usual)) {
            if (refDb !== undefined && refDb > -40 && quietNow()) {
              coupling.push(level < floorDb + 6 ? -90 : level - refDb);
              if (coupling.length > 500) coupling.shift();
            }
            // Callado es cuando mejor se aprende cómo llega la canción al micro (sin tu voz encima).
            if (useCanceller(frame.sampleRate)) canceller.process(frame.samples);
            handler.current({ midi: null, level, refDb });
            return;
          }
          /* A media frecuencia de muestreo (24 kHz): la voz no pasa de ~1 kHz y el detector cuesta ~3,5 veces menos (era
             el 14 % del hilo principal, 50 veces por segundo, compitiendo con el dibujo del karaoke). Medido con el
             micro del portátil: 99 % de lecturas y 98 % correctas (a 48 kHz, 99 % y 99 %). */
          // Con la canción colándose: tu voz sin ella (lo que se lee y se juzga). Sin canción, el micro tal cual.
          const src = useCanceller(frame.sampleRate) ? canceller.process(frame.samples).samples : frame.samples;
          if (halfBuf.length !== src.length >> 1) halfBuf = new Float32Array(src.length >> 1);
          const half = halfBuf;
          for (let k = 0; k < half.length; k++) half[k] = 0.5 * (src[2 * k]! + src[2 * k + 1]!);
          const p = estimatePitch(half, frame.sampleRate / 2);
          // Una voz afinada es muy periódica; el ruido, la respiración o las consonantes, no. Con el sonido muy por encima
          // del ruido de la sala (12 dB) se acepta algo menos periódica (0,65): una voz suave o con aire (sesión real
          // del 14-nov: a −32…−24 dB, muchas lecturas sin altura). En el banco de 4 voces no añade errores.
          // 18-nov: 0,6 / 0,72 (antes 0,65 / 0,75): a −35…−30 dB cantando una nota solo se leía el 54 %. El seguidor de voz
          // (saltos confirmados con varias lecturas) y la mediana quitan las lecturas sueltas que cuelen de más.
          const minClarity = level > floorDb + 12 ? 0.6 : 0.72;
          const midi = p && p.clarity >= minClarity && p.frequency > 75 && p.frequency < 1050 ? 69 + 12 * Math.log2(p.frequency / 440) : null;
          // Solo se aprende de lo que no tiene altura de voz (la música colada, ruido): así tu canto no lo falsea.
          if (midi !== null) lastPitchAt = performance.now();
          if (midi === null && refDb !== undefined && refDb > -40 && quietNow()) {
            coupling.push(level < floorDb + 6 ? -90 : level - refDb);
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
          // Solo lo que queda claramente POR DEBAJO de lo que se cuela (4 dB): una voz que llega tan fuerte como la canción
          // colada (micro lejos, altavoces del portátil) la juzga el filtro de espectro, no se tira por nivel. Con +2 dB
          // se bloqueaban tantas lecturas de la voz como las que pasaban (sesión real del usuario: 99 frente a 127).
          if (midi !== null && cpl !== null && diff !== null && diff < cpl + blockMargin) {
            handler.current({ midi: null, level, refDb, blocked: true });
            return;
          }
          const verdict = midi !== null && ref && !clearlyVoice ? bleed.judge(src, frame.sampleRate, p!.frequency) : null;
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

  /**
   * Prueba de voz (~10 s): silencio, «aaa» sostenida y sirena. `onTick(segundos)` para guiar en pantalla. Abre el
   * micro igual que al cantar (misma interfaz, entrada y procesado): lo que mide es lo que el karaoke oirá.
   */
  const calibrate = useCallback(
    async (onTick: (secs: number) => void): Promise<VoiceProfile | null> => {
      if (inputRef.current) return null;
      setError(null);
      const test = new LiveInput();
      const frames: VoiceTestFrame[] = [];
      let half = new Float32Array(1024);
      try {
        const resolved = await pickWorkingAudioInput(deviceLabel);
        const t0 = performance.now();
        await test.start({
          deviceId: resolved.id,
          channel: resolved.missing ? 'auto' : channel,
          voice: echo,
          frameSize: () => 2048,
          hopMs: 20,
          onFrame: (frame) => {
            const t = (performance.now() - t0) / 1000;
            const src = frame.samples;
            if (half.length !== src.length >> 1) half = new Float32Array(src.length >> 1);
            for (let k = 0; k < half.length; k++) half[k] = 0.5 * (src[2 * k]! + src[2 * k + 1]!);
            const p = frame.peakDb > -70 ? estimatePitch(half, frame.sampleRate / 2) : null;
            const midi = p && p.clarity >= 0.75 && p.frequency > 75 && p.frequency < 1050 ? 69 + 12 * Math.log2(p.frequency / 440) : null;
            frames.push({ t, db: frame.peakDb, midi });
          },
        });
        const t0b = performance.now();
        while (performance.now() - t0b < VOICE_TEST.total * 1000) {
          onTick((performance.now() - t0b) / 1000);
          await new Promise((r) => window.setTimeout(r, 100));
        }
      } catch (e) {
        const kind = e instanceof LiveInputError ? e.kind : 'unknown';
        setError(ERRORS[kind] ?? 'No se pudo abrir el micrófono.');
        return null;
      } finally {
        test.stop();
      }
      const p = analyzeVoiceTest(frames);
      set(PROFILE_KEY, JSON.stringify(p));
      setProfile(p);
      return p;
    },
    [deviceLabel, channel, echo],
  );
  /**
   * Escucha para el tutorial de voz: el micro igual que al cantar (misma interfaz, entrada y procesado), pero sin
   * filtros, con el nivel de la canción si suena. Devuelve cómo pararla.
   */
  const coachListen = useCallback(
    async (onFrame: (f: CoachFrame) => void): Promise<(() => void) | null> => {
      if (inputRef.current) return null;
      setError(null);
      const test = new LiveInput();
      let half = new Float32Array(1024);
      let rctx: AudioContext | null = null;
      try {
        const resolved = await pickWorkingAudioInput(deviceLabel);
        const refStream = refGetter.current?.() ?? null;
        let analyser: AnalyserNode | null = null;
        if (refStream) {
          rctx = new AudioContext();
          analyser = rctx.createAnalyser();
          analyser.fftSize = 2048;
          rctx.createMediaStreamSource(refStream).connect(analyser);
          void rctx.resume().catch(() => {});
        }
        const refBuf = new Float32Array(2048);
        const recent: number[] = [];
        const t0 = performance.now();
        await test.start({
          deviceId: resolved.id,
          channel: resolved.missing ? 'auto' : channel,
          voice: echo,
          frameSize: () => 2048,
          hopMs: 20,
          onFrame: (frame) => {
            let refDb: number | null = null;
            if (analyser) {
              analyser.getFloatTimeDomainData(refBuf);
              let pk = 0;
              for (let i = 0; i < refBuf.length; i++) pk = Math.max(pk, Math.abs(refBuf[i]!));
              recent.push(20 * Math.log10(pk + 1e-9));
              if (recent.length > 4) recent.shift();
              refDb = Math.max(...recent);
            }
            const src = frame.samples;
            if (half.length !== src.length >> 1) half = new Float32Array(src.length >> 1);
            for (let k = 0; k < half.length; k++) half[k] = 0.5 * (src[2 * k]! + src[2 * k + 1]!);
            const p = frame.peakDb > -70 ? estimatePitch(half, frame.sampleRate / 2) : null;
            const midi = p && p.clarity >= 0.75 && p.frequency > 75 && p.frequency < 1050 ? 69 + 12 * Math.log2(p.frequency / 440) : null;
            onFrame({ t: (performance.now() - t0) / 1000, midi, db: frame.peakDb, refDb });
          },
        });
        return () => {
          test.stop();
          void rctx?.close().catch(() => {});
        };
      } catch (e) {
        test.stop();
        void rctx?.close().catch(() => {});
        const kind = e instanceof LiveInputError ? e.kind : 'unknown';
        setError(ERRORS[kind] ?? 'No se pudo abrir el micrófono.');
        return null;
      }
    },
    [deviceLabel, channel, echo],
  );
  /** Guarda un perfil de voz hecho fuera de la prueba rápida (el tutorial). */
  const saveProfile = (p: VoiceProfile) => {
    set(PROFILE_KEY, JSON.stringify(p));
    setProfile(p);
  };
  const forgetProfile = () => {
    try {
      localStorage.removeItem(PROFILE_KEY);
    } catch {
      /* nada */
    }
    setProfile(null);
  };

  useEffect(() => () => inputRef.current?.stop(), []);
  /** Antes de cantar: la interfaz elegida no aparece entre lo conectado. */
  const missingNow = !!deviceLabel && devices.length > 0 && !devices.some((d) => d.label === deviceLabel);
  return { listening, error, start, stop, devices, deviceLabel, setDevice, channel, setChannel, echo, setEcho, fallback: listening ? fallback : missingNow, isListening, using: listening ? using : null, leaky: listening && leaky, profile, calibrate, forgetProfile, coachListen, saveProfile, setRecordLabel };
}