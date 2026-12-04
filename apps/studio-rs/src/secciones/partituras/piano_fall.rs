//! `PianoFall` (apps/studio/src/components/PianoFall.tsx) para «Partituras»: las notas caen hacia su tecla.
//!  - «Ver con la canción»: sigue el reloj de la obra.
//!  - «Practicar»: reloj propio que se detiene en cada acorde de la mano elegida hasta que lo tocas.
//!  - «Tocar a tempo»: las notas no esperan; puntos por tocar a tiempo.
//! Aquí se usa como en SheetPanel: notas escritas (`exact`), reloj propio al practicar (`ownClock`), sin grabación.
//! El teclado MIDI compartido sigue en JS (`imelodyIslands.midiTeclado`); el micrófono, por `afinador.start`.
use std::cell::RefCell;
use std::collections::HashMap;
use std::f64::consts::PI;
use std::rc::Rc;

use imelody_core::analysis::listen::ListenInstrument;
use imelody_core::analysis::piano_practice::{piano_grade_label, MicPianoEar, PianoGrade, PianoResult, PianoScorer, PianoStep, PressResult};
use imelody_core::theory::note::{from_midi, note_to_string};
use leptos::html;
use leptos::prelude::*;
use serde_json::Value;
use wasm_bindgen::{JsCast, JsValue};

use super::entrada::Entrada;
use super::util::{ahora, bucle_del_componente, en_pantalla, SmoothFill};
use crate::js;

/// Segundos que se ven antes de que una nota llegue al teclado.
const LOOKAHEAD: f64 = 3.0;
/// Por debajo del Do central, mano izquierda.
const SPLIT: f64 = 60.0;
const RIGHT: &str = "#a8c8e8";
const LEFT: &str = "#c8b8e0";
const OK: &str = "#a7e5d3";
/// El micro llega tarde: el fotograma de análisis y la tarjeta de sonido (s).
const MIC_LATENCY: f64 = 0.15;
/// La entrada del piano se recuerda aparte de la de la guitarra («Escuchar instrumento»).
const MIC_KEYS: (&str, &str) = ("imelody.piano.device", "imelody.piano.channel");

fn black(m: i32) -> bool {
    matches!(m.rem_euclid(12), 1 | 3 | 6 | 8 | 10)
}

fn grade_color(g: PianoGrade) -> &'static str {
    match g {
        PianoGrade::Perfecto => "#bfe3ff",
        PianoGrade::Genial => "#a7e5d3",
        PianoGrade::Bien => "#e3dcef",
        PianoGrade::Fallo => "#ff8a9a",
    }
}

/// Como en osu!: el juicio se ve como número (300 / 100 / 50) o una ✕.
fn grade_mark(g: PianoGrade) -> &'static str {
    match g {
        PianoGrade::Perfecto => "300",
        PianoGrade::Genial => "100",
        PianoGrade::Bien => "50",
        PianoGrade::Fallo => "✕",
    }
}

/// [inicio s, fin s, midi, fuerza] y, si se sabe, la mano (0 izquierda, 1 derecha).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Nota {
    pub s: f64,
    pub e: f64,
    pub m: f64,
    pub v: f64,
    pub hand: Option<u8>,
}

fn hand_of(n: &Nota) -> u8 {
    n.hand.unwrap_or(if n.m >= SPLIT { 1 } else { 0 })
}

fn in_hand(n: &Nota, h: &str) -> bool {
    h == "both" || (if h == "right" { hand_of(n) == 1 } else { hand_of(n) == 0 })
}

fn storage_get(k: &str) -> Option<String> {
    js::storage_get(k)
}

fn locale_es(x: f64) -> String {
    js_sys::Number::from(x).to_locale_string("es").as_string().unwrap_or_default()
}

fn note_str(m: i32) -> String {
    note_to_string(&from_midi(m, false))
}

/* ---------------- Teclado MIDI compartido (como en Progresiones y Melodías) ---------------- */

#[derive(Clone, Default, PartialEq)]
struct Teclado {
    status: String,
    ports: Vec<Value>,
    device_label: Option<String>,
    held: Vec<i32>,
    sustain: bool,
}

fn held_de(v: &Value) -> Vec<i32> {
    v.get("held").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_i64).map(|m| m as i32).collect()).unwrap_or_default()
}

fn usar_teclado(nota: impl Fn(Value) + 'static) -> (RwSignal<Teclado>, StoredValue<JsValue, LocalStorage>) {
    let estado = RwSignal::new(Teclado { status: "idle".into(), ..Default::default() });
    let cbs = js::obj(&[
        (
            "estado",
            js::cb1(move |v| {
                let v = js::to_js_value(&v);
                estado.try_set(Teclado {
                    status: v.get("status").and_then(Value::as_str).unwrap_or("idle").to_string(),
                    ports: v.get("ports").and_then(Value::as_array).cloned().unwrap_or_default(),
                    device_label: v.get("deviceLabel").and_then(Value::as_str).map(String::from),
                    held: held_de(&v),
                    sustain: v.get("sustain").and_then(Value::as_bool).unwrap_or(false),
                });
            }),
        ),
        ("nota", js::cb1(move |v| nota(js::to_js_value(&v)))),
    ]);
    let puente = js::call(&js::islas(), "midiTeclado", &[cbs]).unwrap_or(JsValue::UNDEFINED);
    let puente = StoredValue::new_local(puente);
    on_cleanup(move || {
        if let Some(p) = puente.try_get_value() {
            let _ = js::call(&p, "cerrar", &[]);
        }
    });
    (estado, puente)
}

