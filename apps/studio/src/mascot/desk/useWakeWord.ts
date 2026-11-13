/**
 * «¡Dyli!»: el micro queda atento y, cuando dices su nombre (como suene: «Dyli», «Dili», «Daily», «Hey Dyli»…,
 * en español o en inglés), Dyli se despierta con su sonido. Si en la misma frase ya va la pregunta («Dyli, pon el
 * metrónomo a 90»), la responde directamente.
 *
 * Todo en tu PC: aquí solo se detecta cuándo hablas (por el volumen, sin coste) y esos trozos cortos de voz los
 * pasa a texto Whisper en el proceso principal. Nada sale a internet hasta que dices su nombre. Se pausa mientras
 * Dyli escucha, piensa o habla, y mientras usa el micro para otra cosa (afinar, grabar una idea).
 */
import { useEffect, useRef, useState } from 'react';
import { encodePcm16Wav, pickWorkingAudioInput } from '@imelody/audio';
import { estimatePitch } from '@imelody/core';
import { karaokeSinging } from '../karaokeSignal';
import { OwnVoiceTrack, isHallucination, pcReference } from './ownVoice';
import { useDeviceChanges } from '../../useDeviceChanges';
import { assistantBridge } from './useAssistant';

const KEY = 'imelody.dyli.wake';

/** Su nombre tal como lo escribe Whisper (español e inglés). */
const NAME = /\b(?:hey\s+|oye\s+|ey\s+)?(dyli|dily|dili|dilly|dilli|daily|deli|dely|dylie|dyly|dilí|dylí|delhi|deily|dailie|diley|dali|dally|dyl)\b[\s,.!¡?¿:;-]*/i;

export function wakeEnabledStored(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
}
export function storeWakeEnabled(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? 'on' : 'off');
  } catch {
    /* solo esta sesión */
  }
}

/** Distancia de edición (letras que cambiar, añadir o quitar). */
function edits(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length]![b.length]!;
}
const FORMS = ['dyli', 'dili', 'daily', 'deli', 'dilly', 'dylie'];

/** Saludos con los que se llama a Dyli: «Hola, Dyli», «Hey Dyli», «Oye Dyli» (solo su nombre ya no basta). */
const GREET = ['hola', 'ola', 'hey', 'hei', 'oye', 'ey', 'hello'];

/**
 * Si el texto llama a Dyli («Hola, Dyli…»), lo que viene después de su nombre (puede ser ''); si no, null.
 * Hace falta el saludo delante: con solo «Dyli» se despertaba sin que le llamaras (el usuario lo pidió así).
 */
export function afterName(text: string): string | null {
  const words = text.split(/[\s,.!¡?¿:;-]+/).filter(Boolean);
  const norm = (w: string) => w.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  for (let k = 1; k < Math.min(4, words.length); k++) {
    const g = norm(words[k - 1]!);
    const w = norm(words[k]!);
    // Su nombre exacto (o como lo escribe Whisper) o a una letra de diferencia («Dilli», «Diley»…).
    const isName = NAME.test(w) || (w.length >= 3 && w.length <= 6 && FORMS.some((f) => edits(w, f) <= 1));
    if (GREET.includes(g) && isName) return words.slice(k + 1).join(' ').trim();
  }
  return null;
}

