//! Servicios de JS que la interfaz en Rust usa mientras no tengan port propio: el reproductor de
//! @imelody/audio (Web Audio) y el dibujo de pentagramas de @imelody/notation (VexFlow).
use serde::Serialize;
use wasm_bindgen::JsValue;

use crate::js;

pub mod reproductor {
    use imelody_core::theory::chord::Chord;
    use imelody_core::theory::note::Pitch;

    use super::*;

    fn player() -> JsValue {
        js::get(&js::islas(), "player")
    }

    /// Llama a un método del reproductor sin esperar (los errores de audio se ven en el indicador de la barra).
    fn tocar(metodo: &'static str, args: Vec<JsValue>) {
        leptos::task::spawn_local(async move {
            if let Err(e) = js::call_async(&player(), metodo, &args).await {
                web_sys::console::warn_2(&format!("reproductor.{metodo}:").into(), &e);
            }
        });
    }

    pub fn notas(alturas: &[Pitch], dur: f64) {
        tocar("playPitches", vec![js::to_js(alturas), dur.into()]);
    }
    pub fn secuencia_notas(alturas: &[Pitch], dur: f64) {
        tocar("playNoteSequence", vec![js::to_js(alturas), dur.into()]);
    }
    pub fn acorde(c: &Chord, dur: f64) {
        tocar("playChord", vec![js::to_js(c), dur.into()]);
    }
    pub fn secuencia_acordes(cs: &[Chord], dur: f64) {
        tocar("playChordSequence", vec![js::to_js(cs), dur.into()]);
    }
}

/// Dibuja alturas en un pentagrama (renderPitches de @imelody/notation).
pub fn pentagrama<T: Serialize + ?Sized>(el: &web_sys::HtmlDivElement, alturas: &T, clave: &str) {
    let notation = js::get(&js::islas(), "notation");
    let _ = js::call(&notation, "renderPitches", &[el.into(), js::to_js(alturas), js::obj(&[("clef", clave.into())])]);
}
