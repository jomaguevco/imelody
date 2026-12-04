//! El análisis de cada vídeo y lo que se guarda de él (la parte de VideoPanel.tsx fuera del componente): cachés en
//! memoria de los últimos vídeos abiertos, notas de cada pista (red neuronal, por el puente de escritorio), el
//! análisis de acordes/tempo/compases (en el hilo aparte de mediaAnalysis.worker, por `imelodyIslands.videos`), los
//! vídeos ya preparados (`imelody.video.prepared`) y la canción del vídeo en Explorar (userSongs.ts).
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;

use imelody_core::analysis::song_chords::AudioBar;
use imelody_core::songs::songbook::{timed_bars, ChordTime};
use imelody_core::songs::structure::playable_song;
use imelody_core::theory::chord::Chord;
use imelody_core::theory::key::{Key, Mode};
use imelody_core::theory::note::note_to_ascii;
use js_sys::{Array, Promise};
use serde::Deserialize;
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::JsFuture;
use web_sys::AudioBuffer;

use super::partes::Segmento;
use super::plan::{needs_notes, Plan};
use super::reproductor::mono_mix;
use crate::js;

/// Sube cuando mejora el análisis de vídeos (userSongs.ts).
pub const VIDEO_ANALYSIS_VERSION: u32 = 10;
const PREPARED_KEY: &str = "imelody.video.prepared";
const USER_SONGS_KEY: &str = "imelody.songbook.user";
const USER_SONGS_EVENT: &str = "imelody-user-songs";
/// Solo se guardan en memoria los últimos vídeos abiertos; lo demás se vuelve a leer del disco.
const CACHE_KEEP: usize = 3;

/// `window.imelodyDesktop.media` (undefined fuera de la app de escritorio).
pub fn media() -> JsValue {
    js::get(&js::get(&js::window(), "imelodyDesktop"), "media")
}

pub fn tiene(bridge: &JsValue, metodo: &str) -> bool {
    js::get(bridge, metodo).is_function()
}

/* ---------------- Notas de cada pista ---------------- */

#[derive(Clone)]
pub struct EstadoNotas {
    /// "working" | "done" | "none".
    pub status: &'static str,
    pub notes: JsValue,
    pub lead: JsValue,
    pub layers: JsValue,
}

impl EstadoNotas {
    pub fn solo(status: &'static str) -> Self {
        EstadoNotas { status, notes: JsValue::UNDEFINED, lead: JsValue::UNDEFINED, layers: JsValue::UNDEFINED }
    }
    /// `res?.notes.length ? { done, notes, lead, layers } : { none }`.
    pub fn de(res: &JsValue, con_capas: bool) -> Self {
        let notes = js::get(res, "notes");
        if notes.dyn_ref::<Array>().is_some_and(|a| a.length() > 0) {
            let (lead, layers) = if con_capas { (js::get(res, "lead"), js::get(res, "layers")) } else { (JsValue::UNDEFINED, JsValue::UNDEFINED) };
            EstadoNotas { status: "done", notes, lead, layers }
        } else {
            EstadoNotas::solo("none")
        }
    }
    pub fn tiene_notas(&self) -> bool {
        self.notes.dyn_ref::<Array>().is_some_and(|a| a.length() > 0)
    }
}

/// Las notas de un vídeo, por pista, en el orden en que se pusieron (como un objeto de JS).
#[derive(Clone, Default)]
pub struct Notas(pub Vec<(String, EstadoNotas)>);

