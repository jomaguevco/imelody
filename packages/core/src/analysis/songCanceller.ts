/**
 * Quitar la canción del sonido del PC para quedarse con la voz de quien canta por Discord.
 *
 * Lo que se captura del PC es la suma de todo lo que suena: la canción que pone la propia app y
 * la voz del amigo que llega por Discord. La canción se conoce exactamente (es lo que la app
 * reproduce), así que basta con saber con qué retraso y a qué volumen llega a la captura y
 * restarla. Por ser un camino digital (sin sala ni altavoces) es casi solo un retraso y una ganancia:
 *  - el retraso se mide cada segundo por correlación cruzada (en 8 kHz, hasta 250 ms);
 *  - la ganancia, por mínimos cuadrados con ese retraso;
 *  - lo que queda (captura − ganancia × canción retrasada) es la voz del amigo.
 * Si la app no suena (canción en pausa), no se resta nada.
 */
export class SongCanceller {
  private readonly rate: number;
  private readonly down: number;
  /** Historia de la referencia (la canción) a ritmo completo, para restarla con retraso. */
  private readonly refHist: Float32Array;
  private refPos = 0;
  /** Ventanas a 8 kHz para medir el retraso. */
  private readonly winLen: number;
  private readonly capWin: Float32Array;
  private readonly refWin: Float32Array;
  private winPos = 0;
  private downAccC = 0;
  private downAccR = 0;
  private downN = 0;
  /** Retraso (muestras a ritmo completo) y ganancia de la canción en la captura. */
  delay = 0;
  gain = 0;
  /** Qué tan bien explica la canción la captura (0-1): con poca confianza no se resta. */
  confidence = 0;

  constructor(sampleRate: number, maxDelaySeconds = 0.25) {
    this.rate = sampleRate;
    // 4 kHz y ventanas de medio segundo: la correlación cuesta ~2 M operaciones (antes ~16 M de golpe
    // cada segundo, un tirón que se notaba en la fluidez del karaoke).
    this.down = Math.max(1, Math.round(sampleRate / 4000));
    this.refHist = new Float32Array(Math.ceil(sampleRate * (maxDelaySeconds + 0.1)) + 4096);
    this.winLen = Math.round((sampleRate / this.down) * 0.5);
    this.capWin = new Float32Array(this.winLen);
    this.refWin = new Float32Array(this.winLen);
    this.maxLag = Math.round((sampleRate / this.down) * maxDelaySeconds);
  }
  private readonly maxLag: number;

  /** Procesa un bloque (captura y canción, mismo tamaño y reloj). Devuelve la captura sin la canción. */
  process(capture: Float32Array, reference: Float32Array): Float32Array {
    const out = new Float32Array(capture.length);
    const H = this.refHist.length;
    for (let i = 0; i < capture.length; i++) {
      const r = reference[i] ?? 0;
      this.refHist[this.refPos] = r;
      const delayed = this.refHist[(this.refPos - this.delay + H * 4) % H]!;
      this.refPos = (this.refPos + 1) % H;
      const c = capture[i]!;
      out[i] = this.confidence > 0.3 ? c - this.gain * delayed : c;
      // Ventanas a 8 kHz (media de cada grupo de muestras) para medir el retraso.
      this.downAccC += c;
      this.downAccR += r;
      if (++this.downN === this.down) {
        this.capWin[this.winPos] = this.downAccC / this.down;
        this.refWin[this.winPos] = this.downAccR / this.down;
        this.downAccC = this.downAccR = 0;
        this.downN = 0;
        if (++this.winPos === this.winLen) {
          this.winPos = 0;
          this.estimate();
        }
      }
    }
    return out;
  }

  /** Retraso por correlación cruzada normalizada y ganancia por mínimos cuadrados. */
  private estimate(): void {
    const n = this.winLen;
    let refEnergy = 0;
    for (let i = 0; i < n; i++) refEnergy += this.refWin[i]! * this.refWin[i]!;
    if (refEnergy < 1e-6) {
      // La canción no suena: nada que restar.
      this.confidence = 0;
      return;
    }
    let capEnergy = 0;
    for (let i = 0; i < n; i++) capEnergy += this.capWin[i]! * this.capWin[i]!;
    let bestLag = 0;
    let best = -Infinity;
    for (let lag = 0; lag <= this.maxLag; lag++) {
      let s = 0;
      let e = 0;
      for (let i = lag; i < n; i++) {
        const r = this.refWin[i - lag]!;
        s += this.capWin[i]! * r;
        e += r * r;
      }
      const score = e > 0 ? s / Math.sqrt(e) : 0;
      if (score > best) {
        best = score;
        bestLag = lag;
      }
    }
    let s = 0;
    let e = 0;
    for (let i = bestLag; i < n; i++) {
      const r = this.refWin[i - bestLag]!;
      s += this.capWin[i]! * r;
      e += r * r;
    }
    const g = e > 0 ? s / e : 0;
    // Confianza: correlación normalizada (cuánto de la captura es la canción).
    const conf = capEnergy > 0 && e > 0 ? s / Math.sqrt(capEnergy * e) : 0;
    // Se cambia poco a poco para no dar saltos si una ventana sale rara.
    const newDelay = bestLag * this.down;
    if (this.confidence < 0.3 || Math.abs(newDelay - this.delay) > this.down * 2) this.delay = newDelay;
    this.gain = this.confidence < 0.3 ? g : this.gain * 0.7 + g * 0.3;
    this.confidence = Math.max(0, Math.min(1, conf));
  }
}
