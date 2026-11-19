// Página que renderiza la animación de la clave de la pantalla de carga fotograma a fotograma (la usa
// render-clef-video.mjs con Chrome sin ventana). Cada fotograma se pinta a SS× y se reduce por pasos: bordes suaves.
import { createClefRenderer } from '../../studio/src/brand/clef3d';
import { clefTimeline } from '../../studio/src/brand/clefTimeline';

const q = new URLSearchParams(location.search);
const W = Number(q.get('w') || 372);
const H = Number(q.get('h') || 600);
const SS = Number(q.get('ss') || 3);
const big = document.createElement('canvas');
big.width = W * SS;
big.height = H * SS;
const r = createClefRenderer(big, true);
(window as unknown as { renderFrame: (t: number) => string }).renderFrame = (t: number) => {
  const v = clefTimeline(t);
  r!.draw(v.time, v);
  let src: HTMLCanvasElement = big;
  let w = big.width, h = big.height;
  while (w / 2 >= W) {
    const c = document.createElement('canvas');
    w = Math.round(w / 2); h = Math.round(h / 2);
    c.width = w; c.height = h;
    const g = c.getContext('2d')!;
    g.imageSmoothingQuality = 'high';
    g.drawImage(src, 0, 0, w, h);
    src = c;
  }
  const out = document.createElement('canvas');
  out.width = W; out.height = H;
  const g = out.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, W, H);
  return out.toDataURL('image/png');
};
document.title = r ? 'ready' : 'nogl';
