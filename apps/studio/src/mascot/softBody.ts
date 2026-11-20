/**
 * Dyli como gota de agua (19-nov: «que parezca más un fluido, que se asemeje al agua; no importa si se mueve lento,
 * pero debe ser movimiento de líquido»). Cuerpo blando 2D clásico (spring-mass con presión, como los «pressure soft
 * bodies»): un anillo de N puntos unidos por muelles, con una presión interior que conserva el área (el agua no se
 * comprime), un suelo donde se apoya (se achata un poco abajo, como una gota sobre un cristal), poca amortiguación
 * (se bambolea como agua) y la inercia de la ventana: si Dyli acelera hacia un lado, el agua se queda atrás y luego
 * rebota.
 *
 * Unidades: radios del orbe; y hacia arriba; origen = centro de reposo. El renderizador recibe el perfil radial
 * (distancia del centro de masas al borde en M ángulos) y dónde está ese centro.
 */
export const RING_SAMPLES = 32;

interface Pt { x: number; y: number; vx: number; vy: number }

export interface SoftLook {
  /** Rigidez del contorno (más = más redondo), presión, amortiguación (más = más espeso, menos agua). */
  stiff: number;
  pressure: number;
  damp: number;
  /** Gravedad (más = gota más achatada; triste = charco). */
  gravity: number;
  /** Temblor (enfado) y saltitos (alegría) 0-1. */
  tremble: number;
  hop: number;
}

export const SOFT_REST: SoftLook = { stiff: 1, pressure: 1, damp: 1, gravity: 1, tremble: 0, hop: 0 };

export class SoftBody {
  readonly n = 28;
  pts: Pt[] = [];
  /** Centro de masas (radios) y su velocidad. */
  cx = 0;
  cy = 0;
  private area0 = 0;
  private hopT = 0;
  /** Perfil radial para el sombreador (radios desde el centro de masas, en ángulos equiespaciados). */
  readonly ring = new Float32Array(RING_SAMPLES);
  private readonly tmp = new Float32Array(RING_SAMPLES);
  /** Agarre: punto del anillo sujeto y adónde tira (radios, coordenadas del cuerpo en reposo). */
  grab: { i: number; x: number; y: number } | null = null;
  /** Suelo (radios; la barra de tareas en el escritorio) y si está en el aire (sin suelo cerca: flota centrado). */
  floor = -1.06;
  airborne = false;
  /** Pegado a una pared o al techo (18-nov: «es una plasta gelatinosa pegajosa que se adhiere a superficies»): la
   *  superficie es la recta dot(q, n) = d (n apunta de la superficie hacia el cuerpo); la gota se adhiere a ella. */
  wall: { nx: number; ny: number; d: number } | null = null;

  constructor() {
    for (let i = 0; i < this.n; i++) {
      const a = (i / this.n) * Math.PI * 2;
      this.pts.push({ x: Math.cos(a), y: Math.sin(a), vx: 0, vy: 0 });
    }
    this.area0 = this.area();
    this.ring.fill(1);
  }

  private area(): number {
    let s = 0;
    const p = this.pts;
    for (let i = 0; i < p.length; i++) {
      const a = p[i]!, b = p[(i + 1) % p.length]!;
      s += a.x * b.y - b.x * a.y;
    }
    return s / 2;
  }

  /** Un toque en (x, y): el agua se hunde ahí (los puntos cercanos van hacia dentro) y la onda recorre el borde. */
  poke(x: number, y: number, strength: number): void {
    let mx = 0, my = 0;
    for (const q of this.pts) { mx += q.x; my += q.y; }
    mx /= this.pts.length; my /= this.pts.length;
    for (const q of this.pts) {
      const d = Math.hypot(q.x - x, q.y - y);
      const w = Math.exp(-(d * d) / 0.35);
      const dx = mx - q.x, dy = my - q.y;
      const l = Math.hypot(dx, dy) || 1;
      q.vx += (dx / l) * strength * w;
      q.vy += (dy / l) * strength * w;
    }
  }

  /** Se estampa contra el suelo: se aplasta y se esparce hacia los lados (cuanto más fuerte cae, más tortita). */
  splat(impact: number): void {
    impact = Math.min(0.8, impact);
    let mx = 0;
    for (const q of this.pts) mx += q.x;
    mx /= this.pts.length;
    for (const q of this.pts) {
      q.vy -= impact * 3.2 * (0.6 + 0.4 * (q.y + 1));
      // la base se esparce mucho, lo de arriba casi nada (tortita, no triángulo)
      q.vx += Math.sign(q.x - mx) * impact * 2.4 * Math.max(0, 1 - 0.55 * (q.y + 1));
    }
  }

  /** Golpe del altavoz (gota sobre un parlante): el cono la lanza hacia arriba; al caer se aplasta y oscila sola. */
  thump(a: number): void {
    for (const q of this.pts) {
      q.vy += a * (1 + 0.35 * q.y);
      q.vx -= a * 0.25 * q.x;
    }
  }