impl Notas {
    pub fn get(&self, stem: &str) -> Option<&EstadoNotas> {
        self.0.iter().find(|(s, _)| s == stem).map(|(_, e)| e)
    }
    pub fn status(&self, stem: &str) -> Option<&'static str> {
        self.get(stem).map(|e| e.status)
    }
    pub fn set(&mut self, stem: &str, e: EstadoNotas) {
        match self.0.iter_mut().find(|(s, _)| s == stem) {
            Some(x) => x.1 = e,
            None => self.0.push((stem.to_string(), e)),
        }
    }
    pub fn remove(&mut self, stem: &str) {
        self.0.retain(|(s, _)| s != stem);
    }
    /// El objeto StemNotes de VideoInstruments.
    pub fn to_js(&self) -> JsValue {
        let o = js_sys::Object::new();
        for (s, e) in &self.0 {
            let mut pares = vec![("status", JsValue::from_str(e.status))];
            for (k, v) in [("notes", &e.notes), ("lead", &e.lead), ("layers", &e.layers)] {
                if !v.is_undefined() {
                    pares.push((k, v.clone()));
                }
            }
            let _ = js_sys::Reflect::set(&o, &s.as_str().into(), &js::obj(&pares));
        }
        o.into()
    }
}

thread_local! {
    static ANALISIS: RefCell<HashMap<String, JsValue>> = RefCell::new(HashMap::new());
    /// Notas de guitarra, bajo, piano… ya transcritas, por vídeo (sobreviven a cambiar de vídeo).
    static NOTAS: RefCell<HashMap<String, Notas>> = RefCell::new(HashMap::new());
    static RECIENTES: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
    /// Transcripciones en marcha: si se pide otra vez la misma, se espera esa.
    static NOTAS_EN_VUELO: RefCell<HashMap<String, Promise>> = RefCell::new(HashMap::new());
    /// Análisis en marcha por vídeo, con quien quiere saber su avance.
    static EN_VUELO: RefCell<HashMap<String, (Promise, Rc<RefCell<Vec<Rc<dyn Fn(f64)>>>>)>> = RefCell::new(HashMap::new());
    /// Pausa del procesado de canciones: lo que se prepara detrás espera aquí.
    static PAUSADO: Cell<bool> = const { Cell::new(false) };
    static ESPERAN: RefCell<Vec<js_sys::Function>> = const { RefCell::new(Vec::new()) };
}

pub fn notas_de(id: &str) -> Notas {
    NOTAS.with(|n| n.borrow().get(id).cloned().unwrap_or_default())
}
pub fn guardar_notas(id: &str, n: &Notas) {
    NOTAS.with(|m| m.borrow_mut().insert(id.to_string(), n.clone()));
}
pub fn analisis_en_cache(id: &str) -> Option<JsValue> {
    ANALISIS.with(|a| a.borrow().get(id).cloned())
}

pub fn keep_in_memory(id: &str) {
    RECIENTES.with(|r| {
        let mut r = r.borrow_mut();
        r.retain(|x| x != id);
        r.insert(0, id.to_string());
        r.truncate(CACHE_KEEP);
        let r = r.clone();
        ANALISIS.with(|a| a.borrow_mut().retain(|k, _| r.contains(k)));
        NOTAS.with(|a| a.borrow_mut().retain(|k, _| r.contains(k)));
    });
}

pub fn forget_background(id: &str) {
    if RECIENTES.with(|r| r.borrow().iter().any(|x| x == id)) {
        return;
    }
    ANALISIS.with(|a| a.borrow_mut().remove(id));
    NOTAS.with(|a| a.borrow_mut().remove(id));
}

/// `bridge.stemNotes(id, stem, background)` una sola vez a la vez por pista; null si no se puede.
pub async fn fetch_stem_notes(id: &str, stem: &str, background: bool) -> JsValue {
    let key = format!("{id}|{stem}");
    let hay = NOTAS_EN_VUELO.with(|m| m.borrow().get(&key).cloned());
    let p = match hay {
        Some(p) => p,
        None => {
            let bridge = media();
            let (id, stem, k) = (id.to_string(), stem.to_string(), key.clone());
            let p = wasm_bindgen_futures::future_to_promise(async move {
                let r = if tiene(&bridge, "stemNotes") {
                    js::call_async(&bridge, "stemNotes", &[id.into(), stem.into(), background.into()]).await.unwrap_or(JsValue::NULL)
                } else {
                    JsValue::NULL
                };
                NOTAS_EN_VUELO.with(|m| m.borrow_mut().remove(&k));
                Ok(if r.is_undefined() { JsValue::NULL } else { r })
            });
            NOTAS_EN_VUELO.with(|m| m.borrow_mut().insert(key, p.clone()));
            p
        }
    };
    JsFuture::from(p).await.unwrap_or(JsValue::NULL)
}

