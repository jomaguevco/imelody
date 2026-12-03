//! «Instrumentos · acordes y escalas» (port de apps/studio/src/components/InstrumentPanel.tsx).
mod diagramas;

use imelody_core::theory::chord::{chord, chord_label, chord_symbol, list_chord_types};
use imelody_core::theory::instrument::{chord_highlight, get_string_instrument, scale_highlight, suggest_chord_shape};
use imelody_core::theory::key::Mode;
use imelody_core::theory::note::{chroma, note_to_string, parse_note, Note};
use imelody_core::theory::scale::{list_scale_types, scale};
use leptos::prelude::*;

use crate::ctx::Ctx;
use crate::servicios::reproductor;
use diagramas::{diagrama_acorde, diapason, role_color, teclado, tocar, LEGEND};

/// 12 fundamentales con ortografía habitual.
const ROOTS: [&str; 12] = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];

/// Selector de instrumentos (incluye el piano como caso especial).
const INSTRUMENT_TABS: [(&str, &str); 6] =
    [("guitar", "Guitarra"), ("piano", "Piano"), ("violin", "Violín"), ("ukelele", "Ukelele"), ("bass", "Bajo"), ("charango", "Charango")];

/// SECTION_INSTRUMENT[mi instrumento].theory (myInstrument.ts).
fn instrumento_de(mio: &str) -> &'static str {
    match mio {
        "guitar" => "guitar",
        "bass" => "bass",
        "ukulele" => "ukelele",
        "violin" => "violin",
        _ => "piano",
    }
}

fn raiz_de(tonica: &Note) -> Option<&'static str> {
    ROOTS.iter().copied().find(|r| parse_note(r).is_some_and(|n| n.letter == tonica.letter && n.accidental == tonica.accidental))
}

fn tipo_de(m: Mode) -> String {
    if m == Mode::Major { "major" } else { "minor" }.to_string()
}

