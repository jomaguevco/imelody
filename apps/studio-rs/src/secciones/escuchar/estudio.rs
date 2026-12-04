//! Tarjeta de práctica de un acorde (port de ChordStudy.tsx): cómo tocarlo y, mientras escuchas, si suena bien y
//! qué nota falta o sobra.
use imelody_core::analysis::listen::{check_against_chord, spell_pitch_class, CheckStatus, ChordCheck, HeardNote, EXTRA_MIN_STRENGTH};
use imelody_core::theory::chord::{chord_label, chord_symbol, Chord};
use imelody_core::theory::instrument::{chord_highlight, get_string_instrument, guitar_frets_to_midi, rank_guitar_shapes, shape_from_frets, suggest_chord_shape};
use imelody_core::theory::note::{chroma, from_midi, note_to_string};
use leptos::prelude::*;

use super::puente::{a_js, parar_player, tocar};
use crate::secciones::progresiones::diagramas;

/// El diagrama del acorde en el instrumento (InstrumentChord).
pub fn acorde_en(c: &Chord, kind: Option<&'static str>) -> AnyView {
    match kind {
        Some(k) => diagramas::acorde_en(c, k, false),
        None => ().into_any(),
    }
}

/// Digitación de guitarra: la más parecida a lo que se tocó, o la sugerida.
pub fn diagrama_guitarra(c: &Chord, frets: Option<&Vec<Option<i32>>>) -> AnyView {
    let Some(guitar) = get_string_instrument("guitar") else { return ().into_any() };
    let h = chord_highlight(c);
    let forma = match frets {
        Some(f) => shape_from_frets(&guitar, f, &h),
        None => suggest_chord_shape(&guitar, Some(chroma(&c.root)), &c.kind, &h),
    };
    match forma {
        Some(s) => diagramas::diagrama(&guitar, &s, &h),
        None => ().into_any(),
    }
}

/// Nombre de una clase de altura: como está en el acorde o, si no, con su ortografía habitual.
pub fn nombre_pc(c: Option<&Chord>, pc: i32) -> String {
    let propia = c.and_then(|c| c.notes.iter().find(|n| chroma(n) == pc).cloned());
    note_to_string(&propia.unwrap_or_else(|| spell_pitch_class(pc, None)))
}

/// Frase con lo que hay que corregir, o None si no hay nada que decir.
fn consejo(check: &ChordCheck, c: &Chord) -> Option<String> {
    let mut partes = Vec::new();
    let nombres = |v: &[i32]| v.iter().map(|pc| nombre_pc(Some(c), *pc)).collect::<Vec<_>>().join(" y ");
    if !check.missing.is_empty() {
        partes.push(format!("Falta {}", nombres(&check.missing)));
    }
    if !check.extra.is_empty() {
        partes.push(format!("sobra {}", nombres(&check.extra)));
    }
    if partes.is_empty() {
        return None;
    }
    let texto = partes.join(", ");
    let mut cs = texto.chars();
    let primera = cs.next().map(|p| p.to_uppercase().collect::<String>()).unwrap_or_default();
    Some(format!("{primera}{}. Revisa que esa cuerda suene limpia.", cs.as_str()))
}

