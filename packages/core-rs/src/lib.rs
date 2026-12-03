//! iMelody core en Rust: la misma lógica que `@imelody/core` (TypeScript), con pruebas de paridad
//! (paridad/ genera los casos ejecutando el TS real; tests/paridad.rs exige el mismo resultado).
//!
//! Cada módulo replica la ruta de su archivo TS (theory/note.ts → theory/note.rs). `api::call` expone
//! todo por nombre de función de TS con argumentos JSON: lo usan las pruebas y el puente WASM.
pub mod analysis;
pub mod api;
pub mod melody;
pub mod score;
pub mod song;
pub mod songs;
pub mod tab;
pub mod theory;

#[cfg(feature = "wasm")]
mod wasm {
    use wasm_bindgen::prelude::*;

    /// `call("transpose", "[{...}, {...}]")` → JSON del resultado, como la función de @imelody/core.
    #[wasm_bindgen]
    pub fn call(nombre: &str, args_json: &str) -> Result<String, JsError> {
        let args: Vec<serde_json::Value> = serde_json::from_str(args_json).map_err(|e| JsError::new(&e.to_string()))?;
        let r = crate::api::call(nombre, &args).map_err(|e| JsError::new(&e))?;
        Ok(r.to_string())
    }
}
