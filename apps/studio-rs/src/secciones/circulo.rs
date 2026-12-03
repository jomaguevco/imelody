//! Sección «Circulo»: aún es la isla de React `CirclePanel` (apps/studio/src/components/CirclePanel.tsx).
//! Para portarla, reemplaza el cuerpo por el componente en Rust (ver PORTING-UI.md).
use leptos::prelude::*;

use crate::ctx::Ctx;
use crate::isla::{p, Isla};
use crate::js;

#[component]
pub fn Circulo(ctx: Ctx) -> impl IntoView {
    view! { <Isla nombre="CirclePanel"
        fijas=p(move || js::obj(&[
            ("onSelectKey", ctx.cb_elegir_clave()),
        ]))
        vivas=p(move || js::obj(&[
            ("musicKey", ctx.clave_js()),
        ])) /> }
}