#[component]
pub fn Estudio(
    acorde: Chord,
    /// Notas que sonaron cuando lo capturaste (para deducir la posición).
    tocadas: Vec<i32>,
    #[prop(into)] oidas: Signal<Vec<HeardNote>>,
    #[prop(into)] escuchando: Signal<bool>,
    cerrar: Callback<()>,
    kind: Option<&'static str>,
) -> impl IntoView {
    let es_guitarra = kind == Some("guitar");
    let formas: Vec<Vec<Option<i32>>> = if es_guitarra { rank_guitar_shapes(chroma(&acorde.root), &acorde.kind, &tocadas) } else { vec![] };
    let indice = RwSignal::new(0usize);
    let n_formas = formas.len();
    let formas = StoredValue::new(formas);
    let acorde = StoredValue::new(acorde);
    let tocadas = StoredValue::new(tocadas);
    let frets = move || formas.with_value(|f| f.get(indice.get()).cloned());

    let check = Memo::new(move |_| {
        let oidas = if escuchando.get() { oidas.get() } else { vec![] };
        acorde.with_value(|c| check_against_chord(c, &oidas, EXTRA_MIN_STRENGTH))
    });

    let oir = move || {
        parar_player();
        tocar("playChord", vec![acorde.with_value(a_js), 1.4.into()], None);
    };
    let rasguear = move || {
        let Some(f) = frets().filter(|_| es_guitarra) else { return oir() };
        parar_player();
        let alturas: Vec<_> = guitar_frets_to_midi(&f).into_iter().map(|m| from_midi(m, false)).collect();
        tocar("playNoteSequence", vec![a_js(&alturas), 0.12.into()], None);
    };
    let simbolo = acorde.with_value(chord_symbol);
    let etiqueta = acorde.with_value(chord_label);

    view! {
        <div class="card listen-study">
            <div class="row">
                <h3 style="margin: 0px;">"Practica "{simbolo.clone()}</h3>
                <span class="muted" style="font-size: 13px;">{etiqueta}</span>
                <div class="spacer"></div>
                <button class="btn ghost small" on:click=move |_| cerrar.run(())>"✕ Cerrar y seguir capturando"</button>
            </div>

            <div class="listen-study-body">
                <div class="listen-study-diagram">
                    {move || {
                        let f = frets();
                        if es_guitarra { acorde.with_value(|c| diagrama_guitarra(c, f.as_ref())) } else { acorde.with_value(|c| acorde_en(c, kind)) }
                    }}
                    {(n_formas > 1).then(|| view! {
                        <div class="row" style="justify-content: center; gap: 6px; margin-top: 6px;">
                            <button class="btn ghost small" aria-label="Posición anterior"
                                on:click=move |_| indice.update(|i| *i = (*i + n_formas - 1) % n_formas)>"‹"</button>
                            <span class="muted" style="font-size: 12px;">{move || indice.get() + 1}" de "{n_formas}</span>
                            <button class="btn ghost small" aria-label="Posición siguiente"
                                on:click=move |_| indice.update(|i| *i = (*i + 1) % n_formas)>"›"</button>
                        </div>
                    })}
                </div>

                <div class="listen-study-info">
                    <p class="listen-study-position">
                        {move || match frets() {
                            Some(f) => {
                                let pisadas: Vec<i32> = f.iter().filter_map(|x| x.filter(|x| *x > 0)).collect();
                                let posicion = pisadas.iter().copied().min().unwrap_or(0);
                                let abierta = f.iter().any(|x| *x == Some(0));
                                if abierta && posicion <= 3 { "Posición abierta".to_string() } else { format!("Cejilla en el traste {posicion}") }
                            }
                            None => if kind == Some("piano") { "Teclas del acorde".into() } else { "Digitación sugerida".into() },
                        }}
                        {move || (!tocadas.with_value(|t| t.is_empty()) && indice.get() == 0)
                            .then(|| view! { <span class="muted">" · la más parecida a lo que tocaste"</span> })}
                    </p>

                    <div class="listen-study-notes">
                        {move || {
                            let ch = check.get();
                            let notas = acorde.with_value(|c| c.notes.clone()).into_iter().map(|n| {
                                let pc = chroma(&n);
                                let clase = if ch.played.contains(&pc) { "listen-note ok" } else if ch.missing.contains(&pc) { "listen-note missing" } else { "listen-note " };
                                view! { <span class=clase>{note_to_string(&n)}</span> }
                            }).collect_view();
                            let extra = ch.extra.iter().map(|pc| view! {
                                <span class="listen-note extra">{note_to_string(&spell_pitch_class(*pc, None))}" ✕"</span>
                            }).collect_view();
                            view! { {notas}{extra} }
                        }}
                    </div>

                    <p class=move || format!("listen-study-status {}", estado(check.get().status)) aria-live="polite">{move || match check.get().status {
                        CheckStatus::Silent => if escuchando.get() {
                            if kind == Some("piano") { "Toca este acorde y te digo cómo suena.".to_string() } else { "Rasguea este acorde y te digo cómo suena.".to_string() }
                        } else {
                            "Pulsa “Empezar a escuchar” para que te corrija.".to_string()
                        },
                        CheckStatus::Correct => format!("✓ ¡Suena bien! Es {simbolo}."),
                        CheckStatus::Close => "Casi.".to_string(),
                        CheckStatus::Wrong => "Todavía no.".to_string(),
                    }}</p>
                    {move || {
                        let ch = check.get();
                        (ch.status != CheckStatus::Correct).then(|| acorde.with_value(|c| consejo(&ch, c))).flatten()
                            .map(|a| view! { <p class="listen-study-advice">{a}</p> })
                    }}

                    {(es_guitarra && !tocadas.with_value(|t| t.is_empty())).then(|| view! {
                        <p class="muted" style="font-size: 12px; margin: 8px 0px 0px;">
                            "Notas que oí al guardarlo: "{tocadas.with_value(|t| t.iter().map(|m| note_to_string(&from_midi(*m, false))).collect::<Vec<_>>().join(" · "))}"."
                            " Las mismas notas se pueden tocar en otra cuerda, así que la posición es una estimación: usa ‹ › si tocaste otra."
                        </p>
                    })}

                    <div class="row" style="margin-top: 10px;">
                        <button class="btn ghost small" on:click=move |_| oir()>"▶ Escuchar"</button>
                        {es_guitarra.then(|| view! { <button class="btn ghost small" on:click=move |_| rasguear()>"▶ Cuerda por cuerda"</button> })}
                    </div>
                    <p class="muted" style="font-size: 12px; margin: 8px 0px 0px;">"Mientras practicas no se guarda nada en tu progresión."</p>
                </div>
            </div>
        </div>
    }
}

pub fn estado(s: CheckStatus) -> &'static str {
    match s {
        CheckStatus::Silent => "silent",
        CheckStatus::Correct => "correct",
        CheckStatus::Close => "close",
        CheckStatus::Wrong => "wrong",
    }
}
