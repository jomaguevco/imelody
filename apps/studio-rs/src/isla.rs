//! Una sección que aún es React, montada dentro de la app de Rust.
use leptos::html;
use leptos::prelude::*;
use wasm_bindgen::JsValue;

use crate::js;

/// `fijas`: props que se dan una vez al montar (sobre todo funciones). `vivas`: props que se recalculan cuando
/// cambian las señales que leen y se mandan a la isla con `update`.
#[component]
pub fn Isla(
    nombre: &'static str,
    #[prop(optional)] clase: Option<&'static str>,
    #[prop(into, optional)] fijas: Option<Box<dyn Fn() -> JsValue>>,
    #[prop(into, optional)] vivas: Option<Box<dyn Fn() -> JsValue + 'static>>,
) -> impl IntoView {
    let nodo = NodeRef::<html::Div>::new();
    let isla = StoredValue::new_local(None::<JsValue>);
    let vivas = StoredValue::new_local(vivas);
    let fijas = StoredValue::new_local(fijas);

    Effect::new(move |_| {
        let Some(el) = nodo.get() else { return };
        // Lee las props vivas dentro del efecto: así se vuelve a ejecutar cuando cambian.
        let actuales = vivas.with_value(|f| f.as_ref().map(|f| f()));
        let montada = isla.with_value(|i| i.clone());
        match montada {
            None => {
                let props = fijas.with_value(|f| f.as_ref().map(|f| f())).unwrap_or_else(|| js::obj(&[]));
                if let Some(v) = &actuales {
                    let _ = js_sys::Object::assign(props.unchecked_ref::<js_sys::Object>(), v.unchecked_ref::<js_sys::Object>());
                }
                match js::call(&js::islas(), "mount", &[JsValue::from_str(nombre), el.into(), props]) {
                    Ok(i) => isla.set_value(Some(i)),
                    Err(e) => web_sys::console::error_2(&format!("isla {nombre}:").into(), &e),
                }
            }
            Some(i) => {
                if let Some(v) = actuales {
                    let _ = js::call(&i, "update", &[v]);
                }
            }
        }
    });
    on_cleanup(move || {
        if let Some(i) = isla.try_get_value().flatten() {
            let _ = js::call(&i, "unmount", &[]);
        }
    });
    view! { <div node_ref=nodo class=clase.unwrap_or("isla")></div> }
}

use wasm_bindgen::JsCast;

/// Props de una isla calculadas por un cierre.
pub fn p(f: impl Fn() -> JsValue + 'static) -> Box<dyn Fn() -> JsValue> {
    Box::new(f)
}
