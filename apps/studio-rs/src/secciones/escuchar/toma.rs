//! Toma con ritmo (port de TakeRecorder.tsx): graba lo que tocas con metrónomo, en su tiempo real, primero los
//! acordes y después la melodía encima. El metrónomo y la captura comparten reloj (el del AudioContext de la
//! entrada). El seguimiento de acordes y notas es de imelody-core; el metrónomo y el audio de la toma, de
//! @imelody/audio (scheduleTake, por el puente).
use std::rc::Rc;

use imelody_core::analysis::listen::{candidate_to_chord, chords_with_note, ChordTracker, MelodyTracker, NoteFit, TrackerOptions, UpdateOptions};
use imelody_core::analysis::take::{
    close_chord_lengths, close_note_lengths, ms_to_beat, quantize_take, take_beats, uniform_take_chords, PlayedChord, Take, TakeChord, TakeNote,
};
use imelody_core::theory::chord::chord_symbol;
use imelody_core::theory::note::{from_midi, note_to_string};
use leptos::prelude::*;
use wasm_bindgen::JsValue;

use super::puente::{a_fl_studio, a_js, llamar, voicing};
use super::{Escucha, Guardado};
use crate::js;

const LATENCY_KEY: &str = "imelody.take.latency";
pub const GRID_KEY: &str = "imelody.take.grid";
/// Tras terminar la toma aún puede llegar un acorde detectado con retraso.
const TAIL_SECONDS: f64 = 0.9;
/// `STOP_PLAYBACK_EVENT` de usePlayer.ts.
const STOP_PLAYBACK_EVENT: &str = "imelody:stop-playback";

#[derive(Clone, Copy, PartialEq)]
enum Fase {
    Idle,
    CountIn,
    Recording,
}

#[derive(Clone, Copy, PartialEq)]
enum Modo {
    Acordes,
    Melodia,
}

/// `Number(x)` de JS.
fn numero_js(s: &str) -> f64 {
    js::call(&js::window(), "Number", &[JsValue::from_str(s)]).ok().and_then(|v| v.as_f64()).unwrap_or(f64::NAN)
}

fn leer_numero(clave: &str, defecto: f64) -> f64 {
    match js::storage_get(clave) {
        Some(s) => {
            let v = numero_js(&s);
            if v.is_finite() {
                v
            } else {
                defecto
            }
        }
        None => defecto,
    }
}

/// La rejilla guardada (0 | 0.25 | 0.5 | 1).
pub fn rejilla_guardada() -> f64 {
    let v = leer_numero(GRID_KEY, 0.5);
    if v == 0.0 || v == 0.25 || v == 1.0 {
        v
    } else {
        0.5
    }
}

fn texto_numero(v: f64) -> String {
    js_sys::JsString::from(JsValue::from_f64(v)).into()
}

struct Grabacion {
    modo: Modo,
    schedule: JsValue,
    start_time: f64,
    end_time: f64,
    take: Take,
    acordes: ChordTracker,
    melodia: MelodyTracker,
    compensacion_ms: f64,
}

/// Lo que suena de la toma (eventsOf), tocado como lo tocaría el instrumento elegido.
fn eventos(t: &Take, acordes: bool, notas: bool) -> JsValue {
    let arr = js_sys::Array::new();
    let adaptar = |midis: JsValue| llamar("adaptarMidis", &[midis.clone()]).unwrap_or(midis);
    if acordes {
        for c in &t.chords {
            arr.push(&js::obj(&[("midis", adaptar(voicing(&c.chord, &c.played))), ("beat", c.beat.into()), ("length", c.length.into())]));
        }
    }
    if notas {
        for n in &t.notes {
            arr.push(&js::obj(&[("midis", adaptar(a_js(&[n.midi]))), ("beat", n.beat.into()), ("length", n.length.into())]));
        }
    }
    arr.into()
}

/// Bucle de animación (requestAnimationFrame) que se puede cortar.
#[derive(Clone, Copy)]
struct Bucle {
    generacion: StoredValue<u32>,
}

