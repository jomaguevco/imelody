//! «Descubridor de melodías» (port de apps/studio/src/components/MelodyPanel.tsx, con su `RecordedMelody`,
//! la grabación de `useMidiRecorder`, `MidiRecordBar`, `MidiStatus` compacto y `PadLegend`).
//! El teclado MIDI sigue siendo el gestor compartido de JS (`imelodyIslands.midiKeyboard()`), y la exportación a
//! MIDI/WAV la de @imelody/audio (`imelodyIslands.melodyExport()`).
use std::collections::HashMap;

use imelody_core::melody::generator::{generate_melody, Melody, MelodyNote, MelodyOptions};
use imelody_core::theory::key::Mode;
use imelody_core::theory::note::Pitch;
use imelody_core::theory::progression::{realize_template, suggest_progressions, Progression, ProgressionFilter, PROGRESSION_TEMPLATES};
use imelody_core::theory::scale::{list_scale_types, scale};
use leptos::html;
use leptos::prelude::*;
use wasm_bindgen::{JsCast, JsValue};

use crate::ctx::Ctx;
use crate::js;

const CONTORNOS: [(&str, &str); 5] =
    [("wave", "Ondulado"), ("ascending", "Ascendente"), ("descending", "Descendente"), ("arch", "Arco"), ("random", "Libre")];

fn player() -> JsValue {
    js::get(&js::islas(), "player")
}

fn modo_txt(m: Mode) -> &'static str {
    if m == Mode::Major {
        "major"
    } else {
        "minor"
    }
}

/// Dibuja una melodía (renderMelody de @imelody/notation) en clave de sol.
fn pintar_melodia(el: &web_sys::HtmlDivElement, m: &Melody) {
    let notation = js::get(&js::islas(), "notation");
    let _ = js::call(&notation, "renderMelody", &[el.into(), js::to_js(m), js::obj(&[("clef", "treble".into())])]);
}

/// `player.playMelody(melodía, tempo, { progression })`.
async fn tocar_melodia(m: &Melody, tempo: f64, acomp: Option<&Progression>) {
    let prog = acomp.map(js::to_js).unwrap_or(JsValue::UNDEFINED);
    if let Err(e) = js::call_async(&player(), "playMelody", &[js::to_js(m), tempo.into(), js::obj(&[("progression", prog)])]).await {
        web_sys::console::warn_2(&"reproductor.playMelody:".into(), &e);
    }
}

async fn exportador() -> Result<JsValue, JsValue> {
    js::call_async(&js::islas(), "melodyExport", &[]).await
}

fn exportar_midi(m: Melody, tempo: f64, nombre: &'static str) {
    leptos::task::spawn_local(async move {
        let r = async {
            let ex = exportador().await?;
            let bytes = js::call(&ex, "melodyToMidi", &[js::to_js(&m), tempo.into()])?;
            js::call(&ex, "downloadMidi", &[bytes, nombre.into()])
        };
        if let Err(e) = r.await {
            web_sys::console::warn_2(&"Exportar MIDI:".into(), &e);
        }
    });
}

/// renderMelodyToWav + downloadWav con el instrumento del reproductor; `generando` mientras dura.
fn exportar_audio(m: Melody, tempo: f64, acomp: Option<Progression>, nombre: &'static str, generando: RwSignal<bool>) {
    generando.set(true);
    leptos::task::spawn_local(async move {
        let r = async {
            let ex = exportador().await?;
            let prog = acomp.as_ref().map(js::to_js).unwrap_or(JsValue::UNDEFINED);
            let opts = js::obj(&[("instrumentId", js::get(&player(), "instrument")), ("progression", prog)]);
            let bytes = js::call_async(&ex, "renderMelodyToWav", &[js::to_js(&m), tempo.into(), opts]).await?;
            js::call(&ex, "downloadWav", &[bytes, nombre.into()])
        };
        if let Err(e) = r.await {
            web_sys::console::warn_2(&"Exportar audio:".into(), &e);
        }
        let _ = generando.try_set(false);
    });
}

