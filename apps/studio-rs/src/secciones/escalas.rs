//! «Escalas y acordes» (port de apps/studio/src/components/ScalePanel.tsx).
use imelody_core::theory::chord::{chord_label, chord_symbol};
use imelody_core::theory::key::{diatonic_chords, Mode};
use imelody_core::theory::note::{chroma, note_to_string, Note};
use imelody_core::theory::roman::roman_numeral_of;
use imelody_core::theory::scale::{list_scale_types, scale, scale_to_string};
use leptos::html;
use leptos::prelude::*;

use crate::ctx::Ctx;
use crate::servicios::{pentagrama, reproductor};

#[component]
pub fn Escalas(ctx: Ctx) -> impl IntoView {
    let clave = ctx.clave;
    let tipo = RwSignal::new(if clave.get_untracked().mode == Mode::Major { "major".to_string() } else { "minor".to_string() });
    let septimas = RwSignal::new(false);
    let pentagrama_ref = NodeRef::<html::Div>::new();

    // El tipo de escala sigue al modo de la barra (luego puedes explorar otros modos).
    let modo = Memo::new(move |_| clave.get().mode);
    Effect::new(move |_| tipo.set(if modo.get() == Mode::Major { "major".into() } else { "minor".into() }));

    let la_escala = Memo::new(move |_| scale(&clave.get().tonic, &tipo.get()).expect("tipo de la lista"));
    let acordes = Memo::new(move |_| diatonic_chords(&clave.get(), septimas.get()));
    // Alturas concretas: una octava ascendente desde la octava 4.
    let alturas = Memo::new(move |_| {
        let (mut oct, mut previo) = (4, -1);
        la_escala
            .get()
            .notes
            .iter()
            .map(|n| {
                let c = chroma(n);
                if c <= previo {
                    oct += 1;
                }
                previo = c;
                n.with_octave(oct)
            })
            .collect::<Vec<Note>>()
    });
    Effect::new(move |_| {
        if let Some(el) = pentagrama_ref.get() {
            pentagrama(&el, &alturas.get(), "treble");
        }
    });

    view! {
        <div class="panel">
            <h2>"Escalas y acordes diatónicos"</h2>
            <p class="hint">"Explora cualquier escala desde la tónica elegida y los acordes que genera."</p>
            <div class="row gap" style="margin-bottom: 12px">
                <div class="field">
                    <label>"Tipo de escala"</label>
                    <select prop:value=move || tipo.get() on:change=move |e| tipo.set(event_target_value(&e))>
                        {list_scale_types().into_iter().map(|s| view! { <option value=s.kind>{s.label}</option> }).collect_view()}
                    </select>
                </div>
                <button class="btn" on:click=move |_| reproductor::secuencia_notas(&alturas.get_untracked(), 0.42)>"▶ Escuchar escala"</button>
                <label class="row" style="gap: 6px">
                    <input type="checkbox" prop:checked=move || septimas.get() on:change=move |e| septimas.set(event_target_checked(&e)) />
                    <span class="muted">"Acordes con séptima"</span>
                </label>
            </div>
            <div class="notation" node_ref=pentagrama_ref></div>
            <div class="chips">
                {move || la_escala.get().notes.into_iter().enumerate().map(|(i, n)| view! {
                    <div class="chip" on:click=move |_| reproductor::notas(&[n.with_octave(4)], 0.6)>
                        {note_to_string(&n)}
                        <span class="sub">{format!("grado {}", i + 1)}</span>
                    </div>
                }).collect_view()}
            </div>
            <p class="muted">{move || format!("Notas: {}", scale_to_string(&la_escala.get()))}</p>
            <h3 style="margin-top: 20px">{move || {
                let k = clave.get();
                format!("Acordes de {} {}", note_to_string(&k.tonic), if k.mode == Mode::Major { "mayor" } else { "menor" })
            }}</h3>
            <div class="chips">
                {move || {
                    let k = clave.get();
                    acordes.get().into_iter().map(|c| {
                        let (simbolo, romano, etiqueta) = (chord_symbol(&c), roman_numeral_of(&k, &c), chord_label(&c));
                        view! {
                            <div class="chip" title=etiqueta on:click=move |_| reproductor::acorde(&c, 1.1)>
                                {simbolo}
                                <span class="sub romans">{romano}</span>
                            </div>
                        }
                    }).collect_view()
                }}
            </div>
            <button class="btn ghost small" on:click=move |_| reproductor::secuencia_acordes(&acordes.get_untracked(), 0.6)>"▶ Escuchar todos los grados"</button>
        </div>
    }
}

