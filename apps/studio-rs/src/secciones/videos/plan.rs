//! Qué se analiza de un vídeo (port de apps/studio/src/analysisPlan.ts) y las casillas para elegirlo
//! (AnalysisOptions.tsx).
use leptos::prelude::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Plan {
    /// Acordes, tonalidad, tempo y compases.
    pub chords: bool,
    /// Letra oficial y la transcrita de la voz, con los acordes encima.
    pub lyrics: bool,
    /// Cantar con la bola: la melodía de la voz nota a nota (y la letra).
    pub karaoke: bool,
    /// Partituras y tablaturas de estos instrumentos.
    pub parts: Vec<String>,
    /// Leer la tablatura que sale escrita en la imagen del vídeo.
    pub video_tab: bool,
}

/// (id, etiqueta, pista, coste).
pub const PARTS: [(&str, &str, &str, u32); 8] = [
    ("guitar", "Guitarra", "Tablatura y partitura (solista y acompañamiento)", 2),
    ("bass", "Bajo", "Tablatura del bajo", 1),
    ("piano", "Piano / teclado", "Partitura a dos manos", 2),
    ("drums", "Batería", "El ritmo de cada compás", 0),
    ("ukulele", "Ukelele", "Si suena un ukelele (se escucha en la mezcla)", 1),
    ("violin", "Violín", "Si suena un violín", 1),
    ("vocals", "Voz (partitura)", "La melodía que se canta, en notas", 1),
    ("other", "Otros instrumentos", "Vientos, cuerdas, sintetizadores…", 1),
];

pub fn empty() -> Plan {
    Plan::default()
}

/// Lo de siempre: los vídeos de antes (sin plan) se analizan enteros.
pub fn full() -> Plan {
    Plan { chords: true, lyrics: true, karaoke: true, parts: PARTS.iter().map(|p| p.0.to_string()).collect(), video_tab: true }
}

/// Atajos: (id, etiqueta, plan).
pub fn presets() -> Vec<(&'static str, &'static str, Plan)> {
    let con = |f: fn(&mut Plan)| {
        let mut p = empty();
        p.chords = true;
        f(&mut p);
        p
    };
    vec![
        ("chords", "Solo acordes", con(|_| {})),
        (
            "sing",
            "Para cantar",
            con(|p| {
                p.lyrics = true;
                p.karaoke = true;
            }),
        ),
        ("play", "Para tocar", con(|p| p.parts = ["guitar", "bass", "piano", "drums"].map(String::from).to_vec())),
        ("all", "Todo", full()),
    ]
}

/// Lo que de verdad se hace, con lo que arrastra cada opción.
pub fn normalize(p: &Plan) -> Plan {
    let karaoke = p.karaoke;
    let lyrics = p.lyrics || karaoke;
    let parts: Vec<String> = PARTS.iter().map(|x| x.0.to_string()).filter(|id| p.parts.contains(id)).collect();
    let chords = p.chords || lyrics || karaoke || !parts.is_empty() || p.video_tab;
    Plan { chords, lyrics, karaoke, parts, video_tab: p.video_tab }
}

pub fn has_any(p: &Plan) -> bool {
    normalize(p).chords
}

/// ¿Hacen falta las notas de esta pista? La voz, para su partitura o para el karaoke.
pub fn needs_notes(p: &Plan, stem: &str) -> bool {
    if stem == "vocals" {
        return p.karaoke || p.parts.iter().any(|x| x == "vocals");
    }
    p.parts.iter().any(|x| x == stem)
}

pub fn needs_lyrics(p: &Plan) -> bool {
    p.lyrics || p.karaoke
}

pub fn needs_instruments(p: &Plan) -> bool {
    !p.parts.is_empty() || p.video_tab
}

