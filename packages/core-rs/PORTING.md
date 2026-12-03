# Port de @imelody/core (TS) a Rust: reglas

Objetivo: **misma lógica, mismo resultado**. La prueba es `tests/paridad.rs`: ejecuta en Rust los casos que
`paridad/generar.mjs` ejecutó en el TS real (`packages/core/dist`) y exige el mismo JSON.

## Archivos
- Cada `packages/core/src/<dir>/<archivo>.ts` → `src/<dir>/<archivo_snake>.rs` (ya existen como stub).
- Funciones expuestas por nombre de TS en `src/api/<grupo>.rs` (macro `rutas!`, ver `src/api/theory.rs`).
- Casos en `paridad/casos/<grupo>.mjs` (ver `paridad/casos/theory.mjs`); el JSON sale en `tests/paridad/<grupo>.json`.
- Catálogos grandes de datos (tablas, cancioneros): NO se reescriben a mano. Se vuelcan desde TS con
  `paridad/datos/<grupo>.mjs` (`node paridad/datos.mjs`) a `src/datos/*.json` y se cargan con `include_str!`.
- Toca solo los archivos de tu grupo. `src/lib.rs`, `src/api/mod.rs`, los `mod.rs`, `Cargo.toml` y
  `tests/paridad.rs` ya están preparados; si de verdad necesitas una dependencia nueva, dilo en tu informe.

## Tipos y JSON
- Los structs se serializan igual que los objetos de TS: `#[serde(rename_all = "camelCase")]`, `type` →
  `#[serde(rename = "type")] kind`, opcionales con `#[serde(default, skip_serializing_if = "Option::is_none")]`.
  Un `undefined` de TS y una clave ausente son lo mismo para la prueba; `null` también.
- Uniones de cadenas de TS → `enum` con `#[serde(rename_all = "camelCase")]` o `String` si son abiertas.
- `Map` de TS → `BTreeMap`/`Vec<(K,V)>` que serialice como objeto; `Set` → lista en el orden de inserción.
- Usa los tipos de `crate::theory` (`Note`/`Pitch` es el mismo struct con `octave: Option<i32>`, `Chord`, `Key`…).

## Números (lo que más se rompe)
- JS hace todo en f64. Usa `f64` para cualquier cálculo; `Float32Array` de TS → guarda `f32` pero opera en `f64`
  igual que JS (cada lectura del array convierte f32→f64, cada escritura redondea a f32).
- `Math.round(x)` de JS = `(x + 0.5).floor()` (no `f64::round`, que redondea -0.5 a -1).
- `%` de JS = `%` de Rust en f64/i32 (signo del dividendo); `rem_euclid` solo si TS hace `((x % n) + n) % n`.
- `Array.prototype.sort` es estable; con comparador `(a,b)=>a-b` usa `sort_by` + `partial_cmp` estable.
  `.sort()` sin comparador ordena como texto.
- `reduce`, `Math.max(...[])` (= -Infinity), `NaN`, `toFixed` (redondeo de JS), `parseInt`/`parseFloat`
  (prefijo válido), `String.length` (unidades UTF-16): replica el comportamiento exacto que use el código.
- NaN/±Infinity salen como `null` en el JSON de la prueba.
- Tolerancia por defecto 1e-9 relativa. Si una función acumula mucho cálculo flotante y la única diferencia
  es de redondeo, se puede relajar SOLO esa función con `export const tolerancia = { fn: 1e-6 }` en el
  archivo de casos. Nunca para tapar una diferencia de lógica.

## Casos
- Genera muchos casos de forma sistemática (combinaciones, señales sintéticas: senos, acordes, ruido con
  `createRNG` de semilla fija), incluidos bordes: vacío, un elemento, valores fuera de rango, entradas que
  hacen lanzar a TS (el caso queda `error: true` y Rust debe devolver `Err`).
- Lo que en TS no es una función simple (clases, objetos con estado, closures) se prueba con un envoltorio en
  `export const extra = { nombre: (C) => (...args) => resultado }` y la misma ruta en `src/api/<grupo>.rs`
  (p. ej. crear el objeto, alimentarlo con una secuencia y devolver todos los resultados).
- Señales de audio largas: mantén el JSON razonable (< ~5 MB por grupo); usa señales cortas o pocas.

## Comandos
```
cd packages/core && npm run build            # si cambia el TS (no debería)
cd packages/core-rs
node paridad/datos.mjs                        # si tu grupo vuelca datos
node paridad/generar.mjs <grupo>              # genera tests/paridad/<grupo>.json
PARIDAD=<grupo> cargo test --release --test paridad   # prueba solo tu grupo
cargo test --release                          # todo (antes de terminar)
```
Verifica que la prueba detecta errores: cambia algo a propósito, mira que falle y deshazlo.
