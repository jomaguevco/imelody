//! Teclado MIDI compartido y grabación de melodías con él: lo que usan «Melodías» y «MIDI».
//! Port de `MidiStatus`/`PadLegend` (MidiStatus.tsx), `useMidiRecorder` (useMidiRecorder.ts) y `MidiRecordBar`
//! (MidiRecordBar.tsx). El gestor del teclado sigue siendo el de JS (`imelodyIslands.midiKeyboard()`).
use std::collections::HashMap;

use imelody_core::melody::generator::{Melody, MelodyNote};
use imelody_core::theory::note::Pitch;
use leptos::prelude::*;
use wasm_bindgen::{JsCast, JsValue};

use super::player;
use crate::js;

/* ---------------- Teclado MIDI compartido (gestor de JS) ---------------- */

#[derive(Clone, Default, PartialEq)]
pub struct Puerto {
    pub name: String,
    pub main: bool,
    pub busy: bool,
}

/// El estado del teclado MIDI compartido (`MidiKeyboardState`).
#[derive(Clone, Default, PartialEq)]
pub struct EstadoMidi {
    pub status: String,
    pub ports: Vec<Puerto>,
    pub device_label: Option<String>,
    pub sustain: bool,
    /// Teclas pulsadas ahora mismo (sin orden).
    pub held: Vec<i32>,
    /// ¿Lo que se toca suena por el reproductor?
    pub sound: bool,
    pub error: Option<String>,
    /// -1…+1.
    pub pitch_bend: f64,
    /// Último valor de cada CC recibido (en el orden de `Object.keys`).
    pub cc: Vec<(i32, f64)>,
    /// Controlador del último CC.
    pub last_cc: Option<i32>,
}

impl EstadoMidi {
    pub fn conectado(&self) -> bool {
        self.status == "connected" && !self.ports.is_empty()
    }
}

pub fn leer_estado(manager: &JsValue) -> EstadoMidi {
    let Ok(s) = js::call(manager, "getState", &[]) else { return EstadoMidi::default() };
    let ports = js_sys::Array::from(&js::get(&s, "ports"))
        .iter()
        .map(|p| Puerto {
            name: js::get(&p, "name").as_string().unwrap_or_default(),
            main: js::get(&p, "main").is_truthy(),
            busy: js::get(&p, "busy").is_truthy(),
        })
        .collect();
    let held = js::get(&s, "held");
    let held = if held.is_undefined() { vec![] } else { js_sys::Array::from(&held).iter().filter_map(|m| m.as_f64()).map(|m| m as i32).collect() };
    let cc_obj = js::get(&s, "cc");
    let cc = if cc_obj.is_object() {
        js_sys::Object::entries(cc_obj.unchecked_ref())
            .iter()
            .filter_map(|e| {
                let e = js_sys::Array::from(&e);
                let k = e.get(0).as_string()?.parse::<i32>().ok()?;
                Some((k, e.get(1).as_f64().unwrap_or(0.0)))
            })
            .collect()
    } else {
        vec![]
    };
    let last = js::get(&s, "lastCc");
    EstadoMidi {
        status: js::get(&s, "status").as_string().unwrap_or_default(),
        ports,
        device_label: js::get(&s, "deviceLabel").as_string(),
        sustain: js::get(&s, "sustain").is_truthy(),
        held,
        sound: js::get(&s, "sound").is_truthy(),
        error: js::get(&s, "error").as_string(),
        pitch_bend: js::get(&s, "pitchBend").as_f64().unwrap_or(0.0),
        cc,
        last_cc: if last.is_object() { js::get(&last, "controller").as_f64().map(|c| c as i32) } else { None },
    }
}