/// Lo que añade `b` sobre `a`.
pub fn adds(a: &Plan, b: &Plan) -> bool {
    let n = normalize(b);
    (n.chords && !a.chords) || (n.lyrics && !a.lyrics) || (n.karaoke && !a.karaoke) || (n.video_tab && !a.video_tab) || n.parts.iter().any(|x| !a.parts.contains(x))
}

/// Rápido, medio o lento.
pub fn speed(p: &Plan) -> (&'static str, u8) {
    let n = normalize(p);
    let mut cost = 2;
    if n.lyrics {
        cost += 2;
    }
    if n.karaoke || n.parts.iter().any(|x| x == "vocals") {
        cost += 1;
    }
    for part in PARTS {
        if n.parts.iter().any(|x| x == part.0) && part.0 != "vocals" {
            cost += part.3;
        }
    }
    if !n.parts.is_empty() {
        cost += 1;
    }
    if n.video_tab {
        cost += 3;
    }
    if cost <= 3 {
        ("Rápido", 0)
    } else if cost <= 8 {
        ("Medio", 1)
    } else {
        ("Lento", 2)
    }
}

/// Lo pedido de un vídeo, en corto (en la lista): «acordes · letra · guitarra».
pub fn summary(p: &Plan) -> String {
    let mut bits: Vec<String> = vec![];
    if p.chords {
        bits.push("acordes".into());
    }
    if p.lyrics && !p.karaoke {
        bits.push("letra".into());
    }
    if p.karaoke {
        bits.push("karaoke".into());
    }
    for (id, label, _, _) in PARTS {
        if p.parts.iter().any(|x| x == id) {
            bits.push(label.to_lowercase());
        }
    }
    if p.video_tab {
        bits.push("TAB del vídeo".into());
    }
    bits.join(" · ")
}

#[component]
fn Check(
    #[prop(into)] on: Signal<bool>,
    #[prop(into)] locked: Signal<bool>,
    on_toggle: Callback<()>,
    label: &'static str,
    hint: &'static str,
    #[prop(into)] note: Signal<Option<&'static str>>,
) -> impl IntoView {
    view! {
        <label class=move || format!("ana-opt {} {}", if on.get() { "on" } else { "" }, if locked.get() { "locked" } else { "" })>
            <input type="checkbox" prop:checked=move || on.get() disabled=move || locked.get() on:change=move |_| on_toggle.run(()) />
            <span>
                <strong>{label}</strong>
                <small>{move || note.get().unwrap_or(hint)}</small>
            </span>
        </label>
    }
}

