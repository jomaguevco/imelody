//! La app: barra de arriba, menú por instrumento y secciones (port de apps/studio/src/App.tsx).
use imelody_core::theory::key::{key, Key, Mode};
use imelody_core::theory::note::parse_note;
use leptos::prelude::*;
use serde_json::{json, Value};
use wasm_bindgen::JsValue;

use crate::isla::{p, Isla};
use crate::js;

/* ---------------- Datos (myInstrument.ts y App.tsx) ---------------- */

pub struct MiInstrumento {
    pub id: &'static str,
    pub label: &'static str,
    pub of: &'static str,
    pub tuning: Option<&'static str>,
    /// Timbre con el que suena la app al elegirlo (SECTION_INSTRUMENT[id].sound).
    pub sound: Option<&'static str>,
}

pub const MIS_INSTRUMENTOS: &[MiInstrumento] = &[
    MiInstrumento { id: "piano", label: "Piano", of: "de piano", tuning: None, sound: Some("piano") },
    MiInstrumento { id: "guitar", label: "Guitarra", of: "de guitarra", tuning: Some("guitar"), sound: Some("guitar-acoustic") },
    MiInstrumento { id: "bass", label: "Bajo", of: "de bajo", tuning: Some("bass"), sound: Some("bass-electric") },
    MiInstrumento { id: "ukulele", label: "Ukelele", of: "de ukelele", tuning: Some("ukulele"), sound: Some("guitar-nylon") },
    MiInstrumento { id: "violin", label: "Violín", of: "de violín", tuning: Some("violin"), sound: Some("violin") },
    MiInstrumento { id: "voice", label: "Voz", of: "para cantar", tuning: None, sound: None },
];

pub fn info(id: &str) -> &'static MiInstrumento {
    MIS_INSTRUMENTOS.iter().find(|i| i.id == id).unwrap_or(&MIS_INSTRUMENTOS[0])
}

const TONICAS: [&str; 12] = ["C", "G", "D", "A", "E", "B", "F#", "Db", "Ab", "Eb", "Bb", "F"];

