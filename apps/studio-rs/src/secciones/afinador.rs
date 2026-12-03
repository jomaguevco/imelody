//! «Afinador» (port de apps/studio/src/components/TunerPanel.tsx).
//! La captura de audio sigue en JS (`imelodyIslands.afinador.start`, lo mismo que useInstrumentInput); el análisis de
//! cada frame (altura) lo hace imelody-core en Rust. Dyli sigue siendo React (`afinador.mascota`).
use imelody_core::analysis::listen::{analyze_frame, js_round, recommended_frame_size, AnalyzeOptions, ListenInstrument};
use imelody_core::tab::tab::TUNINGS;
use imelody_core::theory::note::from_midi;
use leptos::html;
use leptos::prelude::*;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;

use crate::ctx::Ctx;
use crate::js;
use crate::servicios::reproductor;

const NAMES: [&str; 12] = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
const SOLFEGE: [&str; 12] = ["Do", "Do♯", "Re", "Re♯", "Mi", "Fa", "Fa♯", "Sol", "Sol♯", "La", "La♯", "Si"];
const TUNING_KEY: &str = "imelody.tuner.tuning";
const REFERENCIAS: [u32; 6] = [432, 435, 438, 440, 442, 444];

fn listen_as(instrumento: &str) -> ListenInstrument {
    match instrumento {
        "bass" => ListenInstrument::Bass,
        "ukulele" => ListenInstrument::Ukulele,
        "charango" => ListenInstrument::Charango,
        "violin" | "mandolin" => ListenInstrument::Violin,
        _ => ListenInstrument::Electric,
    }
}

fn ahora() -> f64 {
    js::window().performance().map(|p| p.now()).unwrap_or(0.0)
}

fn afinador_js() -> JsValue {
    js::get(&js::islas(), "afinador")
}

#[derive(Clone, Copy, PartialEq)]
struct Lectura {
    /// Altura continua en semitonos MIDI (69 = A4 a 440 Hz).
    midi: f64,
    frequency: f64,
}

#[derive(Clone, Copy, PartialEq)]
struct Vista {
    nearest: i32,
    cents: f64,
    string: Option<usize>,
    string_cents: Option<f64>,
    frequency: f64,
}

/// Mueve una barra (`fill`) o una aguja (`pos`) a `v` (0-1) con una transición de `transform` (como SmoothBar.tsx:
/// la interpola el compositor y arranca desde donde esté).
fn mover(el: &web_sys::HtmlElement, v: f64, pos: bool) {
    let v = if v.is_finite() { v.clamp(0.0, 1.0) } else { 0.0 };
    let t = if pos {
        let w = el.parent_element().map(|p| p.client_width()).unwrap_or(0) as f64;
        format!("translate3d({:.2}px,0,0)", v * w)
    } else {
        format!("translate3d({:.3}%,0,0)", (v - 1.0) * 100.0)
    };
    let _ = el.style().set_property("transform", &t);
}

const SUAVE: &str = "transition: transform 160ms cubic-bezier(0.25, 0.6, 0.35, 1); will-change: transform";

