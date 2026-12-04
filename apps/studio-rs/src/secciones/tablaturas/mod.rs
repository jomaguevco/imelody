//! «Tablaturas» (port de apps/studio/src/components/TabsPanel.tsx). La tablatura dibujada y sus controles están en
//! `vista` (TabView.tsx) y abrir una partitura de la biblioteca en `partitura` (scoreLoader.ts): ambas públicas para
//! las secciones que las usen al portarse. «Mis tablaturas» (`imelody.tabs.saved`) también: Descargar añade ahí.
//!
//! Digitar, pasar a texto, leer tablaturas de internet, ejercicios, cancionero y seguir la práctica: imelody-core.
//! Lo que sigue en JS: el reproductor (`player`), la entrada de audio (`afinador.start`, lo mismo que
//! useInstrumentInput) y el puente de escritorio (`window.imelodyDesktop.scores`).
pub mod partitura;
pub mod vista;

use std::collections::HashSet;

use imelody_core::analysis::listen::{analyze_frame, recommended_frame_size, AnalyzeOptions, ListenInstrument};
use imelody_core::score::analysis::js_to_fixed;
use imelody_core::score::follower::{FollowOptions, FollowStatus, PracticeStep, ScoreFollower};
use imelody_core::score::musicxml::js_num_str;
use imelody_core::songs::songbook::{song_melody, SONGBOOK};
use imelody_core::tab::exercises::tab_exercises;
use imelody_core::tab::tab::{best_octave_shift, finger_tab, parse_tab_text, tab_to_text, tuning_by_id, TabColumn, TabEvent, TabOptions, TabPosition, TabTextOptions, Tuning};
use imelody_core::theory::note::{from_midi, note_to_string};
use leptos::prelude::*;
use serde::Deserialize;
use serde_json::json;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;

use crate::ctx::Ctx;
use crate::js;
use partitura::ScoreMeta;
use vista::{TabControls, TabView};

/// Lo que otras pestañas mandan para ver como tablatura.
pub const TAB_REQUEST_KEY: &str = "imelody.tabs.request";
const TUNING_KEY: &str = "imelody.tabs.tuning";
pub const SAVED_KEY: &str = "imelody.tabs.saved";

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct TabRequest {
    title: String,
    events: Vec<TabEvent>,
    beats: f64,
    tempo: f64,
    tuning_id: Option<String>,
    capo: Option<f64>,
    return_to: Option<String>,
    return_song_id: Option<String>,
    return_chain: Option<String>,
}

fn return_label(to: &str) -> &'static str {
    match to {
        "videos" => "← Volver al vídeo",
        "explore" => "← Volver a la canción",
        _ => "← Volver a la partitura",
    }
}