/// Se conecta al gestor MIDI de JS: estado, teclas y pads. Las suscripciones se quitan al desmontar.
pub fn usar_midi(estado: RwSignal<EstadoMidi>, nota: impl Fn(JsValue) + 'static, pad: impl Fn(JsValue) + 'static) -> StoredValue<Option<JsValue>, LocalStorage> {
    let manager = StoredValue::new_local(None::<JsValue>);
    let bajas = StoredValue::new_local(Vec::<JsValue>::new());
    leptos::task::spawn_local(async move {
        let Ok(m) = js::call_async(&js::islas(), "midiKeyboard", &[]).await else { return };
        let subs = vec![
            js::call(&m, "subscribe", &[js::cb0({
                let m = m.clone();
                move || {
                    let _ = estado.try_set(leer_estado(&m));
                }
            })]),
            js::call(&m, "onNote", &[js::cb1(nota)]),
            js::call(&m, "onPad", &[js::cb1(pad)]),
        ];
        let subs: Vec<JsValue> = subs.into_iter().filter_map(Result::ok).collect();
        let _ = js::call(&m, "autoConnect", &[]);
        if bajas.try_update_value(|b| b.extend(subs.iter().cloned())).is_none() {
            // La sección ya se desmontó mientras llegaba el módulo.
            for f in &subs {
                let _ = f.unchecked_ref::<js_sys::Function>().call0(&JsValue::NULL);
            }
            return;
        }
        let _ = estado.try_set(leer_estado(&m));
        manager.set_value(Some(m));
    });
    on_cleanup(move || {
        if let Some(fs) = bajas.try_get_value() {
            for f in fs {
                let _ = f.unchecked_ref::<js_sys::Function>().call0(&JsValue::NULL);
            }
        }
    });
    manager
}

/// Llama a un método del gestor (si ya cargó).
pub fn gestor(manager: StoredValue<Option<JsValue>, LocalStorage>, metodo: &str, args: &[JsValue]) {
    if let Some(m) = manager.try_get_value().flatten() {
        let _ = js::call(&m, metodo, args);
    }
}

/// Indicador del teclado MIDI (port de `MidiStatus`): punto de estado + nombre del aparato.
#[component]
pub fn EstadoTeclado(estado: RwSignal<EstadoMidi>, manager: StoredValue<Option<JsValue>, LocalStorage>, #[prop(optional)] compacto: bool) -> impl IntoView {
    let vista = Memo::new(move |_| {
        let kb = estado.get();
        let ocupado = kb.ports.iter().any(|p| p.busy);
        let con_aparato = kb.conectado();
        let nombre = kb.device_label.clone().unwrap_or_default();
        let (mut tono, mut texto, mut titulo) =
            ("off", "Conectar teclado MIDI".to_string(), "Conecta un teclado o controlador MIDI (por ejemplo, Arturia MiniLab 3).".to_string());
        match kb.status.as_str() {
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
            "connected" if !con_aparato => {
                tono = "warn";
                texto = "Sin teclado MIDI".into();
                titulo = "No se detecta ningún aparato. Conéctalo por USB: aparecerá aquí solo.".into();
            }
            "connected" if ocupado => {
                tono = "warn";
                texto = format!("{nombre} en uso por otro programa");
                titulo = "Otro programa (por ejemplo, FL Studio) tiene abierto el puerto MIDI. Ciérralo o desactiva el puerto allí.".into();
            }
            "connected" => {
                tono = "on";
                texto = format!("{nombre} conectado");
                titulo = kb.ports.iter().map(|p| format!("{}{}", p.name, if p.main { " (principal)" } else { "" })).collect::<Vec<_>>().join(" · ");
            }
            _ => {}
        }
        let pulsable = kb.status == "idle" || kb.status == "denied";
        (tono, texto, titulo, pulsable, con_aparato && kb.sustain)
    });
    let conectar = move |_| {
        if vista.get_untracked().3 {
            gestor(manager, "connect", &[false.into()]);
        }
    };
    view! {
        <button type="button" class=move || format!("midi-status {} {}", vista.get().0, if compacto { "compact" } else { "" })
            on:click=conectar disabled=move || !vista.get().3 title=move || vista.get().2 aria-live="polite">
            <span class="midi-dot" aria-hidden="true"></span>
            <span class="midi-status-text">{move || vista.get().1}</span>
            <Show when=move || vista.get().4><span class="midi-tag">"Pedal"</span></Show>
        </button>
    }
}

