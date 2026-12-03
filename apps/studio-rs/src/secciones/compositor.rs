//! Sección «Compositor»: aún es la isla de React `SongPanel` (apps/studio/src/components/SongPanel.tsx).
//! Para portarla, reemplaza el cuerpo por el componente en Rust (ver PORTING-UI.md).
use leptos::prelude::*;

use crate::ctx::Ctx;
use crate::isla::{p, Isla};
use crate::js;

#[component]
pub fn Compositor(ctx: Ctx) -> impl IntoView {
    view! { <Isla nombre="SongPanel"
        fijas=p(move || js::obj(&[
            ("onError", ctx.cb_error()),
        ]))
        vivas=p(move || js::obj(&[
            ("defaultKey", ctx.clave_js()),
        ])) /> }
}
