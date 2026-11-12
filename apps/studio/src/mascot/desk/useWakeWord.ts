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
import { encodePcm16Wav } from '@imelody/audio';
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

/** Si el texto llama a Dyli, lo que viene después de su nombre (puede ser ''); si no, null. */
export function afterName(text: string): string | null {
  const m = NAME.exec(text);
  if (m) return text.slice(m.index + m[0].length).replace(/^[\s,.!¡?¿:;-]+/, '').trim();
  // Parecido (una letra de diferencia) en las primeras palabras: Whisper a veces escribe «Dilli», «Diley», «Tili»…
  const words = text.split(/[\s,.!¡?¿:;-]+/).filter(Boolean);
  for (let k = 0; k < Math.min(3, words.length); k++) {
    const w = words[k]!.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    if (w.length >= 3 && w.length <= 6 && FORMS.some((f) => edits(w, f) <= 1)) return words.slice(k + 1).join(' ').trim();
  }
  return null;
}

export function useWakeWord(enabled: boolean, paused: boolean, onWake: (rest: string) => void) {
  const [listening, setListening] = useState(false);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const wakeRef = useRef(onWake);
  wakeRef.current = onWake;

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
          const label = localStorage.getItem('imelody.listen.device');
          deviceId = (await navigator.mediaDevices.enumerateDevices()).find((d) => d.kind === 'audioinput' && d.label === label)?.deviceId;
        } catch {
          /* entrada por defecto */
        }
        // Con cancelación de eco: lo que suena por los altavoces (la música, la propia voz de Dyli) no cuenta como tu voz.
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
        const dbg: { frames: number; segs: number; texts: string[]; state: string } = { frames: 0, segs: 0, texts: [], state: ctx.state };
        (window as unknown as { __wakeDbg?: typeof dbg }).__wakeDbg = dbg;
        let floor = 0.003;
        let seg: Float32Array[] | null = null;
        let pre: Float32Array[] = [];
        let loudMs = 0;
        let quietMs = 0;
        let segMs = 0;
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
              const rest = afterName(text ?? '');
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
          // Ruido de fondo: baja rápido, sube despacio.
          floor = rms < floor ? floor * 0.8 + rms * 0.2 : floor * 0.998 + rms * 0.002;
          // Más sensible que antes (×3 y 0,008): se le puede llamar en voz normal, sin gritar.
          const loud = rms > Math.max(0.005, floor * 2.2);
          if (pausedRef.current) {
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
              segMs = seg.length * ms;
              quietMs = 0;
            }
            return;
          }
          seg.push(d);
          segMs += ms;
          quietMs = loud ? 0 : quietMs + ms;
          // Fin del trozo: medio segundo de silencio, o 7 s seguidos hablando.
          if (quietMs > 500 || segMs > 7000) {
            const parts = seg;
            seg = null;
            loudMs = 0;
            if (segMs < 300) return;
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
  }, [enabled]);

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
  bell(1318.5, t0, 0.5, 0.16); // Mi6
  bell(1975.5, t0 + 0.11, 0.7, 0.13); // Si6
  // Un pío corto que sube, la firma de Dyli.
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = 'sine';
  o.frequency.setValueAtTime(2600, t0 + 0.24);
  o.frequency.exponentialRampToValueAtTime(3600, t0 + 0.31);
  g.gain.setValueAtTime(0, t0 + 0.24);
  g.gain.linearRampToValueAtTime(0.06, t0 + 0.255);
  g.gain.exponentialRampToValueAtTime(0.0006, t0 + 0.34);
  o.connect(g).connect(c.destination);
  o.start(t0 + 0.24);
  o.stop(t0 + 0.36);
}