/// Qué analizar de un vídeo: casillas agrupadas y atajos. `done`: lo que ya se analizó (sale marcado y bloqueado).
#[component]
pub fn AnalysisOptions(value: RwSignal<Option<Plan>>, #[prop(into)] done: Signal<Option<Plan>>) -> impl IntoView {
    let v = move || value.get().unwrap_or_default();
    let eff = move || normalize(&v());
    let set = move |f: Box<dyn Fn(&mut Plan)>| {
        value.update(|p| {
            if let Some(p) = p {
                f(p)
            }
        })
    };
    let speed = move || {
        let val = v();
        match done.get() {
            Some(d) => speed(&Plan { chords: val.chords && !d.chords, ..val }),
            None => speed(&val),
        }
    };
    let ya = |b: bool| if b { Some("Ya analizado") } else { None };
    view! {
        <div class="ana-options">
            <div class="ana-presets">
                <span class="field-label">"Rápido"</span>
                {presets()
                    .into_iter()
                    .map(|(_, label, plan)| {
                        let plan = StoredValue::new(plan);
                        view! {
                            <button class="btn small ghost" on:click=move |_| {
                                let p = plan.get_value();
                                value.set(Some(match done.get_untracked() {
                                    Some(d) => {
                                        let mut parts = p.parts.clone();
                                        for x in d.parts {
                                            if !parts.contains(&x) {
                                                parts.push(x);
                                            }
                                        }
                                        Plan { parts, ..p }
                                    }
                                    None => p,
                                }));
                            }>{label}</button>
                        }
                    })
                    .collect_view()}
                <button class="btn small ghost" on:click=move |_| value.set(Some(done.get_untracked().unwrap_or_default()))>"Nada"</button>
            </div>

            <div class="ana-group">
                <span class="field-label">"Acordes"</span>
                <Check on=Signal::derive(move || eff().chords)
                    locked=Signal::derive(move || done.get().is_some_and(|d| d.chords) || (eff().chords && !v().chords))
                    on_toggle=Callback::new(move |_| set(Box::new(|p| p.chords = !p.chords)))
                    label="Acordes, tonalidad y tempo" hint="Los acordes junto al vídeo, la progresión y los compases"
                    note=Signal::derive(move || {
                        if done.get().is_some_and(|d| d.chords) {
                            Some("Ya analizado")
                        } else if eff().chords && !v().chords {
                            Some("Incluido: lo necesitan las demás opciones")
                        } else {
                            None
                        }
                    }) />
            </div>

            <div class="ana-group">
                <span class="field-label">"Cantar"</span>
                <Check on=Signal::derive(move || eff().lyrics)
                    locked=Signal::derive(move || done.get().is_some_and(|d| d.lyrics) || (eff().lyrics && !v().lyrics))
                    on_toggle=Callback::new(move |_| set(Box::new(|p| p.lyrics = !p.lyrics)))
                    label="Letra con acordes" hint="La letra oficial y la que se oye en la voz"
                    note=Signal::derive(move || {
                        if done.get().is_some_and(|d| d.lyrics) {
                            Some("Ya analizado")
                        } else if eff().lyrics && !v().lyrics {
                            Some("Incluida: el karaoke la necesita")
                        } else {
                            None
                        }
                    }) />
                <Check on=Signal::derive(move || eff().karaoke)
                    locked=Signal::derive(move || done.get().is_some_and(|d| d.karaoke))
                    on_toggle=Callback::new(move |_| set(Box::new(|p| p.karaoke = !p.karaoke)))
                    label="Karaoke" hint="Cantar encima con la bola y puntuación (incluye la letra)"
                    note=Signal::derive(move || ya(done.get().is_some_and(|d| d.karaoke))) />
            </div>

            <div class="ana-group">
                <span class="field-label">"Partituras y tablaturas"</span>
                <div class="ana-parts">
                    {PARTS
                        .into_iter()
                        .map(|(id, label, hint, _)| {
                            let hecho = move || done.get().is_some_and(|d| d.parts.iter().any(|x| x == id));
                            view! {
                                <Check on=Signal::derive(move || eff().parts.iter().any(|x| x == id))
                                    locked=Signal::derive(hecho)
                                    on_toggle=Callback::new(move |_| set(Box::new(move |p| {
                                        if p.parts.iter().any(|x| x == id) {
                                            p.parts.retain(|x| x != id);
                                        } else {
                                            p.parts.push(id.to_string());
                                        }
                                    })))
                                    label=label hint=hint
                                    note=Signal::derive(move || ya(hecho())) />
                            }
                        })
                        .collect_view()}
                </div>
            </div>

            <div class="ana-group">
                <span class="field-label">"Extra"</span>
                <Check on=Signal::derive(move || eff().video_tab)
                    locked=Signal::derive(move || done.get().is_some_and(|d| d.video_tab))
                    on_toggle=Callback::new(move |_| set(Box::new(|p| p.video_tab = !p.video_tab)))
                    label="Leer la tablatura del vídeo" hint="Para covers con la TAB escrita en pantalla (lento)"
                    note=Signal::derive(move || ya(done.get().is_some_and(|d| d.video_tab))) />
            </div>

            <p class=move || format!("ana-speed level-{}", speed().1)>
                "Siempre se separa en pistas (voz, batería, bajo, guitarra, piano y resto). Con lo elegido: "
                <strong>{move || speed().0}</strong>
                "."
            </p>
        </div>
    }
}
