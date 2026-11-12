/**
 * La voz de Dyli en streaming: ElevenLabs manda el MP3 a trozos (por el proceso principal) y aquí se reproduce
 * con MediaSource en cuanto llega el primero, sin esperar al archivo completo (antes eran ~1,9 s de espera por
 * frase). El pico se mueve con el volumen real de la voz.
 */
import { mascot } from '../store';

interface Bridge {
  speakStream(reqId: number, text: string): Promise<boolean>;
  onAudio(fn: (id: number, bytes: Uint8Array | null) => void): () => void;
}

let seq = 0;
const streams = new Map<number, SpeechStream>();
let subscribed = false;
let ctx: AudioContext | null = null;

/** Una frase pedida a ElevenLabs: guarda los trozos según llegan. */
export class SpeechStream {
  readonly id = ++seq;
  chunks: Uint8Array[] = [];
  ended = false;
  onData: (() => void) | null = null;

  constructor(bridge: Bridge, text: string) {
    if (!subscribed) {
      subscribed = true;
      bridge.onAudio((id, bytes) => {
        const s = streams.get(id);
        if (!s) return;
        if (bytes) s.chunks.push(bytes);
        else {
          s.ended = true;
          streams.delete(id);
        }
        s.onData?.();
      });
    }
    streams.set(this.id, this);
    void bridge.speakStream(this.id, text).then((ok) => {
      if (!ok && !this.ended) {
        this.ended = true;
        streams.delete(this.id);
        this.onData?.();
      }
    });
  }
}

/** Reproduce una frase según llega. Termina al acabar de sonar (o si `stopped()` pasa a ser cierto). */
export function playStream(s: SpeechStream, stopped: () => boolean): Promise<void> {
  return new Promise<void>((resolve) => {
    const ms = new MediaSource();
    const audio = new Audio();
    audio.src = URL.createObjectURL(ms);
    ctx ??= new AudioContext();
    const c = ctx;
    void c.resume();
    let sb: SourceBuffer | null = null;
    let next = 0;
    let started = false;
    let raf = 0;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      cancelAnimationFrame(raf);
      window.clearInterval(poll);
      mascot.speaking = 0;
      try {
        audio.pause();
      } catch {
        /* nada */
      }
      URL.revokeObjectURL(audio.src);
      s.onData = null;
      resolve();
    };
    const pump = () => {
      if (!sb || sb.updating || ms.readyState !== 'open') return;
      if (next < s.chunks.length) {
        try {
          sb.appendBuffer(s.chunks[next++]!.slice().buffer);
        } catch {
          finish();
        }
        if (!started) {
          started = true;
          void audio.play().catch(() => finish());
        }
      } else if (s.ended) {
        if (!s.chunks.length) finish();
        else
          try {
            ms.endOfStream();
          } catch {
            /* ya cerrado */
          }
      }
    };
    ms.addEventListener('sourceopen', () => {
      sb = ms.addSourceBuffer('audio/mpeg');
      sb.addEventListener('updateend', pump);
      s.onData = pump;
      pump();
    });
    // El pico, con el volumen de la voz.
    const src = c.createMediaElementSource(audio);
    const an = c.createAnalyser();
    an.fftSize = 1024;
    src.connect(an);
    an.connect(c.destination);
    const data = new Float32Array(an.fftSize);
    const level = () => {
      an.getFloatTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) sum += data[i]! * data[i]!;
      mascot.speaking = mascot.speaking * 0.5 + Math.min(1, Math.sqrt(sum / data.length) * 5) * 0.5;
      raf = requestAnimationFrame(level);
    };
    raf = requestAnimationFrame(level);
    audio.addEventListener('ended', finish);
    audio.addEventListener('error', finish);
    const poll = window.setInterval(() => stopped() && finish(), 100);
  });
}
