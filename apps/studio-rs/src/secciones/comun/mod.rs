//! Piezas que comparten varias secciones en Rust: el reproductor, dibujar melodías, exportarlas, leer archivos y el
//! teclado MIDI (`midi`).
pub mod midi;

use imelody_core::melody::generator::Melody;
use wasm_bindgen::{JsCast, JsValue};

use crate::js;

/// El reproductor compartido de @imelody/audio (`usePlayer()`).
pub fn player() -> JsValue {
    js::get(&js::islas(), "player")
}

/// Dibuja una melodía (renderMelody de @imelody/notation) en clave de sol.
pub fn pintar_melodia(el: &web_sys::HtmlDivElement, m: &Melody) {
    let notation = js::get(&js::islas(), "notation");
    let _ = js::call(&notation, "renderMelody", &[el.into(), js::to_js(m), js::obj(&[("clef", "treble".into())])]);
}

/// `e instanceof Error ? e.message : otro` (lo que React pasaba a `onError`).
pub fn mensaje_error(e: &JsValue, otro: impl FnOnce() -> String) -> String {
    if e.is_instance_of::<js_sys::Error>() {
        js::get(e, "message").as_string().unwrap_or_default()
    } else {
        otro()
    }
}

/// `String(e)`.
pub fn texto_js(e: &JsValue) -> String {
    js_sys::JsString::from(e.clone()).into()
}

/// melodyToMidi, downloadMidi, renderMelodyToWav y downloadWav de @imelody/audio.
pub async fn exportador() -> Result<JsValue, JsValue> {
    js::call_async(&js::islas(), "melodyExport", &[]).await
}

/// midiToMelody, songToMidi, renderSongToWav y MINILAB3 de @imelody/audio, y sendToFlStudio (ver islands.tsx).
pub async fn audio_extra() -> Result<JsValue, JsValue> {
    js::call_async(&js::islas(), "audioExtra", &[]).await
}

/// El primer archivo elegido en un `<input type="file">` (y lo vacía, como `e.target.value = ''`).
pub fn archivo_elegido(ev: &web_sys::Event) -> Option<web_sys::File> {
    let input: web_sys::HtmlInputElement = ev.target()?.dyn_into().ok()?;
    let f = input.files().and_then(|l| l.get(0));
    input.set_value("");
    f
}

/// Bytes de un archivo (`Uint8Array`).
pub async fn leer_bytes(f: &web_sys::File) -> Result<JsValue, JsValue> {
    let buf = wasm_bindgen_futures::JsFuture::from(f.array_buffer()).await?;
    Ok(js_sys::Uint8Array::new(&buf).into())
}
