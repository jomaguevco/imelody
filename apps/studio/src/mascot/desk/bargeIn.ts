/**
 * Interrumpir a Dyli con la voz: mientras piensa o habla en una conversación, el micro escucha y, si oye TU voz
 * (no cualquier ruido) durante ~0,7 s, Dyli se calla y te escucha. Lo que dijiste desde antes de que se callara
 * no se pierde: se guarda un poco de audio previo y se sigue grabando hasta que terminas.
 *
 * «Tu voz» = sonido con tono de voz humana (periódico, 80-500 Hz, detector YIN), por encima del ruido de fondo y
 * más fuerte que el eco de la propia voz de Dyli (con cancelación de eco del sistema activada).
 */
import { estimatePitch } from '@imelody/core';
import { encodePcm16Wav, pickWorkingAudioInput } from '@imelody/audio';
import { mascot } from '../store';
import { OwnVoiceTrack, pcReference, rmsDb } from './ownVoice';

export interface BargeIn {
  /** ¿Te oyó y cortó a Dyli? */
  readonly triggered: boolean;
  /** Tu nueva petición (WAV) cuando terminas de hablar; null si no interrumpiste. */
  result: Promise<Uint8Array | null>;
  /** Deja de escuchar (si no interrumpiste). */
  stop(): void;
}

export function startBargeIn(onTrigger: () => void): BargeIn {
  let triggered = false;
  let stopped = false;
  let resolveResult: (v: Uint8Array | null) => void = () => {};
  const result = new Promise<Uint8Array | null>((r) => (resolveResult = r));
  let stream: MediaStream | null = null;
  let ctx: AudioContext | null = null;
  const close = () => {
    for (const t of stream?.getTracks() ?? []) t.stop();
    void ctx?.close().catch(() => {});
  };
  const handle: BargeIn = {
    get triggered() {
      return triggered;
    },
    result,
    stop() {
      if (stopped) return;
      stopped = true;
      if (!triggered) {
        close();
        resolveResult(null);
      }
    },
  };
  void (async () => {
    try {
      let deviceId: string | undefined;
      try {
        const label = localStorage.getItem('imelody.listen.device');
        deviceId = (await pickWorkingAudioInput(label)).id;
      } catch {
        /* entrada por defecto */
      }
      // Lo que suena en el PC (incluida la voz de Dyli): una voz de vídeo no le interrumpe (ver ownVoice.ts).
      const pc = await pcReference();
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { deviceId: deviceId ? { exact: deviceId } : undefined, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (stopped) {
        close();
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
      const own = new OwnVoiceTrack();
      let floor = 0.004;
      const pre: Float32Array[] = [];
      const rec: Float32Array[] = [];
      const recent: { ms: number; voiced: boolean }[] = [];
      let quietMs = 0;
      let totalMs = 0;
      proc.onaudioprocess = (e) => {
        if (stopped && !triggered) return;
        const d = new Float32Array(e.inputBuffer.getChannelData(0));
        const ms = (d.length / sr) * 1000;
        let sum = 0;
        for (let i = 0; i < d.length; i++) sum += d[i]! * d[i]!;
        const rms = Math.sqrt(sum / d.length);
        floor = rms < floor ? floor * 0.8 + rms * 0.2 : floor * 0.998 + rms * 0.002;
        // Lo que se cuela de la propia voz de Dyli (aproximado por su volumen al hablar).
        const echo = (mascot.speaking / 5) * 0.8;
        const loud = rms > Math.max(0.01, floor * 3, echo);
        if (!triggered) {
          pre.push(d);
          while (pre.length > Math.ceil(1500 / ms)) pre.shift();
          const mine = own.judge(rmsDb(d), pc ? pc.db() : -120);
          let voiced = false;
          if (loud && mine) {
            const p = estimatePitch(d, sr);
            voiced = !!p && p.clarity >= 0.8 && p.frequency > 80 && p.frequency < 500;
          }
          recent.push({ ms, voiced });
          let span = 0;
          let voicedMs = 0;
          for (let i = recent.length - 1; i >= 0 && span < 1000; i--) {
            span += recent[i]!.ms;
            if (recent[i]!.voiced) voicedMs += recent[i]!.ms;
          }
          while (recent.length > 60) recent.shift();
          if (voicedMs >= 700) {
            triggered = true;
            rec.push(...pre);
            onTrigger();
          }
          return;
        }
        rec.push(d);
        totalMs += ms;
        quietMs = loud ? 0 : quietMs + ms;
        if (quietMs > 700 || totalMs > 15000) {
          proc.onaudioprocess = null;
          const all = new Float32Array(rec.reduce((n, x) => n + x.length, 0));
          let o = 0;
          for (const x of rec) {
            all.set(x, o);
            o += x.length;
          }
          close();
          resolveResult(encodePcm16Wav([all], sr));
        }
      };
    } catch {
      resolveResult(null);
    }
  })();
  return handle;
}