struct Grupo {
    titulo: String,
    secciones: Vec<(&'static str, String)>,
}

/// El menú se organiza por el instrumento que tocas (tabGroups de App.tsx).
fn grupos(inst: &str) -> Vec<Grupo> {
    let i = info(inst);
    let mut tocar = vec![("works", format!("Obras {}", i.of))];
    if inst == "piano" {
        tocar.push(("midi", "Teclado MIDI".into()));
    }
    if inst != "piano" && inst != "voice" {
        tocar.push(("tuner", "Afinador".into()));
    }
    if inst != "voice" {
        tocar.push(("listen", "Tocar libre".into()));
    }
    let mut biblioteca = vec![
        ("videos", if inst == "voice" { "Vídeos y karaoke".into() } else { "Vídeos".into() }),
        ("sheets", "Partituras".into()),
        ("explore", "Canciones con acordes".into()),
    ];
    if i.tuning.is_some() && inst != "violin" {
        biblioteca.push(("tabs", "Tablaturas".into()));
    }
    biblioteca.push(("downloads", "Descargar".into()));
    vec![
        Grupo { titulo: i.label.into(), secciones: tocar },
        Grupo { titulo: "Biblioteca".into(), secciones: biblioteca },
        Grupo {
            titulo: "Crear".into(),
            secciones: vec![
                ("progressions", "Progresiones".into()),
                ("melody", "Melodías".into()),
                ("score", "Escribir partitura".into()),
                ("song", "Compositor".into()),
            ],
        },
        Grupo {
            titulo: "Aprender".into(),
            secciones: vec![
                ("scales", "Escalas y acordes".into()),
                ("instruments", "Instrumentos".into()),
                ("circle", "Círculo de quintas".into()),
            ],
        },
    ]
}

fn tiene(inst: &str, tab: &str) -> bool {
    grupos(inst).iter().any(|g| g.secciones.iter().any(|(id, _)| *id == tab))
}

/// Secciones que usan la tonalidad de la barra y secciones que tocan a tempo.
const CON_TONO: [&str; 7] = ["listen", "scales", "instruments", "circle", "progressions", "melody", "song"];
const CON_TEMPO: [&str; 7] = ["listen", "tabs", "progressions", "melody", "midi", "score", "song"];

const ZOOM_KEY: &str = "imelody.zoom";
const ZOOMS: [f64; 6] = [0.9, 1.0, 1.1, 1.2, 1.3, 1.45];

fn zoom_por_defecto() -> f64 {
    let ancho = js::window().screen().ok().and_then(|s| s.width().ok()).unwrap_or(0);
    if ancho >= 1800 {
        1.1
    } else {
        1.0
    }
}

fn leer_zoom() -> f64 {
    js::storage_get(ZOOM_KEY).and_then(|v| v.parse::<f64>().ok()).filter(|v| ZOOMS.contains(v)).unwrap_or_else(zoom_por_defecto)
}

fn aplicar_zoom(z: f64) {
    let puente = js::get(&js::window(), "imelodyDesktop");
    if js::get(&puente, "setZoom").is_function() {
        let _ = js::call(&puente, "setZoom", &[z.into()]);
    } else if let Some(el) = js::window().document().and_then(|d| d.document_element()) {
        let _ = js::call(&js::get(&el, "style"), "setProperty", &["zoom".into(), z.to_string().into()]);
    }
}

fn la4() -> JsValue {
    js::to_js(&json!([{ "letter": "A", "accidental": 0, "octave": 4 }]))
}

/* ---------------- App ---------------- */

#[component]
pub fn App() -> impl IntoView {
    let islas = js::islas();
    let player = StoredValue::new_local(js::get(&islas, "player"));

    let (tonica, set_tonica) = signal("C".to_string());
    let (modo, set_modo) = signal(Mode::Major);
    let (tempo, set_tempo) = signal(110.0_f64);
    let mi_inst = RwSignal::new(js::call(&islas, "getMyInstrument", &[]).ok().and_then(|v| v.as_string()).unwrap_or_else(|| "piano".into()));
    let tab = RwSignal::new({
        let inst = mi_inst.get_untracked();
        js::storage_get("imelody.tab").filter(|t| tiene(&inst, t)).unwrap_or_else(|| "works".into())
    });
    let video_req = RwSignal::new(Value::Null);
    let sheet_req = RwSignal::new(Value::Null);
    let explore_req = RwSignal::new(Value::Null);
    let aviso = RwSignal::new(None::<String>);
    let audio = RwSignal::new("idle".to_string());
    let metro = RwSignal::new(false);
    let compas = RwSignal::new(4_u32);
    let pulso = RwSignal::new(-1_i32);
    let arrancada = RwSignal::new(false);
    let zoom = RwSignal::new(leer_zoom());
    let instrumento = RwSignal::new(player.with_value(|p| js::get(p, "instrument").as_string()).unwrap_or_default());
    let volumen = RwSignal::new(js::call(&islas, "getMasterVolume", &[]).ok().and_then(|v| v.as_f64()).unwrap_or(0.8));
    let ultimo_volumen = StoredValue::new(if volumen.get_untracked() > 0.0 { volumen.get_untracked() } else { 0.8 });

    let clave_actual = Memo::new(move |_| {
        let t = parse_note(&tonica.get()).unwrap_or_else(|| parse_note("C").unwrap());
        key(&t, modo.get())
    });
    let ir = move |t: &str| tab.set(t.to_string());

    // Guardar la pestaña; al cambiarla deja de sonar lo de la anterior.
    Effect::new(move |_| {
        let t = tab.get();
        js::storage_set("imelody.tab", &t);
        let _ = js::call(&js::islas(), "stopAllPlayback", &[]);
    });
    Effect::new(move |_| {
        let z = zoom.get();
        aplicar_zoom(z);
        js::storage_set(ZOOM_KEY, &z.to_string());
    });
    // Otro instrumento: la app suena con él, y si su menú no tiene la sección abierta, a sus obras.
    let cambiar_instrumento = move |id: String| {
        instrumento.set(id.clone());
        js::storage_set(&js::get(&js::islas(), "instrumentStorageKey").as_string().unwrap_or_default(), &id);
        leptos::task::spawn_local(async move {
            let p = player.get_value();
            let _ = js::call_async(&p, "setInstrument", &[id.into()]).await;
            let _ = js::call_async(&p, "playPitches", &[la4(), 0.3.into()]).await;
        });
    };
    let elegir_mi_inst = move |id: &'static str| {
        let _ = js::call(&js::islas(), "setMyInstrument", &[id.into()]);
        mi_inst.set(id.to_string());
        if let Some(s) = info(id).sound {
            cambiar_instrumento(s.to_string());
        }
        if !tiene(id, &tab.get_untracked()) {
            tab.set("works".into());
        }
    };
    // El estado del indicador refleja el estado real del audio.
    player.with_value(|p| {
        let _ = js::call(p, "onState", &[js::cb1(move |s| audio.set(s.as_string().unwrap_or_default()))]);
    });
    // El escritorio puede pedir abrir una sección (accesos de la bandeja, Dyli…).
    let puente = js::get(&js::window(), "imelodyDesktop");
    if js::get(&puente, "onGoto").is_function() {
        let _ = js::call(&puente, "onGoto", &[js::cb1(move |t| tab.set(t.as_string().unwrap_or_default()))]);
    }
    // El metrónomo sigue el tempo y el compás mientras suena.
    Effect::new(move |_| {
        let (t, b) = (tempo.get(), compas.get());
        if metro.get() {
            let _ = player.with_value(|p| js::call(p, "updateMetronome", &[t.into(), b.into()]));
        }
    });
    let parar_metro = move || {
        let _ = player.with_value(|p| js::call(p, "stopMetronome", &[]));
        metro.set(false);
        pulso.set(-1);
    };
    let alternar_metro = move |_| {
        if metro.get_untracked() {
            parar_metro();
            return;
        }
        let opciones = js::obj(&[
            ("bpm", tempo.get_untracked().into()),
            ("beatsPerBar", compas.get_untracked().into()),
            (
                "onBeat",
                js::cb2(move |b, acento| {
                    pulso.set(b.as_f64().unwrap_or(-1.0) as i32);
                    let _ = js::call(&js::islas(), "mascotBeat", &[acento]);
                }),
            ),
        ]);
        leptos::task::spawn_local(async move {
            match js::call_async(&player.get_value(), "startMetronome", &[opciones]).await {
                Ok(_) => metro.set(true),
                Err(_) => audio.set("error".into()),
            }
        });
    };
    let activar_audio = move |_| {
        leptos::task::spawn_local(async move {
            let p = player.get_value();
            let ok = js::call_async(&p, "start", &[]).await.is_ok() && js::call_async(&p, "playPitches", &[la4(), 0.2.into()]).await.is_ok();
            if !ok {
                audio.set("error".into());
            }
        });
    };
    let cambiar_volumen = move |v: f64| {
        volumen.set(v);
        let _ = js::call(&js::islas(), "setMasterVolume", &[v.into()]);
        if v > 0.0 {
            ultimo_volumen.set_value(v);
        }
    };
    let paso_zoom = move |dir: i32| {
        zoom.update(|z| {
            let i = ZOOMS.iter().position(|x| x == z).map(|i| i as i32).unwrap_or(1);
            *z = ZOOMS[(i + dir).clamp(0, ZOOMS.len() as i32 - 1) as usize];
        })
    };
    // Ctrl + / Ctrl − / Ctrl 0, como en el navegador.
    let teclas = window_event_listener(leptos::ev::keydown, move |e| {
        if !e.ctrl_key() || e.alt_key() {
            return;
        }
        match e.key().as_str() {
            "+" | "=" => paso_zoom(1),
            "-" => paso_zoom(-1),
            "0" => zoom.set(zoom_por_defecto()),
            _ => return,
        }
        e.prevent_default();
    });
    on_cleanup(move || teclas.remove());
    let al_elegir_clave = move |k: JsValue| {
        if let Ok(k) = serde_wasm_bindgen::from_value::<Key>(k) {
            if let Some(t) = TONICAS.iter().find(|t| parse_note(t).is_some_and(|n| n.letter == k.tonic.letter && n.accidental == k.tonic.accidental)) {
                set_tonica.set(t.to_string());
            }
            set_modo.set(k.mode);
        }
    };
    let error = move |m: JsValue| aviso.set(m.as_string());
    let clave_js = move || js::to_js(&clave_actual.get());
    let num = |n: f64| JsValue::from_f64(n);
    let sig_id = move |r: RwSignal<Value>| r.with_untracked(|v| v.get("n").and_then(Value::as_f64).unwrap_or(0.0)) + 1.0;
    let abrir_partitura = move |id: JsValue, extra: Value| {
        let mut v = json!({ "id": js::to_js_value(&id), "n": sig_id(sheet_req) });
        if let (Some(o), Some(e)) = (v.as_object_mut(), extra.as_object()) {
            o.extend(e.clone());
        }
        sheet_req.set(v);
        tab.set("sheets".into());
    };
    let abrir_explorar = move |id: Value, vuelta: Value| {
        explore_req.set(if id.is_null() { Value::Null } else { json!({ "id": id, "returnTo": vuelta }) });
        tab.set("explore".into());
    };

