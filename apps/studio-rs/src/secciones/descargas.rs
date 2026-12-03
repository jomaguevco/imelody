//! Sección «Descargas»: aún es la isla de React `DownloadPanel` (apps/studio/src/components/DownloadPanel.tsx).
//! Para portarla, reemplaza el cuerpo por el componente en Rust (ver PORTING-UI.md).
use leptos::prelude::*;
use serde_json::{json, Value};

use crate::ctx::Ctx;
use crate::isla::{p, Isla};
use crate::js;

#[component]
pub fn Descargas(ctx: Ctx) -> impl IntoView {
    view! { <Isla nombre="DownloadPanel"
        fijas=p(move || js::obj(&[
            ("onOpenScore", js::cb1(move |id| ctx.abrir_partitura(js::to_js_value(&id), json!({})))),
            ("onOpenSong", js::cb1(move |id| ctx.abrir_explorar(js::to_js_value(&id), Value::Null))),
            ("onOpenTabs", ctx.cb_ir("tabs")),
        ])) /> }
}
