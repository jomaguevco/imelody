//! Sección «Afinador»: aún es la isla de React `TunerPanel` (apps/studio/src/components/TunerPanel.tsx).
//! Para portarla, reemplaza el cuerpo por el componente en Rust (ver PORTING-UI.md).
use leptos::prelude::*;

use crate::ctx::Ctx;
use crate::isla::{p, Isla};
use crate::js;

#[component]
pub fn Afinador(ctx: Ctx) -> impl IntoView {
    let _ = ctx;
    view! { <Isla nombre="TunerPanel"
        fijas=p(move || js::obj(&[
            ("active", true.into()),
        ])) /> }
}
