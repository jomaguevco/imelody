//! «Compositor de canciones» (port de apps/studio/src/components/SongPanel.tsx, con su historial `useHistory`,
//! `Arrangement` y `SectionCard`). El modelo de canción es el de imelody-core; la reproducción, el MIDI/WAV y el envío a
//! FL Studio siguen en JS (reproductor, `melodyExport` y `audioExtra` del puente).
//! `appendSectionToSavedSong` (lo usa «Escuchar») sigue en SongPanel.tsx: escribe la misma clave y el mismo formato.
use imelody_core::melody::generator::{generate_melody, MelodyOptions};
use imelody_core::song::drums::{create_drum_pattern, has_drum_hit, resize_drum_pattern, toggle_drum_hit, DRUM_PRESETS, DRUM_VOICES, STEPS_PER_BEAT};
use imelody_core::song::song::{
    add_section, append_to_arrangement, arranged_sections, create_section, create_song, deserialize_song, duplicate_section, js_number_to_string,
    move_in_arrangement, remove_from_arrangement, remove_section, section_beats, section_key, section_progression, serialize_song, set_section_chords,
    song_beats, song_seconds, update_section, Section, Song, SongParams, TimeSignature,
};
use imelody_core::theory::chord::chord_symbol;
use imelody_core::theory::key::{key, key_to_string, Key, Mode};
use imelody_core::theory::note::{js_space, js_trim, note_to_string, parse_note};
use imelody_core::theory::progression::{detect_cadence, progression_from, PROGRESSION_TEMPLATES};
use imelody_core::theory::roman::romans_from_progression;
use imelody_core::theory::scale::scale;
use leptos::html;
use leptos::prelude::*;
use wasm_bindgen::{JsCast, JsValue};

use super::comun::midi::ahora;
use super::comun::{archivo_elegido, audio_extra, exportador, leer_bytes, mensaje_error, pintar_melodia, player, texto_js};
use crate::ctx::Ctx;
use crate::js;

const STORAGE_KEY: &str = "imelody.song.v1";

const TIPOS: [(&str, &str); 8] = [
    ("intro", "Intro"),
    ("verse", "Estrofa"),
    ("pre-chorus", "Pre-estribillo"),
    ("chorus", "Estribillo"),
    ("bridge", "Puente"),
    ("solo", "Solo"),
    ("outro", "Outro"),
    ("custom", "Sección"),
];

const TONICAS: [&str; 12] = ["C", "G", "D", "A", "E", "B", "F#", "Db", "Ab", "Eb", "Bb", "F"];

fn cadencia(c: &str) -> &'static str {
    match c {
        "authentic" => "cadencia auténtica (V–I)",
        "plagal" => "cadencia plagal (IV–I)",
        "half" => "semicadencia (→V)",
        "deceptive" => "cadencia rota",
        _ => "",
    }
}

fn num(x: f64) -> String {
    js_number_to_string(x)
}

/// Math.round de JS (las mitades hacia +∞).
fn redondear(x: f64) -> f64 {
    (x + 0.5).floor()
}

fn fmt_segundos(s: f64) -> String {
    let m = (s / 60.0).floor();
    let sec = redondear(s % 60.0);
    format!("{}:{:0>2}", num(m), num(sec))
}

/// `texto.trim().split(/\s+/).filter(Boolean)`.
fn palabras(t: &str) -> Vec<String> {
    js_trim(t).split(js_space).filter(|s| !s.is_empty()).map(String::from).collect()
}

fn romanos(rs: &[&str]) -> Vec<String> {
    rs.iter().map(|s| s.to_string()).collect()
}

/// Crea una canción de ejemplo para que el panel no arranque vacío.
fn cancion_inicial(k: &Key) -> Song {
    let song = create_song(&SongParams { title: "Mi canción".into(), key: *k, tempo: Some(110.0), time_signature: None, artist: None });
    let estrofa = set_section_chords(&create_section("verse", None), &progression_from(k, &romanos(&["I", "V", "vi", "IV"])).chords, 2.0);
    let estribillo = set_section_chords(&create_section("chorus", None), &progression_from(k, &romanos(&["vi", "IV", "I", "V"])).chords, 2.0);
    add_section(&add_section(&song, &estrofa), &estribillo)
}

/* ---------------- Historial (useHistory) ---------------- */

const LIMITE: usize = 100;
/// Los cambios a menos de esto se agrupan en un único paso de deshacer.
const AGRUPAR_MS: f64 = 500.0;

#[derive(Clone)]
struct Hist {
    past: Vec<Song>,
    present: Song,
    future: Vec<Song>,
}

/// Estado con deshacer/rehacer (port de `useHistory`). Copy.
#[derive(Clone, Copy)]
struct Historial {
    h: RwSignal<Hist>,
    ultimo: StoredValue<f64>,
}

