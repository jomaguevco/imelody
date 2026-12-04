//! Lo que «Tocar libre» aún usa de JS (`imelodyIslands.escuchar`, ver apps/studio/src/islands.tsx): la entrada de
//! audio (LiveInput de @imelody/audio), la toma con metrónomo, los MIDI, FL Studio y el volumen.
use std::cell::RefCell;

use serde::Serialize;
use wasm_bindgen::JsValue;

use crate::js;

thread_local! {
    static PUENTE: RefCell<Option<JsValue>> = const { RefCell::new(None) };
}

/// El puente ya cargado (o `undefined` si aún no: se carga al montar la sección).
pub fn ya() -> JsValue {
    PUENTE.with(|p| p.borrow().clone()).unwrap_or(JsValue::UNDEFINED)
}

/// Carga (una vez) el puente.
pub async fn puente() -> JsValue {
    if let Some(p) = PUENTE.with(|p| p.borrow().clone()) {
        return p;
    }
    let p = js::call_async(&js::islas(), "escuchar", &[]).await.unwrap_or(JsValue::UNDEFINED);
    if !p.is_undefined() {
        PUENTE.with(|c| *c.borrow_mut() = Some(p.clone()));
    }
    p
}

/// `puente.metodo(...args)` sin esperar.
pub fn llamar(metodo: &str, args: &[JsValue]) -> Result<JsValue, JsValue> {
    js::call(&ya(), metodo, args)
}

/// `puente.metodo(...args)` esperando la promesa.
pub async fn esperar(metodo: &str, args: &[JsValue]) -> Result<JsValue, JsValue> {
    let p = puente().await;
    js::call_async(&p, metodo, args).await
}

/// `window.imelodyDesktop` (la app de escritorio) o `None` en el navegador.
pub fn escritorio() -> Option<JsValue> {
    let d = js::get(&js::window(), "imelodyDesktop");
    (!d.is_undefined() && !d.is_null()).then_some(d)
}

/// El reproductor compartido (`usePlayer()`).
pub fn player() -> JsValue {
    js::get(&js::islas(), "player")
}

/// `player.metodo(...)` sin esperar; los errores van a `error` (como `.catch((e) => onError?.(…))`).
pub fn tocar(metodo: &'static str, args: Vec<JsValue>, error: Option<std::rc::Rc<dyn Fn(String)>>) {
    leptos::task::spawn_local(async move {
        if let Err(e) = js::call_async(&player(), metodo, &args).await {
            if let Some(f) = error {
                f(super::super::comun::mensaje_error(&e, || super::super::comun::texto_js(&e)));
            }
        }
    });
}

pub fn parar_player() {
    let _ = js::call(&player(), "stop", &[]);
}

/// Valor de Rust → JS (objetos planos).
pub fn a_js<T: Serialize + ?Sized>(v: &T) -> JsValue {
    js::to_js(v)
}

/// `JSON.stringify` de un valor de Rust pasado por JS (números como los escribe JS: 4, no 4.0).
pub fn json_js<T: Serialize + ?Sized>(v: &T) -> String {
    js_sys::JSON::stringify(&js::to_js(v)).ok().and_then(|s| s.as_string()).unwrap_or_else(|| "null".into())
}

/// `{ ok, message, path }` de sendToFlStudio / saveMidi.
pub struct Resultado {
    pub ok: bool,
    pub message: Option<String>,
    pub path: Option<String>,
}

pub fn resultado(v: &JsValue) -> Resultado {
    Resultado {
        ok: js::get(v, "ok").as_bool().unwrap_or(false),
        message: js::get(v, "message").as_string(),
        path: js::get(v, "path").as_string(),
    }
}

/// `sendToFlStudio(bytes, nombre)` (desktop.ts).
pub async fn a_fl_studio(bytes: JsValue, nombre: &str) -> Resultado {
    match esperar("sendToFlStudio", &[bytes, nombre.into()]).await {
        Ok(v) => resultado(&v),
        Err(e) => Resultado { ok: false, message: Some(super::super::comun::mensaje_error(&e, || super::super::comun::texto_js(&e))), path: None },
    }
}

/// `guitarVoicing(acorde, tocadas)` (flScript.ts).
pub fn voicing(c: &imelody_core::theory::chord::Chord, played: &[i32]) -> JsValue {
    llamar("guitarVoicing", &[a_js(c), a_js(played)]).unwrap_or(JsValue::NULL)
}
