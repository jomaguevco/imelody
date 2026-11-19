/// <reference lib="webworker" />
/**
 * Clave de sol 3D viva para la pantalla de carga. Corre en un Worker con OffscreenCanvas: aunque la app se esté montando
 * detrás (hilo principal ocupado), la clave sigue girando fluida.
 * Mensajes: { canvas, w, h } para empezar, { stop: true } para parar.
 */
import { createClefRenderer } from './clef3d';

const ease = (x: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);
let running = true;

self.onmessage = (ev: MessageEvent) => {
  const d = ev.data as { canvas?: OffscreenCanvas; w?: number; h?: number; stop?: boolean };
  if (d.stop) {
    running = false;
    return;
  }
  if (!d.canvas) return;
  const canvas = d.canvas;
  canvas.width = d.w ?? 512;
  canvas.height = d.h ?? 512;
  let r: ReturnType<typeof createClefRenderer> = null;
  try {
    r = createClefRenderer(canvas);
  } catch (e) {
    (self as unknown as Worker).postMessage({ error: String(e) });
    return;
  }
  if (!r) {
    (self as unknown as Worker).postMessage({ error: 'webgl2' });
    return;
  }
  const t0 = performance.now();
  let first = true;
  const frame = () => {
    if (!running) {
      r?.lose();
      return;
    }
    const t = (performance.now() - t0) / 1000;
    const k = ease(t / 1.4);
    // Entra girada y lejos; se asienta de tres cuartos y luego respira despacio.
    const yaw = -1.25 * (1 - k) + -0.3 + 0.42 * Math.sin(t * 0.55) * k;
    const pitch = 0.05 + 0.04 * Math.sin(t * 0.4);
    const zoom = 1.08 + 0.3 * (1 - k);
    r.draw(t * 1.4 + 0.6, { yaw, pitch, zoom, glow: 1, hue: t * 0.05 });
    if (first) {
      first = false;
      (self as unknown as Worker).postMessage({ ready: true });
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
};
