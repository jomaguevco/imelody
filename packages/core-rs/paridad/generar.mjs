// Ejecuta el TS real de @imelody/core con los casos de paridad/casos/*.mjs y guarda lo que devuelve en
// tests/paridad/<modulo>.json. La prueba de Rust (tests/paridad.rs) exige exactamente lo mismo.
//
// Cada archivo de casos: export default (C) => [[nombreFuncion, ...args], ...]
// y opcionalmente export const extra = { nombre: (C) => (...args) => valor } para lo que no es una
// función simple de @imelody/core (p. ej. la secuencia de un RNG, que en TS es un objeto con métodos),
// y export const tolerancia = { nombre: 1e-6 } para relajar la comparación numérica de una función
// (solo cuando la diferencia es de redondeo de coma flotante, nunca para tapar un error de lógica).
// Uso: node paridad/generar.mjs [modulo]   (antes: npm run build en packages/core)
import fs from 'node:fs';
import * as C from '../../core/dist/index.js';

/** JSON como lo vería la app: Map → objeto, Set → lista, undefined → null, NaN/±Infinity → null. */
export function normal(v) {
  return JSON.parse(
    JSON.stringify(v === undefined ? null : v, (_k, x) => {
      if (x instanceof Map) return Object.fromEntries(x);
      if (x instanceof Set) return [...x];
      if (x instanceof Float32Array || x instanceof Float64Array || x instanceof Int16Array || x instanceof Uint8Array) return [...x];
      if (typeof x === 'number' && !Number.isFinite(x)) return null;
      if (typeof x === 'function') return undefined;
      return x;
    }),
  );
}

const solo = process.argv[2];
const dir = new URL('./casos/', import.meta.url);
const out = new URL('../tests/paridad/', import.meta.url);
fs.mkdirSync(out, { recursive: true });
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.mjs')).sort()) {
  const nombre = f.replace(/\.mjs$/, '');
  if (solo && solo !== nombre) continue;
  const mod = await import(new URL(f, dir));
  const extra = mod.extra ?? {};
  const casos = mod.default(C);
  const res = [];
  let errores = 0;
  for (const [fn, ...args] of casos) {
    const impl = extra[fn] ? extra[fn](C) : C[fn];
    if (impl === undefined) throw new Error(`${f}: ${fn} no existe en @imelody/core`);
    const entrada = normal(args);
    let r;
    try {
      r = typeof impl === 'function' ? { out: normal(impl(...args)) } : { out: normal(impl) };
    } catch {
      r = { error: true };
      errores++;
    }
    const tol = mod.tolerancia?.[fn];
    res.push({ f: fn, args: entrada, ...r, ...(tol ? { tol } : {}) });
  }
  fs.writeFileSync(new URL(`${nombre}.json`, out), JSON.stringify(res));
  console.log(`${nombre}: ${res.length} casos (${errores} con error esperado)`);
}
