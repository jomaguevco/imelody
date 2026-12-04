//! «Descargar» (port de apps/studio/src/components/DownloadPanel.tsx): partituras, tablaturas y letras con acordes, y
//! guardarlas en la biblioteca de siempre: las partituras en «Partituras» (se convierten solas), las tablaturas en «Mis
//! tablaturas» y las letras con acordes en «Canciones con acordes».
//!
//! Buscar, descargar, abrir archivos y guardar en disco van por el puente de escritorio
//! (`window.imelodyDesktop.downloads`); leer tablaturas y cifrados, transportar y exportar, imelody-core.
pub mod cifrado;

use std::collections::HashMap;
use std::future::Future;

use imelody_core::score::musicxml::{js_num_str, js_round};
use imelody_core::songs::chord_sheet::{
    chord_sheet_chord_count, chord_sheet_sections, chord_sheet_to_chord_pro, chord_sheet_to_text, parse_chord_sheet, ChordSheet, ChordSheetChord,
    ChordSheetLine, ChordSheetSection,
};
use imelody_core::songs::structure::transpose_symbol;
use imelody_core::tab::tab::{parse_tab_text, tuning_by_id, TabColumn, TabEvent, TabPosition, TUNINGS};
use leptos::prelude::*;
use serde::Deserialize;
use serde_json::{json, Value};
use wasm_bindgen::{JsCast, JsValue};

use crate::ctx::Ctx;
use crate::js;
use crate::secciones::tablaturas::{add_saved_tab, TabNueva};
use cifrado::chord_sheet_view;

const KINDS: [(&str, &str, &str); 3] = [
    ("scores", "Partituras", "PDF, MusicXML o MIDI de obras libres"),
    ("tabs", "Tablaturas", "Guitar Pro o texto"),
    ("sheets", "Letras con acordes", "ChordPro o cifrado en texto"),
];

fn sites(kind: &str) -> &'static [(&'static str, &'static str)] {
    match kind {
        "scores" => &[("imslp", "IMSLP"), ("musescore", "MuseScore"), ("cpdl", "CPDL (coro)")],
        "tabs" => &[("songsterr", "Songsterr"), ("ultimateguitar", "Ultimate Guitar")],
        _ => &[("lacuerda", "LaCuerda"), ("cifraclub", "Cifra Club"), ("ultimateguitar", "Ultimate Guitar")],
    }
}

fn format_label(f: &str) -> (&str, &'static str) {
    match f {
        "midi" => ("MIDI", "Notas y ritmo exactos de la partitura (recomendado para tocar)"),
        "pdf" => ("PDF", "La partitura impresa; se lee con Audiveris (puede tener errores)"),
        "musicxml" => ("MusicXML", "Partitura exacta"),
        otro => (otro, ""),
    }
}

fn re(patron: &str, flags: &str) -> js_sys::RegExp {
    js_sys::RegExp::new(patron, flags)
}

fn reemplazar(t: &str, patron: &str, flags: &str, por: &str) -> String {
    js_sys::JsString::from(t).replace_by_pattern(&re(patron, flags), por).into()
}

/// `errText`: el mensaje sin el prefijo de Electron.
fn err_text(e: &JsValue) -> String {
    if e.is_instance_of::<js_sys::Error>() {
        let m = js::get(e, "message").as_string().unwrap_or_default();
        return reemplazar(&m, r"^Error invoking remote method '[^']+': (Error: )?", "", "");
    }
    match e.as_string() {
        Some(s) => s,
        // String(e)
        None => js::get(&js_sys::global(), "String")
            .dyn_into::<js_sys::Function>()
            .ok()
            .and_then(|f| f.call1(&JsValue::NULL, e).ok())
            .and_then(|v| v.as_string())
            .unwrap_or_default(),
    }
}

/* ---------------- Tablaturas: de Guitar Pro o de texto a «Mis tablaturas» ---------------- */

/// Una pista de un archivo de Guitar Pro: cada nota con su cuerda (0 = la más grave) y traste.
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(default)]
struct GpTrack {
    name: String,
    tuning: Vec<f64>,
    capo: f64,
    beats: f64,
    /// [inicio (negras), duración, cuerda, traste].
    notes: Vec<[f64; 4]>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(default)]
struct Gp {
    title: String,
    artist: String,
    tempo: f64,
    tracks: Vec<GpTrack>,
}