impl Historial {
    fn new(inicial: Song) -> Self {
        Historial { h: RwSignal::new(Hist { past: vec![], present: inicial, future: vec![] }), ultimo: StoredValue::new(0.0) }
    }

    fn set(self, f: impl FnOnce(&Song) -> Song) {
        self.h.update(|h| {
            let valor = f(&h.present);
            if valor == h.present {
                return;
            }
            let ahora = ahora();
            let agrupar = !h.past.is_empty() && ahora - self.ultimo.get_value() < AGRUPAR_MS;
            self.ultimo.set_value(ahora);
            if !agrupar {
                if h.past.len() >= LIMITE {
                    let quitar = h.past.len() - LIMITE + 1;
                    h.past.drain(..quitar);
                }
                h.past.push(h.present.clone());
            }
            h.present = valor;
            h.future.clear();
        });
    }

    fn deshacer(self) {
        self.h.update(|h| {
            if let Some(p) = h.past.pop() {
                let actual = std::mem::replace(&mut h.present, p);
                h.future.insert(0, actual);
            }
        });
        self.ultimo.set_value(0.0);
    }

    fn rehacer(self) {
        self.h.update(|h| {
            if !h.future.is_empty() {
                let n = h.future.remove(0);
                let actual = std::mem::replace(&mut h.present, n);
                h.past.push(actual);
            }
        });
        self.ultimo.set_value(0.0);
    }

    fn reset(self, s: Song) {
        self.h.set(Hist { past: vec![], present: s, future: vec![] });
        self.ultimo.set_value(0.0);
    }
}

/* ---------------- Panel ---------------- */

/// `player.stop()`.
fn parar() {
    let _ = js::call(&player(), "stop", &[]);
}

/// Descarga un texto como archivo.
fn descargar_texto(texto: &str, nombre: &str) {
    let partes = js_sys::Array::of1(&JsValue::from_str(texto));
    let tipo = web_sys::BlobPropertyBag::new();
    tipo.set_type("application/json");
    let Ok(blob) = web_sys::Blob::new_with_str_sequence_and_options(&partes, &tipo) else { return };
    let Ok(url) = web_sys::Url::create_object_url_with_blob(&blob) else { return };
    if let Some(a) = document().create_element("a").ok().and_then(|a| a.dyn_into::<web_sys::HtmlAnchorElement>().ok()) {
        a.set_href(&url);
        a.set_download(nombre);
        a.click();
    }
    let _ = web_sys::Url::revoke_object_url(&url);
}

/// `${title.replace(/\s+/g, '-').toLowerCase()}`.
fn nombre_archivo(titulo: &str) -> String {
    let mut out = String::new();
    let mut en_espacio = false;
    for c in titulo.chars() {
        if js_space(c) {
            if !en_espacio {
                out.push('-');
            }
            en_espacio = true;
        } else {
            out.push(c);
            en_espacio = false;
        }
    }
    out.to_lowercase()
}

