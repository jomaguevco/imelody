//! «Partituras» (port de apps/studio/src/components/SheetPanel.tsx, con PianoFall, FollowTab y SmoothFill).
//!
//! Biblioteca: tarjetas, filtradas por el instrumento que tocas (o todas), con buscador. Obra abierta: una sola obra
//! con un solo reloj y varias vistas que se mueven a la par (Partitura con cursor · Piano · Tablatura · Acordes ·
//! Detalles). Leer, unir, reparar, desglosar, tocar y seguir la partitura lo hace imelody-core en Rust; las
//! partituras vienen del puente de escritorio (`window.imelodyDesktop.scores`) y el dibujo de la partitura sigue
//! siendo OpenSheetMusicDisplay (JS, `imelodyIslands.partituraOsmd`). La app la mantiene montada aunque se cambie de
//! sección (app.rs): la música y el sitio no se pierden.
mod datos;
mod entrada;
mod follow_tab;
mod piano_fall;
mod reloj;
mod util;

use std::rc::Rc;
use std::sync::Arc;

use imelody_core::analysis::listen::FrameAnalysis;
use imelody_core::score::analysis::{analyze_score, ScoreBreakdown};
use imelody_core::score::follower::{practice_steps, FollowOptions, FollowStatus, PracticeStep, ScoreFollower, StepOptions};
use imelody_core::score::musicxml::{js_number, merge_music_xml, parse_music_xml, prepare_for_display, repair_omr_pages, MusicXmlSource, Score};
use imelody_core::score::perform::{perform_score, PerformOptions};
use imelody_core::tab::tab::TabEvent;
use imelody_core::theory::chord::chord_symbol;
use leptos::html;
use leptos::prelude::*;
use serde::Serialize;
use serde_json::Value;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;

use crate::app::info;
use crate::ctx::Ctx;
use crate::js;
use crate::secciones::obras::{guardar_tags, con_tags, from_xml, locale_cmp, tags_of, texto, InstIcon};
use datos::*;
use follow_tab::FollowTab;
use piano_fall::{Nota, PianoFall};
use reloj::{score_events, sounding_notes, uniform_events, Reloj};
use util::{bucle, Bucle, SmoothFill};

const SHARED_PROGRESSION_KEY: &str = "imelody.progressions.shared";
const TAB_REQUEST_KEY: &str = "imelody.tabs.request";

/// Una obra abierta: el MusicXML para dibujar, lo leído, su desglose y su reloj.
struct Obra {
    xml: String,
    score: Score,
    breakdown: ScoreBreakdown,
    reloj: Reloj,
}

/// Un valor compartido que «cambia» cuando es otro (como las dependencias de React, por identidad).
struct Ptr<T>(Arc<T>);

impl<T> Clone for Ptr<T> {
    fn clone(&self) -> Self {
        Ptr(self.0.clone())
    }
}

impl<T> PartialEq for Ptr<T> {
    fn eq(&self, o: &Self) -> bool {
        Arc::ptr_eq(&self.0, &o.0)
    }
}

impl<T> std::ops::Deref for Ptr<T> {
    type Target = T;
    fn deref(&self) -> &T {
        &self.0
    }
}

/// Texto de un error de JS (`e instanceof Error ? e.message : String(e)`).
fn mensaje(e: &JsValue) -> String {
    if let Some(err) = e.dyn_ref::<js_sys::Error>() {
        return err.message().into();
    }
    e.as_string().unwrap_or_else(|| js_sys::JSON::stringify(e).ok().and_then(|s| s.as_string()).unwrap_or_default())
}

fn main_el() -> Option<web_sys::Element> {
    js::window().document()?.query_selector("main.workspace-main").ok().flatten()
}

/// Une las páginas, repara lo leído de PDF, lo lee y lo desglosa (como loadLibraryScore).
fn cargar(pages: Vec<String>, meta: &Value) -> Result<Obra, String> {
    if pages.is_empty() {
        return Err("La partitura no tiene páginas leídas.".into());
    }
    let read = if texto(meta, "kind") == "musicxml" { pages } else { repair_omr_pages(&pages, treble_hint(&format!("{} {}", texto(meta, "title"), texto(meta, "source"))))? };
    let merged = if read.len() > 1 { merge_music_xml(&read)? } else { read.into_iter().next().unwrap_or_default() };
    let mut parsed = parse_music_xml(MusicXmlSource::Text(merged.clone()))?;
    if parsed.title.is_empty() {
        parsed.title = texto(meta, "title");
    }
    let breakdown = analyze_score(&parsed)?;
    let ts: Vec<f64> = breakdown.time_signature.split('/').map(js_number).collect();
    let (beats, beat_type) = (ts.first().copied().unwrap_or(f64::NAN), ts.get(1).copied().unwrap_or(f64::NAN));
    let ok = |x: f64| x != 0.0 && !x.is_nan();
    let meter = (parsed.meter_corrected && ok(beats) && ok(beat_type)).then_some((beats, beat_type));
    let xml = prepare_for_display(&merged, &parsed.title, meter)?;
    let reloj = Reloj::new(&parsed, &breakdown);
    Ok(Obra { xml, score: parsed, breakdown, reloj })
}

#[derive(Serialize)]
struct NotaTocada {
    midi: f64,
    start: f64,
    duration: f64,
    velocity: f64,
}

fn status_name(s: FollowStatus) -> &'static str {
    match s {
        FollowStatus::Waiting => "waiting",
        FollowStatus::Correct => "correct",
        FollowStatus::Wrong => "wrong",
        FollowStatus::Done => "done",
    }
}

