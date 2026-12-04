//! Lo de Explorar que sigue en React, por el puente `imelodyIslands.explorar` (apps/studio/src/islands.tsx):
//! las partes de SongParts (FollowTab, LeadSheetView, PianoFall) y la canción de un vídeo (useVideoSong + useLyrics,
//! con LyricsChords y VideoInstruments).
use imelody_core::songs::songbook::SongBar;
use leptos::html;
use leptos::prelude::*;
use serde::Deserialize;
use wasm_bindgen::JsValue;

use crate::js;

fn puente() -> JsValue {
    js::get(&js::islas(), "explorar")
}

/// Una pieza de React (FollowTab, LeadSheetView o PianoFall) dentro de un `<div class="isla">`. `props` se recalcula
/// cuando cambian las señales que lee y se manda con `update`.
#[component]
pub fn Pieza(nombre: &'static str, props: Box<dyn Fn() -> JsValue>) -> impl IntoView {
    let nodo = NodeRef::<html::Div>::new();
    let pieza = StoredValue::new_local(None::<JsValue>);
    let props = StoredValue::new_local(props);
    Effect::new(move |_| {
        let Some(el) = nodo.get() else { return };
        let p = props.with_value(|f| f());
        match pieza.get_value() {
            None => match js::call(&puente(), "pieza", &[nombre.into(), el.into(), p]) {
                Ok(i) => pieza.set_value(Some(i)),
                Err(e) => web_sys::console::error_2(&format!("pieza {nombre}:").into(), &e),
            },
            Some(i) => {
                let _ = js::call(&i, "update", &[p]);
            }
        }
    });
    on_cleanup(move || {
        if let Some(i) = pieza.try_get_value().flatten() {
            let _ = js::call(&i, "unmount", &[]);
        }
    });
    view! { <div node_ref=nodo class="isla"></div> }
}

/// Lo que dice useVideoSong de la canción de un vídeo.
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EstadoVideo {
    pub status: String,
    pub audio_ready: bool,
    pub playing: bool,
    pub position: f64,
    pub duration: f64,
    /// Ya llegaron el análisis y la ficha del vídeo.
    pub analysis: bool,
    pub meta: bool,
}

/// La canción de un vídeo (useVideoSong): estado, compases y mandos.
#[derive(Clone, Copy)]
pub struct CancionVideo {
    pub estado: RwSignal<EstadoVideo>,
    pub compases: RwSignal<Vec<SongBar>>,
    obj: StoredValue<JsValue, LocalStorage>,
}

impl CancionVideo {
    /// Se crea al montar Explorar y se cierra al desmontarlo.
    pub fn nueva() -> CancionVideo {
        let estado = RwSignal::new(EstadoVideo { status: "none".into(), ..Default::default() });
        let compases = RwSignal::new(Vec::<SongBar>::new());
        let cbs = js::obj(&[
            (
                "estado",
                js::cb1(move |v| {
                    if let Ok(e) = serde_wasm_bindgen::from_value::<EstadoVideo>(v) {
                        estado.try_set(e);
                    }
                }),
            ),
            ("compases", js::cb1(move |v| {
                compases.try_set(serde_wasm_bindgen::from_value(v).unwrap_or_default());
            })),
        ]);
        let obj = js::call(&puente(), "cancionVideo", &[cbs]).unwrap_or(JsValue::UNDEFINED);
        let obj = StoredValue::new_local(obj);
        on_cleanup(move || {
            if let Some(o) = obj.try_get_value() {
                let _ = js::call(&o, "cerrar", &[]);
            }
        });
        CancionVideo { estado, compases, obj }
    }

    fn llamar(self, metodo: &str, args: &[JsValue]) -> JsValue {
        self.obj.try_get_value().and_then(|o| js::call(&o, metodo, args).ok()).unwrap_or(JsValue::UNDEFINED)
    }

    /// El vídeo de la canción abierta y si ya se quiere su letra.
    pub fn poner(self, id: Option<String>, letra: bool) {
        let id = id.map(JsValue::from).unwrap_or(JsValue::NULL);
        self.llamar("poner", &[js::obj(&[("id", id), ("letra", letra.into())])]);
    }
    pub fn toggle(self) {
        self.llamar("toggle", &[]);
    }
    pub fn pause(self) {
        self.llamar("pause", &[]);
    }
    pub fn seek(self, t: f64) {
        self.llamar("seek", &[t.into()]);
    }
    pub fn get_beat(self) -> Option<f64> {
        self.llamar("getBeat", &[]).as_f64()
    }
    /// Pinta LyricsChords (`metodo` = "letra") o VideoInstruments ("instrumentos") dentro de `el` (None: lo quita).
    pub fn hueco(self, metodo: &str, el: Option<web_sys::HtmlElement>, props: JsValue) {
        let el = el.map(JsValue::from).unwrap_or(JsValue::NULL);
        self.llamar(metodo, &[el, props]);
    }
}

/// Monta LyricsChords o VideoInstruments en la caja `caja` mientras este componente exista.
#[component]
pub fn Hueco(video: CancionVideo, metodo: &'static str, caja: NodeRef<html::Div>, props: Box<dyn Fn() -> JsValue>) -> impl IntoView {
    let props = StoredValue::new_local(props);
    Effect::new(move |_| {
        let Some(el) = caja.get() else { return };
        let p = props.with_value(|f| f());
        video.hueco(metodo, Some(el.into()), p);
    });
    on_cleanup(move || video.hueco(metodo, None, JsValue::UNDEFINED));
}
