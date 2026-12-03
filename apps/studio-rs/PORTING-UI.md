# Port de la interfaz (React → Leptos): reglas

La app de Rust (`apps/studio-rs`, Leptos 0.8 CSR → WASM) ya tiene la barra, el menú y la navegación. Cada sección
vive en `src/secciones/<seccion>.rs`; las que no están portadas montan su componente de React como **isla**
(`apps/studio/src/islands.tsx`). Portar una sección = reemplazar el cuerpo de su archivo por el componente en Rust.
Ejemplo terminado: `src/secciones/escalas.rs` (port de `ScalePanel.tsx`).

## Qué tiene que salir igual
- **Mismo HTML y mismas clases CSS** que el componente de React (`apps/studio/src/styles.css` y `midi.css` siguen
  siendo el estilo): la sección debe verse idéntica. Mismos textos (en español, con sus tildes), títulos, `title`,
  `aria-*`, orden de los elementos.
- **Mismo comportamiento**: estados iniciales, lo que se guarda en `localStorage` (mismas claves, mismo formato: otras
  secciones y la versión React los leen), atajos de teclado, lo que suena.
- Los subcomponentes que solo usa tu sección se portan dentro de tu archivo (o en `src/secciones/<seccion>/…` si es
  grande: entonces convierte `<seccion>.rs` en `<seccion>/mod.rs`). Si un subcomponente lo comparten otras secciones
  aún en React, pórtalo para la tuya y deja el `.tsx` como está.

## Lógica y servicios
- Teoría, análisis, canciones, tablaturas, partituras: **`imelody-core` en Rust** (`packages/core-rs`, mismas
  funciones que `@imelody/core` con nombres snake_case; la equivalencia está probada con ~16 000 casos). Nunca llames
  a `@imelody/core` de JS desde Rust.
- Lo que aún es JS se usa por el puente `window.imelodyIslands` (ver `src/js.rs`, `src/servicios.rs`):
  `player` (@imelody/audio: `playPitches`, `playChord`, `playNoteSequence`, `playChordSequence`, metrónomo, …),
  `notation` (pentagramas VexFlow), `getMyInstrument`/`setMyInstrument`, volumen, `mascotBeat`. Si tu sección
  necesita algo más de JS (un hook de React como `useInstrumentInput`, `useMidiKeyboard`, `live-input`…), **no lo
  reescribas a medias**: expón lo mínimo en `islands.tsx` (una función o clase sin React) y llámalo desde Rust. Añade
  en `islands.tsx` solo líneas nuevas al final del objeto `islas` (así las fusiones no chocan).
- Estado compartido: `Ctx` (`src/ctx.rs`): tonalidad, tempo, compás, instrumento del usuario, navegación y peticiones
  entre secciones (`ctx.ir`, `ctx.abrir_partitura`, `ctx.abrir_explorar`, `ctx.elegir_clave`, `ctx.error`…).
- `web-sys`: si necesitas features nuevas, añádelas a la lista de `Cargo.toml` (solo añadir).

## Leptos 0.8 (lo que más tropieza)
- En atributos del `view!`, un cierre con `if` va entre llaves: `class=move || { if x { "a" } else { "b" } }`.
- Nada de `as` en atributos; para props de islas usa `p(move || …)`.
- Valores de JS (`JsValue`) en `StoredValue::new_local`, no en señales.
- Señales que cambian desde JS (callbacks de audio/MIDI): `js::cb1(move |v| señal.set(...))`.

## Probar (obligatorio, sin tocar la pantalla del usuario)
```
cd apps/studio-rs && ./build.sh            # WASM → apps/studio/public/ui-rs
cd ../studio && npx vite build             # dist/ con rs.html
cd ../studio-rs && node probar.mjs pruebas/<seccion>.js
```
`probar.mjs` abre `rs.html` en un Edge **headless** con perfil temporal y su propio puerto (puedes pasar uno:
`node probar.mjs prueba.js 4711`) y ejecuta tu script (ver `pruebas/escalas.js`, `pruebas/humo.js`). Escribe
`pruebas/<seccion>.js`: interactúa con la sección (clics por DOM, `ayuda.elegir` para selects), comprueba lo que se
pinta y que `errores` quede vacío. Compara con la versión React: `rs.html` con tu sección y la isla original se
pueden ver lado a lado cambiando temporalmente `abierta()`… o más simple, abre `index.html` (la app React entera) en
otra prueba y compara textos/estructura. **Nunca** muevas el ratón ni uses el teclado del sistema; nada de
herramientas que controlen el escritorio. Lo que solo funciona en la app de escritorio (micrófono, ventana de Dyli,
archivos) se deja indicado en el informe para probarlo en la app.

Al terminar: `pruebas/humo.js` también debe pasar (todas las secciones pintan, 0 errores), y `cargo build` sin
warnings en tus archivos.
