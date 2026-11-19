/**
 * El líquido de DENTRO de Dyli (18-nov: «que cuando reaccione funcione como si mueves un globo de nieve por dentro,
 * como si contuviera líquido; una masa futurista 3D líquida»). Un globo de nieve de verdad, simplificado:
 *
 *  - Chapoteo (sloshing): el líquido de un recipiente que acelera se queda atrás y luego oscila como un péndulo
 *    amortiguado (primer modo de chapoteo, s'' = −ω0²·s − 2ζω0·s' − a). La superficie de densidad se inclina con él.
 *  - Remolino (vorticidad): un empujón tangencial (girar, mareo, alegría) pone el líquido a girar como un sólido
 *    (u = Ω × r) y la viscosidad lo frena despacio («spin-down»: decae como exp(−t/τ), τ ≈ R²/ν; aquí ~2,5 s).
 *  - Turbulencia: energía que hierve (enfado, golpes de bajo) y decae rápido; el campo es «curl noise» (rotacional de
 *    una función de corriente ψ): no tiene divergencia, así que las partículas giran en remolinos sin amontonarse,
 *    como en un fluido incompresible de verdad.
 *  - Purpurina: partículas con arrastre de Stokes hacia la velocidad del fluido (tiempo de relajación τp) y velocidad
 *    de sedimentación propia (las pesadas caen despacio, alguna burbuja sube). Al agitarlo se arremolinan y luego se
 *    posan: lo que hace un globo de nieve.
 *
 * Unidades: radios del orbe, y hacia arriba. El renderizador recibe las partículas ya empaquetadas.
 */
export const LIQUID_PARTS = 36;

interface Part { x: number; y: number; vx: number; vy: number; z: number; size: number; settle: number; tw: number }

export interface LiquidStir {
  /** Aceleración del recipiente (radios/s², y arriba): ventana que se mueve, saltos del cuerpo. */
  ax: number;
  ay: number;
}

const R_IN = 0.8; // radio del recipiente para la purpurina (el cristal tiene grosor)

export class GlobeLiquid {
  readonly parts: Part[] = [];
  /** Velocidad angular del remolino (rad/s) y ángulo acumulado (para girar las corrientes de luz). */
  omega = 0;
  theta = 0;
  /** Chapoteo: desplazamiento del líquido respecto al recipiente (radios) y su velocidad. */
  sx = 0;
  sy = 0;
  svx = 0;
  svy = 0;
  /** Energía de turbulencia 0-~1.5. */
  turb = 0;
  /** Cuánto pesan las partículas ahora (1 normal; >1 caen antes: tristeza; <1 flotan: alegría). */
  weight = 1;
  /** Fase propia del ruido. */
  private t = 0;
  /** Para el sombreador: x, y, estela x, estela y (radios) · tamaño, brillo, profundidad, chispa. */
  readonly packA = new Float32Array(LIQUID_PARTS * 4);
  readonly packB = new Float32Array(LIQUID_PARTS * 4);

  constructor() {
    // Empiezan posadas abajo, como un globo de nieve que nadie ha tocado (con alguna aún flotando).
    for (let i = 0; i < LIQUID_PARTS; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.4;
      const r = R_IN * (0.35 + 0.6 * Math.random());
      const bubble = i % 9 === 0;
      this.parts.push({
        x: Math.cos(a) * r, y: Math.sin(a) * r, vx: 0, vy: 0,
        z: Math.random() * 2 - 1,
        size: bubble ? 0.03 + Math.random() * 0.02 : 0.016 + Math.random() * 0.022,
        // m/s de caída en el reposo: purpurina pesada, ligera, y burbujas (negativo = suben)
        settle: bubble ? -0.05 : 0.035 + Math.random() * 0.07,
        tw: Math.random() * 6.28,
      });
    }
  }

  /** Un empujón de remolino (rad/s) — mareo, celebrar, pensar. */
  spin(dOmega: number): void {
    this.omega += dOmega;
  }
  /** Agitar: turbulencia + un salto de toda la purpurina (golpe de bajo, sorpresa, enfado). */
  shake(energy: number, up = 0): void {
    this.turb = Math.min(1.6, this.turb + energy);
    if (up) for (const p of this.parts) { p.vy += up * (0.6 + 0.8 * Math.random()); p.vx += (Math.random() - 0.5) * up; }
  }
  /** Estallido desde el centro (sorpresa, latido). */
  burst(strength: number): void {
    for (const p of this.parts) {
      const r = Math.hypot(p.x, p.y) || 1;
      p.vx += (p.x / r) * strength * (0.5 + Math.random());
      p.vy += (p.y / r) * strength * (0.5 + Math.random());
    }
  }

