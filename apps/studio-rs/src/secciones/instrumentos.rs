//! Sección «Instrumentos»: aún es la isla de React `InstrumentPanel` (apps/studio/src/components/InstrumentPanel.tsx).
//! Para portarla, reemplaza el cuerpo por el componente en Rust (ver PORTING-UI.md).
use leptos::prelude::*;

use crate::ctx::Ctx;
use crate::isla::{p, Isla};
use crate::js;

#[component]
pub fn Instrumentos(ctx: Ctx) -> impl IntoView {
    view! { <Isla nombre="InstrumentPanel"
        fijas=p(move || js::obj(&[
            ("onError", ctx.cb_error()),
        ]))
        vivas=p(move || js::obj(&[
            ("musicKey", ctx.clave_js()),
        ])) /> }
}
