//! Estado de la app que comparten todas las secciones (lo que en App.tsx bajaba como props).
//! Es `Copy`: solo señales. Las acciones entre secciones (abrir una partitura, volver a Explorar…) son métodos.
use imelody_core::theory::key::{Key, Mode};
use imelody_core::theory::note::parse_note;
use leptos::prelude::*;
use serde_json::{json, Value};
use wasm_bindgen::JsValue;

use crate::js;

#[derive(Clone, Copy)]
pub struct Ctx {
    /// Sección abierta: "works", "listen", "sheets", "videos", "explore", "tabs", "downloads", "tuner", "scales",
    /// "instruments", "circle", "progressions", "melody", "midi", "score", "song".
    pub tab: RwSignal<String>,
    /// Tónica de la barra («C», «F#», «Bb»…) y modo.
    pub tonica: RwSignal<String>,
    pub modo: RwSignal<Mode>,
    /// La tonalidad de la barra (tónica + modo).
    pub clave: Memo<Key>,
    pub tempo: RwSignal<f64>,
    /// Pulsos por compás del metrónomo.
    pub compas: RwSignal<u32>,
    pub metro: RwSignal<bool>,
    pub pulso: RwSignal<i32>,
    /// El instrumento que toca el usuario: "piano", "guitar", "bass", "ukulele", "violin", "voice".
    pub mi_inst: RwSignal<String>,
    /// Peticiones para abrir algo en otra sección (mismo JSON que en App.tsx: { id, n, … } o null).
    pub video_req: RwSignal<Value>,
    pub sheet_req: RwSignal<Value>,
    pub explore_req: RwSignal<Value>,
    /// Aviso que se muestra al pie (onError de las secciones).
    pub aviso: RwSignal<Option<String>>,
}

pub const TONICAS: [&str; 12] = ["C", "G", "D", "A", "E", "B", "F#", "Db", "Ab", "Eb", "Bb", "F"];

fn siguiente(r: RwSignal<Value>) -> f64 {
    r.with_untracked(|v| v.get("n").and_then(Value::as_f64).unwrap_or(0.0)) + 1.0
}

impl Ctx {
    pub fn ir(self, t: &str) {
        self.tab.set(t.to_string());
    }

    #[allow(dead_code)]
    pub fn error(self, m: impl Into<String>) {
        self.aviso.set(Some(m.into()));
    }

    /// Elegir tonalidad desde una sección (círculo de quintas, escucha…).
    pub fn elegir_clave(self, k: &Key) {
        if let Some(t) = TONICAS.iter().find(|t| parse_note(t).is_some_and(|n| n.letter == k.tonic.letter && n.accidental == k.tonic.accidental)) {
            self.tonica.set(t.to_string());
        }
        self.modo.set(k.mode);
    }

    /// Abrir una partitura en «Partituras». `extra`: returnTo / returnSongId, como en App.tsx.
    pub fn abrir_partitura(self, id: Value, extra: Value) {
        let mut v = json!({ "id": id, "n": siguiente(self.sheet_req) });
        if let (Some(o), Some(e)) = (v.as_object_mut(), extra.as_object()) {
            o.extend(e.clone());
        }
        self.sheet_req.set(v);
        self.ir("sheets");
    }

    /// Abrir una canción de Explorar (`id` null: solo ir a Explorar) y a dónde volver.
    pub fn abrir_explorar(self, id: Value, vuelta: Value) {
        self.explore_req.set(if id.is_null() { Value::Null } else { json!({ "id": id, "returnTo": vuelta }) });
        self.ir("explore");
    }

    /// Abrir un vídeo de la biblioteca (desde Obras), en la pestaña que toca a tu instrumento.
    pub fn abrir_video(self, id: Value) {
        let pestaña = if self.mi_inst.get_untracked() == "voice" { "sing" } else { "scores" };
        self.video_req.set(json!({ "id": id, "n": siguiente(self.video_req), "tab": pestaña }));
        self.ir("videos");
    }

    pub fn parar_metro(self) {
        let _ = js::call(&js::get(&js::islas(), "player"), "stopMetronome", &[]);
        self.metro.set(false);
        self.pulso.set(-1);
    }

    /* ---- Para las islas de React (props de JS) ---- */

    #[allow(dead_code)]
    pub fn clave_js(self) -> JsValue {
        js::to_js(&self.clave.get())
    }
    #[allow(dead_code)]
    pub fn cb_ir(self, t: &'static str) -> JsValue {
        js::cb0(move || self.ir(t))
    }
    #[allow(dead_code)]
    pub fn cb_error(self) -> JsValue {
        js::cb1(move |m| self.aviso.set(m.as_string()))
    }
    #[allow(dead_code)]
    pub fn cb_elegir_clave(self) -> JsValue {
        js::cb1(move |k| {
            if let Ok(k) = serde_wasm_bindgen::from_value::<Key>(k) {
                self.elegir_clave(&k);
            }
        })
    }
}
