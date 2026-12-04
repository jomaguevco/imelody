//! Lo que suena en la batería (port de DrumStage.tsx): el último golpe en grande, el tempo y los golpes de los
//! últimos segundos, una fila por pieza.
use imelody_core::analysis::drums::{DrumHit, DrumKind, DRUM_LABELS};
use leptos::prelude::*;

const FILAS: [DrumKind; 4] = [DrumKind::Cymbal, DrumKind::Snare, DrumKind::Tom, DrumKind::Kick];
/// Milisegundos de historia que se dibujan.
const SPAN_MS: f64 = 4000.0;

#[derive(Clone, Default)]
pub struct VistaBateria {
    pub hits: Vec<DrumHit>,
    pub last: Option<DrumHit>,
    pub bpm: Option<f64>,
    pub now_ms: f64,
}

pub fn nombre(k: DrumKind) -> &'static str {
    match k {
        DrumKind::Kick => "kick",
        DrumKind::Snare => "snare",
        DrumKind::Tom => "tom",
        DrumKind::Cymbal => "cymbal",
    }
}

fn etiqueta(k: DrumKind) -> &'static str {
    DRUM_LABELS.iter().find(|(id, _)| *id == nombre(k)).map(|(_, l)| *l).unwrap_or("")
}

#[component]
pub fn Bateria(vista: RwSignal<VistaBateria>, #[prop(into)] escuchando: Signal<bool>, #[prop(into)] tempo: Signal<f64>, usar_tempo: Callback<f64>) -> impl IntoView {
    view! {
        <div class="listen-stage drum-stage">
            <div class="listen-now" aria-live="polite">
                <span class="listen-eyebrow">"Golpe"</span>
                {move || vista.with(|v| {
                    let fresco = v.last.as_ref().is_some_and(|l| v.now_ms - l.time_ms < 250.0);
                    let clase = format!(
                        "listen-chord drum-hit {} {}",
                        v.last.as_ref().map(|l| format!("drum-{}", nombre(l.kind))).unwrap_or_else(|| "idle".into()),
                        if fresco { "fresh" } else { "" }
                    );
                    view! { <span class=clase>{v.last.as_ref().map(|l| etiqueta(l.kind)).unwrap_or("—")}</span> }
                })}
                <span class="muted">{move || {
                    if escuchando.get() {
                        if vista.with(|v| v.last.is_some()) { "Sigue tocando: el tempo se calcula con los últimos 8 s" } else { "Toca un ritmo" }
                    } else {
                        "Pulsa “Empezar a escuchar”"
                    }
                }}</span>
                <span class="drum-bpm">{move || match vista.with(|v| v.bpm) {
                    Some(bpm) => {
                        let igual = bpm == tempo.get();
                        view! {
                            <strong>{format!("{bpm}")}</strong>" BPM"
                            {(!igual).then(|| view! {
                                <button class="btn ghost small" on:click=move |_| usar_tempo.run(bpm)>"Usar este tempo en la app"</button>
                            })}
                            {igual.then(|| view! { <span class="muted">" · igual que el de la app"</span> })}
                        }.into_any()
                    }
                    None => view! { <span class="muted">"Tempo: toca unos compases…"</span> }.into_any(),
                }}</span>
            </div>
            <div class="drum-timeline" aria-label="Golpes de los últimos 4 segundos">
                {FILAS.iter().map(|&kind| view! {
                    <div class="drum-row">
                        <span class="drum-row-label">{etiqueta(kind)}</span>
                        <div class="drum-lane">{move || vista.with(|v| {
                            let mut lineas = Vec::new();
                            if let Some(bpm) = v.bpm {
                                let beat_ms = 60000.0 / bpm;
                                // Líneas de pulso alineadas con el último golpe: dan una idea de si vas a tempo.
                                let ancla = v.last.as_ref().map(|l| l.time_ms).unwrap_or(v.now_ms);
                                let n = (SPAN_MS / beat_ms).ceil() as usize + 1;
                                for i in 0..n {
                                    let t = ancla - i as f64 * beat_ms;
                                    let x = 100.0 - ((v.now_ms - t) / SPAN_MS) * 100.0;
                                    if (0.0..=100.0).contains(&x) {
                                        lineas.push(view! { <i class="drum-beat" style=format!("left: {x}%;")></i> });
                                    }
                                }
                            }
                            let puntos = v.hits.iter().filter(|h| h.kind == kind && v.now_ms - h.time_ms <= SPAN_MS).map(|h| {
                                let x = 100.0 - ((v.now_ms - h.time_ms) / SPAN_MS) * 100.0;
                                view! { <b class=format!("drum-dot drum-{}", nombre(kind)) style=format!("left: {x}%;")></b> }
                            }).collect_view();
                            view! { {lineas}{puntos} }
                        })}</div>
                    </div>
                }).collect_view()}
            </div>
        </div>
    }
}
