//! Acceso a los servicios de JS que aún no están en Rust (`window.imelodyIslands`, ver apps/studio/src/islands.tsx)
//! y al almacenamiento local.
use js_sys::{Array, Function, Object, Reflect};
use serde::Serialize;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;

pub fn window() -> web_sys::Window {
    web_sys::window().expect("sin ventana")
}

/// `window.imelodyIslands`.
pub fn islas() -> JsValue {
    Reflect::get(&window(), &"imelodyIslands".into()).unwrap_or(JsValue::UNDEFINED)
}

pub fn get(obj: &JsValue, campo: &str) -> JsValue {
    Reflect::get(obj, &campo.into()).unwrap_or(JsValue::UNDEFINED)
}

/// `obj.metodo(...args)`; los errores de JS se devuelven, no se lanzan.
pub fn call(obj: &JsValue, metodo: &str, args: &[JsValue]) -> Result<JsValue, JsValue> {
    let f: Function = get(obj, metodo).dyn_into().map_err(|_| JsValue::from_str(&format!("no existe {metodo}")))?;
    let a: Array = args.iter().cloned().collect();
    f.apply(obj, &a)
}

/// Igual que `call` pero esperando la promesa.
pub async fn call_async(obj: &JsValue, metodo: &str, args: &[JsValue]) -> Result<JsValue, JsValue> {
    let r = call(obj, metodo, args)?;
    match r.dyn_into::<js_sys::Promise>() {
        Ok(p) => wasm_bindgen_futures::JsFuture::from(p).await,
        Err(v) => Ok(v),
    }
}

/// Valor de Rust → objeto de JS con la misma forma que el JSON (objetos planos, no `Map`).
pub fn to_js<T: Serialize + ?Sized>(v: &T) -> JsValue {
    v.serialize(&serde_wasm_bindgen::Serializer::json_compatible()).unwrap_or(JsValue::NULL)
}

/// Objeto de props para una isla: `[(clave, valor)]`.
pub fn obj(pares: &[(&str, JsValue)]) -> JsValue {
    let o = Object::new();
    for (k, v) in pares {
        let _ = Reflect::set(&o, &(*k).into(), v);
    }
    o.into()
}

/// Función de JS que llama a un cierre de Rust (vive mientras viva la página: se crean al montar).
pub fn cb0(f: impl Fn() + 'static) -> JsValue {
    Closure::<dyn Fn()>::new(f).into_js_value()
}

pub fn cb1(f: impl Fn(JsValue) + 'static) -> JsValue {
    Closure::<dyn Fn(JsValue)>::new(f).into_js_value()
}

pub fn cb2(f: impl Fn(JsValue, JsValue) + 'static) -> JsValue {
    Closure::<dyn Fn(JsValue, JsValue)>::new(f).into_js_value()
}

pub fn storage_get(clave: &str) -> Option<String> {
    window().local_storage().ok().flatten()?.get_item(clave).ok().flatten()
}

pub fn storage_set(clave: &str, valor: &str) {
    if let Some(s) = window().local_storage().ok().flatten() {
        let _ = s.set_item(clave, valor);
    }
}

#[allow(dead_code)]
pub fn cb3(f: impl Fn(JsValue, JsValue, JsValue) + 'static) -> JsValue {
    Closure::<dyn Fn(JsValue, JsValue, JsValue)>::new(f).into_js_value()
}

/// Valor de JS → JSON (para guardarlo en señales de Rust). `undefined` → null.
pub fn to_js_value(v: &JsValue) -> serde_json::Value {
    serde_wasm_bindgen::from_value(v.clone()).unwrap_or(serde_json::Value::Null)
}

/// Un número como lo escribe `String(n)` en JS (sin «.0» en los enteros, mismos decimales).
/// Ojo: `JsString::from(JsValue número)` no convierte: solo cambia el tipo y luego falla al pasarlo a `String`.
pub fn numero_texto(v: f64) -> String {
    js_sys::Number::from(v).to_string_with_radix(10).map(String::from).unwrap_or_else(|_| v.to_string())
}

/// `String(v)` de JS para cualquier valor (errores, números, objetos…).
pub fn string_js(v: &JsValue) -> String {
    if let Some(t) = v.as_string() {
        return t;
    }
    let f: js_sys::Function = js_sys::Reflect::get(&js_sys::global(), &JsValue::from_str("String")).map(Into::into).unwrap_or_else(|_| js_sys::Function::new_no_args(""));
    f.call1(&JsValue::NULL, v).ok().and_then(|t| t.as_string()).unwrap_or_default()
}

/// `Array.from(v)` sin lanzar con `null`/`undefined` (lista vacía): lo que llega de los puentes de JS puede faltar.
pub fn lista(v: &JsValue) -> Array {
    if v.is_null() || v.is_undefined() { Array::new() } else { Array::from(v) }
}
