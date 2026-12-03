//! Sección «Partituras»: aún es la isla de React `SheetPanel` (apps/studio/src/components/SheetPanel.tsx).
//! Para portarla, reemplaza el cuerpo por el componente en Rust (ver PORTING-UI.md).
use leptos::prelude::*;
use serde_json::Value;

use crate::ctx::Ctx;
use crate::isla::{p, Isla};
use crate::js;

#[component]
pub fn Partituras(ctx: Ctx) -> impl IntoView {
    view! { <Isla nombre="SheetPanel"
        fijas=p(move || js::obj(&[
            ("onOpenProgressions", ctx.cb_ir("progressions")),
            ("onOpenTabs", ctx.cb_ir("tabs")),
            ("onReturnExplore", js::cb1(move |id| ctx.abrir_explorar(js::to_js_value(&id), Value::Null))),
            ("onReturnVideos", ctx.cb_ir("videos")),
            ("onReturnWorks", ctx.cb_ir("works")),
        ]))
        vivas=p(move || js::obj(&[
            ("requested", js::to_js(&ctx.sheet_req.get())),
            ("active", (ctx.tab.get() == "sheets").into()),
        ])) /> }
}