/// `MidiStatus compact`: punto de estado + nombre del aparato.
fn estado_midi(kb: RwSignal<Teclado>, puente: StoredValue<JsValue, LocalStorage>) -> impl IntoView {
    let datos = Memo::new(move |_| {
        let k = kb.get();
        let ocupado = k.ports.iter().any(|p| p.get("busy").and_then(Value::as_bool).unwrap_or(false));
        let aparato = k.status == "connected" && !k.ports.is_empty();
        let etiqueta = k.device_label.clone().unwrap_or_default();
        let (mut tono, mut texto, mut titulo) =
            ("off", "Conectar teclado MIDI".to_string(), "Conecta un teclado o controlador MIDI (por ejemplo, Arturia MiniLab 3).".to_string());
        match k.status.as_str() {
            "unsupported" => {
                texto = "MIDI no disponible".into();
                titulo = "Este navegador no soporta Web MIDI. Usa la app de escritorio, Chrome o Edge.".into();
            }
            "connecting" => texto = "Conectando MIDI…".into(),
            "denied" => {
                tono = "warn";
                texto = "MIDI sin permiso".into();
                titulo = "No se concedió acceso MIDI. Pulsa para volver a intentarlo.".into();
            }
            "connected" => {
                if !aparato {
                    tono = "warn";
                    texto = "Sin teclado MIDI".into();
                    titulo = "No se detecta ningún aparato. Conéctalo por USB: aparecerá aquí solo.".into();
                } else if ocupado {
                    tono = "warn";
                    texto = format!("{etiqueta} en uso por otro programa");
                    titulo = "Otro programa (por ejemplo, FL Studio) tiene abierto el puerto MIDI. Ciérralo o desactiva el puerto allí.".into();
                } else {
                    tono = "on";
                    texto = format!("{etiqueta} conectado");
                    titulo = k
                        .ports
                        .iter()
                        .map(|p| {
                            let nombre = p.get("name").and_then(Value::as_str).unwrap_or("");
                            let principal = p.get("main").and_then(Value::as_bool).unwrap_or(false);
                            format!("{nombre}{}", if principal { " (principal)" } else { "" })
                        })
                        .collect::<Vec<_>>()
                        .join(" · ");
                }
            }
            _ => {}
        }
        let pulsable = k.status == "idle" || k.status == "denied";
        (tono, texto, titulo, pulsable, aparato && k.sustain)
    });
    view! {
        <button
            type="button"
            class=move || format!("midi-status {} compact", datos.get().0)
            on:click=move |_| {
                if datos.get_untracked().3 {
                    let _ = js::call(&puente.get_value(), "conectar", &[]);
                }
            }
            disabled=move || !datos.get().3
            title=move || datos.get().2
            aria-live="polite"
        >
            <span class="midi-dot" aria-hidden="true"></span>
            <span class="midi-status-text">{move || datos.get().1}</span>
            {move || datos.get().4.then(|| view! { <span class="midi-tag">"Pedal"</span> })}
        </button>
    }
}

/* ---------------- Estado de la práctica ---------------- */

struct Popup {
    text: String,
    color: &'static str,
    born: f64,
    midi: i32,
}

struct Prac {
    t: f64,
    pos: f64,
    step: usize,
    played: Vec<i32>,
    auto_idx: usize,
    ok_flash: f64,
    scorer: PianoScorer,
    ear: MicPianoEar,
    /// Lo que la app está haciendo sonar (la otra mano) y hasta cuándo: el micro no debe contarlo.
    app_sounding: HashMap<i32, f64>,
    popups: Vec<Popup>,
    /// Lo que el micro oye (para verlo en el teclado): altura → cuándo.
    heard: Vec<(i32, f64)>,
}

#[derive(Clone, PartialEq, Default)]
struct Hud {
    done: usize,
    total: usize,
    waiting: Vec<i32>,
    finished: bool,
}

