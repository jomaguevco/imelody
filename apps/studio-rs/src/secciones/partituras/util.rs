//! Piezas pequeñas que usan las vistas de «Partituras»: bucle por fotograma, `useOnScreen` y `SmoothFill`.
use std::cell::{Cell, RefCell};
use std::rc::Rc;

use leptos::prelude::*;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;

use crate::js;

pub fn ahora() -> f64 {
    js::window().performance().map(|p| p.now()).unwrap_or(0.0)
}

/// Un bucle de requestAnimationFrame: `f(ahora)` se llama en cada fotograma hasta que devuelve false o se para.
#[derive(Clone)]
pub struct Bucle(Rc<Cell<bool>>);

impl Bucle {
    pub fn parar(&self) {
        self.0.set(false);
    }
}

type Fotograma = Rc<RefCell<Option<Closure<dyn FnMut(f64)>>>>;

pub fn bucle(f: impl FnMut(f64) -> bool + 'static) -> Bucle {
    let vivo = Rc::new(Cell::new(true));
    let f = Rc::new(RefCell::new(f));
    let cb: Fotograma = Rc::new(RefCell::new(None));
    let (cb2, v) = (cb.clone(), vivo.clone());
    *cb.borrow_mut() = Some(Closure::new(move |t: f64| {
        let sigue = v.get() && (f.borrow_mut())(t);
        if !sigue {
            v.set(false);
            // Se suelta el cierre fuera de su propia llamada.
            let c = cb2.clone();
            wasm_bindgen_futures::spawn_local(async move {
                c.borrow_mut().take();
            });
            return;
        }
        if let Some(c) = cb2.borrow().as_ref() {
            let _ = js::window().request_animation_frame(c.as_ref().unchecked_ref());
        }
    }));
    if let Some(c) = cb.borrow().as_ref() {
        let _ = js::window().request_animation_frame(c.as_ref().unchecked_ref());
    }
    Bucle(vivo)
}

/// Un bucle que vive mientras viva el componente.
pub fn bucle_del_componente(f: impl FnMut(f64) -> bool + 'static) {
    let b = bucle(f);
    let b = StoredValue::new_local(b);
    on_cleanup(move || {
        if let Some(b) = b.try_get_value() {
            b.parar();
        }
    });
}

/// `useOnScreen`: ¿se ve el elemento (con 200 px de margen)? Se lee en el bucle de dibujo.
pub fn en_pantalla(nodo: NodeRef<leptos::html::Div>) -> Rc<Cell<bool>> {
    let visible = Rc::new(Cell::new(true));
    let observador = StoredValue::new_local(None::<web_sys::IntersectionObserver>);
    let v = visible.clone();
    Effect::new(move |_| {
        let Some(el) = nodo.get() else { return };
        if observador.with_value(|o| o.is_some()) {
            return;
        }
        let v = v.clone();
        let cb = Closure::<dyn FnMut(js_sys::Array)>::new(move |entradas: js_sys::Array| {
            for e in entradas.iter() {
                if let Ok(e) = e.dyn_into::<web_sys::IntersectionObserverEntry>() {
                    v.set(e.is_intersecting());
                }
            }
        })
        .into_js_value();
        let opciones = web_sys::IntersectionObserverInit::new();
        opciones.set_root_margin("200px");
        if let Ok(io) = web_sys::IntersectionObserver::new_with_options(cb.unchecked_ref(), &opciones) {
            io.observe(&el);
            observador.set_value(Some(io));
        }
    });
    on_cleanup(move || {
        if let Some(Some(io)) = observador.try_get_value() {
            io.disconnect();
        }
    });
    visible
}

/// `SmoothFill` (SmoothBar.tsx): barra de relleno 0-1; su caja debe tener `overflow: hidden`. El movimiento lo
/// interpola el compositor (transición de `transform`), como la animación de la versión React.
#[component]
pub fn SmoothFill(#[prop(into)] value: Signal<f64>) -> impl IntoView {
    let estilo = move || {
        let v = value.get();
        let v = if v.is_finite() { v.clamp(0.0, 1.0) } else { 0.0 };
        format!(
            "display: block; width: 100%; height: 100%; will-change: transform; transition: transform 160ms cubic-bezier(0.25, 0.6, 0.35, 1); transform: translate3d({:.3}%,0,0)",
            (v - 1.0) * 100.0
        )
    };
    view! { <i style=estilo></i> }
}
