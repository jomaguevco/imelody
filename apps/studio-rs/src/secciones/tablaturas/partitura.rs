//! Abrir una partitura de la biblioteca (port de `loadLibraryScore` y `scoreEvents` de apps/studio/src/scoreLoader.ts):
//! las páginas vienen del puente de escritorio; unir, reparar lo leído de PDF y desglosar lo hace imelody-core.
use imelody_core::score::analysis::{analyze_score, ScoreBreakdown};
use imelody_core::score::musicxml::{js_round, merge_music_xml, parse_music_xml, repair_omr_pages, MusicXmlSource, Score};
use imelody_core::tab::tab::TabEvent;
use serde::Deserialize;
use wasm_bindgen::JsValue;

use crate::js;

/// Lo que se usa de un `ScoreMeta` del puente de escritorio.
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct ScoreMeta {
    pub id: String,
    pub title: String,
    pub source: String,
    pub kind: String,
    pub status: String,
}

/// Instrumentos de un solo pentagrama en clave de sol: una clave de fa leída ahí es un error (`TREBLE_HINT`).
const TREBLE_HINT: &str = r"viol[ií]n(?!ch)|vln|flaut|flute|ukel|ukul|charango|oboe|clarinet|sax|trompet|trumpet|soprano";

pub struct LoadedScore {
    pub score: Score,
    pub breakdown: ScoreBreakdown,
}

fn texto_error(e: JsValue) -> String {
    let m = js::get(&e, "message");
    m.as_string().or_else(|| e.as_string()).unwrap_or_else(|| "Error".into())
}

/// `window.imelodyDesktop.scores`, si existe.
pub fn puente_partituras() -> Option<JsValue> {
    let s = js::get(&js::get(&js::window().into(), "imelodyDesktop"), "scores");
    (!s.is_undefined() && !s.is_null()).then_some(s)
}

/// Las partituras de la biblioteca (`scores.list()`).
pub async fn lista() -> Vec<ScoreMeta> {
    let Some(p) = puente_partituras() else { return vec![] };
    match js::call_async(&p, "list", &[]).await {
        Ok(v) => serde_wasm_bindgen::from_value::<Vec<serde_json::Value>>(v)
            .unwrap_or_default()
            .into_iter()
            .filter_map(|m| serde_json::from_value(m).ok())
            .collect(),
        Err(_) => vec![],
    }
}

pub async fn load_library_score(meta: &ScoreMeta) -> Result<LoadedScore, String> {
    let bridge = puente_partituras().ok_or("Necesita la app de escritorio.")?;
    let pages = js::call_async(&bridge, "read", &[meta.id.clone().into()]).await.map_err(texto_error)?;
    let pages: Vec<String> = serde_wasm_bindgen::from_value(pages).map_err(|e| e.to_string())?;
    if pages.is_empty() {
        return Err("La partitura no tiene páginas leídas.".into());
    }
    let read = if meta.kind == "musicxml" {
        pages
    } else {
        let treble = js_sys::RegExp::new(TREBLE_HINT, "i").test(&format!("{} {}", meta.title, meta.source));
        repair_omr_pages(&pages, treble)?
    };
    let merged = if read.len() > 1 { merge_music_xml(&read)? } else { read[0].clone() };
    let mut score = parse_music_xml(MusicXmlSource::Text(merged))?;
    if score.title.is_empty() {
        score.title = meta.title.clone();
    }
    let breakdown = analyze_score(&score)?;
    Ok(LoadedScore { score, breakdown })
}

/// Lo que suena en una parte (o un pentagrama), agrupado por momentos: para la tablatura.
pub fn score_events(score: &Score, part: usize, staves: Option<&[f64]>) -> Vec<TabEvent> {
    let Some(p) = score.parts.get(part) else { return vec![] };
    let mut by_start: Vec<TabEvent> = Vec::new();
    for n in &p.notes {
        if n.tie_stop || n.grace || staves.is_some_and(|s| !s.is_empty() && !s.contains(&n.staff)) {
            continue;
        }
        let key = js_round(n.start * 1000.0) / 1000.0;
        let i = match by_start.iter().position(|e| e.start == key) {
            Some(i) => i,
            None => {
                by_start.push(TabEvent { start: key, duration: n.duration, midis: vec![], hint: None, exact: None });
                by_start.len() - 1
            }
        };
        let e = &mut by_start[i];
        e.midis.push(n.midi);
        // Math.min(e.duration, n.duration || e.duration)
        let d = if n.duration == 0.0 || n.duration.is_nan() { e.duration } else { n.duration };
        e.duration = if e.duration.is_nan() || d.is_nan() { f64::NAN } else { e.duration.min(d) };
    }
    by_start.sort_by(|a, b| (a.start - b.start).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal));
    by_start
}