#[component]
pub fn PianoFall(
    /// Notas escritas: [inicio s, fin s, midi, fuerza] con su mano.
    #[prop(into)]
    notes: Signal<Vec<Nota>>,
    bars: Vec<(f64, f64)>,
    get_position: Rc<dyn Fn() -> f64>,
    #[prop(into)] playing: Signal<bool>,
    on_toggle_play: Callback<()>,
    #[prop(into)] rate: Signal<f64>,
) -> impl IntoView {
    let player = StoredValue::new_local(js::get(&js::islas(), "player"));
    let mode = RwSignal::new("watch");
    let summary = RwSignal::new(None::<PianoResult>);
    let hand = RwSignal::new("both");
    let speed = RwSignal::new(1.0_f64);
    let use_mic = RwSignal::new(false);
    let running = RwSignal::new(false);
    let hud = RwSignal::new(Hud::default());
    let fullscreen = RwSignal::new(false);
    let stage = NodeRef::<html::Div>::new();
    let canvas = NodeRef::<html::Canvas>::new();
    let on_screen = en_pantalla(stage);

    // Pantalla completa, como el karaoke.
    {
        let cb = js::cb0(move || {
            let fs = js::window().document().and_then(|d| d.fullscreen_element());
            let st = stage.get_untracked().map(|s| s.unchecked_into::<web_sys::Element>());
            fullscreen.try_set(fs.is_some() && fs == st);
        });
        let doc = js::window().document().expect("documento");
        let _ = doc.add_event_listener_with_callback("fullscreenchange", cb.unchecked_ref());
        let cb = StoredValue::new_local(cb);
        on_cleanup(move || {
            if let (Some(doc), Some(cb)) = (js::window().document(), cb.try_get_value()) {
                let _ = doc.remove_event_listener_with_callback("fullscreenchange", cb.unchecked_ref());
            }
        });
    }
    let toggle_fullscreen = move || {
        let Some(doc) = js::window().document() else { return };
        if doc.fullscreen_element().is_some() {
            doc.exit_fullscreen();
        } else if let Some(s) = stage.get_untracked() {
            let _ = s.request_fullscreen();
        }
    };

    // Con las notas cayendo, Dyli casi se congela (el piano necesita todos los fotogramas).
    let enfocado = StoredValue::new(false);
    let enfocar = move |on: bool| {
        if enfocado.get_value() != on {
            enfocado.set_value(on);
            let _ = js::call(&js::islas(), "mascotFocus", &[on.into()]);
        }
    };
    Effect::new(move |_| enfocar(running.get() || playing.get()));
    on_cleanup(move || {
        if enfocado.try_get_value() == Some(true) {
            let _ = js::call(&js::islas(), "mascotFocus", &[false.into()]);
        }
    });

    // Notas escritas, en orden.
    let sorted = Memo::new(move |_| {
        let mut v: Vec<Nota> = notes.get().into_iter().filter(|n| n.e > n.s).collect();
        v.sort_by(|a, b| {
            let d = a.s - b.s;
            let d = if d != 0.0 { d } else { a.m - b.m };
            d.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
        });
        v
    });
    /* Teclas visibles: de Do a Si, con margen, al menos tres octavas. */
    let keys = Memo::new(move |_| {
        let s = sorted.get();
        if s.is_empty() {
            return (48, 83);
        }
        let mut lo = s.iter().map(|n| n.m).fold(f64::INFINITY, f64::min) as i32 - 1;
        let mut hi = s.iter().map(|n| n.m).fold(f64::NEG_INFINITY, f64::max) as i32 + 1;
        lo -= lo.rem_euclid(12);
        hi += 11 - hi.rem_euclid(12);
        while hi - lo + 1 < 36 {
            if lo > 21 {
                lo -= 12;
            } else {
                hi += 12;
            }
        }
        (lo.max(21), hi.min(108))
    });
    let steps = Memo::new(move |_| {
        let h = hand.get();
        let mut out: Vec<PianoStep> = Vec::new();
        for n in sorted.get().iter() {
            if !in_hand(n, h) {
                continue;
            }
            match out.last_mut() {
                Some(last) if n.s - last.time < 0.06 => {
                    if !last.midis.contains(&(n.m as i32)) {
                        last.midis.push(n.m as i32);
                    }
                }
                _ => out.push(PianoStep { time: n.s, midis: vec![n.m as i32] }),
            }
        }
        out
    });

    /* ---------- Práctica: reloj propio que espera a cada acorde ---------- */
    let prac = Rc::new(RefCell::new(Prac {
        t: 0.0,
        pos: 0.0,
        step: 0,
        played: vec![],
        auto_idx: 0,
        ok_flash: 0.0,
        scorer: PianoScorer::new(vec![]),
        ear: MicPianoEar::new(),
        app_sounding: HashMap::new(),
        popups: vec![],
        heard: vec![],
    }));
    let prac_sv = StoredValue::new_local(prac.clone());
    // Para que terminar (que se decide en el bucle de dibujo) ocurra una sola vez.
    let running_ref = StoredValue::new(false);

    let reset_practice = move |from: f64| {
        let st = steps.get_untracked();
        let so = sorted.get_untracked();
        let total = prac_sv.with_value(|p| {
            let mut p = p.borrow_mut();
            p.t = 0f64.max(from - 1.5);
            p.pos = p.t;
            let first = st.iter().position(|s| s.time >= from - 0.01).unwrap_or(0);
            p.played.clear();
            let t = p.t;
            p.auto_idx = so.iter().position(|n| n.s >= t).unwrap_or(0);
            p.ok_flash = 0.0;
            // Solo cuenta desde donde empiezas.
            p.scorer = PianoScorer::new(st[first.min(st.len())..].to_vec());
            p.step = 0;
            p.ear.reset();
            p.app_sounding.clear();
            p.popups.clear();
            p.scorer.steps.len()
        });
        summary.set(None);
        hud.set(Hud { done: 0, total, waiting: vec![], finished: false });
    };
    Effect::new(move |_| {
        // Cambiar de modo o de mano a mitad: se para.
        steps.track();
        mode.track();
        running_ref.set_value(false);
        running.set(false);
        reset_practice(0.0);
    });

    let popup = move |p: &mut Prac, text: &str, color: &'static str, midi: i32| p.popups.push(Popup { text: text.into(), color, born: ahora(), midi });

    /* Una tecla pulsada (MIDI) o una nota oída (micro, sin octava fiable): se valora según el modo. */
    let input = move |m: i32, mic: bool, lag: f64| {
        if !running.get_untracked() {
            return;
        }
        let md = mode.get_untracked();
        prac_sv.with_value(|p| {
            let mut p = p.borrow_mut();
            let p = &mut *p;
            if md == "practice" {
                let Some(step) = p.scorer.steps.get(p.step).cloned() else { return };
                let matched = step.midis.iter().find(|&&x| if mic { (x - m) % 12 == 0 } else { x == m }).copied();
                if let Some(x) = matched {
                    if !p.played.contains(&x) {
                        p.played.push(x);
                    }
                } else if !mic {
                    p.scorer.wrong_while_waiting();
                    popup(p, "✕", grade_color(PianoGrade::Fallo), m);
                }
            } else if md == "play" {
                match p.scorer.press_at(p.pos - lag, m, mic) {
                    Some(PressResult::Graded { step, grade }) => {
                        let first = p.scorer.steps[step].midis[0];
                        popup(p, piano_grade_label(grade), grade_color(grade), first);
                    }
                    Some(PressResult::Wrong { .. }) => popup(p, "✕", grade_color(PianoGrade::Fallo), m),
                    None => {}
                }
            }
        });
    };
    let (midi, midi_puente) = usar_teclado(move |e| {
        if e.get("type").and_then(Value::as_str) == Some("on") {
            if let Some(m) = e.get("midi").and_then(Value::as_i64) {
                input(m as i32, false, 0.0);
            }
        }
    });

    let mic_input = Entrada::new(
        Some(MIC_KEYS),
        || ListenInstrument::Piano,
        move |a, _t| {
            let now = ahora();
            let lag = MIC_LATENCY + a.attack_offset_ms / 1000.0;
            let oidas = prac_sv.with_value(|p| {
                let mut p = p.borrow_mut();
                let app: Vec<i32> = p.app_sounding.iter().filter(|(_, end)| **end > now).map(|(m, _)| *m).collect();
                let oidas = p.ear.hear(a, now, &app);
                for m in &oidas {
                    match p.heard.iter_mut().find(|(x, _)| x == m) {
                        Some(h) => h.1 = now,
                        None => p.heard.push((*m, now)),
                    }
                }
                oidas
            });
            for m in oidas {
                input(m, true, lag);
            }
        },
    );
    // El micro se abre al marcar la casilla y se reabre al cambiar de entrada.
    let mic_device = RwSignal::new(storage_get(MIC_KEYS.0).unwrap_or_default());
    let mic_channel = RwSignal::new(storage_get(MIC_KEYS.1).unwrap_or_else(|| "auto".into()));
    let devices = RwSignal::new(Vec::<String>::new());
    Effect::new(move |_| {
        let on = use_mic.get();
        mic_device.track();
        mic_channel.track();
        if !on {
            mic_input.stop();
            return;
        }
        leptos::task::spawn_local(async move {
            let lista = js::call_async(&js::islas(), "listAudioInputs", &[]).await.ok();
            let labels = lista
                .and_then(|l| l.dyn_into::<js_sys::Array>().ok())
                .map(|a| a.iter().filter_map(|d| js::get(&d, "label").as_string()).collect())
                .unwrap_or_default();
            devices.try_set(labels);
        });
        leptos::task::spawn_local(mic_input.start());
    });

    let gp = StoredValue::new_local(get_position.clone());
    let start_practice = move || {
        running_ref.set_value(true);
        // El teclado MIDI tiene que sonar (y el audio, desbloqueado con este clic).
        leptos::task::spawn_local(async move {
            if let Ok(kb) = js::call_async(&js::islas(), "midiKeyboard", &[]).await {
                let sonido = js::call(&kb, "getState", &[]).map(|s| js::get(&s, "sound").as_bool().unwrap_or(true)).unwrap_or(true);
                if !sonido {
                    let _ = js::call(&kb, "setSound", &[true.into()]);
                }
            }
        });
        let _ = js::call(&player.get_value(), "start", &[]);
        let so = sorted.get_untracked();
        let mut from = gp.with_value(|f| f());
        if from > so.last().map(|n| n.s).unwrap_or(0.0) - 1.0 {
            from = 0.0;
        }
        if playing.get_untracked() {
            on_toggle_play.run(());
        }
        reset_practice(if from > 1.0 { from } else { 0.0 });
        running.set(true);
    };
    let stop_practice = move |finished: bool| {
        if !running_ref.get_value() {
            return;
        }
        running_ref.set_value(false);
        running.set(false);
        let r = prac_sv.with_value(|p| {
            let p = p.borrow();
            (finished || p.scorer.done() > 0).then(|| p.scorer.result())
        });
        if let Some(r) = r {
            summary.set(Some(r));
        }
    };

    /* ---------- Dibujo ---------- */
    {
        let get_position = get_position.clone();
        let mut last = ahora();
        let mut last_hud = 0.0;
        let mut smooth = 0.0;
        let mut bg_cache: Option<web_sys::HtmlCanvasElement> = None;
        let (mut last_combo, mut combo_at, mut break_at, mut broken) = (0u32, 0.0, -1e9, 0u32);
        struct Spark {
            x: f64,
            y: f64,
            vx: f64,
            vy: f64,
            life: f64,
            color: &'static str,
        }
        let mut sparks: Vec<Spark> = Vec::new();
        let mut started: std::collections::HashSet<i64> = std::collections::HashSet::new();
        bucle_del_componente(move |now| {
            let Some(md) = mode.try_get_untracked() else { return false };
            // Sin practicar y fuera de la vista (o plegado), no se dibuja.
            if !on_screen.get() && !running_ref.get_value() {
                last = now;
                return true;
            }
            let dt = 0.05f64.min((now - last) / 1000.0);
            last = now;
            let Some(canvas) = canvas.get_untracked() else { return true };
            let dpr = 1.25f64.min(js::window().device_pixel_ratio().max(0.0001));
            let dpr = if dpr.is_finite() && dpr > 0.0 { dpr } else { 1.0 };
            let w_css = canvas.client_width() as f64;
            let h_css = canvas.client_height() as f64;
            let (cw, ch) = ((w_css * dpr).round() as u32, (h_css * dpr).round() as u32);
            if canvas.width() != cw || canvas.height() != ch {
                canvas.set_width(cw);
                canvas.set_height(ch);
            }
            let opciones = js::obj(&[("alpha", false.into()), ("desynchronized", true.into())]);
            let Some(ctx) = canvas.get_context_with_context_options("2d", &opciones).ok().flatten().and_then(|c| c.dyn_into::<web_sys::CanvasRenderingContext2d>().ok()) else {
                return true;
            };
            let (w, h) = (w_css, h_css);
            let _ = ctx.set_transform(dpr, 0.0, 0.0, dpr, 0.0, 0.0);
            let is_running = running.get_untracked();
            let is_playing = playing.get_untracked();
            let hnd = hand.get_untracked();
            let spd = speed.get_untracked();
            let rt = rate.get_untracked();
            let (klo, khi) = keys.get_untracked();
            let srt = sorted.get_untracked();
            let held = midi.with_untracked(|k| k.held.clone());

            let p_rc = prac_sv.get_value();
            let mut p = p_rc.borrow_mut();
            let p = &mut *p;

            // --- Reloj ---
            let mut waiting: Option<PianoStep> = None;
            let song_clock = |smooth: &mut f64| {
                let actual = get_position();
                // Reloj suave a 60 fps que se acerca a la posición real del audio.
                let step = dt * rt;
                *smooth = if is_playing {
                    if (actual - (*smooth + step)).abs() > 0.3 {
                        actual
                    } else {
                        *smooth + step + (actual - *smooth - step) * 0.08
                    }
                } else {
                    actual
                };
                *smooth
            };
            // La otra mano (lo que no se practica) suena sola al pasar; el micro sabe que es de la app.
            let autoplay = |p: &mut Prac, t: f64, rate: f64| {
                while p.auto_idx < srt.len() && srt[p.auto_idx].s <= t {
                    let n = srt[p.auto_idx];
                    if !in_hand(&n, hnd) {
                        let secs = 0.15f64.max((n.e - n.s) / rate);
                        let pl = player.get_value();
                        let alturas = js::to_js(&[from_midi(n.m as i32, false)]);
                        if let Ok(pr) = js::call(&pl, "playPitches", &[alturas, secs.into()]) {
                            if let Ok(pr) = pr.dyn_into::<js_sys::Promise>() {
                                // .catch(() => undefined)
                                leptos::task::spawn_local(async move {
                                    let _ = wasm_bindgen_futures::JsFuture::from(pr).await;
                                });
                            }
                        }
                        p.app_sounding.insert(n.m as i32, now + secs * 1000.0 + 150.0);
                    }
                    p.auto_idx += 1;
                }
            };
            let mut stop_finished = false;
            let pos: f64;
            if md == "practice" {
                if is_running {
                    if let Some(step) = p.scorer.steps.get(p.step).cloned() {
                        if step.midis.iter().all(|m| p.played.contains(m) || held.contains(m)) {
                            // ¡Acorde tocado! Al siguiente.
                            let g = p.scorer.complete_waiting(p.step);
                            p.popups.push(Popup { text: grade_mark(g).into(), color: grade_color(g), born: ahora(), midi: step.midis[0] });
                            p.step += 1;
                            p.played.clear();
                            p.ok_flash = now;
                        }
                    }
                    let next = p.scorer.steps.get(p.step).cloned();
                    let target = p.t + dt * spd;
                    match &next {
                        Some(nx) if target >= nx.time => {
                            p.t = nx.time;
                            waiting = Some(nx.clone());
                        }
                        _ => p.t = target,
                    }
                    let t = p.t;
                    autoplay(p, t, spd);
                    if next.is_none() && p.t > srt.last().map(|n| n.e).unwrap_or(0.0) + 1.0 {
                        stop_finished = true;
                    }
                }
                pos = p.t;
            } else if md == "play" && is_running {
                p.t += dt * spd;
                pos = p.t;
                p.pos = pos;
                autoplay(p, pos, spd);
                for i in p.scorer.advance(pos) {
                    let first = p.scorer.steps[i].midis[0];
                    p.popups.push(Popup { text: grade_mark(PianoGrade::Fallo).into(), color: grade_color(PianoGrade::Fallo), born: ahora(), midi: first });
                }
                match p.scorer.steps.last() {
                    Some(ls) if pos <= ls.time + 1.5 => {}
                    _ => stop_finished = true,
                }
            } else {
                pos = if md == "play" { p.pos } else { song_clock(&mut smooth) };
            }

            // --- Geometría del teclado ---
            let whites: Vec<i32> = (klo..=khi).filter(|m| !black(*m)).collect();
            let ww = w / whites.len().max(1) as f64;
            let kb_h = 130f64.min(80f64.max(h * 0.24));
            let kb_top = h - kb_h;
            let pps = kb_top / LOOKAHEAD;
            let key_x = |m: i32| -> (f64, f64, bool) {
                if black(m) {
                    let i = whites.iter().position(|x| *x == m - 1).map(|i| i as f64).unwrap_or(-1.0);
                    return ((i + 1.0) * ww - ww * 0.3, ww * 0.6, true);
                }
                let i = whites.iter().position(|x| *x == m).map(|i| i as f64).unwrap_or(-1.0);
                (i * ww, ww, false)
            };

            // --- Fondo: se dibuja una vez por tamaño en un lienzo aparte y aquí solo se copia ---
            let rehacer = bg_cache.as_ref().is_none_or(|b| b.width() != canvas.width() || b.height() != canvas.height());
            if rehacer {
                if let Some(b) = js::window().document().and_then(|d| d.create_element("canvas").ok()).and_then(|e| e.dyn_into::<web_sys::HtmlCanvasElement>().ok()) {
                    b.set_width(canvas.width());
                    b.set_height(canvas.height());
                    if let Some(bc) = b.get_context("2d").ok().flatten().and_then(|c| c.dyn_into::<web_sys::CanvasRenderingContext2d>().ok()) {
                        let _ = bc.scale(dpr, dpr);
                        let bg = bc.create_linear_gradient(0.0, 0.0, 0.0, kb_top);
                        let _ = bg.add_color_stop(0.0, "#0c0a09");
                        let _ = bg.add_color_stop(1.0, "#151211");
                        bc.set_fill_style_canvas_gradient(&bg);
                        bc.fill_rect(0.0, 0.0, w, h);
                        let _ = bc.set_global_composite_operation("lighter");
                        for (cx, cy, rr, col) in [
                            (w * 0.2, kb_top * 0.35, w * 0.42, "rgba(168,200,232,0.10)"),
                            (w * 0.8, kb_top * 0.55, w * 0.38, "rgba(244,197,168,0.09)"),
                            (w * 0.5, kb_top * 0.95, w * 0.4, "rgba(167,229,211,0.07)"),
                        ] {
                            if let Ok(ng) = bc.create_radial_gradient(cx, cy, 0.0, cx, cy, rr) {
                                let _ = ng.add_color_stop(0.0, col);
                                let _ = ng.add_color_stop(1.0, "rgba(0,0,0,0)");
                                bc.set_fill_style_canvas_gradient(&ng);
                                bc.fill_rect(0.0, 0.0, w, kb_top);
                            }
                        }
                    }
                    bg_cache = Some(b);
                }
            }
            let _ = ctx.set_transform(1.0, 0.0, 0.0, 1.0, 0.0, 0.0);
            if let Some(b) = &bg_cache {
                let _ = ctx.draw_image_with_html_canvas_element(b, 0.0, 0.0);
            }
            let _ = ctx.set_transform(dpr, 0.0, 0.0, dpr, 0.0, 0.0);
            // Líneas de Do.
            for (i, m) in whites.iter().enumerate() {
                if m % 12 == 0 {
                    ctx.set_fill_style_str("rgba(255,255,255,0.06)");
                    ctx.fill_rect(i as f64 * ww, 0.0, 1.0, kb_top);
                }
            }
            // Líneas de compás que caen con las notas.
            ctx.set_fill_style_str("rgba(255,255,255,0.08)");
            for (b_start, _) in &bars {
                let y = kb_top - (b_start - pos) * pps;
                if y < 0.0 || y > kb_top {
                    continue;
                }
                ctx.fill_rect(0.0, y, w, 1.0);
            }

            // --- Notas que caen ---
            let mut active: Vec<(i32, &'static str)> = Vec::new();
            let _ = ctx.set_global_composite_operation("lighter");
            for n in srt.iter() {
                let (s, e, m) = (n.s, n.e, n.m as i32);
                if e < pos - 0.2 || s > pos + LOOKAHEAD {
                    continue;
                }
                if m < klo || m > khi {
                    continue;
                }
                let (kx, kw, _) = key_x(m);
                let y_bottom = kb_top - (s - pos) * pps;
                let y_top = kb_top - (e - pos) * pps;
                let practiced = in_hand(n, hnd);
                let color = if hand_of(n) == 1 { RIGHT } else { LEFT };
                let sounding = s <= pos && e > pos;
                if sounding {
                    match active.iter_mut().find(|(x, _)| *x == m) {
                        Some(a) => a.1 = color,
                        None => active.push((m, color)),
                    }
                }
                let top = (-10f64).max(y_top);
                let bottom = kb_top.min(y_bottom);
                if bottom <= top {
                    continue;
                }
                let x0 = kx + 1.5;
                let wn = kw - 3.0;
                let alpha = if md == "practice" && !practiced { 0.35 } else { 1.0 };
                // Brillo exterior.
                ctx.set_global_alpha(alpha * if sounding { 0.5 } else { 0.25 });
                ctx.set_fill_style_str(color);
                round_rect(&ctx, x0, top, wn, bottom - top, 6f64.min(wn / 2.0));
                ctx.fill();
                // Cuerpo con degradado y borde claro: un bloque de neón sólido.
                ctx.set_global_alpha(alpha);
                let g = ctx.create_linear_gradient(0.0, top, 0.0, bottom);
                let _ = g.add_color_stop(0.0, &format!("{color}55"));
                let _ = g.add_color_stop(1.0, &format!("{color}dd"));
                ctx.set_fill_style_canvas_gradient(&g);
                round_rect(&ctx, x0, top, wn, bottom - top, 6f64.min(wn / 2.0));
                ctx.fill();
                ctx.set_stroke_style_str("#ffffffaa");
                ctx.set_line_width(1.0);
                ctx.stroke();
                // Reflejo de cristal a un lado.
                if wn > 8.0 && bottom - top > 8.0 {
                    ctx.set_global_alpha(alpha * 0.35);
                    ctx.set_fill_style_str("#ffffff");
                    ctx.fill_rect(x0 + 2.5, top + 3.0, 1.5f64.max(wn * 0.12), bottom - top - 6.0);
                    ctx.set_global_alpha(alpha);
                }
                // Nombre de la nota, abajo, si cabe.
                if bottom - top > 18.0 && wn > 14.0 {
                    let _ = ctx.set_global_composite_operation("source-over");
                    ctx.set_fill_style_str("#0b0618");
                    ctx.set_font(&format!("700 {}px system-ui, sans-serif", super::datos::num(11f64.min(wn * 0.5))));
                    ctx.set_text_align("center");
                    let nombre = note_str(m);
                    let nombre = nombre.trim_end_matches(|c: char| c.is_ascii_digit());
                    let _ = ctx.fill_text(nombre, x0 + wn / 2.0, bottom - 5.0);
                    let _ = ctx.set_global_composite_operation("lighter");
                }
                // Chispas al llegar al teclado.
                let id = (s * 1000.0) as i64 * 1000 + m as i64;
                if sounding && started.insert(id) {
                    for _ in 0..10 {
                        sparks.push(Spark {
                            x: x0 + wn / 2.0,
                            y: kb_top,
                            vx: (js_sys::Math::random() - 0.5) * 120.0,
                            vy: -60.0 - js_sys::Math::random() * 140.0,
                            life: 1.0,
                            color,
                        });
                    }
                }
            }
            ctx.set_global_alpha(1.0);
            // Columnas de luz: cada tecla que suena (o que tocas) lanza un haz hacia arriba por su carril.
            let beam = |m: i32, color: &str, strength: f64| {
                let (kx, kw, _) = key_x(m);
                let hb = kb_top * 0.55;
                let bgr = ctx.create_linear_gradient(0.0, kb_top, 0.0, kb_top - hb);
                let _ = bgr.add_color_stop(0.0, &format!("{color}{:02x}", (strength * 85.0).round() as i64));
                let _ = bgr.add_color_stop(1.0, &format!("{color}00"));
                ctx.set_fill_style_canvas_gradient(&bgr);
                ctx.fill_rect(kx + kw * 0.1, kb_top - hb, kw * 0.8, hb);
            };
            for (m, c) in &active {
                beam(*m, c, 1.0);
            }
            for m in &held {
                beam(*m, OK, 1.0);
            }
            for (m, at) in &p.heard {
                if now - at < 350.0 {
                    beam(*m, "#38bdf8", 1.0 - (now - at) / 350.0);
                }
            }
            // Línea del teclado: un láser.
            ctx.set_fill_style_str("rgba(245,245,244,0.85)");
            ctx.fill_rect(0.0, kb_top - 2.0, w, 2.0);
            // Chispas.
            sparks.retain_mut(|sp| {
                sp.life -= dt * 1.8;
                if sp.life <= 0.0 {
                    return false;
                }
                sp.vy += 260.0 * dt;
                sp.x += sp.vx * dt;
                sp.y += sp.vy * dt;
                ctx.set_global_alpha(sp.life);
                ctx.set_fill_style_str(sp.color);
                ctx.fill_rect(sp.x - 1.0, sp.y - 1.0, 2.2, 2.2);
                true
            });
            ctx.set_global_alpha(1.0);
            let _ = ctx.set_global_composite_operation("source-over");
            if started.len() > 4000 {
                started.clear();
            }

            // --- Teclado ---
            let wait_set: Vec<i32> = waiting.as_ref().map(|w| w.midis.clone()).unwrap_or_default();
            let flash = now - p.ok_flash < 250.0;
            let heard_at = |m: i32| p.heard.iter().find(|(x, _)| *x == m).map(|(_, a)| *a);
            let key_fill = |m: i32, is_black: bool| -> String {
                if held.contains(&m) {
                    return if wait_set.contains(&m) || waiting.is_none() { OK.into() } else { "#f87171".into() };
                }
                // Lo que acaba de oír el micro, en azul: así se ve que te escucha.
                if let Some(at) = heard_at(m) {
                    if now - at < 350.0 {
                        return if wait_set.contains(&m) || waiting.is_none() { "#38bdf8".into() } else { "#fb7185".into() };
                    }
                }
                if let Some((_, c)) = active.iter().find(|(x, _)| *x == m) {
                    return (*c).into();
                }
                if wait_set.contains(&m) {
                    return if is_black { "#7c2d12".into() } else { "#fed7aa".into() };
                }
                if is_black { "#11111a".into() } else { "#f4f4f8".into() }
            };
            for &m in &whites {
                let (kx, kw, _) = key_x(m);
                ctx.set_fill_style_str(&key_fill(m, false));
                ctx.fill_rect(kx + 0.5, kb_top, kw - 1.0, kb_h);
                // Brillo de tecla de verdad: más clara arriba, sombra abajo.
                let kg = ctx.create_linear_gradient(0.0, kb_top, 0.0, kb_top + kb_h);
                let _ = kg.add_color_stop(0.0, "rgba(0,0,0,0.18)");
                let _ = kg.add_color_stop(0.12, "rgba(255,255,255,0)");
                let _ = kg.add_color_stop(0.92, "rgba(0,0,0,0.06)");
                let _ = kg.add_color_stop(1.0, "rgba(0,0,0,0.3)");
                ctx.set_fill_style_canvas_gradient(&kg);
                ctx.fill_rect(kx + 0.5, kb_top, kw - 1.0, kb_h);
                ctx.set_fill_style_str("rgba(0,0,0,0.25)");
                ctx.fill_rect(kx + kw - 1.0, kb_top, 1.0, kb_h);
                if m % 12 == 0 {
                    ctx.set_fill_style_str("#6b7280");
                    ctx.set_font("10px system-ui, sans-serif");
                    ctx.set_text_align("center");
                    let _ = ctx.fill_text(&format!("Do{}", m.div_euclid(12) - 1), kx + kw / 2.0, h - 6.0);
                }
            }
            for m in klo..=khi {
                if !black(m) {
                    continue;
                }
                let (kx, kw, _) = key_x(m);
                ctx.set_fill_style_str(&key_fill(m, true));
                ctx.fill_rect(kx, kb_top, kw, kb_h * 0.62);
                // Tecla negra lacada: un reflejo arriba.
                let bk = ctx.create_linear_gradient(0.0, kb_top, 0.0, kb_top + kb_h * 0.62);
                let _ = bk.add_color_stop(0.0, "rgba(255,255,255,0.18)");
                let _ = bk.add_color_stop(0.3, "rgba(255,255,255,0.02)");
                let _ = bk.add_color_stop(1.0, "rgba(0,0,0,0.25)");
                ctx.set_fill_style_canvas_gradient(&bk);
                ctx.fill_rect(kx, kb_top, kw, kb_h * 0.62);
            }
            // Teclas que esperan: un aro que late.
            if let Some(wt) = &waiting {
                let pulse = 0.5 + 0.5 * (now / 160.0).sin();
                ctx.set_stroke_style_str(&format!("rgba(251,146,60,{})", 0.5 + pulse * 0.5));
                ctx.set_line_width(2.5);
                for m in &wt.midis {
                    let (kx, kw, kb) = key_x(*m);
                    ctx.stroke_rect(kx + 2.0, kb_top + 2.0, kw - 4.0, (if kb { kb_h * 0.62 } else { kb_h }) - 4.0);
                }
            }
            if flash {
                ctx.set_fill_style_str("rgba(74,222,128,0.12)");
                ctx.fill_rect(0.0, 0.0, w, kb_top);
            }

            // --- Puntos, combo y juicios al estilo osu! ---
            let sc = &p.scorer;
            if sc.combo > last_combo {
                combo_at = now;
            }
            if sc.combo == 0 && last_combo >= 5 {
                broken = last_combo;
                break_at = now;
            }
            last_combo = sc.combo;
            if md != "watch" && (is_running || sc.done() > 0) {
                ctx.set_text_align("left");
                ctx.set_fill_style_str("#f5f5f4");
                ctx.set_font("300 26px system-ui, sans-serif");
                let _ = ctx.fill_text(&locale_es(sc.score), 14.0, 34.0);
                let since = now - combo_at;
                if sc.combo > 1 {
                    let bounce = if since < 140.0 { 1.0 + 0.3 * (1.0 - since / 140.0) } else { 1.0 };
                    ctx.save();
                    let _ = ctx.translate(14.0, kb_top - 16.0);
                    let _ = ctx.scale(bounce, bounce);
                    ctx.set_fill_style_str("#f5f5f4");
                    ctx.set_font("800 34px system-ui, sans-serif");
                    let _ = ctx.fill_text(&format!("×{}", sc.combo), 0.0, 0.0);
                    ctx.restore();
                } else if now - break_at < 500.0 {
                    let b = (now - break_at) / 500.0;
                    ctx.set_global_alpha(1.0 - b);
                    ctx.set_fill_style_str("#ff8a9a");
                    ctx.set_font("800 34px system-ui, sans-serif");
                    let _ = ctx.fill_text(&format!("×{broken}"), 14.0, kb_top - 16.0 + b * 22.0);
                    ctx.set_global_alpha(1.0);
                }
            }
            p.popups.retain(|q| now - q.born < 800.0);
            for q in &p.popups {
                let age = (now - q.born) / 800.0;
                let (kx, kw, _) = key_x(klo.max(khi.min(q.midi)));
                let cx = (w - 40.0).min(40f64.max(kx + kw / 2.0));
                let miss = q.text == "✕";
                // Destello: un anillo que se abre sobre la tecla al acertar.
                if !miss && age < 0.4 {
                    ctx.set_global_alpha((1.0 - age / 0.4) * 0.9);
                    ctx.set_stroke_style_str(q.color);
                    ctx.set_line_width(3.0 * (1.0 - age / 0.4) + 0.5);
                    ctx.begin_path();
                    let _ = ctx.arc(cx, kb_top - 4.0, 8.0 + (age / 0.4) * 34.0, 0.0, PI * 2.0);
                    ctx.stroke();
                }
                // El número aparece de golpe algo grande, se asienta y se desvanece; la ✕ tiembla.
                let pop = if age < 0.08 {
                    0.6 + (age / 0.08) * 0.65
                } else if age < 0.18 {
                    1.25 - ((age - 0.08) / 0.1) * 0.25
                } else {
                    1.0
                };
                let shake = if miss { (age * 70.0).sin() * 4.0 * (1.0 - age) } else { 0.0 };
                ctx.set_global_alpha(if age < 0.6 { 1.0 } else { 1.0 - (age - 0.6) / 0.4 });
                ctx.set_text_align("center");
                ctx.set_fill_style_str(q.color);
                ctx.set_font(&format!("800 {}px system-ui, sans-serif", (20.0 * pop).round()));
                let _ = ctx.fill_text(&q.text, cx + shake, kb_top - 22.0 - age * 30.0);
            }
            ctx.set_global_alpha(1.0);
            ctx.set_text_align("left");

            if now - last_hud > 120.0 {
                last_hud = now;
                let done = p.scorer.done();
                let total = p.scorer.steps.len();
                let wv = waiting.as_ref().map(|w| w.midis.clone()).unwrap_or_default();
                let finished = md != "watch" && done >= total && total > 0;
                let nuevo = Hud { done, total, waiting: wv, finished };
                if hud.try_with_untracked(|h| *h != nuevo) == Some(true) {
                    hud.set(nuevo);
                }
            }
            drop(ctx);
            if stop_finished {
                // Después de soltar la práctica: parar la lee.
                leptos::task::spawn_local(async move { stop_practice(true) });
            }
            true
        });
    }

    let titulo_modo = "Las notas no esperan: puntos por tocar a tiempo";
    let boton_empezar = move || format!("▶ {}", if mode.get() == "play" { "Empezar a tocar" } else { "Empezar a practicar" });
    let estado = move || {
        let h = hud.get();
        if running.get() {
            if mode.get() == "practice" && !h.waiting.is_empty() {
                return view! {
                    "Toca: " <strong>{h.waiting.iter().map(|m| note_str(*m)).collect::<Vec<_>>().join(" + ")}</strong>
                    {format!(" · {} de {}", h.done, h.total)}
                }
                .into_any();
            }
            return format!("{} de {}", h.done, h.total).into_any();
        }
        let mic = use_mic.get();
        format!(
            "{}{}{}.{}",
            if !midi.with(|k| k.ports.is_empty()) {
                "Con tu teclado MIDI. "
            } else if mic {
                "Con tu piano por el micrófono. "
            } else {
                "Conecta un teclado MIDI por USB o marca «Piano por el micrófono». "
            },
            if mode.get() == "practice" { "Las notas se paran en el teclado hasta que las tocas" } else { "Las notas no esperan: tócalas cuando lleguen a la línea" },
            if hand.get() != "both" { "; la otra mano suena sola" } else { "" },
            if mic { " Con el micrófono, mejor con auriculares (si no, oye la canción)." } else { "" },
        )
        .into_any()
    };
    let grades = [PianoGrade::Perfecto, PianoGrade::Genial, PianoGrade::Bien, PianoGrade::Fallo];
    let cuenta = |r: &PianoResult, g: PianoGrade| match g {
        PianoGrade::Perfecto => r.grades.perfecto,
        PianoGrade::Genial => r.grades.genial,
        PianoGrade::Bien => r.grades.bien,
        PianoGrade::Fallo => r.grades.fallo,
    };

    view! {
        <Show when=move || !sorted.get().is_empty()>
        <div class="piano-fall">
            <div class="row piano-fall-bar">
                <div class="seg seg-small" role="group" aria-label="Modo">
                    <button class=move || if mode.get() == "watch" { "active" } else { "" } on:click=move |_| mode.set("watch") title="Las notas caen al ritmo de la canción">"Ver con la canción"</button>
                    <button class=move || if mode.get() == "practice" { "active" } else { "" } on:click=move |_| mode.set("practice") title="Las notas esperan a que las toques: sin prisa">"Practicar"</button>
                    <button class=move || if mode.get() == "play" { "active" } else { "" } on:click=move |_| mode.set("play") title=titulo_modo>"Tocar a tempo"</button>
                </div>
                <div class="seg seg-small" role="group" aria-label="Mano">
                    {[("both", "Las dos manos"), ("right", "Mano derecha"), ("left", "Mano izquierda")].into_iter().map(|(h, l)| view! {
                        <button class=move || if hand.get() == h { "active" } else { "" } on:click=move |_| hand.set(h)>{l}</button>
                    }).collect_view()}
                </div>
                {move || if mode.get() == "watch" {
                    view! { <button class="btn small" on:click=move |_| on_toggle_play.run(())>{move || if playing.get() { "Pausa" } else { "Reproducir" }}</button> }.into_any()
                } else {
                    view! {
                        <select class="video-mini-select" prop:value=move || super::datos::num(speed.get()) on:change=move |e| speed.set(event_target_value(&e).parse().unwrap_or(1.0)) aria-label="Velocidad">
                            {[1.0_f64, 0.75, 0.5, 0.35].into_iter().map(|s| view! {
                                <option value=super::datos::num(s) selected=move || speed.get() == s>{if s == 1.0 { "Velocidad normal".to_string() } else { format!("{} %", (s * 100.0).round()) }}</option>
                            }).collect_view()}
                        </select>
                        {move || if running.get() {
                            view! { <button class="btn small ghost" on:click=move |_| stop_practice(false)>"■ Parar"</button> }.into_any()
                        } else {
                            view! { <button class="btn small" on:click=move |_| start_practice()>{boton_empezar}</button> }.into_any()
                        }}
                    }.into_any()
                }}
            </div>
            <div class="row piano-fall-inputs">
                {estado_midi(midi, midi_puente)}
                <label class="muted" style="font-size: 13px; display: inline-flex; gap: 6px; align-items: center" title="Para un piano acústico (o cualquier piano sin MIDI): la app lo escucha por el micrófono">
                    <input type="checkbox" prop:checked=move || use_mic.get() on:change=move |e| use_mic.set(event_target_checked(&e)) />
                    " Piano por el micrófono"
                </label>
                <Show when=move || use_mic.get()>
                    <select class="video-mini-select" prop:value=move || mic_device.get() on:change=move |e| { let v = event_target_value(&e); js::storage_set(MIC_KEYS.0, &v); mic_device.set(v); } aria-label="Interfaz del micrófono">
                        <option value="" selected=move || mic_device.get().is_empty()>"La interfaz predeterminada"</option>
                        {move || devices.get().into_iter().map(|d| { let (d2, d3) = (d.clone(), d.clone()); view! { <option value=d3 selected=move || mic_device.get() == d2>{d}</option> } }).collect_view()}
                    </select>
                    <select class="video-mini-select" prop:value=move || mic_channel.get() on:change=move |e| { let v = event_target_value(&e); js::storage_set(MIC_KEYS.1, &v); mic_channel.set(v); } aria-label="Entrada del micrófono">
                        <option value="auto" selected=move || mic_channel.get() == "auto">"La entrada que suene"</option>
                        <option value="0" selected=move || mic_channel.get() == "0">"Entrada 1"</option>
                        <option value="1" selected=move || mic_channel.get() == "1">"Entrada 2"</option>
                    </select>
                    <span class=move || format!("piano-fall-meter {}", if mic_input.listening.get() { "on" } else { "" })
                        title=move || if mic_input.listening.get() { format!("Nivel: {} dB", mic_input.peak_db.get().round()) } else { "El micrófono no está abierto".into() }>
                        <SmoothFill value=Signal::derive(move || (mic_input.peak_db.get() + 60.0) / 60.0) />
                    </span>
                    <span class="muted" style="font-size: 12px">{move || if mic_input.listening.get() { "Escuchando: toca una nota y se encenderá su tecla en azul" } else { "Abriendo el micrófono…" }}</span>
                </Show>
            </div>
            {move || (use_mic.get()).then(|| mic_input.error.get()).flatten().map(|e| view! { <p class="notice-warn" style="margin: 4px 0">{e}</p> })}
            <Show when=move || mode.get() != "watch">
                <p class="muted piano-fall-status">{estado}</p>
            </Show>
            <div class=move || format!("piano-fall-stage {}", if fullscreen.get() { "fs" } else { "" }) node_ref=stage>
                <canvas node_ref=canvas class="piano-fall-canvas"></canvas>
                <button class="sing-fs" on:click=move |_| toggle_fullscreen() title=move || if fullscreen.get() { "Salir de pantalla completa" } else { "Pantalla completa" } aria-label="Pantalla completa">
                    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                        <path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
                            d=move || if fullscreen.get() { "M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" } else { "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" }></path>
                    </svg>
                </button>
                <Show when=move || fullscreen.get()>
                    <div class="piano-fall-fs-controls">
                        {move || if mode.get() == "watch" {
                            view! { <button on:click=move |_| on_toggle_play.run(())>{move || if playing.get() { "Pausa" } else { "Reproducir" }}</button> }.into_any()
                        } else if running.get() {
                            view! { <button on:click=move |_| stop_practice(false)>"■ Parar"</button> }.into_any()
                        } else {
                            view! { <button on:click=move |_| start_practice()>{boton_empezar}</button> }.into_any()
                        }}
                    </div>
                </Show>
                {move || summary.get().filter(|_| !running.get()).map(|s| view! {
                    <div class="sing-summary piano-fall-summary">
                        <div class="sing-stars">{"★".repeat(s.stars as usize)}<span>{"★".repeat(5 - s.stars as usize)}</span></div>
                        <div class="sing-total">{format!("{} puntos", locale_es(s.score))}</div>
                        <div class="muted">{format!(
                            "{} % de acordes acertados · mejor racha: {}{}",
                            (s.accuracy * 100.0).round(),
                            s.best_combo,
                            if s.wrong > 0 { format!(" · {} notas equivocadas", s.wrong) } else { String::new() }
                        )}</div>
                        <div class="sing-ratings">
                            {grades.into_iter().filter(|g| cuenta(&s, *g) > 0).map(|g| view! {
                                <span style=format!("color: {}", grade_color(g))>{format!("{} ×{}", piano_grade_label(g), cuenta(&s, g))}</span>
                            }).collect_view()}
                        </div>
                        <div class="row" style="gap: 8px">
                            <button class="btn" on:click=move |_| start_practice()>"Otra vez"</button>
                            <button class="btn ghost" on:click=move |_| summary.set(None)>"Cerrar"</button>
                        </div>
                    </div>
                })}
            </div>
            <p class="muted" style="font-size: 12px; margin: 4px 0 0">
                <span style=format!("color: {RIGHT}")>"■"</span>" mano derecha · "<span style=format!("color: {LEFT}")>"■"</span>
                " mano izquierda (por debajo del Do central). La nota se toca cuando su bloque toca la línea."
            </p>
        </div>
        </Show>
    }
}

fn round_rect(ctx: &web_sys::CanvasRenderingContext2d, x: f64, y: f64, w: f64, h: f64, r: f64) {
    let rr = 0f64.max(r.min(w / 2.0).min(h / 2.0));
    ctx.begin_path();
    ctx.move_to(x + rr, y);
    let _ = ctx.arc_to(x + w, y, x + w, y + h, rr);
    let _ = ctx.arc_to(x + w, y + h, x, y + h, rr);
    let _ = ctx.arc_to(x, y + h, x, y, rr);
    let _ = ctx.arc_to(x, y, x + w, y, rr);
    ctx.close_path();
}