    view! {
        <div class="app">
            <header class="topbar">
                <div class="brand">
                    <img class="logo" src="./icon.svg" alt="" aria-hidden="true" />
                    <h1>"iMelody"</h1>
                    <Isla nombre="DesktopBuddy" clase="isla-ic" fijas=p(|| js::obj(&[("docked", true.into())])) />
                </div>
                <Show when=move || CON_TONO.contains(&tab.get().as_str())>
                    <div class="tb-group" title="La tonalidad con la que trabajan escalas, progresiones y melodías">
                        <span class="tb-label">"Tono"</span>
                        <select aria-label="Tónica" prop:value=move || tonica.get() on:change=move |e| set_tonica.set(event_target_value(&e))>
                            {TONICAS.iter().map(|t| view! { <option value=*t>{*t}</option> }).collect_view()}
                        </select>
                        <select aria-label="Modo" prop:value=move || { if modo.get() == Mode::Major { "major" } else { "minor" } }
                            on:change=move |e| set_modo.set(if event_target_value(&e) == "minor" { Mode::Minor } else { Mode::Major })>
                            <option value="major">"Mayor"</option>
                            <option value="minor">"Menor"</option>
                        </select>
                    </div>
                </Show>
                <Show when=move || CON_TEMPO.contains(&tab.get().as_str())>
                    <div class="tb-group">
                        <span class="tb-label">"Tempo"</span>
                        <output class="lcd">{move || tempo.get()}<small>"BPM"</small></output>
                        <input class="tb-tempo" type="range" min="50" max="200" aria-label="Tempo" prop:value=move || tempo.get()
                            on:input=move |e| set_tempo.set(event_target_value(&e).parse().unwrap_or(110.0)) />
                        <button class="tb-icon" class:on=move || metro.get() on:click=alternar_metro aria-pressed=move || metro.get().to_string()
                            title=move || { if metro.get() { "Parar el metrónomo" } else { "Metrónomo" } }>
                            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M9.5 2h5l4.2 18.5A1.2 1.2 0 0 1 17.5 22h-11a1.2 1.2 0 0 1-1.2-1.5L9.5 2Zm1.5 2-1.4 6.3 4.9-3.5L14 4h-3Zm-2 9-1.6 7h11.2l-2.2-9.7-7.4 2.7Zm9.9-11.4 1.4 1.4-6 6-1.4-1.4 6-6Z" /></svg>
                        </button>
                        <Show when=move || metro.get()>
                            <div class="beats" aria-hidden="true">
                                {move || (0..compas.get() as i32).map(|i| view! {
                                    <span class="beat" class:accent=i == 0 class:on=move || pulso.get() == i></span>
                                }).collect_view()}
                            </div>
                            <select aria-label="Compás" prop:value=move || compas.get().to_string() on:change=move |e| compas.set(event_target_value(&e).parse().unwrap_or(4))>
                                {[2, 3, 4, 6].map(|b| view! { <option value=b.to_string()>{format!("{b}/4")}</option> }).collect_view()}
                            </select>
                        </Show>
                    </div>
                </Show>
                <div class="spacer"></div>
                <Isla nombre="MidiStatus" clase="isla-ic" fijas=p(|| js::obj(&[("compact", true.into())])) />
                <div class="tb-group" title="Con qué instrumento suena la app">
                    <span class="tb-label">"Sonido"</span>
                    <select aria-label="Instrumento con el que suena" prop:value=move || instrumento.get() on:change=move |e| cambiar_instrumento(event_target_value(&e))>
                        {sonidos().into_iter().map(|(id, label)| view! { <option value=id>{label}</option> }).collect_view()}
                    </select>
                </div>
                <div class="tb-group tb-zoom" title="Tamaño de la interfaz (Ctrl + y Ctrl −)">
                    <button class="tb-icon" on:click=move |_| paso_zoom(-1) disabled=move || zoom.get() <= ZOOMS[0] aria-label="Hacer más pequeño">"A−"</button>
                    <span class="tb-zoom-value">{move || format!("{} %", (zoom.get() * 100.0 + 0.5).floor())}</span>
                    <button class="tb-icon" on:click=move |_| paso_zoom(1) disabled=move || zoom.get() >= ZOOMS[ZOOMS.len() - 1] aria-label="Hacer más grande">"A+"</button>
                </div>
                <div class="tb-group tb-volume" title=move || format!("Volumen general: {} %", (volumen.get() * 100.0 + 0.5).floor())>
                    <button class="tb-icon" on:click=move |_| cambiar_volumen(if volumen.get_untracked() > 0.0 { 0.0 } else { ultimo_volumen.get_value() })
                        aria-label=move || { if volumen.get() > 0.0 { "Silenciar" } else { "Quitar silencio" } }>
                        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                            <path fill="currentColor" d="M4 9h4l5-4v14l-5-4H4z" />
                            <Show when=move || { volumen.get() > 0.0 }><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M16 9.5a3.5 3.5 0 0 1 0 5" /></Show>
                            <Show when=move || { volumen.get() > 0.5 }><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M18.5 7a7 7 0 0 1 0 10" /></Show>
                            <Show when=move || { volumen.get() == 0.0 }><path stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M16 9l5 6m0-6-5 6" /></Show>
                        </svg>
                    </button>
                    <input type="range" min="0" max="1" step="0.01" aria-label="Volumen general" prop:value=move || volumen.get()
                        style=move || format!("--fill: {}%", volumen.get() * 100.0)
                        on:input=move |e| cambiar_volumen(event_target_value(&e).parse().unwrap_or(0.0)) />
                </div>
                <Show when=move || audio.get() != "on">
                    <button class="btn small" on:click=activar_audio title="El navegador necesita un clic para dejar sonar la app">
                        {move || if audio.get() == "error" { "Sonido bloqueado: reintentar" } else { "Activar sonido" }}
                    </button>
                </Show>
            </header>

            <Isla nombre="Splash" clase="isla-ic" fijas=p(move || js::obj(&[("onMountApp", js::cb0(move || arrancada.set(true)))])) />
            <Show when=move || arrancada.get()>
                <div class="workspace">
                    <nav class="tabs" aria-label="Secciones">
                        <div class="inst-pick" role="radiogroup" aria-label="El instrumento que tocas">
                            <span class="tab-group-title">"Yo toco"</span>
                            <div class="inst-pick-row">
                                {MIS_INSTRUMENTOS.iter().map(|i| view! {
                                    <button role="radio" aria-checked=move || (mi_inst.get() == i.id).to_string() class:active=move || mi_inst.get() == i.id
                                        on:click=move |_| elegir_mi_inst(i.id) title=i.label>
                                        <Isla nombre="InstIcon" clase="isla-ic" fijas=p(move || js::obj(&[("id", i.id.into()), ("size", 18.into())])) />
                                    </button>
                                }).collect_view()}
                            </div>
                            <span class="inst-pick-name">{move || info(&mi_inst.get()).label}</span>
                        </div>
                        {move || grupos(&mi_inst.get()).into_iter().map(|g| view! {
                            <div class="tab-group">
                                <div class="tab-group-title">{g.titulo}</div>
                                {g.secciones.into_iter().map(|(id, label)| {
                                    let inst = mi_inst.get_untracked();
                                    view! {
                                        <button class="tab" class:active=move || tab.get() == id aria-current=move || (tab.get() == id).then_some("page") on:click=move |_| ir(id)>
                                            {if id == "works" {
                                                view! { <Isla nombre="InstIcon" clase="isla-ic" fijas=p(move || js::obj(&[("id", inst.clone().into())])) /> }.into_any()
                                            } else {
                                                view! { <Isla nombre="Icon" clase="isla-ic" fijas=p(move || js::obj(&[("name", id.into())])) /> }.into_any()
                                            }}
                                            {label}
                                        </button>
                                    }
                                }).collect_view()}
                            </div>
                        }).collect_view()}
                    </nav>

                    <main class="workspace-main">
                        <Show when=move || audio.get() == "error">
                            <p class="notice-warn" style="margin-top: 0">
                                {move || format!("No se pudo iniciar el audio: {}.", player.with_value(|p| js::get(p, "lastError").as_string()).unwrap_or_else(|| "razón desconocida".into()))}
                                " Prueba a hacer clic de nuevo o revisa los permisos de sonido."
                            </p>
                        </Show>

                        // Se ocultan en vez de desmontarse: la escucha, las conversiones y la reproducción siguen.
                        <div style=move || { if tab.get() == "listen" { "" } else { "display: none" } }>
                            <Isla nombre="ListenPanel"
                                fijas=p(move || js::obj(&[
                                    ("onStopMetronome", js::cb0(parar_metro)),
                                    ("onSelectKey", js::cb1(al_elegir_clave)),
                                    ("onOpenSong", js::cb0(move || ir("song"))),
                                    ("onError", js::cb1(error)),
                                    ("onTempoChange", js::cb1(move |t| set_tempo.set(t.as_f64().unwrap_or(110.0)))),
                                ]))
                                vivas=p(move || js::obj(&[
                                    ("musicKey", clave_js()),
                                    ("tempo", num(tempo.get())),
                                    ("beatsPerBar", num(compas.get() as f64)),
                                    ("active", (tab.get() == "listen").into()),
                                ])) />
                        </div>
                        <div style=move || { if tab.get() == "sheets" { "" } else { "display: none" } }>
                            <Isla nombre="SheetPanel"
                                fijas=p(move || js::obj(&[
                                    ("onOpenProgressions", js::cb0(move || ir("progressions"))),
                                    ("onOpenTabs", js::cb0(move || ir("tabs"))),
                                    ("onReturnExplore", js::cb1(move |id| abrir_explorar(js::to_js_value(&id), Value::Null))),
                                    ("onReturnVideos", js::cb0(move || ir("videos"))),
                                    ("onReturnWorks", js::cb0(move || ir("works"))),
                                ]))
                                vivas=p(move || js::obj(&[
                                    ("requested", js::to_js(&sheet_req.get())),
                                    ("active", (tab.get() == "sheets").into()),
                                ])) />
                        </div>
                        <div style=move || { if tab.get() == "videos" { "" } else { "display: none" } }>
                            <Isla nombre="VideoPanel"
                                fijas=p(move || js::obj(&[
                                    ("onReturnWorks", js::cb0(move || ir("works"))),
                                    ("onShow", js::cb0(move || ir("videos"))),
                                    ("onOpenProgressions", js::cb0(move || ir("progressions"))),
                                    ("onOpenTabs", js::cb0(move || ir("tabs"))),
                                    ("onOpenExplore", js::cb1(move |id| abrir_explorar(js::to_js_value(&id), json!("videos")))),
                                    ("onOpenScore", js::cb1(move |id| abrir_partitura(id, json!({ "returnTo": "videos" })))),
                                ]))
                                vivas=p(move || js::obj(&[
                                    ("active", (tab.get() == "videos").into()),
                                    ("openRequest", js::to_js(&video_req.get())),
                                ])) />
                        </div>
                        {move || {
                            let t = tab.get();
                            seccion(&t, Secciones { tab, clave: clave_actual, mi_inst, tempo, set_tempo, clave_js: Box::new(clave_js), al_elegir_clave: Box::new(al_elegir_clave), error: Box::new(error),
                                abrir_partitura: Box::new(abrir_partitura), abrir_explorar: Box::new(abrir_explorar), video_req, explore_req })
                        }}

                        <Show when=move || aviso.get().is_some()>
                            <p class="notice-warn" style="margin-top: 12px" on:click=move |_| aviso.set(None)>
                                {move || aviso.get().unwrap_or_default()} " " <span class="muted" style="cursor: pointer">"(descartar)"</span>
                            </p>
                        </Show>
                    </main>
                </div>
            </Show>
        </div>
    }
}