#[component]
pub fn Compositor(ctx: Ctx) -> impl IntoView {
    let clave = ctx.clave;
    let inicial = js::storage_get(STORAGE_KEY).and_then(|s| deserialize_song(&s).ok()).unwrap_or_else(|| cancion_inicial(&clave.get_untracked()));
    let hist = Historial::new(inicial);
    let cancion = Memo::new(move |_| hist.h.with(|h| h.present.clone()));
    let tocando = RwSignal::new(false);
    let generando = RwSignal::new(false);
    let archivo_ref = NodeRef::<html::Input>::new();

    // Deshacer/rehacer con teclado (Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z o Ctrl+Y). Se ignora el atajo si el foco está en un
    // campo de texto, para no pisar el deshacer nativo de ese campo.
    let teclas = window_event_listener(leptos::ev::keydown, move |e| {
        if !(e.ctrl_key() || e.meta_key()) {
            return;
        }
        let etiqueta = e.target().and_then(|t| t.dyn_into::<web_sys::Element>().ok()).map(|t| t.tag_name()).unwrap_or_default();
        if ["INPUT", "TEXTAREA", "SELECT"].contains(&etiqueta.as_str()) {
            return;
        }
        let k = e.key().to_lowercase();
        if k == "z" && !e.shift_key() {
            e.prevent_default();
            hist.deshacer();
        } else if (k == "z" && e.shift_key()) || k == "y" {
            e.prevent_default();
            hist.rehacer();
        }
    });
    on_cleanup(move || teclas.remove());

    // Autoguardado.
    Effect::new(move |_| {
        js::storage_set(STORAGE_KEY, &cancion.with(serialize_song));
    });

    let titulo = move || {
        let t = cancion.with_untracked(|s| s.title.clone());
        if t.is_empty() {
            "cancion".to_string()
        } else {
            t
        }
    };

    let reproducir = move || {
        let s = cancion.get_untracked();
        leptos::task::spawn_local(async move {
            parar();
            tocando.set(true);
            match js::call_async(&player(), "playSong", &[js::to_js(&s)]).await {
                Ok(total) => {
                    let ms = total.as_f64().unwrap_or(0.0) * 1000.0 + 300.0;
                    set_timeout(move || { let _ = tocando.try_set(false); }, std::time::Duration::from_millis(ms.max(0.0) as u64));
                }
                Err(e) => {
                    let _ = tocando.try_set(false);
                    ctx.error(mensaje_error(&e, || texto_js(&e)));
                }
            }
        });
    };
    let detener = move || {
        parar();
        tocando.set(false);
    };

    let exportar_midi = move || {
        let (s, n) = (cancion.get_untracked(), titulo());
        leptos::task::spawn_local(async move {
            let r = async {
                let a = audio_extra().await?;
                let ex = exportador().await?;
                let bytes = js::call(&a, "songToMidi", &[js::to_js(&s)])?;
                js::call(&ex, "downloadMidi", &[bytes, n.into()])
            };
            if let Err(e) = r.await {
                web_sys::console::warn_2(&"Exportar MIDI:".into(), &e);
            }
        });
    };
    let abrir_en_fl = move || {
        let (s, n) = (cancion.get_untracked(), titulo());
        leptos::task::spawn_local(async move {
            let r = async {
                let a = audio_extra().await?;
                let bytes = js::call(&a, "songToMidi", &[js::to_js(&s)])?;
                js::call_async(&a, "sendToFlStudio", &[bytes, n.into()]).await
            };
            match r.await {
                Ok(res) if !js::get(&res, "ok").is_truthy() => ctx.error(js::get(&res, "message").as_string().unwrap_or_default()),
                Ok(_) => {}
                Err(e) => web_sys::console::warn_2(&"FL Studio:".into(), &e),
            }
        });
    };
    let exportar_audio = move || {
        let (s, n) = (cancion.get_untracked(), titulo());
        generando.set(true);
        leptos::task::spawn_local(async move {
            let r = async {
                let a = audio_extra().await?;
                let ex = exportador().await?;
                let opts = js::obj(&[("instrumentId", js::get(&player(), "instrument"))]);
                let bytes = js::call_async(&a, "renderSongToWav", &[js::to_js(&s), opts]).await?;
                js::call(&ex, "downloadWav", &[bytes, n.into()])
            };
            if let Err(e) = r.await {
                ctx.error(mensaje_error(&e, || "No se pudo renderizar el audio.".into()));
            }
            let _ = generando.try_set(false);
        });
    };

    let guardar = move || {
        let s = cancion.get_untracked();
        descargar_texto(&serialize_song(&s), &format!("{}.imelody.json", nombre_archivo(&titulo())));
    };
    let abrir = move |f: web_sys::File| {
        leptos::task::spawn_local(async move {
            let texto = wasm_bindgen_futures::JsFuture::from(f.text()).await.ok().and_then(|t| t.as_string());
            match texto.map(|t| deserialize_song(&t)) {
                Some(Ok(s)) => hist.reset(s),
                Some(Err(_)) => ctx.error("El archivo no es un proyecto iMelody válido."),
                None => {}
            }
        });
    };
    let nueva = move || {
        let hay = cancion.with_untracked(|s| !s.sections.is_empty());
        if hay && !window().confirm_with_message("¿Empezar una canción nueva? Se perderá la actual no guardada.").unwrap_or(false) {
            return;
        }
        hist.reset(cancion_inicial(&clave.get_untracked()));
    };

    let pulsos = Memo::new(move |_| cancion.with(song_beats));
    let sin_pulsos = move || pulsos.get() == 0.0;
    let puede = move |atras: bool| hist.h.with(|h| if atras { !h.past.is_empty() } else { !h.future.is_empty() });

    view! {
        <div class="panel">
            <h2>"Compositor de canciones"</h2>
            <p class="hint">
                "Ensambla tu canción por secciones (estrofa, estribillo, puente…), pon acordes y melodías a cada una, ordénalas en el arreglo y escucha o exporta el resultado completo. Se guarda solo en tu navegador."
            </p>

            // Metadatos
            <div class="row gap" style="margin-bottom: 14px">
                <div class="field" style="flex: 1 1 0%; min-width: 180px">
                    <label>"Título"</label>
                    <input type="text" prop:value=move || cancion.with(|s| s.title.clone())
                        on:input=move |e| { let t = event_target_value(&e); hist.set(|s| Song { title: t, ..s.clone() }) } />
                </div>
                <div class="field">
                    <label>"Tónica"</label>
                    <select prop:value=move || cancion.with(|s| note_to_string(&s.key.tonic)) on:change=move |e| {
                        if let Some(n) = parse_note(&event_target_value(&e)) {
                            hist.set(|s| Song { key: key(&n, s.key.mode), ..s.clone() });
                        }
                    }>
                        {TONICAS.iter().map(|t| {
                            let n = note_to_string(&parse_note(t).expect("tónica de la lista"));
                            let elegida = cancion.with_untracked(|s| note_to_string(&s.key.tonic)) == n;
                            view! { <option value=n.clone() selected=elegida>{n.clone()}</option> }
                        }).collect_view()}
                    </select>
                </div>
                <div class="field">
                    <label>"Modo"</label>
                    <select prop:value=move || cancion.with(|s| if s.key.mode == Mode::Major { "major" } else { "minor" }) on:change=move |e| {
                        let m = if event_target_value(&e) == "minor" { Mode::Minor } else { Mode::Major };
                        hist.set(|s| Song { key: key(&s.key.tonic, m), ..s.clone() });
                    }>
                        <option value="major" selected=move || cancion.with_untracked(|s| s.key.mode == Mode::Major)>"Mayor"</option>
                        <option value="minor" selected=move || cancion.with_untracked(|s| s.key.mode == Mode::Minor)>"Menor"</option>
                    </select>
                </div>
                <div class="field">
                    <label>{move || format!("Tempo · {} BPM", num(cancion.with(|s| s.tempo)))}</label>
                    <input type="range" min="50" max="200" prop:value=move || num(cancion.with(|s| s.tempo))
                        on:input=move |e| { let t = event_target_value(&e).parse().unwrap_or(f64::NAN); hist.set(|s| Song { tempo: t, ..s.clone() }) } />
                </div>
                <div class="field">
                    <label>"Compás"</label>
                    <select prop:value=move || cancion.with(|s| format!("{}/{}", num(s.time_signature.numerator), num(s.time_signature.denominator)))
                        on:change=move |e| {
                            let v = event_target_value(&e);
                            let mut partes = v.split('/').map(|x| x.parse::<f64>().unwrap_or(f64::NAN));
                            let (n, d) = (partes.next().unwrap_or(f64::NAN), partes.next().unwrap_or(f64::NAN));
                            hist.set(|s| Song { time_signature: TimeSignature { numerator: n, denominator: d }, ..s.clone() });
                        }>
                        {["4/4", "3/4", "6/8", "2/4"].into_iter().map(|ts| {
                            let elegida = cancion.with_untracked(|s| format!("{}/{}", num(s.time_signature.numerator), num(s.time_signature.denominator))) == ts;
                            view! { <option value=ts selected=elegida>{ts}</option> }
                        }).collect_view()}
                    </select>
                </div>
            </div>

            // Transporte y proyecto
            <div class="row" style="margin-bottom: 16px">
                {move || if tocando.get() {
                    view! { <button class="btn" on:click=move |_| detener()>"■ Detener"</button> }.into_any()
                } else {
                    view! { <button class="btn" on:click=move |_| reproducir() disabled=sin_pulsos>"▶ Reproducir canción"</button> }.into_any()
                }}
                <button class="btn ghost" on:click=move |_| exportar_midi() disabled=sin_pulsos>"Exportar MIDI"</button>
                <button class="btn ghost" on:click=move |_| abrir_en_fl() disabled=sin_pulsos>"FL Studio"</button>
                <button class="btn ghost" on:click=move |_| exportar_audio() disabled=move || sin_pulsos() || generando.get()>
                    {move || if generando.get() { "Renderizando…" } else { "Exportar audio (WAV)" }}
                </button>
                <div class="spacer"></div>
                <button class="btn ghost small" on:click=move |_| hist.deshacer() disabled=move || !puede(true) title="Deshacer (Ctrl+Z)">"↶ Deshacer"</button>
                <button class="btn ghost small" on:click=move |_| hist.rehacer() disabled=move || !puede(false) title="Rehacer (Ctrl+Shift+Z)">"↷ Rehacer"</button>
                <button class="btn ghost small" on:click=move |_| guardar()>"Guardar"</button>
                <button class="btn ghost small" on:click=move |_| { if let Some(i) = archivo_ref.get() { i.click() } }>"Abrir"</button>
                <button class="btn ghost small" on:click=move |_| nueva()>"Nueva"</button>
                <input node_ref=archivo_ref type="file" accept=".json,application/json" style="display: none"
                    on:change=move |e| { if let Some(f) = archivo_elegido(&e) { abrir(f) } } />
            </div>

            <p class="muted" style="margin-top: -8px">
                {move || cancion.with(|s| format!(
                    "{} secciones · {} en el arreglo · {} pulsos · ≈ {} a {} BPM",
                    s.sections.len(), s.arrangement.len(), num(song_beats(s)), fmt_segundos(song_seconds(s)), num(s.tempo)
                ))}
            </p>

            // Arreglo (timeline)
            <Arreglo cancion hist />

            // Añadir sección
            <div class="row gap" style="margin: 18px 0px 10px; align-items: center">
                <span class="muted">"Añadir sección:"</span>
                {TIPOS.iter().map(|&(tipo, etiqueta)| view! {
                    <button class="btn ghost small" on:click=move |_| hist.set(|s| add_section(s, &create_section(tipo, None)))>
                        {format!("+ {etiqueta}")}
                    </button>
                }).collect_view()}
            </div>

            // Secciones
            <Show when=move || cancion.with(|s| s.sections.is_empty())>
                <p class="muted">"Aún no hay secciones. Añade una estrofa o un estribillo para empezar."</p>
            </Show>
            <For each=move || cancion.with(|s| s.sections.iter().map(|x| x.id.clone()).collect::<Vec<_>>()) key=|id| id.clone() let:id>
                <Tarjeta ctx id cancion hist />
            </For>
        </div>
    }
}