/* ---------------- Pausa del procesado ---------------- */

pub fn set_paused_now(p: bool) {
    PAUSADO.with(|x| x.set(p));
    if !p {
        for r in ESPERAN.with(|e| std::mem::take(&mut *e.borrow_mut())) {
            let _ = r.call0(&JsValue::NULL);
        }
    }
}

pub async fn until_resumed(say: Option<&dyn Fn(&str)>) {
    if !PAUSADO.with(Cell::get) {
        return;
    }
    if let Some(s) = say {
        s("En pausa");
    }
    let p = Promise::new(&mut |resolve, _| ESPERAN.with(|e| e.borrow_mut().push(resolve)));
    let _ = JsFuture::from(p).await;
}

/* ---------------- Análisis ---------------- */

/// Lo que la vista usa del análisis (el resto se pasa tal cual a VideoInstruments).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Analisis {
    pub segments: Vec<Segmento>,
    pub bars: Vec<AudioBar>,
    pub progression: Vec<Chord>,
    pub key: Option<Key>,
    pub bpm: Option<f64>,
    pub beats_per_bar: Option<f64>,
    /// (momento, midi) de la melodía de la voz.
    pub melody: Vec<(f64, f64)>,
}

#[derive(Deserialize)]
struct Seg {
    start: f64,
    end: f64,
    symbol: String,
}
#[derive(Deserialize)]
struct Mel {
    time: f64,
    midi: f64,
}

fn campo<T: for<'de> Deserialize<'de>>(v: &JsValue, k: &str) -> Option<T> {
    let x = js::get(v, k);
    if x.is_undefined() || x.is_null() {
        return None;
    }
    serde_wasm_bindgen::from_value(x).ok()
}

pub fn leer(v: &JsValue) -> Analisis {
    Analisis {
        segments: campo::<Vec<Seg>>(v, "segments").unwrap_or_default().into_iter().map(|s| Segmento { start: s.start, end: s.end, symbol: s.symbol }).collect(),
        bars: campo(v, "bars").unwrap_or_default(),
        progression: campo(v, "progression").unwrap_or_default(),
        key: campo(v, "key"),
        bpm: campo::<f64>(v, "bpm").filter(|b| *b != 0.0),
        beats_per_bar: campo(v, "beatsPerBar"),
        melody: campo::<Vec<Mel>>(v, "melody").unwrap_or_default().into_iter().map(|m| (m.time, m.midi)).collect(),
    }
}

/// El análisis guardado en disco, si es de esta versión.
pub async fn saved_analysis(id: &str) -> Option<JsValue> {
    if let Some(a) = analisis_en_cache(id) {
        return Some(a);
    }
    let bridge = media();
    if !tiene(&bridge, "analysis") {
        return None;
    }
    let saved = js::call_async(&bridge, "analysis", &[id.into()]).await.ok()?;
    let version = js::get(&saved, "version").as_f64();
    let result = js::get(&saved, "result");
    if version == Some(VIDEO_ANALYSIS_VERSION as f64) && js::get(&result, "bars").is_truthy() {
        ANALISIS.with(|a| a.borrow_mut().insert(id.to_string(), result.clone()));
        return Some(result);
    }
    None
}

#[derive(Clone, Default)]
pub struct Hooks {
    pub on_progress: Option<Rc<dyn Fn(f64)>>,
    pub on_notes: Option<Rc<dyn Fn(&Notas)>>,
    pub on_working: Option<Rc<dyn Fn(Option<String>)>>,
    pub plan: Option<Plan>,
}

/// Cómo se descomprime cada pista: promesa de AudioBuffer (o undefined).
pub type Decode = Rc<dyn Fn(&str) -> Promise>;