#[component]
pub fn Melodias(ctx: Ctx) -> impl IntoView {
    let clave = ctx.clave;
    let tempo = ctx.tempo;
    let pentagrama_ref = NodeRef::<html::Div>::new();
    let generando = RwSignal::new(false);

    let tipo = RwSignal::new(modo_txt(clave.get_untracked().mode).to_string());
    let contorno = RwSignal::new("wave".to_string());
    // La escala base sigue al modo de la tonalidad (mayor/menor) de la barra.
    let modo = Memo::new(move |_| clave.get().mode);
    Effect::new(move |_| tipo.set(modo_txt(modo.get()).to_string()));
    let densidad = RwSignal::new(0.65_f64);
    let compases = RwSignal::new(4.0_f64);
    let semilla = RwSignal::new(7.0_f64);
    let usar_prog = RwSignal::new(true);
    let plantilla = RwSignal::new("pop-axis".to_string());

    // Plantillas de progresión compatibles con el modo actual.
    let plantillas = Memo::new(move |_| {
        let m = modo_txt(modo.get());
        PROGRESSION_TEMPLATES.iter().filter(|t| t.mode == "any" || t.mode == m).cloned().collect::<Vec<_>>()
    });
    Effect::new(move |_| {
        let ts = plantillas.get();
        let id = plantilla.get();
        if !ts.iter().any(|t| t.id == id) {
            if let Some(t) = ts.first() {
                plantilla.set(t.id.clone());
            }
        }
    });

    let progresion = Memo::new(move |_| {
        let k = clave.get();
        let ts = plantillas.get();
        let id = plantilla.get();
        match ts.iter().find(|t| t.id == id).or(ts.first()) {
            Some(t) => Some(realize_template(&k, t)),
            None => suggest_progressions(&k, &ProgressionFilter::default()).into_iter().next(),
        }
    });

    let melodia = Memo::new(move |_| {
        let k = clave.get();
        generate_melody(&MelodyOptions {
            scale: scale(&k.tonic, &tipo.get()).expect("tipo de la lista"),
            progression: if usar_prog.get() { progresion.get() } else { None },
            bars: Some(compases.get()),
            beats_per_bar: Some(4.0),
            center_octave: None,
            range: None,
            density: Some(densidad.get()),
            stepwise_bias: None,
            contour: Some(contorno.get()),
            seed: Some(semilla.get()),
        })
    });

    Effect::new(move |_| {
        let m = melodia.get();
        if let Some(el) = pentagrama_ref.get() {
            pintar_melodia(&el, &m);
        }
    });

    let acompanamiento = Signal::derive(move || {
        if usar_prog.get() {
            progresion.get().filter(|p| !p.chords.is_empty())
        } else {
            None
        }
    });

    let escuchar = move |_| {
        // Una sola sesión de Transport: melodía + acordes juntos y sin solaparse con una reproducción anterior.
        let (m, t, a) = (melodia.get_untracked(), tempo.get_untracked(), acompanamiento.get_untracked());
        leptos::task::spawn_local(async move { tocar_melodia(&m, t, a.as_ref()).await });
    };

    view! {
        <div class="panel">
            <h2>"Descubridor de melodías"</h2>
            <p class="hint">
                "Genera ideas melódicas sobre tu escala, guiadas por una progresión. La misma semilla reproduce siempre la misma melodía: cambia la semilla para descubrir variaciones."
            </p>

            <div class="row gap" style="margin-bottom: 12px">
                <div class="field">
                    <label>"Escala"</label>
                    <select prop:value=move || tipo.get() on:change=move |e| tipo.set(event_target_value(&e))>
                        {list_scale_types().into_iter().map(|s| view! { <option value=s.kind>{s.label}</option> }).collect_view()}
                    </select>
                </div>
                <div class="field">
                    <label>"Contorno"</label>
                    <select prop:value=move || contorno.get() on:change=move |e| contorno.set(event_target_value(&e))>
                        {CONTORNOS.iter().map(|(id, l)| view! { <option value=*id>{*l}</option> }).collect_view()}
                    </select>
                </div>
                <div class="field">
                    <label>"Compases"</label>
                    <select prop:value=move || compases.get().to_string() on:change=move |e| {
                        if let Ok(v) = event_target_value(&e).parse() { compases.set(v) }
                    }>
                        {[2, 4, 8].into_iter().map(|b| view! { <option value=b.to_string()>{b}</option> }).collect_view()}
                    </select>
                </div>
                <div class="field">
                    <label>{move || format!("Densidad · {}%", (densidad.get() * 100.0).round())}</label>
                    <input type="range" min="0.2" max="1" step="0.05" prop:value=move || densidad.get().to_string()
                        on:input=move |e| { if let Ok(v) = event_target_value(&e).parse() { densidad.set(v) } } />
                </div>
            </div>

            <div class="row gap" style="margin-bottom: 14px">
                <label class="row" style="gap: 6px">
                    <input type="checkbox" prop:checked=move || usar_prog.get() on:change=move |e| usar_prog.set(event_target_checked(&e)) />
                    <span class="muted">"Guiar con progresión"</span>
                </label>
                <Show when=move || usar_prog.get()>
                    <div class="field">
                        <label>"Progresión guía"</label>
                        <select prop:value=move || plantilla.get() on:change=move |e| plantilla.set(event_target_value(&e))>
                            {move || plantillas.get().into_iter().map(|t| {
                                let texto = format!("{} ({})", t.name, t.romans.join("-"));
                                let elegida = plantilla.get_untracked() == t.id;
                                view! { <option value=t.id selected=elegida>{texto}</option> }
                            }).collect_view()}
                        </select>
                    </div>
                </Show>
            </div>

            <div class="notation" node_ref=pentagrama_ref></div>

            <div class="row" style="margin-top: 14px">
                <button class="btn" on:click=escuchar>"Escuchar"</button>
                <button class="btn ghost" on:click=move |_| semilla.set((js_sys::Math::random() * 99999.0).floor())>
                    "Nueva variación"
                </button>
                <button class="btn ghost" on:click=move |_| exportar_midi(melodia.get_untracked(), tempo.get_untracked(), "melodia")>
                    "Exportar MIDI"
                </button>
                <button class="btn ghost" disabled=move || generando.get()
                    on:click=move |_| exportar_audio(melodia.get_untracked(), tempo.get_untracked(), acompanamiento.get_untracked(), "melodia", generando)>
                    {move || if generando.get() { "Generando audio…" } else { "Exportar audio" }}
                </button>
                <div class="spacer"></div>
                <span class="muted">{move || format!("semilla #{} · {} notas", semilla.get(), melodia.with(|m| m.notes.len()))}</span>
            </div>

            <MelodiaGrabada tempo acompanamiento />
        </div>
    }
}