export function useWakeWord(enabled: boolean, paused: boolean, onWake: (rest: string) => void) {
  const [listening, setListening] = useState(false);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const wakeRef = useRef(onWake);
  wakeRef.current = onWake;
  const deviceGen = useDeviceChanges();

  useEffect(() => {
    const b = assistantBridge();
    if (!enabled || !b) return undefined;
    let stopped = false;
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    void (async () => {
      try {
        let deviceId: string | undefined;
        try {
          // Sin la interfaz conectada, el micro predeterminado; al enchufarla o quitarla se vuelve a abrir (deviceGen).
          deviceId = (await pickWorkingAudioInput(localStorage.getItem('imelody.listen.device'))).id;
        } catch {
          /* entrada por defecto */
        }
        if (stopped) return;
        // Con cancelación de eco: lo que suena por los altavoces (la música, la propia voz de Dyli) no cuenta como tu voz.
        // Lo que suena en el PC: la voz de un vídeo no cuenta como alguien hablando (y no gasta Whisper).
        const pc = await pcReference();
        const own = new OwnVoiceTrack();
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { deviceId: deviceId ? { exact: deviceId } : undefined, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        if (stopped) {
          for (const t of stream.getTracks()) t.stop();
          return;
        }
        ctx = new AudioContext();
        const sr = ctx.sampleRate;
        const src = ctx.createMediaStreamSource(stream);
        const proc = ctx.createScriptProcessor(2048, 1, 1);
        src.connect(proc);
        const mute = ctx.createGain();
        mute.gain.value = 0;
        proc.connect(mute).connect(ctx.destination);
        await b.warmEar();
        void ctx.resume();
        setListening(true);
        // Para las pruebas: qué ha oído el oído de Dyli.
        const dbg: { frames: number; segs: number; skipped?: number; pcFrames?: number; mineFrames?: number; texts: string[]; state: string } = { frames: 0, segs: 0, texts: [], state: ctx.state };
        (window as unknown as { __wakeDbg?: typeof dbg }).__wakeDbg = dbg;
        let floor = 0.003;
        let seg: Float32Array[] | null = null;
        let pre: Float32Array[] = [];
        let loudMs = 0;
        let quietMs = 0;
        let segMs = 0;
        /* ¿Es voz? Lo que tiene altura (vibra periódico) en el registro del habla. Con el micro del portátil (fondo
           alto) cualquier ruido abría un trozo y Whisper pasaba el día transcribiendo ruido («Gracias», «Thank you»…):
           40-110 % de un núcleo sin parar, quitándoselo al karaoke. Solo se transcribe si hay voz de verdad. */
        let voicedChunks = 0;
        let chunks = 0;
        let half = new Float32Array(1024);
        const isVoiced = (d: Float32Array): boolean => {
          if (half.length !== d.length >> 1) half = new Float32Array(d.length >> 1);
          for (let k = 0; k < half.length; k++) half[k] = 0.5 * (d[2 * k]! + d[2 * k + 1]!);
          const p = estimatePitch(half, sr / 2);
          return !!p && p.clarity >= 0.8 && p.frequency > 70 && p.frequency < 500;
        };
        let busy = false;
        /** Lo que dijiste mientras Whisper revisaba otro trozo: no se tira, se revisa después (el más reciente). */
        let queued: Float32Array | null = null;
        const check = (all: Float32Array) => {
          if (busy) {
            queued = all;
            return;
          }
          busy = true;
          dbg.segs++;
          void b
            .transcribe(encodePcm16Wav([all], sr))
            .then((text) => {
              dbg.texts.push(text ?? '');
              if (dbg.texts.length > 20) dbg.texts.shift();
              const rest = isHallucination(text ?? '') ? null : afterName(text ?? '');
              if (rest !== null && !pausedRef.current) {
                queued = null;
                wakeRef.current(rest);
              }
            })
            .catch(() => {})
            .finally(() => {
              busy = false;
              const next = queued;
              queued = null;
              if (next && !pausedRef.current) check(next);
            });
        };
        proc.onaudioprocess = (e) => {
          dbg.frames++;
          const d = new Float32Array(e.inputBuffer.getChannelData(0));
          const ms = (d.length / sr) * 1000;
          let sum = 0;
          for (let i = 0; i < d.length; i++) sum += d[i]! * d[i]!;
          const rms = Math.sqrt(sum / d.length);
          // Cada trozo: ¿es tu voz o lo que suena en el PC? (y de paso aprende cuánto se cuela; así, cuando le hablas,
          // ya está calibrado).
          const mine = own.judge(20 * Math.log10(rms + 1e-9), pc ? pc.db() : -120);
          if (pc && pc.db() > -55) {
            dbg.pcFrames = (dbg.pcFrames ?? 0) + 1;
            if (mine) dbg.mineFrames = (dbg.mineFrames ?? 0) + 1;
          }
          // Ruido de fondo: baja rápido, sube despacio.
          floor = rms < floor ? floor * 0.8 + rms * 0.2 : floor * 0.998 + rms * 0.002;
          // Más sensible que antes (×3 y 0,008): se le puede llamar en voz normal, sin gritar.
          const loud = rms > Math.max(0.005, floor * 2.2);
          if (pausedRef.current || karaokeSinging()) {
            seg = null;
            pre = [];
            queued = null;
            return;
          }
          // 0,4 s antes de que empieces a hablar, para no cortar la «D» de Dyli.
          pre.push(d);
          while (pre.length > Math.ceil(400 / ms)) pre.shift();
          if (!seg) {
            loudMs = loud ? loudMs + ms : 0;
            if (loudMs >= 60) {
              seg = [...pre];
              voicedChunks = 0;
              chunks = 0;
              segMs = seg.length * ms;
              quietMs = 0;
            }
            return;
          }
          seg.push(d);
          segMs += ms;
          if (loud) {
            chunks++;
            // Tu voz (con altura de voz y por encima de lo que se cuela del PC), no la de un vídeo.
            if (mine && isVoiced(d)) voicedChunks++;
          }
          quietMs = loud ? 0 : quietMs + ms;
          // Fin del trozo: medio segundo de silencio, o 7 s seguidos hablando.
          if (quietMs > 500 || segMs > 7000) {
            const parts = seg;
            seg = null;
            loudMs = 0;
            if (segMs < 300) return;
            // Sin voz (ruido, un golpe, la música): no se gasta Whisper.
            if (voicedChunks < 3 || voicedChunks < chunks * 0.25) {
              dbg.skipped = (dbg.skipped ?? 0) + 1;
              return;
            }
            const all = new Float32Array(parts.reduce((n, x) => n + x.length, 0));
            let o = 0;
            for (const x of parts) {
              all.set(x, o);
              o += x.length;
            }
            check(all);
          }
        };
      } catch {
        setListening(false);
      }
    })();
    return () => {
      stopped = true;
      setListening(false);
      for (const t of stream?.getTracks() ?? []) t.stop();
      void ctx?.close().catch(() => {});
    };
  }, [enabled, deviceGen]);

  return { listening };
}

/** El sonido de «te escucho» (como el de Siri, pero de Dyli): dos notas de campanita que suben y un pío. */
let chimeCtx: AudioContext | null = null;
export function wakeChime(): void {
  chimeCtx ??= new AudioContext();
  const c = chimeCtx;
  void c.resume();
  const t0 = c.currentTime + 0.02;
  const bell = (f: number, at: number, dur: number, vol: number) => {
    const g = c.createGain();
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(vol, at + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0006, at + dur);
    g.connect(c.destination);
    for (const [m, a] of [[1, 1], [2.01, 0.18], [3.02, 0.06]] as [number, number][]) {
      const o = c.createOscillator();
      o.type = 'sine';
      o.frequency.value = f * m;
      const og = c.createGain();
      og.gain.value = a;
      o.connect(og).connect(g);
      o.start(at);
      o.stop(at + dur + 0.05);
    }
  };
  // «Te escucho»: tres campanitas que suben (Sol-Do-Mi, un acorde mayor abierto) y quedan sonando juntas.
  bell(783.99, t0, 0.9, 0.12); // Sol5
  bell(1046.5, t0 + 0.08, 0.9, 0.12); // Do6
  bell(1318.5, t0 + 0.16, 1.1, 0.14); // Mi6
  // Un pío corto que canta la nota de arriba (Sol7), la firma de Dyli.
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = 'sine';
  o.frequency.setValueAtTime(2350, t0 + 0.26);
  o.frequency.exponentialRampToValueAtTime(3136, t0 + 0.31);
  g.gain.setValueAtTime(0, t0 + 0.26);
  g.gain.linearRampToValueAtTime(0.05, t0 + 0.275);
  g.gain.exponentialRampToValueAtTime(0.0006, t0 + 0.37);
  o.connect(g).connect(c.destination);
  o.start(t0 + 0.26);
  o.stop(t0 + 0.39);
}
