//! Barras y agujas que se mueven fluidas (port de SmoothBar.tsx): cada valor nuevo lanza una animación de
//! `transform` (Web Animations) desde donde esté la barra hasta el valor; la interpola el compositor.
use leptos::html;
use leptos::prelude::*;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;

use crate::js;

/// Duración de cada tramo: un poco más que el intervalo entre lecturas.
const DUR: f64 = 160.0;

#[derive(Clone, Copy, PartialEq)]
enum Modo {
    Fill,
    Pos,
}

struct Item {
    el: web_sys::HtmlElement,
    modo: Modo,
    from: f64,
    to: f64,
    anim: Option<JsValue>,
    w: f64,
}

fn fmt(it: &Item, v: f64) -> String {
    match it.modo {
        Modo::Fill => format!("translate3d({:.3}%,0,0)", (v - 1.0) * 100.0),
        Modo::Pos => format!("translate3d({:.2}px,0,0)", v * it.w),
    }
}

/// Dónde está ahora la barra (según el progreso real de su animación).
fn actual(it: &Item) -> f64 {
    let p = it.anim.as_ref().and_then(|a| {
        let efecto = js::get(a, "effect");
        if efecto.is_null() || efecto.is_undefined() {
            return None;
        }
        js::call(&efecto, "getComputedTiming", &[]).ok().and_then(|t| js::get(&t, "progress").as_f64())
    });
    match p {
        Some(p) => it.from + (it.to - it.from) * p,
        None => it.to,
    }
}

fn cancelar(it: &Item) {
    if let Some(a) = &it.anim {
        let _ = js::call(a, "cancel", &[]);
    }
}

fn poner(it: &Item, v: f64) {
    let _ = it.el.style().set_property("transform", &fmt(it, v));
}

fn mover(it: &mut Item, v: f64) {
    let c = actual(it);
    cancelar(it);
    it.from = c;
    it.to = v;
    poner(it, v);
    let frames = js_sys::Array::of2(&js::obj(&[("transform", fmt(it, c).into())]), &js::obj(&[("transform", fmt(it, v).into())]));
    let opciones = js::obj(&[("duration", DUR.into()), ("easing", "cubic-bezier(0.25, 0.6, 0.35, 1)".into())]);
    it.anim = js::call(&it.el, "animate", &[frames.into(), opciones]).ok();
}

fn limitar(v: f64) -> f64 {
    if v.is_finite() {
        v.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

fn usar(nodo: NodeRef<html::I>, valor: Signal<f64>, modo: Modo) {
    let item = StoredValue::new_local(None::<Item>);
    let observador = StoredValue::new_local(None::<JsValue>);
    Effect::new(move |_| {
        let v = limitar(valor.get());
        let Some(el) = nodo.get() else { return };
        let el: web_sys::HtmlElement = el.unchecked_into();
        let nuevo = item.with_value(|i| i.is_none());
        if nuevo {
            let w = el.parent_element().map(|p| p.client_width() as f64).unwrap_or(0.0);
            let it = Item { el: el.clone(), modo, from: v, to: v, anim: None, w };
            poner(&it, v);
            item.set_value(Some(it));
            if modo == Modo::Pos {
                if let Some(padre) = el.parent_element() {
                    let cb = Closure::<dyn Fn(js_sys::Array)>::new(move |entradas: js_sys::Array| {
                        let ancho = js::get(&js::get(&entradas.get(0), "contentRect"), "width").as_f64().unwrap_or(0.0);
                        item.try_update_value(|i| {
                            if let Some(it) = i {
                                it.w = ancho;
                                cancelar(it);
                                it.anim = None;
                                it.from = it.to;
                                poner(it, it.to);
                            }
                        });
                    })
                    .into_js_value();
                    let clase = js::get(&js::window(), "ResizeObserver");
                    if let Some(c) = clase.dyn_ref::<js_sys::Function>() {
                        if let Ok(ro) = js_sys::Reflect::construct(c, &js_sys::Array::of1(&cb)) {
                            let _ = js::call(&ro, "observe", &[padre.into()]);
                            observador.set_value(Some(ro));
                        }
                    }
                }
            }
            return;
        }
        item.update_value(|i| {
            if let Some(it) = i {
                if (it.to - v).abs() >= 1e-4 {
                    mover(it, v);
                }
            }
        });
    });
    on_cleanup(move || {
        if let Some(Some(ro)) = observador.try_get_value() {
            let _ = js::call(&ro, "disconnect", &[]);
        }
        item.try_with_value(|i| {
            if let Some(it) = i {
                cancelar(it);
            }
        });
    });
}

/// Barra de relleno (0-1). Su caja debe tener `overflow: hidden`.
#[component]
pub fn Relleno(#[prop(into)] valor: Signal<f64>, #[prop(optional, into)] clase: MaybeProp<String>) -> impl IntoView {
    let nodo = NodeRef::<html::I>::new();
    usar(nodo, valor, Modo::Fill);
    view! { <i node_ref=nodo class=move || clase.get() style="display: block; width: 100%; height: 100%; will-change: transform; transition: none;"></i> }
}

/// Aguja o marcador en una posición (0 = izquierda, 1 = derecha) de su caja.
#[component]
pub fn Posicion(#[prop(into)] valor: Signal<f64>, #[prop(optional, into)] clase: MaybeProp<String>) -> impl IntoView {
    let nodo = NodeRef::<html::I>::new();
    usar(nodo, valor, Modo::Pos);
    view! { <i node_ref=nodo class=move || clase.get() style="left: 0px; transition: none; will-change: transform;"></i> }
}
