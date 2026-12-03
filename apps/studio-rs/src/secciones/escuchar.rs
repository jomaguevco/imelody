//! Sección «Escuchar»: aún es la isla de React `ListenPanel` (apps/studio/src/components/ListenPanel.tsx).
//! Para portarla, reemplaza el cuerpo por el componente en Rust (ver PORTING-UI.md).
use leptos::prelude::*;

use crate::ctx::Ctx;
use crate::isla::{p, Isla};
use crate::js;

#[component]
pub fn Escuchar(ctx: Ctx) -> impl IntoView {
    view! { <Isla nombre="ListenPanel"
        fijas=p(move || js::obj(&[
            ("onStopMetronome", js::cb0(move || ctx.parar_metro())),
            ("onSelectKey", ctx.cb_elegir_clave()),
            ("onOpenSong", ctx.cb_ir("song")),
            ("onError", ctx.cb_error()),
            ("onTempoChange", js::cb1(move |t| ctx.tempo.set(t.as_f64().unwrap_or(110.0)))),
        ]))
        vivas=p(move || js::obj(&[
            ("musicKey", ctx.clave_js()),
            ("tempo", ctx.tempo.get().into()),
            ("beatsPerBar", (ctx.compas.get() as f64).into()),
            ("active", (ctx.tab.get() == "listen").into()),
        ])) /> }
}