/// Acordes, tempo y compases de un vídeo, en un hilo aparte, y guardado en disco para no repetirlo nunca. Primero
/// las notas de bajo, guitarra y piano (la red neuronal), que afinan los acordes.
pub async fn analyze_video(id: &str, stems: Vec<String>, decode: Decode, hooks: Hooks) -> Result<Option<JsValue>, JsValue> {
    let corriendo = EN_VUELO.with(|m| m.borrow().get(id).map(|(p, l)| (p.clone(), l.clone())));
    let p = match corriendo {
        Some((p, listeners)) => {
            if let Some(f) = hooks.on_progress.clone() {
                listeners.borrow_mut().push(f);
            }
            p
        }
        None => {
            let listeners: Rc<RefCell<Vec<Rc<dyn Fn(f64)>>>> = Rc::new(RefCell::new(hooks.on_progress.clone().into_iter().collect()));
            let (id2, l2) = (id.to_string(), listeners.clone());
            let p = wasm_bindgen_futures::future_to_promise(async move {
                let r = analizar(&id2, &stems, decode, &hooks, l2).await;
                EN_VUELO.with(|m| m.borrow_mut().remove(&id2));
                r.map(|o| o.unwrap_or(JsValue::NULL))
            });
            EN_VUELO.with(|m| m.borrow_mut().insert(id.to_string(), (p.clone(), listeners)));
            p
        }
    };
    let r = JsFuture::from(p).await?;
    Ok(if r.is_null() || r.is_undefined() { None } else { Some(r) })
}