/// Una pista de Guitar Pro como tablatura: con sus trastes exactos si su afinación es una de las conocidas.
fn gp_track_to_tab(track: &GpTrack, title: &str, tempo: f64) -> TabNueva {
    let n = track.tuning.len();
    let exact = TUNINGS.iter().find(|t| t.strings.len() == n && t.strings.iter().zip(&track.tuning).all(|(a, b)| a == b));
    let bass_like = track.tuning.first().copied().unwrap_or(40.0) < 36.0;
    let tuning = exact
        .or_else(|| TUNINGS.iter().find(|t| t.strings.len() == n && if bass_like { t.instrument == "bass" } else { t.instrument != "bass" }))
        .unwrap_or(&TUNINGS[0]);
    // Map de JS: inicio → notas, en orden de llegada; luego por inicio.
    let mut by_start: Vec<(f64, Vec<[f64; 4]>)> = vec![];
    for note in &track.notes {
        match by_start.iter_mut().find(|(s, _)| *s == note[0]) {
            Some((_, v)) => v.push(*note),
            None => by_start.push((note[0], vec![*note])),
        }
    }
    by_start.sort_by(|a, b| (a.0 - b.0).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal));
    let columns: Vec<TabColumn> = by_start
        .into_iter()
        .map(|(start, notes)| {
            let positions: Vec<TabPosition> = notes
                .iter()
                .map(|x| TabPosition { string: x[2], fret: x[3], midi: track.tuning.get(x[2] as usize).copied().unwrap_or(f64::NAN) + x[3] })
                .collect();
            let duration = notes.iter().map(|x| x[1]).fold(f64::NEG_INFINITY, |a, b| if a.is_nan() || b.is_nan() { f64::NAN } else { a.max(b) });
            TabColumn {
                event: TabEvent { start, duration, midis: positions.iter().map(|p| p.midi + track.capo).collect(), hint: None, exact: None },
                positions,
                missing: vec![],
            }
        })
        .collect();
    let tempo = js_round(tempo);
    TabNueva {
        title: title.to_string(),
        events: columns.iter().map(|c| TabEvent { start: c.event.start, duration: c.event.duration, midis: c.event.midis.clone(), hint: None, exact: None }).collect(),
        beats: if track.beats == 0.0 || track.beats.is_nan() { 4.0 } else { track.beats },
        tempo: if tempo == 0.0 || tempo.is_nan() { 90.0 } else { tempo },
        tuning_id: tuning.id.clone(),
        capo: track.capo,
        // Los trastes de Guitar Pro tal cual (solo si la afinación coincide: si no, se digita sola).
        fixed: exact.map(|_| columns),
    }
}

fn text_to_tab(text: &str, title: &str) -> Result<TabNueva, String> {
    let parsed = parse_tab_text(text, None)?;
    Ok(TabNueva {
        title: title.to_string(),
        events: parsed.columns.iter().map(|c| TabEvent { start: c.event.start, duration: c.event.duration, midis: c.event.midis.clone(), hint: None, exact: None }).collect(),
        beats: 4.0,
        tempo: 80.0,
        tuning_id: parsed.tuning.id.clone(),
        capo: 0.0,
        fixed: Some(parsed.columns),
    })
}

/// ¿El texto es más tablatura que cifrado? (las webs de cifrados meten a veces un riff en TAB).
fn looks_like_tab(text: &str) -> bool {
    let Ok(p) = parse_tab_text(text, None) else { return false };
    let tab = p.measures;
    let chords = chord_sheet_chord_count(&parse_chord_sheet(text)) as f64;
    tab >= 2.0 && chords < tab * 2.0
}

fn clean_title(t: &str) -> String {
    let t = reemplazar(t, r"\s*[|·–—-]\s*(?:acordes|chords|tabs?|tablatura|cifra|letra|lyrics).*$", "i", "");
    reemplazar(&t, r"\s+", "g", " ").trim().to_string()
}

/// `title.split(/\s+[-–—]\s+/)`.
fn partes_titulo(t: &str) -> Vec<String> {
    js_sys::JsString::from(t).split_by_pattern(&re(r"\s+[-–—]\s+", "")).iter().filter_map(|p| p.as_string()).collect()
}

/* ---------------- Canciones con acordes (userSongs.ts) ---------------- */

const USER_SONGS_KEY: &str = "imelody.songbook.user";

fn base36(x: f64) -> String {
    js_sys::Number::from(x).to_string_with_radix(36).map(String::from).unwrap_or_default()
}

/// `songFromSheet` + `upsertUserSong`: la canción va la primera de «Canciones con acordes». Devuelve su id.
fn guardar_cancion(sheet: &ChordSheet, title: &str, artist: &str, from: Option<&str>) -> String {
    let sections = chord_sheet_sections(sheet);
    let azar: String = base36(js_sys::Math::random()).chars().skip(2).take(4).collect();
    let id = format!("mia-{}-{}", base36(js_sys::Date::now()), azar);
    let key = sheet
        .key
        .clone()
        .or_else(|| sections.first().and_then(|s| s.bars.first()).map(|b| b.split(char::is_whitespace).next().unwrap_or("").to_string()))
        .unwrap_or_else(|| "C".into());
    let title = title.trim();
    let artist = artist.trim();
    let mut pares: Vec<(&str, JsValue)> = vec![
        ("id", id.clone().into()),
        ("title", if title.is_empty() { "Canción" } else { title }.into()),
        ("artist", if artist.is_empty() { "Desconocido" } else { artist }.into()),
        ("genre", "Descargadas".into()),
        ("key", key.into()),
        ("tempo", sheet.tempo.unwrap_or(90.0).into()),
        ("beats", 4.into()),
        ("difficulty", 2.into()),
    ];
    if let Some(c) = sheet.capo {
        pares.push(("capo", c.into()));
    }
    pares.extend([
        ("strum", "A · A R · R A R".into()),
        ("sections", if sections.is_empty() { js::to_js(&json!([{ "name": "Canción", "bars": ["C"] }])) } else { js::to_js(&sections) }),
        ("goodFor", js::to_js(&["guitar", "piano", "ukulele", "bass", "charango"])),
        ("publicDomain", false.into()),
        ("tip", "Letra con acordes descargada: en un cifrado cada acorde ocupa un compás; ajusta el ritmo con «Editar» si hace falta.".into()),
        ("origin", "user".into()),
        ("sheet", js::to_js(sheet)),
    ]);
    if let Some(f) = from {
        pares.push(("downloadedFrom", f.into()));
    }
    pares.push(("created", String::from(js_sys::Date::new_0().to_iso_string()).into()));
    let song = js::obj(&pares);

    // loadUserSongs (solo las válidas), sin la misma, y la nueva delante.
    let lista = js_sys::Array::new();
    lista.push(&song);
    if let Some(raw) = js::storage_get(USER_SONGS_KEY) {
        if let Ok(v) = js_sys::JSON::parse(&raw) {
            if let Ok(arr) = v.dyn_into::<js_sys::Array>() {
                for s in arr.iter() {
                    let sid = js::get(&s, "id");
                    let valida = s.is_truthy() && sid.is_truthy() && js_sys::Array::is_array(&js::get(&s, "sections"));
                    if valida && sid.as_string().as_deref() != Some(id.as_str()) {
                        lista.push(&s);
                    }
                }
            }
        }
    }
    if let Some(txt) = js_sys::JSON::stringify(&lista).ok().and_then(|s| s.as_string()) {
        js::storage_set(USER_SONGS_KEY, &txt);
    }
    // Aviso a las pestañas abiertas de que el cancionero propio cambió.
    if let Ok(ev) = web_sys::Event::new("imelody-user-songs") {
        let _ = js::window().dispatch_event(&ev);
    }
    id
}