/// Una tablatura abierta: de dónde viene y, si la trae, su digitación exacta.
#[derive(Clone, Debug, PartialEq)]
struct Source {
    id: String,
    title: String,
    subtitle: Option<String>,
    events: Vec<TabEvent>,
    beats: f64,
    tempo: f64,
    tip: Option<String>,
    fixed: Option<Vec<TabColumn>>,
    fixed_tuning: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
struct Vuelta {
    to: String,
    song_id: Option<String>,
    chain: Option<String>,
}

/* ---------------- «Mis tablaturas» ---------------- */

/// Una tablatura guardada (`SavedTab`).
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SavedTab {
    pub id: String,
    pub title: String,
    pub events: Vec<TabEvent>,
    pub beats: f64,
    pub tempo: f64,
    pub tuning_id: String,
    pub capo: f64,
    pub saved: String,
    /// Digitación exacta (si la corregiste a mano en el editor).
    pub fixed: Option<Vec<TabColumn>>,
}

/// Una entrada de «Mis tablaturas»: su JSON tal cual (se reescribe igual) y lo leído.
#[derive(Clone, Debug, PartialEq)]
pub struct Guardada {
    pub json: String,
    pub tab: SavedTab,
}

/// Una tablatura nueva para «Mis tablaturas» (`Omit<SavedTab, 'id' | 'saved'>`).
#[derive(Clone, Debug, PartialEq)]
pub struct TabNueva {
    pub title: String,
    pub events: Vec<TabEvent>,
    pub beats: f64,
    pub tempo: f64,
    pub tuning_id: String,
    pub capo: f64,
    pub fixed: Option<Vec<TabColumn>>,
}

fn stringify(v: &JsValue) -> String {
    js_sys::JSON::stringify(v).ok().and_then(|s| s.as_string()).unwrap_or_else(|| "null".into())
}

fn guardada(json: String) -> Guardada {
    let tab = serde_json::from_str(&json).unwrap_or_default();
    Guardada { json, tab }
}

/// `loadSaved()`.
pub fn cargar_guardadas() -> Vec<Guardada> {
    let Some(raw) = js::storage_get(SAVED_KEY) else { return vec![] };
    let Ok(v) = js_sys::JSON::parse(&raw) else { return vec![] };
    let Ok(lista) = v.dyn_into::<js_sys::Array>() else { return vec![] };
    lista.iter().map(|e| guardada(stringify(&e))).collect()
}

fn escribir_guardadas(lista: &[Guardada]) {
    let partes: Vec<&str> = lista.iter().map(|g| g.json.as_str()).collect();
    js::storage_set(SAVED_KEY, &format!("[{}]", partes.join(",")));
}

fn base36(x: f64) -> String {
    js_sys::Number::from(x).to_string_with_radix(36).map(String::from).unwrap_or_default()
}

fn ahora_iso() -> String {
    js_sys::Date::new_0().to_iso_string().into()
}

/// Objeto de JS con el orden de claves de TabsPanel (`title, events, beats, tempo, tuningId, capo[, fixed]`).
fn tab_js(t: &TabNueva) -> JsValue {
    let mut pares: Vec<(&str, JsValue)> = vec![
        ("title", t.title.clone().into()),
        ("events", js::to_js(&t.events)),
        ("beats", t.beats.into()),
        ("tempo", t.tempo.into()),
        ("tuningId", t.tuning_id.clone().into()),
        ("capo", t.capo.into()),
    ];
    if let Some(f) = &t.fixed {
        pares.push(("fixed", js::to_js(f)));
    }
    js::obj(&pares)
}

/// Añade una tablatura a «Mis tablaturas» desde otra sección (las descargadas): `addSavedTab`.
pub fn add_saved_tab(tab: &TabNueva) -> SavedTab {
    let entry = tab_js(tab);
    let azar: String = base36(js_sys::Math::random()).chars().skip(2).take(3).collect();
    let _ = js_sys::Reflect::set(&entry, &"id".into(), &format!("mia-{}{}", base36(js_sys::Date::now()), azar).into());
    let _ = js_sys::Reflect::set(&entry, &"saved".into(), &ahora_iso().into());
    let nueva = guardada(stringify(&entry));
    let mut lista = vec![nueva.clone()];
    lista.extend(cargar_guardadas());
    escribir_guardadas(&lista);
    nueva.tab
}

/* ---------------- Instrumentos ---------------- */

const FAMILIES: [(&str, &str, &str); 6] = [
    ("guitar", "Guitarra", "guitar"),
    ("bass", "Bajo", "bass"),
    ("ukulele", "Ukelele", "ukulele"),
    ("charango", "Charango", "charango"),
    ("violin", "Violín", "violin"),
    ("mandolin", "Mandolina", "mandolin"),
];

/// Instrumento que escucha la práctica según la afinación.
fn listen_for(t: &Tuning) -> ListenInstrument {
    match t.instrument.as_str() {
        "bass" => ListenInstrument::Bass,
        "ukulele" => ListenInstrument::Ukulele,
        "charango" => ListenInstrument::Charango,
        "violin" | "mandolin" => ListenInstrument::Violin,
        _ => ListenInstrument::Acoustic,
    }
}

const EXAMPLE: &str = "e|-------0-------|-------0-------|-------0-------|-------0-------|
B|-----1---1-----|-----1---1-----|-----0---0-----|-----3---3-----|
G|---2-------2---|---0-------0---|---0-------0---|---2-------2---|
D|-2-------------|---------------|---------------|---------------|
A|0--------------|-3-------------|---------------|---------------|
E|---------------|---------------|-3-------------|-1-------------|";

fn player() -> JsValue {
    js::get(&js::islas(), "player")
}

fn tocar(metodo: &'static str, args: Vec<JsValue>) {
    leptos::task::spawn_local(async move {
        if let Err(e) = js::call_async(&player(), metodo, &args).await {
            web_sys::console::warn_2(&format!("reproductor.{metodo}:").into(), &e);
        }
    });
}

fn parar_reproductor() {
    let _ = js::call(&player(), "stop", &[]);
}

fn alturas(c: &TabColumn) -> JsValue {
    js::to_js(&c.positions.iter().map(|p| from_midi(p.midi as i32, false)).collect::<Vec<_>>())
}

fn nota(m: f64) -> String {
    note_to_string(&from_midi(m as i32, false))
}

fn main_el() -> Option<web_sys::Element> {
    document().query_selector("main.workspace-main").ok().flatten()
}

/// Sigue lo que suena: en cada fotograma, la columna que suena; al terminar (o pararse), -1.
#[allow(clippy::too_many_arguments)]
fn seguir(mi: u32, vigente: StoredValue<u32>, play_col: RwSignal<i32>, bpm: f64, starts: std::rc::Rc<Vec<f64>>, mut started: bool, mut waited: u32) {
    request_animation_frame(move || {
        if vigente.try_get_value() != Some(mi) {
            return;
        }
        let beat = match js::get(&player(), "sequencePosition").as_f64() {
            None => {
                // Aún no ha empezado (unos fotogramas) o ya terminó.
                waited += if started { 0 } else { 1 };
                if started || waited > 180 {
                    -1.0
                } else {
                    return seguir(mi, vigente, play_col, bpm, starts, started, waited);
                }
            }
            Some(t) => {
                started = true;
                (t * bpm) / 60.0
            }
        };
        let mut i = -1;
        if beat >= 0.0 {
            for (k, s) in starts.iter().enumerate() {
                if *s > beat + 1e-3 {
                    break;
                }
                i = k as i32;
            }
        }
        if play_col.try_get_untracked().is_some_and(|p| p != i) {
            play_col.set(i);
        }
        if beat >= 0.0 {
            seguir(mi, vigente, play_col, bpm, starts, started, waited);
        }
    });
}

fn card(title: String, sub: String, on_click: impl Fn() + 'static, extra: Option<AnyView>) -> impl IntoView {
    view! {
        <button class="explore-card" on:click=move |_| on_click()>
            <strong>{title}</strong>
            <span class="muted">{sub}</span>
            {extra}
        </button>
    }
}

#[derive(Default)]
struct Abrir {
    tuning_id: Option<String>,
    capo: f64,
    transpose: f64,
}

#[component]
pub fn Tablaturas(ctx: Ctx) -> impl IntoView {
    let return_to = RwSignal::new(None::<Vuelta>);
    let source = RwSignal::new(None::<Source>);
    let text = RwSignal::new(String::new());
    let error = RwSignal::new(None::<String>);
    let notice = RwSignal::new(None::<String>);
    let library = RwSignal::new(Vec::<ScoreMeta>::new());
    let saved = RwSignal::new(cargar_guardadas());
    let query = RwSignal::new(String::new());
    let tuning_id = RwSignal::new(js::storage_get(TUNING_KEY).unwrap_or_else(|| "guitar".into()));
    let capo = RwSignal::new(0.0_f64);
    let transpose = RwSignal::new(0.0_f64);
    let practicing = RwSignal::new(false);
    let cursor = RwSignal::new(-1_i32);
    let status = RwSignal::new("waiting");
    let heard = RwSignal::new(Vec::<f64>::new());
    let follower = StoredValue::new_local(None::<ScoreFollower>);
    let tuning = Memo::new(move |_| tuning_by_id(&tuning_id.get()));
    let family = Memo::new(move |_| tuning.get().instrument);

    Effect::new(move |_| js::storage_set(TUNING_KEY, &tuning_id.get()));
    let set_saved = move |lista: Vec<Guardada>| {
        escribir_guardadas(&lista);
        saved.set(lista);
    };

    /* ---------- Navegación: la biblioteca o una tablatura abierta ---------- */
    let list_scroll = StoredValue::new(0_i32);
    // Cuenta cada tablatura que se abre: guardar o editar la misma no cuenta como abrir otra.
    let open_key = RwSignal::new(0_u32);
    let open_source = move |s: Source, opts: Abrir| {
        if source.with_untracked(Option::is_none) {
            list_scroll.set_value(main_el().map(|m| m.scroll_top()).unwrap_or(0));
        }
        open_key.update(|k| *k += 1);
        source.set(Some(s));
        if let Some(t) = opts.tuning_id.filter(|t| !t.is_empty()) {
            tuning_id.set(t);
        }
        capo.set(opts.capo);
        transpose.set(opts.transpose + 0.0);
        error.set(None);
        request_animation_frame(|| {
            if let Some(m) = main_el() {
                m.set_scroll_top(0);
            }
        });
    };
    let back = move || {
        let _ = js::call(&js::islas(), "stopAllPlayback", &[]);
        source.set(None);
        return_to.set(None);
        let top = list_scroll.get_value();
        request_animation_frame(move || {
            if let Some(m) = main_el() {
                m.set_scroll_top(top);
            }
        });
    };
    let teclas = window_event_listener(leptos::ev::keydown, move |ev| {
        let en_campo = ev
            .target()
            .and_then(|t| t.dyn_into::<web_sys::Element>().ok())
            .is_some_and(|t| matches!(t.tag_name().as_str(), "INPUT" | "TEXTAREA" | "SELECT"));
        if ev.key() == "Escape" && source.with_untracked(Option::is_some) && !en_campo {
            back();
        }
    });
    on_cleanup(move || teclas.remove());

    // Al entrar: lo que manden otras pestañas y la lista de partituras.
    if let Some(raw) = js::storage_get(TAB_REQUEST_KEY) {
        // Se quita antes de leerla: una petición estropeada no debe repetirse en cada visita.
        if let Some(s) = js::window().local_storage().ok().flatten() {
            let _ = s.remove_item(TAB_REQUEST_KEY);
        }
        if let Ok(req) = serde_json::from_str::<TabRequest>(&raw) {
            return_to.set(req.return_to.clone().map(|to| Vuelta { to, song_id: req.return_song_id.clone(), chain: req.return_chain.clone() }));
            let t = tuning_by_id(req.tuning_id.as_deref().unwrap_or(&tuning_id.get_untracked()));
            let c = req.capo.unwrap_or(0.0);
            let tr = best_octave_shift(&req.events, &t, &TabOptions { capo: Some(c), ..Default::default() });
            open_source(
                Source {
                    id: format!("req-{}", js_sys::Date::now()),
                    title: req.title,
                    subtitle: None,
                    events: req.events,
                    beats: req.beats,
                    tempo: req.tempo,
                    tip: None,
                    fixed: None,
                    fixed_tuning: None,
                },
                Abrir { tuning_id: Some(t.id), capo: c, transpose: tr },
            );
        }
    }
    leptos::task::spawn_local(async move {
        let l = partitura::lista().await;
        library.try_set(l.into_iter().filter(|m| m.status == "ready").collect());
    });

    /* ---------- Biblioteca de tablaturas ---------- */
    let exercises = tab_exercises();
    let matches = move |title: &str| {
        let q = query.with(|q| q.trim().to_lowercase());
        q.is_empty() || title.to_lowercase().contains(&q)
    };
    let shown_exercises = Memo::new(move |_| {
        let fam = family.get();
        let mine: Vec<usize> = (0..exercises.len()).filter(|&i| exercises[i].instrument == fam && matches(&exercises[i].title)).collect();
        // La mandolina comparte afinación con el violín: sus ejercicios valen.
        if !mine.is_empty() || fam != "mandolin" {
            mine
        } else {
            (0..exercises.len()).filter(|&i| exercises[i].instrument == "violin" && matches(&exercises[i].title)).collect()
        }
    });

    let open_exercise = move |i: usize| {
        let e = &exercises[i];
        let tid = if family.get_untracked() == e.instrument { e.tuning_id.clone() } else { tuning_id.get_untracked() };
        open_source(
            Source {
                id: e.id.clone(),
                title: e.title.clone(),
                subtitle: Some(e.category.clone()),
                events: e.events.clone(),
                beats: e.beats,
                tempo: e.tempo,
                tip: Some(e.tip.clone()),
                fixed: e.fixed.clone(),
                fixed_tuning: Some(e.tuning_id.clone()),
            },
            Abrir { tuning_id: Some(tid), ..Default::default() },
        );
    };
    let open_melody = move |i: usize| {
        let s = &SONGBOOK[i];
        let events: Vec<TabEvent> = song_melody(s)
            .unwrap_or_default()
            .into_iter()
            .map(|n| TabEvent { start: n.start, duration: n.duration, midis: vec![n.midi as f64], hint: None, exact: None })
            .collect();
        let tr = best_octave_shift(&events, &tuning.get_untracked(), &TabOptions::default());
        open_source(
            Source {
                id: s.id.clone(),
                title: s.title.clone(),
                subtitle: Some(s.artist.clone()),
                events,
                beats: s.beats,
                tempo: s.tempo,
                tip: s.tip.clone(),
                fixed: None,
                fixed_tuning: None,
            },
            Abrir { transpose: tr, ..Default::default() },
        );
    };
    let open_score = move |meta: ScoreMeta| {
        leptos::task::spawn_local(async move {
            let part = 0;
            match partitura::load_library_score(&meta).await {
                Ok(loaded) => {
                    if source.try_get_untracked().is_none() {
                        return;
                    }
                    let events = partitura::score_events(&loaded.score, part, None);
                    let beats = loaded.breakdown.time_signature.split('/').next().and_then(|b| b.trim().parse::<f64>().ok()).filter(|b| *b != 0.0);
                    let title = if loaded.breakdown.title.is_empty() { meta.title.clone() } else { loaded.breakdown.title.clone() };
                    let tr = best_octave_shift(&events, &tuning.get_untracked(), &TabOptions::default());
                    open_source(
                        Source {
                            id: format!("score-{}-{part}", meta.id),
                            title,
                            subtitle: loaded.score.parts.get(part).map(|p| p.name.clone()),
                            events,
                            beats: beats.unwrap_or(4.0),
                            tempo: loaded.breakdown.tempo,
                            tip: None,
                            fixed: None,
                            fixed_tuning: None,
                        },
                        Abrir { transpose: tr, ..Default::default() },
                    );
                }
                Err(e) => {
                    error.try_set(Some(e));
                }
            }
        });
    };
    let open_saved = move |id: &str| {
        let Some(s) = saved.with_untracked(|l| l.iter().find(|g| g.tab.id == id).map(|g| g.tab.clone())) else { return };
        let corregida = s.fixed.is_some();
        open_source(
            Source {
                id: s.id.clone(),
                title: s.title.clone(),
                subtitle: Some(if corregida { "Guardada (corregida a mano)" } else { "Guardada" }.into()),
                events: s.events.clone(),
                beats: s.beats,
                tempo: s.tempo,
                tip: None,
                fixed: s.fixed.clone(),
                fixed_tuning: corregida.then(|| s.tuning_id.clone()),
            },
            Abrir { tuning_id: Some(s.tuning_id.clone()), capo: s.capo, transpose: 0.0 },
        );
    };
    let from_text = move |value: String| match parse_tab_text(&value, Some(&tuning.get_untracked())) {
        Ok(parsed) => {
            let events = parsed.columns.iter().map(|c| TabEvent { start: c.event.start, duration: c.event.duration, midis: c.event.midis.clone(), hint: None, exact: None }).collect();
            open_source(
                Source {
                    id: format!("text-{}", js_sys::Date::now()),
                    title: "Tablatura pegada".into(),
                    subtitle: None,
                    events,
                    beats: 4.0,
                    tempo: 80.0,
                    tip: None,
                    fixed: Some(parsed.columns),
                    fixed_tuning: Some(parsed.tuning.id.clone()),
                },
                Abrir { tuning_id: Some(parsed.tuning.id), ..Default::default() },
            );
        }
        Err(e) => error.set(Some(e)),
    };

    /* ---------- La tablatura abierta ---------- */
    let columns = Memo::new(move |_| {
        source.with(|s| {
            let Some(s) = s else { return vec![] };
            let (tid, c, tr) = (tuning_id.get(), capo.get(), transpose.get());
            // La digitación exacta solo vale tal cual: misma afinación, sin cejilla ni transporte.
            if let (Some(f), Some(ft)) = (&s.fixed, &s.fixed_tuning) {
                if *ft == tid && c == 0.0 && tr == 0.0 {
                    return f.clone();
                }
            }
            let events: Vec<TabEvent> = s.events.iter().map(|e| TabEvent { midis: e.midis.iter().map(|m| m + tr).collect(), ..e.clone() }).collect();
            finger_tab(&events, &tuning.get(), &TabOptions { capo: Some(c), ..Default::default() })
        })
    });
    let beats = Memo::new(move |_| source.with(|s| s.as_ref().map_or(4.0, |s| s.beats)));
    let as_text = Memo::new(move |_| {
        let cols = columns.get();
        if cols.is_empty() {
            return String::new();
        }
        let opciones = TabTextOptions { beats_per_measure: Some(beats.get()), capo: Some(capo.get()), title: source.with(|s| s.as_ref().map(|s| s.title.clone())), ..Default::default() };
        tab_to_text(&cols, &tuning.get(), &opciones).unwrap_or_default()
    });
    let steps = move || {
        let b = beats.get_untracked();
        columns
            .get_untracked()
            .iter()
            .filter(|c| !c.positions.is_empty())
            .enumerate()
            .map(|(index, c)| {
                let measure = (c.event.start / b).floor();
                let mut midis: Vec<f64> = c.positions.iter().map(|p| p.midi).collect();
                midis.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
                PracticeStep { index, start: c.event.start, measure: measure.max(0.0) as usize, label: js_num_str(measure + 1.0), midis }
            })
            .collect::<Vec<_>>()
    };
    let step_column = Memo::new(move |_| columns.with(|cs| cs.iter().enumerate().filter(|(_, c)| !c.positions.is_empty()).map(|(i, _)| i).collect::<Vec<_>>()));

    // Entrada de audio (useInstrumentInput: misma interfaz y canal que «Escuchar instrumento»).
    let listening = RwSignal::new(false);
    let input_error = RwSignal::new(None::<String>);
    let entrada = StoredValue::new_local(None::<JsValue>);
    let arrancando = StoredValue::new(0_u32);
    let input_stop = move || {
        arrancando.try_update_value(|n| *n = n.wrapping_add(1));
        if let Some(e) = entrada.try_get_value().flatten() {
            let _ = js::call(&e, "stop", &[]);
        }
        entrada.try_set_value(None);
        listening.try_set(false);
    };
    let on_analysis = move |samples: Vec<f64>, sample_rate: f64, time_ms: f64| {
        let opciones = AnalyzeOptions { instrument: Some(listen_for(&tuning.get_untracked())), ..Default::default() };
        let Ok(a) = analyze_frame(&samples, sample_rate, &opciones) else { return };
        let Some(Some(st)) = follower.try_update_value(|f| f.as_mut().map(|f| f.update(&a, time_ms))) else { return };
        if st.advanced || st.status != FollowStatus::Waiting {
            status.set(match st.status {
                FollowStatus::Waiting => "waiting",
                FollowStatus::Correct => "correct",
                FollowStatus::Wrong => "wrong",
                FollowStatus::Done => "done",
            });
            heard.set(st.heard.clone());
        }
        if st.advanced {
            let col = step_column.with_untracked(|s| s.get(st.index).copied()).unwrap_or_else(|| columns.with_untracked(Vec::len));
            cursor.set(col as i32);
        }
    };
    let input_start = move || {
        input_error.set(None);
        input_stop();
        let intento = arrancando.get_value().wrapping_add(1);
        arrancando.set_value(intento);
        let on_frame = Closure::<dyn FnMut(JsValue)>::new(move |frame: JsValue| {
            if status.try_get_untracked().is_none() {
                return; // la sección ya no existe
            }
            let samples = js::get(&frame, "samples").unchecked_into::<js_sys::Float32Array>().to_vec();
            let sr = js::get(&frame, "sampleRate").as_f64().unwrap_or(48000.0);
            let t = js::get(&frame, "timeMs").as_f64().unwrap_or(0.0);
            on_analysis(samples.into_iter().map(f64::from).collect(), sr, t);
        })
        .into_js_value();
        let on_error = js::cb1(move |m| {
            input_error.try_set(m.as_string());
            input_stop();
        });
        let frame_size = Closure::<dyn Fn(f64) -> f64>::new(|sr: f64| recommended_frame_size(sr) as f64).into_js_value();
        leptos::task::spawn_local(async move {
            let r = js::call_async(&js::get(&js::islas(), "afinador"), "start", &[on_frame, on_error, frame_size]).await;
            let vigente = arrancando.try_get_value() == Some(intento);
            match r {
                Ok(e) if vigente => {
                    entrada.set_value(Some(e));
                    listening.set(true);
                }
                Ok(e) => {
                    let _ = js::call(&e, "stop", &[]);
                }
                Err(m) if vigente => {
                    input_error.set(Some(m.as_string().unwrap_or_else(|| "No se pudo abrir la entrada de audio.".into())));
                    listening.set(false);
                }
                Err(_) => {}
            }
        });
    };

    let start_practice = move |from_column: usize| {
        let sc = step_column.get_untracked();
        let from_step = sc.iter().position(|&c| c >= from_column).unwrap_or(0);
        let mut f = ScoreFollower::new(steps(), FollowOptions { instrument: Some(listen_for(&tuning.get_untracked())), any_octave: None });
        f.go_to(from_step as f64);
        follower.set_value(Some(f));
        cursor.set(sc.get(from_step).copied().unwrap_or(0) as i32);
        status.set("waiting");
        practicing.set(true);
        if !listening.get_untracked() {
            input_start();
        }
    };
    let stop_practice = move || {
        input_stop();
        practicing.set(false);
    };
    // Abrir otra tablatura o cambiar afinación, cejilla o tono reinicia la práctica (guardar o corregir una nota, no).
    Effect::new(move |_| {
        open_key.track();
        tuning_id.track();
        capo.track();
        transpose.track();
        follower.set_value(None);
        practicing.set(false);
        cursor.set(-1);
        input_stop();
    });

    // Columna que suena al escucharla: el cursor avanza a la par del sonido.
    let play_col = RwSignal::new(-1_i32);
    let seguimiento = StoredValue::new(0_u32);
    let stop_follow = move || {
        seguimiento.try_update_value(|g| *g = g.wrapping_add(1));
    };
    on_cleanup(move || {
        stop_follow();
        arrancando.try_update_value(|n| *n = u32::MAX);
        if let Some(e) = entrada.try_get_value().flatten() {
            let _ = js::call(&e, "stop", &[]);
        }
    });
    let play = move || {
        let cols = columns.get_untracked();
        let Some(s) = source.get_untracked() else { return };
        if cols.is_empty() {
            return;
        }
        let notes: Vec<serde_json::Value> = cols
            .iter()
            .flat_map(|c| {
                c.positions.iter().map(|p| json!({ "pitch": from_midi(p.midi as i32, false), "start": c.event.start, "duration": c.event.duration.max(0.25) })).collect::<Vec<_>>()
            })
            .collect();
        let last = &cols[cols.len() - 1];
        let melody = json!({ "notes": notes, "beatsPerBar": s.beats, "bars": ((last.event.start + last.event.duration) / s.beats).ceil(), "seed": 0 });
        parar_reproductor();
        stop_follow();
        let bpm = if s.tempo != 0.0 && !s.tempo.is_nan() { s.tempo } else { ctx.tempo.get_untracked() };
        let starts = std::rc::Rc::new(cols.iter().map(|c| c.event.start).collect::<Vec<_>>());
        leptos::task::spawn_local(async move {
            if let Err(e) = js::call_async(&player(), "playMelody", &[js::to_js(&melody), bpm.into()]).await {
                web_sys::console::warn_2(&"reproductor.playMelody:".into(), &e);
            }
            let Some(mi) = seguimiento.try_get_value() else { return };
            seguir(mi, seguimiento, play_col, bpm, starts, false, 0);
        });
    };
    let hear_column = move |i: usize| {
        let Some(c) = columns.with_untracked(|cs| cs.get(i).cloned()) else { return };
        parar_reproductor();
        tocar("playPitches", vec![alturas(&c), 0.8.into()]);
        if practicing.get_untracked() && follower.with_value(Option::is_some) {
            if let Some(k) = step_column.with_untracked(|s| s.iter().position(|&x| x == i)) {
                follower.update_value(|f| {
                    if let Some(f) = f {
                        f.go_to(k as f64);
                    }
                });
                cursor.set(i as i32);
            }
        }
    };
    let save_current = move || {
        let Some(s) = source.get_untracked() else { return };
        let id = if s.id.starts_with("mia-") { s.id.clone() } else { format!("mia-{}", base36(js_sys::Date::now())) };
        let (tid, c, tr) = (tuning_id.get_untracked(), capo.get_untracked(), transpose.get_untracked());
        let events: Vec<TabEvent> = s.events.iter().map(|e| TabEvent { midis: e.midis.iter().map(|m| m + tr).collect(), ..e.clone() }).collect();
        let mut pares: Vec<(&str, JsValue)> = vec![
            ("id", id.clone().into()),
            ("title", s.title.clone().into()),
            ("events", js::to_js(&events)),
            ("beats", s.beats.into()),
            ("tempo", s.tempo.into()),
            ("tuningId", tid.clone().into()),
            ("capo", c.into()),
            ("saved", ahora_iso().into()),
        ];
        // Lo corregido a mano se guarda con sus trastes exactos.
        if let (Some(f), true) = (&s.fixed, s.fixed_tuning.as_deref() == Some(tid.as_str()) && c == 0.0 && tr == 0.0) {
            pares.push(("fixed", js::to_js(f)));
        }
        let entry = guardada(stringify(&js::obj(&pares)));
        let mut lista = vec![entry];
        lista.extend(saved.get_untracked().into_iter().filter(|g| g.tab.id != id));
        set_saved(lista);
        // Desde ahora es «tu» tablatura: volver a guardar la actualiza, no crea otra.
        source.update(|s| {
            if let Some(s) = s {
                s.id = id.clone();
            }
        });
        let t = tuning.get_untracked();
        notice.set(Some(format!(
            "Guardada en «Mis tablaturas» con {}{}.",
            t.label.to_lowercase(),
            if c != 0.0 { format!(" y cejilla en el {}", js_num_str(c)) } else { String::new() }
        )));
    };

    /* ---------- Editor: corregir a mano una nota que salió mal ---------- */
    let editing = RwSignal::new(false);
    let edit_col = RwSignal::new(-1_i32);
    Effect::new(move |_| {
        open_key.track();
        editing.set(false);
        edit_col.set(-1);
    });
    let can_edit = Memo::new(move |_| capo.get() == 0.0 && transpose.get() == 0.0);
    // Cambiar cejilla o tono con el editor abierto mezclaría trastes y alturas: se sale de editar.
    Effect::new(move |_| {
        if !can_edit.get() {
            editing.set(false);
            edit_col.set(-1);
        }
    });
    // Aplica un cambio a una columna: la tablatura pasa a tener digitación fija (la tuya).
    let edit_column = move |i: usize, change: Box<dyn Fn(Vec<TabPosition>) -> Vec<TabPosition>>| {
        let Some(s) = source.get_untracked() else { return };
        let t = tuning.get_untracked();
        let next: Vec<TabColumn> = columns
            .get_untracked()
            .into_iter()
            .enumerate()
            .map(|(k, c)| {
                if k != i {
                    return c;
                }
                let before = c.positions.clone();
                let cambiadas = change(c.positions.clone());
                // Un traste imposible (bajo el 0, sobre el último, o una nota que no llega a esa cuerda) no borra la
                // nota: se queda como estaba. …ni dos notas en la misma cuerda: la segunda vuelve a donde estaba.
                let mut positions: Vec<TabPosition> = cambiadas
                    .iter()
                    .enumerate()
                    .filter_map(|(j, p)| {
                        let ok = p.fret >= 0.0 && p.fret <= t.frets && !cambiadas[..j].iter().any(|q| q.string == p.string);
                        if ok {
                            Some(*p)
                        } else {
                            before.get(j).copied()
                        }
                    })
                    .map(|p| TabPosition { midi: t.strings.get(p.string as usize).copied().unwrap_or(f64::NAN) + p.fret, ..p })
                    .collect();
                positions.sort_by(|a, b| (b.string - a.string).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal));
                let mut midis: Vec<f64> = positions.iter().map(|p| p.midi).collect();
                midis.sort_by(|a, b| (a - b).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal));
                TabColumn { event: TabEvent { midis, ..c.event }, positions, missing: vec![] }
            })
            .collect();
        let events = next.iter().map(|c| TabEvent { start: c.event.start, duration: c.event.duration, midis: c.event.midis.clone(), hint: None, exact: None }).collect();
        let col = next.get(i).cloned();
        source.set(Some(Source { fixed: Some(next), fixed_tuning: Some(tuning_id.get_untracked()), events, ..s }));
        if let Some(col) = col.filter(|c| !c.positions.is_empty()) {
            parar_reproductor();
            tocar("playPitches", vec![alturas(&col), 0.6.into()]);
        }
    };
    let edit_target = Memo::new(move |_| {
        let c = edit_col.get();
        if editing.get() && c >= 0 {
            columns.with(|cs| cs.get(c as usize).cloned())
        } else {
            None
        }
    });
    let target = Memo::new(move |_| {
        let c = cursor.get();
        if practicing.get() && c >= 0 {
            columns.with(|cs| cs.get(c as usize).cloned())
        } else {
            None
        }
    });
    let fam_label = move || FAMILIES.iter().find(|f| f.0 == family.get()).map(|f| f.1).unwrap_or("");

    /* ---------- Vista: tablatura abierta ---------- */
    let abierta = move || {
        let titulo = move || source.with(|s| s.as_ref().map(|s| s.title.clone()).unwrap_or_default());
        view! {
            <div class="panel tabs-panel">
                <div class="explore-nav">
                    {move || match return_to.get() {
                        Some(r) => {
                            let etiqueta = return_label(&r.to);
                            view! {
                                <button class="btn small" on:click=move |_| {
                                    let r = r.clone();
                                    back();
                                    if r.to == "explore" {
                                        if let Some(song) = &r.song_id {
                                            ctx.explore_req.set(json!({ "id": song, "returnTo": r.chain }));
                                        }
                                    }
                                    ctx.ir(&r.to);
                                }>{etiqueta}</button>
                                <button class="btn ghost small" on:click=move |_| back()>"Biblioteca de tablaturas"</button>
                            }
                            .into_any()
                        }
                        None => view! { <button class="btn small" on:click=move |_| back()>"← Volver a tablaturas"</button> }.into_any(),
                    }}
                    <span class="explore-nav-title">{titulo}</span>
                    <div class="spacer"></div>
                    <button class="btn small" on:click=move |_| play()>"▶ Escuchar"</button>
                    <button class="btn ghost small" on:click=move |_| parar_reproductor()>"■"</button>
                    {move || if practicing.get() {
                        view! { <button class="btn ghost small" on:click=move |_| stop_practice()>"■ Parar práctica"</button> }.into_any()
                    } else {
                        view! { <button class="btn small" on:click=move |_| start_practice(0) disabled=move || step_column.with(Vec::is_empty)>"Practicar escuchándome"</button> }.into_any()
                    }}
                </div>
                <div class="card" style="margin-top: 10px">
                    <div class="row">
                        <h3 style="margin: 0">{titulo}</h3>
                        {move || source.with(|s| s.as_ref().and_then(|s| s.subtitle.clone()).filter(|t| !t.is_empty())).map(|t| view! { <span class="muted">{t}</span> })}
                        <div class="spacer"></div>
                        <button class="btn ghost small" on:click=move |_| save_current()>"☆ Guardar en mis tablaturas"</button>
                    </div>
                    {move || source.with(|s| s.as_ref().and_then(|s| s.tip.clone()).filter(|t| !t.is_empty())).map(|t| view! { <p style="font-size: 13px; margin: 6px 0 0">{t}</p> })}
                    <TabControls
                        tuning_id=tuning_id
                        capo=capo
                        transpose=transpose
                        on_tuning=Callback::new(move |t: String| tuning_id.set(t))
                        on_capo=Callback::new(move |c: f64| capo.set(c))
                        on_transpose=Callback::new(move |t: f64| transpose.set(t + 0.0))
                        text=as_text
                        file_name=Signal::derive(titulo)
                    />
                    {move || notice.get().map(|n| view! { <p class="muted" style="font-size: 13px" on:click=move |_| notice.set(None)>{n}</p> })}
                    {move || input_error.get().map(|e| view! { <p class="notice-warn">{e}</p> })}
                    {move || practicing.get().then(|| {
                        let b = beats.get();
                        let t = tuning.get();
                        let tg = target.get();
                        let st = status.get();
                        let (eyebrow, objetivo, nombres) = match &tg {
                            Some(c) => (
                                format!("Compás {}", js_num_str((c.event.start / b).floor() + 1.0)),
                                c.positions.iter().map(|p| format!("{}{}", t.names.get(p.string as usize).cloned().unwrap_or_default(), js_num_str(p.fret))).collect::<Vec<_>>().join(" · "),
                                c.positions.iter().map(|p| nota(p.midi)).collect::<Vec<_>>().join(" · "),
                            ),
                            None => ("Fin".to_string(), "✓".to_string(), "Terminaste".to_string()),
                        };
                        let oido = heard.get().iter().map(|m| nota(*m)).collect::<Vec<_>>().join(" · ");
                        view! {
                            <div class=format!("sheet-now status-{st}") style="margin-bottom: 8px" aria-live="polite">
                                <div>
                                    <span class="listen-eyebrow">{eyebrow}</span>
                                    <span class="sheet-target">{objetivo}</span>
                                    <span class="muted">{nombres}</span>
                                </div>
                                <div class="sheet-verdict">
                                    {(st == "wrong").then(|| view! { <span class="bad">{format!("✕ Sonó {}", if oido.is_empty() { "otra nota".to_string() } else { oido })}</span> })}
                                    {(st == "correct").then(|| view! { <span class="good">"✓ ¡Bien!"</span> })}
                                    {(st == "waiting").then(|| view! { <span class="muted">"Toca lo marcado…"</span> })}
                                    <span class="muted" style="font-size: 12px">"Clic en una nota para oírla y saltar ahí."</span>
                                </div>
                            </div>
                        }
                    })}
                    <div class="row" style="margin: 6px 0">
                        <button
                            class=move || format!("btn small {}", if editing.get() { "" } else { "ghost" })
                            on:click=move |_| {
                                editing.update(|e| *e = !*e);
                                edit_col.set(-1);
                            }
                            disabled=move || !can_edit.get() && !editing.get()
                            title=move || if can_edit.get() { "Corrige a mano una nota" } else { "Quita la cejilla y el transporte para editar" }
                        >
                            {move || if editing.get() { "✓ Terminar de editar" } else { "Editar" }}
                        </button>
                        {move || editing.get().then(|| view! { <span class="muted" style="font-size: 12px">"Toca una nota de la tablatura para cambiar su cuerda o su traste, borrarla o añadir otra. Luego «☆ Guardar»."</span> })}
                        {move || (!can_edit.get() && !editing.get()).then(|| view! { <span class="muted" style="font-size: 12px">"Para editar, deja la cejilla en «no» y el tono en 0."</span> })}
                    </div>
                    {move || edit_target.get().map(|et| {
                        let b = beats.get_untracked();
                        let t = tuning.get_untracked();
                        let ec = edit_col.get_untracked() as usize;
                        let tiempo = js_to_fixed((et.event.start % b) + 1.0, 2);
                        let tiempo = tiempo.strip_suffix(".00").map(str::to_string).unwrap_or(tiempo);
                        let n_pos = et.positions.len();
                        let notas = et.positions.iter().enumerate().map(|(k, p)| {
                            let t1 = t.clone();
                            let t2 = t.clone();
                            let opciones = t.names.iter().enumerate().map(|(s, nm)| {
                                let sel = p.string == s as f64;
                                view! { <option value=s.to_string() prop:selected=sel>{format!("Cuerda {nm}")}</option> }
                            }).collect_view();
                            view! {
                                <div class="row tab-editor-note">
                                    <select prop:value=js_num_str(p.string) aria-label="Cuerda" on:change=move |e| {
                                        let s: f64 = event_target_value(&e).parse().unwrap_or(0.0);
                                        let abierta = t1.strings.get(s as usize).copied().unwrap_or(f64::NAN);
                                        edit_column(ec, Box::new(move |ps| ps.into_iter().enumerate().map(|(j, q)| if j == k { TabPosition { string: s, fret: q.midi - abierta, ..q } } else { q }).collect()));
                                    }>
                                        {opciones}
                                    </select>
                                    <label class="muted" style="font-size: 13px">
                                        "Traste "
                                        <input type="number" min="0" max=js_num_str(t2.frets) value=js_num_str(p.fret) prop:value=js_num_str(p.fret) style="width: 56px" on:change=move |e| {
                                            let v = event_target_value(&e);
                                            let fr: f64 = if v.trim().is_empty() { 0.0 } else { v.trim().parse().unwrap_or(f64::NAN) };
                                            edit_column(ec, Box::new(move |ps| ps.into_iter().enumerate().map(|(j, q)| if j == k { TabPosition { fret: fr, ..q } } else { q }).collect()));
                                        } />
                                    </label>
                                    <button class="btn ghost small" on:click=move |_| edit_column(ec, Box::new(move |ps| ps.into_iter().enumerate().map(|(j, q)| if j == k { TabPosition { fret: q.fret - 1.0, ..q } } else { q }).collect())) aria-label="Un semitono abajo">"−½"</button>
                                    <button class="btn ghost small" on:click=move |_| edit_column(ec, Box::new(move |ps| ps.into_iter().enumerate().map(|(j, q)| if j == k { TabPosition { fret: q.fret + 1.0, ..q } } else { q }).collect())) aria-label="Un semitono arriba">"+½"</button>
                                    <span class="muted">{nota(p.midi)}</span>
                                    <button class="btn ghost small" on:click=move |_| edit_column(ec, Box::new(move |ps| ps.into_iter().enumerate().filter(|(j, _)| *j != k).map(|(_, q)| q).collect())) aria-label="Borrar la nota">"✕"</button>
                                </div>
                            }
                        }).collect_view();
                        let libre = (0..t.strings.len()).find(|s| !et.positions.iter().any(|p| p.string == *s as f64));
                        let lleno = n_pos >= t.strings.len();
                        let t3 = t.clone();
                        view! {
                            <div class="tab-editor">
                                <strong>{format!("Compás {}, tiempo {}", js_num_str((et.event.start / b).floor() + 1.0), tiempo)}</strong>
                                {notas}
                                <div class="row">
                                    <button class="btn ghost small" on:click=move |_| {
                                        if let Some(free) = libre {
                                            let midi = t3.strings[free];
                                            edit_column(ec, Box::new(move |mut ps| { ps.push(TabPosition { string: free as f64, fret: 0.0, midi }); ps }));
                                        }
                                    } disabled=lleno>"＋ Nota en otra cuerda"</button>
                                    <button class="btn ghost small" on:click=move |_| edit_column(ec, Box::new(|_| vec![]))>"Silencio aquí"</button>
                                </div>
                            </div>
                        }
                    })}
                    <TabView
                        columns=columns
                        tuning=tuning
                        beats_per_measure=beats
                        current=Signal::derive(move || if editing.get() { edit_col.get() } else if cursor.get() >= 0 { cursor.get() } else { play_col.get() })
                        on_select=Callback::new(move |i: usize| {
                            if editing.get_untracked() {
                                edit_col.set(i as i32);
                            }
                            hear_column(i);
                        })
                    />
                    <p class="muted" style="font-size: 12px; margin: 8px 0 0">
                        {move || format!(
                            "Cómo se lee: cada línea es una cuerda (la más aguda arriba) y el número es el traste{}; 0 es la cuerda al aire. Esc vuelve a la biblioteca.",
                            if tuning.get().fretless == Some(true) { " (en el violín, semitonos sobre la cuerda al aire)" } else { "" }
                        )}
                    </p>
                </div>
            </div>
        }
    };

    /* ---------- Vista: biblioteca de tablaturas ---------- */
    let biblioteca = move || {
        view! {
            <div class="panel tabs-panel">
                <h2>"Tablaturas"</h2>
                <p class="hint">
                    "Elige tu instrumento y abre una tablatura: ejercicios de escalas, arpegios, fingerstyle y bajo, melodías del cancionero, tus partituras o una tablatura de internet. Todas se pueden escuchar, cambiar de afinación, cejilla o tono, guardar como texto y practicar nota a nota escuchándote."
                </p>
                <div class="row prog-instruments">
                    <span class="muted" style="font-size: 13px">"Instrumento:"</span>
                    {FAMILIES.iter().map(|&(id, label, tun)| view! {
                        <button class=move || format!("btn small {}", if family.get() == id { "" } else { "ghost" }) on:click=move |_| tuning_id.set(tun.to_string())>{label}</button>
                    }).collect_view()}
                    <input type="text" placeholder="Buscar…" value=move || query.get() prop:value=move || query.get() on:input=move |e| query.set(event_target_value(&e)) style="margin-left: auto; width: 200px" />
                </div>
                {move || error.get().map(|e| view! { <p class="notice-warn">{e}</p> })}

                {move || (!saved.with(Vec::is_empty)).then(|| view! {
                    <h3 class="tabs-section">"☆ Mis tablaturas"</h3>
                    <div class="explore-grid">
                        {saved.get().into_iter().filter(|g| matches(&g.tab.title)).map(|g| {
                            let id = g.tab.id.clone();
                            let id2 = g.tab.id.clone();
                            let sub = format!("{}{}", tuning_by_id(&g.tab.tuning_id).label, if g.tab.capo != 0.0 && !g.tab.capo.is_nan() { format!(" · cejilla {}", js_num_str(g.tab.capo)) } else { String::new() });
                            view! {
                                <div class="tabs-saved">
                                    {card(g.tab.title.clone(), sub, move || open_saved(&id), None)}
                                    <button class="btn ghost small" on:click=move |_| set_saved(saved.get_untracked().into_iter().filter(|x| x.tab.id != id2).collect()) aria-label=format!("Borrar {}", g.tab.title)>"×"</button>
                                </div>
                            }
                        }).collect_view()}
                    </div>
                })}

                {move || {
                    let shown = shown_exercises.get();
                    let mut cats: Vec<&str> = vec![];
                    let mut vistas: HashSet<&str> = HashSet::new();
                    for &i in &shown {
                        let c = exercises[i].category.as_str();
                        if vistas.insert(c) {
                            cats.push(c);
                        }
                    }
                    let fl = fam_label();
                    cats.into_iter().map(|cat| {
                        let tarjetas = shown.iter().copied().filter(|&i| exercises[i].category == cat).map(|i| {
                            let e = &exercises[i];
                            card(
                                e.title.clone(),
                                format!("{} BPM · {} notas", js_num_str(e.tempo), e.events.len()),
                                move || open_exercise(i),
                                Some(view! { <span class="explore-chords" style="color: var(--muted); font-weight: 400">{e.tip.clone()}</span> }.into_any()),
                            )
                        }).collect_view();
                        view! {
                            <div>
                                <h3 class="tabs-section">{format!("{cat} · {fl}")}</h3>
                                <div class="explore-grid">{tarjetas}</div>
                            </div>
                        }
                    }).collect_view()
                }}

                <h3 class="tabs-section">"♪ Melodías del cancionero (dominio público)"</h3>
                <div class="explore-grid">
                    {move || SONGBOOK.iter().enumerate().filter(|(_, s)| s.melody.as_deref().is_some_and(|m| !m.is_empty()) && matches(&s.title)).map(|(i, s)| {
                        card(s.title.clone(), s.artist.clone(), move || open_melody(i), Some(view! { <span class="explore-tags"><em>{s.genre.clone()}</em></span> }.into_any()))
                    }).collect_view()}
                </div>

                {move || (!library.with(Vec::is_empty)).then(|| view! {
                    <h3 class="tabs-section">"De tus partituras"</h3>
                    <p class="muted" style="font-size: 12px; margin: 0 0 6px">
                        "Se usa la primera parte de cada partitura, en la octava más cómoda para tu instrumento. Las de una sola línea (violín, flauta, voz, melodías tradicionales) dan las tablaturas más tocables."
                    </p>
                    <div class="explore-grid">
                        {library.get().into_iter().filter(|m| matches(&m.title)).map(|m| {
                            let t = m.title.clone();
                            card(t, "Partitura de tu biblioteca".into(), move || open_score(m.clone()), None)
                        }).collect_view()}
                    </div>
                })}

                <h3 class="tabs-section">"Pegar o abrir una tablatura"</h3>
                <div class="card">
                    <textarea rows="7" prop:value=move || text.get() on:input=move |e| text.set(event_target_value(&e)) placeholder=EXAMPLE style="width: 100%; font-family: monospace; font-size: 12px"></textarea>
                    <div class="row" style="margin-top: 6px">
                        <button class="btn small" on:click=move |_| {
                            let t = text.get_untracked();
                            from_text(if t.is_empty() { EXAMPLE.to_string() } else { t })
                        }>{move || if text.with(String::is_empty) { "Probar con el ejemplo" } else { "Leer tablatura" }}</button>
                        <label class="btn ghost small" style="cursor: pointer">
                            "Abrir .txt…"
                            <input type="file" accept=".txt,.tab,text/plain" style="display: none" on:change=move |e| {
                                let input = event_target::<web_sys::HtmlElement>(&e);
                                let files = js::get(&input, "files");
                                let f = js::get(&files, "0");
                                if !f.is_undefined() && !f.is_null() {
                                    leptos::task::spawn_local(async move {
                                        if let Ok(t) = js::call_async(&f, "text", &[]).await {
                                            let t = t.as_string().unwrap_or_default();
                                            if text.try_set(t.clone()).is_none() {
                                                from_text(t);
                                            }
                                        }
                                    });
                                }
                                let _ = js_sys::Reflect::set(&input, &"value".into(), &"".into());
                            } />
                        </label>
                        <span class="muted" style="font-size: 12px">"Copia una tablatura de cualquier web (las líneas con guiones y números) y pégala aquí."</span>
                    </div>
                </div>
            </div>
        }
    };

    let hay_abierta = Memo::new(move |_| source.with(Option::is_some));
    move || if hay_abierta.get() { abierta().into_any() } else { biblioteca().into_any() }
}
