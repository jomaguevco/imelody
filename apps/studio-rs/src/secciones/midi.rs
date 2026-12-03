//! Sección «Midi»: aún es la isla de React `MidiPanel` (apps/studio/src/components/MidiPanel.tsx).
//! Para portarla, reemplaza el cuerpo por el componente en Rust (ver PORTING-UI.md).
use leptos::prelude::*;

use crate::ctx::Ctx;
use crate::isla::{p, Isla};
use crate::js;

#[component]
pub fn Midi(ctx: Ctx) -> impl IntoView {
    view! { <Isla nombre="MidiPanel"
        fijas=p(move || js::obj(&[
            ("onError", ctx.cb_error()),
        ]))
        vivas=p(move || js::obj(&[
            ("tempo", ctx.tempo.get().into()),
        ])) /> }
}
