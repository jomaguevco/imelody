//! «Tocar libre» / Escuchar (port de apps/studio/src/components/ListenPanel.tsx y sus piezas: TakeRecorder → `toma`,
//! GuidedPractice → `practica`, ChordStudy → `estudio`, DrumStage → `bateria`, MelodyCoach → `melodia`,
//! SmoothBar → `suave`; InstrumentChord es `progresiones::diagramas`; appendSectionToSavedSong de SongPanel es
//! `anadir_a_cancion`, con el modelo de canción de imelody-core).
//!
//! El análisis de cada frame (acordes, puerta de la progresión, melodía, batería, tonalidad, sugerencias) es de
//! imelody-core. La captura de audio (LiveInput), la toma con metrónomo, los MIDI y FL Studio siguen en JS, por el
//! puente `imelodyIslands.escuchar` (ver `puente`). app.rs la deja montada aunque no se vea: sigue escuchando.
mod bateria;
mod estudio;
mod melodia;
mod practica;
mod puente;
mod suave;
mod toma;

use std::rc::Rc;

use imelody_core::analysis::drums::DrumDetector;
use imelody_core::analysis::listen::{
    analyze_frame, basic_chords_filter_fn, candidate_to_chord, chords_with_note, estimate_key_from_chords, key_chords_filter, profile_of,
    recommended_frame_size, solo_note, spell_pitch_class, AnalyzeOptions, ChordCandidate, ChordFilter, ChordTracker, ChordTrust, DetectedNote,
    FrameAnalysis, HeardNote, ListenInstrument, MelodyTracker, ProgressionGate, TrackerState, UpdateOptions, LISTEN_PROFILES,
};
use imelody_core::analysis::take::{quantize_take, Take};
use imelody_core::song::song::{add_section, create_section, create_song, deserialize_song, serialize_song, set_section_chords, Section, SongParams};
use imelody_core::theory::chord::{chord as make_chord, chord_label, chord_symbol, Chord};
use imelody_core::theory::key::{key_to_string, Key};
use imelody_core::theory::note::{chroma, from_midi, note_to_string, to_midi};
use imelody_core::theory::progression::{detect_cadence, explain_next_chords, Progression};
use imelody_core::theory::roman::{chord_function, romans_from_progression};
use leptos::prelude::*;
use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;

use self::bateria::{Bateria, VistaBateria};
use self::estudio::{acorde_en, Estudio};
use self::melodia::{construir, Melodia, NotaMelodia};
use self::practica::Practica;
use self::puente::{a_fl_studio, a_js, escritorio, json_js, llamar, parar_player, tocar};
use self::suave::{Posicion, Relleno};
use self::toma::{rejilla_guardada, Toma};
use crate::ctx::Ctx;
use crate::js;

/* ---------------- Textos y claves (iguales que en ListenPanel.tsx) ---------------- */

const DEVICE_KEY: &str = "imelody.listen.device";
const CHANNEL_KEY: &str = "imelody.listen.channel";
const SESSION_KEY: &str = "imelody.listen.session";
const CHORD_SET_KEY: &str = "imelody.listen.chordset";
const INSTRUMENT_KEY: &str = "imelody.listen.instrument";
const SONG_KEY: &str = "imelody.song.v1";
const SAMPLE_SECONDS: f64 = 20.0;

fn trust_text(t: ChordTrust) -> &'static str {
    match t {
        ChordTrust::High => "● Muy fiable",
        ChordTrust::Medium => "● Dudoso: revisa que sea este",
        ChordTrust::Low => "● Poco fiable: no se guarda",
    }
}

fn trust_id(t: ChordTrust) -> &'static str {
    match t {
        ChordTrust::High => "high",
        ChordTrust::Medium => "medium",
        ChordTrust::Low => "low",
    }
}

fn effect_label(e: &str) -> &'static str {
    match e {
        "resolve" => "Resuelve",
        "tension" => "Tensión",
        "surprise" => "Sorpresa",
        "open" => "Abre",
        "return" => "Vuelve a la tonalidad",
        _ => "",
    }
}

fn cadence_label(c: &str) -> Option<&'static str> {
    match c {
        "authentic" => Some("Termina con fuerza: cadencia auténtica (V–I)."),
        "plagal" => Some("Termina suave: cadencia plagal (IV–I)."),
        "half" => Some("Queda en suspenso: semicadencia, pide continuar."),
        "deceptive" => Some("Sorprende: cadencia rota."),
        _ => None,
    }
}

fn function_label(f: &str) -> &'static str {
    match f {
        "tonic" => "tónica (reposo)",
        "subdominant" => "subdominante (se aleja del reposo)",
        "dominant" => "dominante (tensión que pide resolver)",
        _ => "fuera de la tonalidad",
    }
}

fn error_text(kind: &str) -> &'static str {
    match kind {
        "denied" => "No hay permiso para usar la entrada de audio. Permítelo en el navegador y revisa Configuración de Windows › Privacidad › Micrófono.",
        "not-found" => "No se encontró esa entrada de audio. Revisa que la interfaz esté conectada y encendida.",
        "busy" => "FL Studio tiene ocupada la interfaz con ASIO4ALL. Cierra FL, pulsa Empezar a escuchar aquí y vuelve a abrirlo; o en FL ve a Opciones › Ajustes de audio y prueba \"FL Studio ASIO\" como dispositivo.",
        "unsupported" => "Este navegador no permite capturar audio. Usa la app de escritorio, Chrome o Edge.",
        "unplugged" => "Se desconectó la interfaz de audio. Vuelve a conectarla, o elige otra entrada, y pulsa Empezar a escuchar.",
        _ => "No se pudo abrir la entrada de audio.",
    }
}

/// Orden y textos del selector de instrumento.
const INSTRUMENTOS: [(&str, &str); 8] = [
    ("electric", "Conecta la guitarra a la interfaz y rasguea."),
    ("acoustic", "Conéctala por su pastilla o ponle un micro delante, a un palmo de la boca, y rasguea."),
    ("bass", "Conecta el bajo a la interfaz. Reconoce cada nota, también en la cuerda Mi grave."),
    ("ukulele", "Por pastilla o micro. Entiende la afinación reentrante (sol agudo): no inventa inversiones."),
    ("charango", "Por pastilla o micro. Entiende sus órdenes dobles y su afinación reentrante."),
    ("violin", "Por pastilla o micro. Sigue cada nota aunque hagas vibrato, y las dobles cuerdas."),
    ("piano", "Un piano o teclado por cable o micro. Reconoce acordes con las dos manos e inversiones."),
    ("drums", "Pon un micro cerca de la batería. Distingue bombo, caja, toms y platos y calcula el tempo."),
];

fn instrumento_de(id: &str) -> Option<ListenInstrument> {
    LISTEN_PROFILES.iter().find(|(_, n, _)| *n == id).map(|(i, _, _)| *i)
}

fn id_instrumento(i: ListenInstrument) -> &'static str {
    LISTEN_PROFILES.iter().find(|(x, _, _)| *x == i).map(|(_, n, _)| *n).unwrap_or("electric")
}

/// Qué diagrama dibujar para cada instrumento (diagramKindOf).
fn diagrama_de(i: ListenInstrument) -> Option<&'static str> {
    match i {
        ListenInstrument::Electric | ListenInstrument::Acoustic => Some("guitar"),
        ListenInstrument::Bass => Some("bass"),
        ListenInstrument::Ukulele => Some("ukelele"),
        ListenInstrument::Charango => Some("charango"),
        ListenInstrument::Violin => Some("violin"),
        ListenInstrument::Piano => Some("piano"),
        _ => None,
    }
}

fn regex(patron: &str, texto: &str) -> bool {
    js_sys::RegExp::new(patron, "i").test(texto)
}

/// La UMC22 aparece en Windows con el nombre de su chip: "USB Audio CODEC".
const INTERFACE_PATTERN: &str = r"USB Audio CODEC|UMC\d|U-?PHORIA|Behringer|Focusrite|Scarlett|Audient|MOTU|Steinberg|PreSonus";
fn es_umc(label: &str) -> bool {
    regex(r"USB Audio CODEC|UMC\d|U-?PHORIA", label)
}

#[derive(Clone, PartialEq)]
struct Dispositivo {
    id: String,
    label: String,
}

fn es_virtual(d: &Dispositivo) -> bool {
    d.id == "default" || d.id == "communications"
}

fn nombre_dispositivo(label: &str) -> String {
    let s: String = js_sys::JsString::from(label).replace_by_pattern(&js_sys::RegExp::new(r"\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$", "i"), "").into();
    let limpio: String = js_sys::JsString::from(s).replace_by_pattern(&js_sys::RegExp::new(r"\s+\)", "g"), ")").into();
    if es_umc(label) {
        format!("UMC22 · {limpio}")
    } else {
        limpio
    }
}

fn es_microfono_falso(label: &str) -> bool {
    llamar("isFakeMic", &[label.into()]).ok().and_then(|v| v.as_bool()).unwrap_or(false)
}

/// La entrada a usar: la que elegiste antes o, si no, tu interfaz de audio.
fn elegir_dispositivo(lista: &[Dispositivo]) -> Option<Dispositivo> {
    let reales: Vec<&Dispositivo> = lista.iter().filter(|d| !es_virtual(d) && !d.label.is_empty()).collect();
    let recordada = js::storage_get(DEVICE_KEY);
    reales
        .iter()
        .find(|d| Some(&d.label) == recordada.as_ref())
        .or_else(|| reales.iter().find(|d| regex(INTERFACE_PATTERN, &d.label)))
        .or_else(|| reales.iter().find(|d| !es_microfono_falso(&d.label)))
        .map(|d| (*d).clone())
}

fn lista_dispositivos(v: &JsValue) -> Vec<Dispositivo> {
    js_sys::Array::from(v)
        .iter()
        .map(|d| Dispositivo { id: js::get(&d, "id").as_string().unwrap_or_default(), label: js::get(&d, "label").as_string().unwrap_or_default() })
        .collect()
}

async fn listar() -> Result<Vec<Dispositivo>, JsValue> {
    puente::esperar("listAudioInputs", &[]).await.map(|v| lista_dispositivos(&v))
}

fn consejo_nivel(peak_db: f64) -> (&'static str, &'static str) {
    if peak_db > -1.0 {
        ("Saturando: baja la ganancia de la interfaz", "bad")
    } else if peak_db < -45.0 {
        ("Sin señal o muy baja: toca y sube la ganancia", "warn")
    } else if peak_db < -30.0 {
        ("Señal baja: sube un poco la ganancia", "warn")
    } else {
        ("Buen nivel", "ok")
    }
}

/// ¿La armadura usa bemoles? Decide cómo escribir las notas alteradas sueltas.
fn bemoles(k: &Key) -> bool {
    spell_pitch_class(10, Some(k)).accidental < 0
}

/// `String(n)` de JS.
fn num(x: f64) -> String {
    js_sys::JsString::from(JsValue::from_f64(x)).into()
}

/* ---------------- Estado compartido con las piezas ---------------- */

