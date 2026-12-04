//! Práctica guiada (port de GuidedPractice.tsx): marca un acorde, espera a que suene bien y pasa al siguiente,
//! midiendo cuánto tardas en cada cambio.
use std::rc::Rc;

use imelody_core::analysis::listen::ChordCheck;
use imelody_core::analysis::take::{ProgressionPractice, TransitionStat};
use imelody_core::score::analysis::js_to_fixed;
use imelody_core::theory::chord::chord_symbol;
use imelody_core::theory::instrument::rank_guitar_shapes;
use imelody_core::theory::note::chroma;
use leptos::prelude::*;

use super::estudio::{acorde_en, diagrama_guitarra, estado, nombre_pc};
use super::suave::Relleno;
use super::{Escucha, Guardado};

fn segundos(ms: f64) -> String {
    format!("{} s", js_to_fixed(ms / 1000.0, 1))
}

#[component]
pub fn Practica(
    esc: Escucha,
    #[prop(into)] acordes: Signal<Vec<Guardado>>,
    #[prop(into)] ocupada_fuera: Signal<bool>,
    ocupada: Callback<bool>,
) -> impl IntoView {
    let escuchando = esc.escuchando;
    let corriendo = RwSignal::new(false);
    let vuelta_lista = RwSignal::new(Vec::<Guardado>::new());
    let indice = RwSignal::new(0usize);
    let ronda = RwSignal::new(0u32);
    let check = RwSignal::new(None::<ChordCheck>);
    let sosten = RwSignal::new(0.0f64);
    let ultimo_cambio = RwSignal::new(None::<f64>);
    let destello = RwSignal::new(false);
    let stats = RwSignal::new(Vec::<TransitionStat>::new());
    let practica = StoredValue::new_local(None::<ProgressionPractice>);
    let temporizador = StoredValue::new_local(None::<TimeoutHandle>);

    let id = esc.manejadores.registrar(Rc::new(move |ev| {
        let r = practica.try_update_value(|p| p.as_mut().map(|p| (p.update(&ev.state.heard, ev.state.onset, ev.time_ms), p.stats()))).flatten();
        let Some((Ok(r), s)) = r else { return };
        check.set(Some(r.check));
        sosten.set(r.holding);
        if r.advanced {
            indice.set(r.index);
            ronda.set(r.round);
            ultimo_cambio.set(r.last_change_ms);
            stats.set(s);
            destello.set(true);
            if let Some(Some(h)) = temporizador.try_get_value() {
                h.clear();
            }
            let h = set_timeout_with_handle(move || { destello.try_set(false); }, std::time::Duration::from_millis(350)).ok();
            temporizador.try_set_value(h);
        }
    }));
    on_cleanup(move || {
        esc.manejadores.quitar(id);
        if let Some(Some(h)) = temporizador.try_get_value() {
            h.clear();
        }
    });

    let empezar = move |lista: Vec<Guardado>| {
        practica.set_value(Some(ProgressionPractice::new(lista.iter().map(|g| g.chord.clone()).collect())));
        vuelta_lista.set(lista);
        indice.set(0);
        ronda.set(0);
        check.set(None);
        sosten.set(0.0);
        ultimo_cambio.set(None);
        stats.set(vec![]);
        corriendo.set(true);
        ocupada.run(true);
    };
    let terminar = move || {
        practica.set_value(None);
        corriendo.set(false);
        ocupada.run(false);
    };
    Effect::new(move |_| {
        if corriendo.get() && !escuchando.get() {
            terminar();
        }
    });

    let objetivo = move || vuelta_lista.with(|l| l.get(indice.get()).cloned());
    let siguiente = move || vuelta_lista.with(|l| if l.is_empty() { None } else { Some(l[(indice.get() + 1) % l.len()].chord.clone()) });
    let kind = esc.kind;
    let diagrama = move || {
        let Some(t) = objetivo() else { return ().into_any() };
        let k = kind.get();
        if k != Some("guitar") {
            return acorde_en(&t.chord, k);
        }
        let frets = rank_guitar_shapes(chroma(&t.chord.root), &t.chord.kind, &t.played).into_iter().next();
        diagrama_guitarra(&t.chord, frets.as_ref())
    };
    let taladrar = Callback::new(move |s: TransitionStat| {
        let l = vuelta_lista.get_untracked();
        if let (Some(a), Some(b)) = (l.get(s.from).cloned(), l.get(s.to).cloned()) {
            empezar(vec![a, b]);
        }
    });

    move || {
        if acordes.with(|a| a.len() < 2) && !corriendo.get() {
            return view! { <p class="muted" style="font-size: 13px; margin: 6px 0px 0px;">"Necesitas al menos dos acordes en tu progresión."</p> }.into_any();
        }
        if !corriendo.get() {
            return view! {
                <div style="margin-top: 6px;">
                    <p class="muted" style="font-size: 13px; margin: 0px 0px 10px;">
                        "Te marca cada acorde y solo avanza cuando suena bien. Al terminar sabrás qué cambio te cuesta más."
                    </p>
                    <div class="row">
                        <button class="btn" disabled=move || !escuchando.get() || ocupada_fuera.get() on:click=move |_| empezar(acordes.get_untracked())>"▶ Empezar práctica"</button>
                        {move || (!escuchando.get()).then(|| view! { <span class="muted" style="font-size: 13px;">"Pulsa “Empezar a escuchar” primero."</span> })}
                    </div>
                    {move || (!stats.with(|s| s.is_empty())).then(|| view! { <Resultados stats=stats.get() taladrar /> })}
                </div>
            }.into_any();
        }
        view! {
            <div style="margin-top: 8px;">
                <div class="practice-strip">
                    {move || vuelta_lista.get().into_iter().enumerate().map(|(i, g)| {
                        let idx = indice.get();
                        let clase = format!("practice-step {}", if i == idx { "current" } else if i < idx { "done" } else { "" });
                        view! { <span class=clase>{chord_symbol(&g.chord)}</span> }
                    }).collect_view()}
                </div>

                <div class=move || format!("practice-stage {} {}", if destello.get() { "flash" } else { "" }, check.with(|c| c.as_ref().map(|c| estado(c.status)).unwrap_or("")))>
                    <div class="practice-now">
                        <span class="listen-eyebrow">"Toca ahora"</span>
                        <span class="practice-chord">{move || objetivo().map(|t| chord_symbol(&t.chord)).unwrap_or_default()}</span>
                        <span class="practice-hold"><Relleno valor=sosten /></span>
                        <p class="practice-feedback" aria-live="polite">{move || {
                            let t = objetivo().map(|t| t.chord);
                            match check.get() {
                                None => "Rasguea el acorde".to_string(),
                                Some(c) => match estado(c.status) {
                                    "silent" => "Rasguea el acorde".to_string(),
                                    "correct" => "✓ Suena bien, déjalo sonar".to_string(),
                                    _ => {
                                        let nombre = |v: &[i32]| v.iter().map(|pc| nombre_pc(t.as_ref(), *pc)).collect::<Vec<_>>().join(" y ");
                                        let partes: Vec<String> = [
                                            if c.missing.is_empty() { String::new() } else { format!("Falta {}", nombre(&c.missing)) },
                                            if c.extra.is_empty() { String::new() } else { format!("sobra {}", nombre(&c.extra)) },
                                        ].into_iter().filter(|s| !s.is_empty()).collect();
                                        if partes.is_empty() { "Casi".to_string() } else { partes.join(", ") }
                                    }
                                },
                            }
                        }}</p>
                        <p class="muted" style="font-size: 13px; margin: 6px 0px 0px;">
                            "Después: "<strong>{move || siguiente().map(|c| chord_symbol(&c)).unwrap_or_default()}</strong>
                            {move || ultimo_cambio.get().map(|ms| view! { " · último cambio: "<strong>{segundos(ms)}</strong> })}
                            {move || {
                                let r = ronda.get();
                                (r > 0).then(|| format!(" · {r} {}", if r == 1 { "vuelta" } else { "vueltas" }))
                            }}
                        </p>
                    </div>
                    <div class="listen-diagram">{diagrama}</div>
                </div>

                <div class="row" style="margin-top: 10px;">
                    <button class="btn ghost small" on:click=move |_| terminar()>"■ Terminar práctica"</button>
                    <span class="muted" style="font-size: 12px;">"Mientras practicas no se guarda nada en tu progresión."</span>
                </div>

                {move || (!stats.with(|s| s.is_empty())).then(|| view! { <Resultados stats=stats.get() taladrar /> })}
            </div>
        }.into_any()
    }
}

#[component]
fn Resultados(stats: Vec<TransitionStat>, taladrar: Callback<TransitionStat>) -> impl IntoView {
    let lento = stats[0].clone();
    let max = stats.iter().map(|s| s.average_ms).fold(1.0f64, f64::max);
    let varios = stats.len() > 1;
    view! {
        <div class="practice-results">
            <h4>"Tus cambios"</h4>
            {stats.into_iter().map(|s| view! {
                <div class="practice-row">
                    <span class="practice-label">{s.label.clone()}</span>
                    <div class="practice-bar"><i style=format!("width: {}%;", (s.average_ms / max) * 100.0)></i></div>
                    <span class="practice-time">{segundos(s.average_ms)}</span>
                    <span class="muted practice-best">"mejor "{segundos(s.best_ms)}</span>
                </div>
            }).collect_view()}
            {varios.then(|| {
                let etiqueta = lento.label.clone();
                view! {
                    <div class="row" style="margin-top: 8px;">
                        <span style="font-size: 13px;">"El que más te cuesta: "<strong>{etiqueta}</strong></span>
                        <button class="btn small" on:click=move |_| taladrar.run(lento.clone())>"Practicar solo este cambio"</button>
                    </div>
                }
            })}
        </div>
    }
}

