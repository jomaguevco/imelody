/**
 * Grabadora de la voz del karaoke (opcional, la enciende el usuario: «Guardar mi voz para mejorar la detección»).
 *
 * Guarda un WAV estéreo en Documentos\iMelody\Muestras: izquierda = el micro tal cual (lo que oye el detector),
 * derecha = la canción que sonaba (la referencia). Con eso se puede repetir fuera de la app la sesión entera con el
 * mismo proceso (umbral, claridad de YIN, filtro de canción colada) y ajustar el detector con la voz real, que con la
 * traza de números cada 50 ms no se puede.
 *
 * Los trozos del micro llegan con un temporizador (no exactos): de cada trozo se toman solo las muestras NUEVAS desde
 * el anterior, según el reloj de audio (contextTime), para que la grabación sea continua.
 */
import { desktop } from './desktop';

export const RECORD_VOICE_KEY = 'imelody.sing.recordVoice';
/** Como mucho 10 min (≈110 MB a 48 kHz estéreo de 16 bits). */
const MAX_SECONDS = 600;

export function recordVoiceOn(): boolean {
  try {
    return localStorage.getItem(RECORD_VOICE_KEY) === '1';
  } catch {
    return false;
  }
}

export class VoiceRecorder {
  private chunks: Int16Array[] = [];
  private samples = 0;
  private lastCtx: number | null = null;
  private rate = 0;
  readonly started = new Date();

  /** Un trozo del micro (ventana deslizante) y la de la canción, si suena a la misma frecuencia. */
  push(mic: Float32Array, ref: Float32Array | null, sampleRate: number, contextTime: number): void {
    if (this.rate && sampleRate !== this.rate) return;
    this.rate = sampleRate;
    if (this.samples >= MAX_SECONDS * sampleRate) return;
    let n = this.lastCtx === null ? Math.round(0.02 * sampleRate) : Math.round((contextTime - this.lastCtx) * sampleRate);
    this.lastCtx = contextTime;
    if (n <= 0) return;
    n = Math.min(n, mic.length);
    const out = new Int16Array(n * 2);
    const m0 = mic.length - n;
    const r0 = ref ? ref.length - n : 0;
    for (let i = 0; i < n; i++) {
      out[2 * i] = Math.max(-32768, Math.min(32767, Math.round(mic[m0 + i]! * 32767)));
      out[2 * i + 1] = ref && r0 + i >= 0 ? Math.max(-32768, Math.min(32767, Math.round(ref[r0 + i]! * 32767))) : 0;
    }
    this.chunks.push(out);
    this.samples += n;
  }

  get seconds(): number {
    return this.rate ? this.samples / this.rate : 0;
  }

  /** Guarda el WAV (si hay al menos 5 s). Devuelve la ruta o null. */
  async save(label: string): Promise<string | null> {
    if (this.seconds < 5) return null;
    const bridge = desktop();
    if (!bridge) return null;
    const dataBytes = this.samples * 4;
    const bytes = new Uint8Array(44 + dataBytes);
    const v = new DataView(bytes.buffer);
    const str = (o: number, s: string) => {
      for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
    };
    str(0, 'RIFF');
    v.setUint32(4, 36 + dataBytes, true);
    str(8, 'WAVE');
    str(12, 'fmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 2, true);
    v.setUint32(24, this.rate, true);
    v.setUint32(28, this.rate * 4, true);
    v.setUint16(32, 4, true);
    v.setUint16(34, 16, true);
    str(36, 'data');
    v.setUint32(40, dataBytes, true);
    let o = 44;
    for (const c of this.chunks) {
      bytes.set(new Uint8Array(c.buffer, c.byteOffset, c.byteLength), o);
      o += c.byteLength;
    }
    this.chunks = [];
    const d = this.started;
    const p2 = (x: number) => String(x).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}.${p2(d.getMinutes())}.${p2(d.getSeconds())}`;
    try {
      const r = await bridge.saveRecording(bytes, `Karaoke voz - ${label} - ${stamp}`);
      return r.ok ? r.path ?? null : null;
    } catch {
      return null;
    }
  }
}
