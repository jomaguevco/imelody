/**
 * Retratos quietos de Dyli (desde el 18-nov, el orbe sonoro): el MISMO motor que el orbe animado (orbGL), pintado una
 * sola vez en un lienzo y copiado a una imagen. Sirve para las «estampas» del karaoke (contento, triste, sorprendido…),
 * que cuestan cero fotogramas mientras cantas. Sin cara: cada pose es color, brillo y forma de las ondas.
 *
 * Un solo lienzo WebGL compartido para todos los retratos (crear un contexto por imagen agotaba el límite del
 * navegador). Se pinta al doble y se reduce a la mitad por pasos: bordes suaves.
 */
import { EYES_REST, createOrbGL, restingOrb, type OrbGL, type OrbParams } from './orbGL';
import { SKIN_PALETTE, getDyliSkin } from './skin';

export type DyliPose = 'calm' | 'happy' | 'laugh' | 'sad' | 'cry' | 'wow';

let shared: { canvas: HTMLCanvasElement; gl: OrbGL } | null | undefined;

function engine(): { canvas: HTMLCanvasElement; gl: OrbGL } | null {
  if (shared !== undefined) return shared;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const gl = createOrbGL(canvas, true);
  shared = gl ? { canvas, gl } : null;
  return shared;
}

/** Cada pose: las mismas luces que usa el orbe en esa emoción. */
function poseParams(pose: DyliPose): Partial<OrbParams> {
  switch (pose) {
    case 'happy':
      return { wave: 0.42, glow: 0.35, time: 0.6, eyes: { ...EYES_REST, happy: 1 } };
    case 'laugh':
      return { wave: 0.7, glow: 0.6, tint: [1, 0.86, 0.5], tintAmt: 0.3, time: 1.3, waveSpeed: 5, sx: 1.04, sy: 0.96, eyes: { ...EYES_REST, talk: 1 } };
    case 'sad':
      return { wave: 0.1, tint: [0.42, 0.58, 1], tintAmt: 0.45, dim: 0.3, eyes: { ...EYES_REST, lid: -1, lidAmt: 0.35, ly: -0.55 } };
    case 'cry':
      return { wave: 0.08, tint: [0.42, 0.58, 1], tintAmt: 0.6, dim: 0.4, eyes: { ...EYES_REST, lid: -1, lidAmt: 0.5, ly: -0.6, open: 0.6 } };
    case 'wow':
      return { wave: 0.3, glow: 1, ripple: 0.35, time: 2.1, sx: 1.03, sy: 1.03, eyes: { ...EYES_REST, size: 1.28 } };
    default:
      return {};
  }
}

/** El orbe quieto, fondo transparente. `size` en píxeles reales. */
export function dyliPicture(size: number, pose: DyliPose = 'calm', extra?: Partial<OrbParams>): HTMLCanvasElement {
  const e = engine();
  let W = Math.max(256, size) * 2;
  if (!e) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d')!;
    const r = size * 0.36;
    const grad = g.createRadialGradient(size * 0.42, size * 0.4, 1, size / 2, size / 2, r);
    grad.addColorStop(0, '#3a3836');
    grad.addColorStop(0.85, '#141312');
    grad.addColorStop(1, '#d9d2f2');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(size / 2, size / 2, r, 0, Math.PI * 2);
    g.fill();
    return c;
  }
  e.canvas.width = e.canvas.height = W;
  // Algo más grande que en vivo (las estampas no necesitan tanto halo).
  e.gl.render({ ...restingOrb(W, SKIN_PALETTE[getDyliSkin()]), R: W * 0.36, waveSpeed: 1, ...poseParams(pose), ...(extra ?? {}) });
  // Copiar en el mismo instante (el lienzo WebGL se borra después de mostrarse) y reducir a la mitad por pasos.
  let src: HTMLCanvasElement = e.canvas;
  while (W / 2 >= size) {
    const half = document.createElement('canvas');
    W = Math.round(W / 2);
    half.width = half.height = W;
    const g = half.getContext('2d')!;
    g.imageSmoothingQuality = 'high';
    g.drawImage(src, 0, 0, W, W);
    src = half;
  }
  if (W === size) return src;
  const out = document.createElement('canvas');
  out.width = out.height = size;
  const g = out.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, size, size);
  return out;
}

/**
 * Dyli como bola del karaoke (19-nov, elegido por el usuario: «Dyli es la bola; la onda es su estela líquida»).
 * Fotogramas pintados UNA vez (el karaoke solo copia imágenes: cero coste de GPU por fotograma):
 * quieto (sin cantar), cantando (los ojos se vuelven onda, 6 fases) y acertando (onda + brillo menta, 6 fases).
 */
export interface DyliBallFrames { calm: HTMLCanvasElement; sing: HTMLCanvasElement[]; hit: HTMLCanvasElement[]; blink: HTMLCanvasElement }
const ballCache = new Map<string, DyliBallFrames>();
export function dyliBallFrames(size: number): DyliBallFrames {
  const k = `${getDyliSkin()}:${size}`;
  let f = ballCache.get(k);
  if (f) return f;
  const phases = [0, 1, 2, 3, 4, 5].map((i) => 0.4 + i * 0.21);
  const sing = phases.map((time) => dyliPicture(size, 'calm', { time, waveSpeed: 5, wave: 0.75, glow: 0.25, eyes: { ...EYES_REST, talk: 1 } }));
  const hit = phases.map((time) => dyliPicture(size, 'calm', { time, waveSpeed: 5, wave: 0.9, glow: 0.8, tint: [0.5, 1, 0.8], tintAmt: 0.35, eyes: { ...EYES_REST, talk: 1 } }));
  f = {
    calm: dyliPicture(size, 'calm', { eyes: { ...EYES_REST } }),
    blink: dyliPicture(size, 'calm', { eyes: { ...EYES_REST, open: 0.08 } }),
    sing,
    hit,
  };
  ballCache.set(k, f);
  return f;
}

const cache = new Map<string, string>();
/** La misma imagen como URL (para <img>), guardada: cada pose se pinta una vez por tamaño. */
export function dyliPictureURL(size: number, pose: DyliPose): string {
  const k = `${getDyliSkin()}:${size}:${pose}`;
  let url = cache.get(k);
  if (!url) {
    url = dyliPicture(size, pose).toDataURL('image/png');
    cache.set(k, url);
  }
  return url;
}

// Diagnóstico (solo con «imelody.debug» = 1): el retrato en PNG, para revisar las poses del karaoke.
try {
  if (localStorage.getItem('imelody.debug') === '1')
    (window as unknown as { __mascotPortrait?: (n: number, pose?: DyliPose) => string }).__mascotPortrait = (n, pose = 'calm') => dyliPicture(n, pose).toDataURL('image/png');
} catch {
  /* sin almacenamiento */
}
