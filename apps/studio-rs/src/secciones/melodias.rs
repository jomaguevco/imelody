//! Sección «Melodias»: aún es la isla de React `MelodyPanel` (apps/studio/src/components/MelodyPanel.tsx).
//! Para portarla, reemplaza el cuerpo por el componente en Rust (ver PORTING-UI.md).
use leptos::prelude::*;

use crate::ctx::Ctx;
use crate::isla::{p, Isla};
use crate::js;

#[component]
pub fn Melodias(ctx: Ctx) -> impl IntoView {
    view! { <Isla nombre="MelodyPanel"
        vivas=p(move || js::obj(&[
            ("musicKey", ctx.clave_js()),
            ("tempo", ctx.tempo.get().into()),
        ])) /> }
}
