//! Interfaz de iMelody en Rust (Leptos, se compila a WASM). Las secciones que aún no están portadas se montan
//! como islas de React (apps/studio/src/islands.tsx); cada una que se porta pasa a ser un componente de aquí.
mod app;
mod ctx;
mod isla;
mod js;
mod secciones;
mod servicios;

use wasm_bindgen::prelude::*;

#[wasm_bindgen(start)]
pub fn arrancar() {
    console_error_panic_hook::set_once();
    let raiz = js::window().document().and_then(|d| d.get_element_by_id("root")).expect("falta #root");
    leptos::mount::mount_to(raiz.unchecked_into(), app::App).forget();
}
