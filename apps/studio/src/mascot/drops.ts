/**
 * Gotas del menú de Dyli (19-nov: el usuario eligió «gotas que brotan de él»). El menú (DesktopBuddy) dice dónde va
 * cada opción y si está abierto; el orbe (Orb.tsx/orbGL.ts) pinta las gotas en su mismo lienzo WebGL, con el mismo
 * agua, brotando de su cuerpo con un hilo que se rompe, flotando y volviendo a absorberse al cerrar.
 *
 * Coordenadas: píxeles CSS desde el centro de la caja del orbe, y hacia ABAJO (como en CSS). r = radio en px.
 * Se llama solo cuando algo cambia (abrir/cerrar, ratón encima, activa), nunca por fotograma.
 */
export interface Drop {
  x: number;
  y: number;
  r: number;
}

export const MAX_DROPS = 12;

export const dropsState = {
  list: [] as Drop[],
  open: false,
  hover: -1,
  active: [] as number[],
  /** Cambia cada vez que se llama a setDrops (el orbe sabe cuándo empezó a abrirse/cerrarse). */
  at: 0,
  /** Lo que pinta el orbe en cada fotograma (18-nov: los iconos van montados en su gota): desplazamiento del icono
   *  respecto a su sitio (px CSS, y abajo), escala, giro (grados) y opacidad. Lo escribe Orb.tsx, lo lee el menú. */
  live: [] as { dx: number; dy: number; s: number; rot: number; o: number }[],
  /** Desplazamiento (px) para que los botones sigan a las gotas fijas en la pantalla. */
  shift: { x: 0, y: 0 },
};

export function setDrops(list: Drop[], open: boolean, hover = -1, active: number[] = []): void {
  const wasOpen = dropsState.open;
  dropsState.list = list.slice(0, MAX_DROPS);
  dropsState.open = open;
  dropsState.hover = hover;
  dropsState.active = active;
  if (wasOpen !== open) dropsState.at = performance.now();
}