impl Bucle {
    fn parar(self) {
        self.generacion.try_update_value(|g| *g = g.wrapping_add(1));
    }
    fn empezar(self, f: Rc<dyn Fn()>) {
        self.parar();
        let g = self.generacion.get_value();
        fn paso(b: Bucle, g: u32, f: Rc<dyn Fn()>) {
            let _ = request_animation_frame_with_handle(move || {
                if b.generacion.try_get_value() != Some(g) {
                    return;
                }
                f();
                if b.generacion.try_get_value() == Some(g) {
                    paso(b, g, f);
                }
            });
        }
        paso(self, g, f);
    }
}

#[component]
fn Linea(take: Take, posicion: Option<f64>) -> impl IntoView {
    let total = take_beats(take.bars, take.beats_per_bar);
    let midis: Vec<i32> = take.notes.iter().map(|n| n.midi).collect();
    let low = midis.iter().copied().min().unwrap_or(60);
    let high = midis.iter().copied().max().unwrap_or(72);
    let _ = low;
    let filas = 8.max(high - low + 1) as f64;
    let ancho = 1000.0;
    let alto_acordes = 30.0;
    let alto_fila = if midis.is_empty() { 0.0 } else { 5.0f64.max(10.0f64.min(110.0 / filas)) };
    let alto = alto_acordes + if midis.is_empty() { 0.0 } else { filas * alto_fila + 6.0 };
    let x = move |b: f64| (b / total) * ancho;
    let n_lineas = if total.is_finite() && total >= 0.0 { total as usize + 1 } else { 0 };
    let bpb = take.beats_per_bar;
    view! {
        <div class="take-timeline">
            <svg viewBox=format!("0 0 {ancho} {alto}") preserveAspectRatio="none" role="img" aria-label="Línea de tiempo de la toma" style=format!("height: {alto}px;")>
                {(0..n_lineas).map(|b| {
                    let b = b as f64;
                    let clase = if b % bpb == 0.0 { "take-bar" } else { "take-beat" };
                    view! { <line x1=x(b).to_string() x2=x(b).to_string() y1="0" y2=alto.to_string() class=clase vector-effect="non-scaling-stroke"></line> }
                }).collect_view()}
                {take.chords.iter().map(|c| view! {
                    <rect x=(x(c.beat) + 1.0).to_string() y="2" width=2.0f64.max(x(c.length) - 2.0).to_string() height=(alto_acordes - 4.0).to_string() rx="2" class="take-chord"></rect>
                }).collect_view()}
                {take.notes.iter().map(|n| {
                    let fit = match n.fit { NoteFit::Chord => "chord", NoteFit::Scale => "scale", NoteFit::Outside => "outside" };
                    view! {
                        <rect x=x(n.beat).to_string() y=(alto_acordes + (high - n.midi) as f64 * alto_fila + 2.0).to_string()
                            width=4.0f64.max(x(n.length) - 1.0).to_string() height=3.0f64.max(alto_fila - 1.0).to_string() class=format!("take-note {fit}")>
                            <title>{note_to_string(&from_midi(n.midi, false))}</title>
                        </rect>
                    }
                }).collect_view()}
                {posicion.filter(|p| *p >= 0.0).map(|p| view! {
                    <line x1=x(p).to_string() x2=x(p).to_string() y1="0" y2=alto.to_string() class="take-playhead" vector-effect="non-scaling-stroke"></line>
                })}
            </svg>
            <div class="take-labels" style=format!("height: {alto_acordes}px;")>
                {take.chords.iter().map(|c| view! {
                    <span style=format!("left: {}%; width: {}%;", (c.beat / total) * 100.0, (c.length / total) * 100.0)>{chord_symbol(&c.chord)}</span>
                }).collect_view()}
            </div>
        </div>
    }
}