/* ---------------- Resultados de partituras ---------------- */

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(default)]
struct Formato {
    format: String,
    url: Option<String>,
}

/// Una obra encontrada en Mutopia o en el corpus de music21 (`ScoreResult`); `raw` se devuelve tal cual al descargar.
#[derive(Clone, Debug, PartialEq)]
struct Resultado {
    raw: Value,
    source: String,
    title: String,
    composer: String,
    opus: Option<String>,
    instrument: Option<String>,
    style: Option<String>,
    license: Option<String>,
    page: Option<String>,
    path: Option<String>,
    number: Option<String>,
    formats: Vec<Formato>,
}

fn texto_de(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(Value::as_str).map(str::to_string)
}

impl Resultado {
    fn de(raw: Value) -> Resultado {
        let formats = raw.get("formats").and_then(|f| serde_json::from_value(f.clone()).ok()).unwrap_or_default();
        Resultado {
            source: texto_de(&raw, "source").unwrap_or_default(),
            title: texto_de(&raw, "title").unwrap_or_default(),
            composer: texto_de(&raw, "composer").unwrap_or_default(),
            opus: texto_de(&raw, "opus"),
            instrument: texto_de(&raw, "instrument"),
            style: texto_de(&raw, "style"),
            license: texto_de(&raw, "license"),
            page: texto_de(&raw, "page"),
            path: texto_de(&raw, "path"),
            number: texto_de(&raw, "number"),
            formats,
            raw,
        }
    }
    /// `${r.source}|${r.page ?? r.path}|${r.number ?? ''}`.
    fn base(&self) -> String {
        format!("{}|{}|{}", self.source, self.page.clone().or_else(|| self.path.clone()).unwrap_or_else(|| "undefined".into()), self.number.clone().unwrap_or_default())
    }
    fn key_of(&self, format: &str) -> String {
        format!("{}|{format}", self.base())
    }
}

#[derive(Clone, Debug, PartialEq)]
enum Accion {
    AbrirPartitura(String),
    AbrirCancion(String),
    IrATablaturas,
}

#[derive(Clone, Debug, PartialEq)]
struct Aviso {
    text: String,
    action: Option<(String, Accion)>,
}

fn aviso(text: impl Into<String>) -> Aviso {
    Aviso { text: text.into(), action: None }
}

#[derive(Clone, Debug, PartialEq)]
struct Enlace {
    url: String,
    label: String,
    ext: String,
}

fn transponer(semis: f64) -> impl Fn(&str) -> String {
    move |s: &str| transpose_symbol(s, semis)
}

/// La letra en el tono elegido (`shifted` de saveSheet).
fn en_tono(sheet: &ChordSheet, semis: f64) -> ChordSheet {
    if semis == 0.0 {
        return sheet.clone();
    }
    let f = transponer(semis);
    ChordSheet {
        key: sheet.key.as_deref().map(|k| if k.is_empty() { k.to_string() } else { f(k) }),
        sections: sheet
            .sections
            .iter()
            .map(|sec| ChordSheetSection {
                name: sec.name.clone(),
                lines: sec
                    .lines
                    .iter()
                    .map(|l| ChordSheetLine { chords: l.chords.iter().map(|c| ChordSheetChord { at: c.at, symbol: f(&c.symbol) }).collect(), lyric: l.lyric.clone() })
                    .collect(),
            })
            .collect(),
        ..sheet.clone()
    }
}

fn puente() -> Option<JsValue> {
    let d = js::get(&js::get(&js::window().into(), "imelodyDesktop"), "downloads");
    (!d.is_undefined() && !d.is_null()).then_some(d)
}