/* ---------------- Teclado MIDI compartido (gestor de JS) ---------------- */

#[derive(Clone, Default, PartialEq)]
struct Puerto {
    name: String,
    main: bool,
    busy: bool,
}

/// Lo que esta sección usa del estado del teclado MIDI.
#[derive(Clone, Default, PartialEq)]
struct EstadoMidi {
    status: String,
    ports: Vec<Puerto>,
    device_label: Option<String>,
    sustain: bool,
}

fn leer_estado(manager: &JsValue) -> EstadoMidi {
    let Ok(s) = js::call(manager, "getState", &[]) else { return EstadoMidi::default() };
    let ports = js_sys::Array::from(&js::get(&s, "ports"))
        .iter()
        .map(|p| Puerto {
            name: js::get(&p, "name").as_string().unwrap_or_default(),
            main: js::get(&p, "main").is_truthy(),
            busy: js::get(&p, "busy").is_truthy(),
        })
        .collect();
    EstadoMidi {
        status: js::get(&s, "status").as_string().unwrap_or_default(),
        ports,
        device_label: js::get(&s, "deviceLabel").as_string(),
        sustain: js::get(&s, "sustain").is_truthy(),
    }
}

/// Se conecta al gestor MIDI de JS: estado, teclas y pads. Las suscripciones se quitan al desmontar.
fn usar_midi(estado: RwSignal<EstadoMidi>, nota: impl Fn(JsValue) + 'static, pad: impl Fn(JsValue) + 'static) -> StoredValue<Option<JsValue>, LocalStorage> {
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

/// Indicador compacto del teclado MIDI (port de `MidiStatus`): punto de estado + nombre del aparato.
#[component]
fn EstadoTeclado(estado: RwSignal<EstadoMidi>, manager: StoredValue<Option<JsValue>, LocalStorage>, #[prop(optional)] compacto: bool) -> impl IntoView {
    let vista = Memo::new(move |_| {
        let kb = estado.get();
        let ocupado = kb.ports.iter().any(|p| p.busy);
        let con_aparato = kb.status == "connected" && !kb.ports.is_empty();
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
            if let Some(m) = manager.get_value() {
                let _ = js::call(&m, "connect", &[false.into()]);
            }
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
fn LeyendaPads(items: [Option<&'static str>; 8], activo: RwSignal<i32>) -> impl IntoView {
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
/// Pads mientras se graba una melodía (banco A o B, igual).
const PADS: [Option<&str>; 8] = [Some("Grabar / detener"), Some("Escuchar"), Some("Parar"), None, None, None, None, None];

#[derive(Clone, Copy, PartialEq)]
struct Ajustes {
    metronome: bool,
    grid: f64,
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

fn ahora() -> f64 {
    let perf = js::get(&js::window(), "performance");
    js::call(&perf, "now", &[]).ok().and_then(|v| v.as_f64()).unwrap_or_else(js_sys::Date::now)
}

/// Estado de la grabación (port de `useMidiRecorder`). Es `Copy`: señales y valores guardados.
#[derive(Clone, Copy)]
struct Grabadora {
    tempo: RwSignal<f64>,
    ajustes: RwSignal<Ajustes>,
    grabando: RwSignal<bool>,
    cuenta: RwSignal<i32>,
    n_notas: RwSignal<usize>,
    melodia: RwSignal<Option<Melody>>,
    inicio: StoredValue<f64>,
    abiertas: StoredValue<HashMap<i32, (f64, Pitch)>>,
    grabadas: StoredValue<Vec<MelodyNote>>,
    metro_propio: StoredValue<bool>,
    temporizador: StoredValue<Option<IntervalHandle>>,
}

impl Grabadora {
    fn new(tempo: RwSignal<f64>, ajustes: RwSignal<Ajustes>) -> Self {
        Grabadora {
            tempo,
            ajustes,
            grabando: RwSignal::new(false),
            cuenta: RwSignal::new(0),
            n_notas: RwSignal::new(0),
            melodia: RwSignal::new(None),
            inicio: StoredValue::new(0.0),
            abiertas: StoredValue::new(HashMap::new()),
            grabadas: StoredValue::new(Vec::new()),
            metro_propio: StoredValue::new(false),
            temporizador: StoredValue::new(None),
        }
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

    fn nota(self, e: JsValue) {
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

    async fn empezar(self) {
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

    fn detener(self) {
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

    fn alternar(self) {
        if self.grabando.get_untracked() {
            self.detener();
        } else {
            leptos::task::spawn_local(async move { self.empezar().await });
        }
    }
}

/// Grabar una melodía tocándola en el teclado MIDI, al tempo de la barra y cuantizada.
/// Se puede escuchar sola o sobre la progresión guía, y exportar a MIDI o audio.
#[component]
fn MelodiaGrabada(tempo: RwSignal<f64>, acompanamiento: Signal<Option<Progression>>) -> impl IntoView {
    let pentagrama_ref = NodeRef::<html::Div>::new();
    let ajustes = RwSignal::new(leer_ajustes());
    let rec = Grabadora::new(tempo, ajustes);
    let (melodia, grabando) = (rec.melodia, rec.grabando);
    let con_acordes = RwSignal::new(true);
    let generando = RwSignal::new(false);
    let pad = RwSignal::new(-1);
    let estado = RwSignal::new(EstadoMidi::default());

    let fondo = move || if con_acordes.get_untracked() { acompanamiento.get_untracked() } else { None };
    let escuchar = move || {
        if let Some(m) = melodia.get_untracked() {
            let (t, f) = (tempo.get_untracked(), fondo());
            leptos::task::spawn_local(async move { tocar_melodia(&m, t, f.as_ref()).await });
        }
    };

    let manager = usar_midi(
        estado,
        move |e| rec.nota(e),
        move |e| {
            if js::get(&e, "type").as_string().as_deref() != Some("on") {
                pad.set(-1);
                return;
            }
            let i = js::get(&e, "index").as_f64().unwrap_or(-1.0) as i32;
            pad.set(i);
            match i {
                0 => rec.alternar(),
                1 if !grabando.get_untracked() => escuchar(),
                2 => {
                    let _ = js::call(&player(), "stop", &[]);
                }
                _ => {}
            }
        },
    );
    // Al salir del panel: se deja de grabar y se apaga el clic si lo encendimos nosotros.
    on_cleanup(move || {
        rec.parar_cuenta();
        rec.soltar_metronomo();
    });

    Effect::new(move |_| {
        let m = melodia.get();
        if let (Some(el), Some(m)) = (pentagrama_ref.get(), m) {
            pintar_melodia(&el, &m);
        }
    });

    let conectado = move || estado.with(|kb| kb.status == "connected" && !kb.ports.is_empty());
    let cambiar = move |f: &dyn Fn(&mut Ajustes)| {
        let mut a = ajustes.get_untracked();
        f(&mut a);
        ajustes.set(a);
        guardar_ajustes(a);
    };

    view! {
        <div class="card" style="margin-top: 18px">
            <div class="row">
                <h3 style="margin: 0px">"Grabar desde el teclado MIDI"</h3>
                <EstadoTeclado estado manager compacto=true />
            </div>
            <p class="muted" style="font-size: 13px">
                {move || format!("Toca tu propia melodía: se graba a {} BPM y se ajusta a la rejilla elegida. Con el metrónomo activado hay un compás de cuenta atrás antes de empezar.", tempo.get())}
            </p>
            // MidiRecordBar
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
            <Show when=move || melodia.with(Option::is_some)>
                <div class="notation" node_ref=pentagrama_ref style="margin-top: 12px"></div>
                <div class="row" style="margin-top: 10px">
                    <button class="btn" on:click=move |_| escuchar() disabled=move || grabando.get()>"Escuchar"</button>
                    <Show when=move || acompanamiento.with(Option::is_some)>
                        <label class="row" style="gap: 6px">
                            <input type="checkbox" prop:checked=move || con_acordes.get() on:change=move |e| con_acordes.set(event_target_checked(&e)) />
                            <span class="muted" style="font-size: 13px">"Con la progresión guía"</span>
                        </label>
                    </Show>
                    <button class="btn ghost" disabled=move || grabando.get() on:click=move |_| {
                        if let Some(m) = melodia.get_untracked() { exportar_midi(m, tempo.get_untracked(), "melodia-grabada") }
                    }>"Exportar MIDI"</button>
                    <button class="btn ghost" disabled=move || grabando.get() || generando.get() on:click=move |_| {
                        if let Some(m) = melodia.get_untracked() { exportar_audio(m, tempo.get_untracked(), fondo(), "melodia-grabada", generando) }
                    }>{move || if generando.get() { "Generando audio…" } else { "Exportar audio" }}</button>
                    <button class="btn ghost" on:click=move |_| melodia.set(None) disabled=move || grabando.get()>"Descartar"</button>
                    <div class="spacer"></div>
                    <span class="muted">{move || melodia.with(|m| m.as_ref().map(|m| format!("{} notas · {} compases", m.notes.len(), m.bars)).unwrap_or_default())}</span>
                </div>
            </Show>
            <Show when=move || melodia.with(Option::is_none) && !grabando.get() && !conectado()>
                <p class="muted" style="font-size: 13px; margin-bottom: 0px">
                    "Sin teclado conectado también puedes grabar con el teclado en pantalla de la pestaña MIDI."
                </p>
            </Show>
            <Show when=conectado>
                <div style="margin-top: 12px">
                    <LeyendaPads items=PADS activo=pad />
                </div>
            </Show>
        </div>
    }
}