#[component]
pub fn Afinador(ctx: Ctx) -> impl IntoView {
    let _ = ctx;
    let tuning_id = RwSignal::new(js::storage_get(TUNING_KEY).unwrap_or_else(|| "guitar".into()));
    let reference = RwSignal::new(440_u32);
    let reading = RwSignal::new(None::<Lectura>);
    let smooth = StoredValue::new(None::<f64>);
    let last_seen = StoredValue::new(0.0_f64);
    let listening = RwSignal::new(false);
    let error = RwSignal::new(None::<String>);
    let peak_db = RwSignal::new(-120.0_f64);
    let entrada = StoredValue::new_local(None::<JsValue>);
    let arrancando = StoredValue::new(0_u32);

    let tuning = Memo::new(move |_| TUNINGS.iter().find(|t| t.id == tuning_id.get()).unwrap_or(&TUNINGS[0]).clone());
    let ref_shift = Memo::new(move |_| 12.0 * (reference.get() as f64 / 440.0).log2());

    let on_analysis = move |samples: Vec<f64>, sample_rate: f64| {
        let opciones = AnalyzeOptions { instrument: Some(listen_as(&tuning.get_untracked().instrument)), ..Default::default() };
        let Ok(a) = analyze_frame(&samples, sample_rate, &opciones) else { return };
        let now = ahora();
        let n = match &a.pitch {
            Some(p) if p.clarity > 0.8 => Some(p.frequency),
            _ => (a.notes.len() == 1).then(|| a.notes[0].frequency),
        };
        let Some(frecuencia) = n.filter(|_| a.rms >= 0.002) else {
            // Mantiene la última lectura un momento para que la aguja no parpadee entre notas.
            if now - last_seen.get_value() > 900.0 {
                smooth.set_value(None);
                reading.set(None);
            }
            return;
        };
        last_seen.set_value(now);
        let exact = 69.0 + 12.0 * (frecuencia / 440.0).log2();
        // Suavizado: rápido si cambia de nota, lento si es la misma (aguja estable).
        let s = match smooth.get_value() {
            Some(prev) if (prev - exact).abs() <= 0.6 => prev * 0.75 + exact * 0.25,
            _ => exact,
        };
        smooth.set_value(Some(s));
        reading.set(Some(Lectura { midi: s, frequency: frecuencia }));
    };

    let stop = move || {
        if let Some(e) = entrada.try_get_value().flatten() {
            let _ = js::call(&e, "stop", &[]);
        }
        entrada.try_set_value(None);
        listening.try_set(false);
    };

    let start = move || {
        error.set(None);
        stop();
        let intento = arrancando.get_value() + 1;
        arrancando.set_value(intento);
        let mut ultimo_pintado = 0.0_f64;
        let on_frame = Closure::<dyn FnMut(JsValue)>::new(move |frame: JsValue| {
            let samples = js::get(&frame, "samples").unchecked_into::<js_sys::Float32Array>().to_vec();
            let sr = js::get(&frame, "sampleRate").as_f64().unwrap_or(48000.0);
            if reading.try_get_untracked().is_none() {
                return; // la sección ya no existe
            }
            on_analysis(samples.into_iter().map(f64::from).collect(), sr);
            let t = js::get(&frame, "timeMs").as_f64().unwrap_or(0.0);
            if t - ultimo_pintado > 120.0 {
                ultimo_pintado = t;
                peak_db.try_set(js::get(&frame, "peakDb").as_f64().unwrap_or(-120.0));
            }
        })
        .into_js_value();
        let on_error = js::cb1(move |m| {
            error.try_set(m.as_string());
            stop();
        });
        let frame_size = Closure::<dyn Fn(f64) -> f64>::new(|sr: f64| recommended_frame_size(sr) as f64).into_js_value();
        leptos::task::spawn_local(async move {
            let r = js::call_async(&afinador_js(), "start", &[on_frame, on_error, frame_size]).await;
            // Se cerró la sección (o se pulsó otra vez) mientras se abría: se suelta.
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
                    error.set(Some(m.as_string().unwrap_or_else(|| "No se pudo abrir la entrada de audio.".into())));
                    listening.set(false);
                }
                Err(_) => {}
            }
        });
    };
    // Al salir del afinador se suelta la entrada de audio (la puede usar otra sección).
    on_cleanup(move || {
        arrancando.try_set_value(u32::MAX);
        stop();
    });

    let view_ = Memo::new(move |_| {
        let r = reading.get()?;
        let t = tuning.get();
        let m = r.midi - ref_shift.get();
        let nearest = js_round(m) as i32;
        let cents = (m - nearest as f64) * 100.0;
        // La cuerda más cercana (en semitonos), si está a menos de 3,5 semitonos.
        let mut string = None;
        let mut best = 3.5;
        for (i, s) in t.strings.iter().enumerate() {
            let d = (m - s).abs();
            if d < best {
                best = d;
                string = Some(i);
            }
        }
        let string_cents = string.map(|i| (m - t.strings[i]) * 100.0);
        Some(Vista { nearest, cents, string, string_cents, frequency: r.frequency })
    });

    let pick_tuning = move |id: String| {
        js::storage_set(TUNING_KEY, &id);
        tuning_id.set(id);
    };

    // Si hay una cuerda cerca, la aguja mide contra ella (dice cuánto subir o bajar esa cuerda).
    let needle = Memo::new(move |_| match view_.get() {
        Some(v) => match v.string_cents {
            Some(sc) if sc.abs() <= 100.0 => sc,
            _ => v.cents,
        },
        None => 0.0,
    });
    let in_tune = Memo::new(move |_| view_.get().is_some() && needle.get().abs() <= 4.0);
    let close = Memo::new(move |_| view_.get().is_some() && needle.get().abs() <= 15.0);
    let advice = move || {
        let n = needle.get();
        if view_.get().is_none() {
            if listening.get() { "Toca una cuerda al aire".to_string() } else { "Pulsa «Empezar a afinar»".to_string() }
        } else if in_tune.get() {
            "¡Afinada!".into()
        } else if n.abs() > 50.0 {
            if n < 0.0 { "Muy baja: aprieta la clavija".into() } else { "Muy alta: afloja la clavija".into() }
        } else if n < 0.0 {
            format!("Sube {}", js_round(-n) + 0.0) + " cents"
        } else {
            format!("Baja {}", js_round(n) + 0.0) + " cents"
        }
    };

    // Dyli afina contigo: mira arriba y se inclina si la nota va alta, abajo si va baja, salta si está justa.
    let mascota_ref = NodeRef::<html::Div>::new();
    let mascota = StoredValue::new_local(None::<JsValue>);
    Effect::new(move |_| {
        if let Some(el) = mascota_ref.get() {
            if mascota.with_value(|m| m.is_none()) {
                if let Ok(m) = js::call(&afinador_js(), "mascota", &[el.into(), 150.into()]) {
                    mascota.set_value(Some(m));
                }
            }
        }
    });
    on_cleanup(move || {
        if let Some(m) = mascota.try_get_value().flatten() {
            let _ = js::call(&m, "unmount", &[]);
        }
    });
    Effect::new(move |_| {
        let lvl = ((peak_db.get() + 60.0) / 60.0).clamp(0.0, 1.0);
        let n = needle.get();
        let (mood, lean, level) = if !listening.get() {
            ("idle", 0.0, 0.0)
        } else if view_.get().is_none() {
            ("listening", 0.0, lvl * 0.5)
        } else if in_tune.get() {
            ("tuned", 0.0, lvl)
        } else {
            (if n > 0.0 { "sharp" } else { "flat" }, (n / 40.0).clamp(-1.0, 1.0), lvl)
        };
        if let Some(m) = mascota.get_value() {
            let _ = js::call(&m, "set", &[js::obj(&[("mood", mood.into()), ("lean", lean.into()), ("level", level.into())])]);
        }
    });
    Effect::new(move |antes: Option<bool>| {
        let ahora_ok = in_tune.get();
        if ahora_ok && antes == Some(false) {
            let _ = js::call(&afinador_js(), "cheer", &[]);
        }
        ahora_ok
    });
    // Al pasar a «alta» o «baja», un pío que baja (bájala) o sube (súbela); como mucho cada 2,5 s.
    let side = Memo::new(move |_| {
        let n = needle.get();
        if view_.get().is_none() || in_tune.get() || n.abs() < 8.0 {
            None
        } else {
            Some(if n > 0.0 { "sharp" } else { "flat" })
        }
    });
    let last_side = StoredValue::new((None::<&'static str>, 0.0_f64));
    Effect::new(move |_| {
        let s = side.get();
        let (previo, en) = last_side.get_value();
        match s {
            Some(s) if Some(s) != previo && ahora() - en > 2500.0 => {
                let _ = js::call(&afinador_js(), "lado", &[s.into()]);
                last_side.set_value((Some(s), ahora()));
            }
            None => last_side.set_value((None, en)),
            _ => {}
        }
    });

    // Aguja y nivel (SmoothPos / SmoothFill).
    let aguja = NodeRef::<html::I>::new();
    let nivel = NodeRef::<html::I>::new();
    Effect::new(move |_| {
        let v = (50.0 + needle.get().clamp(-50.0, 50.0)) / 100.0;
        if let Some(el) = aguja.get() {
            mover(&el, v, true);
        }
    });
    Effect::new(move |_| {
        let v = (peak_db.get() + 60.0) / 60.0;
        if let Some(el) = nivel.get() {
            mover(&el, v, false);
        }
    });

    let estado_display = Memo::new(move |_| {
        if in_tune.get() {
            "ok"
        } else if close.get() {
            "close"
        } else if view_.get().is_some() {
            "off"
        } else {
            "idle"
        }
    });

    view! {
        <section class="panel tuner-panel">
            <h2>"Afinador"</h2>
            <p class="hint">
                "Usa la misma entrada de audio que «Escuchar instrumento». Toca una cuerda al aire: la aguja te dice si subir o bajar, y se pone verde cuando está afinada. Pulsa una cuerda de abajo para oír su nota."
            </p>

            <div class="toolbar" style="margin-bottom: 14px">
                <div class="field">
                    <label>"Instrumento y afinación"</label>
                    <select prop:value=move || tuning.get().id on:change=move |e| pick_tuning(event_target_value(&e))>
                        {TUNINGS.iter().map(|t| view! { <option value=t.id.clone()>{t.label.clone()}</option> }).collect_view()}
                    </select>
                </div>
                <div class="field">
                    <label>"Referencia La4"</label>
                    <select prop:value=move || reference.get().to_string() on:change=move |e| reference.set(event_target_value(&e).parse().unwrap_or(440))>
                        {REFERENCIAS.iter().map(|f| view! {
                            <option value=f.to_string()>{format!("{f} Hz{}", if *f == 440 { " (estándar)" } else { "" })}</option>
                        }).collect_view()}
                    </select>
                </div>
                <div class="spacer"></div>
                {move || if listening.get() {
                    view! { <button class="btn ghost" on:click=move |_| stop()>"■ Parar"</button> }.into_any()
                } else {
                    view! { <button class="btn" on:click=move |_| start()>"Empezar a afinar"</button> }.into_any()
                }}
            </div>
            {move || error.get().map(|e| view! { <p class="listen-warning">{e}</p> })}

            <div class="tuner-display" class:ok=move || estado_display.get() == "ok" class:close=move || estado_display.get() == "close"
                class:off=move || estado_display.get() == "off" class:idle=move || estado_display.get() == "idle">
                <div class="tuner-mascot">
                    <div class="isla-ic" node_ref=mascota_ref></div>
                </div>
                <div class="tuner-note">
                    <span class="tuner-letter">{move || view_.get().map(|v| NAMES[v.nearest.rem_euclid(12) as usize]).unwrap_or("—")}</span>
                    {move || view_.get().map(|v| view! { <span class="tuner-octave">{v.nearest.div_euclid(12) - 1}</span> })}
                </div>
                <div class="tuner-sub">
                    {move || view_.get().map(|v| format!("{} · {:.1} Hz", SOLFEGE[v.nearest.rem_euclid(12) as usize], v.frequency)).unwrap_or_else(|| " ".into())}
                </div>
                <div class="tuner-scale" aria-label=move || if view_.get().is_some() { format!("{} cents", js_round(needle.get()) + 0.0) } else { "Sin señal".into() }>
                    {[-50, -25, 0, 25, 50].into_iter().map(|c| view! {
                        <span class="tuner-tick" style=format!("left: {}%", 50 + c)>{if c > 0 { format!("+{c}") } else { c.to_string() }}</span>
                    }).collect_view()}
                    <div class="tuner-zone"></div>
                    <Show when=move || view_.get().is_some()>
                        <i class="tuner-needle" node_ref=aguja style=format!("left: 0; {SUAVE}")></i>
                    </Show>
                </div>
                <div class="tuner-advice">{advice}</div>
                <div class="tuner-level" title="Nivel de entrada">
                    <i node_ref=nivel style=format!("display: block; width: 100%; height: 100%; {SUAVE}")></i>
                </div>
            </div>

            <div class="tuner-strings">
                {move || {
                    let t = tuning.get();
                    let total = t.strings.len();
                    t.strings.iter().enumerate().map(|(i, &midi)| {
                        let p = from_midi(midi.round() as i32, false);
                        let alteracion = if p.accidental > 0 { "♯" } else if p.accidental < 0 { "♭" } else { "" };
                        let nombre = t.names.get(i).cloned().unwrap_or_default();
                        let actual = move || view_.get().is_some_and(|v| v.string == Some(i));
                        view! {
                            <button class="tuner-string" class:ok=move || actual() && in_tune.get() class:current=move || actual() && !in_tune.get() on:click=move |_| reproductor::notas(&[from_midi(midi.round() as i32, false)], 1.6) title="Oír la nota de referencia">
                                <span class="tuner-string-n">{format!("{}.ª", total - i)}</span>
                                <strong>{nombre}</strong>
                                <span class="muted">{format!("{}{}{}", p.letter.as_str(), alteracion, p.octave.unwrap_or(4))}</span>
                            </button>
                        }
                    }).collect_view()
                }}
            </div>
        </section>
    }
}