#[component]
pub fn Descargas(ctx: Ctx) -> impl IntoView {
    let Some(dl) = puente() else {
        return view! {
            <div class="panel">
                <h2>"Descargar"</h2>
                <p class="hint">"Las descargas funcionan en la app de escritorio de iMelody."</p>
            </div>
        }
        .into_any();
    };
    let dl = StoredValue::new_local(dl);
    let llamar = move |metodo: &'static str, args: Vec<JsValue>| {
        let d = dl.get_value();
        async move { js::call_async(&d, metodo, &args).await }
    };

    let kind = RwSignal::new("scores");
    let busy = RwSignal::new(None::<String>);
    let error = RwSignal::new(None::<String>);
    let notice = RwSignal::new(None::<Aviso>);
    let url = RwSignal::new(String::new());
    let links = RwSignal::new(Vec::<Enlace>::new());

    // Partituras
    let query = RwSignal::new(String::new());
    let results = RwSignal::new(Vec::<Resultado>::new());
    let searched = RwSignal::new(String::new());
    let page = RwSignal::new(0_u32);
    let more = RwSignal::new(false);
    let got = RwSignal::new(HashMap::<String, String>::new());

    // Tablaturas
    let tab_text = RwSignal::new(String::new());
    let tab_title = RwSignal::new(String::new());
    let gp = RwSignal::new(None::<Gp>);

    // Letras con acordes
    let sheet_text = RwSignal::new(String::new());
    let sheet_title = RwSignal::new(String::new());
    let sheet_artist = RwSignal::new(String::new());
    let sheet_from = RwSignal::new(None::<String>);
    let semis = RwSignal::new(0.0_f64);
    let sheet = Memo::new(move |_| sheet_text.with(|t| (!t.trim().is_empty()).then(|| parse_chord_sheet(t))));
    let sheet_chords = Memo::new(move |_| sheet.with(|s| s.as_ref().map_or(0, chord_sheet_chord_count)));

    let tab_preview = Memo::new(move |_| {
        tab_text.with(|t| {
            if t.trim().is_empty() {
                return None;
            }
            Some(match parse_tab_text(t, None) {
                Ok(p) => (true, format!("{} compases · {} notas o acordes · {}", js_num_str(p.measures), p.columns.len(), tuning_by_id(&p.tuning.id).label)),
                Err(e) => (false, e),
            })
        })
    });

    fn run<F: Future<Output = Result<(), JsValue>> + 'static>(busy: RwSignal<Option<String>>, error: RwSignal<Option<String>>, notice: RwSignal<Option<Aviso>>, label: String, f: F) {
        busy.set(Some(label));
        error.set(None);
        notice.set(None);
        leptos::task::spawn_local(async move {
            if let Err(e) = f.await {
                error.try_set(Some(err_text(&e)));
            }
            busy.try_set(None);
        });
    }

    let ejecutar = move |accion: &Accion| match accion {
        Accion::AbrirPartitura(id) => ctx.abrir_partitura(json!(id), json!({})),
        Accion::AbrirCancion(id) => ctx.abrir_explorar(json!(id), Value::Null),
        Accion::IrATablaturas => ctx.ir("tabs"),
    };

    /* ---------- Lo que llega de un enlace o un archivo: cada cosa a su sitio ---------- */
    let score_saved = move |meta: &JsValue| {
        kind.set("scores");
        let title = js::get(meta, "title").as_string().unwrap_or_default();
        let lista = js::get(meta, "status").as_string().as_deref() == Some("ready");
        let id = js::get(meta, "id").as_string().unwrap_or_default();
        notice.set(Some(Aviso {
            text: format!("«{title}» está en tu biblioteca de partituras{}.", if lista { "" } else { " (se está preparando)" }),
            action: Some(("Abrir".into(), Accion::AbrirPartitura(id))),
        }));
    };
    let receive = move |item: JsValue, from: Option<String>| {
        if item.is_null() || item.is_undefined() {
            return;
        }
        links.set(vec![]);
        let k = js::get(&item, "kind").as_string().unwrap_or_default();
        if k == "score" {
            return score_saved(&js::get(&item, "meta"));
        }
        let item_title = js::get(&item, "title").as_string().unwrap_or_default();
        if k == "gp" {
            let g: Gp = serde_wasm_bindgen::from_value(js::get(&item, "gp")).unwrap_or_default();
            kind.set("tabs");
            tab_text.set(String::new());
            let t = if g.title.is_empty() { item_title } else { g.title.clone() };
            tab_title.set([t, g.artist.clone()].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" - "));
            gp.set(Some(g));
            return;
        }
        let text = js::get(&item, "text").as_string().unwrap_or_default();
        let mut hay_enlaces = false;
        if k == "page" {
            let l: Vec<Value> = serde_wasm_bindgen::from_value(js::get(&item, "links")).unwrap_or_default();
            let l: Vec<Enlace> = l
                .iter()
                .map(|e| Enlace { url: texto_de(e, "url").unwrap_or_default(), label: texto_de(e, "label").unwrap_or_default(), ext: texto_de(e, "ext").unwrap_or_default() })
                .collect();
            hay_enlaces = !l.is_empty();
            links.set(l);
        }
        if text.trim().is_empty() {
            notice.set(Some(aviso(if k == "page" && hay_enlaces {
                "En esa página no hay tablatura ni cifrado en texto, pero enlaza a estos archivos:"
            } else {
                "En esa página no encontré ninguna tablatura, cifrado ni archivo de partitura. Si la ves en el navegador, cópiala y pégala aquí."
            })));
            return;
        }
        let title = clean_title(&item_title);
        if looks_like_tab(&text) {
            kind.set("tabs");
            gp.set(None);
            tab_text.set(text);
            tab_title.set(title);
        } else {
            kind.set("sheets");
            let parsed = parse_chord_sheet(&text);
            let partes = partes_titulo(&title);
            sheet_text.set(text);
            sheet_title.set(parsed.title.clone().unwrap_or_else(|| partes.first().filter(|p| !p.is_empty()).cloned().unwrap_or_else(|| title.clone())));
            sheet_artist.set(parsed.artist.clone().unwrap_or_else(|| partes.get(1).cloned().unwrap_or_default()));
            sheet_from.set(from);
            semis.set(0.0);
        }
    };
    let fetch_url = move |u: String| {
        let u = u.trim().to_string();
        run(busy, error, notice, "link".into(), async move {
            let item = llamar("fetchUrl", vec![u.clone().into()]).await?;
            receive(item, Some(u));
            Ok(())
        });
    };
    let pick_file = move || {
        run(busy, error, notice, "file".into(), async move {
            let item = llamar("pickFile", vec![]).await?;
            receive(item, None);
            Ok(())
        });
    };

    /* ---------- Partituras ---------- */
    let search = move |p: u32| {
        let q = query.get_untracked().trim().to_string();
        run(busy, error, notice, "search".into(), async move {
            let r = llamar("searchScores", vec![q.clone().into(), p.into()]).await?;
            let nuevos: Vec<Value> = serde_wasm_bindgen::from_value(js::get(&r, "results")).unwrap_or_default();
            let nuevos: Vec<Resultado> = nuevos.into_iter().map(Resultado::de).collect();
            let vacios = nuevos.is_empty();
            results.update(|prev| {
                if p != 0 {
                    prev.extend(nuevos);
                } else {
                    *prev = nuevos;
                }
            });
            more.set(js::get(&r, "more").is_truthy());
            page.set(p);
            searched.set(q);
            let errores: Vec<String> = serde_wasm_bindgen::from_value(js::get(&r, "errors")).unwrap_or_default();
            if !errores.is_empty() && vacios {
                error.set(Some(errores.join(" · ")));
            }
            Ok(())
        });
    };
    let get_score = move |r: Resultado, f: Formato| {
        let k = r.key_of(&f.format);
        run(busy, error, notice, k.clone(), async move {
            let item = js::to_js(&r.raw);
            let _ = js_sys::Reflect::set(&item, &"format".into(), &f.format.clone().into());
            let _ = js_sys::Reflect::set(&item, &"url".into(), &f.url.clone().map_or(JsValue::UNDEFINED, JsValue::from));
            let meta = llamar("getScore", vec![item]).await?;
            let id = js::get(&meta, "id").as_string().unwrap_or_default();
            got.update(|g| {
                g.insert(k, id);
            });
            score_saved(&meta);
            Ok(())
        });
    };

    /* ---------- Guardar ---------- */
    let save_tab = move |tab: TabNueva| {
        add_saved_tab(&tab);
        notice.set(Some(Aviso {
            text: format!(
                "«{}» está en «Mis tablaturas» ({}{}).",
                tab.title,
                tuning_by_id(&tab.tuning_id).label,
                if tab.capo != 0.0 && !tab.capo.is_nan() { format!(", cejilla en el {}", js_num_str(tab.capo)) } else { String::new() }
            ),
            action: Some(("Ir a Tablaturas".into(), Accion::IrATablaturas)),
        }));
    };
    let save_sheet = move || {
        let Some(s) = sheet.get_untracked() else { return };
        // Se guarda en el tono elegido.
        let shifted = en_tono(&s, semis.get_untracked());
        let title = sheet_title.get_untracked();
        let id = guardar_cancion(&shifted, &title, &sheet_artist.get_untracked(), sheet_from.get_untracked().as_deref());
        let t = title.trim();
        notice.set(Some(Aviso {
            text: format!("«{}» está en «Canciones con acordes», con la letra y los acordes.", if t.is_empty() { "Canción" } else { t }),
            action: Some(("Abrir".into(), Accion::AbrirCancion(id))),
        }));
    };
    let export_sheet = move |ext: &'static str| {
        let s = sheet.get_untracked();
        let (titulo, artista, sm) = (sheet_title.get_untracked(), sheet_artist.get_untracked(), semis.get_untracked());
        run(busy, error, notice, "export".into(), async move {
            let Some(s) = s else { return Ok(()) };
            let named = ChordSheet {
                title: if titulo.is_empty() { s.title.clone() } else { Some(titulo) },
                artist: if artista.is_empty() { s.artist.clone() } else { Some(artista) },
                ..s
            };
            let f = transponer(sm);
            let shift: Option<&dyn Fn(&str) -> String> = if sm != 0.0 { Some(&f) } else { None };
            let nombre = [named.title.clone(), named.artist.clone()].into_iter().flatten().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" - ");
            let texto = if ext == "cho" { chord_sheet_to_chord_pro(&named, shift) } else { chord_sheet_to_text(&named, shift) };
            let file = llamar("saveText", vec![if nombre.is_empty() { "cancion".to_string() } else { nombre }.into(), texto.into(), ext.into()]).await?;
            if let Some(file) = file.as_string().filter(|f| !f.is_empty()) {
                notice.set(Some(aviso(format!("Guardado en {file}"))));
            }
            Ok(())
        });
    };
    let lyrics_search = move || {
        let (artist, track) = (sheet_artist.get_untracked(), sheet_title.get_untracked());
        run(busy, error, notice, "lyrics".into(), async move {
            let r = llamar("lyrics", vec![js::obj(&[("artist", artist.into()), ("track", track.into())])]).await?;
            if !r.is_truthy() {
                error.set(Some("LRCLIB no tiene esa letra. Revisa el título y el artista.".into()));
                return Ok(());
            }
            sheet_title.set(js::get(&r, "title").as_string().unwrap_or_default());
            sheet_artist.set(js::get(&r, "artist").as_string().unwrap_or_default());
            sheet_text.set(js::get(&r, "text").as_string().unwrap_or_default());
            sheet_from.set(Some("LRCLIB".into()));
            notice.set(Some(aviso(
                "Letra de LRCLIB (sin acordes). Añádelos entre corchetes donde cambian, por ejemplo «[Am]Hoy te [F]vi», o pon una línea de acordes encima de cada verso.",
            )));
            Ok(())
        });
    };

    let site_query = move || match kind.get() {
        "scores" => query.get(),
        "tabs" => tab_title.get(),
        _ => [sheet_title.get(), sheet_artist.get()].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" "),
    };
    let ocupado = move || busy.with(Option::is_some);
    let es = move |b: &str| busy.with(|x| x.as_deref() == Some(b));

    /* ---------- Vistas por tipo ---------- */
    let vista_partituras = move || {
        view! {
            <div class="row" style="margin-top: 12px">
                <input type="text" placeholder="Obra, compositor o instrumento (en inglés funciona mejor: «minuet», «Bach», «guitar»)" value=move || query.get() prop:value=move || query.get()
                    on:input=move |e| query.set(event_target_value(&e))
                    on:keydown=move |e| if e.key() == "Enter" && !query.get_untracked().trim().is_empty() { search(0) }
                    style="flex: 1 1 320px" />
                <button class="btn small" disabled=move || query.with(|q| q.trim().is_empty()) || ocupado() on:click=move |_| search(0)>{move || if es("search") { "Buscando…" } else { "Buscar" }}</button>
            </div>
            <p class="muted downloads-sources">
                "Busca en " <strong>"Mutopia Project"</strong> " (dominio público y Creative Commons) y en el " <strong>"corpus de music21"</strong>
                " (sin internet: corales de Bach, cuartetos, canciones populares). Lo descargado va a «Partituras» y se anota en FUENTES.txt."
            </p>
            {move || (!searched.with(String::is_empty) && results.with(Vec::is_empty) && !ocupado()).then(|| view! { <p class="muted">{format!("No hay resultados para «{}».", searched.get())}</p> })}
            <div class="explore-grid">
                {move || results.get().into_iter().map(|r| {
                    let autor = [Some(r.composer.clone()), r.opus.clone()].into_iter().flatten().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" · ");
                    let formatos = r.formats.iter().map(|f| {
                        let k = r.key_of(&f.format);
                        let (label, hint) = format_label(&f.format);
                        let label = label.to_string();
                        match got.with(|g| g.get(&k).cloned()) {
                            Some(id) => view! { <button class="btn small" on:click=move |_| ctx.abrir_partitura(json!(id), json!({}))>{format!("✓ {label} · Abrir")}</button> }.into_any(),
                            None => {
                                let (r2, f2) = (r.clone(), f.clone());
                                let k2 = k.clone();
                                view! {
                                    <button class="btn ghost small" disabled=ocupado title=hint on:click=move |_| get_score(r2.clone(), f2.clone())>
                                        {move || if es(&k2) { "Descargando…".to_string() } else { format!("⬇ {label}") }}
                                    </button>
                                }.into_any()
                            }
                        }
                    }).collect_view();
                    view! {
                        <div class="explore-card downloads-card">
                            <strong>{r.title.clone()}</strong>
                            <span class="muted">{if autor.is_empty() { "Autor desconocido".to_string() } else { autor }}</span>
                            <span class="explore-tags">
                                <em>{if r.source == "mutopia" { "Mutopia" } else { "music21 · sin internet" }}</em>
                                {r.instrument.clone().filter(|x| !x.is_empty()).map(|x| view! { <em>{x}</em> })}
                                {r.style.clone().filter(|x| !x.is_empty()).map(|x| view! { <em>{x}</em> })}
                                {r.license.clone().filter(|x| !x.is_empty()).map(|x| view! { <em title="Licencia">{x}</em> })}
                            </span>
                            <div class="row downloads-formats">
                                {r.formats.is_empty().then(|| view! { <span class="muted" style="font-size: 12px">"Sin PDF ni MIDI sueltos: ábrela en Mutopia."</span> })}
                                {formatos}
                                {r.page.clone().filter(|x| !x.is_empty()).map(|p| view! { <a class="muted downloads-more" href=p target="_blank" rel="noreferrer">"Ficha"</a> })}
                            </div>
                        </div>
                    }
                }).collect_view()}
            </div>
            {move || more.get().then(|| view! {
                <button class="btn ghost small" style="margin-top: 10px" disabled=ocupado on:click=move |_| search(page.get_untracked() + 1)>"Más resultados de Mutopia"</button>
            })}
        }
    };

    let vista_tablaturas = move || {
        move || match gp.get() {
            Some(g) => {
                let cabecera = {
                    let t = [g.title.clone(), g.artist.clone()].into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" - ");
                    format!("Guitar Pro · {} · {} BPM", if t.is_empty() { "sin título".to_string() } else { t }, js_num_str(js_round(g.tempo)))
                };
                let g2 = g.clone();
                let pistas = move || {
                    let titulo = tab_title.get();
                    let base = if !titulo.is_empty() { titulo } else if !g2.title.is_empty() { g2.title.clone() } else { "Tablatura".into() };
                    let varias = g2.tracks.len() > 1;
                    g2.tracks.iter().map(|t| {
                        let tab = gp_track_to_tab(t, &base, g2.tempo);
                        let info = format!(
                            "{}{}{}",
                            tuning_by_id(&tab.tuning_id).label,
                            if tab.fixed.is_some() { "" } else { " (afinación aproximada: se digita sola)" },
                            if t.capo != 0.0 && !t.capo.is_nan() { format!(" · cejilla {}", js_num_str(t.capo)) } else { String::new() }
                        );
                        let nombre = t.name.clone();
                        let vacia = t.notes.is_empty();
                        view! {
                            <div class="explore-card downloads-card">
                                <strong>{t.name.clone()}</strong>
                                <span class="muted">{info}</span>
                                <span class="muted">{format!("{} notas", t.notes.len())}</span>
                                <button class="btn small" disabled=vacia on:click=move |_| {
                                    let mut tab = tab.clone();
                                    if varias {
                                        tab.title = format!("{} ({nombre})", tab.title);
                                    }
                                    save_tab(tab);
                                }>"Guardar en Mis tablaturas"</button>
                            </div>
                        }
                    }).collect_view()
                };
                view! {
                    <div class="downloads-box">
                        <h3 class="tabs-section">{cabecera}</h3>
                        <label class="muted" style="font-size: 13px">"Título: "<input type="text" value=move || tab_title.get() prop:value=move || tab_title.get() on:input=move |e| tab_title.set(event_target_value(&e)) style="width: 280px" /></label>
                        <div class="explore-grid">{pistas}</div>
                        <button class="btn ghost small" style="margin-top: 10px" on:click=move |_| gp.set(None)>"Cerrar"</button>
                    </div>
                }
                .into_any()
            }
            None => view! {
                <div class="downloads-box">
                    <p class="muted downloads-sources">
                        "Formatos: " <strong>"Guitar Pro 3, 4 y 5"</strong> " (.gp3/.gp4/.gp5, con los trastes y el ritmo exactos) y " <strong>"tablatura en texto"</strong>
                        ". Pega el enlace arriba, abre el archivo o pega aquí el texto. Las tablaturas de texto no indican el ritmo: cada nota cae donde está en su compás."
                    </p>
                    <label class="muted" style="font-size: 13px">"Título: "<input type="text" value=move || tab_title.get() prop:value=move || tab_title.get() on:input=move |e| tab_title.set(event_target_value(&e)) placeholder="Canción - Artista" style="width: 280px" /></label>
                    <textarea class="downloads-text" rows="12" spellcheck="false" placeholder="e|-----0-----|\nB|---1---1---|\nG|-2-------2-|\n…" prop:value=move || tab_text.get() on:input=move |e| tab_text.set(event_target_value(&e))></textarea>
                    {move || tab_preview.get().map(|(ok, t)| view! { <p class=if ok { "muted" } else { "notice-warn" } style="font-size: 13px">{t}</p> })}
                    <div class="row">
                        <button class="btn small" disabled=move || !tab_preview.with(|p| p.as_ref().is_some_and(|p| p.0)) on:click=move |_| {
                            let t = tab_title.get_untracked();
                            let t = t.trim();
                            match text_to_tab(&tab_text.get_untracked(), if t.is_empty() { "Tablatura descargada" } else { t }) {
                                Ok(tab) => save_tab(tab),
                                Err(e) => error.set(Some(e)),
                            }
                        }>"Guardar en Mis tablaturas"</button>
                        {move || (tab_text.with(|t| !t.trim().is_empty() && chord_sheet_chord_count(&parse_chord_sheet(t)) > 0)).then(|| view! {
                            <button class="btn ghost small" on:click=move |_| {
                                sheet_text.set(tab_text.get_untracked());
                                sheet_title.set(tab_title.get_untracked());
                                kind.set("sheets");
                            }>"Es una letra con acordes"</button>
                        })}
                    </div>
                </div>
            }
            .into_any(),
        }
    };

    let vista_letras = move || {
        view! {
            <div class="downloads-box">
                <p class="muted downloads-sources">
                    "Formatos: " <strong>"ChordPro"</strong> " (.cho, .chordpro, .crd) y " <strong>"acordes sobre la letra"</strong>
                    " en texto (lo que muestran casi todas las webs). Se entienden acordes americanos (Am, F#m7) y latinos (Lam, Fa#m7). También puedes buscar la letra en "
                    <strong>"LRCLIB"</strong> " y ponerle tú los acordes."
                </p>
                <div class="row">
                    <input type="text" placeholder="Título" value=move || sheet_title.get() prop:value=move || sheet_title.get() on:input=move |e| sheet_title.set(event_target_value(&e)) style="flex: 1 1 200px" />
                    <input type="text" placeholder="Artista" value=move || sheet_artist.get() prop:value=move || sheet_artist.get() on:input=move |e| sheet_artist.set(event_target_value(&e)) style="flex: 1 1 160px" />
                    <button class="btn ghost small" disabled=move || sheet_title.with(|t| t.trim().is_empty()) || ocupado() on:click=move |_| lyrics_search()>
                        {move || if es("lyrics") { "Buscando…" } else { "Buscar la letra (LRCLIB)" }}
                    </button>
                </div>
                <div class="downloads-sheet">
                    <textarea class="downloads-text" rows="18" spellcheck="false" prop:value=move || sheet_text.get() on:input=move |e| sheet_text.set(event_target_value(&e))
                        placeholder="[Estrofa]\nAm          F\nHoy te vi pasar\n\no en ChordPro:\n{title: Canción}\n[Am]Hoy te vi pa[F]sar"></textarea>
                    <div class="downloads-preview">
                        {move || {
                            let sm = semis.get();
                            match sheet.get().filter(|s| !s.sections.is_empty()) {
                                Some(s) => {
                                    let f = transponer(sm);
                                    chord_sheet_view(&s, if sm != 0.0 { Some(&f) } else { None }).into_any()
                                }
                                None => view! { <p class="muted">"Aquí se ve la letra con sus acordes."</p> }.into_any(),
                            }
                        }}
                    </div>
                </div>
                {move || sheet.get().map(|s| {
                    let sm = semis.get();
                    let tono = s.key.clone().filter(|k| !k.is_empty()).map(|k| format!(" · tono {}", if sm != 0.0 { transpose_symbol(&k, sm) } else { k })).unwrap_or_default();
                    let cejilla = s.capo.filter(|c| *c != 0.0 && !c.is_nan()).map(|c| format!(" · cejilla {}", js_num_str(c))).unwrap_or_default();
                    view! { <p class="muted" style="font-size: 13px">{format!("{} acordes en {} partes{tono}{cejilla}", sheet_chords.get(), s.sections.len())}</p> }
                })}
                <div class="row">
                    <span class="muted" style="font-size: 13px">"Transportar:"</span>
                    <button class="btn ghost small" on:click=move |_| semis.update(|s| *s -= 1.0) aria-label="Bajar un semitono">"−"</button>
                    <span style="min-width: 28px; text-align: center">{move || {
                        let s = semis.get();
                        if s > 0.0 { format!("+{}", js_num_str(s)) } else { js_num_str(s) }
                    }}</span>
                    <button class="btn ghost small" on:click=move |_| semis.update(|s| *s += 1.0) aria-label="Subir un semitono">"+"</button>
                    <button class="btn small" disabled=move || sheet.with(Option::is_none) || sheet_title.with(|t| t.trim().is_empty()) on:click=move |_| save_sheet() style="margin-left: auto">"Guardar en Canciones con acordes"</button>
                    <button class="btn ghost small" disabled=move || sheet.with(Option::is_none) on:click=move |_| export_sheet("cho")>"Guardar .cho"</button>
                    <button class="btn ghost small" disabled=move || sheet.with(Option::is_none) on:click=move |_| export_sheet("txt")>"Guardar .txt"</button>
                </div>
                {move || (sheet.with(Option::is_some) && sheet_chords.get() == 0).then(|| view! { <p class="muted" style="font-size: 13px">"Aún no tiene acordes: se guardará solo la letra."</p> })}
            </div>
        }
    };

    view! {
        <div class="panel downloads-panel">
            <h2>"Descargar"</h2>
            <p class="hint">
                "Busca y descarga partituras libres, o pega el enlace de cualquier partitura, tablatura o letra con acordes (o abre el archivo). Cada cosa se guarda en su sitio: «Partituras», «Mis tablaturas» o «Canciones con acordes». Tus carpetas de partituras del escritorio siguen igual."
            </p>

            <div class="row downloads-link">
                <input type="url" placeholder="Pega un enlace: PDF, MusicXML, MIDI, Guitar Pro, ChordPro o la página de una tablatura o un cifrado" value=move || url.get() prop:value=move || url.get()
                    on:input=move |e| url.set(event_target_value(&e))
                    on:keydown=move |e| if e.key() == "Enter" && !url.get_untracked().trim().is_empty() { fetch_url(url.get_untracked()) }
                    style="flex: 1 1 320px" />
                <button class="btn small" disabled=move || url.with(|u| u.trim().is_empty()) || ocupado() on:click=move |_| fetch_url(url.get_untracked())>{move || if es("link") { "Descargando…" } else { "Descargar" }}</button>
                <button class="btn ghost small" disabled=ocupado on:click=move |_| pick_file()>{move || if es("file") { "Leyendo…" } else { "Abrir archivo…" }}</button>
            </div>

            {move || error.get().map(|e| view! { <p class="notice-warn">{e}</p> })}
            {move || notice.get().map(|n| view! {
                <p class="downloads-notice">
                    {n.text.clone()}
                    {n.action.clone().map(|(label, accion)| view! { <button class="btn small" on:click=move |_| ejecutar(&accion)>{label}</button> })}
                </p>
            })}
            {move || (!links.with(Vec::is_empty)).then(|| view! {
                <div class="downloads-links">
                    {links.get().into_iter().map(|l| {
                        let u = l.url.clone();
                        view! {
                            <button class="chip" disabled=ocupado on:click=move |_| fetch_url(u.clone()) title=l.url.clone()>
                                {format!("⬇ {} ", l.label)}<small>{l.ext.clone()}</small>
                            </button>
                        }
                    }).collect_view()}
                </div>
            })}

            <div class="explore-categories" role="tablist">
                {KINDS.iter().map(|&(id, label, hint)| view! {
                    <button role="tab" aria-selected=move || (kind.get() == id).to_string() class=move || format!("explore-category {}", if kind.get() == id { "active" } else { "" }) on:click=move |_| kind.set(id)>
                        {format!("{label} ")}<small>{hint}</small>
                    </button>
                }).collect_view()}
            </div>

            {move || match kind.get() {
                "scores" => vista_partituras().into_any(),
                "tabs" => vista_tablaturas().into_any(),
                _ => vista_letras().into_any(),
            }}

            <div class="downloads-elsewhere">
                <span class="muted">"Otros sitios (piden cuenta o CAPTCHA, se abren en el navegador):"</span>
                {move || sites(kind.get()).iter().map(|&(id, label)| view! {
                    <button class="btn ghost small" on:click=move |_| {
                        let q = site_query();
                        leptos::task::spawn_local(async move {
                            let _ = llamar("openSearch", vec![id.into(), q.into()]).await;
                        });
                    }>{format!("{label} ↗")}</button>
                }).collect_view()}
                {move || if kind.get() == "scores" {
                    view! {
                        <button class="btn ghost small" on:click=move |_| leptos::task::spawn_local(async move {
                            let _ = llamar("openInbox", vec![]).await;
                        })>"Abrir «Añadir aquí»"</button>
                    }.into_any()
                } else {
                    view! { <span class="muted" style="font-size: 12px">"Copia el enlace de la página y pégalo arriba, o copia el texto y pégalo aquí."</span> }.into_any()
                }}
            </div>
        </div>
    }
    .into_any()
}
