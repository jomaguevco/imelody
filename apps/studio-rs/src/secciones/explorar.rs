//! Sección «Explorar»: aún es la isla de React `ExplorePanel` (apps/studio/src/components/ExplorePanel.tsx).
//! Para portarla, reemplaza el cuerpo por el componente en Rust (ver PORTING-UI.md).
use leptos::prelude::*;
use serde_json::{json, Value};

use crate::ctx::Ctx;
use crate::isla::{p, Isla};
use crate::js;

#[component]
pub fn Explorar(ctx: Ctx) -> impl IntoView {
    view! { <Isla nombre="ExplorePanel"
        fijas=p(move || js::obj(&[
            ("onOpenProgressions", ctx.cb_ir("progressions")),
            ("onOpenTabs", ctx.cb_ir("tabs")),
            ("onRequestHandled", js::cb0(move || ctx.explore_req.set(Value::Null))),
            ("onReturn", js::cb1(move |to| ctx.ir(&to.as_string().unwrap_or_default()))),
            ("onOpenScore", js::cb2(move |id, vuelta| {
                let id = js::to_js_value(&id);
                let vuelta = vuelta.as_string().unwrap_or_else(|| format!("score-{}", id.as_str().map(String::from).unwrap_or_else(|| id.to_string())));
                ctx.abrir_partitura(id, json!({ "returnSongId": vuelta }));
            })),
        ]))
        vivas=p(move || js::obj(&[
            ("request", js::to_js(&ctx.explore_req.get())),
        ])) /> }
}
