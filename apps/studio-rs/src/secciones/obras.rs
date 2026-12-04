//! «Obras» (port de apps/studio/src/components/WorksPanel.tsx): la portada, organizada por el instrumento que tocas.
//! Las bibliotecas (partituras y vídeos) vienen del puente de escritorio (`window.imelodyDesktop`); para qué
//! instrumento es cada obra se calcula aquí como en scoreTags.ts (misma caché en localStorage: imelody.scoreTags.v1).
use std::cell::RefCell;
use std::collections::HashMap;

use leptos::prelude::*;
use serde_json::{json, Value};
use wasm_bindgen::{JsCast, JsValue};

use crate::app::{info, MIS_INSTRUMENTOS};
use crate::ctx::Ctx;
use crate::js;

fn how(inst: &str) -> &'static str {
    match inst {
        "guitar" => "Se abren en la tablatura que corre con la música, con la partitura y los acordes a un clic.",
        "bass" => "Se abren en la tablatura de bajo que corre con la música.",
        "ukulele" => "Se abren en la tablatura de ukelele (los vídeos, con su arreglo para ukelele).",
        "violin" => "Se abren en la partitura con el cursor; practica nota a nota con el micrófono.",
        "voice" => "Los vídeos se abren en el karaoke; las partituras, con la melodía para cantarla.",
        _ => "Se abren en la cascada de piano, con la partitura a un clic. Practica con tu teclado MIDI o con el micrófono.",
    }
}

/// Iconos de línea de cada instrumento (INSTRUMENT_PATH de myInstrument.ts).
fn inst_path(id: &str) -> &'static str {
    match id {
        "guitar" => "M3.6 16.4a4.6 4.6 0 1 0 9.2 0 4.6 4.6 0 1 0-9.2 0M9 11.9a3 3 0 1 1 4.6 2.6M9.2 15a1.2 1.2 0 1 0 2.4 0 1.2 1.2 0 1 0-2.4 0M13.2 10.8 19.2 4.8M18.4 3.6l2 2",
        "bass" => "M3 18a3.6 3.6 0 1 0 7.2 0 3.6 3.6 0 1 0-7.2 0M7.6 14.6a2.4 2.4 0 1 1 3.5 2M10.4 13.6 21 3M20 2l2 2M7.2 17.8l.01.01",
        "ukulele" => "M5 15.5a4 4 0 1 0 8 0 4 4 0 1 0-8 0M9 14.3a1.2 1.2 0 1 0 0 .01M12 12.5 16.5 8M15.6 6.6l2 2 1.6-1.6-2-2z",
        "violin" => "M12 6.5c-2.6 0-3.6 1.4-3.1 3.3.3 1.3-1.1 1.7-1.1 3.6 0 3.1 2 5.1 4.2 5.1s4.2-2 4.2-5.1c0-1.9-1.4-2.3-1.1-3.6.5-1.9-.5-3.3-3.1-3.3ZM12 6.5V2.5M11 2.5h2M10.6 12.2v2.2M13.4 12.2v2.2M12 18.5v2.5",
        "voice" => "M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3ZM6 11a6 6 0 0 0 12 0M12 17v4M9 21h6",
        _ => "M3 6h18v12H3zM7 6v7M11 6v7M15 6v7M19 6v7M9 13v5M13 13v5M17 13v5M5 13v5",
    }
}

/// `InstIcon` de SheetPanel.tsx.
#[component]
pub fn InstIcon(#[prop(into)] id: Signal<String>, #[prop(default = 16)] size: u32) -> impl IntoView {
    view! {
        <svg class="icon" width=size height=size viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d=move || inst_path(&id.get()) />
        </svg>
    }
}

/// Nombre y compositor a partir de «Compositor - Obra (algo)».
fn split_title(t: &str) -> (String, String) {
    // t.replace(/\s*\([^()]+\)\s*$/, '')
    let mut base = t;
    let s = t.trim_end();
    if let Some(sin) = s.strip_suffix(')') {
        if let Some(i) = sin.rfind(['(', ')']) {
            if sin[i..].starts_with('(') && i + 1 < sin.len() {
                base = sin[..i].trim_end();
            }
        }
    }
    match base.find(" - ") {
        Some(d) if d > 0 => (base[d + 3..].to_string(), base[..d].to_string()),
        _ => (base.to_string(), String::new()),
    }
}