/// Timbres del reproductor (INSTRUMENTS de @imelody/audio).
fn sonidos() -> Vec<(String, String)> {
    let lista = js::get(&js::islas(), "instruments");
    js_sys::Array::from(&lista)
        .iter()
        .map(|i| (js::get(&i, "id").as_string().unwrap_or_default(), js::get(&i, "label").as_string().unwrap_or_default()))
        .collect()
}

struct Secciones {
    tab: RwSignal<String>,
    clave: Memo<Key>,
    mi_inst: RwSignal<String>,
    tempo: ReadSignal<f64>,
    set_tempo: WriteSignal<f64>,
    clave_js: Box<dyn Fn() -> JsValue + Send + Sync>,
    al_elegir_clave: Box<dyn Fn(JsValue)>,
    error: Box<dyn Fn(JsValue)>,
    abrir_partitura: Box<dyn Fn(JsValue, Value)>,
    abrir_explorar: Box<dyn Fn(Value, Value)>,
    video_req: RwSignal<Value>,
    explore_req: RwSignal<Value>,
}

/// Las secciones que se montan solo mientras están abiertas.
fn seccion(t: &str, s: Secciones) -> AnyView {
    let _ = s.set_tempo;
    let Secciones { tab, clave: clave_memo, mi_inst, tempo, clave_js, al_elegir_clave, error, abrir_partitura, abrir_explorar, video_req, explore_req, .. } = s;
    let ir = move |t: &'static str| tab.set(t.into());
    let clave_js = std::sync::Arc::new(clave_js);
    let error = std::rc::Rc::new(error);
    let abrir_partitura = std::rc::Rc::new(abrir_partitura);
    let abrir_explorar = std::rc::Rc::new(abrir_explorar);
    let err = move || {
        let e = error.clone();
        js::cb1(move |m| e(m))
    };
    let k = clave_js.clone();
    let clave = move || k();
    match t {
        "works" => {
            let (ap, ) = (abrir_partitura.clone(),);
            view! { <Isla nombre="WorksPanel" fijas=p(move || {
                let ap = ap.clone();
                js::obj(&[
                    ("onOpenScore", js::cb1(move |id| ap(id, json!({ "returnTo": "works" })))),
                    ("onOpenVideo", js::cb1(move |id| {
                        let n = video_req.with_untracked(|v| v.get("n").and_then(Value::as_f64).unwrap_or(0.0)) + 1.0;
                        let pestaña = if mi_inst.get_untracked() == "voice" { "sing" } else { "scores" };
                        video_req.set(json!({ "id": js::to_js_value(&id), "n": n, "tab": pestaña }));
                        tab.set("videos".into());
                    })),
                    ("onGo", js::cb1(move |t| tab.set(t.as_string().unwrap_or_default()))),
                ])
            }) /> }.into_any()
        }
        "explore" => {
            let (ap, ) = (abrir_partitura.clone(),);
            view! { <Isla nombre="ExplorePanel"
                fijas=p(move || {
                    let ap = ap.clone();
                    js::obj(&[
                        ("onOpenProgressions", js::cb0(move || ir("progressions"))),
                        ("onOpenTabs", js::cb0(move || ir("tabs"))),
                        ("onRequestHandled", js::cb0(move || explore_req.set(Value::Null))),
                        ("onReturn", js::cb1(move |to| tab.set(to.as_string().unwrap_or_default()))),
                        ("onOpenScore", js::cb2(move |id, vuelta| {
                            let vuelta = vuelta.as_string().unwrap_or_else(|| format!("score-{}", js::to_js_value(&id).to_string().trim_matches('"')));
                            ap(id, json!({ "returnSongId": vuelta }));
                        })),
                    ])
                })
                vivas=p(move || js::obj(&[("request", js::to_js(&explore_req.get()))])) /> }.into_any()
        }
        "tabs" => view! { <Isla nombre="TabsPanel"
            fijas=p(move || js::obj(&[
                ("active", true.into()),
                ("onReturn", js::cb3(move |to, song, cadena| {
                    let to = to.as_string().unwrap_or_default();
                    if to == "explore" && !song.is_undefined() && !song.is_null() {
                        explore_req.set(json!({ "id": js::to_js_value(&song), "returnTo": js::to_js_value(&cadena) }));
                    }
                    tab.set(to);
                })),
            ]))
            vivas=p(move || js::obj(&[("tempo", tempo.get().into())])) /> }.into_any(),
        "downloads" => {
            let (ap, ae) = (abrir_partitura.clone(), abrir_explorar.clone());
            view! { <Isla nombre="DownloadPanel" fijas=p(move || {
                let (ap, ae) = (ap.clone(), ae.clone());
                js::obj(&[
                    ("onOpenScore", js::cb1(move |id| ap(id, json!({})))),
                    ("onOpenSong", js::cb1(move |id| ae(js::to_js_value(&id), Value::Null))),
                    ("onOpenTabs", js::cb0(move || ir("tabs"))),
                ])
            }) /> }.into_any()
        }
        "tuner" => view! { <Isla nombre="TunerPanel" fijas=p(|| js::obj(&[("active", true.into())])) /> }.into_any(),
        "scales" => view! { <crate::secciones::escalas::Escalas clave=clave_memo /> }.into_any(),
        "instruments" => view! { <Isla nombre="InstrumentPanel" fijas=p(move || js::obj(&[("onError", err())]))
            vivas=p(move || js::obj(&[("musicKey", clave())])) /> }.into_any(),
        "circle" => {
            let sel = std::rc::Rc::new(al_elegir_clave);
            view! { <Isla nombre="CirclePanel" fijas=p(move || { let s = sel.clone(); js::obj(&[("onSelectKey", js::cb1(move |k| s(k)))]) })
                vivas=p(move || js::obj(&[("musicKey", clave())])) /> }.into_any()
        }
        "progressions" => {
            let ae = abrir_explorar.clone();
            view! { <Isla nombre="ProgressionPanel"
                fijas=p(move || { let ae = ae.clone(); js::obj(&[("onPractice", js::cb1(move |id| ae(js::to_js_value(&id), json!("progressions"))))]) })
                vivas=p(move || js::obj(&[("musicKey", clave()), ("tempo", tempo.get().into())])) /> }.into_any()
        }
        "melody" => view! { <Isla nombre="MelodyPanel" vivas=p(move || js::obj(&[("musicKey", clave()), ("tempo", tempo.get().into())])) /> }.into_any(),
        "midi" => view! { <Isla nombre="MidiPanel" fijas=p(move || js::obj(&[("onError", err())]))
            vivas=p(move || js::obj(&[("tempo", tempo.get().into())])) /> }.into_any(),
        "score" => view! { <Isla nombre="ScoreEditorPanel" fijas=p(move || js::obj(&[("onError", err())]))
            vivas=p(move || js::obj(&[("tempo", tempo.get().into())])) /> }.into_any(),
        "song" => view! { <Isla nombre="SongPanel" fijas=p(move || js::obj(&[("onError", err())]))
            vivas=p(move || js::obj(&[("defaultKey", clave())])) /> }.into_any(),
        _ => ().into_any(),
    }
}