#[component]
pub fn Partituras(ctx: Ctx) -> impl IntoView {
    let puente = js::get(&js::get(&js::window(), "imelodyDesktop"), "scores");
    if puente.is_undefined() || puente.is_null() {
        return view! {
            <div class="panel">
                <h2>"Partituras"</h2>
                <p class="hint">"Esta función necesita la app de escritorio: lee PDF con un programa instalado en tu PC."</p>
            </div>
        }
        .into_any();
    }
    let bridge = StoredValue::new_local(puente);
    let my_inst = ctx.mi_inst;
    let return_song = RwSignal::new(None::<String>);
    let return_to = RwSignal::new(None::<String>);
    let library = RwSignal::new(Vec::<Value>::new());
    let tools = RwSignal::new(None::<Value>);
    let filter = RwSignal::new(String::new());
    let only_mine = RwSignal::new(true);
    let open_id = RwSignal::new(None::<String>);
    let obra = RwSignal::new(None::<Ptr<Obra>>);
    let load_error = RwSignal::new(None::<String>);
    let notice = RwSignal::new(None::<String>);
    let view_ = RwSignal::new(default_view(&my_inst.get_untracked()));

    // Lo que se toca
    let part = RwSignal::new(0usize);
    let hand = RwSignal::new("both");
    let instrument = RwSignal::new(listen_of(&my_inst.get_untracked()));
    let any_octave = RwSignal::new(false);
    let practicing = RwSignal::new(false);
    let step_index = RwSignal::new(0usize);
    let status = RwSignal::new("waiting");
    let heard = RwSignal::new(Vec::<f64>::new());
    let zoom = RwSignal::new(0.8_f64);
    // Cambiar «Yo toco» cambia con qué se practica y la vista de la obra.
    Effect::new(move |_| {
        let i = my_inst.get();
        instrument.set(listen_of(&i));
        view_.set(default_view(&i));
    });

    /* ---------- Biblioteca ---------- */
    let refresh = move || {
        let b = bridge.get_value();
        leptos::task::spawn_local(async move {
            if let Ok(v) = js::call_async(&b, "list", &[]).await {
                if let Value::Array(a) = js::to_js_value(&v) {
                    library.try_set(a);
                }
            }
            if let Ok(v) = js::call_async(&b, "tools", &[]).await {
                tools.try_set(Some(js::to_js_value(&v)));
            }
        });
    };
    refresh();
    {
        let quitar = js::call(
            &bridge.get_value(),
            "onChanged",
            &[js::cb1(move |meta| {
                let meta = js::to_js_value(&meta);
                let id = texto(&meta, "id");
                library.try_update(|l| {
                    l.retain(|m| texto(m, "id") != id);
                    if !meta.get("deleted").and_then(Value::as_bool).unwrap_or(false) {
                        l.push(meta);
                        l.sort_by(|a, b| locale_cmp(&texto(a, "title"), &texto(b, "title"), Some("es")));
                    }
                });
            })],
        );
        if let Ok(q) = quitar {
            let q = StoredValue::new_local(q);
            on_cleanup(move || {
                if let Some(Ok(f)) = q.try_get_value().map(|q| q.dyn_into::<js_sys::Function>()) {
                    let _ = f.call0(&JsValue::NULL);
                }
            });
        }
    }

    // Para qué instrumento es cada partitura (useScoreTags: las de dentro, de 4 en 4, en segundo plano).
    let version = RwSignal::new(0_u32);
    let vivo = StoredValue::new(0_u32);
    Effect::new(move |_| {
        let lib = library.get();
        let b = bridge.get_value();
        let todo: Vec<String> = lib
            .iter()
            .filter(|m| texto(m, "status") == "ready" && !con_tags(|t| t.contains_key(&texto(m, "id"))))
            .map(|m| texto(m, "id"))
            .collect();
        let turno = vivo.get_value() + 1;
        vivo.set_value(turno);
        if todo.is_empty() {
            return;
        }
        leptos::task::spawn_local(async move {
            for grupo in todo.chunks(4) {
                if vivo.try_get_value() != Some(turno) {
                    return;
                }
                for id in grupo {
                    let tags = match js::call_async(&b, "read", &[id.as_str().into()]).await {
                        Ok(p) => js::get(&p, "0").as_string().map(|x| from_xml(&x)).unwrap_or_default(),
                        Err(_) => vec![],
                    };
                    con_tags(|t| t.insert(id.clone(), tags));
                }
                guardar_tags();
                version.try_update(|v| *v += 1);
            }
        });
    });
    let open_meta = Memo::new(move |_| {
        let id = open_id.get()?;
        library.with(|l| l.iter().find(|m| texto(m, "id") == id).cloned())
    });

    /* ---------- Navegación: la biblioteca o una obra abierta, nunca las dos ---------- */
    let list_scroll = StoredValue::new(0_i32);
    let open_item = move |id: String| {
        if open_id.get_untracked().is_none() {
            list_scroll.set_value(main_el().map(|m| m.scroll_top()).unwrap_or(0));
        }
        open_id.set(Some(id));
        view_.set(default_view(&my_inst.get_untracked()));
        request_animation_frame(|| {
            if let Some(m) = main_el() {
                m.set_scroll_top(0);
            }
        });
    };
    let back_to_list = move || {
        let _ = js::call(&js::islas(), "stopAllPlayback", &[]);
        open_id.set(None);
        return_song.set(None);
        return_to.set(None);
        request_animation_frame(move || {
            if let Some(m) = main_el() {
                m.set_scroll_top(list_scroll.get_value());
            }
        });
    };
    let go_back = move || {
        let rt = return_to.get_untracked();
        if rt.as_deref() == Some("videos") {
            back_to_list();
            ctx.ir("videos");
        } else if rt.as_deref() == Some("works") {
            back_to_list();
            ctx.ir("works");
        } else if let Some(id) = return_song.get_untracked() {
            back_to_list();
            ctx.abrir_explorar(Value::String(id), Value::Null);
        } else {
            back_to_list();
        }
    };

    // Otra página (Obras, Explorar, un vídeo) pide abrir una partitura concreta.
    Effect::new(move |_| {
        let r = ctx.sheet_req.get();
        let Some(id) = r.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from) else { return };
        open_id.set(Some(id));
        let v = r.get("view").and_then(Value::as_str).and_then(|v| VIEWS.iter().find(|x| x.0 == v).map(|x| x.0));
        view_.set(v.unwrap_or_else(|| default_view(&my_inst.get_untracked())));
        return_song.set(r.get("returnSongId").and_then(Value::as_str).map(String::from));
        return_to.set(r.get("returnTo").and_then(Value::as_str).map(String::from));
        request_animation_frame(|| {
            if let Some(m) = main_el() {
                m.set_scroll_top(0);
            }
        });
    });

    // Esc vuelve atrás (solo con esta pestaña a la vista).
    {
        let on_key = Closure::<dyn Fn(web_sys::KeyboardEvent)>::new(move |ev: web_sys::KeyboardEvent| {
            if ctx.tab.try_get_untracked().as_deref() != Some("sheets") || open_id.try_get_untracked().flatten().is_none() {
                return;
            }
            let en_campo = ev.target().and_then(|t| t.dyn_into::<web_sys::Element>().ok()).is_some_and(|t| matches!(t.tag_name().as_str(), "INPUT" | "TEXTAREA" | "SELECT"));
            let fs = js::window().document().and_then(|d| d.fullscreen_element()).is_some();
            if ev.key() == "Escape" && !fs && !en_campo {
                go_back();
            }
        })
        .into_js_value();
        if let Some(doc) = js::window().document() {
            let _ = doc.add_event_listener_with_callback("keydown", on_key.unchecked_ref());
        }
        let on_key = StoredValue::new_local(on_key);
        on_cleanup(move || {
            if let (Some(doc), Some(f)) = (js::window().document(), on_key.try_get_value()) {
                let _ = doc.remove_event_listener_with_callback("keydown", f.unchecked_ref());
            }
        });
    }

    Effect::new(move |_| {
        open_id.track();
        obra.set(None);
        load_error.set(None);
    });

    // Abrir una partitura: une sus páginas, la lee y la desglosa.
    let clave_carga = Memo::new(move |_| {
        let id = open_id.get()?;
        let m = open_meta.get()?;
        Some((id, texto(&m, "status"), texto(&m, "kind")))
    });
    let carga = StoredValue::new(0_u32);
    let follower = StoredValue::new_local(None::<ScoreFollower>);
    Effect::new(move |_| {
        let turno = carga.get_value() + 1;
        carga.set_value(turno);
        let Some((id, st, _)) = clave_carga.get() else { return };
        if st != "ready" {
            return;
        }
        let Some(meta) = open_meta.get_untracked() else { return };
        load_error.set(None);
        obra.set(None);
        let b = bridge.get_value();
        leptos::task::spawn_local(async move {
            let r = js::call_async(&b, "read", &[id.as_str().into()]).await;
            if carga.try_get_value() != Some(turno) {
                return;
            }
            let res = match r {
                Err(e) => Err(mensaje(&e)),
                Ok(p) => {
                    let pages: Vec<String> = js_sys::Array::from(&p).iter().filter_map(|x| x.as_string()).collect();
                    cargar(pages, &meta)
                }
            };
            match res {
                Err(e) => load_error.set(Some(e)),
                Ok(o) => {
                    let inst = my_inst.get_untracked();
                    // La parte que más se parece a tu instrumento.
                    let pi = o.score.parts.iter().position(|p| coincide_instrumento(&inst, &p.name)).unwrap_or(0);
                    obra.set(Some(Ptr(Arc::new(o))));
                    part.set(pi);
                    hand.set("both");
                    instrument.set(listen_of(&inst));
                    practicing.set(false);
                    follower.set_value(None);
                    step_index.set(0);
                }
            }
        });
    });

    /* ---------- Reloj compartido por todas las vistas ---------- */
    let player = StoredValue::new_local(js::get(&js::islas(), "player"));
    let playing = RwSignal::new(false);
    let rate = RwSignal::new(1.0_f64);
    let pos = StoredValue::new(0.0_f64);
    let play_from = StoredValue::new(None::<(f64, f64)>);
    let pos_label = RwSignal::new(0.0_f64);
    let seq_pos = move || player.try_with_value(|p| js::get(p, "sequencePosition").as_f64()).flatten();
    let get_position = move || {
        if let (Some(Some((from, r))), Some(t)) = (play_from.try_get_value(), seq_pos()) {
            pos.set_value(from + t * r);
        }
        pos.try_get_value().unwrap_or(0.0)
    };
    let piano_hand = move || -> Option<Vec<f64>> {
        match hand.get() {
            "right" => Some(vec![1.0]),
            "left" => Some(vec![2.0]),
            _ => None,
        }
    };

    let stop_playback = move || {
        get_position();
        play_from.try_set_value(None);
        if let Some(p) = player.try_get_value() {
            let _ = js::call(&p, "stop", &[]);
        }
        playing.try_set(false);
    };
    let play = move |from: f64| {
        let Some(o) = obra.get_untracked() else { return };
        let p = player.get_value();
        let r = rate.get_untracked();
        leptos::task::spawn_local(async move {
            let _ = js::call(&p, "stop", &[]);
            let mut from = from;
            if from >= o.reloj.total - 0.05 {
                from = 0.0;
            }
            pos.set_value(from);
            // Suena la obra entera, «tocada»: matices, reguladores, acentos, pedal, rit. y calderones.
            let notes: Vec<NotaTocada> = perform_score(&o.score, &PerformOptions::default(), &|b| o.reloj.sec_at(b))
                .into_iter()
                .filter(|n| n.start + n.duration > from + 0.02)
                .map(|n| NotaTocada {
                    midi: n.midi,
                    start: 0f64.max(n.start - from) / r,
                    duration: (n.start + n.duration - n.start.max(from)) / r,
                    velocity: n.velocity,
                })
                .collect();
            let _ = js::call_async(&p, "playPerformance", &[js::to_js(&notes)]).await;
            play_from.try_set_value(Some((from, r)));
            playing.try_set(true);
        });
    };
    let toggle_play = move || {
        if playing.get_untracked() {
            stop_playback();
        } else {
            play(pos.get_value());
        }
    };
    let seek = move |t: f64| {
        pos.set_value(0f64.max(t));
        if playing.get_untracked() {
            play(pos.get_value());
        } else {
            pos_label.set(pos.get_value());
        }
    };
    // Al cambiar la velocidad sonando, se sigue desde donde iba.
    Effect::new(move |_| {
        rate.track();
        if playing.get_untracked() {
            play(get_position());
        }
    });
    // Fin de la obra y reloj visible.
    let reloj_bucle = StoredValue::new_local(None::<Bucle>);
    Effect::new(move |_| {
        if let Some(b) = reloj_bucle.get_value() {
            b.parar();
        }
        reloj_bucle.set_value(None);
        if !playing.get() {
            return;
        }
        let mut started = false;
        let mut last_label = 0.0;
        reloj_bucle.set_value(Some(bucle(move |now| {
            if seq_pos().is_none() {
                if started {
                    play_from.try_set_value(None);
                    playing.try_set(false);
                    pos.try_set_value(0.0);
                    pos_label.try_set(0.0);
                    return false;
                }
            } else {
                started = true;
            }
            if now - last_label > 250.0 {
                last_label = now;
                pos_label.try_set(get_position());
            }
            playing.try_get_untracked().is_some()
        })));
    });

    /* ---------- Partitura (OSMD) ---------- */
    let sheet_ref = NodeRef::<html::Div>::new();
    let sheet_box = NodeRef::<html::Div>::new();
    let osmd = StoredValue::new_local(None::<JsValue>);
    let dibujada = StoredValue::new_local((0usize, None::<web_sys::Element>));
    let dibujo = StoredValue::new(0_u32);
    let last_line = StoredValue::new(-1.0_f64);
    let cursor_at = StoredValue::new(-1_i64);
    let soltar_osmd = move || {
        if let Some(Some(o)) = osmd.try_get_value() {
            let _ = js::call(&o, "setOptions", &[js::obj(&[("autoResize", false.into())])]);
            let _ = js::call(&o, "clear", &[]);
        }
        osmd.try_set_value(None);
    };
    let listo = move |o: &JsValue| js::call(o, "IsReadyToRender", &[]).ok().and_then(|v| v.as_bool()).unwrap_or(false);
    let visible = |el: &web_sys::Element| el.dyn_ref::<web_sys::HtmlElement>().and_then(|e| e.offset_parent()).is_some();
    Effect::new(move |_| {
        let el = sheet_ref.get().map(|e| e.unchecked_into::<web_sys::Element>());
        let o = obra.get();
        let clave = (o.as_ref().map(|o| Arc::as_ptr(&o.0) as usize).unwrap_or(0), el.clone());
        if dibujada.with_value(|d| *d == clave) {
            return;
        }
        dibujada.set_value(clave);
        let turno = dibujo.get_value() + 1;
        dibujo.set_value(turno);
        soltar_osmd();
        let (Some(el), Some(o)) = (el, o) else { return };
        el.set_inner_html("");
        let cursor = js::obj(&[("type", 0.into()), ("color", "#a8c8e8".into()), ("alpha", 0.45.into()), ("follow", false.into())]);
        let opciones = js::obj(&[
            ("autoResize", true.into()),
            ("backend", "svg".into()),
            ("drawTitle", true.into()),
            ("drawComposer", true.into()),
            // Nunca dejar que OSMD desplace la ventana: el seguimiento lo hace la caja de la partitura.
            ("followCursor", false.into()),
            ("cursorsOptions", js_sys::Array::of1(&cursor).into()),
        ]);
        let xml = o.xml.clone();
        leptos::task::spawn_local(async move {
            let inst = js::call_async(&js::islas(), "partituraOsmd", &[el.clone().into(), opciones]).await;
            let inst = match inst {
                Ok(i) => i,
                Err(e) => {
                    load_error.try_set(Some(format!("No se pudo dibujar: {}", mensaje(&e))));
                    return;
                }
            };
            if dibujo.try_get_value() != Some(turno) {
                let _ = js::call(&inst, "clear", &[]);
                return;
            }
            osmd.set_value(Some(inst.clone()));
            let r = js::call_async(&inst, "load", &[xml.into()]).await;
            if dibujo.try_get_value() != Some(turno) {
                return;
            }
            if let Err(e) = r {
                load_error.set(Some(format!("No se pudo dibujar: {}", mensaje(&e))));
                return;
            }
            let _ = js_sys::Reflect::set(&inst, &"zoom".into(), &zoom.get_untracked().into());
            // Oculta (se abrió en otra vista) no tiene ancho: se dibuja al enseñarla.
            if !visible(&el) {
                return;
            }
            if let Err(e) = js::call(&inst, "render", &[]) {
                load_error.set(Some(format!("No se pudo dibujar: {}", mensaje(&e))));
                return;
            }
            let _ = js::call(&js::get(&inst, "cursor"), "show", &[]);
        });
    });
    on_cleanup(move || {
        dibujo.try_update_value(|d| *d += 1);
        soltar_osmd();
    });
    Effect::new(move |_| {
        let z = zoom.get();
        let Some(o) = osmd.get_value() else { return };
        if !listo(&o) {
            return;
        }
        let _ = js_sys::Reflect::set(&o, &"zoom".into(), &z.into());
        if sheet_ref.get_untracked().is_some_and(|e| visible(&e)) {
            let _ = js::call(&o, "render", &[]);
        }
    });
    // La partitura se dibuja con el ancho de su caja: si estaba oculta (otra vista), se redibuja al volver.
    Effect::new(move |_| {
        if view_.get() != "sheet" {
            return;
        }
        let Some(o) = osmd.get_value() else { return };
        if listo(&o) {
            request_animation_frame(move || {
                if js::call(&o, "render", &[]).is_ok() {
                    let _ = js::call(&js::get(&o, "cursor"), "show", &[]);
                    last_line.try_set_value(-1.0);
                }
            });
        }
    });

    let octave_down = Memo::new(move |_| {
        let i = instrument.get();
        let Some(o) = obra.get() else { return false };
        if i != "electric" && i != "acoustic" {
            return false;
        }
        let midis: Vec<f64> = o.score.parts.get(part.get()).map(|p| p.notes.iter().map(|n| n.midi).collect()).unwrap_or_default();
        let min = midis.iter().copied().fold(f64::INFINITY, f64::min);
        let max = midis.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        !midis.is_empty() && min - 12.0 >= 40.0 && max - 12.0 <= 88.0
    });
    let steps = Memo::new(move |_| {
        let Some(o) = obra.get() else { return Ptr(Arc::new(Vec::<PracticeStep>::new())) };
        let opciones = StepOptions { part: Some(part.get() as f64), staves: Some(piano_hand().unwrap_or_default()), transpose: Some(if octave_down.get() { -12.0 } else { 0.0 }) };
        Ptr(Arc::new(practice_steps(&o.score, &opciones)))
    });

    /* Lleva el cursor de la partitura a un paso; la caja sigue al cursor solo si cambia de renglón. */
    let move_cursor = move |index: usize| {
        let Some(Some(os)) = osmd.try_get_value() else { return };
        let st = steps.get_untracked();
        let Some(step) = st.get(index) else { return };
        let Some(o) = obra.get_untracked() else { return };
        if cursor_at.get_value() == index as i64 {
            return;
        }
        cursor_at.set_value(index as i64);
        let measure_start = o.score.measures.get(step.measure).map(|m| m.start).unwrap_or(0.0);
        let rel = step.start - measure_start;
        let cursor = js::get(&os, "cursor");
        let num_de = |v: JsValue| v.as_f64().unwrap_or(f64::NAN);
        let position = || {
            // El iterador se lee cada vez: reset() lo cambia por otro.
            let it = js::get(&cursor, "iterator");
            let m = num_de(js::get(&it, "CurrentMeasureIndex"));
            let cur = num_de(js::get(&js::get(&it, "currentTimeStamp"), "RealValue"));
            let cm = js::get(&it, "CurrentMeasure");
            let abs = if cm.is_undefined() || cm.is_null() { 0.0 } else { num_de(js::get(&js::get(&cm, "AbsoluteTimestamp"), "RealValue")) };
            (m, (cur - abs) * 4.0)
        };
        let ms = step.measure as f64;
        let mut p = position();
        if p.0 > ms || (p.0 == ms && p.1 > rel + 1e-3) {
            let _ = js::call(&cursor, "reset", &[]);
            p = position();
        }
        let mut guard = 0;
        while !js::get(&js::get(&cursor, "iterator"), "EndReached").as_bool().unwrap_or(true) && (p.0 < ms || (p.0 == ms && p.1 < rel - 1e-3)) && guard < 20000 {
            guard += 1;
            if js::call(&cursor, "next", &[]).is_err() {
                break;
            }
            p = position();
        }
        let _ = js::call(&cursor, "update", &[]);
        let Ok(el) = js::get(&cursor, "cursorElement").dyn_into::<web_sys::HtmlElement>() else { return };
        let Some(caja) = sheet_box.get_untracked() else { return };
        if view_.get_untracked() != "sheet" {
            return;
        }
        let top = el.get_bounding_client_rect().top() - caja.get_bounding_client_rect().top() + caja.scroll_top() as f64;
        if (top - last_line.get_value()).abs() > 8.0 {
            last_line.set_value(top);
            let (st_, chh) = (caja.scroll_top() as f64, caja.client_height() as f64);
            let in_view = top > st_ + 20.0 && top + (el.client_height() as f64) < st_ + chh - 20.0;
            if !in_view || top > st_ + chh * 0.55 {
                let o = web_sys::ScrollToOptions::new();
                o.set_top(0f64.max(top - chh * 0.2));
                o.set_behavior(web_sys::ScrollBehavior::Smooth);
                caja.scroll_to_with_scroll_to_options(&o);
            }
        }
    };
    Effect::new(move |_| {
        steps.track();
        view_.track();
        zoom.track();
        cursor_at.set_value(-1);
    });

    // Mientras suena, el cursor va con la música (solo en la vista Partitura y sin practicar).
    let cursor_bucle = StoredValue::new_local(None::<Bucle>);
    Effect::new(move |_| {
        if let Some(b) = cursor_bucle.get_value() {
            b.parar();
        }
        cursor_bucle.set_value(None);
        let st = steps.get();
        if !playing.get() || view_.get() != "sheet" || practicing.get() {
            return;
        }
        let Some(o) = obra.get() else { return };
        cursor_bucle.set_value(Some(bucle(move |_| {
            let beat = o.reloj.beat_at(get_position());
            let (mut lo, mut hi, mut i) = (0i64, st.len() as i64 - 1, -1i64);
            while lo <= hi {
                let mid = (lo + hi) >> 1;
                if st[mid as usize].start <= beat + 1e-3 {
                    i = mid;
                    lo = mid + 1;
                } else {
                    hi = mid - 1;
                }
            }
            if i >= 0 {
                move_cursor(i as usize);
            }
            playing.try_get_untracked().is_some()
        })));
    });
    on_cleanup(move || {
        for b in [reloj_bucle, cursor_bucle] {
            if let Some(Some(b)) = b.try_get_value() {
                b.parar();
            }
        }
    });

    /* ---------- Práctica nota a nota con el micro (Partitura y Tablatura) ---------- */
    let on_analysis = move |a: &FrameAnalysis, t: f64| {
        let Some(Some(st)) = follower.try_update_value(|f| f.as_mut().map(|f| f.update(a, t))) else { return };
        if st.advanced || st.status != FollowStatus::Waiting {
            status.set(status_name(st.status));
            heard.set(st.heard.clone());
        }
        if st.advanced {
            step_index.set(st.index);
            move_cursor(st.index);
            if let (Some(s), Some(o)) = (steps.get_untracked().get(st.index), obra.get_untracked()) {
                pos.set_value(o.reloj.sec_at(s.start));
            }
        }
    };
    let input = entrada::Entrada::new(None, move || listen_de(instrument.get_untracked()), on_analysis);

    let start_practice = move |from: usize| {
        stop_playback();
        let st = steps.get_untracked();
        let mut f = ScoreFollower::new((*st.0).clone(), FollowOptions { instrument: Some(listen_de(instrument.get_untracked())), any_octave: Some(any_octave.get_untracked()) });
        f.go_to(from as f64);
        follower.set_value(Some(f));
        step_index.set(from);
        status.set("waiting");
        heard.set(vec![]);
        practicing.set(true);
        if let Some(o) = osmd.get_value() {
            let _ = js::call(&js::get(&o, "cursor"), "reset", &[]);
        }
        cursor_at.set_value(-1);
        last_line.set_value(-1.0);
        move_cursor(from);
        if let (Some(s), Some(o)) = (st.get(from), obra.get_untracked()) {
            pos.set_value(o.reloj.sec_at(s.start));
        }
        if !input.listening.get_untracked() {
            leptos::task::spawn_local(input.start());
        }
    };
    let stop_practice = move || {
        input.stop();
        practicing.set(false);
    };

    // Al salir de la obra o de la pestaña: se para todo.
    let active = Memo::new(move |_| ctx.tab.get() == "sheets");
    let abierta = Memo::new(move |_| open_id.get().is_some());
    Effect::new(move |_| {
        if active.get() && abierta.get() {
            return;
        }
        follower.set_value(None);
        practicing.set(false);
        input.stop();
        stop_playback();
    });
    Effect::new(move |_| {
        if input.error.get().is_some() && practicing.get() {
            follower.set_value(None);
            practicing.set(false);
        }
    });
    // Cambiar de parte, mano o instrumento reinicia la práctica.
    Effect::new(move |_| {
        part.track();
        hand.track();
        instrument.track();
        any_octave.track();
        obra.track();
        follower.set_value(None);
        practicing.set(false);
        step_index.set(0);
        input.stop();
    });
    // Otra obra: desde el principio.
    Effect::new(move |_| {
        obra.track();
        stop_playback();
        pos.set_value(0.0);
        pos_label.set(0.0);
    });

    /* ---------- Lo que ven Piano y Tablatura ---------- */
    let fall_notes = Memo::new(move |_| {
        let Some(o) = obra.get() else { return vec![] };
        let p = part.get();
        let two_staves = o.score.parts.get(p).map(|x| x.staves).unwrap_or(1.0) >= 2.0;
        sounding_notes(&o.score, p)
            .into_iter()
            .map(|n| Nota {
                s: o.reloj.sec_at(n.start),
                e: o.reloj.sec_at(n.end),
                m: n.midi,
                v: 0.8,
                hand: two_staves.then_some(if n.staff == 2.0 { 0 } else { 1 }),
            })
            .collect::<Vec<_>>()
    });
    let hay_caida = Memo::new(move |_| !fall_notes.with(|n| n.is_empty()));
    let tab_tuning = Memo::new(move |_| {
        let i = instrument.get();
        match i {
            "violin" | "bass" | "ukulele" | "charango" => i,
            _ => {
                let t = tuning_of(&my_inst.get());
                if t == "guitar" || i == "acoustic" || i == "electric" {
                    "guitar"
                } else {
                    t
                }
            }
        }
    });
    let tab_events = Memo::new(move |_| {
        let Some(o) = obra.get() else { return Vec::<TabEvent>::new() };
        let staves = piano_hand();
        let down = octave_down.get();
        let ev: Vec<TabEvent> = score_events(&o.score, part.get(), staves.as_deref())
            .into_iter()
            .map(|mut e| {
                if down {
                    e.midis = e.midis.iter().map(|m| m - 12.0).collect();
                }
                e
            })
            .collect();
        uniform_events(&o.score, &ev, o.reloj.beats_per_bar)
    });

    let send_progression = move || {
        let Some(o) = obra.get_untracked() else { return };
        let titulo = if o.breakdown.title.is_empty() { open_meta.get_untracked().map(|m| texto(&m, "title")).unwrap_or_default() } else { o.breakdown.title.clone() };
        let v = js::obj(&[
            ("title", format!("Acordes de «{titulo}»").into()),
            ("chords", js::to_js(&o.breakdown.progression)),
            ("pending", true.into()),
        ]);
        if let Ok(s) = js_sys::JSON::stringify(&v) {
            js::storage_set(SHARED_PROGRESSION_KEY, &String::from(s));
        }
        ctx.ir("progressions");
    };

    /* Manda la parte (o la mano) a Tablaturas para editarla y guardarla. */
    let open_as_tab = move || {
        let Some(o) = obra.get_untracked() else { return };
        let beats = o.breakdown.time_signature.split('/').next().map(js_number).unwrap_or(f64::NAN);
        let titulo = if !o.breakdown.title.is_empty() {
            o.breakdown.title.clone()
        } else {
            open_meta.get_untracked().map(|m| texto(&m, "title")).filter(|t| !t.is_empty()).unwrap_or_else(|| "Partitura".into())
        };
        let events = score_events(&o.score, part.get_untracked(), piano_hand().as_deref());
        let req = js::obj(&[
            ("title", titulo.into()),
            ("events", js::to_js(&events)),
            ("beats", (if beats != 0.0 && !beats.is_nan() { beats } else { 4.0 }).into()),
            ("tempo", o.breakdown.tempo.into()),
            ("tuningId", tab_tuning.get_untracked().into()),
            ("returnTo", "sheets".into()),
        ]);
        if let Ok(s) = js_sys::JSON::stringify(&req) {
            js::storage_set(TAB_REQUEST_KEY, &String::from(s));
        }
        ctx.ir("tabs");
    };

    let import_desktop = move || {
        let b = bridge.get_value();
        leptos::task::spawn_local(async move {
            let Ok(r) = js::call_async(&b, "importDesktop", &[]).await else { return };
            let r = js::to_js_value(&r);
            let folders: Vec<String> = r.get("folders").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect()).unwrap_or_default();
            let count = r.get("count").and_then(Value::as_f64).unwrap_or(0.0);
            let already = r.get("already").and_then(Value::as_f64);
            let nombres = folders.iter().map(|f| f.rsplit('\\').next().unwrap_or("").to_string()).collect::<Vec<_>>().join(", ");
            notice.try_set(Some(if !folders.is_empty() {
                if count != 0.0 {
                    format!(
                        "Añadidas {} partituras nuevas de {nombres}{}. Se leen de una en una (unos 25 s por página); puedes seguir usando la app.",
                        num(count),
                        match already {
                            Some(a) if a != 0.0 => format!(" ({} ya estaban)", num(a)),
                            _ => String::new(),
                        }
                    )
                } else {
                    format!("No hay partituras nuevas: las {} de {nombres} ya estaban en la biblioteca.", num(already.unwrap_or(0.0)))
                }
            } else {
                "No encontré carpetas de partituras en el escritorio (deben llamarse \"Partituras…\").".into()
            }));
        });
    };
    let llamar = move |metodo: &'static str, id: String| {
        let b = bridge.get_value();
        leptos::task::spawn_local(async move {
            let _ = js::call_async(&b, metodo, &[id.into()]).await;
        });
    };
    let quitar = move |id: String| {
        let b = bridge.get_value();
        leptos::task::spawn_local(async move {
            if let Err(e) = js::call_async(&b, "remove", &[id.into()]).await {
                let t = if let Some(err) = e.dyn_ref::<js_sys::Error>() {
                    let m: String = err.message().into();
                    String::from(js_sys::JsString::from(m).replace_by_pattern(&js_sys::RegExp::new(r"^Error invoking remote method '[^']+': (Error: )?", ""), ""))
                } else {
                    e.as_string().unwrap_or_default()
                };
                notice.try_set(Some(t));
            }
        });
    };

    /* ============================ Biblioteca ============================ */
    let biblioteca = move || {
        let working = move || library.with(|l| l.iter().filter(|m| matches!(texto(m, "status").as_str(), "converting" | "pending")).count());
        view! {
            <div class="panel sheet-panel">
                <div class="lib-head">
                    <div>
                        <h2>"Partituras"</h2>
                        <p class="hint" style="margin: 0">
                            "PDF, foto o MusicXML convertidos en notas. Al abrir una se ve como partitura, piano, tablatura o acordes, con un solo ▶."
                        </p>
                    </div>
                    <div class="spacer"></div>
                    <button class="btn" on:click=move |_| { let _ = js::call(&bridge.get_value(), "add", &[]); }>"＋ Añadir partitura"</button>
                    <button class="btn ghost" on:click=move |_| import_desktop()>"Importar del escritorio"</button>
                    <button class="btn ghost" on:click=move |_| { let _ = js::call(&bridge.get_value(), "reveal", &[]); } title="Lo que dejes en esta carpeta se lee solo">"Carpeta"</button>
                </div>
                {move || tools.get().filter(|t| !t.get("audiveris").and_then(Value::as_bool).unwrap_or(false)).map(|_| view! {
                    <p class="notice-warn">"Falta el lector de PDF (Audiveris): solo se pueden abrir archivos MusicXML."</p>
                })}
                {move || notice.get().map(|n| view! { <p class="muted" style="font-size: 13px">{n}</p> })}
                <div class="lib-filters">
                    <div class="seg seg-small" role="group" aria-label="Qué partituras">
                        <button class=move || if only_mine.get() { "active" } else { "" } on:click=move |_| only_mine.set(true)>
                            <InstIcon id=Signal::derive(move || my_inst.get()) />
                            {move || format!(" Para {}", info(&my_inst.get()).label.to_lowercase())}
                        </button>
                        <button class=move || if !only_mine.get() { "active" } else { "" } on:click=move |_| only_mine.set(false)>{move || format!("Todas ({})", library.with(|l| l.len()))}</button>
                    </div>
                    {move || { let w = working(); (w > 0).then(|| view! {
                        <span class="muted" style="font-size: 13px">{format!("Leyendo {w} partitura{}…", if w > 1 { "s" } else { "" })}</span>
                    }) }}
                    <div class="spacer"></div>
                    <input type="text" placeholder="Buscar obra o compositor…" prop:value=move || filter.get() on:input=move |e| filter.set(event_target_value(&e)) style="width: 240px" />
                </div>
                {move || {
                let inst = my_inst.get();
                version.track();
                let f = filter.get().to_lowercase();
                let mine = only_mine.get();
                let lib = library.get();
                let total = lib.len();
                let shown: Vec<Value> = lib
                    .iter()
                    .filter(|m| (f.is_empty() || texto(m, "title").to_lowercase().contains(&f)) && (!mine || tags_of(m).contains(&inst)))
                    .cloned()
                    .collect();
                view! {
                <div class="lib-grid">
                    {shown.is_empty().then(|| view! {
                        <p class="muted">{if total > 0 { "Ninguna coincide. Prueba con «Todas»." } else { "Aún no hay partituras. Pulsa «＋ Añadir partitura»." }}</p>
                    })}
                    {shown.into_iter().map(|m| {
                        let (name, composer, tag) = split_title(&texto(&m, "title"));
                        let insts = tags_of(&m);
                        let id = texto(&m, "id");
                        let st = texto(&m, "status");
                        let title = texto(&m, "title");
                        let failed: Vec<String> = m.get("failedPages").and_then(Value::as_array).map(|a| a.iter().map(|x| x.as_f64().map(num).unwrap_or_else(|| x.to_string())).collect()).unwrap_or_default();
                        let error = m.get("error").and_then(Value::as_str).filter(|e| !e.is_empty()).map(String::from);
                        let estado = if st == "converting" {
                            let p = texto(&m, "progress");
                            if p.is_empty() { status_text(&st).to_string() } else { p }
                        } else if st == "ready" {
                            if failed.is_empty() { "Abrir".to_string() } else { format!("Falta la página {}", failed.join(", ")) }
                        } else {
                            status_text(&st).to_string()
                        };
                        let fallo = if st == "failed" { error.map(|e| format!(" · {e}")).unwrap_or_default() } else { String::new() };
                        let (id1, id2, id3, id4) = (id.clone(), id.clone(), id.clone(), id.clone());
                        view! {
                            <div class=format!("lib-card status-{st}")>
                                <button class="lib-card-main" on:click=move |_| open_item(id1.clone()) disabled=st != "ready" title=texto(&m, "source")>
                                    <span class="lib-card-icons">
                                        {if insts.is_empty() {
                                            view! { <span class="lib-any">{if st == "ready" { "Instrumento sin reconocer" } else { "" }}</span> }.into_any()
                                        } else {
                                            insts.into_iter().take(3).map(|i| view! { <InstIcon id=i /> }).collect_view().into_any()
                                        }}
                                    </span>
                                    <strong>{name}</strong>
                                    <span class="muted">{composer}{if tag.is_empty() { String::new() } else { format!(" · {tag}") }}</span>
                                    <span class=format!("lib-status {st}")>{estado}{fallo}</span>
                                </button>
                                <div class="lib-card-actions">
                                    {(st == "failed").then(|| view! { <button class="btn ghost small" on:click=move |_| llamar("retry", id2.clone())>"Reintentar"</button> })}
                                    <button class="btn ghost small" on:click=move |_| llamar("openOriginal", id3.clone()) title="Abrir el archivo original">"Original"</button>
                                    <button class="btn ghost small" on:click=move |_| quitar(id4.clone()) aria-label=format!("Quitar {title}")>"×"</button>
                                </div>
                            </div>
                        }
                    }).collect_view()}
                </div>
                }
                }}
            </div>
        }
    };

    /* ============================ Obra abierta ============================ */
    let b_ = move || obra.get();
    let back_label = move || {
        let inf = info(&my_inst.get());
        match return_to.get().as_deref() {
            Some("videos") => "← Volver al vídeo".to_string(),
            Some("works") => format!("← Obras {}", inf.of),
            _ if return_song.get().is_some() => "← Volver a la canción".to_string(),
            _ => "← Partituras".to_string(),
        }
    };
    let views = move || {
        let hay_acordes = obra.with(|o| o.as_ref().is_some_and(|o| !o.breakdown.progression.is_empty()));
        views_of(&my_inst.get()).iter().copied().filter(|v| *v != "chords" || hay_acordes).collect::<Vec<_>>()
    };
    let pianistica = move || obra.with(|o| o.as_ref().and_then(|o| o.score.parts.get(part.get()).map(|p| p.staves)).unwrap_or(1.0) >= 2.0);

    let cabecera = move || {
        view! {
            <div class="work-head">
                <div class="work-head-row">
                    <button class="btn small" on:click=move |_| go_back()>{back_label}</button>
                    <div class="work-title">
                        <strong>{move || obra.with(|o| o.as_ref().map(|o| o.breakdown.title.clone()).filter(|t| !t.is_empty())).or_else(|| open_meta.get().map(|m| texto(&m, "title"))).unwrap_or_default()}</strong>
                        {move || obra.with(|o| o.as_ref().map(|o| o.breakdown.composer.clone()).filter(|c| !c.is_empty())).map(|c| view! { <span class="muted">{c}</span> })}
                    </div>
                    <div class="spacer"></div>
                    {move || b_().map(|o| {
                        let b = &o.breakdown;
                        view! {
                            <div class="work-chips">
                                <span>{b.key_name.clone()}</span>
                                <span>{b.time_signature.clone()}</span>
                                <span>{format!("{} BPM{}", b.tempo.round(), if b.tempo_written { "" } else { "*" })}</span>
                                <span title=b.difficulty_text>{"★".repeat(b.difficulty)}<i>{"★".repeat(5usize.saturating_sub(b.difficulty))}</i></span>
                            </div>
                        }
                    })}
                </div>
                <Show when=move || obra.with(|o| o.is_some())>
                    <div class="work-head-row">
                        <div class="seg" role="tablist" aria-label="Vista">
                            {move || views().into_iter().map(|v| view! {
                                <button role="tab" aria-selected=move || (view_.get() == v).to_string() class=move || if view_.get() == v { "active" } else { "" } on:click=move |_| view_.set(v)>{view_label(v)}</button>
                            }).collect_view()}
                        </div>
                        <div class="spacer"></div>
                        {move || {
                            let partes: Vec<String> = obra.with(|o| o.as_ref().map(|o| o.score.parts.iter().enumerate().map(|(i, p)| if p.name.is_empty() { format!("Parte {}", i + 1) } else { p.name.clone() }).collect()).unwrap_or_default());
                            (partes.len() > 1).then(|| view! {
                                <select prop:value=move || part.get().to_string() on:change=move |e| part.set(event_target_value(&e).parse().unwrap_or(0)) aria-label="Parte que tocas" title="La parte que se ve en Piano y Tablatura y la que practicas">
                                    {partes.into_iter().enumerate().map(|(i, n)| view! { <option value=i.to_string() selected=move || part.get() == i>{n}</option> }).collect_view()}
                                </select>
                            })
                        }}
                        <Show when=move || pianistica() && view_.get() != "piano">
                            <select prop:value=move || hand.get() on:change=move |e| hand.set(match event_target_value(&e).as_str() { "right" => "right", "left" => "left", _ => "both" }) aria-label="Mano">
                                <option value="both" selected=move || hand.get() == "both">"Las dos manos"</option>
                                <option value="right" selected=move || hand.get() == "right">"Mano derecha"</option>
                                <option value="left" selected=move || hand.get() == "left">"Mano izquierda"</option>
                            </select>
                        </Show>
                        <div class="work-transport">
                            <button class="tb-icon" on:click=move |_| seek(0.0) title="Al principio" aria-label="Al principio">"⏮"</button>
                            <button class="btn small work-play" on:click=move |_| toggle_play() disabled=move || practicing.get()>{move || if playing.get() { "❚❚ Pausa" } else { "▶ Escuchar" }}</button>
                            <span class="work-time">{move || fmt(pos_label.get())}" / "{move || fmt(obra.with(|o| o.as_ref().map(|o| o.reloj.total).unwrap_or(0.0)))}</span>
                            <select prop:value=move || num(rate.get()) on:change=move |e| rate.set(event_target_value(&e).parse().unwrap_or(1.0)) aria-label="Velocidad" title="Velocidad (no cambia el tono)">
                                {[0.5_f64, 0.75, 1.0, 1.25].into_iter().map(|r| view! {
                                    <option value=num(r) selected=move || rate.get() == r>{if r == 1.0 { "Velocidad normal".to_string() } else { format!("{} %", (r * 100.0).round()) }}</option>
                                }).collect_view()}
                            </select>
                        </div>
                    </div>
                </Show>
                {move || (obra.with(|o| o.is_none()) && load_error.get().is_none()).then(|| {
                    let meta = open_meta.get();
                    let cuerpo = match meta {
                        Some(m) if texto(&m, "status") != "ready" => {
                            let st = texto(&m, "status");
                            let t = status_text(&st);
                            let t = if t.is_empty() { st.clone() } else { t.to_string() };
                            let err = m.get("error").and_then(Value::as_str).filter(|e| !e.is_empty()).map(|e| format!(": {e}")).unwrap_or_default();
                            let id = texto(&m, "id");
                            view! {
                                {t}{err}
                                {(st == "failed").then(|| view! { <button class="btn ghost small" style="margin-left: 8px" on:click=move |_| llamar("retry", id.clone())>"Reintentar"</button> })}
                            }.into_any()
                        }
                        None if !library.with(|l| l.is_empty()) => "Esta partitura ya no está en la biblioteca.".into_any(),
                        _ => "Abriendo…".into_any(),
                    };
                    view! { <p class="muted" style="margin: 6px 0 0">{cuerpo}</p> }
                })}
            </div>
        }
    };

    let practica = move || {
        let step = move || {
            let st = steps.get();
            st.get(step_index.get()).cloned()
        };
        let hard = move || {
            step_index.track();
            status.track();
            heard.track();
            practicing.track();
            follower.with_value(|f| f.as_ref().map(|f| f.hardest_measures(3)).unwrap_or_default())
        };
        let finished = move || practicing.get() && step_index.get() >= steps.with(|s| s.len()) && steps.with(|s| !s.is_empty());
        view! {
            <div class="card work-practice">
                <div class="row">
                    <strong>"Practicar nota a nota"</strong>
                    <select prop:value=move || instrument.get() on:change=move |e| { let v = event_target_value(&e); if let Some(i) = PRACTICE_INSTRUMENTS.iter().find(|x| **x == v) { instrument.set(i); } } aria-label="Instrumento">
                        {PRACTICE_INSTRUMENTS.into_iter().map(|i| view! { <option value=i selected=move || instrument.get() == i>{etiqueta_practica(i)}</option> }).collect_view()}
                    </select>
                    <label class="muted" style="font-size: 13px; display: inline-flex; gap: 6px; align-items: center">
                        <input type="checkbox" prop:checked=move || any_octave.get() on:change=move |e| any_octave.set(event_target_checked(&e)) />
                        "Vale cualquier octava"
                    </label>
                    <Show when=move || octave_down.get()>
                        <span class="muted" style="font-size: 12px">"La guitarra suena una octava más grave de lo escrito."</span>
                    </Show>
                    <div class="spacer"></div>
                    {move || if practicing.get() {
                        view! { <button class="btn ghost" on:click=move |_| stop_practice()>"■ Parar"</button> }.into_any()
                    } else {
                        view! { <button class="btn" on:click=move |_| start_practice(0) disabled=move || steps.with(|s| s.is_empty())>"🎤 Empezar a practicar"</button> }.into_any()
                    }}
                </div>
                {move || input.error.get().map(|e| view! { <p class="notice-warn">{e}</p> })}
                {move || practicing.get().then(step).flatten().map(|s| {
                    let total = steps.with(|x| x.len());
                    let inst = instrument.get();
                    let st = status.get();
                    let objetivo = s.midis.iter().map(|m| note_name(*m)).collect::<Vec<_>>().join(" · ");
                    let donde = if s.midis.len() == 1 { where_to_play(s.midis[0], inst) } else { format!("{} notas a la vez", s.midis.len()) };
                    let toca = if s.midis.len() == 1 { "esta nota" } else { "estas notas" };
                    view! {
                        <div class=format!("sheet-now status-{st}") aria-live="polite">
                            <div>
                                <span class="listen-eyebrow">{format!("Compás {} · {} de {}", s.label, step_index.get() + 1, total)}</span>
                                <span class="sheet-target">{objetivo}</span>
                                <span class="muted">{donde}</span>
                            </div>
                            <div class="sheet-verdict">
                                {(st == "wrong").then(|| {
                                    let h = heard.get().iter().map(|m| note_name(*m)).collect::<Vec<_>>().join(" · ");
                                    view! { <span class="bad">{format!("✕ Sonó {}: prueba otra vez", if h.is_empty() { "otra nota".to_string() } else { h })}</span> }
                                })}
                                {(st == "correct").then(|| view! { <span class="good">"✓ ¡Bien!"</span> })}
                                {(st == "waiting").then(|| view! { <span class="muted">{format!("Toca {toca}…")}</span> })}
                                <div class="listen-meter" style="width: 160px; margin-top: 6px">
                                    <SmoothFill value=Signal::derive(move || (input.peak_db.get() + 60.0) / 60.0) />
                                </div>
                            </div>
                        </div>
                    }
                })}
                <Show when=finished>
                    <p class="good" style="font-size: 18px">"✓ ¡Terminaste la pieza!"</p>
                </Show>
                {move || {
                    let h = hard();
                    (practicing.get() && !h.is_empty()).then(|| view! {
                        <div class="row" style="margin-top: 10px">
                            <span class="muted" style="font-size: 13px">"Te cuestan:"</span>
                            {h.into_iter().map(|m| {
                                let medida = m.measure;
                                view! {
                                    <button class="btn ghost small" on:click=move |_| start_practice(steps.with_untracked(|s| s.iter().position(|x| x.measure == medida).unwrap_or(0)))>
                                        {format!("Compás {} ({} fallo{})", m.label, num(m.errors), if m.errors == 1.0 { "" } else { "s" })}
                                    </button>
                                }
                            }).collect_view()}
                        </div>
                    })
                }}
                <Show when=move || !practicing.get()>
                    <p class="muted" style="font-size: 13px; margin: 6px 0 0">"La marca no avanza hasta que suena bien la nota (o el acorde) que toca."</p>
                </Show>
            </div>
        }
    };

    let gp: Rc<dyn Fn() -> f64> = Rc::new(get_position);
    let gp = StoredValue::new_local(gp);
    let vistas = move || {
        view! {
            <Show when=move || matches!(view_.get(), "sheet" | "tab")>{practica}</Show>

            // La partitura sigue montada aunque se vea otra vista: así no se vuelve a dibujar ni pierde su cursor.
            <div class="work-sheet" style=move || if view_.get() == "sheet" { "" } else { "display: none" }>
                <div class="row work-sheet-bar">
                    <span class="muted" style="font-size: 13px">"Tamaño"</span>
                    <button class="btn ghost small" on:click=move |_| zoom.update(|z| *z = 0.4f64.max(((*z - 0.1) * 100.0).round() / 100.0))>"−"</button>
                    <button class="btn ghost small" on:click=move |_| zoom.update(|z| *z = 1.6f64.min(((*z + 0.1) * 100.0).round() / 100.0))>"＋"</button>
                    <span class="muted" style="font-size: 12px">"La partitura se desplaza sola, renglón a renglón, mientras suena."</span>
                </div>
                <div class="sheet-box" node_ref=sheet_box>
                    <div class="sheet-view" node_ref=sheet_ref></div>
                </div>
            </div>

            {move || (view_.get() == "piano").then(|| {
                if !hay_caida.get() {
                    return view! { <p class="muted">"Esta parte no tiene notas."</p> }.into_any();
                }
                let bars: Vec<(f64, f64)> = obra.with_untracked(|o| o.as_ref().map(|o| o.reloj.bars.iter().map(|b| (b.start, b.end)).collect()).unwrap_or_default());
                view! {
                    <PianoFall notes=fall_notes bars get_position=gp.get_value() playing=playing on_toggle_play=Callback::new(move |_| toggle_play()) rate=rate />
                }.into_any()
            })}

            {move || (view_.get() == "tab").then(|| {
                let o = obra.get()?;
                let tun = tab_tuning.get();
                let ev = tab_events.get();
                let nombre = match tun { "guitar" => "guitarra", "bass" => "bajo", "violin" => "violín (cuerda · semitonos)", t => t };
                Some(view! {
                    <div class="card work-tab">
                        <div class="row" style="margin-bottom: 8px">
                            <strong>{format!("Tablatura de {nombre}")}</strong>
                            <span class="muted" style="font-size: 13px">"Pulsa un compás para ir ahí."</span>
                            <div class="spacer"></div>
                            <button class="btn ghost small" on:click=move |_| open_as_tab() title="Para editarla, imprimirla o guardarla">"Editar en Tablaturas"</button>
                        </div>
                        {if ev.is_empty() {
                            view! { <p class="muted">"Esta parte no tiene notas."</p> }.into_any()
                        } else {
                            view! {
                                <FollowTab events=ev tuning_id=tun.to_string() bars=o.reloj.bars.clone() get_position=gp.get_value()
                                    on_seek=Callback::new(move |t| seek(t)) beats_per_bar=o.reloj.beats_per_bar />
                            }.into_any()
                        }}
                    </div>
                })
            }).flatten()}

            {move || (view_.get() == "chords").then(|| {
                let o = obra.get()?;
                let b = &o.breakdown;
                let prog = b.progression.iter().take(16).map(chord_symbol).collect::<Vec<_>>().join(" – ");
                let mas = if b.progression.len() > 16 { "…" } else { "" };
                let acordes = b.chords.iter().map(|c| {
                    let t = o.reloj.sec_at(c.start);
                    view! {
                        <button class="sheet-chord" title=format!("Compás {}", c.label) on:click=move |_| seek(t)>
                            <small>{c.label.clone()}</small>
                            {c.chord.as_ref().map(chord_symbol).unwrap_or_else(|| "·".into())}
                        </button>
                    }
                }).collect_view();
                Some(view! {
                    <div class="card">
                        <div class="row">
                            <strong>"Acordes por compás"</strong>
                            <span class="muted" style="font-size: 13px">"Pulsa uno para escuchar desde ahí."</span>
                            <div class="spacer"></div>
                            <button class="btn small" on:click=move |_| send_progression()>"Tocarlos en Progresiones"</button>
                        </div>
                        <div class="sheet-chords" style="margin-top: 10px">{acordes}</div>
                        <p class="muted" style="font-size: 13px; margin: 10px 0 0">{format!("Progresión: {prog}{mas}")}</p>
                        <p class="muted" style="font-size: 12px; margin: 6px 0 0">"Se deducen de las notas escritas: en una melodía sola son una sugerencia de armonía."</p>
                    </div>
                })
            }).flatten()}

            {move || (view_.get() == "info").then(|| {
                let o = obra.get()?;
                let b = &o.breakdown;
                let caben = b.fits.iter().filter(|f| f.outside == 0).map(|f| f.label).collect::<Vec<_>>().join(", ");
                let fuera: Vec<String> = b.fits.iter().filter(|f| f.outside > 0).map(|f| format!("{} ({} notas)", f.label, f.outside)).collect();
                let partes = b.parts.iter().enumerate().map(|(i, p)| {
                    let nombre = if p.name.is_empty() { format!("Parte {}", i + 1) } else { p.name.clone() };
                    let rango = match (p.low, p.high) {
                        (Some(l), Some(h)) => format!(", de {} a {}", note_name(l), note_name(h)),
                        _ => String::new(),
                    };
                    view! {
                        <li><b>{nombre}</b>{if p.staves > 1.0 { " · dos pentagramas (dos manos)" } else { "" }}{format!(" · {} notas{rango}", p.notes)}</li>
                    }
                }).collect_view();
                let id = open_meta.get_untracked().map(|m| texto(&m, "id")).unwrap_or_default();
                Some(view! {
                    <div class="card">
                        <div class="sheet-facts">
                            <span><b>"Tonalidad"</b>{b.key_name.clone()}</span>
                            <span><b>"Compás"</b>{format!("{}{}", b.time_signature, if b.meter_corrected { " (corregido)" } else { "" })}</span>
                            <span><b>"Tempo"</b>{format!("{} BPM{}", b.tempo.round(), if b.tempo_written { "" } else { " (supuesto)" })}</span>
                            <span><b>"Duración"</b>{fmt(o.reloj.total)}</span>
                            <span><b>"Compases"</b>{b.measures}</span>
                            <span><b>"Notas"</b>{b.notes}</span>
                            <span><b>"Dificultad"</b>{format!("{}{} {}", "★".repeat(b.difficulty), "☆".repeat(5usize.saturating_sub(b.difficulty)), b.difficulty_text)}</span>
                        </div>
                        <h4 style="margin: 14px 0 6px">"Partes"</h4>
                        <ul class="work-parts">{partes}</ul>
                        <h4 style="margin: 14px 0 6px">"¿Con qué se puede tocar?"</h4>
                        <p class="muted" style="font-size: 13px; margin: 0">
                            {format!("Cabe entera en: {}", if caben.is_empty() { "—".to_string() } else { caben })}
                            {(!fuera.is_empty()).then(|| format!(" · se sale del registro en {}: al practicar marca «Vale cualquier octava».", fuera.join(", ")))}
                        </p>
                        <div class="row" style="margin-top: 12px">
                            <button class="btn ghost small" on:click=move |_| llamar("openOriginal", id.clone())>"Abrir el original"</button>
                        </div>
                    </div>
                })
            }).flatten()}
        }
    };

    let obra_abierta = move || {
        view! {
            <div class="panel sheet-panel sheet-work">
                {cabecera}
                {move || load_error.get().map(|e| view! { <p class="notice-warn">{e}</p> })}
                <Show when=move || obra.with(|o| o.is_some())>{vistas}</Show>
            </div>
        }
    };

    view! {
        <Show when=move || abierta.get() fallback=biblioteca>{obra_abierta}</Show>
    }
    .into_any()
}
