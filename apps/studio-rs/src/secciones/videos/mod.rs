//! «Vídeos» (port de apps/studio/src/components/VideoPanel.tsx): la biblioteca de vídeos (enlace o archivo, qué
//! analizar, lista con su avance) y la página de un vídeo (pistas separadas sonando juntas, acordes junto al vídeo,
//! línea de acordes, progresión para tocar, pistas, partituras, letra y karaoke).
//!
//! Los medios (descargar, separar, leer pistas, notas de la red neuronal, letra…) van por
//! `window.imelodyDesktop.media`. Siguen en React, por `imelodyIslands.videos` (apps/studio/src/islands.tsx):
//! LyricsChords con useLyrics, SingPractice (karaoke) y VideoInstruments (partituras y tablaturas de cada pista), y el
//! análisis de la canción entera en su hilo aparte (mediaAnalysis.worker).
mod analisis;
mod partes;
mod plan;
mod reproductor;

use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use imelody_core::analysis::guitar_parts::key_scale_pcs;
use imelody_core::analysis::song_chords::bar_chord_segments;
use imelody_core::analysis::song_export::{beat_clock, TimedBar};
use imelody_core::songs::structure::{simplify_chord, suggest_capo, transpose_symbol};
use imelody_core::theory::chord::{chord_symbol, parse_chord_symbol, Chord};
use imelody_core::theory::key::{key_to_string, Key, Mode};
use imelody_core::theory::note::{chroma, from_midi, note_to_string};
use js_sys::Array;
use leptos::html;
use leptos::prelude::*;
use serde::Deserialize;
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::JsFuture;

use self::analisis::{media, tiene, Analisis, EstadoNotas, Hooks, Notas};
use self::partes::{BassGuide, NotAsked, PlayableProgression, Segmento};
use self::plan::{AnalysisOptions, Plan};
use self::reproductor::Pistas;
use crate::ctx::Ctx;
use crate::js;
use crate::secciones::progresiones::diagramas::acorde_en;

/// (id, etiqueta) de cada pista, en el orden de STEM_LABEL.
const STEMS: [(&str, &str); 6] = [("vocals", "Voz"), ("drums", "Batería"), ("bass", "Bajo"), ("guitar", "Guitarra"), ("piano", "Piano"), ("other", "Otros")];
fn stem_label(s: &str) -> &'static str {
    STEMS.iter().find(|x| x.0 == s).map(|x| x.1).unwrap_or("")
}
/// (id, etiqueta, pista) de cada pestaña del vídeo.
const VIDEO_TABS: [(&str, &str, &str); 5] = [
    ("chords", "Acordes", "Toca con el acorde que suena y la progresión"),
    ("lyrics", "Letra", "La letra con los acordes encima"),
    ("sing", "Cantar", "Karaoke con tu micrófono"),
    ("scores", "Partituras", "Partitura y tablatura de cada instrumento"),
    ("stems", "Pistas", "Sube, baja o quita cada instrumento"),
];
fn tab_label(id: &str) -> Option<&'static str> {
    VIDEO_TABS.iter().find(|t| t.0 == id).map(|t| t.1)
}
/// Instrumentos que tocan los acordes (CHORD_PLAYING_INSTRUMENTS: sin bajo ni violín).
const CHORD_PLAYING: [(&str, &str); 4] = [("guitar", "Guitarra"), ("ukelele", "Ukelele"), ("charango", "Charango"), ("piano", "Piano")];
/// Píxeles por segundo en la línea de acordes.
const PX_PER_SECOND: f64 = 36.0;
const SIDE_KEY: &str = "imelody.video.side";
const TAB_KEY: &str = "imelody.video.tab";
const SHARED_PROGRESSION_KEY: &str = "imelody.progressions.shared";
const TAB_REQUEST_KEY: &str = "imelody.tabs.request";
const STOP_PLAYBACK_EVENT: &str = "imelody:stop-playback";
const RATES: [f64; 6] = [1.0, 0.9, 0.8, 0.75, 0.65, 0.5];

fn fmt(s: f64) -> String {
    format!("{}:{:02}", (s / 60.0).floor() as i64, (s % 60.0).floor() as i64)
}

fn inst_label(id: &str) -> &'static str {
    match id {
        "piano" => "Piano",
        "guitar" => "Guitarra",
        "bass" => "Bajo",
        "ukulele" => "Ukelele",
        "violin" => "Violín",
        "voice" => "Voz",
        _ => "",
    }
}

/// `str.replace(new RegExp(re), por)` de JS.
fn reemplazar(s: &str, re: &str, por: &str) -> String {
    js_sys::JsString::from(s).replace_by_pattern(&js_sys::RegExp::new(re, ""), por).into()
}

/// El mensaje de un error de una promesa (sin el «Error invoking remote method …» de Electron).
fn mensaje(e: &JsValue) -> String {
    let m = if e.is_instance_of::<js_sys::Error>() { js::get(e, "message").as_string().unwrap_or_default() } else { js::string_js(e) };
    reemplazar(&m, "^Error invoking remote method '[^']+': (Error: )?", "")
}

fn f0r(f: impl Fn() -> JsValue + 'static) -> JsValue {
    Closure::<dyn Fn() -> JsValue>::new(f).into_js_value()
}
fn f1r(f: impl Fn(JsValue) -> JsValue + 'static) -> JsValue {
    Closure::<dyn Fn(JsValue) -> JsValue>::new(f).into_js_value()
}
fn f3(f: impl Fn(JsValue, JsValue, JsValue) + 'static) -> JsValue {
    Closure::<dyn Fn(JsValue, JsValue, JsValue)>::new(f).into_js_value()
}
fn f3r(f: impl Fn(JsValue, JsValue, JsValue) -> JsValue + 'static) -> JsValue {
    Closure::<dyn Fn(JsValue, JsValue, JsValue) -> JsValue>::new(f).into_js_value()
}

fn sin_esperar(p: Result<JsValue, JsValue>) {
    if let Ok(p) = p {
        if let Ok(p) = p.dyn_into::<js_sys::Promise>() {
            leptos::task::spawn_local(async move {
                let _ = JsFuture::from(p).await;
            });
        }
    }
}

/* ---------------- Un vídeo de la biblioteca (MediaMeta) ---------------- */

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Video {
    pub id: String,
    pub title: String,
    pub status: String,
    pub progress: Option<String>,
    pub percent: Option<f64>,
    pub stems: Vec<String>,
    pub error: Option<String>,
    pub added: String,
    pub deleted: Option<bool>,
    pub plan: Option<Plan>,
    pub extending: Option<bool>,
    /// `JSON.stringify(planOf(m))`, con las claves en el orden en que llegaron.
    #[serde(skip)]
    pub plan_json: String,
}

impl Video {
    fn progress(&self) -> String {
        self.progress.clone().unwrap_or_default()
    }
    fn extending(&self) -> bool {
        self.extending.unwrap_or(false)
    }
    fn plan_of(&self) -> Plan {
        self.plan.clone().unwrap_or_else(plan::full)
    }
    fn has(&self, stem: &str) -> bool {
        self.stems.iter().any(|s| s == stem)
    }
}

fn leer_video(v: &JsValue) -> Option<Video> {
    let mut m: Video = serde_wasm_bindgen::from_value(v.clone()).ok()?;
    let p = js::get(v, "plan");
    m.plan_json = if p.is_object() {
        js_sys::JSON::stringify(&p).map(String::from).unwrap_or_default()
    } else {
        serde_json::to_string(&plan::full()).unwrap_or_default()
    };
    Some(m)
}