pub(crate) fn texto(v: &Value, campo: &str) -> String {
    v.get(campo).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn regex(patron: &str, flags: &str) -> js_sys::RegExp {
    js_sys::RegExp::new(patron, flags)
}

/// `instrumentsIn`: instrumentos que nombra un texto (las expresiones de MY_INSTRUMENTS, de JS).
pub(crate) fn instruments_in(text: &str) -> Vec<String> {
    let lista = js::get(&js::islas(), "myInstruments");
    let Ok(lista) = lista.dyn_into::<js_sys::Array>() else { return vec![] };
    lista
        .iter()
        .filter(|i| js::get(i, "match").dyn_into::<js_sys::RegExp>().is_ok_and(|r| r.test(text)))
        .filter_map(|i| js::get(&i, "id").as_string())
        .collect()
}

/// `fromXml` de scoreTags.ts: nombres de las partes, dos pentagramas (piano), letra (voz).
pub(crate) fn from_xml(xml: &str) -> Vec<String> {
    let re = regex(r"<part-name[^>]*>([^<]*)<\/part-name>", "g");
    let mut nombres = vec![];
    while let Some(m) = re.exec(xml) {
        nombres.push(m.get(1).as_string().unwrap_or_default());
    }
    let mut found = instruments_in(&nombres.join(" | "));
    let mut añadir = |i: &str| {
        if !found.iter().any(|f| f == i) {
            found.push(i.to_string());
        }
    };
    if regex(r"<staves>\s*2\s*<\/staves>", "").test(xml) {
        añadir("piano");
    }
    if regex(r"<lyric[\s>]", "").test(xml) {
        añadir("voice");
    }
    found
}

/// `videoInstruments`: instrumentos que suenan de verdad en un vídeo.
pub(crate) fn video_instruments(title: &str, p: Option<&Value>) -> Vec<String> {
    let mut out: Vec<String> = instruments_in(title).into_iter().filter(|i| i != "voice").collect();
    let mut add = |i: &str| {
        if !out.iter().any(|o| o == i) {
            out.push(i.to_string());
        }
    };
    if regex("ukul|우쿨렐레|ウクレレ", "i").test(title) {
        add("ukulele");
    }
    if regex("viol[ií]n|バイオリン|ヴァイオリン|바이올린", "i").test(title) {
        add("violin");
    }
    if regex("piano|ピアノ|피아노", "i").test(title) {
        add("piano");
    }
    if let Some(p) = p.filter(|p| p.is_object()) {
        let n = |c: &str| p.get(c).and_then(Value::as_f64).unwrap_or(0.0);
        // Umbrales: menos notas que esto suele ser ruido de la transcripción, no el instrumento.
        if n("piano") >= 300.0 {
            add("piano");
        }
        if n("guitar") >= 300.0 {
            add("guitar");
        }
        if n("bass") >= 200.0 {
            add("bass");
        }
        if n("vocals") >= 150.0 {
            add("voice");
        }
        if n("violinSeconds") >= 15.0 {
            add("violin");
        }
        if p.get("ukulele").and_then(Value::as_bool).unwrap_or(false) {
            add("ukulele");
        }
    }
    out
}

const TAGS_KEY: &str = "imelody.scoreTags.v1";

thread_local! {
    /// Etiquetas de las partituras (lo que se leyó dentro), guardadas en TAGS_KEY.
    static TAGS: RefCell<Option<HashMap<String, Vec<String>>>> = const { RefCell::new(None) };
    /// Lo que suena en cada vídeo (`null`: no se pudo saber).
    pub(crate) static PLAYS: RefCell<HashMap<String, Value>> = RefCell::new(HashMap::new());
}

pub(crate) fn con_tags<R>(f: impl FnOnce(&mut HashMap<String, Vec<String>>) -> R) -> R {
    TAGS.with(|t| {
        let mut t = t.borrow_mut();
        let mapa = t.get_or_insert_with(|| js::storage_get(TAGS_KEY).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default());
        f(mapa)
    })
}

pub(crate) fn guardar_tags() {
    con_tags(|t| js::storage_set(TAGS_KEY, &serde_json::to_string(t).unwrap_or_else(|_| "{}".into())));
}

pub(crate) fn tags_of(m: &Value) -> Vec<String> {
    let mut out = instruments_in(&format!("{} {}", texto(m, "title"), texto(m, "source")));
    for i in con_tags(|t| t.get(&texto(m, "id")).cloned().unwrap_or_default()) {
        if !out.contains(&i) {
            out.push(i);
        }
    }
    out
}

pub(crate) fn locale_cmp(a: &str, b: &str, locale: Option<&str>) -> std::cmp::Ordering {
    let locales = js_sys::Array::new();
    if let Some(l) = locale {
        locales.push(&l.into());
    }
    js_sys::JsString::from(a).locale_compare(b, &locales, &js_sys::Object::new()).cmp(&0)
}

/// Lista que se mantiene al día con `onChanged` (como los useEffect de WorksPanel).
fn suscribir(puente: &JsValue, lista: RwSignal<Vec<Value>>) {
    if puente.is_undefined() || puente.is_null() {
        return;
    }
    let p = puente.clone();
    leptos::task::spawn_local(async move {
        if let Ok(v) = js::call_async(&p, "list", &[]).await {
            if let Value::Array(a) = js::to_js_value(&v) {
                lista.try_set(a);
            }
        }
    });
    if js::get(puente, "onChanged").is_function() {
        let quitar = js::call(
            puente,
            "onChanged",
            &[js::cb1(move |meta| {
                let meta = js::to_js_value(&meta);
                let id = texto(&meta, "id");
                lista.try_update(|l| {
                    l.retain(|m| texto(m, "id") != id);
                    if !meta.get("deleted").and_then(Value::as_bool).unwrap_or(false) {
                        l.push(meta);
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
}

const LIMIT: usize = 12;

#[component]
pub fn Obras(ctx: Ctx) -> impl IntoView {
    let inst = ctx.mi_inst;
    let desktop = js::get(&js::window(), "imelodyDesktop");
    let scores = js::get(&desktop, "scores");
    let media = js::get(&desktop, "media");
    let library = RwSignal::new(Vec::<Value>::new());
    let videos = RwSignal::new(Vec::<Value>::new());
    let q = RwSignal::new(String::new());
    let show_all = RwSignal::new(false);
    // Sube cada vez que llegan etiquetas o lo que suena en los vídeos (se calculan en segundo plano).
    let version = RwSignal::new(0_u32);
    let vivo = StoredValue::new(0_u32);

    suscribir(&scores, library);
    suscribir(&media, videos);

    let scores_js = StoredValue::new_local(scores);
    let media_js = StoredValue::new_local(media);

    // useScoreTags: las de dentro de cada partitura, de 4 en 4.
    Effect::new(move |_| {
        let lib = library.get();
        let bridge = scores_js.get_value();
        if bridge.is_undefined() || bridge.is_null() {
            return;
        }
        let todo: Vec<String> = lib
            .iter()
            .filter(|m| texto(m, "status") == "ready" && !con_tags(|t| t.contains_key(&texto(m, "id"))))
            .map(|m| texto(m, "id"))
            .collect();
        if todo.is_empty() {
            return;
        }
        let turno = vivo.get_value() + 1;
        vivo.set_value(turno);
        leptos::task::spawn_local(async move {
            for grupo in todo.chunks(4) {
                if vivo.try_get_value() != Some(turno) {
                    return;
                }
                for id in grupo {
                    let tags = match js::call_async(&bridge, "read", &[id.as_str().into()]).await {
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

    let ready_videos = Memo::new(move |_| videos.get().into_iter().filter(|v| texto(v, "status") == "ready").collect::<Vec<_>>());
    // useVideoPlays: lo que suena en cada vídeo listo, de 6 en 6.
    Effect::new(move |_| {
        let ids: Vec<String> = ready_videos.get().iter().map(|v| texto(v, "id")).collect();
        let m = media_js.get_value();
        if !js::get(&m, "plays").is_function() {
            return;
        }
        let todo: Vec<String> = ids.into_iter().filter(|id| !PLAYS.with(|p| p.borrow().contains_key(id))).collect();
        if todo.is_empty() {
            return;
        }
        leptos::task::spawn_local(async move {
            for grupo in todo.chunks(6) {
                for id in grupo {
                    let r = js::call_async(&m, "plays", &[id.as_str().into()]).await.map(|v| js::to_js_value(&v)).unwrap_or(Value::Null);
                    PLAYS.with(|p| p.borrow_mut().insert(id.clone(), r));
                }
                if version.try_update(|v| *v += 1).is_none() {
                    return;
                }
            }
        });
    });

    let coincide = move |t: &str| {
        let q = q.get();
        q.is_empty() || t.to_lowercase().contains(&q.to_lowercase())
    };
    let checking = Memo::new(move |_| {
        version.track();
        ready_videos.get().iter().filter(|v| PLAYS.with(|p| !p.borrow().contains_key(&texto(v, "id")))).count()
    });
    let my_scores = Memo::new(move |_| {
        version.track();
        let i = inst.get();
        let mut l: Vec<Value> = library
            .get()
            .into_iter()
            .filter(|m| texto(m, "status") == "ready" && tags_of(m).contains(&i) && coincide(&texto(m, "title")))
            .collect();
        l.sort_by(|a, b| locale_cmp(&texto(a, "title"), &texto(b, "title"), Some("es")));
        l
    });
    let my_videos = Memo::new(move |_| {
        checking.track();
        let i = inst.get();
        let mut l: Vec<Value> = ready_videos
            .get()
            .into_iter()
            .filter(|v| {
                let t = texto(v, "title");
                coincide(&t) && PLAYS.with(|p| video_instruments(&t, p.borrow().get(&texto(v, "id")))).contains(&i)
            })
            .collect();
        l.sort_by(|a, b| locale_cmp(&texto(b, "added"), &texto(a, "added"), None));
        l
    });
    let pending = Memo::new(move |_| {
        library.get().iter().filter(|m| matches!(texto(m, "status").as_str(), "pending" | "converting")).count()
            + videos.get().iter().filter(|v| matches!(texto(v, "status").as_str(), "pending" | "working")).count()
    });

    // Elegir instrumento aquí es lo mismo que en «Yo toco» de la barra (cambia también el sonido y el menú).
    let elegir = move |id: &'static str| {
        let boton = js::window()
            .document()
            .and_then(|d| d.query_selector(&format!(".inst-pick-row button[title=\"{}\"]", info(id).label)).ok().flatten())
            .and_then(|b| b.dyn_into::<web_sys::HtmlElement>().ok());
        match boton {
            Some(b) => b.click(),
            None => {
                let _ = js::call(&js::islas(), "setMyInstrument", &[id.into()]);
                inst.set(id.to_string());
            }
        }
    };
    let of = move || info(&inst.get()).of;
    let label_min = move || info(&inst.get()).label.to_lowercase();

    view! {
        <div class="panel works">
            <div class="works-hero">
                <div class="works-hero-icon"><InstIcon id=Signal::derive(move || inst.get()) size=34 /></div>
                <div>
                    <span class="works-eyebrow">"Tu instrumento"</span>
                    <h2>{move || format!("Obras {}", of())}</h2>
                    <p class="hint" style="margin: 0">{move || how(&inst.get())}</p>
                </div>
                <div class="spacer"></div>
                <div class="works-switch" role="radiogroup" aria-label="Tu instrumento">
                    {MIS_INSTRUMENTOS.iter().map(|i| view! {
                        <button role="radio" aria-checked=move || (inst.get() == i.id).to_string() class:active=move || inst.get() == i.id
                            on:click=move |_| elegir(i.id) title=i.label>
                            <InstIcon id=Signal::derive(move || i.id.to_string()) size=20 />
                            <span>{i.label}</span>
                        </button>
                    }).collect_view()}
                </div>
            </div>

            <div class="lib-filters">
                <input type="text" placeholder="Buscar en tus obras…" prop:value=move || q.get() on:input=move |e| q.set(event_target_value(&e)) style="width: 280px" />
                {move || {
                    let n = pending.get();
                    (n > 0).then(|| {
                        let s = if n > 1 { "s" } else { "" };
                        view! { <span class="muted" style="font-size: 13px">{format!("Preparando {n} obra{s} nueva{s}…")}</span> }
                    })
                }}
                <div class="spacer"></div>
                <button class="btn ghost small" on:click=move |_| ctx.ir("videos")>"＋ Añadir vídeo"</button>
                <button class="btn ghost small" on:click=move |_| ctx.ir("sheets")>"＋ Añadir partitura"</button>
            </div>

            <section class="works-section">
                <div class="works-section-head">
                    <h3>{move || format!("Partituras {}", of())}</h3>
                    <span class="muted">{move || my_scores.get().len()}</span>
                    <div class="spacer"></div>
                    <button class="btn ghost small" on:click=move |_| ctx.ir("sheets")>"Todas las partituras →"</button>
                </div>
                {move || {
                    let todas = my_scores.get();
                    let lista: Vec<Value> = if show_all.get() { todas } else { todas.into_iter().take(LIMIT).collect() };
                    if lista.is_empty() {
                        let m = if q.get().is_empty() { format!("Aún no hay partituras {}. Añade un PDF o MusicXML.", of()) } else { "Ninguna coincide.".into() };
                        view! { <p class="muted">{m}</p> }.into_any()
                    } else {
                        view! {
                            <div class="lib-grid">
                                {lista.into_iter().map(|m| {
                                    let (titulo, id) = (texto(&m, "title"), m.get("id").cloned().unwrap_or(Value::Null));
                                    let (name, composer) = split_title(&titulo);
                                    view! {
                                        <button class="lib-card lib-card-main works-card" on:click=move |_| ctx.abrir_partitura(id.clone(), json!({ "returnTo": "works" })) title=titulo>
                                            <span class="works-kind">"Partitura"</span>
                                            <strong>{name}</strong>
                                            <span class="muted">{if composer.is_empty() { " ".to_string() } else { composer }}</span>
                                        </button>
                                    }
                                }).collect_view()}
                            </div>
                        }.into_any()
                    }
                }}
                {move || {
                    let n = my_scores.get().len();
                    (n > LIMIT).then(|| view! {
                        <button class="btn ghost small" style="margin-top: 10px" on:click=move |_| show_all.update(|v| *v = !*v)>
                            {move || if show_all.get() { "Ver menos".to_string() } else { format!("Ver las {n}") }}
                        </button>
                    })
                }}
            </section>

            <section class="works-section">
                <div class="works-section-head">
                    <h3>"De tus vídeos"</h3>
                    <span class="muted">{move || my_videos.get().len()}</span>
                    <div class="spacer"></div>
                    <button class="btn ghost small" on:click=move |_| ctx.ir("videos")>"Mis vídeos →"</button>
                </div>
                {move || {
                    let lista = my_videos.get();
                    if lista.is_empty() {
                        let m = if checking.get() > 0 {
                            "Mirando qué suena en cada vídeo…".to_string()
                        } else {
                            format!("Ninguno de tus vídeos tiene {}. Añade uno (o un enlace de YouTube) donde suene.", label_min())
                        };
                        view! { <p class="muted">{m}</p> }.into_any()
                    } else {
                        let tipo = if inst.get() == "voice" { "Karaoke".to_string() } else { format!("Suena {}", label_min()) };
                        view! {
                            <div class="lib-grid">
                                {lista.into_iter().take(12).map(|v| {
                                    let (titulo, id) = (texto(&v, "title"), v.get("id").cloned().unwrap_or(Value::Null));
                                    view! {
                                        <button class="lib-card lib-card-main works-card video" on:click=move |_| ctx.abrir_video(id.clone()) title=titulo.clone()>
                                            <span class="works-kind">{tipo.clone()}</span>
                                            <strong>{titulo.clone()}</strong>
                                        </button>
                                    }
                                }).collect_view()}
                            </div>
                        }.into_any()
                    }
                }}
            </section>

            <section class="works-section works-more">
                <button class="works-link" on:click=move |_| ctx.ir("explore")>
                    <strong>"Canciones con acordes"</strong>
                    <span class="muted">{move || {
                        let i = inst.get();
                        let extra = if i == "piano" { "y el acompañamiento de piano" } else if i == "voice" { "para acompañarte" } else { "y el rasgueo" };
                        format!("El cancionero: rock, pop, anime… con sus acordes {extra}.")
                    }}</span>
                </button>
                {move || {
                    let i = inst.get();
                    (info(&i).tuning.is_some() && i != "violin").then(|| view! {
                        <button class="works-link" on:click=move |_| ctx.ir("tabs")>
                            <strong>"Tablaturas guardadas"</strong>
                            <span class="muted">"Las que editaste o guardaste desde una partitura o un vídeo."</span>
                        </button>
                    })
                }}
            </section>
        </div>
    }
}
