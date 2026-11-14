/**
 * Retratos quietos de Dyli en 3D: el MISMO motor que la mascota animada (mascotGL), pintado una sola vez en un
 * lienzo y copiado a una imagen. Sirve para el logo de la app y para las «estampas» del karaoke (Dyli contento,
 * triste, sorprendido…), que cuestan cero fotogramas mientras cantas.
 *
 * Un solo lienzo WebGL compartido para todos los retratos (crear un contexto por imagen agotaba el límite del
 * navegador). Se pinta al doble y se reduce a la mitad por pasos: bordes suaves, sin dientes de sierra.
 */
import { createMascotGL, type MascotGL, type MascotGLParams } from './mascotGL';
import { mascotPortrait } from './Mascot';

export type DyliPose = 'calm' | 'happy' | 'laugh' | 'sad' | 'cry' | 'wow';

let shared: { canvas: HTMLCanvasElement; gl: MascotGL } | null | undefined;

function engine(): { canvas: HTMLCanvasElement; gl: MascotGL } | null {
  if (shared !== undefined) return shared;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const gl = createMascotGL(canvas);
  shared = gl ? { canvas, gl } : null;
  return shared;
}

/** Cara y gesto de cada pose (los mismos valores que usa la mascota en esas emociones). */
function poseParams(pose: DyliPose): Partial<MascotGLParams> {
  switch (pose) {
    case 'happy':
      return { eyeStyle: [1, 1], happy: 1, beakOpen: 0.35, crestAngle: -0.15, brow: 0 };
    case 'laugh':
      return { eyeStyle: [1, 1], happy: 1, beakOpen: 0.75, crestAngle: -0.3, roll: -0.08, sx: 1.04, sy: 0.96 };
    case 'sad':
      return { eyeStyle: [0, 0], eyeVS: [0.8, 0.8], sad: 1, browKind: 1, brow: 1, crestAngle: 0.55, tilt: 0.12, sx: 1.04, sy: 0.95 };
    case 'cry':
      return { eyeStyle: [3, 3], sad: 1, browKind: 1, brow: 1, beakOpen: 0.18, crestAngle: 0.7, tilt: 0.14, mood: [0, 1, 0.35], sx: 1.04, sy: 0.95 };
    case 'wow':
      return { eyeStyle: [2, 2], eyeBig: [1.2, 1.2], beakOpen: 0.8, browKind: 0, brow: 1, crestAngle: 0.1, sx: 0.97, sy: 1.03 };
    default:
      return {};
  }
}

/**
 * Dyli quieto, fondo transparente, cuerpo casi a todo el lienzo (con la cresta dentro). `size` en píxeles reales.
 * Si no hay WebGL 2, el retrato 2D de siempre.
 */
export function dyliPicture(size: number, pose: DyliPose = 'calm'): HTMLCanvasElement {
  const e = engine();
  if (!e) return mascotPortrait(size);
  // Al menos 256 px de trabajo (los iconos de 16 px salen de reducir uno grande, no de pintar uno diminuto).
  let W = Math.max(256, size) * 2;
  e.canvas.width = e.canvas.height = W;
  const R = W * 0.355;
  e.gl.render({
    size: W,
    cx: W * 0.5,
    cy: W * 0.605,
    R,
    time: 0,
    sx: 1,
    sy: 1,
    turn: 0,
    tilt: 0,
    eyeStyle: [0, 0],
    eyeVS: [1, 1],
    eyeBig: [1, 1],
    eyeH: 1,
    blink: 0,
    sad: 0,
    happy: 0,
    roll: 0,
    beakOpen: 0,
    crestAngle: 0,
    crestLag: 0,
    aura: 0,
    groundY: W * 2,
    shadowScale: 1,
    shadowAlpha: 0,
    browKind: 2,
    brow: 0,
    ...poseParams(pose),
  });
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

const cache = new Map<string, string>();
/** La misma imagen como URL (para <img>), guardada: cada pose se pinta una vez por tamaño. */
export function dyliPictureURL(size: number, pose: DyliPose): string {
  const k = `${size}:${pose}`;
  let url = cache.get(k);
  if (!url) {
    url = dyliPicture(size, pose).toDataURL('image/png');
    cache.set(k, url);
  }
  return url;
}

// Diagnóstico (solo con «imelody.debug» = 1): el retrato en PNG, para generar el logo (apps/desktop/scripts/
// logo-from-mascot.mjs) y revisar las poses del karaoke.
try {
  if (localStorage.getItem('imelody.debug') === '1')
    (window as unknown as { __mascotPortrait?: (n: number, pose?: DyliPose) => string }).__mascotPortrait = (n, pose = 'calm') => dyliPicture(n, pose).toDataURL('image/png');
} catch {
  /* sin almacenamiento */
}
