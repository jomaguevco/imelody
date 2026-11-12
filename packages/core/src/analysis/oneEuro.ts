/**
 * Filtro «One Euro» (Casiez, Roussel y Vogel, CHI 2012): un paso-bajo cuyo corte sube con la velocidad.
 * Con la voz quieta, corte bajo: se quitan el temblor y las lecturas sueltas (la bola no tiembla);
 * cuando de verdad cambias de nota, corte alto: la sigue sin retraso. El vibrato (5-7 Hz) queda como
 * una onda suave en vez de un zigzag.
 *
 *  - `minCutoff` (Hz): cuánto se suaviza en reposo (más bajo, más suave y más lento).
 *  - `beta`: cuánto sube el corte con la velocidad (más alto, menos retraso en los saltos).
 *  - `dCutoff` (Hz): suavizado de la velocidad estimada.
 */
export class OneEuroFilter {
  private x: number | null = null;
  private dx = 0;

  constructor(
    // Afinados con la voz: el temblor del detector (±0,4 semitonos) casi desaparece y un salto de
    // nota de verdad se alcanza en menos de un cuarto de segundo (ver los tests).
    private readonly minCutoff = 0.8,
    private readonly beta = 0.05,
    private readonly dCutoff = 1.0,
  ) {}

  private static alpha(cutoff: number, dt: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  /** Un valor nuevo `v`, `dt` segundos después del anterior. Devuelve el suavizado. */
  filter(v: number, dt: number): number {
    if (this.x === null || !(dt > 0)) {
      this.x = v;
      this.dx = 0;
      return v;
    }
    const d = (v - this.x) / dt;
    this.dx += OneEuroFilter.alpha(this.dCutoff, dt) * (d - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += OneEuroFilter.alpha(cutoff, dt) * (v - this.x);
    return this.x;
  }

  /** Empieza de cero (tras un silencio largo): la siguiente lectura se toma tal cual. */
  reset(): void {
    this.x = null;
    this.dx = 0;
  }

  get value(): number | null {
    return this.x;
  }
}
