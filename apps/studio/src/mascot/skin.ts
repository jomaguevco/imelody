/**
 * Variantes de Dyli (18-nov): Dyli es un orbe sonoro; cada variante es un color de cristal y de luz. El sonido va
 * aparte: paquetes de sonido (soundPack.ts). Sustituyen al pollito, zorro, pavo real y oso (el usuario pidió rehacerlos en el
 * nuevo estilo). Se elige en el panel de Dyli y se recuerda; todos los Dyli de la app y del escritorio la comparten.
 */
import type { OrbPalette } from './orbGL';

export type DyliSkin = 'pearl' | 'amber' | 'aurora' | 'ruby';

export const DYLI_SKINS: { id: DyliSkin; label: string; hint: string; tone: string }[] = [
  { id: 'pearl', label: 'Perla', hint: 'Cristal grafito con luz perla', tone: 'Grafito y perla' },
  { id: 'amber', label: 'Ámbar', hint: 'Del color de la madera de un violín', tone: 'Madera de violín' },
  { id: 'aurora', label: 'Aurora', hint: 'Lila y turquesa, como una aurora', tone: 'Lila y turquesa' },
  { id: 'ruby', label: 'Rubí', hint: 'Rojo profundo', tone: 'Rojo profundo' },
];

/** Colores de cada variante (lineales 0-1): cuerpo de cristal, filo iridiscente (dos tonos) y luz de las ondas. */
export const SKIN_PALETTE: Record<DyliSkin, OrbPalette> = {
  // oil = óleo pastel del interior (18-nov): hondo, A, B, C, crema.
  pearl: { body: [0.075, 0.07, 0.072], rimA: [0.86, 0.81, 0.98], rimB: [0.76, 0.94, 0.88], line: [1, 0.99, 0.97],
    oil: [[0.62, 0.58, 0.82], [1.0, 0.76, 0.66], [0.68, 0.8, 1.0], [0.68, 0.95, 0.85], [1.0, 0.97, 0.93]] },
  amber: { body: [0.1, 0.06, 0.035], rimA: [1.0, 0.66, 0.32], rimB: [1.0, 0.86, 0.6], line: [1, 0.93, 0.8],
    oil: [[0.78, 0.5, 0.36], [1.0, 0.72, 0.45], [1.0, 0.84, 0.62], [0.98, 0.62, 0.58], [1.0, 0.96, 0.88]] },
  aurora: { body: [0.05, 0.05, 0.09], rimA: [0.66, 0.5, 1.0], rimB: [0.36, 0.95, 0.82], line: [0.92, 0.96, 1],
    oil: [[0.5, 0.44, 0.86], [0.72, 0.6, 1.0], [0.5, 0.92, 0.86], [0.62, 0.8, 1.0], [0.95, 0.97, 1.0]] },
  ruby: { body: [0.1, 0.03, 0.04], rimA: [1.0, 0.36, 0.4], rimB: [1.0, 0.72, 0.62], line: [1, 0.9, 0.88],
    oil: [[0.72, 0.36, 0.46], [1.0, 0.56, 0.58], [1.0, 0.76, 0.66], [0.9, 0.62, 0.86], [1.0, 0.95, 0.93]] },
};

const KEY = 'imelody.dyli.skin';
const EVT = 'imelody-dyli-skin';
/** Los trajes de antes pasan a su variante (mismo instrumento). */
const LEGACY: Record<string, DyliSkin> = { chick: 'pearl', fox: 'amber', peacock: 'aurora', bear: 'ruby' };
let current: DyliSkin | null = null;

function parse(v: string | null): DyliSkin {
  if (v && DYLI_SKINS.some((s) => s.id === v)) return v as DyliSkin;
  return (v && LEGACY[v]) || 'pearl';
}

export function getDyliSkin(): DyliSkin {
  if (current) return current;
  try {
    current = parse(localStorage.getItem(KEY));
  } catch {
    current = 'pearl';
  }
  return current;
}

export function setDyliSkin(s: DyliSkin): void {
  current = s;
  try {
    localStorage.setItem(KEY, s);
  } catch {
    /* solo esta sesión */
  }
  window.dispatchEvent(new CustomEvent(EVT));
}

export function onDyliSkin(fn: () => void): () => void {
  // Otra ventana (el Dyli del escritorio) también se entera por el almacenamiento compartido.
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) {
      current = null;
      fn();
    }
  };
  window.addEventListener(EVT, fn);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(EVT, fn);
    window.removeEventListener('storage', onStorage);
  };
}