#[component]
pub fn Toma(
    esc: Escucha,
    #[prop(into)] acordes: Signal<Vec<Guardado>>,
    #[prop(into)] clave: Signal<imelody_core::theory::key::Key>,
    #[prop(into)] tempo: Signal<f64>,
    #[prop(into)] pulsos_compas: Signal<f64>,
    #[prop(into)] pulsos_acorde: Signal<f64>,
    toma: RwSignal<Option<Take>>,
    ocupada: Callback<bool>,
    #[prop(into)] ocupada_fuera: Signal<bool>,
    usar_acordes: Callback<Take>,
    mensaje: Callback<String>,
    error: Callback<String>,
) -> impl IntoView {
    let escuchando = esc.escuchando;
    let fase = RwSignal::new(Fase::Idle);
    let compases = RwSignal::new(8.0f64);
    let click = RwSignal::new(true);
    let rejilla = RwSignal::new(rejilla_guardada());
    let latencia = RwSignal::new(leer_numero(LATENCY_KEY, 0.0));
    let posicion = RwSignal::new(None::<f64>);
    let borrador = RwSignal::new(None::<Take>);
    let nota_viva = RwSignal::new(None::<TakeNote>);
    let sonando = RwSignal::new(false);
    let grabacion = StoredValue::new_local(None::<Grabacion>);
    let previa = StoredValue::new_local(None::<(JsValue, JsValue)>);
    let bucle = Bucle { generacion: StoredValue::new(0) };

    let terminar = move || {
        let Some(rec) = grabacion.try_update_value(|g| g.take()).flatten() else { return };
        let _ = js::call(&rec.schedule, "stop", &[]);
        bucle.parar();
        let total = take_beats(rec.take.bars, rec.take.beats_per_bar);
        let resultado = Take {
            chords: close_chord_lengths(&rec.take.chords, total),
            notes: close_note_lengths(&rec.take.notes, total, 2.0),
            ..rec.take
        };
        borrador.set(None);
        fase.set(Fase::Idle);
        posicion.set(None);
        nota_viva.set(None);
        ocupada.run(false);
        toma.set(Some(resultado));
    };

    let id = esc.manejadores.registrar(Rc::new(move |ev| {
        let filtro = esc.filtro.with_value(|f| f.clone());
        let k = clave.get_untracked();
        let inst = esc.instrumento.get_untracked();
        let mut cambio_borrador = None;
        let mut nueva_nota = None;
        let mut fin = false;
        grabacion.update_value(|g| {
            let Some(rec) = g.as_mut() else { return };
            // Pasa de la base de tiempo del frame al reloj de audio, descontando la latencia.
            let a_pulso = |t: f64| {
                let ms = ev.context_time * 1000.0 - (ev.time_ms - t) - rec.compensacion_ms;
                ms_to_beat(ms, rec.start_time * 1000.0, rec.take.bpm)
            };
            let total = take_beats(rec.take.bars, rec.take.beats_per_bar);
            if rec.modo == Modo::Acordes {
                let opciones = UpdateOptions { key: Some(k), filter: filtro.clone(), instrument: Some(inst) };
                let st = rec.acordes.update(ev.analysis, ev.time_ms, &opciones);
                if let Some(commit) = &st.commit {
                    let beat = a_pulso(st.commit_onset_ms);
                    if beat >= -1.0 && beat < total {
                        if let Ok(chord) = candidate_to_chord(commit, Some(&k)) {
                            rec.take.chords.push(TakeChord { chord, played: st.commit_notes.clone(), beat: beat.max(0.0), length: 0.0 });
                            cambio_borrador = Some(Take { chords: close_chord_lengths(&rec.take.chords, total), ..rec.take.clone() });
                        }
                    }
                }
            } else if let Some(midi) = rec.melodia.update(ev.analysis, ev.time_ms) {
                let beat = a_pulso(rec.melodia.last_note_onset_ms);
                if beat >= -0.5 && beat < total {
                    let progresion: Vec<_> = rec.take.chords.iter().map(|c| c.chord.clone()).collect();
                    let fit = if progresion.is_empty() {
                        NoteFit::Scale
                    } else if chords_with_note(midi, &progresion).is_empty() {
                        NoteFit::Outside
                    } else {
                        NoteFit::Chord
                    };
                    let nota = TakeNote { midi, beat: beat.max(0.0), length: 0.0, fit };
                    rec.take.notes.push(nota.clone());
                    cambio_borrador = Some(Take { notes: close_note_lengths(&rec.take.notes, total, 2.0), ..rec.take.clone() });
                    nueva_nota = Some(nota);
                }
            }
            fin = ev.context_time > rec.end_time + TAIL_SECONDS;
        });
        if let Some(b) = cambio_borrador {
            borrador.set(Some(b));
        }
        if let Some(n) = nueva_nota {
            nota_viva.set(Some(n));
        }
        if fin {
            terminar();
        }
    }));

    let parar_previa = move || {
        let Some((contexto, schedule)) = previa.try_update_value(|p| p.take()).flatten() else { return };
        let _ = js::call(&schedule, "stop", &[]);
        let _ = js::call(&contexto, "close", &[]);
        bucle.parar();
        sonando.set(false);
        posicion.set(None);
    };
    // Si se vuelve atrás o se cambia de pestaña, la toma deja de sonar.
    let oyente = window_event_listener_untyped(STOP_PLAYBACK_EVENT, move |_| parar_previa());
    on_cleanup(move || {
        oyente.remove();
        esc.manejadores.quitar(id);
        bucle.parar();
        if let Some(Some(rec)) = grabacion.try_with_value(|g| g.as_ref().map(|r| r.schedule.clone())) {
            let _ = js::call(&rec, "stop", &[]);
        }
        parar_previa();
    });
    // Las tomas suenan con el instrumento elegido: sus grabaciones se cargan ya.
    leptos::task::spawn_local(async move {
        let _ = super::puente::esperar("cargarMuestrasToma", &[]).await;
    });
    // Si se deja de escuchar en plena toma, se conserva lo grabado hasta ahí.
    Effect::new(move |_| {
        if !escuchando.get() && grabacion.with_value(|g| g.is_some()) {
            terminar();
        }
    });

    let seguir = move |contexto: JsValue, schedule: JsValue, al_pulso: Rc<dyn Fn(f64)>| {
        let inicio = js::get(&schedule, "startTime").as_f64().unwrap_or(0.0);
        let spb = js::get(&schedule, "secondsPerBeat").as_f64().unwrap_or(0.5);
        bucle.empezar(Rc::new(move || {
            let ahora = js::get(&contexto, "currentTime").as_f64().unwrap_or(0.0);
            let beat = (ahora - inicio) / spb;
            posicion.set(Some(beat));
            al_pulso(beat);
        }));
    };

    let grabar = move |modo: Modo| {
        let reloj = esc.entrada.with_value(|e| e.as_ref().map(|e| js::get(e, "clock")));
        let Some(reloj) = reloj.filter(|r| !r.is_null() && !r.is_undefined()) else {
            error.run("Pulsa primero “Empezar a escuchar”.".into());
            return;
        };
        parar_previa();
        let t = toma.get_untracked();
        let con_toma = t.as_ref().is_some_and(|t| !t.chords.is_empty());
        let bpb = pulsos_compas.get_untracked();
        // La melodía se graba sobre los acordes de la toma o, si no hay, sobre tu progresión.
        let total = (if modo == Modo::Melodia && con_toma { t.as_ref().unwrap().bars } else { compases.get_untracked() }) * bpb;
        let fondo: Vec<TakeChord> = if modo == Modo::Melodia {
            if con_toma {
                quantize_take(t.as_ref().unwrap(), rejilla.get_untracked()).chords
            } else {
                let tocadas: Vec<PlayedChord> = acordes.get_untracked().into_iter().map(|g| PlayedChord { chord: g.chord, played: g.played }).collect();
                uniform_take_chords(&tocadas, pulsos_acorde.get_untracked(), total)
            }
        } else {
            vec![]
        };
        if modo == Modo::Melodia && fondo.is_empty() {
            error.run("Necesitas acordes: toca una progresión o graba una toma de acordes primero.".into());
            return;
        }
        let base = if modo == Modo::Melodia && con_toma {
            Take { notes: vec![], chords: fondo, ..t.unwrap() }
        } else {
            Take { bpm: tempo.get_untracked(), beats_per_bar: bpb, bars: total / bpb, chords: fondo, notes: vec![] }
        };
        let contexto = js::get(&reloj, "context");
        let opciones = js::obj(&[
            ("bpm", base.bpm.into()),
            ("beatsPerBar", base.beats_per_bar.into()),
            ("countInBars", 1.into()),
            ("bars", base.bars.into()),
            ("click", click.get_untracked().into()),
            ("events", if modo == Modo::Melodia { eventos(&base, true, false) } else { js_sys::Array::new().into() }),
            ("samples", llamar("muestrasToma", &[]).unwrap_or(JsValue::NULL)),
            ("volume", llamar("volumen", &[]).unwrap_or(JsValue::from(1.0))),
        ]);
        let Ok(schedule) = llamar("scheduleTake", &[contexto.clone(), opciones]) else { return };
        let latencia_s = js::get(&reloj, "latencySeconds").as_f64().unwrap_or(0.0);
        grabacion.set_value(Some(Grabacion {
            modo,
            start_time: js::get(&schedule, "startTime").as_f64().unwrap_or(0.0),
            end_time: js::get(&schedule, "endTime").as_f64().unwrap_or(0.0),
            schedule: schedule.clone(),
            take: base.clone(),
            acordes: ChordTracker::new(TrackerOptions { commit_ms: Some(350.0), new_notes_commit_ms: Some(350.0), commit_after_onset_ms: Some(300.0), ..Default::default() }),
            melodia: MelodyTracker::new(),
            compensacion_ms: latencia_s * 1000.0 + latencia.get_untracked(),
        }));
        ocupada.run(true);
        borrador.set(Some(base));
        nota_viva.set(None);
        fase.set(Fase::CountIn);
        seguir(contexto, schedule, Rc::new(move |beat| fase.set(if beat < 0.0 { Fase::CountIn } else { Fase::Recording })));
    };

    let mostrada = Memo::new(move |_| toma.get().map(|t| quantize_take(&t, rejilla.get())));

    let reproducir = move |con_acordes: bool, con_notas: bool| {
        let Some(s) = mostrada.get_untracked() else { return };
        parar_previa();
        let Ok(contexto) = llamar("nuevoContexto", &[]) else { return };
        let _ = js::call(&contexto, "resume", &[]);
        let opciones = js::obj(&[
            ("bpm", s.bpm.into()),
            ("beatsPerBar", s.beats_per_bar.into()),
            ("countInBars", 0.into()),
            ("bars", s.bars.into()),
            ("click", false.into()),
            ("events", eventos(&s, con_acordes, con_notas)),
            ("samples", llamar("muestrasToma", &[]).unwrap_or(JsValue::NULL)),
            ("volume", llamar("volumen", &[]).unwrap_or(JsValue::from(1.0))),
        ]);
        let Ok(schedule) = llamar("scheduleTake", &[contexto.clone(), opciones]) else { return };
        previa.set_value(Some((contexto.clone(), schedule.clone())));
        sonando.set(true);
        let total = take_beats(s.bars, s.beats_per_bar);
        seguir(contexto, schedule, Rc::new(move |beat| {
            if beat > total {
                parar_previa();
            }
        }));
    };

    let a_fl = move || {
        let Some(s) = mostrada.get_untracked() else { return };
        let acordes_js = js_sys::Array::new();
        for c in &s.chords {
            acordes_js.push(&js::obj(&[("midis", voicing(&c.chord, &c.played)), ("beat", c.beat.into()), ("length", c.length.into())]));
        }
        let datos = js::obj(&[("chords", acordes_js.into()), ("notes", a_js(&s.notes))]);
        let bytes = llamar("takeToMidi", &[datos, s.bpm.into()]).unwrap_or(JsValue::NULL);
        let nombre: String = format!("Toma {} BPM - {}", texto_numero(s.bpm), s.chords.iter().map(|c| chord_symbol(&c.chord)).collect::<Vec<_>>().join(" "))
            .replace('/', "-")
            .chars()
            .take(70)
            .collect();
        leptos::task::spawn_local(async move {
            let r = a_fl_studio(bytes, &nombre).await;
            let m = r.message.unwrap_or_default();
            mensaje.run(m.clone());
            if !r.ok {
                error.run(m);
            }
        });
    };

    let grabando = move || fase.get() != Fase::Idle;
    let actual = move || if grabando() { borrador.get() } else { mostrada.get() };
    let puede_melodia = move || toma.with(|t| t.as_ref().is_some_and(|t| !t.chords.is_empty())) || acordes.with(|a| !a.is_empty());

    view! {
        <p class="muted" style="font-size: 13px; margin: 6px 0px 10px;">
            "Primero graba los acordes con el metrónomo y después la melodía encima. Se guarda cuándo tocaste cada cosa."
        </p>

        <div class="row" style="align-items: flex-end;">
            {move || if grabando() {
                view! { <button class="btn" on:click=move |_| terminar()>"■ Terminar toma"</button> }.into_any()
            } else {
                view! {
                    <button class="btn" disabled=move || !escuchando.get() || ocupada_fuera.get() on:click=move |_| grabar(Modo::Acordes)>"● Grabar acordes"</button>
                    <button class="btn ghost" disabled=move || !escuchando.get() || ocupada_fuera.get() || !puede_melodia() on:click=move |_| grabar(Modo::Melodia)>"● Grabar melodía"</button>
                }.into_any()
            }}
            <div class="field">
                <label for="take-bars">"Compases"</label>
                <select id="take-bars" prop:value=move || texto_numero(compases.get()) disabled=grabando on:change=move |e| compases.set(numero_js(&event_target_value(&e)))>
                    {[4, 8, 12, 16, 24, 32].into_iter().map(|b| view! { <option value=b.to_string()>{b}</option> }).collect_view()}
                </select>
            </div>
            <div class="field">
                <label for="take-grid">"Ajustar a"</label>
                <select id="take-grid" prop:value=move || texto_numero(rejilla.get()) on:change=move |e| {
                    let v = numero_js(&event_target_value(&e));
                    rejilla.set(v);
                    js::storage_set(GRID_KEY, &texto_numero(v));
                }>
                    <option value="1">"Negras"</option>
                    <option value="0.5">"Corcheas"</option>
                    <option value="0.25">"Semicorcheas"</option>
                    <option value="0">"Sin ajustar"</option>
                </select>
            </div>
            <label class="muted" style="font-size: 13px; display: inline-flex; gap: 6px; align-items: center; padding-bottom: 5px;">
                <input type="checkbox" prop:checked=move || click.get() disabled=grabando on:change=move |e| click.set(event_target_checked(&e)) />
                "Metrónomo"
            </label>
            <div class="field">
                <label for="take-latency" title="Si todo queda corrido, ajusta aquí. Positivo: adelanta lo grabado.">"Sincronía (ms)"</label>
                <input id="take-latency" type="number" step="10" min="-300" max="300" prop:value=move || texto_numero(latencia.get()) disabled=grabando
                    style="width: 76px;" on:input=move |e| {
                        let n = numero_js(&event_target_value(&e));
                        let v = (if n.is_nan() || n == 0.0 { 0.0 } else { n }).clamp(-300.0, 300.0);
                        latencia.set(v);
                        js::storage_set(LATENCY_KEY, &texto_numero(v));
                    } />
            </div>
            <div class="spacer"></div>
            {move || (grabando() || sonando.get()).then(|| {
                let pos = posicion.get();
                let bpb_actual = actual().map(|t| t.beats_per_bar).unwrap_or_else(|| pulsos_compas.get());
                let beat_index = pos.map(|p| p.floor()).unwrap_or(0.0);
                let cuenta = pos.filter(|p| *p < 0.0).map(|p| (-p).ceil());
                let compas_txt = match pos {
                    Some(p) if p >= 0.0 => format!("{}.{}", texto_numero((p / bpb_actual).floor() + 1.0), texto_numero(beat_index % bpb_actual + 1.0)),
                    _ => "--".to_string(),
                };
                let led = match pos { None => -1.0, Some(_) => ((beat_index % bpb_actual) + bpb_actual) % bpb_actual };
                let f = fase.get();
                view! {
                    <div class="take-status">
                        <output class=format!("lcd {}", if f == Fase::Recording { "take-rec" } else { "" })>{cuenta.map(texto_numero).unwrap_or(compas_txt)}</output>
                        <div class="beats" aria-hidden="true">
                            {(0..bpb_actual.max(0.0) as usize).map(|i| view! {
                                <span class=format!("beat {} {}", if i == 0 { "accent" } else { "" }, if i as f64 == led { "on" } else { "" })></span>
                            }).collect_view()}
                        </div>
                        <span class="muted" style="font-size: 12px;">{match f { Fase::CountIn => "Prepárate…", Fase::Recording => "Grabando", Fase::Idle => "Reproduciendo" }}</span>
                    </div>
                }
            })}
        </div>

        {move || (!escuchando.get()).then(|| view! { <p class="muted" style="font-size: 13px; margin: 8px 0px 0px;">"Pulsa “Empezar a escuchar” para poder grabar."</p> })}

        {move || nota_viva.get().filter(|_| grabando()).map(|n| {
            let (fit, texto) = match n.fit {
                NoteFit::Chord => ("chord", "✓ está en tu progresión"),
                NoteFit::Scale => ("scale", "sin acordes con los que comparar"),
                NoteFit::Outside => ("outside", "✕ no está en tu progresión"),
            };
            view! { <p class=format!("take-live {fit}") aria-live="polite">{note_to_string(&from_midi(n.midi, false))}" · "{texto}</p> }
        })}

        {move || actual().filter(|t| !t.chords.is_empty() || !t.notes.is_empty() || grabando()).map(|t| {
            let pos = if grabando() || sonando.get() { posicion.get() } else { None };
            view! { <Linea take=t posicion=pos /> }
        })}

        {move || mostrada.get().filter(|_| !grabando()).map(|s| {
            let dentro = s.notes.iter().filter(|n| n.fit == NoteFit::Chord).count();
            let fuera = s.notes.iter().filter(|n| n.fit == NoteFit::Outside).count();
            let bpm = texto_numero(s.bpm);
            let hay_notas = !s.notes.is_empty();
            let hay_acordes = !s.chords.is_empty();
            let s2 = s.clone();
            view! {
                <p class="muted" style="font-size: 13px; margin: 8px 0px 0px;">
                    {format!("{} compases a {} BPM · {} acordes · {} notas", texto_numero(s.bars), bpm, s.chords.len(), s.notes.len())}
                    {hay_notas.then(|| format!(" ({dentro} en la progresión, {fuera} fuera)"))}
                </p>
                <div class="row" style="margin-top: 10px;">
                    {move || if sonando.get() {
                        view! { <button class="btn ghost small" on:click=move |_| parar_previa()>"■ Parar"</button> }.into_any()
                    } else {
                        view! {
                            <button class="btn ghost small" on:click=move |_| reproducir(true, true)>"▶ Escuchar toma"</button>
                            {hay_notas.then(|| view! { <button class="btn ghost small" on:click=move |_| reproducir(false, true)>"▶ Solo melodía"</button> })}
                        }.into_any()
                    }}
                    <button class="btn small" on:click=move |_| a_fl()>"Toma a FL Studio"</button>
                    {hay_acordes.then(|| view! { <button class="btn ghost small" on:click=move |_| usar_acordes.run(s2.clone())>"Copiar a mi progresión"</button> })}
                    <button class="btn ghost small" on:click=move |_| toma.set(None)>"Borrar toma"</button>
                </div>
                <p class="muted" style="font-size: 12px; margin: 8px 0px 0px;">
                    {format!("Pon FL a {bpm} BPM para que coincida. Si todo queda corrido por igual, ajusta “Sincronía”.")}
                </p>
            }
        })}
    }
}
