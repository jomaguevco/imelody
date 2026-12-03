//! Sección «Videos»: aún es la isla de React `VideoPanel` (apps/studio/src/components/VideoPanel.tsx).
//! Para portarla, reemplaza el cuerpo por el componente en Rust (ver PORTING-UI.md).
use leptos::prelude::*;
use serde_json::json;

use crate::ctx::Ctx;
use crate::isla::{p, Isla};
use crate::js;

#[component]
pub fn Videos(ctx: Ctx) -> impl IntoView {
    view! { <Isla nombre="VideoPanel"
        fijas=p(move || js::obj(&[
            ("onReturnWorks", ctx.cb_ir("works")),
            ("onShow", ctx.cb_ir("videos")),
            ("onOpenProgressions", ctx.cb_ir("progressions")),
            ("onOpenTabs", ctx.cb_ir("tabs")),
            ("onOpenExplore", js::cb1(move |id| ctx.abrir_explorar(js::to_js_value(&id), json!("videos")))),
            ("onOpenScore", js::cb1(move |id| ctx.abrir_partitura(js::to_js_value(&id), json!({ "returnTo": "videos" })))),
        ]))
        vivas=p(move || js::obj(&[
            ("active", (ctx.tab.get() == "videos").into()),
            ("openRequest", js::to_js(&ctx.video_req.get())),
        ])) /> }
}