async fn analizar(id: &str, stems: &[String], decode: Decode, hooks: &Hooks, listeners: Rc<RefCell<Vec<Rc<dyn Fn(f64)>>>>) -> Result<Option<JsValue>, JsValue> {
    let bridge = media();
    let working = |m: Option<String>| {
        if let Some(f) = &hooks.on_working {
            f(m)
        }
    };
    let mut neural: Vec<(&str, JsValue)> = vec![];
    if tiene(&bridge, "stemNotes") {
        let mut current = notas_de(id);
        for (stem, label) in [("bass", "el bajo"), ("guitar", "la guitarra"), ("piano", "el piano")] {
            // Las notas de la red afinan los acordes, pero solo si se pidió ese instrumento.
            if !stems.iter().any(|s| s == stem) || hooks.plan.as_ref().is_some_and(|p| !needs_notes(p, stem)) {
                continue;
            }
            if let Some(e) = current.get(stem).filter(|e| e.status == "done" && e.notes.is_truthy()) {
                neural.push((stem, e.notes.clone()));
                continue;
            }
            if current.status(stem) == Some("none") {
                continue;
            }
            working(Some(format!("La red neuronal escucha {label} nota a nota (ya puedes reproducir)…")));
            current.set(stem, EstadoNotas::solo("working"));
            if let Some(f) = &hooks.on_notes {
                f(&current);
            }
            let res = fetch_stem_notes(id, stem, false).await;
            let e = EstadoNotas::de(&res, true);
            let hecho = e.status == "done";
            if hecho {
                neural.push((stem, e.notes.clone()));
            }
            current.set(stem, e);
            guardar_notas(id, &current);
            if let Some(f) = &hooks.on_notes {
                f(&current);
            }
        }
        working(None);
    }
    let de = |s: &str| neural.iter().find(|(k, _)| *k == s).map(|(_, v)| v.clone());
    let bass_notes = de("bass").unwrap_or(JsValue::NULL);
    let mut harmony: Vec<[f64; 4]> = vec![];
    for s in ["guitar", "piano"] {
        if let Some(v) = de(s) {
            harmony.extend(serde_wasm_bindgen::from_value::<Vec<[f64; 4]>>(v).unwrap_or_default());
        }
    }
    harmony.sort_by(|x, y| (x[0] - y[0]).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal));
    let wanted: Vec<&str> = ["guitar", "piano", "other", "bass", "drums", "vocals"].into_iter().filter(|s| stems.iter().any(|x| x == s)).collect();
    // Todas a la vez (como Promise.all) y luego se esperan.
    let promesas: Vec<Promise> = wanted.iter().map(|s| decode(s)).collect();
    let mut buf: Vec<(&str, AudioBuffer)> = vec![];
    for (s, p) in wanted.iter().zip(promesas) {
        if let Ok(b) = JsFuture::from(p).await {
            if let Ok(b) = b.dyn_into::<AudioBuffer>() {
                buf.push((s, b));
            }
        }
    }
    let pick = |list: &[&str]| list.iter().filter_map(|s| buf.iter().find(|(k, _)| k == s).map(|(_, b)| b.clone())).collect::<Vec<_>>();
    // Acordes con guitarra, piano y resto; el bajo aparte (marca la raíz). Sin esas pistas, todo junto.
    let Some(harmonic) = mono_mix(&pick(&["guitar", "piano", "other"])).or_else(|| mono_mix(&pick(&["bass"]))) else { return Ok(None) };
    let opt = |x: Option<js_sys::Float32Array>| x.map(JsValue::from).unwrap_or(JsValue::NULL);
    let bass = opt(mono_mix(&pick(&["bass"])));
    let guitar = opt(mono_mix(&pick(&["guitar"])));
    let drums = opt(mono_mix(&pick(&["drums"])));
    let vocals = opt(mono_mix(&pick(&["vocals"])));
    let sample_rate = buf[0].1.sample_rate();
    // Pulsos y compases de la red neuronal (la primera vez tarda unos segundos en la GPU).
    working(Some("La red neuronal busca el pulso y los compases…".into()));
    let nb = if tiene(&bridge, "beats") { js::call_async(&bridge, "beats", &[id.into()]).await.unwrap_or(JsValue::NULL) } else { JsValue::UNDEFINED };
    working(None);
    let beats = js::get(&nb, "beats");
    let neural_beats = if beats.dyn_ref::<Array>().is_some_and(|a| a.length() > 0) {
        let down = js::get(&nb, "downbeats");
        let meter = if js::get(&nb, "meter").as_f64() == Some(3.0) { 3 } else { 4 };
        js::obj(&[("beats", beats), ("downbeats", if down.is_truthy() { down } else { Array::new().into() }), ("meter", meter.into())])
    } else {
        JsValue::NULL
    };
    let request = js::obj(&[
        ("sampleRate", sample_rate.into()),
        ("harmonic", harmonic.into()),
        ("bass", bass),
        ("bassNotes", bass_notes),
        ("harmonyNotes", if harmony.is_empty() { JsValue::NULL } else { js::to_js(&harmony) }),
        ("guitar", guitar),
        ("drums", drums),
        ("vocals", vocals),
        ("neuralBeats", neural_beats),
    ]);
    let on_progress = js::cb1(move |p| {
        let p = p.as_f64().unwrap_or(0.0);
        let ls: Vec<Rc<dyn Fn(f64)>> = listeners.borrow().clone();
        for l in ls {
            l(p);
        }
    });
    let result = js::call_async(&js::get(&js::islas(), "videos"), "analizar", &[request, on_progress]).await?;
    ANALISIS.with(|a| a.borrow_mut().insert(id.to_string(), result.clone()));
    if tiene(&bridge, "saveAnalysis") {
        let datos = js::obj(&[("version", VIDEO_ANALYSIS_VERSION.into()), ("result", result.clone())]);
        let _ = js::call_async(&bridge, "saveAnalysis", &[id.into(), datos]).await;
    }
    Ok(Some(result))
}

/* ---------------- Vídeos ya preparados ---------------- */

pub fn load_prepared() -> serde_json::Map<String, Value> {
    js::storage_get(PREPARED_KEY).and_then(|s| serde_json::from_str::<Value>(&s).ok()).and_then(|v| v.as_object().cloned()).unwrap_or_default()
}

pub fn save_prepared(id: &str, key: Option<&str>) {
    let mut all = load_prepared();
    match key {
        Some(k) => {
            all.insert(id.to_string(), Value::String(k.to_string()));
        }
        None => {
            all.shift_remove(id);
        }
    }
    js::storage_set(PREPARED_KEY, &Value::Object(all).to_string());
}

/* ---------------- La canción del vídeo en Explorar ---------------- */