/// Tira del arreglo: orden de reproducción con repeticiones.
#[component]
fn Arreglo(cancion: Memo<Song>, hist: Historial) -> impl IntoView {
    let secciones = Memo::new(move |_| cancion.with(arranged_sections));
    view! {
        <div class="card" style="margin-top: 8px">
            <div class="row" style=move || format!("margin-bottom: {}px", if secciones.with(Vec::is_empty) { 0 } else { 10 })>
                <strong>"Arreglo"</strong>
                <span class="muted" style="font-size: 12px">"orden de reproducción · puedes repetir secciones"</span>
            </div>
            <div class="chips" style="margin: 0px">
                {move || secciones.get().into_iter().enumerate().map(|(i, sec)| {
                    let idx = i as f64;
                    view! {
                        <div class="chip" style="cursor: default; text-align: left">
                            <strong>{format!("{}. {}", i + 1, sec.name.unwrap_or_default())}</strong>
                            <span class="sub" style="display: flex; gap: 6px; margin-top: 4px; justify-content: center">
                                <button class="mini" title="Subir" on:click=move |_| hist.set(|s| move_in_arrangement(s, idx, -1.0))>"↑"</button>
                                <button class="mini" title="Bajar" on:click=move |_| hist.set(|s| move_in_arrangement(s, idx, 1.0))>"↓"</button>
                                <button class="mini" title="Quitar del arreglo" on:click=move |_| hist.set(|s| remove_from_arrangement(s, idx))>"✕"</button>
                            </span>
                        </div>
                    }
                }).collect_view()}
                {move || secciones.with(Vec::is_empty).then(|| view! { <span class="muted">"El arreglo está vacío. Añade secciones abajo."</span> })}
            </div>
            {move || {
                let todas = cancion.with(|s| s.sections.iter().map(|x| (x.id.clone(), x.name.clone().unwrap_or_default())).collect::<Vec<_>>());
                (!todas.is_empty()).then(|| view! {
                    <div class="row" style="margin-top: 10px; gap: 6px">
                        <span class="muted" style="font-size: 12px">"Repetir/añadir al arreglo:"</span>
                        {todas.into_iter().map(|(id, nombre)| view! {
                            <button class="btn ghost small" on:click=move |_| hist.set(|s| append_to_arrangement(s, &id))>{format!("+ {nombre}")}</button>
                        }).collect_view()}
                    </div>
                })
            }}
        </div>
    }
}

