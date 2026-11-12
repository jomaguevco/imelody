/**
 * Barras y agujas que se mueven fluidas a la frecuencia de la pantalla, sin trabajo por fotograma.
 *
 * Antes cada barra cambiaba `width` o `left` cuando llegaba una lectura de audio (unas pocas veces por segundo):
 * la aguja iba a saltos y cada cambio obligaba a recalcular la maquetación. Ahora React solo da el valor objetivo y
 * cada cambio lanza una animación de `transform` (Web Animations) desde donde esté la barra en ese instante hasta
 * el nuevo valor. La interpola el compositor (la tarjeta gráfica) en cada fotograma: el hilo principal no hace nada
 * entre lecturas, y la animación nueva arranca justo donde iba la anterior (sin saltos).
 */
import { useLayoutEffect, useRef } from 'react';

type Mode = 'fill' | 'pos';
interface Item {
  el: HTMLElement;
  mode: Mode;
  from: number;
  to: number;
  anim: Animation | null;
  /** Ancho de la caja (px) para las agujas; lo actualiza un ResizeObserver, nunca se lee en cada fotograma. */
  w: number;
}

/** Duración de cada tramo: un poco más que el intervalo entre lecturas, para que nunca se pare a medio camino. */
const DUR = 160;

const fmt = (it: Item, v: number): string =>
  it.mode === 'fill' ? `translate3d(${((v - 1) * 100).toFixed(3)}%,0,0)` : `translate3d(${(v * it.w).toFixed(2)}px,0,0)`;

/** Dónde está ahora la barra (según el progreso real, ya con la curva, de su animación). */
function current(it: Item): number {
  const p = it.anim?.effect?.getComputedTiming().progress;
  return p == null ? it.to : it.from + (it.to - it.from) * p;
}

function moveTo(it: Item, v: number): void {
  const c = current(it);
  it.anim?.cancel();
  it.from = c;
  it.to = v;
  it.el.style.transform = fmt(it, v);
  it.anim = it.el.animate([{ transform: fmt(it, c) }, { transform: fmt(it, v) }], { duration: DUR, easing: 'cubic-bezier(0.25, 0.6, 0.35, 1)' });
}

function useSmooth(value: number, mode: Mode) {
  const ref = useRef<HTMLElement | null>(null);
  const item = useRef<Item | null>(null);
  const v = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const it: Item = { el, mode, from: v, to: v, anim: null, w: el.parentElement?.clientWidth ?? 0 };
    item.current = it;
    el.style.transform = fmt(it, v);
    const ro = mode === 'pos' && el.parentElement ? new ResizeObserver(([e]) => {
      it.w = e!.contentRect.width;
      it.anim?.cancel();
      it.anim = null;
      it.from = it.to;
      el.style.transform = fmt(it, it.to);
    }) : null;
    if (ro) ro.observe(el.parentElement!);
    return () => {
      ro?.disconnect();
      it.anim?.cancel();
      item.current = null;
    };
    // Solo al montar: los cambios de valor van abajo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);
  useLayoutEffect(() => {
    const it = item.current;
    if (!it || Math.abs(it.to - v) < 1e-4) return;
    moveTo(it, v);
  }, [v]);
  return ref;
}

const FILL_STYLE = { display: 'block', width: '100%', height: '100%', willChange: 'transform', transition: 'none' } as const;

/** Barra de relleno (0-1). Su caja debe tener `overflow: hidden`. */
export function SmoothFill({ value, className, as = 'i' }: { value: number; className?: string; as?: 'i' | 'span' | 'b' }) {
  const ref = useSmooth(value, 'fill');
  const Tag = as;
  return <Tag ref={ref as never} className={className} style={FILL_STYLE} />;
}

/**
 * Aguja o marcador en una posición (0 = izquierda, 1 = derecha) de su caja (`position: relative`). Se desplaza en
 * píxeles (el ancho de la caja se mide solo al cambiar de tamaño), sin salirse de la caja ni crear barras de scroll.
 */
export function SmoothPos({ value, className }: { value: number; className?: string }) {
  const ref = useSmooth(value, 'pos');
  return <i ref={ref as never} className={className} style={{ left: 0, transition: 'none', willChange: 'transform' }} />;
}
