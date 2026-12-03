//! Sección «Tablaturas»: aún es la isla de React `TabsPanel` (apps/studio/src/components/TabsPanel.tsx).
//! Para portarla, reemplaza el cuerpo por el componente en Rust (ver PORTING-UI.md).
use leptos::prelude::*;
use serde_json::json;

use crate::ctx::Ctx;
use crate::isla::{p, Isla};
use crate::js;

#[component]
pub fn Tablaturas(ctx: Ctx) -> impl IntoView {
    view! { <Isla nombre="TabsPanel"
        fijas=p(move || js::obj(&[
            ("active", true.into()),
            ("onReturn", js::cb3(move |to, song, cadena| {
                let to = to.as_string().unwrap_or_default();
                if to == "explore" && !song.is_undefined() && !song.is_null() {
                    ctx.explore_req.set(json!({ "id": js::to_js_value(&song), "returnTo": js::to_js_value(&cadena) }));
                }
                ctx.ir(&to);
            })),
        ]))
        vivas=p(move || js::obj(&[
            ("tempo", ctx.tempo.get().into()),
        ])) /> }
}
