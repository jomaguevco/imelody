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

## Probar: SIN abrir nada
**Prohibido** lanzar `probar.mjs`, Edge, `vite preview`/`vite dev`, la app de escritorio o cualquier ventana o
servidor: el usuario trabaja en su PC y se quejó de las ventanas. Las pruebas las ejecuta el coordinador en una sola
instancia de la app de escritorio (`APP=9333 node probar.mjs pruebas/<seccion>.js`).

Tu parte:
- `cargo build --target wasm32-unknown-unknown` sin errores ni warnings en tus archivos; `npx tsc --noEmit` en
  `apps/studio` si tocaste `islands.tsx`.
- Escribe `pruebas/<seccion>.js` (sin ejecutarlo): interactúa con la sección (clics por DOM, `ayuda.elegir` para
  selects, `ayuda.tab`, `ayuda.seccion`, `ayuda.esperar`), devuelve lo que se pinta y, si puedes, compáralo con la
  versión React cargando `index.html` en un iframe oculto (ver `pruebas/instrumentos.js`, `pruebas/melodias.js`).
  Ojo: corre dentro de la app real (biblioteca real del usuario); no borres ni cambies datos guardados del usuario.
- **Nunca** muevas el ratón ni uses el teclado del sistema. Lo que solo funciona con hardware (micrófono, MIDI) se
  deja indicado en el informe.
