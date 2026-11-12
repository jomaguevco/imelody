/**
 * Micrófonos móviles («Dyli Mic» en Android): el audio de cada móvil llega por la wifi al proceso principal
 * (apps/desktop/phonemic.cjs) y aquí se convierte en un flujo de audio, como si fuera un micrófono más del PC.
 *
 * Cada trozo de audio (PCM 16 bits) se programa en el reloj de audio justo detrás del anterior, con un pequeño
 * colchón (~60 ms) para que los saltos de la wifi no corten la voz; si el retraso acumulado crece, se recorta.
 */
interface PhoneBridge {
  open(): Promise<{ code: string; ips: string[]; port: number; webPort: number | null }>;
  close(): Promise<boolean>;
  status(): Promise<{ code: string; ips: string[]; port: number; webPort: number | null; players: PhonePlayer[] } | null>;
  onPlayers(fn: (players: PhonePlayer[]) => void): () => void;
  onAudio(fn: (player: number, bytes: Uint8Array) => void): () => void;
}
export interface PhonePlayer {
  player: number;
  name: string;
  rate: number;
}
export const phoneBridge = (): PhoneBridge | null =>
  (window as unknown as { imelodyDesktop?: { phonemic?: PhoneBridge } }).imelodyDesktop?.phonemic ?? null;

const CUSHION = 0.06;
const MAX_LAG = 0.25;

class PhoneMics {
  private ctx: AudioContext | null = null;
  private outs = new Map<number, { dest: MediaStreamAudioDestinationNode; next: number }>();
  private rates = new Map<number, number>();
  private off: (() => void) | null = null;
  /** Nivel reciente de cada móvil (0-1), para enseñar que llega voz. */
  levels = new Map<number, number>();

  /** Empieza a recibir (para los medidores de cada móvil, aunque aún no se cante). */
  listen(): void {
    this.ensure();
  }

  private ensure(): AudioContext {
    this.ctx ??= new AudioContext({ latencyHint: 'interactive' });
    void this.ctx.resume();
    if (!this.off) {
      const b = phoneBridge();
      this.off = b?.onAudio((player, bytes) => this.push(player, bytes)) ?? null;
    }
    return this.ctx;
  }

  setRate(player: number, rate: number): void {
    this.rates.set(player, rate);
  }

  /** El flujo de audio de un móvil (se crea la primera vez). */
  stream(player: number): MediaStream {
    const c = this.ensure();
    let o = this.outs.get(player);
    if (!o) {
      o = { dest: c.createMediaStreamDestination(), next: 0 };
      this.outs.set(player, o);
    }
    return o.dest.stream;
  }

  private push(player: number, bytes: Uint8Array): void {
    const c = this.ensure();
    this.stream(player);
    const o = this.outs.get(player)!;
    const n = bytes.length >> 1;
    if (!n) return;
    const rate = this.rates.get(player) ?? 48000;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const buf = c.createBuffer(1, n, rate);
    const d = buf.getChannelData(0);
    let peak = 0;
    for (let i = 0; i < n; i++) {
      const v = view.getInt16(i * 2, true) / 32768;
      d[i] = v;
      peak = Math.max(peak, Math.abs(v));
    }
    this.levels.set(player, Math.max(peak, (this.levels.get(player) ?? 0) * 0.85));
    const now = c.currentTime;
    // Colchón para la wifi; si se acumula retraso (la red se atascó y luego llegó todo junto), se vuelve al mínimo.
    if (o.next < now + 0.005 || o.next > now + MAX_LAG) o.next = now + CUSHION;
    const src = c.createBufferSource();
    src.buffer = buf;
    src.connect(o.dest);
    src.start(o.next);
    o.next += buf.duration;
  }

  reset(): void {
    this.off?.();
    this.off = null;
    this.outs.clear();
    this.levels.clear();
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
  }
}

export const phoneMics = new PhoneMics();
