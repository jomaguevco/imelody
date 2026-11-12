/**
 * ¿Se ve este elemento? Para que las animaciones que siguen a la canción (tablaturas, partituras, el
 * piano) no trabajen en cada fotograma cuando están fuera de la vista o dentro de un apartado
 * plegado: medido en la app, una tablatura escondida se llevaba el 10 % de la CPU mientras cantabas.
 * Devuelve una referencia (no un estado) para leerla en el bucle de dibujo sin volver a pintar React.
 */
import { type RefObject, useEffect, useRef } from 'react';

export function useOnScreen(ref: RefObject<Element | null>, margin = '200px'): RefObject<boolean> {
  const visible = useRef(true);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) visible.current = e.isIntersecting;
      },
      { rootMargin: margin },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ref, margin]);
  return visible;
}
