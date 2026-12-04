//! Una sección por archivo. Las que aún no están portadas montan su isla de React.
pub mod afinador;
pub mod circulo;
pub mod comun;
pub mod compositor;
pub mod descargas;
pub mod editor;
pub mod escalas;
pub mod escuchar;
pub mod explorar;
pub mod instrumentos;
pub mod melodias;
pub mod midi;
pub mod obras;
pub mod partituras;
pub mod progresiones;
pub mod tablaturas;
pub mod videos;

use leptos::prelude::*;

use crate::ctx::Ctx;

/// La sección abierta (las que se montan solo mientras están abiertas; escucha, partituras y vídeos viven siempre).
pub fn abierta(ctx: Ctx, tab: &str) -> AnyView {
    match tab {
        "works" => view! { <obras::Obras ctx /> }.into_any(),
        "explore" => view! { <explorar::Explorar ctx /> }.into_any(),
        "tabs" => view! { <tablaturas::Tablaturas ctx /> }.into_any(),
        "downloads" => view! { <descargas::Descargas ctx /> }.into_any(),
        "tuner" => view! { <afinador::Afinador ctx /> }.into_any(),
        "scales" => view! { <escalas::Escalas ctx /> }.into_any(),
        "instruments" => view! { <instrumentos::Instrumentos ctx /> }.into_any(),
        "circle" => view! { <circulo::Circulo ctx /> }.into_any(),
        "progressions" => view! { <progresiones::Progresiones ctx /> }.into_any(),
        "melody" => view! { <melodias::Melodias ctx /> }.into_any(),
        "midi" => view! { <midi::Midi ctx /> }.into_any(),
        "score" => view! { <editor::Editor ctx /> }.into_any(),
        "song" => view! { <compositor::Compositor ctx /> }.into_any(),
        _ => ().into_any(),
    }
}
