import { useCallback, useRef, useState } from 'react';

export interface HistoryControls<T> {
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  /** Sustituye el valor y vacía el historial (p. ej. al abrir/crear documento). */
  reset: (value: T) => void;
}

export type SetValue<T> = (next: T | ((prev: T) => T)) => void;

const LIMIT = 100;

/**
 * Estado con historial de deshacer/rehacer, con la misma API que `useState`
 * (acepta valor o función actualizadora).
 *
 * Los cambios que ocurren muy seguidos (dentro de `coalesceMs`) se agrupan en
 * un único paso de deshacer: así escribir en un campo o arrastrar un deslizador
 * no llena el historial, pero acciones separadas por una pausa sí quedan como
 * pasos independientes.
 */
export function useHistory<T>(
  initial: T | (() => T),
  coalesceMs = 500,
): [T, SetValue<T>, HistoryControls<T>] {
  const [hist, setHist] = useState<{ past: T[]; present: T; future: T[] }>(() => ({
    past: [],
    present: typeof initial === 'function' ? (initial as () => T)() : initial,
    future: [],
  }));
  const lastCommitRef = useRef(0);

  const set = useCallback<SetValue<T>>((next) => {
    setHist((h) => {
      const value = typeof next === 'function' ? (next as (p: T) => T)(h.present) : next;
      if (Object.is(value, h.present)) return h;
      const now = performance.now();
      const coalesce = h.past.length > 0 && now - lastCommitRef.current < coalesceMs;
      lastCommitRef.current = now;
      if (coalesce) {
        // Agrupa con el paso anterior: cambia el presente sin apilar.
        return { past: h.past, present: value, future: [] };
      }
      const past = h.past.length >= LIMIT ? h.past.slice(h.past.length - LIMIT + 1) : h.past;
      return { past: [...past, h.present], present: value, future: [] };
    });
  }, [coalesceMs]);

  const undo = useCallback(() => {
    setHist((h) => {
      if (h.past.length === 0) return h;
      const previous = h.past[h.past.length - 1]!;
      return { past: h.past.slice(0, -1), present: previous, future: [h.present, ...h.future] };
    });
    lastCommitRef.current = 0; // el próximo cambio no se agrupa con lo restaurado
  }, []);

  const redo = useCallback(() => {
    setHist((h) => {
      if (h.future.length === 0) return h;
      const next = h.future[0]!;
      return { past: [...h.past, h.present], present: next, future: h.future.slice(1) };
    });
    lastCommitRef.current = 0;
  }, []);

  const reset = useCallback((value: T) => {
    setHist({ past: [], present: value, future: [] });
    lastCommitRef.current = 0;
  }, []);

  return [
    hist.present,
    set,
    { undo, redo, canUndo: hist.past.length > 0, canRedo: hist.future.length > 0, reset },
  ];
}