/// Leyenda de los pads del controlador (port de `PadLegend`).
#[component]
pub fn LeyendaPads(items: [Option<&'static str>; 8], activo: RwSignal<i32>) -> impl IntoView {
    view! {
        <div class="midi-pads" aria-label="Pads del controlador">
            {items.into_iter().enumerate().map(|(i, l)| view! {
                <div class=move || format!("midi-pad {} {}", if l.is_some() { "" } else { "unused" }, if activo.get() == i as i32 { "hit" } else { "" })>
                    <span class="midi-pad-n">{format!("Pad {}", i + 1)}</span>
                    <span class="midi-pad-label">{l.unwrap_or("—")}</span>
                </div>
            }).collect_view()}
        </div>
    }
}

/* ---------------- Grabación (useMidiRecorder + MidiRecordBar) ---------------- */

const AJUSTES_CLAVE: &str = "imelody.midi.record";
const REJILLAS: [(f64, &str, &str); 3] = [(0.5, "1/8", "Corcheas"), (0.25, "1/16", "Semicorcheas"), (0.125, "1/32", "Fusas")];
/// Duración mínima que se respeta; por debajo se iguala a la rejilla.
const MIN_PULSOS: f64 = 1.0 / 16.0;
const PULSOS_COMPAS: f64 = 4.0;

#[derive(Clone, Copy, PartialEq)]
pub struct Ajustes {
    pub metronome: bool,
    pub grid: f64,
}

/// Ajustes de grabación recordados entre sesiones (misma clave y formato que `useRecordSettings`).
fn leer_ajustes() -> Ajustes {
    let v: serde_json::Value = js::storage_get(AJUSTES_CLAVE).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
    let grid = v.get("grid").and_then(serde_json::Value::as_f64).filter(|g| REJILLAS.iter().any(|r| r.0 == *g)).unwrap_or(0.25);
    Ajustes { metronome: v.get("metronome").and_then(serde_json::Value::as_bool).unwrap_or(true), grid }
}

fn guardar_ajustes(a: Ajustes) {
    js::storage_set(AJUSTES_CLAVE, &format!("{{\"metronome\":{},\"grid\":{}}}", a.metronome, a.grid));
}

pub fn ahora() -> f64 {
    let perf = js::get(&js::window(), "performance");
    js::call(&perf, "now", &[]).ok().and_then(|v| v.as_f64()).unwrap_or_else(js_sys::Date::now)
}

/// Estado de la grabación (port de `useMidiRecorder`). Es `Copy`: señales y valores guardados.
#[derive(Clone, Copy)]
pub struct Grabadora {
    pub tempo: RwSignal<f64>,
    pub ajustes: RwSignal<Ajustes>,
    pub grabando: RwSignal<bool>,
    pub cuenta: RwSignal<i32>,
    pub n_notas: RwSignal<usize>,
    pub melodia: RwSignal<Option<Melody>>,
    inicio: StoredValue<f64>,
    abiertas: StoredValue<HashMap<i32, (f64, Pitch)>>,
    grabadas: StoredValue<Vec<MelodyNote>>,
    metro_propio: StoredValue<bool>,
    temporizador: StoredValue<Option<IntervalHandle>>,
}

impl Grabadora {
    /// Con los ajustes guardados. Al desmontar se deja de grabar y se apaga el clic si lo encendió.
    pub fn new(tempo: RwSignal<f64>) -> Self {
        let g = Grabadora {
            tempo,
            ajustes: RwSignal::new(leer_ajustes()),
            grabando: RwSignal::new(false),
            cuenta: RwSignal::new(0),
            n_notas: RwSignal::new(0),
            melodia: RwSignal::new(None),
            inicio: StoredValue::new(0.0),
            abiertas: StoredValue::new(HashMap::new()),
            grabadas: StoredValue::new(Vec::new()),
            metro_propio: StoredValue::new(false),
            temporizador: StoredValue::new(None),
        };
        on_cleanup(move || {
            g.parar_cuenta();
            g.soltar_metronomo();
        });
        g
    }

    fn a_pulsos(self, ms: f64) -> f64 {
        ms * self.tempo.get_untracked() / 60000.0
    }

    fn cuantizar(self, pulsos: f64) -> f64 {
        let g = self.ajustes.get_untracked().grid;
        if g > 0.0 {
            (pulsos / g).round() * g
        } else {
            pulsos
        }
    }

    fn cerrar_nota(self, (inicio_ms, altura): (f64, Pitch), fin_ms: f64) {
        let g = self.ajustes.get_untracked().grid;
        let crudo = self.a_pulsos(inicio_ms - self.inicio.get_value());
        // Lo tocado claramente antes del primer pulso (durante la cuenta atrás) no cuenta.
        if crudo < -(if g != 0.0 { g } else { 0.25 }) / 2.0 {
            return;
        }
        let start = self.cuantizar(crudo).max(0.0);
        let duration = self.cuantizar(self.a_pulsos(fin_ms - inicio_ms)).max(if g != 0.0 { g } else { MIN_PULSOS });
        self.grabadas.update_value(|v| v.push(MelodyNote { pitch: altura, start, duration }));
        self.n_notas.set(self.grabadas.with_value(Vec::len));
    }

    /// Una tecla del teclado compartido (evento `KeyNoteEvent` de JS).
    pub fn nota(self, e: JsValue) {
        if !self.grabando.get_untracked() {
            return;
        }
        let midi = js::get(&e, "midi").as_f64().unwrap_or(0.0) as i32;
        if js::get(&e, "type").as_string().as_deref() == Some("on") {
            let Ok(altura) = serde_wasm_bindgen::from_value::<Pitch>(js::get(&e, "pitch")) else { return };
            let t = ahora();
            self.abiertas.update_value(|a| {
                a.entry(midi).or_insert((t, altura));
            });
        } else if let Some(abierta) = self.abiertas.try_update_value(|a| a.remove(&midi)).flatten() {
            self.cerrar_nota(abierta, ahora());
        }
    }

    fn parar_cuenta(self) {
        if let Some(h) = self.temporizador.try_get_value().flatten() {
            h.clear();
        }
        let _ = self.temporizador.try_set_value(None);
    }

    fn soltar_metronomo(self) {
        if self.metro_propio.try_get_value() == Some(true) {
            let _ = js::call(&player(), "stopMetronome", &[]);
            self.metro_propio.set_value(false);
        }
    }

    pub async fn empezar(self) {
        if self.grabando.get_untracked() {
            return;
        }
        self.grabadas.set_value(Vec::new());
        self.abiertas.set_value(HashMap::new());
        self.n_notas.set(0);
        self.melodia.set(None);
        let mut empieza = ahora();
        let p = player();
        if self.ajustes.get_untracked().metronome && !js::get(&p, "metronomeRunning").is_truthy() {
            let bpm = self.tempo.get_untracked();
            let opts = js::obj(&[("bpm", bpm.into()), ("beatsPerBar", PULSOS_COMPAS.into())]);
            if js::call_async(&p, "startMetronome", &[opts]).await.is_ok() {
                self.metro_propio.set_value(true);
                // El primer clic suena ~120 ms después; se graba tras un compás de cuenta atrás.
                let pulso_ms = 60000.0 / bpm;
                empieza = ahora() + 120.0 + PULSOS_COMPAS * pulso_ms;
                self.cuenta.set(PULSOS_COMPAS as i32);
                self.parar_cuenta();
                let h = set_interval_with_handle(
                    move || {
                        let quedan = ((empieza - ahora()) / pulso_ms).ceil() as i32;
                        if quedan <= 0 {
                            let _ = self.cuenta.try_set(0);
                            self.parar_cuenta();
                        } else {
                            let _ = self.cuenta.try_set(quedan);
                        }
                    },
                    std::time::Duration::from_millis(40),
                )
                .ok();
                self.temporizador.set_value(h);
            }
            // Sin audio: se graba sin clic.
        }
        self.inicio.set_value(empieza);
        self.grabando.set(true);
    }

    pub fn detener(self) {
        if !self.grabando.get_untracked() {
            return;
        }
        self.grabando.set(false);
        self.parar_cuenta();
        self.cuenta.set(0);
        let t = ahora();
        let abiertas: Vec<(f64, Pitch)> = self.abiertas.with_value(|a| a.values().cloned().collect());
        for a in abiertas {
            self.cerrar_nota(a, t);
        }
        self.abiertas.set_value(HashMap::new());
        self.soltar_metronomo();
        let mut notas = self.grabadas.get_value();
        notas.sort_by(|a, b| a.start.total_cmp(&b.start));
        self.n_notas.set(notas.len());
        if !notas.is_empty() {
            let fin = notas.iter().fold(0.0_f64, |m, n| m.max(n.start + n.duration));
            self.melodia.set(Some(Melody { notes: notas, beats_per_bar: PULSOS_COMPAS, bars: (fin / PULSOS_COMPAS).ceil().max(1.0), seed: 0.0 }));
        }
    }

    pub fn alternar(self) {
        if self.grabando.get_untracked() {
            self.detener();
        } else {
            leptos::task::spawn_local(async move { self.empezar().await });
        }
    }
}

/// Botón de grabar/detener con metrónomo y rejilla (port de `MidiRecordBar`).
#[component]
pub fn BarraGrabacion(rec: Grabadora) -> impl IntoView {
    let (ajustes, grabando, tempo) = (rec.ajustes, rec.grabando, rec.tempo);
    let cambiar = move |f: &dyn Fn(&mut Ajustes)| {
        let mut a = ajustes.get_untracked();
        f(&mut a);
        ajustes.set(a);
        guardar_ajustes(a);
    };
    view! {
        <div class="row" style="gap: 10px">
            {move || if grabando.get() {
                view! {
                    <button class="btn" on:click=move |_| rec.detener()>
                        <span class="midi-rec-dot square" aria-hidden="true"></span>
                        "Detener"
                    </button>
                }.into_any()
            } else {
                view! {
                    <button class="btn" on:click=move |_| leptos::task::spawn_local(async move { rec.empezar().await })>
                        <span class="midi-rec-dot" aria-hidden="true"></span>
                        "Grabar"
                    </button>
                }.into_any()
            }}
            <label class="row" style="gap: 6px" title="Clic de metrónomo y un compás de cuenta atrás antes de grabar">
                <input type="checkbox" prop:checked=move || ajustes.get().metronome disabled=move || grabando.get()
                    on:change=move |e| { let v = event_target_checked(&e); cambiar(&|a| a.metronome = v) } />
                <span class="muted" style="font-size: 13px">"Metrónomo y cuenta atrás"</span>
            </label>
            <span class="muted" style="font-size: 13px">"Cuantizar"</span>
            <div class="seg" role="group" aria-label="Rejilla de cuantización">
                {REJILLAS.iter().map(|&(valor, etiqueta, titulo)| view! {
                    <button type="button" class=move || if ajustes.get().grid == valor { "active" } else { "" }
                        on:click=move |_| cambiar(&|a| a.grid = valor) title=titulo>
                        {etiqueta}
                    </button>
                }).collect_view()}
            </div>
            <span class="muted" style="font-size: 13px">
                {move || if !grabando.get() {
                    String::new()
                } else if rec.cuenta.get() > 0 {
                    format!("Cuenta atrás: {}", rec.cuenta.get())
                } else {
                    format!("Grabando a {} BPM · {} notas", tempo.get(), rec.n_notas.get())
                }}
            </span>
        </div>
    }
}