/// Tarjeta de una sección: tipo, nombre, acordes, melodía, batería y letra.
#[component]
fn Tarjeta(ctx: Ctx, id: String, cancion: Memo<Song>, hist: Historial) -> impl IntoView {
    // La sección (si se está quitando, la última conocida hasta que la lista la retire).
    let seccion = Memo::new({
        let id = id.clone();
        move |prev: Option<&Section>| cancion.with(|s| s.sections.iter().find(|x| x.id == id).cloned()).or_else(|| prev.cloned()).expect("sección de la lista")
    });
    let k = Memo::new(move |_| cancion.with(|s| seccion.with(|x| section_key(s, x))));
    let prog = Memo::new(move |_| cancion.with(|s| seccion.with(|x| section_progression(s, x))));
    let compas = Memo::new(move |_| cancion.with(|s| s.time_signature.numerator));
    let pentagrama_ref = NodeRef::<html::Div>::new();
    let archivo_ref = NodeRef::<html::Input>::new();

    let (romanos0, pulsos0) = seccion.with_untracked(|x| {
        let acordes: Vec<_> = x.chords.iter().map(|c| c.chord.clone()).collect();
        (romans_from_progression(&k.get_untracked(), &acordes).join(" "), x.chords.first().map_or(2.0, |c| c.beats))
    });
    let texto_romanos = RwSignal::new(romanos0);
    let pulsos_cada = RwSignal::new(pulsos0);

    let cambiar = move |f: &dyn Fn(Section) -> Section| {
        let nueva = f(seccion.get_untracked());
        hist.set(|s| update_section(s, &nueva));
    };

    // Plantillas compatibles con el modo de la sección.
    let plantillas = Memo::new(move |_| {
        let modo = if k.get().mode == Mode::Major { "major" } else { "minor" };
        PROGRESSION_TEMPLATES.iter().filter(|t| t.mode == "any" || t.mode == modo).cloned().collect::<Vec<_>>()
    });

    let aplicar = move |rs: Vec<String>, pulsos: f64| {
        let kk = k.get_untracked();
        let acordes = progression_from(&kk, &rs).chords;
        cambiar(&|x| set_section_chords(&x, &acordes, pulsos));
        texto_romanos.set(romans_from_progression(&kk, &acordes).join(" "));
    };

    let melodia = Memo::new(move |_| seccion.with(|x| x.melodies.first().cloned()));
    Effect::new(move |_| {
        let m = melodia.get();
        if let Some(el) = pentagrama_ref.get() {
            match m {
                Some(m) => pintar_melodia(&el, &m),
                None => el.set_inner_html(""),
            }
        }
    });

    let generar = move |semilla: f64, contorno: &str| {
        let (kk, bpb, p) = (k.get_untracked(), compas.get_untracked(), prog.get_untracked());
        let pulsos = seccion.with_untracked(section_beats);
        let base = if pulsos != 0.0 { pulsos } else { bpb * 4.0 };
        let compases = redondear(base / bpb).max(1.0);
        let m = generate_melody(&MelodyOptions {
            scale: scale(&kk.tonic, if kk.mode == Mode::Major { "major" } else { "minor" }).expect("escala mayor o menor"),
            progression: if p.chords.is_empty() { None } else { Some(p) },
            bars: Some(compases),
            beats_per_bar: Some(bpb),
            center_octave: None,
            range: None,
            density: Some(0.6),
            stepwise_bias: None,
            contour: Some(contorno.to_string()),
            seed: Some(semilla),
        });
        cambiar(&|x| Section { melodies: vec![m.clone()], ..x });
    };
    let semilla = || (js_sys::Math::random() * 99999.0).floor();

    let importar = move |f: web_sys::File| {
        leptos::task::spawn_local(async move {
            let Ok(bytes) = leer_bytes(&f).await else {
                ctx.error("No se pudo leer el archivo.");
                return;
            };
            let r = async {
                let a = audio_extra().await?;
                js::call(&a, "midiToMelody", &[bytes])
            };
            match r.await {
                Ok(v) => match serde_wasm_bindgen::from_value::<imelody_core::melody::generator::Melody>(js::get(&v, "melody")) {
                    Ok(m) if m.notes.is_empty() => ctx.error("El archivo MIDI no contenía notas."),
                    Ok(m) => {
                        if seccion.try_get_untracked().is_some() {
                            cambiar(&|x| Section { melodies: vec![m.clone()], ..x });
                        }
                    }
                    Err(_) => ctx.error("No se pudo leer el archivo MIDI."),
                },
                Err(e) => ctx.error(mensaje_error(&e, || "No se pudo leer el archivo MIDI.".into())),
            }
        });
    };

    let tocar = move || {
        let (s, x) = (cancion.get_untracked(), seccion.get_untracked());
        leptos::task::spawn_local(async move {
            parar();
            // Una mini-canción con solo esta sección, reusando playSong.
            let mini = Song { arrangement: vec![Some(x.id.clone())], sections: vec![x], ..s };
            if let Err(e) = js::call_async(&player(), "playSong", &[js::to_js(&mini)]).await {
                ctx.error(mensaje_error(&e, || texto_js(&e)));
            }
        });
    };

    // --- Batería ---
    let pasos = Memo::new(move |_| seccion.with(|x| x.drums.as_ref().map(|d| d.steps)).unwrap_or_else(|| compas.get() * STEPS_PER_BEAT));
    let con_bateria = move || seccion.with(|x| x.drums.is_some());
    let probar_bateria = move || {
        if let Some(d) = seccion.with_untracked(|x| x.drums.clone()) {
            let t = cancion.with_untracked(|s| s.tempo);
            let _ = js::call(&player(), "playDrumPattern", &[js::to_js(&d), t.into(), 2.into()]);
        }
    };

    view! {
        <div class="card" style="margin-top: 12px">
            <div class="row">
                <select prop:value=move || seccion.with(|x| x.kind.clone()) on:change=move |e| { let t = event_target_value(&e); cambiar(&|x| Section { kind: t.clone(), ..x }) }
                    style="width: 130px">
                    {TIPOS.iter().map(|&(tipo, etiqueta)| {
                        let elegida = seccion.with_untracked(|x| x.kind == tipo);
                        view! { <option value=tipo selected=elegida>{etiqueta}</option> }
                    }).collect_view()}
                </select>
                <input type="text" prop:value=move || seccion.with(|x| x.name.clone().unwrap_or_default())
                    on:input=move |e| { let n = event_target_value(&e); cambiar(&|x| Section { name: Some(n.clone()), ..x }) }
                    style="flex: 1 1 0%; min-width: 120px" />
                <button class="btn small" on:click=move |_| tocar()>"▶"</button>
                <button class="btn ghost small" title="Duplicar" on:click={
                    let id = id.clone();
                    move |_| hist.set(|s| duplicate_section(s, &id))
                }>"⧉"</button>
                <button class="btn ghost small" title="Eliminar sección" on:click={
                    let id = id.clone();
                    move |_| hist.set(|s| remove_section(s, &id))
                }>"Eliminar"</button>
            </div>

            <div class="row gap" style="margin-top: 12px; align-items: flex-end">
                <div class="field" style="flex: 1 1 0%; min-width: 220px">
                    <label>"Acordes (cifrado romano)"</label>
                    <input type="text" prop:value=move || texto_romanos.get() on:input=move |e| texto_romanos.set(event_target_value(&e))
                        on:keydown=move |e| { if e.key() == "Enter" { aplicar(palabras(&texto_romanos.get_untracked()), pulsos_cada.get_untracked()) } }
                        placeholder="ej.: I V vi IV" />
                </div>
                <div class="field">
                    <label>"Pulsos/acorde"</label>
                    <select prop:value=move || num(pulsos_cada.get()) on:change=move |e| {
                        let b = event_target_value(&e).parse().unwrap_or(f64::NAN);
                        pulsos_cada.set(b);
                        aplicar(palabras(&texto_romanos.get_untracked()), b);
                    }>
                        {[1, 2, 3, 4].into_iter().map(|b| view! { <option value=b.to_string() selected=pulsos0 == b as f64>{b}</option> }).collect_view()}
                    </select>
                </div>
                <button class="btn ghost small" on:click=move |_| aplicar(palabras(&texto_romanos.get_untracked()), pulsos_cada.get_untracked())>"Aplicar"</button>
                <div class="field">
                    <label>"Plantilla"</label>
                    <select prop:value="" on:change=move |e| {
                        let v = event_target_value(&e);
                        if let Some(t) = e.target() {
                            let _ = js_sys::Reflect::set(&t, &"value".into(), &"".into());
                        }
                        if let Some(t) = plantillas.with_untracked(|ts| ts.iter().find(|t| t.id == v).cloned()) {
                            aplicar(t.romans, pulsos_cada.get_untracked());
                        }
                    }>
                        <option value="">"elegir…"</option>
                        {move || plantillas.get().into_iter().map(|t| view! { <option value=t.id>{t.name}</option> }).collect_view()}
                    </select>
                </div>
            </div>

            {move || seccion.with(|x| (!x.chords.is_empty()).then(|| {
                let texto = x.chords.iter().map(|c| chord_symbol(&c.chord)).collect::<Vec<_>>().join("  ·  ");
                view! { <p class="romans" style="margin: 10px 0px 2px">{texto}</p> }
            }))}
            <p class="muted" style="margin: 0px; font-size: 12px">
                {move || {
                    let c = cadencia(detect_cadence(&prog.get()));
                    format!("{} · {} pulsos{}", key_to_string(&k.get()), num(seccion.with(section_beats)), if c.is_empty() { String::new() } else { format!(" · {c}") })
                }}
            </p>

            // Melodía
            <div class="row" style="margin-top: 12px">
                <button class="btn ghost small" on:click=move |_| generar(semilla(), "wave")>
                    {move || if melodia.with(Option::is_some) { "Regenerar melodía" } else { "Generar melodía" }}
                </button>
                <button class="btn ghost small" on:click=move |_| { if let Some(i) = archivo_ref.get() { i.click() } }>"Importar MIDI"</button>
                <input node_ref=archivo_ref type="file" accept=".mid,.midi,audio/midi,audio/x-midi" style="display: none"
                    on:change=move |e| { if let Some(f) = archivo_elegido(&e) { importar(f) } } />
                {move || melodia.with(|m| m.as_ref().map(|m| m.notes.len())).map(|n| view! {
                    <button class="btn ghost small" on:click=move |_| generar(semilla(), "arch")>"Variación"</button>
                    <button class="btn ghost small" on:click=move |_| cambiar(&|x| Section { melodies: vec![], ..x })>"Quitar melodía"</button>
                    <span class="muted" style="font-size: 12px">{format!("{n} notas")}</span>
                })}
            </div>
            <Show when=move || melodia.with(Option::is_some)>
                <div class="notation" node_ref=pentagrama_ref style="margin-top: 10px"></div>
            </Show>

            // Batería
            <div style="margin-top: 14px">
                <div class="row" style=move || format!("margin-bottom: {}px; align-items: center", if con_bateria() { 10 } else { 0 })>
                    <strong style="font-size: 13px">"Batería"</strong>
                    {move || if !con_bateria() {
                        view! {
                            <button class="btn ghost small" on:click=move |_| {
                                let n = compas.get_untracked() * STEPS_PER_BEAT;
                                cambiar(&|x| Section { drums: Some(resize_drum_pattern(&DRUM_PRESETS[0].pattern, n)), ..x });
                            }>"+ Añadir batería"</button>
                        }.into_any()
                    } else {
                        view! {
                            <button class="btn small" on:click=move |_| probar_bateria()>"▶ Probar"</button>
                            <div class="field">
                                <select prop:value="" style="padding: 6px 28px 6px 10px; font-size: 13px" on:change=move |e| {
                                    let v = event_target_value(&e);
                                    if let Some(t) = e.target() {
                                        let _ = js_sys::Reflect::set(&t, &"value".into(), &"".into());
                                    }
                                    if let Some(p) = DRUM_PRESETS.iter().find(|p| p.id == v) {
                                        let n = pasos.get_untracked();
                                        cambiar(&|x| Section { drums: Some(resize_drum_pattern(&p.pattern, n)), ..x });
                                    }
                                }>
                                    <option value="">"patrón…"</option>
                                    {DRUM_PRESETS.iter().map(|p| view! { <option value=p.id.clone()>{p.name.clone()}</option> }).collect_view()}
                                </select>
                            </div>
                            <button class="btn ghost small" on:click=move |_| {
                                let n = pasos.get_untracked();
                                cambiar(&|x| Section { drums: Some(create_drum_pattern(n)), ..x });
                            }>"Vaciar"</button>
                            <button class="btn ghost small" on:click=move |_| cambiar(&|x| Section { drums: None, ..x })>"Quitar"</button>
                            <span class="muted" style="font-size: 12px">"el patrón se repite cada compás"</span>
                        }.into_any()
                    }}
                </div>
                {move || seccion.with(|x| x.drums.clone()).map(|d| {
                    let n = pasos.get();
                    view! {
                        <div class="drum-grid" style=format!("grid-template-columns: minmax(96px, auto) repeat({}, 1fr)", num(n))>
                            {DRUM_VOICES.iter().map(|v| view! {
                                <div class="drum-label">{v.label}</div>
                                {(0..n.max(0.0) as usize).map(|paso| {
                                    let p = paso as f64;
                                    let clase = format!(
                                        "drum-cell{}{}",
                                        if has_drum_hit(&d, v.id, p) { " on" } else { "" },
                                        if p % STEPS_PER_BEAT == 0.0 { " beat" } else { "" }
                                    );
                                    view! {
                                        <button type="button" class=clase title=format!("{} · paso {}", v.label, paso + 1)
                                            on:click=move |_| cambiar(&|x| match &x.drums {
                                                Some(dd) => Section { drums: Some(toggle_drum_hit(dd, v.id, p)), ..x.clone() },
                                                None => x,
                                            })></button>
                                    }
                                }).collect_view()}
                            }).collect_view()}
                        </div>
                    }
                })}
            </div>

            // Letra
            <details style="margin-top: 12px">
                <summary class="muted" style="cursor: pointer; font-size: 13px">"Letra"</summary>
                <textarea prop:value=move || seccion.with(|x| x.lyrics.clone().unwrap_or_default())
                    on:input=move |e| { let l = event_target_value(&e); cambiar(&|x| Section { lyrics: Some(l.clone()), ..x }) }
                    placeholder="Escribe la letra de esta sección…" rows="3"
                    style="width: 100%; margin-top: 8px; background: var(--panel-2); color: var(--text); border: 1px solid var(--border); border-radius: 8px; padding: 8px; font-family: inherit; font-size: 14px; resize: vertical"></textarea>
            </details>
        </div>
    }
}
