/**
 * Figuras musicales que Dyli dibuja al pasear por el escritorio (18-nov, elegido por el usuario: «que se mueva haciendo
 * la forma de la clave de sol, de fa, de notas musicales»). Cada figura es una lista de puntos en px de pantalla
 * (y hacia abajo) que empieza en (0, 0); el paseo la recorre a velocidad constante y deja una estela líquida.
 */
import { clefGeometry } from '../../brand/clef3d';

export type Figure = { name: 'sol' | 'fa' | 'corchea' | 'onda'; pts: [number, number][] };

const scaleTo = (pts: [number, number][], height: number): [number, number][] => {
  let y0 = Infinity, y1 = -Infinity;
  for (const [, y] of pts) { y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const k = height / Math.max(1e-6, y1 - y0);
  const [sx, sy] = pts[0]!;
  return pts.map(([x, y]) => [(x - sx) * k, (y - sy) * k]);
};

let solCache: [number, number][] | null = null;
/** Clave de sol: el mismo trazo que el logo (empieza en el centro de la espiral y acaba abajo, en la bolita). */
function sol(): [number, number][] {
  if (!solCache) {
    const g = clefGeometry(1);
    const pts: [number, number][] = [];
    for (let i = 0; i < g.pts.length; i += 4 * 2) pts.push([g.pts[i]!, -g.pts[i + 1]!]);
    solCache = scaleTo(pts, 250);
  }
  return solCache;
}

/** Clave de fa: el punto de la cabeza, el arco que sube, gira a la derecha y baja con una cola larga; y sus dos puntos. */
function fa(): [number, number][] {
  const pts: [number, number][] = [];
  // la cabeza: una vuelta pequeña
  for (let k = 0; k <= 16; k++) { const a = Math.PI + (k / 16) * Math.PI * 2; pts.push([0.09 * Math.cos(a) + 0.09, 0.09 * Math.sin(a)]); }
  // arco: izquierda → arriba → derecha → abajo
  const cx = 0.5, cy = 0.02;
  for (let k = 0; k <= 40; k++) {
    const u = k / 40;
    const a = Math.PI + u * (Math.PI + 1.05);
    const r = 0.42 + 0.08 * u;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  // cola hacia abajo a la izquierda
  const [tx, ty] = pts[pts.length - 1]!;
  for (let k = 1; k <= 20; k++) { const u = k / 20; pts.push([tx + (-0.15 - tx) * u + 0.12 * Math.sin(u * Math.PI), ty + (1.15 - ty) * (u * (2 - u))]); }
  // los dos puntos (salta hasta ellos con una vueltecita en cada uno)
  for (const dy of [-0.2, 0.22]) {
    const ox = 1.12, oy = dy;
    for (let k = 0; k <= 12; k++) { const a = (k / 12) * Math.PI * 2; pts.push([ox + 0.06 * Math.cos(a), oy + 0.06 * Math.sin(a)]); }
  }
  return scaleTo(pts, 210);
}

/** Corchea: la cabeza ovalada (una vuelta), la plica hacia arriba y el corchete que cae a la derecha. */
function corchea(): [number, number][] {
  const pts: [number, number][] = [];
  const tilt = -0.35;
  for (let k = 0; k <= 28; k++) {
    const a = (k / 28) * Math.PI * 2;
    const x = 0.24 * Math.cos(a), y = 0.16 * Math.sin(a);
    pts.push([x * Math.cos(tilt) - y * Math.sin(tilt), x * Math.sin(tilt) + y * Math.cos(tilt)]);
  }
  const [hx, hy] = pts[0]!;
  for (let k = 1; k <= 18; k++) pts.push([hx, hy - (k / 18) * 1.3]);
  const top: [number, number] = [hx, hy - 1.3];
  for (let k = 1; k <= 20; k++) {
    const u = k / 20;
    // Bézier cúbica del corchete
    const p0 = top, p1: [number, number] = [hx + 0.05, hy - 0.95], p2: [number, number] = [hx + 0.5, hy - 0.85], p3: [number, number] = [hx + 0.36, hy - 0.4];
    const b = (i: 0 | 1) => (1 - u) ** 3 * p0[i] + 3 * (1 - u) ** 2 * u * p1[i] + 3 * (1 - u) * u * u * p2[i] + u ** 3 * p3[i];
    pts.push([b(0), b(1)]);
  }
  return scaleTo(pts, 200);
}

/** Onda: tres crestas de una onda sonora que crece y se apaga. */
function onda(): [number, number][] {
  const pts: [number, number][] = [];
  for (let k = 0; k <= 60; k++) { const u = k / 60; pts.push([u * 300, -Math.sin(u * Math.PI * 6) * 55 * Math.sin(u * Math.PI)]); }
  return pts;
}

const ALL = { sol, fa, corchea, onda };

export function figure(name: Figure['name']): Figure {
  return { name, pts: ALL[name]() };
}

/** Recorre la figura por longitud de arco: devuelve la posición a la distancia `s` (px) y la longitud total. */
export function walker(pts: [number, number][]) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]));
  const total = cum[cum.length - 1]!;
  let j = 1;
  return {
    total,
    at(s: number): [number, number] {
      s = Math.max(0, Math.min(total, s));
      if (s < cum[j - 1]!) j = 1;
      while (j < cum.length - 1 && cum[j]! < s) j++;
      const a = pts[j - 1]!, b = pts[j]!;
      const u = (s - cum[j - 1]!) / Math.max(1e-6, cum[j]! - cum[j - 1]!);
      return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
    },
  };
}
