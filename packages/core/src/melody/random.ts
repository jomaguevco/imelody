/**
 * Generador de números pseudoaleatorios con semilla (mulberry32).
 *
 * Usar una semilla hace que la generación de melodías sea reproducible:
 * la misma semilla + mismos parámetros = misma melodía. Imprescindible para
 * poder "guardar" una idea generada y para testear de forma determinista.
 */

export interface RNG {
  /** Float en [0, 1). */
  next(): number;
  /** Entero en [min, max] inclusive. */
  int(min: number, max: number): number;
  /** Elige un elemento al azar. */
  pick<T>(arr: readonly T[]): T;
  /** Elige un índice según pesos (no normalizados). */
  weighted(weights: number[]): number;
  /** true con probabilidad p. */
  chance(p: number): boolean;
}

export function createRNG(seed = 1): RNG {
  let a = seed >>> 0 || 1;
  const next = (): number => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min, max) => Math.floor(next() * (max - min + 1)) + min,
    pick: (arr) => arr[Math.floor(next() * arr.length)]!,
    weighted: (weights) => {
      const total = weights.reduce((s, w) => s + Math.max(0, w), 0);
      if (total <= 0) return 0;
      let r = next() * total;
      for (let i = 0; i < weights.length; i++) {
        r -= Math.max(0, weights[i]!);
        if (r < 0) return i;
      }
      return weights.length - 1;
    },
    chance: (p) => next() < p,
  };
}