fn load_user_songs() -> Vec<Value> {
    let list: Value = js::storage_get(USER_SONGS_KEY).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(Value::Null);
    match list {
        Value::Array(a) => a
            .into_iter()
            .filter(|s| s.get("id").is_some_and(|id| !matches!(id, Value::Null | Value::Bool(false)) && id.as_str() != Some("")) && s.get("sections").is_some_and(Value::is_array))
            .collect(),
        _ => vec![],
    }
}

fn upsert_user_song(song: Value) {
    let id = song.get("id").cloned();
    let mut list: Vec<Value> = load_user_songs().into_iter().filter(|s| s.get("id") != id.as_ref()).collect();
    list.insert(0, song);
    js::storage_set(USER_SONGS_KEY, &serde_json::to_string(&list).unwrap_or_else(|_| "[]".into()));
    if let Ok(e) = web_sys::Event::new(USER_SONGS_EVENT) {
        let _ = js::window().dispatch_event(&e);
    }
}

/// Los números enteros como los escribe JSON.stringify (90, no 90.0).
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

fn key_symbol(k: &Key) -> String {
    format!("{}{}", note_to_ascii(&k.tonic), if k.mode == Mode::Minor { "m" } else { "" })
}

/// ¿Hay que (re)crear la canción de este vídeo? Sí si no existe o salió de un análisis viejo y no la tocaste.
fn video_song_outdated(id: &str) -> bool {
    let songs = load_user_songs();
    let Some(s) = songs.iter().find(|x| x.get("id").and_then(Value::as_str) == Some(id)) else { return true };
    let edited = s.get("edited").is_some_and(|e| !matches!(e, Value::Null | Value::Bool(false)));
    s.get("origin").and_then(Value::as_str) == Some("video") && !edited && s.get("analysis").and_then(Value::as_f64).unwrap_or(1.0) < VIDEO_ANALYSIS_VERSION as f64
}

/// La canción que sale de analizar un vídeo (songFromVideo): sus acordes en compases según el tempo detectado.
fn song_from_video(id: &str, title: &str, a: &Analisis) -> Option<Value> {
    let bpm = a.bpm.unwrap_or(100.0);
    let beats = a.beats_per_bar.unwrap_or(4.0);
    let bars: Vec<String> = if !a.bars.is_empty() {
        a.bars.iter().map(|b| b.bar.clone()).collect()
    } else {
        let ct: Vec<ChordTime> = a.segments.iter().map(|s| ChordTime { start: s.start, end: s.end, symbol: s.symbol.clone() }).collect();
        timed_bars(&ct, bpm, beats).into_iter().map(|b| b.bar).collect()
    };
    if bars.is_empty() {
        return None;
    }
    let sections = playable_song(&bars).sections;
    let mut v = json!({
        "id": format!("video-{id}"),
        "title": title,
        "artist": "Analizada de un vídeo",
        "genre": "De tus vídeos",
        "key": a.key.as_ref().map(key_symbol).unwrap_or_else(|| "C".into()),
        "tempo": js_sys::Math::round(bpm),
        "beats": beats,
        "difficulty": 2,
        "strum": "A · A R · R A R",
        "sections": sections,
        "goodFor": ["guitar", "piano", "ukulele", "bass", "charango"],
        "publicDomain": false,
        "tip": "Acordes detectados automáticamente del audio: revísalos con «Editar» si alguno no cuadra.",
        "origin": "video",
        "sourceId": id,
        "analysis": VIDEO_ANALYSIS_VERSION,
        "created": String::from(js_sys::Date::new_0().to_iso_string()),
    });
    enteros(&mut v);
    Some(v)
}

/// La canción del vídeo en Explorar: se crea (o se rehace si salió de un análisis viejo y no la tocaste). Devuelve
/// si está en Explorar.
pub fn ensure_explore_song(id: &str, title: &str, result: &JsValue) -> bool {
    if let Some(song) = song_from_video(id, title, &leer(result)) {
        if video_song_outdated(&format!("video-{id}")) {
            upsert_user_song(song);
        }
    }
    let sid = format!("video-{id}");
    load_user_songs().iter().any(|s| s.get("id").and_then(Value::as_str) == Some(sid.as_str()))
}