  /** Agarra el punto del contorno más cercano a (x, y). */
  grabAt(x: number, y: number): void {
    let best = 0, bd = 1e9;
    this.pts.forEach((q, i) => {
      const d = (q.x - x) ** 2 + (q.y - y) ** 2;
      if (d < bd) { bd = d; best = i; }
    });
    this.grab = { i: best, x, y };
  }

  /**
   * Avanza dt segundos. ax/ay: aceleración de la ventana (radios/s², y arriba): el agua la nota al revés (inercia).
   * look: cómo es el agua según la emoción.
   */
  step(dt: number, ax: number, ay: number, look: SoftLook): void {
    const sub = 6;
    const h = Math.min(dt, 1 / 30) / sub;
    const p = this.pts;
    const N = p.length;
    const L0 = 2 * Math.sin(Math.PI / N); // lado de reposo
    this.hopT += dt;
    for (let s = 0; s < sub; s++) {
      // Centro de masas.
      let mx = 0, my = 0;
      for (const q of p) { mx += q.x; my += q.y; }
      mx /= N; my /= N;
      const A = this.area();
      const press = 22 * look.pressure * (this.area0 / Math.max(0.2, A) - 1);
      const fx = new Float32Array(N), fy = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        const a = p[i]!, b = p[(i + 1) % N]!;
        // Muelle del borde (tensión superficial).
        const dx = b.x - a.x, dy = b.y - a.y;
        const len = Math.hypot(dx, dy) || 1e-6;
        const f = 60 * look.stiff * (len - L0);
        const ux = dx / len, uy = dy / len;
        fx[i]! += f * ux; fy[i]! += f * uy;
        fx[(i + 1) % N]! -= f * ux; fy[(i + 1) % N]! -= f * uy;
        // Presión: empuja cada lado hacia fuera, proporcional a su largo (normal exterior = (uy, -ux)).
        const pf = press * len;
        fx[i]! += pf * uy * 0.5; fy[i]! -= pf * ux * 0.5;
        fx[(i + 1) % N]! += pf * uy * 0.5; fy[(i + 1) % N]! -= pf * ux * 0.5;
      }
      for (let i = 0; i < N; i++) {
        const q = p[i]!;
        // Memoria de forma suave (el agua tiende a la gota redonda) alrededor del centro de masas.
        const ang = (i / N) * Math.PI * 2;
        const rx = mx + Math.cos(ang), ry = my + Math.sin(ang);
        // Tensión superficial (18-nov, «guíate de los líquidos reales»): una gota pequeña de agua o mercurio tiende a ser
        // redonda con fuerza; solo se deforma un instante con los golpes y vuelve oscilando.
        // (18-nov: «más estirable, más flexible, más gelatinoso»: menos memoria de forma, se recupera oscilando)
        let ax2 = fx[i]! + (rx - q.x) * 12 * look.stiff - ax;
        let ay2 = fy[i]! + (ry - q.y) * 12 * look.stiff - ay - 0.85 * look.gravity;
        // El cuerpo entero vuelve a su sitio: de lado con un muelle blando (se aleja con la inercia y vuelve
        // meciéndose); hacia arriba solo si sale volando (el suelo y la gravedad hacen el resto).
        ax2 += -mx * 6;
        if (my > 0.25) ay2 += -(my - 0.25) * 10;
        // en el aire (sin suelo cerca) vuelve a su sitio también hacia arriba: flota y se mece
        if (this.airborne && my < -0.05) ay2 += -(my + 0.05) * 10;
        // adherido a una pared o al techo: lo atrae hacia la superficie (más que la gravedad: no se cae)
        if (this.wall) { ax2 -= this.wall.nx * 2.4; ay2 -= this.wall.ny * 2.4; if (this.wall.ny < 0) ay2 += 0.85 * look.gravity * 0.7; }
        // Temblor (enfado).
        // Temblor coherente (todo el cuerpo vibra junto): el ruido aleatorio por punto lo hacía moverse sin sentido.
        if (look.tremble > 0) { ax2 += Math.sin(this.hopT * 72) * 26 * look.tremble; ay2 += Math.sin(this.hopT * 57 + 1.3) * 10 * look.tremble; }
        // Amortiguación baja: agua. Viscosidad relativa al centro (que no vibre punto a punto).
        const c = 2.3 * look.damp;
        q.vx += (ax2 - c * q.vx) * h;
        q.vy += (ay2 - c * q.vy) * h;
      }
      // Saltitos de alegría: un empujón hacia arriba a ritmo.
      if (look.hop > 0.01 && s === 0) {
        const ph = (this.hopT * 1.6) % 1;
        if (ph < dt * 1.6) for (const q of p) q.vy += 2.2 * look.hop;
      }
      for (let i = 0; i < N; i++) {
        const q = p[i]!;
        // Tope de velocidad: por muchos toques que se sumen, el agua nunca sale disparada.
        const sp = Math.hypot(q.vx, q.vy);
        if (sp > 5) { q.vx *= 5 / sp; q.vy *= 5 / sp; }
        q.x += q.vx * h;
        q.y += q.vy * h;
        // Nunca se pliega: cada punto se queda a una distancia razonable del centro (agua, no hilo).
        {
          const dx = q.x - mx, dy = q.y - my;
          const r = Math.hypot(dx, dy) || 1e-6;
          // (0,6 no dejaba aplastarse la gota en charco: la base se salía por abajo y quedaba con forma de seta)
          const lo = 0.28, hi = this.grab ? 2.6 : 2.0;
          if (r < lo || r > hi) {
            const k = (r < lo ? lo : hi) / r;
            q.x = mx + dx * k;
            q.y = my + dy * k;
            const vr = (q.vx * dx + q.vy * dy) / r;
            q.vx -= (vr * dx) / r * 0.8;
            q.vy -= (vr * dy) / r * 0.8;
          }
        }
        // Suelo (la gota se apoya y se achata un poco; como en un cristal, resbala sin rozar mucho).
        const floor = this.airborne ? -1e9 : this.floor;
        // contacto con la superficie: el agua «moja» y se pega (rozamiento alto): no resbala hasta quedar en lámina
        if (q.y < floor) { q.y = floor; if (q.vy < 0) q.vy *= -0.1; q.vx *= 0.82; }
        if (this.wall) {
          const w = this.wall;
          const s0 = q.x * w.nx + q.y * w.ny;
          if (s0 < w.d) {
            q.x += w.nx * (w.d - s0);
            q.y += w.ny * (w.d - s0);
            const vn = q.vx * w.nx + q.vy * w.ny;
            if (vn < 0) { q.vx -= vn * w.nx * 1.1; q.vy -= vn * w.ny * 1.1; }
            q.vx *= 0.8; q.vy *= 0.8; // pegajoso: no resbala
          }
        }
      }
      // Agarre: el punto sujeto va donde está tu mano; los demás lo siguen (estirar un slime).
      if (this.grab) {
        const g = p[this.grab.i]!;
        g.x += (this.grab.x - g.x) * 0.5;
        g.y += (this.grab.y - g.y) * 0.5;
        g.vx *= 0.5; g.vy *= 0.5;
      }
    }
    // El cuerpo no se aleja de su sitio (al agitarlo fuerte se salía de su lienzo y quedaba cortado en recto).
    {
      let cx0 = 0, cy0 = 0;
      for (const q of p) { cx0 += q.x; cy0 += q.y; }
      cx0 /= N; cy0 /= N;
      const ox = Math.max(-0.45, Math.min(0.45, cx0)) - cx0, oy = Math.max(-0.7, Math.min(0.45, cy0)) - cy0;
      if (ox || oy) for (const q of p) { q.x += ox; q.y += oy; }
    }
    // Centro de masas y perfil radial.
    let mx = 0, my = 0;
    for (const q of p) { mx += q.x; my += q.y; }
    mx /= N; my /= N;
    this.cx = mx;
    this.cy = my;
    const M = RING_SAMPLES;
    const angs = p.map((q) => Math.atan2(q.y - my, q.x - mx));
    const rads = p.map((q) => Math.hypot(q.x - mx, q.y - my));
    for (let k = 0; k < M; k++) {
      const t = (k / M) * Math.PI * 2 - Math.PI;
      // Radio en el ángulo t: intersección del rayo con el lado del anillo que lo cruza (anillo casi estrellado).
      let r = 1;
      let found = false;
      for (let i = 0; i < N; i++) {
        let a0 = angs[i]!, a1 = angs[(i + 1) % N]!;
        let d = a1 - a0;
        if (d > Math.PI) d -= Math.PI * 2;
        if (d < -Math.PI) d += Math.PI * 2;
        let u = t - a0;
        if (u > Math.PI) u -= Math.PI * 2;
        if (u < -Math.PI) u += Math.PI * 2;
        if (d !== 0 && u / d >= 0 && u / d <= 1) {
          const w = u / d;
          r = rads[i]! * (1 - w) + rads[(i + 1) % N]! * w;
          found = true;
          break;
        }
      }
      if (!found) {
        // sin lado que lo cruce (pasa a veces con la gota aplastada en el suelo): el punto de ángulo más cercano
        let bi = 0, bd = 9;
        for (let i = 0; i < N; i++) { let u = Math.abs(t - angs[i]!); if (u > Math.PI) u = Math.PI * 2 - u; if (u < bd) { bd = u; bi = i; } }
        r = rads[bi]!;
      }
      this.tmp[k] = r;
    }
    // Suavizado circular (sin picos ni esquinas en el borde).
    for (let k = 0; k < M; k++) {
      this.ring[k] = 0.25 * this.tmp[(k + M - 1) % M]! + 0.5 * this.tmp[k]! + 0.25 * this.tmp[(k + 1) % M]!;
    }
  }
}