#[component]
pub fn Instrumentos(ctx: Ctx) -> impl IntoView {
    let clave = ctx.clave;
    let k0 = clave.get_untracked();
    let acorde_modo = RwSignal::new(true); // 'chord' | 'scale'
    let raiz = RwSignal::new(raiz_de(&k0.tonic).unwrap_or("C").to_string());
    let tipo_acorde = RwSignal::new(tipo_de(k0.mode));
    let tipo_escala = RwSignal::new(tipo_de(k0.mode));
    // Empieza en el instrumento que tocas.
    let inst_id = RwSignal::new(instrumento_de(&ctx.mi_inst.get_untracked()).to_string());
    let grados = RwSignal::new(false); // 'note' | 'degree'

    // Coherencia con la barra superior: al cambiar la tónica/el modo, el panel sigue a la tonalidad
    // (pero puedes explorar libremente después).
    let tonica = Memo::new(move |_| clave.get().tonic);
    Effect::new(move |_| {
        if let Some(r) = raiz_de(&tonica.get()) {
            raiz.set(r.to_string());
        }
    });
    let modo = Memo::new(move |_| clave.get().mode);
    Effect::new(move |_| {
        let t = tipo_de(modo.get());
        tipo_acorde.set(t.clone());
        tipo_escala.set(t);
    });

    let root = Memo::new(move |_| parse_note(&raiz.get()).unwrap_or_else(|| tonica.get()));
    let el_acorde = Memo::new(move |_| {
        let r = root.get();
        chord(&r, &tipo_acorde.get()).unwrap_or_else(|_| chord(&r, "major").expect("mayor"))
    });
    let la_escala = Memo::new(move |_| {
        let r = root.get();
        scale(&r, &tipo_escala.get()).unwrap_or_else(|_| scale(&r, "major").expect("mayor"))
    });
    let highlight = Memo::new(move |_| if acorde_modo.get() { chord_highlight(&el_acorde.get()) } else { scale_highlight(&la_escala.get()) });
    let inst = Memo::new(move |_| get_string_instrument(&inst_id.get()));
    let shape = Memo::new(move |_| {
        let i = inst.get()?;
        if i.strummable != Some(true) || !acorde_modo.get() {
            return None;
        }
        let h = highlight.get();
        suggest_chord_shape(&i, h.root_chroma, &el_acorde.with(|c| c.kind.clone()), &h)
    });

    // Alturas concretas de la escala (una octava ascendente desde C4) para oírla.
    let alturas_escala = move || {
        let (mut oct, mut previo) = (4, -1);
        la_escala
            .get_untracked()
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
    };
    let escuchar = move |_| {
        if acorde_modo.get_untracked() {
            reproductor::acorde(&el_acorde.get_untracked(), 1.3);
        } else {
            reproductor::secuencia_notas(&alturas_escala(), 0.4);
        }
    };
    let rasguear = move |_| {
        if let Some(s) = shape.get_untracked() {
            reproductor::secuencia_notas(&s.pitches, 0.28);
        }
    };

    let heading = Memo::new(move |_| {
        if acorde_modo.get() {
            let c = el_acorde.get();
            format!("{} · {}", chord_symbol(&c), chord_label(&c))
        } else {
            let t = tipo_escala.get();
            let etiqueta = list_scale_types().into_iter().find(|s| s.kind == t).map_or(t.clone(), |s| s.label.to_string());
            format!("{} {}", note_to_string(&root.get()), etiqueta)
        }
    });
    let lista_roles = move || highlight.get().roles.iter().map(|r| format!("{} ({})", note_to_string(&r.note), r.label)).collect::<Vec<_>>().join(", ");

    let seg = move |activo: bool| if activo { "active" } else { "" };

    view! {
        <div class="panel">
            <h2>"Instrumentos · acordes y escalas"</h2>
            <p class="hint">
                "Elige un " <strong>"acorde"</strong> " o una " <strong>"escala"</strong> " y míralo dibujado sobre el instrumento: cada posición se colorea según su "
                <strong>"función"</strong> " (la fundamental en rosa, la 3ª, la 5ª, la 7ª…) y lleva escrito el nombre de la nota. Así estudias "
                <strong>"las notas que lo forman"</strong> " y dónde caen en el mástil o el teclado — sin buscar en internet. Pincha cualquier nota para oírla."
            </p>

            // Selección de acorde / escala
            <div class="row gap" style="margin-bottom: 14px; align-items: flex-end;">
                <div class="field">
                    <label>"Qué estudiar"</label>
                    <div class="seg">
                        <button class=move || seg(acorde_modo.get()) on:click=move |_| acorde_modo.set(true)>"Acorde"</button>
                        <button class=move || seg(!acorde_modo.get()) on:click=move |_| acorde_modo.set(false)>"Escala"</button>
                    </div>
                </div>
                <div class="field">
                    <label>{move || if acorde_modo.get() { "Fundamental" } else { "Tónica" }}</label>
                    <select prop:value=move || raiz.get() on:change=move |e| raiz.set(event_target_value(&e))>
                        {ROOTS.iter().map(|r| view! {
                            <option value=*r selected=move || raiz.get() == *r>{note_to_string(&parse_note(r).expect("fija"))}</option>
                        }).collect_view()}
                    </select>
                </div>
                {move || if acorde_modo.get() {
                    view! {
                        <div class="field">
                            <label>"Tipo de acorde"</label>
                            <select prop:value=move || tipo_acorde.get() on:change=move |e| tipo_acorde.set(event_target_value(&e))>
                                {list_chord_types().into_iter().map(|c| view! {
                                    <option value=c.kind selected=move || tipo_acorde.get() == c.kind>
                                        {if c.symbol.is_empty() { String::new() } else { format!("{} · ", c.symbol) }}{c.label}
                                    </option>
                                }).collect_view()}
                            </select>
                        </div>
                    }.into_any()
                } else {
                    view! {
                        <div class="field">
                            <label>"Tipo de escala"</label>
                            <select prop:value=move || tipo_escala.get() on:change=move |e| tipo_escala.set(event_target_value(&e))>
                                {list_scale_types().into_iter().map(|s| view! {
                                    <option value=s.kind selected=move || tipo_escala.get() == s.kind>{s.label}</option>
                                }).collect_view()}
                            </select>
                        </div>
                    }.into_any()
                }}
                <button class="btn" on:click=escuchar>"▶ Escuchar"</button>
            </div>

            // Selector de instrumento + qué mostrar en cada posición
            <div class="row gap" style="margin-bottom: 14px; align-items: center; justify-content: space-between; flex-wrap: wrap;">
                <div class="seg" style="flex-wrap: wrap;">
                    {INSTRUMENT_TABS.iter().map(|&(id, label)| view! {
                        <button class=move || seg(inst_id.get() == id) on:click=move |_| inst_id.set(id.to_string())>{label}</button>
                    }).collect_view()}
                </div>
                <div class="field" style="flex: 0 0 auto;">
                    <label>"Mostrar en cada nota"</label>
                    <div class="seg">
                        <button class=move || seg(!grados.get()) on:click=move |_| grados.set(false)>"Notas"</button>
                        <button class=move || seg(grados.get()) on:click=move |_| grados.set(true)>"Grados"</button>
                    </div>
                </div>
            </div>

            // Leyenda de colores por función
            <div class="legend" style="margin-bottom: 12px;">
                {LEGEND.iter().map(|&(color, label)| view! {
                    <span class="legend-item">
                        <span class="swatch" style=format!("background: {color};")></span>
                        {label}
                    </span>
                }).collect_view()}
            </div>

            // Visual del instrumento
            {move || {
                let g = grados.get();
                let h = highlight.get();
                if inst_id.get() == "piano" {
                    return teclado(&h, g).into_any();
                }
                let Some(i) = inst.get() else { return ().into_any() };
                let forma = shape.get();
                let sin_forma = i.strummable == Some(true) && acorde_modo.get() && forma.is_none();
                view! {
                    <div class="inst-stage">
                        <div style="flex: 1 1 420px; min-width: 0px;">
                            {diapason(&i, &h, g)}
                            {(i.fretless == Some(true)).then(|| view! {
                                <p class="muted" style="font-size: 12px; margin-top: 6px;">
                                    "El violín no tiene trastes: las líneas punteadas marcan las posiciones (semitonos) sobre el diapasón."
                                </p>
                            })}
                        </div>
                        {forma.map(|s| view! {
                            <div style="flex: 0 0 auto;">
                                <p class="muted" style="font-size: 12px; margin: 0px 0px 6px; text-align: center;">"Digitación sugerida"</p>
                                {diagrama_acorde(&i, &s, &h, g)}
                                <button class="btn ghost small" style="width: 100%; margin-top: 8px;" on:click=rasguear>"▶ Rasguear"</button>
                            </div>
                        })}
                        {sin_forma.then(|| view! {
                            <p class="muted" style="font-size: 12px;">
                                "No se encontró una digitación compacta de este acorde en este instrumento; usa el mapa de notas como guía."
                            </p>
                        })}
                    </div>
                }.into_any()
            }}

            // Notas que forman el acorde/escala, con su grado
            <h3 style="margin-top: 20px;">{move || heading.get()}</h3>
            <div class="chips">
                {move || highlight.get().roles.into_iter().map(|r| {
                    let n = r.note;
                    view! {
                        <div class="chip" on:click=move |_| tocar(n.with_octave(4)) title=format!("Grado {}", r.label)>
                            <span style="display: inline-flex; align-items: center; gap: 7px;">
                                <span class="swatch" style=format!("background: {}; width: 10px; height: 10px;", role_color(&r))></span>
                                {note_to_string(&n)}
                            </span>
                            <span class="sub">"grado "{r.label.clone()}</span>
                        </div>
                    }
                }).collect_view()}
            </div>

            <div class="explain">
                {move || if acorde_modo.get() {
                    view! {
                        "El acorde " <strong>{chord_symbol(&el_acorde.get())}</strong> " se forma con " {highlight.with(|h| h.roles.len())} " notas: "
                        {lista_roles()} ". En el instrumento verás todas las posiciones donde caen esas notas; la "
                        <strong>"digitación sugerida"</strong> " es solo una forma cómoda de tocarlas juntas — la fundamental marca el nombre del acorde."
                    }.into_any()
                } else {
                    view! {
                        "La escala " <strong>{heading.get()}</strong> " tiene " {highlight.with(|h| h.roles.len())} " grados: "
                        {lista_roles()} ". Localizarlos en el mástil te ayuda a improvisar y a entender de dónde salen los acordes de esta tonalidad."
                    }.into_any()
                }}
            </div>
        </div>
    }
}
