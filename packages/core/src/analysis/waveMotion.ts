/**
 * Movimiento «en onda» para la bola del karaoke: dos muelles críticamente amortiguados en serie.
 *
 * Un solo muelle hacia una altura que cambia a saltos (lecturas cada 20 ms) da una posición continua,
 * pero la aceleración salta en cada lectura: en la estela se ven esquinas y pequeños tirones. Con dos
 * etapas, la segunda sigue a la primera, que ya es suave: posición, velocidad y aceleración son continuas
 * (la curva es una onda), nunca se pasa de la nota (amortiguamiento crítico: sin rebote) y la velocidad
 * tiene un tope (nada de latigazos aunque llegue una lectura muy lejos).
 *
 * Se integra en pasos de ≤ 4 ms: con fotogramas lentos el método explícito no se vuelve inestable.
 */
export class WaveMotion {
  /** Posición dibujada (MIDI con decimales) o null si aún no hay. */
  y: number | null = null;
  /** Velocidad (semitonos/s). */
  v = 0;
  /** Primera etapa (suave, invisible). */
  u = 0;
  private uv = 0;

  constructor(
    /** Rigidez de cada etapa (1/s): con 34 y 34, un salto de nota llega al 90 % en ~0,15 s. */
    private readonly w1 = 34,
    private readonly w2 = 34,
    /** Velocidad máxima (semitonos/s): un salto de una octava tarda al menos ~0,25 s. */
    private readonly vmax = 48,
    /**
     * Tope de velocidad SUAVE (tanh) en vez de cortar en seco: al llegar al tope cortando, la velocidad dejaba de
     * crecer de golpe y la estela hacía una esquina (lo que el usuario veía como «cambios bruscos en la cabeza»).
     */
    private readonly softCap = false,
  ) {}

  /** Coloca la bola sin movimiento (al aparecer). */
  place(y: number): void {
    this.y = y;
    this.u = y;
    this.v = 0;
    this.uv = 0;
  }

  /**
   * Avanza `dt` segundos hacia `target`. Devuelve la posición. `firm` (≥ 1) endurece los muelles (p. ej. al
   * acertar, para llegar antes a la barra): sigue siendo una onda, solo más rápida.
   */
  step(target: number, dt: number, firm = 1): number {
    if (this.y === null) {
      this.place(target);
      return target;
    }
    const w1 = this.w1 * firm;
    const w2 = this.w2 * firm;
    const n = Math.max(1, Math.ceil((dt * firm) / 0.004));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.uv += (w1 * w1 * (target - this.u) - 2 * w1 * this.uv) * h;
      this.u += this.uv * h;
      this.v += (w2 * w2 * (this.u - this.y!) - 2 * w2 * this.v) * h;
      const vmax = this.vmax * firm;
      if (this.softCap) this.v = vmax * Math.tanh(this.v / vmax);
      else if (this.v > vmax) this.v = vmax;
      else if (this.v < -vmax) this.v = -vmax;
      this.y! += this.v * h;
    }
    return this.y!;
  }
}
