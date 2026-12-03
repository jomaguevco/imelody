//! Sección «Obras»: aún es la isla de React `WorksPanel` (apps/studio/src/components/WorksPanel.tsx).
//! Para portarla, reemplaza el cuerpo por el componente en Rust (ver PORTING-UI.md).
use leptos::prelude::*;
use serde_json::json;

use crate::ctx::Ctx;
use crate::isla::{p, Isla};
use crate::js;

#[component]
pub fn Obras(ctx: Ctx) -> impl IntoView {
    view! { <Isla nombre="WorksPanel"
        fijas=p(move || js::obj(&[
            ("onOpenScore", js::cb1(move |id| ctx.abrir_partitura(js::to_js_value(&id), json!({ "returnTo": "works" })))),
            ("onOpenVideo", js::cb1(move |id| ctx.abrir_video(js::to_js_value(&id)))),
            ("onGo", js::cb1(move |t| ctx.ir(&t.as_string().unwrap_or_default()))),
        ])) /> }
}
