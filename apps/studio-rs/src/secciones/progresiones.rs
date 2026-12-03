//! Sección «Progresiones»: aún es la isla de React `ProgressionPanel` (apps/studio/src/components/ProgressionPanel.tsx).
//! Para portarla, reemplaza el cuerpo por el componente en Rust (ver PORTING-UI.md).
use leptos::prelude::*;
use serde_json::json;

use crate::ctx::Ctx;
use crate::isla::{p, Isla};
use crate::js;

#[component]
pub fn Progresiones(ctx: Ctx) -> impl IntoView {
    view! { <Isla nombre="ProgressionPanel"
        fijas=p(move || js::obj(&[
            ("onPractice", js::cb1(move |id| ctx.abrir_explorar(js::to_js_value(&id), json!("progressions")))),
        ]))
        vivas=p(move || js::obj(&[
            ("musicKey", ctx.clave_js()),
            ("tempo", ctx.tempo.get().into()),
        ])) /> }
}