fn status_text(s: &str) -> &'static str {
    match s {
        "pending" => "En cola",
        "working" => "Procesando…",
        "ready" => "Listo",
        _ => "Falló",
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Nivel {
    volume: f64,
    mute: bool,
    solo: bool,
}

fn niveles_limpios() -> Vec<(String, Nivel)> {
    STEMS.iter().map(|(s, _)| (s.to_string(), Nivel { volume: 1.0, mute: false, solo: false })).collect()
}

/// Una tonalidad subida o bajada n semitonos (para enseñar el tono nuevo).
fn shift_key(k: &Key, n: i32) -> Key {
    if n == 0 {
        return *k;
    }
    let acc = k.tonic.accidental;
    let name = format!("{}{}", k.tonic.letter.as_str(), if acc > 0 { "#".repeat(acc as usize) } else { "b".repeat((-acc) as usize) });
    match parse_chord_symbol(&transpose_symbol(&name, n as f64)) {
        Some(c) => Key { tonic: c.root, ..*k },
        None => *k,
    }
}

/* ---------------- El estado de la sección ---------------- */

/// Todo lo de la sección (solo señales: es `Copy`), con lo que se hace con ello.
#[derive(Clone, Copy)]
struct V {
    ctx: Ctx,
    items: RwSignal<Vec<Video>>,
    open_id: RwSignal<Option<String>>,
    open: Memo<Option<Video>>,
    error: RwSignal<Option<String>>,
    analysis: RwSignal<Option<Analisis>>,
    position: RwSignal<f64>,
    duration: RwSignal<f64>,
    playing: RwSignal<bool>,
    player_ready: RwSignal<bool>,
    levels: RwSignal<Vec<(String, Nivel)>>,
    vtab: RwSignal<String>,
    notas: RwSignal<Notas, LocalStorage>,
    more_plan: RwSignal<Option<Plan>>,
    rate: RwSignal<f64>,
    semis: RwSignal<i32>,
    pitch_busy: RwSignal<bool>,
    bucle: RwSignal<Option<(f64, f64, String)>>,
    player: StoredValue<Option<Rc<Pistas>>, LocalStorage>,
    video_ref: NodeRef<html::Video>,
    list_scroll: StoredValue<f64>,
    chord_view: RwSignal<String>,
    /// Sube cada vez que cambia el vídeo abierto o se vuelve a la lista: lo que iba por el anterior se descarta.
    generacion: StoredValue<u64>,
}

fn main_el() -> Option<web_sys::HtmlElement> {
    js::window().document()?.query_selector("main.workspace-main").ok()??.dyn_into().ok()
}

fn scroll_main(top: f64) {
    let cb = Closure::once_into_js(move || {
        if let Some(m) = main_el() {
            let o = web_sys::ScrollToOptions::new();
            o.set_top(top);
            m.scroll_to_with_scroll_to_options(&o);
        }
    });
    let _ = js::window().request_animation_frame(cb.unchecked_ref());
}

fn mascota(metodo: &str, args: &[JsValue]) {
    let m = js::get(&js::get(&js::islas(), "videos"), "mascota");
    let _ = js::call(&m, metodo, args);
}

impl V {
    fn pl(self) -> Option<Rc<Pistas>> {
        self.player.try_get_value().flatten()
    }
    fn video(self) -> Option<web_sys::HtmlVideoElement> {
        self.video_ref.get_untracked()
    }
    fn kind(self) -> String {
        let c = self.chord_view.get_untracked();
        if c == "bassGuide" {
            "bass".into()
        } else {
            c
        }
    }
    fn plan_for(self, id: &str) -> Plan {
        self.items.with_untracked(|l| l.iter().find(|m| m.id == id).map(|m| m.plan_of())).unwrap_or_else(plan::full)
    }

    fn set_vtab(self, t: &str) {
        self.vtab.set(t.to_string());
        js::storage_set(TAB_KEY, t);
    }

    fn open_item(self, id: &str) {
        if self.open_id.get_untracked().is_none() {
            self.list_scroll.set_value(main_el().map(|m| m.scroll_top() as f64).unwrap_or(0.0));
        }
        self.open_id.set(Some(id.to_string()));
        scroll_main(0.0);
    }

    fn back_to_list(self) {
        // Fuera del vídeo no hace falta tener sus pistas en memoria.
        if let Some(p) = self.pl() {
            p.close();
        }
        self.player.set_value(None);
        if let Some(v) = self.video() {
            let _ = v.pause();
        }
        self.playing.set(false);
        self.player_ready.set(false);
        self.open_id.set(None);
        scroll_main(self.list_scroll.get_value());
    }

    async fn toggle_play(self) {
        let Some(p) = self.pl() else { return };
        if p.playing.get() {
            p.pause();
            if let Some(v) = self.video() {
                let _ = v.pause();
            }
            self.playing.set(false);
        } else {
            p.play(None).await;
            if let Some(v) = self.video() {
                v.set_current_time(p.position());
                sin_esperar(v.play().map(JsValue::from));
            }
            self.playing.try_set(true);
        }
    }

    fn seek(self, t: f64) {
        if let Some(p) = self.pl() {
            p.seek(t);
        }
        if let Some(v) = self.video() {
            v.set_current_time(t);
        }
        self.position.set(t);
    }

    async fn set_semis(self, n: i32) {
        let Some(p) = self.pl() else { return };
        if self.pitch_busy.get_untracked() {
            return;
        }
        self.pitch_busy.set(true);
        p.set_pitch(n).await;
        self.semis.try_set(p.semis.get());
        if let Some(v) = self.video() {
            if p.playing.get() {
                v.set_current_time(p.position());
            }
        }
        if self.pl().is_some_and(|q| Rc::ptr_eq(&q, &p)) {
            self.pitch_busy.try_set(false);
        }
    }

    fn set_rate(self, r: f64) {
        self.rate.set(r);
        if let Some(p) = self.pl() {
            p.set_rate(r);
        }
    }

    fn set_loop(self, l: Option<(f64, f64, String)>) {
        self.bucle.set(l.clone());
        let Some(p) = self.pl() else { return };
        p.bucle.set(l.as_ref().map(|x| (x.0, x.1)));
        if let Some((start, _, _)) = l {
            p.seek(start);
            if let Some(v) = self.video() {
                v.set_current_time(start);
            }
        }
    }

    /// Repite `n` compases desde el que suena ahora.
    fn loop_bars(self, n: usize) {
        let bars = self.analysis.with_untracked(|a| a.as_ref().map(|a| a.bars.clone()).unwrap_or_default());
        let pos = self.pl().map(|p| p.position()).unwrap_or(0.0);
        let i = match bars.iter().position(|b| pos >= b.start && pos < b.end) {
            Some(i) => i,
            None => match bars.iter().position(|b| b.start > pos) {
                Some(next) => next,
                None => bars.len().saturating_sub(n),
            },
        };
        if bars.is_empty() {
            return;
        }
        let (Some(from), Some(to)) = (bars.get(i), bars.get((i + n - 1).min(bars.len() - 1))) else { return };
        self.set_loop(Some((from.start, to.end, format!("{n} {} desde el {}", if n > 1 { "compases" } else { "compás" }, i + 1))));
    }

    /// Pide a la red neuronal las notas de cada pista (las que tenga el vídeo y se pidieran), en orden.
    async fn transcribe_stems(self, id: String, stems: Vec<String>, cancelled: Rc<dyn Fn() -> bool>) {
        if !tiene(&media(), "stemNotes") {
            return;
        }
        let mut current = analisis::notas_de(&id);
        let wanted = self.plan_for(&id);
        for stem in ["guitar", "bass", "piano", "vocals", "other"] {
            let st = current.status(stem);
            if !stems.iter().any(|s| s == stem) || !plan::needs_notes(&wanted, stem) || st == Some("done") || st == Some("none") {
                continue;
            }
            current.set(stem, EstadoNotas::solo("working"));
            analisis::guardar_notas(&id, &current);
            if !cancelled() {
                self.notas.try_set(current.clone());
            }
            let res = analisis::fetch_stem_notes(&id, stem, false).await;
            current.set(stem, EstadoNotas::de(&res, true));
            analisis::guardar_notas(&id, &current);
            if !cancelled() {
                self.notas.try_set(current.clone());
            }
        }
    }

    /// Añadir análisis al vídeo abierto (se suma a lo que tenía).
    async fn ask_more(self, add: Plan) {
        let bridge = media();
        let Some(id) = self.open_id.get_untracked() else { return };
        if !tiene(&bridge, "extendPlan") {
            return;
        }
        let p = js::to_js(&plan::normalize(&add));
        match js::call_async(&bridge, "extendPlan", &[id.into(), p]).await {
            Ok(_) => {
                self.more_plan.try_set(None);
            }
            Err(e) => {
                self.error.try_set(Some(mensaje(&e)));
            }
        }
    }

    fn send_progression(self, chords: &[Chord], note: &str) {
        let title = self.open.with_untracked(|o| o.as_ref().map(|o| o.title.clone())).unwrap_or_else(|| "vídeo".into());
        let v = json!({
            "title": format!("Acordes de «{title}»{}", if note.is_empty() { String::new() } else { format!(" ({note})") }),
            "chords": chords,
            "pending": true,
        });
        js::storage_set(SHARED_PROGRESSION_KEY, &v.to_string());
        self.ctx.ir("progressions");
    }

    /// Una tablatura sacada del vídeo, a la pestaña Tablaturas («Volver» trae de vuelta aquí).
    fn open_tab(self, title: &str, events: JsValue, tuning_id: &str) {
        if events.dyn_ref::<Array>().is_none_or(|a| a.length() == 0) {
            return;
        }
        let otitle = self.open.with_untracked(|o| o.as_ref().map(|o| o.title.clone())).unwrap_or_default();
        let (beats, tempo) = self.analysis.with_untracked(|a| (a.as_ref().and_then(|a| a.beats_per_bar).unwrap_or(4.0), a.as_ref().and_then(|a| a.bpm).unwrap_or(100.0)));
        let req = js::obj(&[
            ("title", format!("{title} · {otitle}").into()),
            ("events", events),
            ("beats", beats.into()),
            ("tempo", tempo.into()),
            ("tuningId", tuning_id.into()),
            ("returnTo", "videos".into()),
        ]);
        if let Ok(s) = js_sys::JSON::stringify(&req) {
            js::storage_set(TAB_REQUEST_KEY, &String::from(s));
        }
        self.ctx.ir("tabs");
    }

    /// La melodía de la voz, como tablatura: el tiempo real se pasa a pulsos con el tempo detectado.
    fn melody_to_tab(self) {
        let Some(a) = self.analysis.get_untracked() else { return };
        if a.melody.is_empty() {
            return;
        }
        let bpm = a.bpm.unwrap_or(100.0);
        let tb: Vec<TimedBar> = a.bars.iter().map(|b| TimedBar { start: b.start, end: b.end, bar: b.bar.clone() }).collect();
        let clock = beat_clock(&tb, a.beats_per_bar.unwrap_or(4.0));
        let q = |x: f64| js_sys::Math::round(x * 4.0) / 4.0;
        let events: Vec<Value> = a
            .melody
            .iter()
            .enumerate()
            .map(|(i, (time, midi))| {
                let start = q(clock.at(*time));
                let end = match a.melody.get(i + 1) {
                    Some(n) => q(clock.at(n.0)),
                    None => start + 1.0,
                };
                json!({ "start": start, "duration": (end - start).min(2.0).max(0.25), "midis": [midi] })
            })
            .collect();
        let kind = self.kind();
        let tuning = match kind.as_str() {
            "ukelele" => "ukulele".to_string(),
            "piano" => "guitar".to_string(),
            k => k.to_string(),
        };
        let otitle = self.open.with_untracked(|o| o.as_ref().map(|o| o.title.clone())).unwrap_or_default();
        let mut req = json!({ "title": format!("Melodía de la voz · {otitle}"), "events": events, "beats": 4, "tempo": bpm, "tuningId": tuning, "returnTo": "videos" });
        enteros(&mut req);
        js::storage_set(TAB_REQUEST_KEY, &req.to_string());
        self.ctx.ir("tabs");
    }

    /* ---- Dyli maneja Vídeos ---- */

    async fn dyli_run(self, c: Value, mejor: JsValue) -> String {
        let s = |k: &str| c.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        let num = c.get("value").and_then(Value::as_f64).unwrap_or(0.0);
        if s("kind") == "open_video" {
            let ready: Vec<Video> = self.items.get_untracked().into_iter().filter(|m| m.status == "ready").collect();
            let lista: Array = ready.iter().map(|m| js::obj(&[("id", m.id.as_str().into()), ("title", m.title.as_str().into())])).collect();
            let hit = js::call(&js::get(&mejor, "mod"), "bestTitleMatch", &[lista.into(), s("query").into()]).unwrap_or(JsValue::NULL);
            let Some(hit_id) = js::get(&hit, "id").as_string() else {
                let some: Vec<String> = ready.iter().take(12).map(|m| m.title.clone()).collect();
                return format!("No encontré «{}» en la biblioteca. Hay {} vídeos, por ejemplo: {}", s("query"), ready.len(), some.join(" | "));
            };
            let title = js::get(&hit, "title").as_string().unwrap_or_default();
            self.ctx.ir("videos");
            if self.open_id.get_untracked().as_deref() != Some(hit_id.as_str()) {
                self.open_item(&hit_id);
            }
            let tab = s("tab");
            self.set_vtab(&tab);
            return format!("Abierto «{title}» en {}.", tab_label(&tab).map(String::from).unwrap_or(tab.clone()));
        }
        let Some(player) = self.pl() else { return "No hay ningún vídeo abierto (o aún se está cargando).".into() };
        if self.open.get_untracked().is_none() {
            return "No hay ningún vídeo abierto (o aún se está cargando).".into();
        }
        self.ctx.ir("videos");
        let stem = s("stem");
        let stem = STEMS.iter().find(|x| x.0 == stem).map(|x| x.0);
        match s("action").as_str() {
            "play" => {
                if !player.playing.get() {
                    self.toggle_play().await;
                }
                "Sonando.".into()
            }
            "pause" => {
                if player.playing.get() {
                    self.toggle_play().await;
                }
                "En pausa.".into()
            }
            "restart" => {
                self.seek(0.0);
                if !player.playing.get() {
                    self.toggle_play().await;
                }
                "Desde el principio.".into()
            }
            "seek" => {
                let d = self.duration.get_untracked();
                let top = if d != 0.0 { d } else { num };
                self.seek(num.min(top).max(0.0));
                format!("En el segundo {}.", js_sys::Math::round(num))
            }
            "pitch" => {
                let n = (js_sys::Math::round(num) as i32).clamp(-7, 7);
                self.set_semis(n).await;
                if n != 0 {
                    format!("Tono {}{n} semitonos.", if n > 0 { "+" } else { "" })
                } else {
                    "Tono original.".into()
                }
            }
            "speed" => {
                let r = RATES.iter().copied().fold(1.0, |a, b| if (b - num).abs() < (a - num).abs() { b } else { a });
                self.set_rate(r);
                format!("Velocidad {} %.", js_sys::Math::round(r * 100.0))
            }
            "loop" => {
                let r = js_sys::Math::round(num);
                let n = (if r == 0.0 || r.is_nan() { 4.0 } else { r }).clamp(1.0, 16.0) as usize;
                if self.analysis.with_untracked(|a| a.as_ref().is_none_or(|a| a.bars.is_empty())) {
                    return "Aún no tengo los compases de esta canción.".into();
                }
                self.loop_bars(n);
                format!("Repitiendo {n} {}.", if n > 1 { "compases" } else { "compás" })
            }
            "stop_loop" => {
                self.set_loop(None);
                "Sin repetir.".into()
            }
            a @ ("mute" | "solo") => {
                let Some(stem) = stem.filter(|st| self.levels.with_untracked(|l| l.iter().any(|(k, _)| k == st))) else {
                    return "Ese instrumento no está separado en este vídeo.".into();
                };
                let mute = a == "mute";
                self.levels.update(|v| {
                    for (k, l) in v.iter_mut() {
                        l.solo = false;
                        if k == stem {
                            if mute {
                                l.mute = true;
                            } else {
                                l.mute = false;
                                l.solo = true;
                                if l.volume == 0.0 {
                                    l.volume = 1.0;
                                }
                            }
                        }
                    }
                });
                let lab = stem_label(stem).to_lowercase();
                if mute {
                    format!("Quitado: {lab}.")
                } else {
                    format!("Solo {lab}.")
                }
            }
            "unmute_all" => {
                self.levels.update(|v| {
                    for (_, l) in v.iter_mut() {
                        l.mute = false;
                        l.solo = false;
                        if l.volume == 0.0 {
                            l.volume = 1.0;
                        }
                    }
                });
                "Se oye todo.".into()
            }
            "tab" => {
                let r = js_sys::Math::round(num);
                match (r >= 0.0).then(|| VIDEO_TABS.get(r as usize)).flatten() {
                    Some(t) => {
                        self.set_vtab(t.0);
                        format!("Pestaña {}.", t.1)
                    }
                    None => "Pestaña no válida.".into(),
                }
            }
            _ => "Acción no válida.".into(),
        }
    }

    fn dyli_describe(self) -> String {
        let items = self.items.get_untracked();
        let mut parts = vec![format!("biblioteca de vídeos: {} listos", items.iter().filter(|m| m.status == "ready").count())];
        if let Some(open) = self.open.get_untracked() {
            let vt = self.vtab.get_untracked();
            parts.push(format!("vídeo abierto: «{}», pestaña {}", open.title, tab_label(&vt).unwrap_or("undefined")));
            let p = self.pl();
            parts.push(format!(
                "{} en {} de {}",
                if p.as_ref().is_some_and(|p| p.playing.get()) { "sonando" } else { "en pausa" },
                fmt(p.as_ref().map(|p| p.position()).unwrap_or(0.0)),
                fmt(self.duration.get_untracked())
            ));
            let semis = self.semis.get_untracked();
            if let Some(a) = self.analysis.get_untracked() {
                if let Some(k) = &a.key {
                    let extra = if semis != 0 { format!(" (original {}, tono {}{semis})", key_to_string(k), if semis > 0 { "+" } else { "" }) } else { String::new() };
                    parts.push(format!("tonalidad {}{extra}", key_to_string(&shift_key(k, semis))));
                }
                if let Some(b) = a.bpm.filter(|b| *b != 0.0) {
                    parts.push(format!("{b} BPM"));
                }
            }
            let rate = self.rate.get_untracked();
            if rate != 1.0 {
                parts.push(format!("velocidad {} %", js_sys::Math::round(rate * 100.0)));
            }
            if let Some(l) = self.bucle.get_untracked() {
                parts.push(format!("repitiendo {}", l.2));
            }
            let off: Vec<String> = self.levels.with_untracked(|l| l.iter().filter(|(_, n)| n.mute).map(|(s, _)| stem_label(s).to_lowercase()).collect());
            if !off.is_empty() {
                parts.push(format!("sin {}", off.join(", ")));
            }
        } else {
            parts.push("ningún vídeo abierto".into());
        }
        parts.join("; ")
    }
}

fn enteros(v: &mut Value) {
    match v {
        Value::Number(n) => {
            if let Some(f) = n.as_f64().filter(|f| f.fract() == 0.0 && f.abs() < 9e15 && !n.is_i64() && !n.is_u64()) {
                *v = json!(f as i64);
            }
        }
        Value::Array(a) => a.iter_mut().for_each(enteros),
        Value::Object(o) => o.values_mut().for_each(enteros),
        _ => {}
    }
}

/* ---------------- Las piezas de React (LyricsChords, SingPractice, VideoInstruments) ---------------- */

/// Monta una pieza de `imelodyIslands.videos.piezas` en su caja mientras este componente exista.
#[component]
fn Hueco(piezas: StoredValue<JsValue, LocalStorage>, metodo: &'static str, props: Box<dyn Fn() -> JsValue>) -> impl IntoView {
    let caja = NodeRef::<html::Div>::new();
    let props = StoredValue::new_local(props);
    Effect::new(move |_| {
        let Some(el) = caja.get() else { return };
        let p = props.with_value(|f| f());
        let _ = js::call(&piezas.get_value(), metodo, &[el.into(), p]);
    });
    on_cleanup(move || {
        if let Some(o) = piezas.try_get_value() {
            let _ = js::call(&o, metodo, &[JsValue::NULL]);
        }
    });
    view! { <div node_ref=caja class="isla"></div> }
}

/* ---------------- La sección ---------------- */

#[component]
pub fn Videos(ctx: Ctx) -> impl IntoView {
    let bridge = media();
    if bridge.is_undefined() || bridge.is_null() {
        return view! {
            <div class="panel">
                <h2>"Vídeos"</h2>
                <p class="hint">"Esta función necesita la app de escritorio."</p>
            </div>
        }
        .into_any();
    }
    let bridge = StoredValue::new_local(bridge);
    let b = move |m: &str| tiene(&bridge.get_value(), m);
    let my_inst = ctx.mi_inst;
    let active = Memo::new(move |_| ctx.tab.get() == "videos");

    let items = RwSignal::new(Vec::<Video>::new());
    let url = RwSignal::new(String::new());
    let query = RwSignal::new(String::new());
    // Por defecto, solo los vídeos donde suena tu instrumento.
    let list_filter = RwSignal::new("mine".to_string());
    let plays_v = RwSignal::new(0u32);
    let confirm_del = RwSignal::new(None::<String>);
    let files = RwSignal::new(Vec::<String>::new());
    let plan_sig = RwSignal::new(Some(plan::empty()));
    let more_plan = RwSignal::new(None::<Plan>);
    let error = RwSignal::new(None::<String>);
    let open_id = RwSignal::new(None::<String>);
    let open = Memo::new(move |_| {
        let id = open_id.get()?;
        items.with(|l| l.iter().find(|m| m.id == id).cloned())
    });
    let open_plan = Memo::new(move |_| open.with(|o| o.as_ref().map(|o| o.plan_of())));
    let open_plan_key = Memo::new(move |_| open.with(|o| o.as_ref().map(|o| o.plan_json.clone()).unwrap_or_default()));
    let lyrics_wanted = Memo::new(move |_| open_plan.with(|p| p.as_ref().is_some_and(plan::needs_lyrics)));
    let hay_letra = RwSignal::new(false);
    let loading = RwSignal::new(None::<String>);
    let analysis = RwSignal::new(None::<Analisis>);
    let analysis_js = StoredValue::new_local(JsValue::NULL);
    let analysis_progress = RwSignal::new(None::<f64>);
    let video_url = RwSignal::new(None::<String>);
    let position = RwSignal::new(0.0f64);
    let duration = RwSignal::new(0.0f64);
    let duration_ref = StoredValue::new(0.0f64);
    let playing = RwSignal::new(false);
    let levels = RwSignal::new(niveles_limpios());
    let chord_view = RwSignal::new("guitar".to_string());
    let kind = Memo::new(move |_| {
        let c = chord_view.get();
        if c == "bassGuide" {
            "bass".to_string()
        } else {
            c
        }
    });
    let side_open = RwSignal::new(js::storage_get(SIDE_KEY).as_deref() != Some("closed"));
    let toggle_side = move || {
        let o = side_open.get_untracked();
        js::storage_set(SIDE_KEY, if o { "closed" } else { "open" });
        side_open.set(!o);
    };
    let added_to_explore = RwSignal::new(false);
    let vtab = RwSignal::new({
        let v = js::storage_get(TAB_KEY).unwrap_or_default();
        if VIDEO_TABS.iter().any(|t| t.0 == v) {
            v
        } else {
            "chords".into()
        }
    });
    let simple_chords = RwSignal::new(true);
    let use_capo = RwSignal::new(false);
    let notas = RwSignal::new_local(Notas::default());
    let hq = RwSignal::new(None::<Value>);
    let song_instruments = RwSignal::new_local(JsValue::NULL);
    let player_ready = RwSignal::new(false);
    let voz = RwSignal::new_local(JsValue::NULL);
    let working = RwSignal::new(None::<String>);
    let player = StoredValue::new_local(None::<Rc<Pistas>>);
    let video_ref = NodeRef::<html::Video>::new();
    let timeline_ref = NodeRef::<html::Div>::new();
    let playhead_ref = NodeRef::<html::I>::new();
    let processing_paused = RwSignal::new(false);
    let prep = RwSignal::new(Vec::<(String, String)>::new());
    let prep_pct = RwSignal::new(HashMap::<String, f64>::new());
    let prep_done = StoredValue::new(HashSet::<String>::new());
    let prep_running = StoredValue::new(false);
    let prep_tick = RwSignal::new(0u32);
    let from_works = RwSignal::new(false);
    let rate = RwSignal::new(1.0f64);
    let semis = RwSignal::new(0i32);
    let pitch_busy = RwSignal::new(false);
    let bucle = RwSignal::new(None::<(f64, f64, String)>);
    let volume = RwSignal::new(js::call(&js::islas(), "getMasterVolume", &[]).ok().and_then(|v| v.as_f64()).unwrap_or(0.8));

    let v = V {
        ctx,
        items,
        open_id,
        open,
        error,
        analysis,
        position,
        duration,
        playing,
        player_ready,
        levels,
        vtab,
        notas,
        more_plan,
        rate,
        semis,
        pitch_busy,
        bucle,
        player,
        video_ref,
        list_scroll: StoredValue::new(0.0),
        chord_view,
        generacion: StoredValue::new(0),
    };

    let view_m = Memo::new(move |_| match vtab.get().as_str() {
        "lyrics" => "lyrics",
        "sing" => "sing",
        _ => "none",
    });
    let show_stage = Memo::new(move |_| matches!(vtab.get().as_str(), "chords" | "lyrics" | "sing"));
    let prep_get = move |id: &str| prep.with(|p| p.iter().find(|(k, _)| k == id).map(|(_, m)| m.clone()));

    /* ---- Las piezas de React ---- */
    let piezas = StoredValue::new_local({
        let cbs = js::obj(&[(
            "estado",
            js::cb1(move |e| {
                hay_letra.try_set(js::get(&e, "letra").is_truthy());
            }),
        )]);
        js::call(&js::get(&js::islas(), "videos"), "piezas", &[cbs]).unwrap_or(JsValue::UNDEFINED)
    });
    Effect::new(move |_| {
        let id = open_id.get();
        let letra = lyrics_wanted.get();
        let o = js::obj(&[("id", id.map(JsValue::from).unwrap_or(JsValue::NULL)), ("letra", letra.into())]);
        let _ = js::call(&piezas.get_value(), "poner", &[o]);
    });
    on_cleanup(move || {
        if let Some(o) = piezas.try_get_value() {
            let _ = js::call(&o, "cerrar", &[]);
        }
    });

    // Al cambiar «Yo toco»: la voz va al karaoke; los demás, a su instrumento.
    Effect::new(move |_| {
        let mi = my_inst.get();
        let t = vtab.get_untracked();
        if mi == "voice" && (t == "chords" || t == "scores") {
            v.set_vtab("sing");
        } else if mi != "voice" && t == "sing" {
            v.set_vtab("scores");
        }
    });

    // Al cantar, la voz original se quita (karaoke); al salir, vuelve como estaba.
    let voice_before_sing = StoredValue::new(None::<f64>);
    Effect::new(move |_| {
        if view_m.get() == "sing" {
            levels.update(|l| {
                if let Some((_, n)) = l.iter_mut().find(|(k, _)| k == "vocals") {
                    voice_before_sing.set_value(Some(n.volume));
                    *n = Nivel { volume: 0.0, mute: false, solo: false };
                }
            });
        } else if let Some(vol) = voice_before_sing.get_value() {
            voice_before_sing.set_value(None);
            levels.update(|l| {
                if let Some((_, n)) = l.iter_mut().find(|(k, _)| k == "vocals") {
                    n.volume = vol;
                }
            });
        }
    });

    // El volumen general.
    {
        let cb = js::cb1(move |x| {
            volume.try_set(x.as_f64().unwrap_or(0.8));
        });
        let off = StoredValue::new_local(None::<JsValue>);
        leptos::task::spawn_local(async move {
            if let Ok(f) = js::call_async(&js::get(&js::islas(), "videos"), "alVolumen", &[cb]).await {
                if off.try_set_value(Some(f.clone())).is_some() {
                    let _ = f.dyn_ref::<js_sys::Function>().map(|f| f.call0(&JsValue::NULL));
                }
            }
        });
        on_cleanup(move || {
            if let Some(Some(f)) = off.try_get_value() {
                let _ = f.dyn_ref::<js_sys::Function>().map(|f| f.call0(&JsValue::NULL));
            }
        });
    }

    // Qué instrumentos suenan (se reconoce una vez y se guarda junto a las pistas).
    let inst_gen = StoredValue::new(0u64);
    Effect::new(move |_| {
        let id = open_id.get();
        open_plan_key.track();
        song_instruments.set(JsValue::NULL);
        inst_gen.update_value(|g| *g += 1);
        let g = inst_gen.get_value();
        let Some(id) = id else { return };
        let Some(op) = open_plan.get_untracked() else { return };
        if !b("instruments") || !plan::needs_instruments(&op) {
            return;
        }
        let want_violin = op.parts.iter().any(|p| p == "violin");
        let explicit = open.with_untracked(|o| o.as_ref().is_some_and(|o| o.plan.is_some()));
        let vivo = move || inst_gen.try_get_value() == Some(g);
        leptos::task::spawn_local(async move {
            let Ok(r) = js::call_async(&bridge.get_value(), "instruments", &[id.as_str().into()]).await else { return };
            if !vivo() {
                return;
            }
            let lista = js::get(&r, "instruments");
            song_instruments.set(if lista.is_undefined() { JsValue::NULL } else { lista.clone() });
            // Con violín (y pedido), su partitura (sale de la pista «otros»).
            let tiene_violin = lista.dyn_ref::<Array>().is_some_and(|a| a.iter().any(|i| js::get(&i, "id").as_string().as_deref() == Some("violin")));
            if want_violin && (explicit || tiene_violin) {
                notas.update(|n| n.set("violin", EstadoNotas::solo("working")));
                let res = analisis::fetch_stem_notes(&id, "violin", false).await;
                if !vivo() {
                    return;
                }
                let entry = EstadoNotas::de(&res, false);
                let mut c = analisis::notas_de(&id);
                c.set("violin", entry.clone());
                analisis::guardar_notas(&id, &c);
                notas.update(|n| n.set("violin", entry));
            }
        });
    });

    // Cuándo suena la voz: el karaoke no pide cantar donde solo hay música (la voz se descomprime solo al cantar).
    let voz_gen = StoredValue::new(0u64);
    Effect::new(move |_| {
        let listo = player_ready.get();
        let vista = view_m.get();
        open_id.track();
        voz.set(JsValue::NULL);
        voz_gen.update_value(|g| *g += 1);
        let g = voz_gen.get_value();
        if !listo || vista != "sing" {
            return;
        }
        let Some(p) = v.pl() else { return };
        leptos::task::spawn_local(async move {
            let buf = p.decoded("vocals").await;
            if voz_gen.try_get_value() != Some(g) {
                return;
            }
            if let Some(buf) = buf {
                voz.try_set(buf.into());
            }
        });
    });

    // Pausa del procesado de canciones.
    {
        let apply = move |st: JsValue| {
            let p = js::get(&st, "paused").is_truthy();
            analisis::set_paused_now(p);
            processing_paused.try_set(p);
        };
        if b("pauseState") {
            leptos::task::spawn_local(async move {
                if let Ok(st) = js::call_async(&bridge.get_value(), "pauseState", &[]).await {
                    apply(st);
                }
            });
        }
        if b("onPaused") {
            let off = js::call(&bridge.get_value(), "onPaused", &[js::cb1(apply)]).unwrap_or(JsValue::UNDEFINED);
            let off = StoredValue::new_local(off);
            on_cleanup(move || {
                if let Some(f) = off.try_get_value() {
                    let _ = f.dyn_ref::<js_sys::Function>().map(|f| f.call0(&JsValue::NULL));
                }
            });
        }
    }
    let toggle_paused = move || {
        let pausar = !processing_paused.get_untracked();
        leptos::task::spawn_local(async move {
            if let Ok(st) = js::call_async(&bridge.get_value(), "setPaused", &[pausar.into()]).await {
                let p = js::get(&st, "paused").is_truthy();
                analisis::set_paused_now(p);
                processing_paused.try_set(p);
            }
        });
    };

    // La lista de vídeos y sus cambios.
    {
        leptos::task::spawn_local(async move {
            if let Ok(l) = js::call_async(&bridge.get_value(), "list", &[]).await {
                let lista: Vec<Video> = l.dyn_ref::<Array>().map(|a| a.iter().filter_map(|m| leer_video(&m)).collect()).unwrap_or_default();
                items.try_set(lista);
            }
        });
        let off = js::call(
            &bridge.get_value(),
            "onChanged",
            &[js::cb1(move |meta| {
                let Some(m) = leer_video(&meta) else { return };
                items.try_update(|list| {
                    if m.deleted.unwrap_or(false) {
                        list.retain(|x| x.id != m.id);
                    } else {
                        list.retain(|x| x.id != m.id);
                        list.insert(0, m);
                        list.sort_by(|a, b| b.added.cmp(&a.added));
                    }
                });
            })],
        )
        .unwrap_or(JsValue::UNDEFINED);
        let off = StoredValue::new_local(off);
        on_cleanup(move || {
            if let Some(f) = off.try_get_value() {
                let _ = f.dyn_ref::<js_sys::Function>().map(|f| f.call0(&JsValue::NULL));
            }
        });
    }

    // Lo que suena en cada vídeo listo (para «Yo toco»), de 6 en 6 (la misma caché que Obras).
    Effect::new(move |_| {
        let ids: Vec<String> = items.with(|l| l.iter().filter(|m| m.status == "ready").map(|m| m.id.clone()).collect());
        let m = bridge.get_value();
        if !tiene(&m, "plays") {
            return;
        }
        let todo: Vec<String> = ids.into_iter().filter(|id| !crate::secciones::obras::PLAYS.with(|p| p.borrow().contains_key(id))).collect();
        if todo.is_empty() {
            return;
        }
        leptos::task::spawn_local(async move {
            for grupo in todo.chunks(6) {
                for id in grupo {
                    let r = js::call_async(&m, "plays", &[id.as_str().into()]).await.map(|v| js::to_js_value(&v)).unwrap_or(Value::Null);
                    crate::secciones::obras::PLAYS.with(|p| p.borrow_mut().insert(id.clone(), r));
                }
                if plays_v.try_update(|v| *v += 1).is_none() {
                    return;
                }
            }
        });
    });

    // Si algo falla con un vídeo, Dyli se pone triste.
    Effect::new(move |_| {
        if error.get().is_some() {
            mascota("react", &["sad".into()]);
        }
    });
    // Dyli cuenta lo que se está haciendo.
    Effect::new(move |_| {
        let pr = analysis_progress.get();
        let pct = pr.map(|p| js_sys::Math::round(p * 100.0));
        let msg = loading.get().or_else(|| working.get()).or_else(|| pct.map(|p| format!("Analizando acordes, tempo y compases… {p} %")));
        mascota("status", &["video".into(), msg.map(JsValue::from).unwrap_or(JsValue::NULL), pr.map(JsValue::from).unwrap_or(JsValue::NULL)]);
    });
    let prep_seen = StoredValue::new(HashMap::<String, String>::new());
    Effect::new(move |_| {
        let p = prep.get();
        let mut current: Option<String> = None;
        for (id, msg) in p {
            let before = prep_seen.with_value(|s| s.get(&id).cloned());
            prep_seen.update_value(|s| {
                s.insert(id.clone(), msg.clone());
            });
            let title = items.with(|l| l.iter().find(|m| m.id == id).map(|m| m.title.clone())).unwrap_or_else(|| "un vídeo".into());
            let corto = String::from_utf16_lossy(&title.encode_utf16().take(40).collect::<Vec<u16>>());
            if msg.starts_with('✓') {
                if before.is_some_and(|b| !b.starts_with('✓')) {
                    mascota("cheer", &[format!("¡«{corto}» ya está preparado!").into()]);
                }
            } else if !msg.contains("No se pudieron") {
                let mut cs = msg.chars();
                let primera = cs.next().map(|c| c.to_lowercase().to_string()).unwrap_or_default();
                current = Some(format!("{corto}: {primera}{}", cs.as_str()));
            }
        }
        mascota("status", &["prep".into(), current.map(JsValue::from).unwrap_or(JsValue::NULL)]);
    });
    on_cleanup(|| {
        mascota("status", &["video".into(), JsValue::NULL]);
        mascota("status", &["prep".into(), JsValue::NULL]);
    });

    /* ---- Preparar cada vídeo una vez, en segundo plano, con todo guardado ---- */
    Effect::new(move |_| {
        let id_abierto = open_id.get();
        let lista = items.get();
        prep_tick.track();
        let pausado = processing_paused.get();
        if id_abierto.is_some() || prep_running.get_value() || pausado {
            return;
        }
        let prep_key = |m: &Video| format!("{}|{}|v{}", m.id, m.plan_json, analisis::VIDEO_ANALYSIS_VERSION);
        // Los que ya quedaron preparados en otra sesión no se recorren otra vez.
        let persisted = analisis::load_prepared();
        let already: Vec<&Video> = lista
            .iter()
            .filter(|m| m.status == "ready" && !m.extending() && !prep_done.with_value(|d| d.contains(&prep_key(m))) && persisted.get(&m.id).and_then(Value::as_str) == Some(prep_key(m).as_str()))
            .collect();
        if !already.is_empty() {
            for m in &already {
                prep_done.update_value(|d| {
                    d.insert(prep_key(m));
                });
            }
            let ids: Vec<String> = already.iter().map(|m| m.id.clone()).collect();
            prep.update(|p| {
                for id in ids {
                    if !p.iter().any(|(k, _)| *k == id) {
                        p.push((id, "✓ Todo preparado".into()));
                    }
                }
            });
        }
        let Some(next) = lista.iter().find(|m| m.status == "ready" && !m.extending() && !prep_done.with_value(|d| d.contains(&prep_key(m)))).cloned() else { return };
        prep_running.set_value(true);
        let key = prep_key(&next);
        prep_done.update_value(|d| {
            d.insert(key.clone());
        });
        let id = next.id.clone();
        let nplan = next.plan_of();
        let say: Rc<dyn Fn(&str, Option<f64>)> = {
            let id = id.clone();
            Rc::new(move |msg: &str, pc: Option<f64>| {
                prep.try_update(|p| match p.iter_mut().find(|(k, _)| *k == id) {
                    Some(x) => x.1 = msg.to_string(),
                    None => p.push((id.clone(), msg.to_string())),
                });
                if let Some(pc) = pc {
                    prep_pct.try_update(|p| {
                        let antes = p.get(&id).copied().unwrap_or(85.0);
                        p.insert(id.clone(), antes.max(js_sys::Math::round(pc)));
                    });
                }
            })
        };
        leptos::task::spawn_local(async move {
            let r: Result<(), JsValue> = async {
                let mut result = analisis::saved_analysis(&id).await;
                if result.is_none() {
                    say("Preparando los acordes…", Some(85.0));
                    let idd = id.clone();
                    let decode: analisis::Decode = Rc::new(move |s: &str| {
                        let (idd, s) = (idd.clone(), s.to_string());
                        wasm_bindgen_futures::future_to_promise(async move {
                            let Ok(bytes) = js::call_async(&media(), "read", &[idd.into(), s.into()]).await else { return Ok(JsValue::UNDEFINED) };
                            let bytes: js_sys::Uint8Array = bytes.unchecked_into();
                            // Sin altavoces: un contexto «fuera de línea» solo para descomprimir.
                            let Ok(ctx) = web_sys::OfflineAudioContext::new_with_number_of_channels_and_length_and_sample_rate(1, 1, 44100.0) else { return Ok(JsValue::UNDEFINED) };
                            let copia = bytes.slice(0, bytes.length()).buffer();
                            let Ok(p) = ctx.decode_audio_data(&copia) else { return Ok(JsValue::UNDEFINED) };
                            Ok(JsFuture::from(p).await.unwrap_or(JsValue::UNDEFINED))
                        })
                    });
                    let (s1, s2) = (say.clone(), say.clone());
                    result = analisis::analyze_video(
                        &id,
                        next.stems.clone(),
                        decode,
                        Hooks {
                            on_progress: Some(Rc::new(move |p| s1(&format!("Preparando los acordes… {} %", js_sys::Math::round(p * 100.0)), Some(85.0 + 6.0 * p)))),
                            on_working: Some(Rc::new(move |m| {
                                if m.is_some() {
                                    s2("Escuchando cada instrumento nota a nota…", None)
                                }
                            })),
                            on_notes: None,
                            plan: Some(nplan.clone()),
                        },
                    )
                    .await?;
                }
                if let Some(r) = &result {
                    let en = analisis::ensure_explore_song(&id, &next.title, r);
                    if open_id.get_untracked().as_deref() == Some(id.as_str()) {
                        added_to_explore.try_set(en);
                    }
                }
                // Las notas de cada pista: si ya están, el disco las da al instante.
                let stems: Vec<&str> = ["guitar", "bass", "piano", "vocals", "other"].into_iter().filter(|s| next.has(s) && plan::needs_notes(&nplan, s)).collect();
                let mut current = analisis::notas_de(&id);
                let say_p = |m: &str| say(m, None);
                for (k, s) in stems.iter().enumerate() {
                    if matches!(current.status(s), Some("done") | Some("none")) {
                        continue;
                    }
                    analisis::until_resumed(Some(&say_p)).await;
                    say(&format!("Preparando las partituras ({})…", stem_label(s).to_lowercase()), Some(91.0 + (5.0 * k as f64) / stems.len() as f64));
                    let res = analisis::fetch_stem_notes(&id, s, true).await;
                    current.set(s, EstadoNotas::de(&res, true));
                    analisis::guardar_notas(&id, &current);
                }
                analisis::until_resumed(Some(&say_p)).await;
                let inst = if plan::needs_instruments(&nplan) && tiene(&media(), "instruments") {
                    js::call_async(&media(), "instruments", &[id.as_str().into(), true.into()]).await.unwrap_or(JsValue::NULL)
                } else {
                    JsValue::NULL
                };
                let tiene_violin = js::get(&inst, "instruments").dyn_ref::<Array>().is_some_and(|a| a.iter().any(|i| js::get(&i, "id").as_string().as_deref() == Some("violin")));
                if nplan.parts.iter().any(|p| p == "violin") && (next.plan.is_some() || tiene_violin) && current.status("violin") != Some("done") {
                    analisis::until_resumed(Some(&say_p)).await;
                    say("Preparando la partitura del violín…", Some(96.0));
                    let res = analisis::fetch_stem_notes(&id, "violin", true).await;
                    current.set("violin", EstadoNotas::de(&res, false));
                    analisis::guardar_notas(&id, &current);
                }
                // La letra (si la canción tiene voz y aún no está).
                if tiene(&media(), "lyrics") && next.has("vocals") && plan::needs_lyrics(&nplan) {
                    let l = js::call_async(&media(), "lyrics", &[id.as_str().into()]).await.unwrap_or(JsValue::NULL);
                    if l.is_null() || l.is_undefined() {
                        analisis::until_resumed(Some(&say_p)).await;
                        say("Preparando la letra…", Some(97.0));
                        let o = js::obj(&[("create", true.into()), ("background", true.into())]);
                        let _ = js::call_async(&media(), "lyrics", &[id.as_str().into(), o]).await;
                    }
                }
                say(if result.is_some() { "✓ Todo preparado" } else { "No se pudieron sacar los acordes" }, Some(100.0));
                if result.is_some() {
                    analisis::save_prepared(&id, Some(&key));
                }
                Ok(())
            }
            .await;
            if let Err(e) = r {
                let m = if e.is_instance_of::<js_sys::Error>() { js::get(&e, "message").as_string().unwrap_or_default() } else { js::string_js(&e) };
                say(&format!("No se pudo preparar: {m}"), None);
            }
            analisis::forget_background(&id);
            prep_running.try_set_value(false);
            prep_tick.try_update(|t| *t += 1);
        });
    });

    /* ---- Navegación: la lista o un vídeo abierto, nunca las dos ---- */
    Effect::new(move |_| {
        let req = ctx.video_req.get();
        let Some(id) = req.get("id").and_then(Value::as_str).map(String::from) else { return };
        if open_id.get_untracked().as_deref() != Some(id.as_str()) {
            v.open_item(&id);
        }
        if let Some(t) = req.get("tab").and_then(Value::as_str).filter(|t| VIDEO_TABS.iter().any(|x| x.0 == *t)) {
            v.set_vtab(t);
        }
        from_works.set(true);
    });

    // Esc vuelve a la lista de vídeos (solo con esta pestaña a la vista).
    let teclas = window_event_listener(leptos::ev::keydown, move |ev| {
        if !active.get_untracked() || open_id.get_untracked().is_none() || ev.key() != "Escape" {
            return;
        }
        let tag = ev.target().and_then(|t| t.dyn_into::<web_sys::Element>().ok()).map(|e| e.tag_name()).unwrap_or_default();
        if !matches!(tag.as_str(), "INPUT" | "TEXTAREA" | "SELECT") {
            v.back_to_list();
        }
    });
    on_cleanup(move || teclas.remove());

    // Cargar las pistas y analizarlas. Todo comprueba la generación: si cambias de vídeo a mitad, lo del anterior no
    // escribe en la pantalla del nuevo.
    let open_ready = Memo::new(move |_| open.with(|o| o.as_ref().map(|o| o.status.clone())));
    Effect::new(move |_| {
        let id = open_id.get();
        let st = open_ready.get();
        v.generacion.update_value(|g| *g += 1);
        let g = v.generacion.get_value();
        let Some(id) = id else { return };
        if st.as_deref() != Some("ready") {
            return;
        }
        let Some(o) = open.get_untracked() else { return };
        let cancelled: Rc<dyn Fn() -> bool> = Rc::new(move || v.generacion.try_get_value() != Some(g));
        if let Some(p) = v.pl() {
            p.close();
        }
        let Some(p) = Pistas::new() else { return };
        *p.on_ended.borrow_mut() = Some(Box::new(move || {
            playing.try_set(false);
        }));
        player.set_value(Some(p.clone()));
        p.set_rate(1.0);
        rate.set(1.0);
        semis.set(0);
        pitch_busy.set(false);
        bucle.set(None);
        playing.set(false);
        player_ready.set(false);
        position.set(0.0);
        video_url.set(None);
        working.set(None);
        analysis_progress.set(None);
        error.set(None);
        // Volúmenes, silencios y «solo» empiezan limpios en cada vídeo.
        levels.set(niveles_limpios());
        analisis::keep_in_memory(&id);
        let cached = analisis::analisis_en_cache(&id);
        analysis_js.set_value(cached.clone().unwrap_or(JsValue::NULL));
        analysis.set(cached.as_ref().map(analisis::leer));
        notas.set(analisis::notas_de(&id));
        added_to_explore.set(false);
        leptos::task::spawn_local(async move {
            let r: Result<(), JsValue> = async {
                loading.set(Some("Cargando pistas…".into()));
                // Las pistas a la vez y sin descomprimir: el MP3 suena directamente.
                let br = media();
                let lecturas: Vec<JsValue> = o.stems.iter().map(|s| js::call(&br, "read", &[id.as_str().into(), s.as_str().into()]).unwrap_or(JsValue::UNDEFINED)).collect();
                let url_p = js::call(&br, "videoUrl", &[id.as_str().into()]).unwrap_or(JsValue::NULL);
                let mut bytes = vec![];
                for l in lecturas {
                    bytes.push(match l.dyn_into::<js_sys::Promise>() {
                        Ok(p) => JsFuture::from(p).await?,
                        Err(v) => v,
                    });
                }
                let url = match url_p.dyn_into::<js_sys::Promise>() {
                    Ok(p) => JsFuture::from(p).await?,
                    Err(v) => v,
                };
                if cancelled() {
                    return Ok(());
                }
                for (s, b) in o.stems.iter().zip(bytes) {
                    p.add(s, b.unchecked_into());
                }
                video_url.set(url.as_string());
                loading.set(None);
                player_ready.set(true);
                // Acordes: los guardados o, la primera vez, se calculan y se guardan.
                let mut result = analisis::saved_analysis(&id).await;
                if cancelled() {
                    return Ok(());
                }
                if result.is_none() {
                    analysis_progress.set(Some(0.0));
                    let (c1, c2, c3) = (cancelled.clone(), cancelled.clone(), cancelled.clone());
                    let pp = p.clone();
                    result = analisis::analyze_video(
                        &id,
                        o.stems.clone(),
                        Rc::new(move |s: &str| pp.decode(s)),
                        Hooks {
                            on_progress: Some(Rc::new(move |x| {
                                if !c1() {
                                    analysis_progress.try_set(Some(x));
                                }
                            })),
                            on_working: Some(Rc::new(move |m| {
                                if !c2() {
                                    working.try_set(m);
                                }
                            })),
                            on_notes: Some(Rc::new(move |n: &Notas| {
                                if !c3() {
                                    notas.try_set(n.clone());
                                }
                            })),
                            plan: Some(v.plan_for(&id)),
                        },
                    )
                    .await?;
                    if cancelled() {
                        return Ok(());
                    }
                    analysis_progress.set(None);
                    if result.is_none() {
                        error.set(Some(format!("No se pudo analizar «{}».", o.title)));
                        return Ok(());
                    }
                }
                let Some(result) = result else { return Ok(()) };
                analysis_js.set_value(result.clone());
                analysis.set(Some(analisis::leer(&result)));
                added_to_explore.set(analisis::ensure_explore_song(&id, &o.title, &result));
                // Las notas de cada pista (guardadas en disco: si ya están, llegan al instante).
                leptos::task::spawn_local(v.transcribe_stems(id.clone(), o.stems.clone(), cancelled.clone()));
                Ok(())
            }
            .await;
            if let Err(e) = r {
                if cancelled() {
                    return;
                }
                loading.try_set(None);
                working.try_set(None);
                let m = if e.is_instance_of::<js_sys::Error>() { js::get(&e, "message").as_string().unwrap_or_default() } else { js::string_js(&e) };
                error.try_set(Some(m));
            }
        });
    });
    on_cleanup(move || {
        if let Some(Some(p)) = player.try_get_value() {
            p.close();
        }
    });

    // Al cambiar de pestaña o abrir otra vista, las pistas se pausan.
    let parar = window_event_listener_untyped(STOP_PLAYBACK_EVENT, move |_| {
        if let Some(p) = v.pl() {
            if p.playing.get() {
                p.pause();
            }
        }
        if let Some(vd) = v.video() {
            let _ = vd.pause();
        }
        playing.set(false);
    });
    on_cleanup(move || parar.remove());

    // Volúmenes: el solo manda sobre el resto.
    Effect::new(move |_| {
        let l = levels.get();
        loading.track();
        let Some(p) = v.pl() else { return };
        let any_solo = l.iter().any(|(_, n)| n.solo);
        for (stem, n) in &l {
            p.set_gain(stem, if n.mute || (any_solo && !n.solo) { 0.0 } else { n.volume });
        }
    });

    // Reloj: posición, vídeo sincronizado y línea de acordes que sigue la reproducción.
    {
        let vivo = Rc::new(std::cell::Cell::new(true));
        let f: Rc<std::cell::RefCell<Option<Closure<dyn FnMut(f64)>>>> = Rc::new(std::cell::RefCell::new(None));
        let (f2, vivo2) = (f.clone(), vivo.clone());
        let mut last = 0.0f64;
        let mut last_tick = 0.0f64;
        *f.borrow_mut() = Some(Closure::new(move |now: f64| {
            if !vivo2.get() {
                return;
            }
            if let Some(cb) = f2.borrow().as_ref() {
                let _ = js::window().request_animation_frame(cb.as_ref().unchecked_ref());
            }
            let Some(p) = v.pl() else { return };
            // Escondida (otra sección) y en pausa: no hay nada que mover.
            if !p.playing.get() && active.try_get_untracked() != Some(true) {
                return;
            }
            let sing = view_m.try_get_untracked() == Some("sing");
            if let Some(ph) = playhead_ref.get_untracked() {
                if !sing {
                    let _ = ph.style().set_property("transform", &format!("translateX({}px)", p.position() * PX_PER_SECOND));
                }
            }
            // Cantando, la línea de acordes no se mueve (no se ve y cada desplazamiento obliga a repintar).
            if let Some(tl) = timeline_ref.get_untracked() {
                if p.playing.get() && !sing {
                    tl.set_scroll_left((p.position() * PX_PER_SECOND - tl.client_width() as f64 / 3.0).max(0.0) as i32);
                }
            }
            let every = if sing { 1000.0 } else { 33.0 };
            // 30 veces por segundo como mucho: antes dependía de `last`, que cantando solo cambia cada segundo, y
            // entonces esto corría en todos los fotogramas (le quitaba fluidez al karaoke).
            if now - last_tick < 33.0 {
                return;
            }
            last_tick = now;
            p.tick();
            let d = p.duration();
            if (d - duration_ref.get_value()).abs() > 0.05 {
                duration_ref.set_value(d);
                duration.try_set(d);
            }
            if let Some(vd) = video_ref.get_untracked() {
                let r = p.rate.get();
                if vd.playback_rate() != r {
                    vd.set_playback_rate(r);
                }
                if p.playing.get() && (vd.current_time() - p.position()).abs() > 0.2 {
                    vd.set_current_time(p.position());
                }
                if !p.playing.get() && !vd.paused() {
                    let _ = vd.pause();
                }
            }
            if now - last < every {
                return;
            }
            last = now;
            position.try_set(p.position());
        }));
        if let Some(cb) = f.borrow().as_ref() {
            let _ = js::window().request_animation_frame(cb.as_ref().unchecked_ref());
        }
        let guard = StoredValue::new_local((vivo, f));
        on_cleanup(move || {
            if let Some((vivo, f)) = guard.try_get_value() {
                vivo.set(false);
                // El último fotograma ya pedido sale sin hacer nada; luego se suelta el cierre.
                let cb = Closure::once_into_js(move || drop(f.borrow_mut().take()));
                let _ = js::window().request_animation_frame(cb.unchecked_ref());
            }
        });
    }

    // Bajo y guitarra en alta calidad (MuScriptor): estado del vídeo abierto.
    let hq_gen = StoredValue::new(0u64);
    let hq_off = StoredValue::new_local(None::<JsValue>);
    let soltar_hq = move || {
        if let Some(Some(f)) = hq_off.try_get_value() {
            let _ = f.dyn_ref::<js_sys::Function>().map(|f| f.call0(&JsValue::NULL));
        }
        hq_off.try_set_value(None);
    };
    Effect::new(move |_| {
        let id = open_id.get();
        hq_gen.update_value(|g| *g += 1);
        let g = hq_gen.get_value();
        soltar_hq();
        let Some(id) = id.filter(|_| b("hqStatus")) else {
            hq.set(None);
            return;
        };
        let alive = move || hq_gen.try_get_value() == Some(g);
        let id2 = id.clone();
        leptos::task::spawn_local(async move {
            if let Ok(st) = js::call_async(&bridge.get_value(), "hqStatus", &[id2.as_str().into()]).await {
                if alive() {
                    hq.try_set(Some(js::to_js_value(&st)));
                }
            }
        });
        if b("onHqChanged") {
            let off = js::call(
                &bridge.get_value(),
                "onHqChanged",
                &[js::cb1(move |st| {
                    if js::get(&st, "id").as_string().as_deref() != Some(id.as_str()) || !alive() {
                        return;
                    }
                    hq.try_set(Some(js::to_js_value(&st)));
                    if js::get(&st, "state").as_string().as_deref() == Some("done") {
                        if let Some(o) = open.get_untracked() {
                            // Notas nuevas: se vuelven a pedir el bajo y la guitarra (ahora las de alta calidad).
                            let mut cur = analisis::notas_de(&id);
                            cur.remove("bass");
                            cur.remove("guitar");
                            analisis::guardar_notas(&id, &cur);
                            notas.try_set(cur);
                            leptos::task::spawn_local(v.transcribe_stems(id.clone(), o.stems.clone(), Rc::new(move || !alive())));
                            mascota("cheer", &["¡Bajo y guitarra en alta calidad listos!".into()]);
                        }
                    }
                })],
            )
            .unwrap_or(JsValue::UNDEFINED);
            hq_off.set_value(Some(off));
        }
    });
    on_cleanup(soltar_hq);
    let ask_hq = move || {
        let Some(id) = open_id.get_untracked() else { return };
        if !b("hqNotes") {
            return;
        }
        leptos::task::spawn_local(async move {
            match js::call_async(&bridge.get_value(), "hqNotes", &[id.into()]).await {
                Ok(st) => {
                    hq.try_set(Some(js::to_js_value(&st)));
                }
                Err(e) => {
                    let m = if e.is_instance_of::<js_sys::Error>() { js::get(&e, "message").as_string().unwrap_or_default() } else { "No se pudo empezar.".into() };
                    mascota("say", &[m.into(), 5000.into()]);
                }
            }
        });
    };

    // Le añadiste cosas al vídeo abierto: se piden ya y se ven en cuanto estén.
    let plan_seen = StoredValue::new(String::new());
    let plan_gen = StoredValue::new(0u64);
    Effect::new(move |_| {
        let id = open_id.get();
        let key_plan = open_plan_key.get();
        let hay = analysis.with(Option::is_some);
        plan_gen.update_value(|g| *g += 1);
        let g = plan_gen.get_value();
        let Some(id) = id else { return };
        let Some(o) = open.get_untracked() else { return };
        if o.status != "ready" || !hay {
            return;
        }
        let key = format!("{id}|{key_plan}");
        let before = plan_seen.get_value();
        plan_seen.set_value(key.clone());
        if !before.starts_with(&format!("{id}|")) || before == key {
            return;
        }
        leptos::task::spawn_local(v.transcribe_stems(id, o.stems, Rc::new(move || plan_gen.try_get_value() != Some(g))));
    });

    /* ---- Dyli maneja Vídeos ---- */
    let dyli_mod = StoredValue::new_local(JsValue::NULL);
    {
        let run = f1r(move |c| {
            let c = js::to_js_value(&c);
            wasm_bindgen_futures::future_to_promise(async move { Ok(JsValue::from(v.dyli_run(c, js::obj(&[("mod", dyli_mod.get_value())])).await)) }).into()
        });
        let describe = f0r(move || v.dyli_describe().into());
        let off = StoredValue::new_local(None::<JsValue>);
        leptos::task::spawn_local(async move {
            let Ok(m) = js::call_async(&js::get(&js::islas(), "videos"), "dyli", &[]).await else { return };
            if dyli_mod.try_set_value(m.clone()).is_some() {
                return;
            }
            let f = js::call(&m, "registerVideoControl", &[run, describe]).unwrap_or(JsValue::UNDEFINED);
            off.try_set_value(Some(f));
        });
        on_cleanup(move || {
            if let Some(Some(f)) = off.try_get_value() {
                let _ = f.dyn_ref::<js_sys::Function>().map(|f| f.call0(&JsValue::NULL));
            }
        });
    }
    // Lo que pidió Dyli desde el escritorio antes de abrir la app: se hace en cuanto está la lista de vídeos.
    let n_items = Memo::new(move |_| items.with(Vec::len));
    let check = move || {
        let m = dyli_mod.get_value();
        if m.is_null() || n_items.get_untracked() == 0 {
            return;
        }
        if let Ok(c) = js::call(&m, "takePendingCommand", &[]) {
            if !c.is_null() && !c.is_undefined() {
                let c = js::to_js_value(&c);
                leptos::task::spawn_local(async move {
                    let _ = v.dyli_run(c, js::obj(&[("mod", dyli_mod.get_value())])).await;
                });
            }
        }
    };
    Effect::new(move |_| {
        if n_items.get() > 0 {
            check();
        }
    });
    let foco = window_event_listener_untyped("focus", move |_| check());
    let almacen = window_event_listener_untyped("storage", move |_| check());
    on_cleanup(move || {
        foco.remove();
        almacen.remove();
    });

    /* ---- Derivados para la vista ---- */

    // Una sola línea de acordes para todo: sale de los compases, como la progresión para tocar.
    let chord_line = Memo::new(move |_| {
        let simple = simple_chords.get();
        let s = semis.get();
        analysis.with(|a| {
            let Some(a) = a else { return vec![] };
            let map = |x: &str| if simple { simplify_chord(x) } else { x.to_string() };
            let line: Vec<Segmento> = if !a.bars.is_empty() {
                bar_chord_segments(&a.bars, &map).into_iter().map(|t| Segmento { start: t.start, end: t.end, symbol: t.symbol }).collect()
            } else {
                a.segments.iter().map(|x| Segmento { start: x.start, end: x.end, symbol: map(&x.symbol) }).collect()
            };
            // Con el tono cambiado, los acordes que se ven son los que suenan ahora.
            if s != 0 {
                line.into_iter().map(|x| Segmento { symbol: transpose_symbol(&x.symbol, s as f64), ..x }).collect()
            } else {
                line
            }
        })
    });
    let capo = Memo::new(move |_| {
        if kind.get() == "guitar" && use_capo.get() {
            let syms: Vec<String> = chord_line.with(|l| l.iter().map(|s| s.symbol.clone()).collect());
            suggest_capo(&syms, 7.0).capo
        } else {
            0.0
        }
    });
    // Cómo se toca con la cejilla puesta (la forma), o el acorde tal cual sin ella.
    let shape_of = move |sym: &str| -> String {
        let c = capo.get();
        if c != 0.0 {
            transpose_symbol(sym, -c).split('/').next().unwrap_or("").to_string()
        } else {
            sym.to_string()
        }
    };
    let current = Memo::new(move |_| {
        let p = position.get();
        chord_line.with(|l| l.iter().find(|s| p >= s.start && p < s.end).cloned())
    });
    let next_seg = Memo::new(move |_| {
        let p = position.get();
        chord_line.with(|l| l.iter().find(|s| s.start > p).cloned())
    });
    let vocal_note = Memo::new(move |_| {
        let p = position.get();
        analysis.with(|a| a.as_ref().and_then(|a| a.melody.iter().filter(|n| n.0 <= p && p - n.0 < 1.2).last().map(|n| n.1)))
    });
    let chord_line_js = RwSignal::new_local(JsValue::NULL);
    Effect::new(move |_| {
        let l: Vec<Value> = chord_line.with(|l| l.iter().map(|s| json!({ "start": s.start, "end": s.end, "symbol": s.symbol })).collect());
        chord_line_js.set(js::to_js(&l));
    });

    // Avance total de un vídeo (0-100): el procesado llega al 85 % y la preparación de la app hace el resto.
    let percent_of = move |m: &Video| -> f64 {
        if m.status == "pending" || m.status == "working" {
            return m.percent.unwrap_or(0.0).min(85.0);
        }
        if m.status != "ready" {
            return 100.0;
        }
        match prep_get(&m.id) {
            None => {
                if m.percent == Some(85.0) {
                    85.0
                } else {
                    100.0
                }
            }
            Some(msg) if msg.starts_with('✓') || msg.starts_with("No se pudo") => 100.0,
            Some(_) => prep_pct.with(|p| p.get(&m.id).copied()).unwrap_or(85.0).min(99.0),
        }
    };

    let can_pick_files = b("pickFiles") && b("addFiles");
    let has_source = Memo::new(move |_| !url.get().trim().is_empty() || !files.with(Vec::is_empty));
    let can_analyze = Memo::new(move |_| has_source.get() && plan_sig.with(|p| p.as_ref().is_some_and(plan::has_any)));
    let paste_link = move || {
        leptos::task::spawn_local(async move {
            // En la app de escritorio se lee desde el proceso principal; si no, con el del navegador.
            let buddy = js::get(&js::get(&js::window(), "imelodyDesktop"), "buddy");
            let mut text: Option<String> = None;
            if tiene(&buddy, "clipboardUrl") {
                text = js::call_async(&buddy, "clipboardUrl", &[]).await.ok().and_then(|v| v.as_string());
            }
            if text.as_deref().is_none_or(str::is_empty) {
                let nav: JsValue = js::window().navigator().into();
                let t = js::call_async(&js::get(&nav, "clipboard"), "readText", &[]).await.ok().and_then(|v| v.as_string()).unwrap_or_default();
                let t = t.trim().to_string();
                text = if t.is_empty() { None } else { Some(t) };
            }
            let link = text.and_then(|t| js_sys::JsString::from(t).match_(&js_sys::RegExp::new(r"https?:\/\/\S+", ""))).and_then(|m| js_sys::Reflect::get(&m, &0.into()).ok()).and_then(|x| x.as_string());
            match link {
                None => error.set(Some("No hay ningún enlace copiado. Copia el enlace del vídeo (Ctrl+C) y vuelve a pulsar «Pegar enlace».".into())),
                Some(l) => {
                    error.set(None);
                    url.set(l);
                    files.set(vec![]);
                }
            }
        });
    };
    let pick_files = move || {
        leptos::task::spawn_local(async move {
            let chosen = js::call_async(&bridge.get_value(), "pickFiles", &[]).await.ok().and_then(|v| serde_wasm_bindgen::from_value::<Vec<String>>(v).ok()).unwrap_or_default();
            if !chosen.is_empty() {
                files.set(chosen);
                url.set(String::new());
            }
        });
    };
    let analyze_new = move || {
        if !can_analyze.get_untracked() {
            return;
        }
        error.set(None);
        let chosen = js::to_js(&plan::normalize(&plan_sig.get_untracked().unwrap_or_default()));
        leptos::task::spawn_local(async move {
            let u = url.get_untracked();
            let r = if !u.trim().is_empty() {
                js::call_async(&bridge.get_value(), "addUrl", &[u.into(), chosen]).await.map(|meta| {
                    url.set(String::new());
                    plan_sig.set(Some(plan::empty()));
                    if let Some(id) = js::get(&meta, "id").as_string() {
                        v.open_item(&id);
                    }
                })
            } else {
                let fs = js::to_js(&files.get_untracked());
                js::call_async(&bridge.get_value(), "addFiles", &[fs, chosen]).await.map(|_| {
                    files.set(vec![]);
                    plan_sig.set(Some(plan::empty()));
                })
            };
            if let Err(e) = r {
                error.try_set(Some(mensaje(&e)));
            }
        });
    };
    let busy_of = move |m: &Video| m.status == "pending" || m.status == "working" || m.extending() || (m.status == "ready" && percent_of(m) < 100.0);
    let is_mine = move |m: &Video| {
        plays_v.track();
        let mi = my_inst.get();
        m.status == "ready" && crate::secciones::obras::PLAYS.with(|p| crate::secciones::obras::video_instruments(&m.title, p.borrow().get(&m.id))).contains(&mi)
    };

    /* ---- Props de las piezas de React ---- */
    let on_seek_js = StoredValue::new_local(js::cb1(move |t| v.seek(t.as_f64().unwrap_or(0.0))));
    let get_position_js = StoredValue::new_local(f0r(move || v.pl().map(|p| p.position()).unwrap_or(0.0).into()));
    let shape_of_js = StoredValue::new_local(f1r(move |s| shape_of(&s.as_string().unwrap_or_default()).into()));
    let get_video_js = StoredValue::new_local(f0r(move || v.video().map(JsValue::from).unwrap_or(JsValue::NULL)));
    let on_play_js = StoredValue::new_local(js::cb0(move || {
        // Del reproductor, no del estado: tras pausar y buscar en el mismo clic, el estado aún dice «sonando».
        if !v.pl().is_some_and(|p| p.playing.get()) {
            leptos::task::spawn_local(v.toggle_play());
        }
    }));
    let on_pause_js = StoredValue::new_local(js::cb0(move || {
        if v.pl().is_some_and(|p| p.playing.get()) {
            leptos::task::spawn_local(v.toggle_play());
        }
    }));
    let get_stream_js = StoredValue::new_local(f0r(move || v.pl().map(|p| JsValue::from(p.stream.clone())).unwrap_or(JsValue::NULL)));
    let on_guide_js = StoredValue::new_local(js::cb1(move |x| {
        let vol = x.as_f64().unwrap_or(0.0);
        levels.update(|l| {
            if let Some((_, n)) = l.iter_mut().find(|(k, _)| k == "vocals") {
                *n = Nivel { volume: vol, mute: false, solo: false };
            }
        });
    }));
    let on_open_tab_js = StoredValue::new_local(f3(move |t, ev, tu| v.open_tab(&t.as_string().unwrap_or_default(), ev, &tu.as_string().unwrap_or_else(|| "guitar".into()))));
    let on_voice_tab_js = StoredValue::new_local(js::cb0(move || v.melody_to_tab()));
    let on_loop_js = StoredValue::new_local(f3(move |s, e, l| v.set_loop(Some((s.as_f64().unwrap_or(0.0), e.as_f64().unwrap_or(0.0), l.as_string().unwrap_or_default())))));
    let mix_of_js = StoredValue::new_local(f1r(move |stem| {
        let stem = stem.as_string().unwrap_or_default();
        levels.with_untracked(|lv| {
            let Some((_, l)) = lv.iter().find(|(k, _)| *k == stem) else { return "all".into() };
            if l.solo && !lv.iter().any(|(k, n)| *k != stem && n.solo) {
                return "solo".into();
            }
            if l.mute {
                "without".into()
            } else {
                "all".into()
            }
        })
    }));
    let on_mix_js = StoredValue::new_local(js::cb2(move |stem, mode| {
        let stem = stem.as_string().unwrap_or_default();
        let mode = mode.as_string().unwrap_or_default();
        levels.update(|lv| {
            if !lv.iter().any(|(k, _)| *k == stem) {
                return;
            }
            // Los volúmenes se respetan; solo cambian «solo» y el silencio de esta pista.
            for (k, l) in lv.iter_mut() {
                l.solo = false;
                if *k == stem {
                    l.mute = mode == "without";
                    l.solo = mode == "solo";
                    if mode == "solo" && l.volume == 0.0 {
                        l.volume = 1.0;
                    }
                }
            }
        });
    }));
    let on_ask_part_js = StoredValue::new_local(js::cb1(move |part| {
        let p = Plan { parts: vec![part.as_string().unwrap_or_default()], ..plan::empty() };
        leptos::task::spawn_local(v.ask_more(p));
    }));
    let on_open_score_js = StoredValue::new_local(js::cb1(move |id| ctx.abrir_partitura(js::to_js_value(&id), json!({ "returnTo": "videos" }))));
    let on_export_daw_js = StoredValue::new_local(f3r(move |midi, name, pad| {
        let Some(id) = open_id.get_untracked() else { return JsValue::UNDEFINED };
        let bpm = analysis.with_untracked(|a| a.as_ref().and_then(|a| a.bpm).unwrap_or(0.0));
        js::call(&bridge.get_value(), "exportDaw", &[id.into(), midi, name, pad, bpm.into()]).unwrap_or(JsValue::UNDEFINED)
    }));

    let props_letra = move || {
        js::obj(&[
            ("chords", chord_line_js.get()),
            ("position", position.get().into()),
            ("onSeek", on_seek_js.get_value()),
            ("shapeOf", {
                capo.track();
                shape_of_js.get_value()
            }),
        ])
    };
    let props_cantar = move || {
        let vocals = notas.with(|n| n.get("vocals").map(|e| e.notes.clone()).unwrap_or(JsValue::UNDEFINED));
        let guide = levels.with(|l| l.iter().find(|(k, _)| k == "vocals").map(|(_, n)| n.volume).unwrap_or(1.0));
        js::obj(&[
            ("title", open.with(|o| o.as_ref().map(|o| o.title.clone()).unwrap_or_default()).into()),
            ("notes", vocals),
            ("getPosition", get_position_js.get_value()),
            ("getVideo", get_video_js.get_value()),
            ("playing", playing.get().into()),
            ("onPlay", on_play_js.get_value()),
            ("onPause", on_pause_js.get_value()),
            ("onSeek", on_seek_js.get_value()),
            ("getSongStream", get_stream_js.get_value()),
            ("guide", guide.into()),
            ("onGuide", on_guide_js.get_value()),
            ("voz", voz.get()),
        ])
    };
    // Los objetos de JS que React compara por identidad (useMemo): se rehacen solo cuando cambia lo suyo, no en cada
    // fotograma con la posición.
    let notas_js = RwSignal::new_local(JsValue::UNDEFINED);
    Effect::new(move |_| notas_js.set(notas.with(Notas::to_js)));
    let fijos_js = RwSignal::new_local((JsValue::UNDEFINED, JsValue::UNDEFINED, JsValue::UNDEFINED));
    Effect::new(move |_| {
        let stems = js::to_js(&open.with(|o| o.as_ref().map(|o| o.stems.clone()).unwrap_or_default()));
        let plan = open_plan.get().map(|p| js::to_js(&p)).unwrap_or(JsValue::UNDEFINED);
        let scale = analysis.with(|a| a.as_ref().and_then(|a| a.key).map(|k| js::to_js(&key_scale_pcs(chroma(&k.tonic) as f64, k.mode == Mode::Minor)))).unwrap_or(JsValue::UNDEFINED);
        fijos_js.set((stems, plan, scale));
    });
    let props_instrumentos = move || {
        let a = analysis.get();
        let o = open.get();
        let (stems_js, plan_js, scale) = fijos_js.get();
        let melodia = a.as_ref().is_some_and(|a| !a.melody.is_empty());
        let mut pares = vec![
            ("songId", open_id.get().map(JsValue::from).unwrap_or(JsValue::UNDEFINED)),
            ("analysis", analysis_js.get_value()),
            ("stems", stems_js),
            ("notes", notas_js.get()),
            ("position", position.get().into()),
            ("title", o.as_ref().map(|o| o.title.clone()).unwrap_or_default().into()),
            ("onSeek", on_seek_js.get_value()),
            ("onOpenTab", on_open_tab_js.get_value()),
            ("onVoiceTab", if melodia { on_voice_tab_js.get_value() } else { JsValue::UNDEFINED }),
            ("scale", scale),
            ("onLoop", on_loop_js.get_value()),
            ("playing", playing.get().into()),
            ("getPosition", get_position_js.get_value()),
            ("mixOf", {
                levels.track();
                mix_of_js.get_value()
            }),
            ("onMix", on_mix_js.get_value()),
            ("songInstruments", song_instruments.get()),
            ("plan", plan_js),
            ("onOpenScore", on_open_score_js.get_value()),
        ];
        if b("extendPlan") {
            pares.push(("onAskPart", on_ask_part_js.get_value()));
        }
        if b("exportDaw") {
            pares.push(("onExportDaw", on_export_daw_js.get_value()));
        }
        js::obj(&pares)
    };

    /* ---- La cabecera pegada arriba: la reproducción va justo debajo midiendo su alto real ---- */
    let head_ref = NodeRef::<html::Div>::new();
    let head_obs = StoredValue::new_local(None::<web_sys::ResizeObserver>);
    Effect::new(move |_| {
        let el = head_ref.get();
        if let Some(Some(o)) = head_obs.try_get_value() {
            o.disconnect();
        }
        head_obs.set_value(None);
        let Some(el) = el else { return };
        let el2: web_sys::HtmlElement = el.clone().into();
        let cb = js::cb0(move || {
            if let Some(p) = el2.parent_element().and_then(|p| p.dyn_into::<web_sys::HtmlElement>().ok()) {
                let h = el2.get_bounding_client_rect().height().ceil();
                let _ = p.style().set_property("--video-head-h", &format!("{h}px"));
            }
        });
        if let Ok(ro) = web_sys::ResizeObserver::new(cb.unchecked_ref()) {
            ro.observe(&el);
            head_obs.set_value(Some(ro));
        }
    });
    on_cleanup(move || {
        if let Some(Some(o)) = head_obs.try_get_value() {
            o.disconnect();
        }
    });

    /* ---- Vista ---- */

    let svg_flecha = |d: &'static str| view! { <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d=d></path></svg> };

    // La barra de la biblioteca: el campo de búsqueda no se rehace al escribir (perdería el foco).
    let barra = move || {
        let boton = move |id: &'static str, texto: String, title: Option<&'static str>| {
            view! { <button class=move || if list_filter.get() == id { "active" } else { "" } on:click=move |_| list_filter.set(id.into()) title=title>{texto}</button> }
        };
        let botones = move || {
            let its = items.get();
            let n = its.len();
            let counts_mine = its.iter().filter(|m| is_mine(m)).count();
            let counts_busy = its.iter().filter(|m| busy_of(m)).count();
            let counts_failed = its.iter().filter(|m| m.status == "failed").count();
            let lf = list_filter.get();
            let mi = my_inst.get();
            view! {
                {boton("mine", format!("{} · {counts_mine}", if mi == "voice" { "Para cantar".to_string() } else { format!("Con {}", inst_label(&mi).to_lowercase()) }), Some("Los vídeos donde suena tu instrumento"))}
                {boton("all", format!("Todos · {n}"), None)}
                {(counts_busy > 0 || lf == "busy").then(|| boton("busy", format!("Preparándose · {counts_busy}"), None))}
                {(counts_failed > 0 || lf == "failed").then(|| boton("failed", format!("Con fallo · {counts_failed}"), None))}
            }
        };
        view! {
            <Show when=move || items.with(|l| !l.is_empty())>
                <div class="video-lib-bar">
                    <input type="text" class="video-lib-search" placeholder=move || format!("Buscar entre {} vídeos…", items.with(Vec::len)) prop:value=move || query.get() on:input=move |e| query.set(event_target_value(&e)) aria-label="Buscar vídeo" />
                    <div class="seg seg-small" role="tablist" aria-label="Qué vídeos ver">{botones}</div>
                </div>
            </Show>
        }
    };

    let lista = move || {
        let its = items.get();
        let lf = list_filter.get();
        let q_raw = query.get();
        let q = q_raw.trim().to_lowercase();
        let shown: Vec<Video> = its
            .iter()
            .filter(|m| {
                (match lf.as_str() {
                    "mine" => is_mine(m),
                    "busy" => busy_of(m),
                    "failed" => m.status == "failed",
                    _ => true,
                }) && (q.is_empty() || m.title.to_lowercase().contains(&q))
            })
            .cloned()
            .collect();
        let n = its.len();
        view! {
            <div class="sheet-library video-library">
                {(n == 0).then(|| view! { <p class="muted">"Todavía no hay vídeos: pega un enlace arriba para empezar."</p> })}
                {(n > 0 && shown.is_empty()).then(|| view! { <p class="muted">{format!("Ningún vídeo coincide{}.", if q.is_empty() { String::new() } else { format!(" con «{}»", q_raw.trim()) })}</p> })}
                {shown
                    .into_iter()
                    .map(|m| {
                        let pct = percent_of(&m);
                        let pmsg = prep_get(&m.id);
                        let status = if m.status == "failed" {
                            format!("Falló{}", m.error.as_ref().filter(|e| !e.is_empty()).map(|e| format!(" · {e}")).unwrap_or_default())
                        } else if m.status == "working" || m.status == "pending" {
                            let p = m.progress();
                            if p.is_empty() { status_text(&m.status).to_string() } else { p }
                        } else if m.extending() && !m.progress().is_empty() {
                            m.progress()
                        } else if pct < 100.0 {
                            pmsg.clone().unwrap_or_else(|| "Preparando…".into())
                        } else if let Some(p) = pmsg.filter(|p| !p.starts_with('✓')) {
                            p
                        } else {
                            String::new()
                        };
                        let resumen = m.plan.as_ref().map(plan::summary).unwrap_or_default();
                        let title_attr = if resumen.is_empty() { m.title.clone() } else { format!("{}\nAnalizado: {resumen}", m.title) };
                        let con_pct = m.status != "failed" && m.status != "pending" && pct < 100.0;
                        let id = StoredValue::new(m.id.clone());
                        let es_activo = open_id.get_untracked().as_deref() == Some(m.id.as_str());
                        let title2 = m.title.clone();
                        let fallo = m.status == "failed";
                        view! {
                            <div class=format!("sheet-item video-item {} status-{}", if es_activo { "active" } else { "" }, m.status)>
                                <button class="sheet-item-main" on:click=move |_| v.open_item(&id.get_value()) disabled=m.status != "ready" title=title_attr>
                                    <strong>{m.title.clone()}</strong>
                                    {(!status.is_empty()).then(|| view! {
                                        <span class="muted video-item-status">
                                            {con_pct.then(|| view! { <b class="video-pct">{format!("{pct} %")}</b> })}
                                            <span class="video-item-msg">{reemplazar(&status, r"[\s…·:]*\d+\s*%\s*$", "")}</span>
                                        </span>
                                    })}
                                </button>
                                {con_pct.then(|| view! { <span class="video-item-bar" style=format!("width: {pct}%") aria-hidden="true"></span> })}
                                {move || if confirm_del.get().as_deref() == Some(id.get_value().as_str()) {
                                    view! {
                                        <div class="video-item-confirm" role="group" aria-label="Confirmar">
                                            <span>"¿Quitar?"</span>
                                            <button class="btn small danger" on:click=move |_| {
                                                confirm_del.set(None);
                                                analisis::save_prepared(&id.get_value(), None);
                                                sin_esperar(js::call(&bridge.get_value(), "remove", &[id.get_value().into()]));
                                            }>"Sí"</button>
                                            <button class="btn ghost small" on:click=move |_| confirm_del.set(None)>"No"</button>
                                        </div>
                                    }.into_any()
                                } else {
                                    let t1 = title2.clone();
                                    let t2 = title2.clone();
                                    view! {
                                        <div class="video-item-actions">
                                            {fallo.then(|| view! { <button class="btn small" on:click=move |_| sin_esperar(js::call(&bridge.get_value(), "retry", &[id.get_value().into()]))>"Reintentar"</button> })}
                                            <button class="icon-btn" on:click=move |_| sin_esperar(js::call(&bridge.get_value(), "reveal", &[id.get_value().into()])) title="Abrir la carpeta con las pistas" aria-label=format!("Carpeta de {t1}")>
                                                <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path></svg>
                                            </button>
                                            <button class="icon-btn" on:click=move |_| confirm_del.set(Some(id.get_value())) title="Quitar este vídeo" aria-label=format!("Quitar {t2}")>
                                                <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M5 7h14M10 11v6M14 11v6M7 7l1 12h8l1-12M9 7V4h6v3"></path></svg>
                                            </button>
                                        </div>
                                    }.into_any()
                                }}
                            </div>
                        }
                    })
                    .collect_view()}
            </div>
        }
    };

    let biblioteca = move || {
        view! {
            <h2>"Vídeos y canciones"</h2>
            <p class="hint">"Pega un enlace o elige un archivo: se separan los instrumentos y salen acordes, letra y karaoke. Usa solo vídeos que tengas derecho a descargar."</p>
            <div class="row">
                <input type="text" placeholder="Pega un enlace: https://www.youtube.com/watch?v=…" prop:value=move || url.get() style="flex: 1 1 320px"
                    on:input=move |e| {
                        let t = event_target_value(&e);
                        let lleno = !t.trim().is_empty();
                        url.set(t);
                        if lleno {
                            files.set(vec![]);
                        }
                    }
                    on:keydown=move |e| {
                        if e.key() == "Enter" && can_analyze.get_untracked() {
                            analyze_new();
                        }
                    } />
                <button class="btn ghost paste-btn" on:click=move |_| paste_link() title="Pegar el enlace que copiaste">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="3" width="8" height="4" rx="1"></rect><path d="M8 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"></path></svg>
                    "Pegar enlace"
                </button>
                {if can_pick_files {
                    view! { <button class="btn ghost" on:click=move |_| pick_files()>"＋ Archivo de mi PC…"</button> }.into_any()
                } else {
                    view! { <button class="btn ghost" on:click=move |_| sin_esperar(js::call(&bridge.get_value(), "addFile", &[]))>"＋ Archivo de mi PC…"</button> }.into_any()
                }}
            </div>
            {move || (!files.with(Vec::is_empty)).then(|| view! {
                <div class="ana-files">
                    {files.get().into_iter().map(|f| {
                        let nombre = f.rsplit(['\\', '/']).next().unwrap_or("").to_string();
                        view! { <span class="ana-file">{nombre}</span> }
                    }).collect_view()}
                    <button class="btn ghost small" on:click=move |_| files.set(vec![]) aria-label="Quitar los archivos elegidos">"×"</button>
                </div>
            })}
            <Show when=move || has_source.get()>
                <div class="card ana-card">
                    <h3>"¿Qué quieres analizar?"</h3>
                    <p class="muted" style="margin: 0px 0px 8px; font-size: 13px">"Elige solo lo que vayas a usar: cuanto menos, antes está. Después puedes añadir más desde el vídeo."</p>
                    <AnalysisOptions value=plan_sig done=Signal::derive(|| None) />
                    <div class="row" style="margin-top: 10px">
                        <button class="btn" on:click=move |_| analyze_new() disabled=move || !can_analyze.get()>
                            {move || { let n = files.with(Vec::len); if n > 1 { format!("Analizar {n} archivos") } else { "Analizar".into() } }}
                        </button>
                        {move || (!plan_sig.with(|p| p.as_ref().is_some_and(plan::has_any))).then(|| view! { <span class="muted">"Elige al menos una opción."</span> })}
                        <div class="spacer"></div>
                        <button class="btn ghost small" on:click=move |_| {
                            url.set(String::new());
                            files.set(vec![]);
                            plan_sig.set(Some(plan::empty()));
                        }>"Cancelar"</button>
                    </div>
                </div>
            </Show>
            {move || error.get().map(|e| view! { <p class="notice-warn">{e}</p> })}

            {move || {
                let hay_trabajo = processing_paused.get()
                    || items.with(|l| l.iter().any(|m| m.status == "pending" || m.status == "working"))
                    || prep.with(|p| p.iter().any(|(_, m)| !m.starts_with('✓') && !m.contains("No se pud")));
                (b("setPaused") && hay_trabajo).then(|| {
                    let pausado = processing_paused.get();
                    let texto = if pausado {
                        "⏸ Procesado en pausa: las canciones pendientes esperan y la que iba a medias sigue donde se quedó al reanudar.".to_string()
                    } else {
                        let n = items.with(|l| l.iter().filter(|m| m.status == "pending" || m.status == "working" || m.extending()).count());
                        if n > 0 {
                            format!("Procesando {}. Si el karaoke va lento, pausa el procesado.", if n == 1 { "1 vídeo".to_string() } else { format!("{n} vídeos") })
                        } else {
                            "Preparando acordes y partituras. Si el karaoke va lento, pausa el procesado.".into()
                        }
                    };
                    view! {
                        <div class=format!("processing-bar {}", if pausado { "paused" } else { "" })>
                            <span>{texto}</span>
                            <button class=if pausado { "btn" } else { "btn ghost" } on:click=move |_| toggle_paused()>
                                {if pausado { "▶ Reanudar procesado" } else { "⏸ Pausar procesado" }}
                            </button>
                        </div>
                    }
                })
            }}
            {barra}
            {lista}
        }
    };

    let cabecera = move || {
        let o = open.get();
        let ready = o.as_ref().is_some_and(|o| o.status == "ready");
        let failed = o.as_ref().is_some_and(|o| o.status == "failed");
        view! {
            <div class="explore-nav video-head" node_ref=head_ref>
                <div class="video-head-row">
                    {move || if from_works.get() {
                        view! { <button class="btn ghost small" on:click=move |_| { v.back_to_list(); from_works.set(false); ctx.ir("works"); } title="Volver a tus obras">"← Obras"</button> }.into_any()
                    } else {
                        view! { <button class="btn ghost small" on:click=move |_| v.back_to_list() title="Volver a la lista (Esc)">"← Mis vídeos"</button> }.into_any()
                    }}
                    <span class="explore-nav-title" title=move || open.with(|o| o.as_ref().map(|o| o.title.clone()).unwrap_or_default())>{move || open.with(|o| o.as_ref().map(|o| o.title.clone()).unwrap_or_default())}</span>
                    {move || {
                        let s = semis.get();
                        analysis.with(|a| a.as_ref().and_then(|a| a.key)).filter(|_| ready).map(|k| view! {
                            <span class="video-badge" title=if s != 0 { format!("Original: {}", key_to_string(&k)) } else { "Tonalidad".into() }>
                                <strong>{key_to_string(&shift_key(&k, s))}</strong>
                            </span>
                        })
                    }}
                    {move || analysis.with(|a| a.as_ref().and_then(|a| a.bpm)).filter(|b| ready && *b != 0.0).map(|b| view! { <span class="video-badge"><strong>{b.to_string()}</strong>" BPM"</span> })}
                    {o.as_ref().filter(|o| o.status != "ready").map(|o| {
                        let t = if o.status == "failed" { format!("No se pudo: {}", o.error.clone().unwrap_or_default()) } else { format!("{} % · {}", percent_of(o), if o.progress().is_empty() { "Procesando…".into() } else { o.progress() }) };
                        view! { <span class="muted">{t}</span> }
                    })}
                    {failed.then(|| {
                        let id = o.as_ref().map(|o| o.id.clone()).unwrap_or_default();
                        view! { <button class="btn ghost small" on:click=move |_| sin_esperar(js::call(&bridge.get_value(), "retry", &[id.as_str().into()]))>"Reintentar"</button> }
                    })}
                </div>
                {ready.then(|| view! {
                    <div class="video-head-row">
                        <div class="video-tabs" role="tablist" aria-label="Apartados del vídeo">
                            {move || {
                                let mi = my_inst.get();
                                let orden: [&str; 4] = if mi == "voice" { ["sing", "lyrics", "scores", "stems"] } else { ["scores", "chords", "lyrics", "stems"] };
                                orden.into_iter().map(|id| {
                                    let t = VIDEO_TABS.iter().find(|x| x.0 == id).copied().unwrap_or(VIDEO_TABS[0]);
                                    let label = if t.0 == "scores" { if mi == "voice" { "Melodía".to_string() } else { inst_label(&mi).to_string() } } else { t.1.to_string() };
                                    view! {
                                        <button role="tab" aria-selected=move || if vtab.get() == id { "true" } else { "false" } class=move || format!("video-tab {}", if vtab.get() == id { "active" } else { "" }) on:click=move |_| v.set_vtab(id) title=t.2>{label}</button>
                                    }
                                }).collect_view()
                            }}
                        </div>
                        <div class="spacer"></div>
                        {move || added_to_explore.get().then(|| view! {
                            <button class="btn ghost small" on:click=move |_| { if let Some(id) = open_id.get_untracked() { ctx.abrir_explorar(json!(format!("video-{id}")), json!("videos")); } } title="La misma canción en Explorar, con su letra, sus partituras y la canción original">"Abrir en Explorar"</button>
                        })}
                        {move || (b("extendPlan") && open_plan.with(Option::is_some)).then(|| view! {
                            <button class=move || format!("btn small {}", if more_plan.with(Option::is_some) { "" } else { "ghost" }) on:click=move |_| more_plan.set(if more_plan.with_untracked(Option::is_some) { None } else { open_plan.get_untracked() }) title="Letra, karaoke o partituras que no pediste al añadir el vídeo">"＋ Analizar más"</button>
                        })}
                    </div>
                })}
            </div>
        }
    };

    let ask_more_cb = move |p: Plan| Callback::new(move |_| leptos::task::spawn_local(v.ask_more(p.clone())));

    let trabajo = move || {
        view! {
            <div class="card video-work">
                {move || {
                    let o = open.get();
                    let extra = o.as_ref().filter(|o| o.extending() && !o.progress().is_empty()).map(|o| o.progress());
                    let txt = loading.get().or_else(|| working.get()).or_else(|| analysis_progress.get().map(|p| format!("Analizando acordes y tempo… {} %", js_sys::Math::round(p * 100.0)))).or(extra);
                    txt.map(|t| view! { <div class="video-status-line muted">{t}</div> })
                }}
                {move || more_plan.with(Option::is_some).then(|| {
                    let done = Signal::derive(move || open_plan.get());
                    let puede = move || {
                        let a = open_plan.get().unwrap_or_default();
                        more_plan.with(|m| m.as_ref().is_some_and(|m| plan::adds(&a, m)))
                    };
                    view! {
                        <div class="card ana-card">
                            <h3>"Analizar más cosas de este vídeo"</h3>
                            <AnalysisOptions value=more_plan done=done />
                            <div class="row" style="margin-top: 10px">
                                <button class="btn" disabled=move || !puede() on:click=move |_| { if let Some(p) = more_plan.get_untracked() { leptos::task::spawn_local(v.ask_more(p)); } }>"Analizar lo elegido"</button>
                                {move || (!puede()).then(|| view! { <span class="muted">"Marca algo que aún no esté analizado."</span> })}
                                <div class="spacer"></div>
                                <button class="btn ghost small" on:click=move |_| more_plan.set(None)>"Cerrar"</button>
                            </div>
                        </div>
                    }
                })}
                {move || error.get().map(|e| view! { <p class="notice-warn">{e}</p> })}

                <div class=move || {
                    let vw = view_m.get();
                    format!("video-stage-wrap view-{vw} {} {}", if vw != "sing" && !side_open.get() { "side-closed" } else { "" }, if show_stage.get() { "" } else { "stage-hidden" })
                }>
                    {move || video_url.get().map(|u| view! {
                        <video node_ref=video_ref src=u prop:muted=true playsinline="" class=move || format!("video-el {}", if view_m.get() == "sing" || !show_stage.get() { "video-hidden" } else { "" })></video>
                    })}
                    {move || (show_stage.get() && view_m.get() != "sing" && !side_open.get()).then(|| {
                        let vw = view_m.get();
                        view! {
                            <button class="video-side-reopen" on:click=move |_| toggle_side() title=if vw == "none" { "Mostrar los acordes" } else { "Mostrar la letra" }>
                                {svg_flecha("m15 6-6 6 6 6")}
                                <span>{if vw == "none" { "Acordes" } else { "Letra" }}</span>
                            </button>
                        }
                    })}
                    <Show when=move || vtab.get() == "chords" && side_open.get()>
                        <div class="video-now">
                            <div class="video-side-head">
                                <span class="listen-eyebrow">"Suena"</span>
                                <div class="seg seg-small video-diagram-kind" role="group" aria-label="Diagramas para">
                                    {CHORD_PLAYING.into_iter().map(|(k, l)| view! {
                                        <button class=move || if chord_view.get() == k { "active" } else { "" } on:click=move |_| chord_view.set(k.into())>{l}</button>
                                    }).collect_view()}
                                    <button class=move || if chord_view.get() == "bassGuide" { "active" } else { "" } on:click=move |_| chord_view.set("bassGuide".into()) title="Raíz, quinta y octava de cada acorde en el bajo: lo que toca un bajista para acompañar">"Bajo"</button>
                                </div>
                                <button class="icon-btn" on:click=move |_| toggle_side() title="Plegar este panel" aria-label="Plegar el panel de acordes">
                                    {svg_flecha("m9 6 6 6-6 6")}
                                </button>
                            </div>
                            <span class="listen-chord">{move || current.get().map(|c| shape_of(&c.symbol)).unwrap_or_else(|| "—".into())}</span>
                            {move || {
                                let c = capo.get();
                                current.get().filter(|_| c > 0.0).map(|cur| view! { <span class="muted video-line">{format!("Forma con cejilla en el {c} · suena {}", cur.symbol)}</span> })
                            }}
                            <span class="video-next">
                                {move || match next_seg.get() {
                                    Some(n) => view! { "Luego "<strong>{shape_of(&n.symbol)}</strong>{format!(" en {:.1} s", (n.start - position.get()).max(0.0))} }.into_any(),
                                    None => " ".into_any(),
                                }}
                            </span>
                            <div class="video-diagram">
                                {move || {
                                    let cur = current.get()?;
                                    let chord = parse_chord_symbol(&shape_of(&cur.symbol))?;
                                    Some(if chord_view.get() == "bassGuide" {
                                        let nx = next_seg.get().and_then(|n| parse_chord_symbol(&shape_of(&n.symbol)));
                                        view! { <BassGuide chord=chord next=nx /> }.into_any()
                                    } else {
                                        acorde_en(&chord, &kind.get(), true)
                                    })
                                }}
                            </div>
                            <span class="muted video-line">{move || vocal_note.get().map(|m| format!("Voz: {}", note_to_string(&from_midi(m as i32, false)))).unwrap_or_else(|| " ".into())}</span>
                        </div>
                    </Show>
                    <Show when=move || view_m.get() == "lyrics" && side_open.get()>
                        <div class="video-side">
                            <div class="video-side-head">
                                <span class="listen-eyebrow">"Letra y acordes"</span>
                                <button class="icon-btn" on:click=move |_| toggle_side() title="Plegar este panel" aria-label="Plegar el panel de la letra">
                                    {svg_flecha("m9 6 6 6-6 6")}
                                </button>
                            </div>
                            {move || if lyrics_wanted.get() || hay_letra.get() {
                                view! { <Hueco piezas=piezas metodo="letra" props=Box::new(props_letra) /> }.into_any()
                            } else {
                                let ask = b("extendPlan").then(|| ask_more_cb(Plan { lyrics: true, ..plan::empty() }));
                                view! { <NotAsked what="la letra" on_ask=ask /> }.into_any()
                            }}
                        </div>
                    </Show>
                    <Show when=move || view_m.get() == "sing">
                        <div class="video-sing">
                            {move || {
                                let pedido = open_plan.with(|p| p.as_ref().is_none_or(|p| plan::needs_notes(p, "vocals")));
                                let (con_notas, st) = notas.with(|n| (n.get("vocals").is_some_and(EstadoNotas::tiene_notas), n.status("vocals")));
                                if !pedido && !con_notas {
                                    let ask = b("extendPlan").then(|| ask_more_cb(Plan { karaoke: true, ..plan::empty() }));
                                    view! { <NotAsked what="el karaoke" on_ask=ask /> }.into_any()
                                } else if con_notas {
                                    view! { <Hueco piezas=piezas metodo="cantar" props=Box::new(props_cantar) /> }.into_any()
                                } else {
                                    let t = match st {
                                        Some("working") => "La red está escuchando la voz para preparar la práctica…",
                                        Some("none") => "Este vídeo no tiene una voz clara para cantar encima.",
                                        _ => "Preparando la melodía de la voz…",
                                    };
                                    view! { <p class="muted">{t}</p> }.into_any()
                                }
                            }}
                        </div>
                    </Show>
                </div>

                <div class="video-transport-dock">
                    <div class="video-transport">
                        <button class="video-play-btn" on:click=move |_| leptos::task::spawn_local(v.toggle_play()) disabled=move || !player_ready.get()
                            aria-label=move || if playing.get() { "Pausa" } else { "Reproducir" } title=move || if playing.get() { "Pausa" } else { "Reproducir" }>
                            {move || if playing.get() {
                                view! { <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M7 5h3.5v14H7zm6.5 0H17v14h-3.5z"></path></svg> }.into_any()
                            } else {
                                view! { <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"></path></svg> }.into_any()
                            }}
                        </button>
                        <span class="video-time">{move || fmt(position.get())}</span>
                        <input class="video-seek" type="range" min="0" max=move || { let d = duration.get(); if d != 0.0 { d.to_string() } else { "1".into() } } step="0.1"
                            prop:value=move || position.get().to_string() on:input=move |e| v.seek(event_target_value(&e).parse().unwrap_or(0.0)) aria-label="Posición" />
                        <span class="video-time muted">{move || fmt(duration.get())}</span>
                        <span class="video-vol" title=move || format!("Volumen: {} %", js_sys::Math::round(volume.get() * 100.0))>
                            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M4 9h4l5-4v14l-5-4H4z"></path></svg>
                            <input type="range" min="0" max="1" step="0.01" prop:value=move || volume.get().to_string()
                                on:input=move |e| { let _ = js::call(&js::islas(), "setMasterVolume", &[event_target_value(&e).parse::<f64>().unwrap_or(0.0).into()]); } aria-label="Volumen general" />
                        </span>
                        <span class="video-pitch" title="Tono: sube o baja toda la canción sin cambiar la velocidad (los acordes cambian con ella)">
                            <button class="mini" on:click=move |_| leptos::task::spawn_local(v.set_semis(semis.get_untracked() - 1)) disabled=move || pitch_busy.get() || semis.get() <= -7 aria-label="Bajar medio tono">"−"</button>
                            <span class="video-pitch-val">{move || {
                                let s = semis.get();
                                if pitch_busy.get() { "Cambiando…".to_string() } else if s == 0 { "Tono original".into() } else { format!("Tono {}{}", if s > 0 { "+" } else { "−" }, s.abs()) }
                            }}</span>
                            <button class="mini" on:click=move |_| leptos::task::spawn_local(v.set_semis(semis.get_untracked() + 1))
                                disabled=move || { pitch_busy.get() || semis.get() >= 7 || rate.get() / 2f64.powf((semis.get() + 1) as f64 / 12.0) < 0.5 } aria-label="Subir medio tono">"+"</button>
                            {move || (semis.get() != 0 && !pitch_busy.get()).then(|| view! { <button class="mini" on:click=move |_| leptos::task::spawn_local(v.set_semis(0)) title="Volver al tono original">"↺"</button> })}
                        </span>
                        <select class="video-mini-select" prop:value=move || rate.get().to_string() on:change=move |e| v.set_rate(event_target_value(&e).parse().unwrap_or(1.0)) aria-label="Velocidad" title="Velocidad (el tono no cambia)">
                            {RATES.into_iter().map(|r| view! {
                                <option value=r.to_string() disabled=move || { r / 2f64.powf(semis.get() as f64 / 12.0) < 0.5 }>{if r == 1.0 { "Velocidad normal".to_string() } else { format!("{} %", js_sys::Math::round(r * 100.0)) }}</option>
                            }).collect_view()}
                        </select>
                        <select class="video-mini-select" prop:value=move || if bucle.with(Option::is_some) { "on" } else { "" } on:change=move |e| {
                            let x = event_target_value(&e);
                            if x.is_empty() { v.set_loop(None) } else if x != "on" { v.loop_bars(x.parse().unwrap_or(1)) }
                        } disabled=move || analysis.with(|a| a.as_ref().is_none_or(|a| a.bars.is_empty())) aria-label="Repetir un tramo" title="Repetir desde el compás que suena ahora">
                            <option value="">"Sin repetir"</option>
                            {move || bucle.get().map(|l| view! { <option value="on">{format!("Repitiendo: {}", l.2)}</option> })}
                            {[1usize, 2, 4, 8].into_iter().map(|n| view! { <option value=n.to_string()>{format!("Repetir {n} {}", if n > 1 { "compases" } else { "compás" })}</option> }).collect_view()}
                        </select>
                    </div>
                    <Show when=move || analysis.with(Option::is_some) && chord_line.with(|l| !l.is_empty())>
                        <div class="video-timeline video-timeline-dock" node_ref=timeline_ref title="Clic en un acorde para ir a ese momento">
                            <div style=move || format!("position: relative; width: {}px; height: 40px", duration.get().max(1.0) * PX_PER_SECOND)>
                                {move || chord_line.get().into_iter().map(|s| {
                                    let start = s.start;
                                    let titulo = format!("{} · {}", s.symbol, fmt(s.start));
                                    view! {
                                        <button class=move || format!("video-seg {}", if current.with(|c| c.as_ref().is_some_and(|c| c.start == start)) { "active" } else { "" })
                                            style=format!("left: {}px; width: {}px", s.start * PX_PER_SECOND, ((s.end - s.start) * PX_PER_SECOND - 2.0).max(18.0))
                                            on:click=move |_| v.seek(start) title=titulo>
                                            {move || shape_of(&s.symbol)}
                                        </button>
                                    }
                                }).collect_view()}
                                <i node_ref=playhead_ref class="video-playhead" style="left: 0px"></i>
                            </div>
                        </div>
                    </Show>
                </div>

                <Show when=move || view_m.get() != "sing">
                    {move || {
                        let hq_v = hq.get();
                        let disponible = hq_v.as_ref().and_then(|h| h.get("available")).and_then(Value::as_bool).unwrap_or(false);
                        let con_pistas = open.with(|o| o.as_ref().is_some_and(|o| o.stems.iter().any(|st| (st == "bass" || st == "guitar") && open_plan.with(|p| p.as_ref().is_none_or(|p| plan::needs_notes(p, st))))));
                        (vtab.get() == "scores" && disponible && con_pistas).then(|| {
                            let estado = hq_v.as_ref().and_then(|h| h.get("state")).and_then(Value::as_str).unwrap_or("none").to_string();
                            view! {
                                <div class="hq-bar">
                                    {match estado.as_str() {
                                        "done" => view! { <span>"Bajo y guitarra en "<b>"alta calidad"</b>" (MuScriptor)."</span> }.into_any(),
                                        "working" => view! { <span>"Sacando bajo y guitarra en alta calidad… puede tardar de 15 a 45 min; sigue usando la app."</span> }.into_any(),
                                        _ => view! {
                                            <span>"¿El bajo o la guitarra fallan? Hay una red más precisa pero lenta (15-45 min)."</span>
                                            <button class="btn small" on:click=move |_| ask_hq()>"Alta calidad"</button>
                                        }.into_any(),
                                    }}
                                </div>
                            }
                        })
                    }}
                    <Show when=move || vtab.get() == "scores">
                        {move || if analysis.with(|a| a.as_ref().is_some_and(|a| !a.bars.is_empty())) && open.with(Option::is_some) {
                            view! { <Hueco piezas=piezas metodo="instrumentos" props=Box::new(props_instrumentos) /> }.into_any()
                        } else {
                            let t = match analysis_progress.get() {
                                Some(p) => format!("Analizando la canción… {} %", js_sys::Math::round(p * 100.0)),
                                None => "Preparando las partituras de cada instrumento…".into(),
                            };
                            view! { <p class="muted tab-empty">{t}</p> }.into_any()
                        }}
                    </Show>
                    <Show when=move || vtab.get() == "chords">
                        {move || if analysis.with(Option::is_some) {
                            // Al cambiar de vídeo, la progresión empieza de nuevo (key={openId}).
                            open_id.track();
                            let a = analysis.get_untracked().unwrap_or_default();
                            let resumen = format!(
                                "Toda la progresión: {}{}",
                                a.progression.iter().take(14).map(chord_symbol).collect::<Vec<_>>().join(" – "),
                                if a.progression.len() > 14 { "…" } else { "" }
                            );
                            let prog32: Vec<Chord> = a.progression.iter().take(32).cloned().collect();
                            let vacia = a.progression.is_empty();
                            view! {
                                <div>
                                    <PlayableProgression
                                        segments=Signal::derive(move || analysis.with(|a| a.as_ref().map(|a| a.segments.clone()).unwrap_or_default()))
                                        bars=Signal::derive(move || analysis.with(|a| a.as_ref().map(|a| a.bars.clone()).unwrap_or_default()))
                                        bpm=Signal::derive(move || analysis.with(|a| a.as_ref().and_then(|a| a.bpm)))
                                        position=position kind=kind
                                        on_seek=Callback::new(move |t| v.seek(t))
                                        on_send=Callback::new(move |(c, n): (Vec<Chord>, String)| v.send_progression(&c, &n))
                                        on_open_explore=Signal::derive(move || added_to_explore.get().then(|| Callback::new(move |_| {
                                            if let Some(id) = open_id.get_untracked() {
                                                ctx.abrir_explorar(json!(format!("video-{id}")), json!("videos"));
                                            }
                                        })))
                                        simple=simple_chords use_capo=use_capo />
                                    <div class="row" style="margin-top: 10px">
                                        <span class="muted" style="font-size: 13px">{resumen}</span>
                                        <div class="spacer"></div>
                                        <button class="btn small" on:click=move |_| v.send_progression(&prog32, "") disabled=vacia>"Tocar estos acordes en Progresiones"</button>
                                    </div>
                                </div>
                            }.into_any()
                        } else {
                            let t = match analysis_progress.get() {
                                Some(p) => format!("Analizando acordes y tempo… {} %", js_sys::Math::round(p * 100.0)),
                                None => "Preparando la progresión…".into(),
                            };
                            view! { <p class="muted tab-empty">{t}</p> }.into_any()
                        }}
                    </Show>
                    <Show when=move || vtab.get() == "stems">
                        <section class="section-card open flat">
                            <div class="section-card-body">
                                <div class="video-stems">
                                    {move || open.get().map(|o| o.stems).unwrap_or_default().into_iter().map(|s| {
                                        let s = StoredValue::new(s);
                                        let nivel = move || levels.with(|l| l.iter().find(|(k, _)| *k == s.get_value()).map(|x| x.1)).unwrap_or(Nivel { volume: 1.0, mute: false, solo: false });
                                        let lab = stem_label(&s.get_value());
                                        let cambiar = move |f: Box<dyn Fn(&mut Nivel)>| levels.update(|l| {
                                            if let Some((_, n)) = l.iter_mut().find(|(k, _)| *k == s.get_value()) {
                                                f(n)
                                            }
                                        });
                                        view! {
                                            <div class=move || { let n = nivel(); format!("video-stem {} {}", if n.mute { "muted-stem" } else { "" }, if n.solo { "solo-stem" } else { "" }) }>
                                                <strong>{lab}</strong>
                                                <input type="range" min="0" max="1.5" step="0.05" prop:value=move || nivel().volume.to_string() aria-label=format!("Volumen de {lab}")
                                                    on:input=move |e| { let x: f64 = event_target_value(&e).parse().unwrap_or(0.0); cambiar(Box::new(move |n| n.volume = x)) } />
                                                <button class=move || format!("btn small {}", if nivel().mute { "" } else { "ghost" }) title="Silenciar esta pista" on:click=move |_| cambiar(Box::new(|n| n.mute = !n.mute))>"M"</button>
                                                <button class=move || format!("btn small {}", if nivel().solo { "" } else { "ghost" }) title="Solo esta pista" on:click=move |_| cambiar(Box::new(|n| n.solo = !n.solo))>"S"</button>
                                            </div>
                                        }
                                    }).collect_view()}
                                </div>
                                <p class="muted" style="font-size: 12px; margin: 6px 0px 0px">"M silencia una pista (por ejemplo, quita la guitarra para tocarla tú); S deja solo esa."</p>
                            </div>
                        </section>
                    </Show>
                </Show>
            </div>
        }
    };

    view! {
        <div class="panel video-panel">
            <Show when=move || open_id.with(Option::is_none)>{biblioteca}</Show>
            <Show when=move || open_id.with(Option::is_some)>{cabecera}</Show>
            <Show when=move || open.with(|o| o.as_ref().is_some_and(|o| o.status == "ready"))>{trabajo}</Show>
        </div>
    }
    .into_any()
}