  /** Función de corriente ψ (suma de pocos modos que viajan): el campo u = (∂ψ/∂y, −∂ψ/∂x) no tiene divergencia. */
  private curl(x: number, y: number): [number, number] {
    const t = this.t;
    // ψ = Σ a·sin(kx·x + ky·y + w·t); derivadas analíticas.
    let ux = 0, uy = 0;
    const m = (a: number, kx: number, ky: number, w: number, ph: number) => {
      const c = a * Math.cos(kx * x + ky * y + w * t + ph);
      ux += c * ky; // ∂ψ/∂y
      uy -= c * kx; // −∂ψ/∂x
    };
    m(0.22, 2.1, 1.3, 1.7, 0.0);
    m(0.18, -1.4, 2.6, -1.3, 1.9);
    m(0.12, 3.3, -2.2, 2.3, 4.1);
    m(0.08, -3.9, -3.1, -2.9, 2.6);
    return [ux, uy];
  }

  step(dt: number, stir: LiquidStir): void {
    const h = Math.min(dt, 1 / 30);
    this.t += h;
    // Chapoteo (péndulo amortiguado, ~1,1 Hz, poco amortiguado: es agua).
    const w0 = 2 * Math.PI * 1.1, zeta = 0.14;
    this.svx += (-w0 * w0 * this.sx - 2 * zeta * w0 * this.svx - stir.ax * 0.09) * h;
    this.svy += (-w0 * w0 * this.sy - 2 * zeta * w0 * this.svy - stir.ay * 0.09) * h;
    this.sx += this.svx * h;
    this.sy += this.svy * h;
    const sl = Math.hypot(this.sx, this.sy);
    if (sl > 0.35) { this.sx *= 0.35 / sl; this.sy *= 0.35 / sl; }
    // Remolino que se frena por viscosidad; turbulencia que se apaga antes.
    this.omega *= Math.exp(-h / 2.5);
    this.omega = Math.max(-9, Math.min(9, this.omega));
    this.theta += this.omega * h;
    this.turb *= Math.exp(-h / 1.1);
    const agit = Math.min(1.5, this.turb + Math.abs(this.omega) * 0.12 + sl * 2);
    const tauP = 0.18; // relajación de Stokes de cada partícula
    for (const p of this.parts) {
      // Velocidad del fluido aquí: giro sólido + chapoteo (el líquido entero va y viene) + remolinos turbulentos.
      let ux = -this.omega * p.y + this.svx * 1.6;
      let uy = this.omega * p.x + this.svy * 1.6;
      // un poco de corriente siempre (convección lenta: el líquido nunca está del todo quieto)
      const [cx, cy] = this.curl(p.x * 1.4, p.y * 1.4);
      const amp = 0.05 + 0.9 * this.turb;
      ux += cx * amp;
      uy += cy * amp;
      // Sedimentación: cuanto más agitado, más tiempo flotan (la turbulencia las mantiene en suspensión).
      uy -= p.settle * this.weight * (1 - 0.8 * Math.min(1, agit));
      // Arrastre de Stokes + la inercia del recipiente (la purpurina, más densa que el agua, se queda algo atrás).
      p.vx += ((ux - p.vx) / tauP - stir.ax * 0.04) * h;
      p.vy += ((uy - p.vy) / tauP - stir.ay * 0.04) * h;
      p.x += p.vx * h;
      p.y += p.vy * h;
      // Pared del cristal: rebota sin energía (agua) y resbala.
      const r = Math.hypot(p.x, p.y);
      if (r > R_IN) {
        const nx = p.x / r, ny = p.y / r;
        p.x = nx * R_IN;
        p.y = ny * R_IN;
        const vn = p.vx * nx + p.vy * ny;
        if (vn > 0) { p.vx -= 1.2 * vn * nx; p.vy -= 1.2 * vn * ny; }
        p.vx *= 0.97;
        p.vy *= 0.97;
      }
      p.tw += h * (1.5 + 6 * Math.hypot(p.vx, p.vy));
    }
  }

  /** Empaqueta para el sombreador; streak = segundos de estela. */
  pack(streak: number): void {
    for (let i = 0; i < LIQUID_PARTS; i++) {
      const p = this.parts[i]!;
      // Estela: la purpurina rápida se ve como un trazo (desenfoque de movimiento de ~1 fotograma largo).
      this.packA.set([p.x, p.y, -p.vx * streak, -p.vy * streak], i * 4);
      const spark = Math.pow(Math.abs(Math.sin(p.tw)), 16); // destello al girar la escama hacia la luz
      this.packB.set([p.size * (1 + 0.25 * p.z), 0.55 + 0.45 * p.z, p.z, spark], i * 4);
    }
  }
}
