/**
 * La coreografía de la clave en la pantalla de carga; se usa para renderizar el vídeo de la carga
 * (apps/desktop/scripts/render-clef-video.mjs); t en segundos desde que empieza la carga.
 *
 * 18-nov: «que el logo se mueva al cargar, que se complete»: la clave se DIBUJA sola al ritmo de la barra de progreso
 * (misma curva que la barra de Splash.tsx: empieza a 0,25 s, dura 2,7 s, cubic-bezier(.4,.1,.3,1)), con una gota de
 * luz líquida en la punta que va dejando el trazo; al terminar brota la esfera final con un rebote, una onda de luz
 * recorre el trazo entero y la clave se queda respirando, girando despacio.
 */
import type { ClefView } from './clef3d';

const ease = (x: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);

/** cubic-bezier(x1, y1, x2, y2) de CSS evaluada en x (0-1). */
export function cssBezier(x1: number, y1: number, x2: number, y2: number, x: number): number {
  x = Math.min(1, Math.max(0, x));
  const B = (a: number, b: number, u: number) => 3 * a * u * (1 - u) * (1 - u) + 3 * b * u * u * (1 - u) + u * u * u;
  let lo = 0, hi = 1, u = x;
  for (let i = 0; i < 40; i++) {
    u = (lo + hi) / 2;
    if (B(x1, x2, u) < x) lo = u;
    else hi = u;
  }
  return B(y1, y2, u);
}

/** La barra de Splash.tsx (empieza a BAR_DELAY s y dura BAR_S). */
export const BAR_DELAY = 0.25;
export const BAR_S = 2.7;
const DRAW_S = BAR_S - 0.2; // el trazo acaba un poco antes que la barra: la esfera brota cuando la barra llega al final

export function clefTimeline(t: number): ClefView & { time: number } {
  const u = (t - BAR_DELAY) / DRAW_S;
  const draw = cssBezier(0.4, 0.1, 0.3, 1, u);
  const done = BAR_DELAY + DRAW_S;
  // Esfera final: brota con un rebote (sobreimpulso amortiguado).
  const bt = t - done;
  const ball = bt <= 0 ? 0 : 1 - Math.exp(-bt * 7) * Math.cos(bt * 15);
  // Onda de luz por el trazo entero tras completarse (0,55 s).
  const sw = (t - done - 0.12) / 0.55;
  const sweep = sw >= 0 && sw <= 1.15 ? ease(sw) * 1.1 : -1;
  // Gota de la punta: aparece al empezar, se reabsorbe al llegar al final.
  const tip = u <= 0 ? 0 : Math.min(1, u * 8) * (1 - ease((t - done + 0.05) / 0.25));
  // Cámara: de frente y algo cerca mientras se dibuja (se lee el trazo), gira a tres cuartos al completarse y respira.
  const k = ease(t / 3.2);
  return {
    time: t * 1.4 + 0.6,
    yaw: -0.12 - 0.28 * k + 0.32 * Math.sin(Math.max(0, t - done) * 0.6) * ease((t - done) / 1.2),
    pitch: 0.04 + 0.04 * Math.sin(t * 0.4),
    zoom: 1.12 + 0.06 * (1 - k),
    glow: 0.55 + 0.45 * Math.max(draw, 0) + 0.5 * Math.exp(-Math.pow((t - done - 0.1) / 0.18, 2)),
    hue: t * 0.05,
    draw: Math.max(0, draw),
    tip,
    ball,
    sweep,
  };
}