/// Un acorde de la progresión con lo que sonó al guardarlo y lo fiable que era (React lo guardaba en WeakMaps).
#[derive(Clone, Debug, PartialEq)]
pub struct Guardado {
    pub id: u64,
    pub chord: Chord,
    pub played: Vec<i32>,
    pub trust: Option<ChordTrust>,
}

/// Lo que recibe cada herramienta (toma, práctica) por cada frame analizado (FrameEvent).
pub struct Evento<'a> {
    pub time_ms: f64,
    pub context_time: f64,
    pub analysis: &'a FrameAnalysis,
    pub state: &'a TrackerState,
}

type Manejador = Rc<dyn Fn(&Evento)>;

#[derive(Clone, Copy)]
pub struct Manejadores {
    lista: StoredValue<Vec<(u32, Manejador)>, LocalStorage>,
    siguiente: StoredValue<u32>,
}

impl Manejadores {
    pub fn registrar(self, f: Manejador) -> u32 {
        let id = self.siguiente.get_value();
        self.siguiente.set_value(id + 1);
        self.lista.update_value(|l| l.push((id, f)));
        id
    }
    pub fn quitar(self, id: u32) {
        self.lista.try_update_value(|l| l.retain(|(i, _)| *i != id));
    }
    fn todos(self) -> Vec<Manejador> {
        self.lista.try_with_value(|l| l.iter().map(|(_, f)| f.clone()).collect()).unwrap_or_default()
    }
}

#[derive(Clone, Copy)]
pub struct Escucha {
    pub escuchando: Signal<bool>,
    pub manejadores: Manejadores,
    pub filtro: StoredValue<Option<ChordFilter>, LocalStorage>,
    pub instrumento: RwSignal<ListenInstrument>,
    /// El LiveInput abierto (para el reloj de la toma).
    pub entrada: StoredValue<Option<JsValue>, LocalStorage>,
    pub kind: Signal<Option<&'static str>>,
}

#[derive(Clone, Copy, PartialEq)]
enum Estado {
    Idle,
    Starting,
    Listening,
    Error,
}

/// Canal: "auto", "0" o "1" (como `String(channel)`).
fn canal_js(c: &str) -> JsValue {
    match c {
        "0" => 0.into(),
        "1" => 1.into(),
        _ => "auto".into(),
    }
}

#[derive(Clone, Debug, PartialEq)]
struct Vista {
    peak_db: f64,
    channel: usize,
    channel_peaks_db: Vec<f64>,
    note: Option<DetectedNote>,
    trust: Option<ChordTrust>,
    saved: bool,
    lowest_note: Option<i32>,
    notes: Vec<DetectedNote>,
    chord: Option<ChordCandidate>,
    alternatives: Vec<ChordCandidate>,
    heard: Vec<HeardNote>,
    confirming: f64,
}

impl Default for Vista {
    fn default() -> Self {
        Vista {
            peak_db: -120.0,
            channel: 0,
            channel_peaks_db: vec![],
            note: None,
            trust: None,
            saved: false,
            lowest_note: None,
            notes: vec![],
            chord: None,
            alternatives: vec![],
            heard: vec![],
            confirming: 0.0,
        }
    }
}

/// Los detectores y contadores que React guardaba en refs.
#[derive(Default)]
struct Motor {
    tracker: ChordTracker,
    gate: ProgressionGate,
    melodia: MelodyTracker,
    bateria: DrumDetector,
    ultimo_pintado: f64,
    identicos: u32,
    silencio: u32,
    distorsion: f64,
}

#[derive(Clone, PartialEq)]
struct Sugerencia {
    chord: Chord,
    roman: String,
    effect: &'static str,
    reason: &'static str,
}

#[derive(Clone, PartialEq)]
struct Practicando {
    chord: Chord,
    index: Option<usize>,
    played: Vec<i32>,
}

/* ---------------- Sesión guardada ---------------- */

#[derive(Serialize, Deserialize)]
struct SesionAcorde {
    chord: Chord,
    #[serde(default)]
    played: Option<Vec<i32>>,
}

#[derive(Deserialize)]
struct SesionLeida {
    #[serde(default)]
    chords: Option<Vec<SesionAcorde>>,
    #[serde(default)]
    melody: Option<Vec<NotaMelodia>>,
    #[serde(default)]
    take: Option<Take>,
}

#[derive(Serialize)]
struct SesionGuardada<'a> {
    chords: Vec<SesionAcorde>,
    melody: &'a [NotaMelodia],
    take: &'a Option<Take>,
}

/// `appendSectionToSavedSong` (SongPanel.tsx): añade la progresión como sección «Guitarra N» a la canción guardada.
fn anadir_a_cancion(chords: &[Chord], pulsos: f64, k: &Key, tempo: f64) -> String {
    let cancion = js::storage_get(SONG_KEY).and_then(|s| deserialize_song(&s).ok());
    let cancion = cancion.unwrap_or_else(|| create_song(&SongParams { title: "Mi canción".into(), key: *k, tempo: Some(tempo), time_signature: None, artist: None }));
    let n = cancion.sections.iter().filter(|x| x.name.as_deref().unwrap_or("").starts_with("Guitarra")).count() + 1;
    let nombre = format!("Guitarra {n}");
    let seccion = set_section_chords(&create_section("custom", Some(&nombre)), chords, pulsos);
    // Conserva la tonalidad detectada aunque la canción esté en otra.
    let con_tono = Section { key: Some(*k), ..seccion };
    js::storage_set(SONG_KEY, &serialize_song(&add_section(&cancion, &con_tono)));
    nombre
}

/* ---------------- La sección ---------------- */

