//! Sección «Editor»: aún es la isla de React `ScoreEditorPanel` (apps/studio/src/components/ScoreEditorPanel.tsx).
//! Para portarla, reemplaza el cuerpo por el componente en Rust (ver PORTING-UI.md).
use leptos::prelude::*;

use crate::ctx::Ctx;
use crate::isla::{p, Isla};
use crate::js;

#[component]
pub fn Editor(ctx: Ctx) -> impl IntoView {
    view! { <Isla nombre="ScoreEditorPanel"
        fijas=p(move || js::obj(&[
            ("onError", ctx.cb_error()),
        ]))
        vivas=p(move || js::obj(&[
            ("tempo", ctx.tempo.get().into()),
        ])) /> }
}