#[component]
pub fn Escuchar(ctx: Ctx) -> impl IntoView {
    let music_key = ctx.clave;
    let tempo = ctx.tempo;
    let activa = Memo::new(move |_| ctx.tab.get() == "listen");
    let error_app = move |m: String| ctx.error(m);

    // Lo último que tenías en la pestaña.
    let siguiente_id = StoredValue::new(0u64);
    let nuevo_id = move || {
        let id = siguiente_id.get_value();
        siguiente_id.set_value(id + 1);
        id
    };
    let sesion: Option<SesionLeida> = js::storage_get(SESSION_KEY).and_then(|s| serde_json::from_str(&s).ok());
    let (acordes_ini, melodia_ini, toma_ini) = match sesion {
        Some(s) => (
            s.chords.unwrap_or_default().into_iter().map(|c| Guardado { id: nuevo_id(), chord: c.chord, played: c.played.unwrap_or_default(), trust: None }).collect(),
            s.melody.unwrap_or_default(),
            s.take,
        ),
        None => (vec![], vec![], None),
    };

    let estado = RwSignal::new(Estado::Idle);
    let texto_error = RwSignal::new(None::<String>);
    let dispositivos = RwSignal::new(Vec::<Dispositivo>::new());
    let dispositivo = RwSignal::new(String::new());
    let canal = RwSignal::new(match js::storage_get(CHANNEL_KEY).as_deref() {
        Some("0") => "0".to_string(),
        Some("1") => "1".to_string(),
        _ => "auto".to_string(),
    });
    let mezcla_mono = RwSignal::new(false);
    let progreso_muestra = RwSignal::new(None::<f64>);
    let canales = RwSignal::new(1u32);
    let frecuencia = RwSignal::new(0.0f64);
    let vista = RwSignal::new(Vista::default());
    let auto = RwSignal::new(true);
    let acordes = RwSignal::new(acordes_ini as Vec<Guardado>);
    let ultimo_detectado = RwSignal::new(None::<Chord>);
    let pulsos = RwSignal::new(4.0f64);
    let mensaje = RwSignal::new(None::<String>);
    let muestra_guardada = RwSignal::new(None::<String>);
    let arrastrable = RwSignal::new(None::<String>);
    let tono_detectado = RwSignal::new(true);
    let conjunto = RwSignal::new(match js::storage_get(CHORD_SET_KEY).as_deref() {
        Some("key") => "key".to_string(),
        Some("all") => "all".to_string(),
        _ => "basic".to_string(),
    });
    let estudio = RwSignal::new(None::<Practicando>);
    let recien = RwSignal::new(None::<u64>);
    let aviso_deshacer = RwSignal::new(None::<String>);
    let puede_deshacer = RwSignal::new(false);
    let efectos = RwSignal::new(false);
    let instrumento = RwSignal::new(js::storage_get(INSTRUMENT_KEY).and_then(|s| instrumento_de(&s)).unwrap_or(ListenInstrument::Electric));
    let vista_bateria = RwSignal::new(VistaBateria::default());
    let modo_melodia = RwSignal::new(false);
    let entradas_melodia = RwSignal::new(melodia_ini);
    let otra_entrada = RwSignal::new(false);
    let toma = RwSignal::new(toma_ini);
    // Herramienta que está usando la guitarra: mientras tanto no se captura la progresión.
    let herramienta = RwSignal::new(None::<&'static str>);
    let soportado = RwSignal::new(true);
    let puente_listo = RwSignal::new(false);

    let entrada = StoredValue::new_local(None::<JsValue>);
    let motor = StoredValue::new_local(Motor::default());
    let filtro = StoredValue::new_local(None::<ChordFilter>);
    let historia = StoredValue::new_local(Vec::<(Vec<Guardado>, Vec<NotaMelodia>)>::new());
    let manejador_melodia = StoredValue::new_local(None::<Rc<dyn Fn(i32)>>);
    let manejadores = Manejadores { lista: StoredValue::new_local(vec![]), siguiente: StoredValue::new(0) };

    let escuchando = Memo::new(move |_| estado.get() == Estado::Listening);
    let kind = Memo::new(move |_| diagrama_de(instrumento.get()));
    let esc = Escucha { escuchando: escuchando.into(), manejadores, filtro, instrumento, entrada, kind: kind.into() };
    let fijar = |s: RwSignal<bool>, v: bool| {
        if s.get_untracked() != v {
            s.set(v);
        }
    };

    /* ---- Entradas de audio ---- */
    let refrescar = move || {
        leptos::task::spawn_local(async move {
            // Sin permiso aún: la lista se rellena al empezar a escuchar.
            let Ok(lista) = listar().await else { return };
            let elegida = elegir_dispositivo(&lista);
            dispositivos.set(lista.clone());
            // Si la elegida ya no está (se desenchufó la UMC22), se pasa a la que haya.
            let actual = dispositivo.get_untracked();
            if actual.is_empty() || !lista.iter().any(|d| d.id == actual) {
                dispositivo.set(elegida.map(|d| d.id).unwrap_or_default());
            }
        });
    };
    let quitar_oyente = StoredValue::new_local(None::<JsValue>);
    leptos::task::spawn_local(async move {
        let p = puente::puente().await;
        soportado.set(js::get(&p, "soportado").as_bool().unwrap_or(true));
        puente_listo.set(true);
        refrescar();
        if let Ok(q) = llamar("onAudioDevicesChanged", &[js::cb0(refrescar)]) {
            quitar_oyente.try_set_value(Some(q));
        }
    });
    on_cleanup(move || {
        if let Some(Some(q)) = quitar_oyente.try_get_value() {
            if let Some(f) = q.dyn_ref::<js_sys::Function>() {
                let _ = f.call0(&JsValue::NULL);
            }
        }
        if let Some(Some(e)) = entrada.try_get_value() {
            let _ = js::call(&e, "stop", &[]);
        }
    });

    /* ---- Deshacer ---- */
    let recordar = move |pista: String| {
        let antes = (acordes.get_untracked(), entradas_melodia.get_untracked());
        historia.update_value(|h| {
            h.push(antes);
            if h.len() > 50 {
                h.remove(0);
            }
        });
        puede_deshacer.set(true);
        aviso_deshacer.set(Some(pista));
    };
    let olvidar_commit = move || {
        motor.update_value(|m| {
            m.tracker.forget_last_commit();
            m.gate.forget_last_commit();
        })
    };
    let deshacer = move || {
        let Some((cs, mel)) = historia.try_update_value(|h| h.pop()).flatten() else { return };
        acordes.set(cs);
        entradas_melodia.set(mel);
        estudio.set(None);
        puede_deshacer.set(historia.with_value(|h| !h.is_empty()));
        aviso_deshacer.set(None);
        mensaje.set(Some("Deshecho.".into()));
        // Si deshaces un acorde guardado, tocarlo otra vez debe poder guardarlo de nuevo.
        olvidar_commit();
    };

    let parar = move || {
        if let Some(e) = entrada.get_value() {
            let _ = js::call(&e, "stop", &[]);
        }
        entrada.set_value(None);
        progreso_muestra.set(None);
        estado.set(Estado::Idle);
        vista.set(Vista::default());
    };

    /* ---- Cada frame ---- */
    let en_frame = move |frame: JsValue| {
        let sr = js::get(&frame, "sampleRate").as_f64().unwrap_or(48000.0);
        let t = js::get(&frame, "timeMs").as_f64().unwrap_or(0.0);
        let peak_db = js::get(&frame, "peakDb").as_f64().unwrap_or(-120.0);
        let canal_frame = js::get(&frame, "channel").as_f64().unwrap_or(0.0) as usize;
        let picos: Vec<f64> = js_sys::Array::from(&js::get(&frame, "channelPeaksDb")).iter().map(|v| v.as_f64().unwrap_or(-120.0)).collect();
        let samples: Vec<f64> = js::get(&frame, "samples").unchecked_into::<js_sys::Float32Array>().to_vec().into_iter().map(f64::from).collect();
        let inst = instrumento.get_untracked();

        // La batería no tiene notas: otro detector, y ni acordes ni progresión.
        if inst == ListenInstrument::Drums {
            let nueva = motor.try_update_value(|m| {
                let hits = m.bateria.update(&samples, sr, t);
                if hits.is_empty() && t - m.ultimo_pintado < 80.0 {
                    return None;
                }
                m.ultimo_pintado = t;
                let recientes = m.bateria.recent_hits().to_vec();
                Some(VistaBateria { last: recientes.last().cloned(), hits: recientes, bpm: m.bateria.tempo(), now_ms: t })
            });
            if let Some(Some(v)) = nueva {
                vista_bateria.set(v);
                vista.update(|v| {
                    v.peak_db = peak_db;
                    v.channel = canal_frame;
                    v.channel_peaks_db = picos;
                });
            }
            return;
        }

        let k = music_key.get_untracked();
        let f = filtro.with_value(|f| f.clone());
        let opciones = AnalyzeOptions { key: Some(k), filter: f.clone(), instrument: Some(inst), ..Default::default() };
        let Ok(analisis) = analyze_frame(&samples, sr, &opciones) else { return };
        let Some(st) = motor.try_update_value(|m| m.tracker.update(&analisis, t, &UpdateOptions { key: Some(k), filter: f.clone(), instrument: Some(inst) })) else { return };
        let ctx_time = js::get(&frame, "contextTime").as_f64().unwrap_or(0.0);
        let ev = Evento { time_ms: t, context_time: ctx_time, analysis: &analisis, state: &st };
        for h in manejadores.todos() {
            h(&ev);
        }
        let melodia_on = modo_melodia.get_untracked();
        if melodia_on {
            if let Some(Some(nota)) = motor.try_update_value(|m| m.melodia.update(&analisis, t)) {
                if let Some(h) = manejador_melodia.with_value(|h| h.clone()) {
                    h(nota);
                }
            }
        }
        // Silencio digital absoluto y sostenido: otro programa se quedó con la interfaz.
        let silencio = motor.try_update_value(|m| {
            m.silencio = if peak_db <= -119.0 { m.silencio + 1 } else { 0 };
            m.silencio
        }).unwrap_or(0);
        if silencio == 60 {
            texto_error.set(Some(error_text("busy").into()));
        }
        if silencio == 0 && texto_error.with_untracked(|t| t.as_deref() == Some(error_text("busy"))) {
            texto_error.set(None);
        }
        // Más de 2 s con los dos canales idénticos: no es casualidad.
        if js::get(&frame, "channelsIdentical").as_bool().unwrap_or(false) {
            let n = motor.try_update_value(|m| {
                m.identicos += 1;
                m.identicos
            });
            if n == Some(40) {
                mezcla_mono.set(true);
            }
        } else if picos.iter().all(|db| *db > -90.0) {
            motor.update_value(|m| m.identicos = 0);
            fijar(mezcla_mono, false);
        }
        // Practicando acordes o melodía no se guarda nada en la progresión: ni siquiera cuenta.
        let pausada = estudio.with_untracked(|e| e.is_some()) || herramienta.with_untracked(|h| h.is_some()) || !activa.get_untracked();
        let capturando = !pausada && !melodia_on;
        let gate = if capturando { motor.try_update_value(|m| m.gate.update(&analisis, &st, t, Some(inst))) } else { None };
        if let Some(g) = &gate {
            if let Some(commit) = &g.commit {
                if let Ok(c) = candidate_to_chord(commit, Some(&k)) {
                    ultimo_detectado.set(Some(c.clone()));
                    if auto.get_untracked() {
                        recordar(format!("Guardado {}", chord_symbol(&c)));
                        let id = nuevo_id();
                        acordes.update(|a| a.push(Guardado { id, chord: c, played: g.commit_notes.clone(), trust: g.trust }));
                        recien.set(Some(id));
                    }
                }
            }
        }
        // ¿Suena con distorsión? Solo se mide mientras se toca; el detector ya se adapta solo.
        if !st.below_floor {
            if let Some(d) = analisis.distortion {
                let d = motor.try_update_value(|m| {
                    m.distorsion += (d - m.distorsion) * 0.05;
                    m.distorsion
                }).unwrap_or(0.0);
                let on = efectos.get_untracked();
                fijar(efectos, if on { d > 0.3 } else { d > 0.55 });
            }
        }
        // La interfaz se repinta menos que el análisis.
        let pintar = motor.try_update_value(|m| {
            if t - m.ultimo_pintado < 80.0 {
                false
            } else {
                m.ultimo_pintado = t;
                true
            }
        });
        if pintar != Some(true) {
            return;
        }
        // Lo que no destaca del reposo de la entrada (zumbido, cuerdas vibrando) no se muestra.
        let notas = if st.below_floor { vec![] } else { analisis.notes.clone() };
        let mut clases: Vec<i32> = notas.iter().map(|n| n.midi.rem_euclid(12)).collect();
        clases.sort_unstable();
        clases.dedup();
        // En el bajo manda la nota recién tocada: la cola de la anterior no la convierte en acorde.
        let es_bajo = inst == ListenInstrument::Bass;
        let tono_bajo = analisis.pitch.as_ref().filter(|p| es_bajo && p.clarity >= 0.7);
        let mut solo = if st.below_floor {
            None
        } else {
            solo_note(&analisis).or_else(|| tono_bajo.map(|p| DetectedNote { midi: p.midi, frequency: p.frequency, cents: p.cents, strength: 1.0 }))
        };
        // Un acorde de piano que se apaga deja sonar sobre todo su tecla grave: sin un ataque nuevo, esa nota sigue
        // siendo el acorde, no una tecla sola.
        if let (Some(s), true, Some(c)) = (&solo, inst == ListenInstrument::Piano && analisis.new_note.is_none() && !melodia_on, &st.chord) {
            if let Ok(acorde) = candidate_to_chord(c, None) {
                if acorde.notes.iter().any(|n| chroma(n) == s.midi.rem_euclid(12)) {
                    solo = None;
                }
            }
        }
        let gate_ref = gate.as_ref();
        vista.set(Vista {
            peak_db,
            channel: canal_frame,
            channel_peaks_db: picos.clone(),
            // Una nota sola se nombra por su periodo: un armónico no la convierte en acorde.
            note: solo.clone().or_else(|| if clases.len() == 1 { notas.first().cloned() } else { None }),
            lowest_note: if solo.is_some() || st.below_floor || clases.len() < 2 { None } else { analisis.lowest_note },
            notes: match &solo {
                Some(s) => vec![s.clone()],
                None => notas.clone(),
            },
            // En el bajo, notas seguidas no son un acorde: solo cuenta si suena uno ahora mismo.
            chord: if solo.is_some() || (es_bajo && analisis.candidates.is_empty()) { None } else { gate_ref.and_then(|g| g.chord.clone()).or_else(|| st.chord.clone()) },
            trust: if solo.is_some() { None } else { gate_ref.and_then(|g| g.trust) },
            saved: gate_ref.is_some_and(|g| g.already_saved),
            alternatives: if solo.is_some() { vec![] } else { st.alternatives.clone() },
            heard: st.heard.clone(),
            confirming: match gate_ref {
                Some(g) if !g.already_saved => g.progress,
                _ => 0.0,
            },
        });
        // ¿La señal está en la otra entrada? Con la UMC22, la guitarra entra por la 2.
        if picos.len() == 2 {
            let otra = picos[if canal_frame == 0 { 1 } else { 0 }];
            fijar(otra_entrada, otra > -40.0 && otra > picos.get(canal_frame).copied().unwrap_or(-120.0) + 15.0);
        }
    };
    let en_frame = StoredValue::new_local(Rc::new(en_frame) as Rc<dyn Fn(JsValue)>);

    /* ---- Empezar a escuchar ---- */
    fn empezar(
        id: String,
        estado: RwSignal<Estado>,
        texto_error: RwSignal<Option<String>>,
        mezcla_mono: RwSignal<bool>,
        entrada: StoredValue<Option<JsValue>, LocalStorage>,
        motor: StoredValue<Motor, LocalStorage>,
        vista_bateria: RwSignal<VistaBateria>,
        canal: RwSignal<String>,
        canales: RwSignal<u32>,
        frecuencia: RwSignal<f64>,
        dispositivos: RwSignal<Vec<Dispositivo>>,
        dispositivo: RwSignal<String>,
        en_frame: StoredValue<Rc<dyn Fn(JsValue)>, LocalStorage>,
    ) {
        estado.set(Estado::Starting);
        texto_error.set(None);
        mezcla_mono.set(false);
        if let Some(e) = entrada.get_value() {
            let _ = js::call(&e, "stop", &[]);
        }
        motor.update_value(|m| {
            let (distorsion, ultimo_pintado) = (m.distorsion, m.ultimo_pintado);
            *m = Motor { distorsion, ultimo_pintado, ..Motor::default() };
        });
        vista_bateria.set(VistaBateria::default());
        leptos::task::spawn_local(async move {
            let _ = puente::puente().await;
            let Ok(input) = llamar("nuevaEntrada", &[]) else {
                texto_error.set(Some(error_text("unknown").into()));
                estado.set(Estado::Error);
                return;
            };
            entrada.set_value(Some(input.clone()));
            let id_int = id.clone();
            let interrumpida = js::cb0(move || {
                let id = id_int.clone();
                leptos::task::spawn_local(async move {
                    // ¿Se desenchufó o la acaparó otro programa? Mirando si sigue conectada.
                    let sigue = match listar().await {
                        Ok(l) => l.iter().any(|d| d.id == id),
                        Err(_) => true,
                    };
                    texto_error.try_set(Some(error_text(if sigue || id.is_empty() { "busy" } else { "unplugged" }).into()));
                });
                estado.try_set(Estado::Error);
            });
            let al_frame = js::cb1(move |f| {
                if let Some(h) = en_frame.try_get_value() {
                    h(f);
                }
            });
            let tam = Closure::<dyn Fn(f64) -> f64>::new(|sr: f64| recommended_frame_size(sr) as f64).into_js_value();
            // Pruebas: una señal sintética puesta en el puente del afinador sustituye a la interfaz.
            let prueba = js::get(&js::get(&js::islas(), "afinador"), "streamPrueba");
            let con_prueba = !prueba.is_null() && !prueba.is_undefined();
            let opciones = js::obj(&[
                ("deviceId", if id.is_empty() || con_prueba { JsValue::UNDEFINED } else { id.clone().into() }),
                ("channel", canal_js(&canal.get_untracked())),
                ("frameSize", tam),
                ("onInterrupted", interrumpida),
                ("onFrame", al_frame),
                ("stream", if con_prueba { prueba } else { JsValue::UNDEFINED }),
            ]);
            let info = match js::call_async(&input, "start", &[opciones]).await {
                Ok(i) => i,
                Err(e) => {
                    entrada.try_set_value(None);
                    let tipo = llamar("tipoError", &[e]).ok().and_then(|v| v.as_string()).unwrap_or_else(|| "unknown".into());
                    texto_error.try_set(Some(error_text(&tipo).into()));
                    estado.try_set(Estado::Error);
                    return;
                }
            };
            canales.try_set(js::get(&info, "channels").as_f64().unwrap_or(1.0) as u32);
            frecuencia.try_set(js::get(&info, "sampleRate").as_f64().unwrap_or(0.0));
            let lista = listar().await.unwrap_or_default();
            dispositivos.try_set(lista.clone());
            if id.is_empty() && !con_prueba {
                // La primera vez los nombres no se conocen hasta tener permiso: ahora sí, pasamos a tu interfaz en
                // vez de quedarnos con la predeterminada de Windows.
                if let Some(elegida) = elegir_dispositivo(&lista) {
                    dispositivo.try_set(elegida.id.clone());
                    // Se recuerda: practicar en Partituras, Tablaturas o Explorar usa esta misma entrada.
                    js::storage_set(DEVICE_KEY, &elegida.label);
                    // La UMC22 tiene el micro en la entrada 1 y el instrumento en la 2.
                    if es_umc(&elegida.label) && js::storage_get(CHANNEL_KEY).is_none() {
                        canal.try_set("1".into());
                        js::storage_set(CHANNEL_KEY, "1");
                    }
                    empezar(elegida.id, estado, texto_error, mezcla_mono, entrada, motor, vista_bateria, canal, canales, frecuencia, dispositivos, dispositivo, en_frame);
                    return;
                }
                let etiqueta: String = js::get(&info, "label").as_string().unwrap_or_default();
                let limpia: String = js_sys::JsString::from(etiqueta)
                    .replace_by_pattern(&js_sys::RegExp::new("^(Default|Predeterminado|Communications) - ", ""), "")
                    .into();
                if let Some(activa) = lista.iter().find(|d| !es_virtual(d) && d.label == limpia) {
                    dispositivo.try_set(activa.id.clone());
                }
            }
            estado.try_set(Estado::Listening);
        });
    }
    let empezar_con = move |id: String| {
        empezar(id, estado, texto_error, mezcla_mono, entrada, motor, vista_bateria, canal, canales, frecuencia, dispositivos, dispositivo, en_frame)
    };

    let cambiar_dispositivo = move |id: String| {
        dispositivo.set(id.clone());
        if let Some(d) = dispositivos.with_untracked(|l| l.iter().find(|d| d.id == id).cloned()) {
            js::storage_set(DEVICE_KEY, &d.label);
        }
        if estado.get_untracked() == Estado::Listening {
            empezar_con(id);
        }
    };
    let cambiar_canal = move |v: String| {
        canal.set(v.clone());
        js::storage_set(CHANNEL_KEY, &v);
        if let Some(e) = entrada.get_value() {
            let _ = js::call(&e, "setChannel", &[canal_js(&v)]);
        }
    };

    // Graba lo que entra por la interfaz para ajustar el detector con tu sonido real.
    let grabar_muestra = move || {
        let Some(input) = entrada.get_value() else { return };
        progreso_muestra.set(Some(0.0));
        mensaje.set(None);
        leptos::task::spawn_local(async move {
            let progreso = js::cb1(move |p| {
                progreso_muestra.try_set(p.as_f64());
            });
            let r: Result<(), String> = async {
                let audio = js::call_async(&input, "record", &[SAMPLE_SECONDS.into(), progreso]).await.map_err(|e| crate::secciones::comun::mensaje_error(&e, || crate::secciones::comun::texto_js(&e)))?;
                let bytes = llamar("encodePcm16Wav", &[js::get(&audio, "channels"), js::get(&audio, "sampleRate")]).map_err(|e| crate::secciones::comun::texto_js(&e))?;
                let iso: String = js_sys::Date::new_0().to_iso_string().into();
                let nombre = format!("muestra {}", iso.chars().take(19).collect::<String>().replace(['T', ':'], "-"));
                if let Some(d) = escritorio() {
                    let g = js::call_async(&d, "saveRecording", &[bytes, nombre.clone().into()]).await.map_err(|e| crate::secciones::comun::mensaje_error(&e, || crate::secciones::comun::texto_js(&e)))?;
                    if !js::get(&g, "ok").as_bool().unwrap_or(false) {
                        return Err(js::get(&g, "message").as_string().unwrap_or_else(|| "No se pudo guardar la muestra.".into()));
                    }
                    muestra_guardada.try_set(js::get(&g, "path").as_string());
                } else {
                    let _ = llamar("downloadWav", &[bytes, nombre.clone().into()]);
                    muestra_guardada.try_set(Some(format!("{nombre}.wav (en Descargas)")));
                }
                Ok(())
            }
            .await;
            if let Err(m) = r {
                error_app(m);
            }
            progreso_muestra.try_set(None);
        });
    };

    let cambiar_instrumento = move |valor: ListenInstrument| {
        instrumento.set(valor);
        js::storage_set(INSTRUMENT_KEY, id_instrumento(valor));
        // Lo oído con otro instrumento no vale para este.
        motor.update_value(|m| {
            m.tracker.reset();
            m.gate.reset();
            m.melodia.reset();
            m.bateria.reset();
            m.distorsion = 0.0;
        });
        efectos.set(false);
        ultimo_detectado.set(None);
        vista_bateria.set(VistaBateria::default());
        vista.update(|v| *v = Vista { peak_db: v.peak_db, channel: v.channel, channel_peaks_db: v.channel_peaks_db.clone(), ..Vista::default() });
        if valor == ListenInstrument::Drums {
            modo_melodia.set(false);
            estudio.set(None);
        }
    };
    // «Yo toco» cambia lo que se escucha (Tocar libre).
    Effect::new(move |previo: Option<()>| {
        let mi = ctx.mi_inst.get();
        if previo.is_none() {
            return;
        }
        let quiere = js::get(&js::get(&js::get(&js::islas(), "sectionInstrument"), &mi), "listen").as_string().and_then(|s| instrumento_de(&s));
        if let Some(q) = quiere {
            if q != instrumento.get_untracked() {
                cambiar_instrumento(q);
            }
        }
    });

    let cambiar_conjunto = move |v: String| {
        js::storage_set(CHORD_SET_KEY, &v);
        conjunto.set(v);
    };

    // Una herramienta toma la guitarra: pausa lo demás, también el metrónomo general.
    let herramienta_ocupada = move |h: &'static str, ocupada: bool| {
        herramienta.set(if ocupada { Some(h) } else { None });
        if ocupada {
            estudio.set(None);
            modo_melodia.set(false);
            parar_player();
            ctx.parar_metro();
        }
    };

    let usar_toma = move |t: Take| {
        recordar("Progresión sustituida por la toma".into());
        let lista: Vec<Guardado> = t.chords.iter().map(|c| Guardado { id: nuevo_id(), chord: c.chord.clone(), played: c.played.clone(), trust: None }).collect();
        acordes.set(lista);
        entradas_melodia.set(vec![]);
        mensaje.set(Some("La toma ya es tu progresión.".into()));
    };

    /* ---- Tonalidad y progresión ---- */
    let solo_acordes = Memo::new(move |_| acordes.with(|a| a.iter().map(|g| g.chord.clone()).collect::<Vec<Chord>>()));
    let tono_estimado = Memo::new(move |_| solo_acordes.with(|c| estimate_key_from_chords(c).into_iter().next().map(|e| e.key)));
    let tono_activo = Memo::new(move |_| match (tono_detectado.get(), tono_estimado.get()) {
        (true, Some(k)) => k,
        _ => music_key.get(),
    });
    let progresion = Memo::new(move |_| {
        let k = tono_activo.get();
        let chords = solo_acordes.get();
        let romans = romans_from_progression(&k, &chords);
        Progression { key: k, chords, romans, template: None }
    });
    let cadencia = Memo::new(move |_| progresion.with(|p| detect_cadence(p).to_string()));
    let sugerencias = Memo::new(move |_| {
        let mut vistos: Vec<String> = Vec::new();
        progresion.with(explain_next_chords).into_iter().filter(|s| {
            let k = chord_symbol(&s.chord);
            if vistos.contains(&k) {
                false
            } else {
                vistos.push(k);
                true
            }
        }).map(|s| Sugerencia { chord: s.chord, roman: s.roman, effect: s.effect, reason: s.reason }).collect::<Vec<_>>()
    });
    let ultimo_acorde = Memo::new(move |_| solo_acordes.with(|c| c.last().cloned()));
    let ultimo_romano = move || progresion.with(|p| p.romans.last().cloned().unwrap_or_default());
    let segundos_por_acorde = move || (60.0 / tempo.get_untracked()) * pulsos.get_untracked();

    // El filtro elegido se aplica al detector en directo.
    Effect::new(move |_| {
        let f: Option<ChordFilter> = match conjunto.get().as_str() {
            "all" => None,
            "key" => Some(key_chords_filter(&tono_activo.get())),
            _ => Some(basic_chords_filter_fn()),
        };
        filtro.set_value(f);
    });
    // El último acorde añadido se resalta un momento.
    let t_recien = StoredValue::new_local(None::<TimeoutHandle>);
    Effect::new(move |_| {
        let r = recien.get();
        if let Some(h) = t_recien.get_value() {
            h.clear();
        }
        if r.is_some() {
            t_recien.set_value(set_timeout_with_handle(move || recien.set(None), std::time::Duration::from_millis(1600)).ok());
        }
    });
    // El aviso de "Deshacer" se queda unos segundos; Ctrl+Z sigue funcionando después.
    let t_aviso = StoredValue::new_local(None::<TimeoutHandle>);
    Effect::new(move |_| {
        let a = aviso_deshacer.get();
        if let Some(h) = t_aviso.get_value() {
            h.clear();
        }
        if a.is_some() {
            t_aviso.set_value(set_timeout_with_handle(move || aviso_deshacer.set(None), std::time::Duration::from_millis(6000)).ok());
        }
    });
    on_cleanup(move || {
        for t in [t_recien, t_aviso] {
            if let Some(Some(h)) = t.try_get_value() {
                h.clear();
            }
        }
    });
    // La sesión se guarda con la misma clave y forma que en React.
    Effect::new(move |_| {
        let datos = acordes.with(|a| a.iter().map(|g| SesionAcorde { chord: g.chord.clone(), played: Some(g.played.clone()) }).collect::<Vec<_>>());
        let texto = entradas_melodia.with(|m| toma.with(|t| json_js(&SesionGuardada { chords: datos, melody: m, take: t })));
        js::storage_set(SESSION_KEY, &texto);
    });
    // Mantiene al día el script de FL: siempre tiene tu progresión y tu melodía actuales.
    Effect::new(move |_| {
        if !puente_listo.get() {
            return;
        }
        let Some(d) = escritorio() else { return };
        let cs = acordes.get();
        let b = pulsos.get();
        let melodia = construir(&entradas_melodia.get(), cs.len(), b);
        let t = toma.get();
        let acordes_js = js_sys::Array::new();
        for g in &cs {
            acordes_js.push(&js::obj(&[("name", chord_symbol(&g.chord).into()), ("notes", puente::voicing(&g.chord, &g.played))]));
        }
        let melodia_js = js_sys::Array::new();
        for n in &melodia.notes {
            melodia_js.push(&js::obj(&[("midi", to_midi(&n.pitch).into()), ("start", n.start.into()), ("length", n.duration.into())]));
        }
        let toma_js = match t {
            Some(t) => {
                let q = quantize_take(&t, rejilla_guardada());
                let ca = js_sys::Array::new();
                for c in &q.chords {
                    ca.push(&js::obj(&[("name", chord_symbol(&c.chord).into()), ("notes", puente::voicing(&c.chord, &c.played)), ("start", c.beat.into()), ("length", c.length.into())]));
                }
                let ma = js_sys::Array::new();
                for n in &q.notes {
                    ma.push(&js::obj(&[("midi", n.midi.into()), ("start", n.beat.into()), ("length", n.length.into())]));
                }
                js::obj(&[("bpm", q.bpm.into()), ("chords", ca.into()), ("melody", ma.into())])
            }
            None => JsValue::NULL,
        };
        let datos = js::obj(&[("chords", acordes_js.into()), ("melody", melodia_js.into()), ("beatsPerChord", b.into()), ("take", toma_js)]);
        if let Ok(script) = llamar("buildPianoRollScript", &[datos]) {
            let _ = js::call(&d, "updateFlScript", &[script]);
        }
    });

    let al_error: Rc<dyn Fn(String)> = Rc::new(error_app);
    let oir_acorde = {
        let al_error = al_error.clone();
        move |c: &Chord| {
            parar_player();
            tocar("playChord", vec![a_js(c), 1.2.into()], Some(al_error.clone()));
        }
    };
    let oir_acorde = StoredValue::new_local(Rc::new(oir_acorde) as Rc<dyn Fn(&Chord)>);
    let oir = move |c: &Chord| oir_acorde.with_value(|f| f(c));
    // Tu último acorde y el sugerido, seguidos: para oír el paso, no solo el acorde.
    let oir_paso = {
        let al_error = al_error.clone();
        move |c: Chord| {
            let Some(ultimo) = ultimo_acorde.get_untracked() else { return oir(&c) };
            parar_player();
            let p = Progression { key: tono_activo.get_untracked(), chords: vec![ultimo, c], romans: vec![], template: None };
            tocar("playProgression", vec![a_js(&p), 1.into()], Some(al_error.clone()));
        }
    };
    let oir_paso = StoredValue::new_local(Rc::new(oir_paso) as Rc<dyn Fn(Chord)>);
    let oir_todo = {
        let al_error = al_error.clone();
        move || {
            if acordes.with_untracked(|a| a.is_empty()) {
                return;
            }
            parar_player();
            tocar("playProgression", vec![progresion.with_untracked(a_js), segundos_por_acorde().into()], Some(al_error.clone()));
        }
    };
    let oir_todo = StoredValue::new_local(Rc::new(oir_todo) as Rc<dyn Fn()>);

    let anadir = move |c: Chord| {
        recordar(format!("Añadido {}", chord_symbol(&c)));
        let id = nuevo_id();
        acordes.update(|a| a.push(Guardado { id, chord: c, played: vec![], trust: None }));
        olvidar_commit();
    };
    let quitar = move |i: usize| {
        let quitado = acordes.with_untracked(|a| a.get(i).map(|g| chord_symbol(&g.chord))).unwrap_or_default();
        recordar(format!("Quitado {quitado}"));
        acordes.update(|a| {
            if i < a.len() {
                a.remove(i);
            }
        });
        entradas_melodia.update(|m| {
            m.retain(|e| e.chord_index != i as i32);
            for e in m.iter_mut() {
                if e.chord_index > i as i32 {
                    e.chord_index -= 1;
                }
            }
        });
        estudio.update(|s| match s {
            Some(e) if e.index == Some(i) => *s = None,
            Some(e) => {
                if let Some(x) = e.index.filter(|x| *x > i) {
                    e.index = Some(x - 1);
                }
            }
            None => {}
        });
        olvidar_commit();
    };
    // Corrige un acorde guardado sin perder dónde estaba ni la melodía tocada sobre él.
    let reemplazar = move |i: usize, c: Chord| {
        let Some(viejo) = acordes.with_untracked(|a| a.get(i).cloned()) else { return };
        recordar(format!("{} → {}", chord_symbol(&viejo.chord), chord_symbol(&c)));
        // Lo has elegido tú: es tan seguro como puede ser.
        let nuevo = Guardado { id: nuevo_id(), chord: c.clone(), played: viejo.played.clone(), trust: Some(ChordTrust::High) };
        acordes.update(|a| a[i] = nuevo);
        estudio.set(Some(Practicando { chord: c.clone(), index: Some(i), played: viejo.played }));
        oir(&c);
    };
    let borrar_todo = move || {
        if acordes.with_untracked(|a| !a.is_empty()) || entradas_melodia.with_untracked(|m| !m.is_empty()) {
            recordar("Progresión borrada".into());
        }
        acordes.set(vec![]);
        entradas_melodia.set(vec![]);
        modo_melodia.set(false);
        estudio.set(None);
        arrastrable.set(None);
        mensaje.set(None);
        olvidar_commit();
    };

    /* ---- FL Studio y Compositor ---- */
    let bytes_midi = move || {
        llamar("progressionToMidi", &[progresion.with_untracked(a_js), tempo.get_untracked().into(), pulsos.get_untracked().into()]).unwrap_or(JsValue::NULL)
    };
    let nombre_midi = move || {
        let s = format!("{} - {}", key_to_string(&tono_activo.get_untracked()), solo_acordes.with_untracked(|c| c.iter().map(chord_symbol).collect::<Vec<_>>().join(" ")));
        s.replace('/', "-").chars().take(70).collect::<String>()
    };
    let a_fl = move || {
        let (bytes, nombre) = (bytes_midi(), nombre_midi());
        leptos::task::spawn_local(async move {
            let r = a_fl_studio(bytes, &nombre).await;
            mensaje.set(r.message.clone());
            if r.ok {
                if let Some(p) = r.path {
                    arrastrable.set(Some(p));
                }
            } else {
                error_app(r.message.unwrap_or_default());
            }
        });
    };
    let preparar_arrastre = move || {
        let Some(d) = escritorio() else { return };
        let (bytes, nombre) = (bytes_midi(), nombre_midi());
        leptos::task::spawn_local(async move {
            let g = js::call_async(&d, "saveMidi", &[bytes, nombre.into()]).await.unwrap_or(JsValue::NULL);
            let r = puente::resultado(&g);
            match (r.ok, r.path) {
                (true, Some(p)) => {
                    arrastrable.set(Some(p));
                    mensaje.set(Some("Listo: arrastra el botón \"Arrástrame a FL Studio\" hasta el Channel Rack o el Playlist.".into()));
                }
                _ => error_app(r.message.unwrap_or_else(|| "No se pudo guardar el MIDI.".into())),
            }
        });
    };
    let al_compositor = move || {
        anadir_a_cancion(&solo_acordes.get_untracked(), pulsos.get_untracked(), &tono_activo.get_untracked(), tempo.get_untracked());
        ctx.ir("song");
    };

    /* ---- Vista ---- */
    // Tocando sobre la progresión lo que importa es la nota: el acorde que resuena no la tapa.
    let tocando_notas = move || modo_melodia.get() || herramienta.get() == Some("take");
    let acorde_mostrado = Memo::new(move |_| {
        if modo_melodia.get() {
            return None;
        }
        vista.with(|v| v.chord.clone()).and_then(|c| candidate_to_chord(&c, Some(&music_key.get())).ok())
    });
    let encaje = move || {
        let Some(n) = vista.with(|v| v.note.clone()) else { return "" };
        if !tocando_notas() {
            return "";
        }
        let acordes_nota: Vec<Chord> = match (herramienta.get(), toma.get()) {
            (Some("take"), Some(t)) if !t.chords.is_empty() => t.chords.into_iter().map(|c| c.chord).collect(),
            _ => solo_acordes.get(),
        };
        if acordes_nota.is_empty() {
            ""
        } else if chords_with_note(n.midi, &acordes_nota).is_empty() {
            "out"
        } else {
            "in"
        }
    };
    let es_bateria = Memo::new(move |_| instrumento.get() == ListenInstrument::Drums);
    // Qué se muestra (1 acorde, 2 nota, 3 nada): así lo que se repinta en cada frame son solo los textos y barras.
    let modo_ahora = Memo::new(move |_| {
        if acorde_mostrado.with(|c| c.is_some()) {
            1u8
        } else if vista.with(|v| v.note.is_some()) {
            2
        } else {
            3
        }
    });
    let confianza = Memo::new(move |_| vista.with(|v| v.trust));
    let clase_trust = move || confianza.get().map(|t| format!("trust-{}", trust_id(t))).unwrap_or_default();
    let confirmando = Memo::new(move |_| vista.with(|v| v.confirming > 0.0) && estudio.with(|e| e.is_none()) && !modo_melodia.get() && auto.get());
    let hay_acordes = Memo::new(move |_| acordes.with(|a| !a.is_empty()));
    let ver_canales = Memo::new(move |_| escuchando.get() && !mezcla_mono.get() && vista.with(|v| v.channel_peaks_db.len() > 1));
    let n_canales = Memo::new(move |_| vista.with(|v| v.channel_peaks_db.len()));
    let hay_sugerencias = Memo::new(move |_| !sugerencias.with(|s| s.is_empty()));
    let perfil = move || profile_of(Some(instrumento.get()));
    let diagrama = move |c: &Chord| acorde_en(c, kind.get());
    let alternativas = Memo::new(move |_| {
        let k = music_key.get();
        vista.with(|v| {
            v.alternatives
                .iter()
                .filter(|a| v.chord.as_ref().is_none_or(|c| a.root != c.root || a.kind != c.kind))
                .take(4)
                .filter_map(|a| candidate_to_chord(a, Some(&k)).ok())
                .collect::<Vec<_>>()
        })
    });

    // Atajos: con la guitarra en las manos no siempre hay una mano libre para el ratón.
    let teclas = window_event_listener(leptos::ev::keydown, move |e| {
        let destino: Option<web_sys::HtmlElement> = e.target().and_then(|t| t.dyn_into().ok());
        let etiqueta = destino.as_ref().map(|d| d.tag_name()).unwrap_or_default();
        if matches!(etiqueta.as_str(), "INPUT" | "SELECT" | "TEXTAREA") || destino.as_ref().is_some_and(|d| d.is_content_editable()) {
            return;
        }
        // La pestaña sigue montada aunque no se vea: el Compositor tiene sus propios atajos.
        if !activa.get_untracked() {
            return;
        }
        if (e.ctrl_key() || e.meta_key()) && e.key().to_lowercase() == "z" {
            e.prevent_default();
            deshacer();
        } else if e.ctrl_key() || e.meta_key() || e.alt_key() {
        } else if e.code() == "Space" && etiqueta != "BUTTON" {
            e.prevent_default();
            if estado.get_untracked() == Estado::Listening {
                parar();
            } else if estado.get_untracked() != Estado::Starting && soportado.get_untracked() {
                empezar_con(dispositivo.get_untracked());
            }
        } else if e.key() == "Enter" && etiqueta != "BUTTON" {
            e.prevent_default();
            if let Some(c) = acorde_mostrado.get_untracked() {
                anadir(c);
            }
        } else if e.key() == "Delete" {
            e.prevent_default();
            let n = acordes.with_untracked(|a| a.len());
            if n > 0 {
                quitar(n - 1);
            }
        }
    });
    on_cleanup(move || teclas.remove());

    // Variantes de un acorde guardado: lo que el detector suele confundir con él.
    let variantes = |c: &Chord| -> Vec<Chord> {
        let tipos = ["major", "minor", "dominant7", "minor7", "major7", "sus2", "sus4", "power"];
        let mut out: Vec<Chord> = tipos.iter().filter(|t| **t != c.kind).filter_map(|t| make_chord(&c.root, t).ok()).collect();
        // Mismo acorde sin la inversión: a veces el bajo leído es un resto de otra cuerda.
        if c.bass.is_some() {
            if let Ok(sin) = make_chord(&c.root, &c.kind) {
                out.insert(0, sin);
            }
        }
        out
    };

    let ocupada_toma = Callback::new(move |b: bool| herramienta_ocupada("take", b));
    let ocupada_practica = Callback::new(move |b: bool| herramienta_ocupada("practice", b));
    let cb_mensaje = Callback::new(move |m: String| mensaje.set(Some(m)));
    let cb_error = Callback::new(error_app);
    let es_escritorio = escritorio().is_some();
    let pista = move || {
        let i = id_instrumento(instrumento.get());
        INSTRUMENTOS.iter().find(|(id, _)| *id == i).map(|(_, h)| *h).unwrap_or("")
    };

    view! {
        <div class="panel">
            <h2>{move || format!("Escuchar {}", perfil().label.to_lowercase())}</h2>
            <p class="hint">
                {pista}" "
                {move || if es_bateria.get() {
                    "Ves cada golpe y el patrón que tocas, y puedes pasar su tempo al resto de la app."
                } else {
                    "iMelody reconoce la nota o el acorde, arma tu progresión, te sugiere cómo seguir y la manda a FL Studio."
                }}" "
                <strong>"Solo tienes que tocar."</strong>
            </p>
            <p class="listen-keys muted">
                <kbd>"Espacio"</kbd>" escuchar / parar"
                {move || (!es_bateria.get()).then(|| view! { " · "<kbd>"Intro"</kbd>" añadir el acorde que suena · "<kbd>"Supr"</kbd>" quitar el último" })}
                " · "<kbd>"Ctrl"</kbd>"+"<kbd>"Z"</kbd>" deshacer"
            </p>

            {move || (!soportado.get()).then(|| view! { <p class="notice-warn">{error_text("unsupported")}</p> })}

            // Paso 1: entrada
            <div class="row" style="margin-bottom: 12px; align-items: flex-end;">
                <div class="field" style="min-width: 240px; flex: 1 1 260px;">
                    <label>"Entrada de audio (tu interfaz)"</label>
                    <select prop:value=move || dispositivo.get() on:change=move |e| cambiar_dispositivo(event_target_value(&e)) disabled=move || estado.get() == Estado::Starting>
                        {move || dispositivo.with(|d| d.is_empty()).then(|| view! { <option value="">"Elige tu interfaz…"</option> })}
                        {move || dispositivos.get().into_iter().filter(|d| !d.id.is_empty() && !es_virtual(d)).map(|d| view! {
                            <option value=d.id.clone() prop:selected={ let id = d.id.clone(); move || dispositivo.with(|x| *x == id) }>{nombre_dispositivo(&d.label)}</option>
                        }).collect_view()}
                    </select>
                </div>
                <div class="field">
                    <label>"Canal"</label>
                    <select prop:value=move || canal.get() on:change=move |e| cambiar_canal(event_target_value(&e))>
                        <option value="auto">"El más fuerte"</option>
                        <option value="0">"Entrada 1"</option>
                        <option value="1">"Entrada 2"</option>
                    </select>
                </div>
                {move || if escuchando.get() {
                    view! { <button class="btn ghost" on:click=move |_| parar()>"■ Dejar de escuchar"</button> }.into_any()
                } else {
                    view! {
                        <button class="btn" on:click=move |_| empezar_con(dispositivo.get_untracked()) disabled=move || estado.get() == Estado::Starting || !soportado.get()>
                            {move || if estado.get() == Estado::Starting { "Conectando…" } else { "Empezar a escuchar" }}
                        </button>
                    }.into_any()
                }}
            </div>

            {move || texto_error.get().map(|t| view! { <p class="notice-warn" style="margin-top: 0px;">{t}</p> })}

            <div class="row" style="margin-bottom: 12px;">
                <div class="field" style="flex-direction: row; align-items: center;">
                    <label style="margin: 0px;">"Instrumento"</label>
                    <select prop:value=move || id_instrumento(instrumento.get()) aria-label="Instrumento que se escucha"
                        on:change=move |e| {
                            if let Some(i) = instrumento_de(&event_target_value(&e)) {
                                cambiar_instrumento(i);
                            }
                        }>
                        {INSTRUMENTOS.iter().map(|(id, _)| view! {
                            <option value=*id>{instrumento_de(id).map(|i| profile_of(Some(i)).label).unwrap_or("")}</option>
                        }).collect_view()}
                    </select>
                </div>
                {move || (!es_bateria.get()).then(|| view! {
                    <div class="field" style="flex-direction: row; align-items: center;">
                        <label style="margin: 0px;">"Reconocer"</label>
                        <select prop:value=move || conjunto.get() on:change=move |e| cambiar_conjunto(event_target_value(&e))>
                            <option value="basic">"Acordes básicos (recomendado)"</option>
                            <option value="key">{move || format!("Solo los de la tonalidad ({})", key_to_string(&tono_activo.get()))}</option>
                            <option value="all">"Todos, también aug, dim, m7b5…"</option>
                        </select>
                    </div>
                })}
            </div>

            {move || (otra_entrada.get() && escuchando.get() && !mezcla_mono.get()).then(|| view! {
                <p style="color: var(--warn); margin-top: 0px;">
                    "La señal está entrando por la otra entrada."" "
                    <button class="btn small" on:click=move |_| cambiar_canal(if vista.with_untracked(|v| v.channel) == 0 { "1".into() } else { "0".into() })>"Escuchar esa"</button>
                </p>
            })}

            {move || (mezcla_mono.get() && escuchando.get()).then(|| view! {
                <div class="listen-warning">
                    <strong>"Windows está mezclando las entradas de tu interfaz (micrófono + guitarra)"</strong>
                    <p>"Tu interfaz está en mono, y así la guitarra no se puede separar del micro. Se arregla una sola vez:"</p>
                    <ol>
                        <li>"Abre "<strong>"Sonido › Grabar"</strong>" y haz doble clic en "<strong>"Micrófono · USB Audio CODEC"</strong>"."</li>
                        <li>"En "<strong>"Opciones avanzadas"</strong>", elige "<strong>"2 canales, 16 bits, 48000 Hz"</strong>" y pulsa Aceptar."</li>
                        <li>"Aquí, pulsa "<strong>"Dejar de escuchar"</strong>" y vuelve a empezar."</li>
                    </ol>
                    {es_escritorio.then(|| view! {
                        <button class="btn small" on:click=move |_| {
                            if let Some(d) = escritorio() {
                                let _ = js::call(&d, "openSoundSettings", &[]);
                            }
                        }>"Abrir Sonido de Windows"</button>
                    })}
                </div>
            })}

            {move || escuchando.get().then(|| {
                let pico = Signal::derive(move || vista.with(|v| v.peak_db));
                view! {
                    <div class="listen-level" title=move || format!("{} dBFS", imelody_core::score::analysis::js_to_fixed(pico.get(), 0))>
                        <div class="listen-meter"><Relleno clase=Signal::derive(move || Some(consejo_nivel(pico.get()).1.to_string())) valor=Signal::derive(move || ((pico.get() + 60.0) / 60.0 * 100.0).clamp(0.0, 100.0) / 100.0) /></div>
                        <span class=move || format!("listen-level-text {}", consejo_nivel(pico.get()).1)>{move || consejo_nivel(pico.get()).0}</span>
                        <span class="muted" style="font-size: 12px;">
                            {move || if canales.get() > 1 { format!("Escuchando entrada {} · ", vista.with(|v| v.channel) + 1) } else { String::new() }}
                            {move || format!("{} kHz", imelody_core::score::analysis::js_to_fixed(frecuencia.get() / 1000.0, 1))}
                        </span>
                        {move || efectos.get().then(|| view! {
                            <span class="listen-effects"
                                title="Con distorsión, iMelody pide más pruebas antes de nombrar una 7.ª y no depende del ataque de la púa. Si ves acordes sin tocar, activa la puerta de ruido (NR) de tu pedalera.">
                                "Distorsión detectada · modo efectos"
                            </span>
                        })}
                    </div>
                }
            })}

            {move || ver_canales.get().then(|| {
                let n = n_canales.get();
                view! {
                    <div class="listen-channels">
                        {(0..n).map(|i| view! {
                            <button class=move || format!("listen-channel {}", if vista.with(|v| v.channel) == i { "active" } else { "" })
                                on:click=move |_| cambiar_canal(i.to_string()) title="Escuchar esta entrada">
                                <span>{format!("Entrada {}", i + 1)}</span>
                                <div class="listen-meter"><Relleno valor=Signal::derive(move || vista.with(|v| (v.channel_peaks_db.get(i).copied().unwrap_or(-120.0) + 60.0) / 60.0)) /></div>
                            </button>
                        }).collect_view()}
                        <span class="muted" style="font-size: 12px;">"Toca y pulsa la entrada que se mueve."</span>
                    </div>
                }
            })}

            // Paso 2: lo que suena
            {move || if es_bateria.get() {
                view! { <Bateria vista=vista_bateria escuchando=escuchando tempo=tempo usar_tempo=Callback::new(move |b| tempo.set(b)) /> }.into_any()
            } else {
                view! {
                    <div class="listen-stage">
                        <div class="listen-now" aria-live="polite">
                            <span class="listen-eyebrow">{move || if modo_ahora.get() == 2 { "Nota" } else { "Acorde" }}</span>
                            {move || match modo_ahora.get() {
                                1 => view! {
                                    <span class=move || format!("listen-chord {}", clase_trust())>{move || acorde_mostrado.get().map(|c| chord_symbol(&c)).unwrap_or_default()}</span>
                                    <span class="muted">{move || acorde_mostrado.get().map(|c| chord_label(&c)).unwrap_or_default()}</span>
                                    {move || confianza.get().map(|t| view! {
                                        <span class=format!("listen-trust trust-{}", trust_id(t))>{trust_text(t)}{move || if vista.with(|v| v.saved) { " · ya guardado" } else { "" }}</span>
                                    })}
                                    {move || confirmando.get().then(|| view! {
                                        <span class=move || format!("listen-confirm {}", clase_trust()) title="Sigue tocando este acorde 3 segundos para guardarlo">
                                            <Relleno valor=Signal::derive(move || vista.with(|v| v.confirming)) />
                                        </span>
                                    })}
                                }.into_any(),
                                2 => view! {
                                    <span class=move || { let f = encaje(); format!("listen-chord {}", if f.is_empty() { String::new() } else { format!("note-{f}") }) }>
                                        {move || vista.with(|v| v.note.as_ref().map(|n| n.midi)).map(|m| note_to_string(&from_midi(m, bemoles(&music_key.get())))).unwrap_or_default()}
                                    </span>
                                    {move || { let f = encaje(); (!f.is_empty()).then(|| view! {
                                        <span class=format!("listen-trust note-{f}")>{if f == "in" { "✓ Está en tu progresión" } else { "✕ No está en tu progresión" }}</span>
                                    }) }}
                                    <Afinador cents=Signal::derive(move || vista.with(|v| v.note.as_ref().map(|n| n.cents).unwrap_or(0.0))) />
                                }.into_any(),
                                _ => view! {
                                    <span class="listen-chord idle">{move || ultimo_detectado.get().map(|c| chord_symbol(&c)).unwrap_or_else(|| "—".into())}</span>
                                    <span class="muted">{move || if escuchando.get() {
                                        if ultimo_detectado.with(|c| c.is_some()) { "Último guardado · sigue tocando" } else { "Toca un acorde durante 3 segundos para guardarlo" }
                                    } else {
                                        "Pulsa “Empezar a escuchar”"
                                    }}</span>
                                }.into_any(),
                            }}
                            <span class="listen-notes">
                                {move || {
                                    let k = music_key.get();
                                    let mut vistos: Vec<String> = Vec::new();
                                    for n in vista.with(|v| v.notes.clone()) {
                                        let s = note_to_string(&spell_pitch_class(n.midi, Some(&k)));
                                        if !vistos.contains(&s) {
                                            vistos.push(s);
                                        }
                                    }
                                    if vistos.is_empty() { " ".to_string() } else { format!("Notas: {}", vistos.join(" · ")) }
                                }}
                                {move || match vista.with(|v| v.lowest_note) {
                                    Some(l) if !perfil().reentrant => format!(" · Bajo: {}", note_to_string(&from_midi(l, bemoles(&music_key.get())))),
                                    _ => String::new(),
                                }}
                            </span>
                        </div>
                        <div class="listen-diagram">{move || acorde_mostrado.get().or_else(|| ultimo_detectado.get()).map(|c| diagrama(&c))}</div>
                    </div>
                }.into_any()
            }}

            {move || escuchando.get().then(|| view! {
                <div class="row" style="margin-top: 10px;">
                    <button class="btn ghost small" disabled=move || progreso_muestra.get().is_some() on:click=move |_| grabar_muestra()>
                        {move || match progreso_muestra.get() {
                            None => format!("● Grabar muestra de {} s", num(SAMPLE_SECONDS)),
                            Some(p) => format!("● Grabando… {} %", num(imelody_core::analysis::listen::js_round(p * 100.0))),
                        }}
                    </button>
                    <span class="muted" style="font-size: 12px;">{move || match muestra_guardada.get() {
                        Some(s) => format!("Guardada: {s}"),
                        None => "¿Se equivoca? Toca unos acordes mientras graba: sirve para ajustar el detector a tu instrumento.".into(),
                    }}</span>
                </div>
            })}

            {move || {
                let alts = alternativas.get();
                (!alts.is_empty() && escuchando.get() && !es_bateria.get()).then(|| view! {
                    <div class="chips" style="margin-top: 10px;">
                        <span class="muted" style="font-size: 13px; align-self: center;">"¿No era ese? También podría ser:"</span>
                        {alts.into_iter().map(|c| {
                            let simbolo = chord_symbol(&c);
                            view! {
                                <button class="chip" on:click=move |_| {
                                    let n = acordes.with_untracked(|a| a.len());
                                    if n > 0 && vista.with_untracked(|v| v.saved) { reemplazar(n - 1, c.clone()) } else { anadir(c.clone()) }
                                }>{simbolo}</button>
                            }
                        }).collect_view()}
                    </div>
                })
            }}

            {move || estudio.get().map(|e| view! {
                <div style="margin-top: 14px;">
                    <Estudio acorde=e.chord tocadas=e.played oidas=Signal::derive(move || vista.with(|v| v.heard.clone())) escuchando=escuchando
                        cerrar=Callback::new(move |_| estudio.set(None)) kind=kind.get() />
                </div>
            })}

            // Paso 3: progresión
            <div class="card" style=move || if es_bateria.get() { "margin-top: 18px; display: none;" } else { "margin-top: 18px;" }>
                <div class="row">
                    <h3 style="margin: 0px;">"Tu progresión"</h3>
                    {move || hay_acordes.get().then(|| view! {
                        <span class="muted" style="font-size: 13px;">
                            {move || if tono_detectado.get() && tono_estimado.with(|k| k.is_some()) { "Parece " } else { "En " }}
                            <strong>{move || key_to_string(&tono_activo.get())}</strong>
                        </span>
                    })}
                    <div class="spacer"></div>
                    {move || match aviso_deshacer.get() {
                        Some(a) => view! {
                            <span class="listen-undo" role="status">
                                {a}
                                <button class="btn ghost small" on:click=move |_| deshacer()>"↶ Deshacer"</button>
                            </span>
                        }.into_any(),
                        None => puede_deshacer.get().then(|| view! {
                            <button class="btn ghost small" on:click=move |_| deshacer() title="Ctrl+Z">"↶ Deshacer"</button>
                        }).into_any(),
                    }}
                    <label class="muted" style="font-size: 13px; display: inline-flex; gap: 6px; align-items: center;">
                        <input type="checkbox" prop:checked=move || auto.get() on:change=move |e| auto.set(event_target_checked(&e)) />
                        "Capturar al tocar"
                    </label>
                    {move || (!auto.get()).then(|| view! {
                        <button class="btn small" disabled=move || acorde_mostrado.with(|c| c.is_none()) on:click=move |_| {
                            if let Some(c) = acorde_mostrado.get_untracked() {
                                anadir(c);
                            }
                        }>
                            "＋ Añadir "{move || acorde_mostrado.get().map(|c| chord_symbol(&c)).unwrap_or_default()}
                        </button>
                    })}
                </div>

                {move || if !hay_acordes.get() {
                    view! {
                        <p class="muted" style="margin-bottom: 0px;">
                            "Toca el mismo acorde durante 3 segundos: se guarda aquí. Las notas sueltas y lo que suena de paso no se guardan. "
                            "Haz clic en un acorde guardado para ver cómo tocarlo o corregirlo."
                        </p>
                    }.into_any()
                } else {
                    view! {
                        <div class="listen-prog">
                            {move || {
                                let romanos = progresion.with(|p| p.romans.clone());
                                let sonando = acorde_mostrado.get().map(|c| chord_symbol(&c));
                                let sel = estudio.with(|e| e.as_ref().and_then(|e| e.index));
                                let r = recien.get();
                                acordes.get().into_iter().enumerate().map(|(i, g)| {
                                    let simbolo = chord_symbol(&g.chord);
                                    let clase = [
                                        "listen-prog-chord".to_string(),
                                        if sel == Some(i) { "selected".into() } else { String::new() },
                                        if r == Some(g.id) { "added".into() } else { String::new() },
                                        g.trust.map(|t| format!("trust-{}", trust_id(t))).unwrap_or_default(),
                                        if sonando.as_deref() == Some(simbolo.as_str()) { "sounding".into() } else { String::new() },
                                    ].join(" ");
                                    let c = g.chord.clone();
                                    let played = g.played.clone();
                                    view! {
                                        <div class=clase>
                                            <button class="listen-prog-main" title="Ver cómo tocarlo" on:click=move |_| {
                                                oir(&c);
                                                estudio.set(Some(Practicando { chord: c.clone(), index: Some(i), played: played.clone() }));
                                            }>
                                                <strong>{simbolo.clone()}</strong>
                                                <span class="muted">{romanos.get(i).cloned().unwrap_or_default()}</span>
                                            </button>
                                            <button class="listen-prog-x" on:click=move |_| quitar(i) aria-label=format!("Quitar {simbolo}")>"×"</button>
                                        </div>
                                    }
                                }).collect_view()
                            }}
                        </div>
                        {move || {
                            let i = estudio.with(|e| e.as_ref().and_then(|e| e.index))?;
                            let c = acordes.with(|a| a.get(i).map(|g| g.chord.clone()))?;
                            Some(view! {
                                <div class="chips listen-fix" style="margin-top: 10px;">
                                    <span class="muted" style="font-size: 13px; align-self: center;">
                                        "¿No era "<strong>{chord_symbol(&c)}</strong>"? Cámbialo por:"
                                    </span>
                                    {variantes(&c).into_iter().map(|v| {
                                        let s = chord_symbol(&v);
                                        view! { <button class="chip" on:click=move |_| reemplazar(i, v.clone())>{s}</button> }
                                    }).collect_view()}
                                </div>
                            })
                        }}
                        {move || cadence_label(&cadencia.get()).map(|t| view! { <p class="muted" style="font-size: 13px; margin: 10px 0px 0px;">{t}</p> })}

                        <div class="row" style="margin-top: 12px;">
                            <button class="btn ghost" on:click=move |_| oir_todo.with_value(|f| f())>"▶ Escuchar"</button>
                            <div class="field" style="flex-direction: row; align-items: center;">
                                <label style="margin: 0px;">"Duración"</label>
                                <select prop:value=move || num(pulsos.get()) on:change=move |e| pulsos.set(event_target_value(&e).parse().unwrap_or(4.0))>
                                    <option value="1">"1 pulso"</option>
                                    <option value="2">"2 pulsos"</option>
                                    <option value="4">"1 compás"</option>
                                    <option value="8">"2 compases"</option>
                                </select>
                            </div>
                            <div class="spacer"></div>
                            {move || tono_estimado.with(|k| k.is_some()).then(|| view! {
                                <label class="muted" style="font-size: 13px; display: inline-flex; gap: 6px; align-items: center;">
                                    <input type="checkbox" prop:checked=move || tono_detectado.get() on:change=move |e| tono_detectado.set(event_target_checked(&e)) />
                                    "Tonalidad automática"
                                </label>
                            })}
                            {move || tono_estimado.get().filter(|_| tono_detectado.get()).map(|k| view! {
                                <button class="btn ghost small" on:click=move |_| ctx.elegir_clave(&k)>"Usar en toda la app"</button>
                            })}
                            <button class="btn ghost small" on:click=move |_| borrar_todo()>"Empezar de nuevo"</button>
                        </div>
                    }.into_any()
                }}
            </div>

            // Paso 4: cómo seguir
            {move || (hay_sugerencias.get() && !es_bateria.get()).then(|| view! {
                <div class="card" style="margin-top: 14px;">
                    <h3 style="margin-top: 0px;">{move || if hay_acordes.get() { "¿Qué acorde sigue?" } else { "¿No sabes por dónde empezar? Prueba con…" }}</h3>
                    {move || ultimo_acorde.get().map(|u| {
                        let romano = ultimo_romano();
                        view! {
                            <p class="muted" style="font-size: 13px; margin-top: -4px;">
                                "Estás en "<strong>{chord_symbol(&u)}</strong>
                                {if romano.is_empty() { String::new() } else { format!(" ({romano})") }}
                                {format!(": {}.", function_label(chord_function(&tono_activo.get(), &u).as_str()))}
                            </p>
                        }
                    })}
                    <div class="listen-suggestions">
                        {move || sugerencias.get().into_iter().map(|s| {
                            let c = s.chord.clone();
                            let simbolo = chord_symbol(&c);
                            let (c1, c2, c3, c4) = (c.clone(), c.clone(), c.clone(), c.clone());
                            view! {
                                <div class="listen-suggestion">
                                    <strong>{simbolo.clone()}" "<span class="muted" style="font-size: 13px; font-weight: 400;">{s.roman.clone()}</span></strong>
                                    <span class=format!("next-effect next-{}", s.effect)>{effect_label(s.effect)}</span>
                                    {diagrama(&c)}
                                    <p class="next-reason">{s.reason}</p>
                                    <div class="row" style="justify-content: center; gap: 6px;">
                                        <button class="btn ghost small" on:click=move |_| oir(&c1) aria-label=format!("Escuchar {simbolo}")>"▶"</button>
                                        {move || ultimo_acorde.get().map(|u| {
                                            let paso = format!("{} → {}", chord_symbol(&u), chord_symbol(&c2));
                                            let c2 = c2.clone();
                                            view! {
                                                <button class="btn ghost small" on:click=move |_| oir_paso.with_value(|f| f(c2.clone())) aria-label=format!("Escuchar {paso}")>
                                                    {format!("▶ {paso}")}
                                                </button>
                                            }
                                        })}
                                        <button class="btn ghost small" on:click=move |_| estudio.set(Some(Practicando { chord: c3.clone(), index: None, played: vec![] })) aria-label=format!("Practicar {simbolo}")>"Practicar"</button>
                                        <button class="btn small" on:click=move |_| anadir(c4.clone()) aria-label=format!("Añadir {simbolo}")>"＋"</button>
                                    </div>
                                </div>
                            }
                        }).collect_view()}
                    </div>
                </div>
            })}

            // Práctica guiada
            {move || (hay_acordes.get() && !es_bateria.get()).then(|| view! {
                <div class="card" style="margin-top: 14px;">
                    <h3 style="margin: 0px;">"Practica la progresión"</h3>
                    <Practica esc acordes=acordes ocupada_fuera=Signal::derive(move || herramienta.get() == Some("take")) ocupada=ocupada_practica />
                </div>
            })}

            // Toma con ritmo
            {move || (!es_bateria.get()).then(|| view! {
                <div class="card" style="margin-top: 14px;">
                    <h3 style="margin: 0px;">"Grabar con ritmo"</h3>
                    <Toma esc acordes=acordes clave=tono_activo tempo=tempo pulsos_compas=Signal::derive(move || ctx.compas.get() as f64)
                        pulsos_acorde=pulsos toma=toma ocupada=ocupada_toma ocupada_fuera=Signal::derive(move || herramienta.get() == Some("practice"))
                        usar_acordes=Callback::new(usar_toma) mensaje=cb_mensaje error=cb_error />
                </div>
            })}

            // Paso 5: melodía
            {move || (hay_acordes.get() && !es_bateria.get()).then(|| view! {
                <div class="card" style="margin-top: 14px;">
                    <div class="row">
                        <h3 style="margin: 0px;">"Crea la melodía"</h3>
                        <div class="spacer"></div>
                        <button class=move || format!("btn small {}", if modo_melodia.get() { "" } else { "ghost" }) on:click=move |_| {
                            motor.update_value(|m| m.melodia.reset());
                            modo_melodia.update(|m| *m = !*m);
                            herramienta.set(None);
                            estudio.set(None);
                        }>
                            {move || if modo_melodia.get() { "■ Terminar melodía" } else { "Tocar notas sobre estos acordes" }}
                        </button>
                    </div>
                    {move || modo_melodia.get().then(|| view! {
                        <div style="margin-top: 12px;">
                            <Melodia acordes=solo_acordes clave=tono_activo tempo=tempo pulsos=pulsos escuchando=escuchando entradas=entradas_melodia
                                manejador=manejador_melodia mensaje=cb_mensaje error=cb_error />
                        </div>
                    })}
                    {move || (!modo_melodia.get() && entradas_melodia.with(|e| !e.is_empty())).then(|| view! {
                        <p class="muted" style="margin: 8px 0px 0px; font-size: 13px;">{move || format!("Tienes {} notas guardadas.", entradas_melodia.with(|e| e.len()))}</p>
                    })}
                </div>
            })}

            // Paso 6: a FL Studio
            {move || (hay_acordes.get() && !es_bateria.get()).then(|| view! {
                <div class="card listen-send" style="margin-top: 14px;">
                    <h3 style="margin-top: 0px;">"Llévala a tu canción"</h3>
                    <div class="row">
                        <button class="btn" on:click=move |_| a_fl()>{if es_escritorio { "Abrir en FL Studio" } else { "Descargar MIDI para FL Studio" }}</button>
                        {es_escritorio.then(|| move || match arrastrable.get() {
                            Some(ruta) => view! {
                                <button class="btn ghost listen-drag" draggable="true" on:dragstart=move |e| {
                                    e.prevent_default();
                                    if let Some(d) = escritorio() {
                                        let _ = js::call(&d, "startDragMidi", &[ruta.clone().into()]);
                                    }
                                }>"Arrástrame a FL Studio"</button>
                            }.into_any(),
                            None => view! { <button class="btn ghost" on:click=move |_| preparar_arrastre()>"Preparar para arrastrar"</button> }.into_any(),
                        })}
                        <button class="btn ghost" on:click=move |_| al_compositor()>"Enviar al Compositor"</button>
                    </div>
                    {move || mensaje.get().map(|m| view! { <p class="muted" style="font-size: 13px; margin: 10px 0px 0px;">{m}</p> })}
                    {es_escritorio.then(|| view! {
                        <p style="font-size: 13px; margin: 10px 0px 0px;">
                            <strong>"Con FL Studio abierto:"</strong>" en el Piano Roll del canal que quieras, pulsa la "<strong>"llave inglesa"</strong>" y luego "<strong>"Scripts › iMelody"</strong>". "
                            "Eliges si insertar la toma con su ritmo, acordes, melodía, solo el bajo o un arpegio, con vista previa, y pulsas Accept. Siempre tiene lo último de aquí."
                        </p>
                    })}
                    <p class="muted" style="font-size: 12px; margin: 8px 0px 0px;">
                        {move || {
                            let b = pulsos.get();
                            let por = if b == 4.0 { "un compás".to_string() } else if b == 8.0 { "dos compases".to_string() } else { format!("{} pulso{}", num(b), if b > 1.0 { "s" } else { "" }) };
                            format!("El MIDI lleva tus acordes a {} BPM, con {por} por acorde.", num(tempo.get()))
                        }}
                        {es_escritorio.then_some(" Se guarda en Documentos\\iMelody.")}
                    </p>
                </div>
            })}
        </div>
    }
}

// Afinador: aguja de -50 a +50 cents.
#[component]
fn Afinador(#[prop(into)] cents: Signal<f64>) -> impl IntoView {
    let afinada = move || cents.get().abs() <= 5.0;
    view! {
        <div class="listen-tuner" aria-label=move || format!("{} cents", num(imelody_core::analysis::listen::js_round(cents.get())))>
            <div class="listen-tuner-track">
                <Posicion clase=Signal::derive(move || Some(if afinada() { "ok".to_string() } else { String::new() })) valor=Signal::derive(move || (50.0 + cents.get().clamp(-50.0, 50.0)) / 100.0) />
            </div>
            <span class=move || if afinada() { "listen-tuned" } else { "muted" }>{move || {
                let c = cents.get();
                if afinada() {
                    "Afinada".to_string()
                } else if c < 0.0 {
                    format!("{} cents baja", num(imelody_core::analysis::listen::js_round(-c)))
                } else {
                    format!("{} cents alta", num(imelody_core::analysis::listen::js_round(c)))
                }
            }}</span>
        </div>
    }
}
