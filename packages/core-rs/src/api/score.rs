//! Funciones del grupo «score» por su nombre en TS (ver PORTING.md).
//! Las que en TS devuelven o reciben funciones van con un envoltorio (`extra` de paridad/casos/score.mjs).
use serde::Deserialize;
use serde_json::{Map, Value};

use super::{ok, Args};
use crate::rutas;
use crate::score::musicxml::*;
use crate::score::perform::*;
use crate::score::xml::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Meter {
    beats: f64,
    beat_type: f64,
}

#[derive(Deserialize, Default)]
struct Treble {
    #[serde(default)]
    treble: Option<bool>,
}

/// Opciones del envoltorio de performScore: las de TS más el reloj (`secAt`).
#[derive(Deserialize, Default)]
struct Clock {
    #[serde(default)]
    bpm: Option<f64>,
    /// "linear" (negra → bpm fijo) o "expressive" (dividido por expressiveTempo).
    #[serde(default)]
    clock: Option<String>,
}

fn source(v: Value) -> Result<MusicXmlSource, String> {
    match v {
        Value::String(s) => Ok(MusicXmlSource::Text(s)),
        v => serde_json::from_value(v).map(MusicXmlSource::Node).map_err(|e| e.to_string()),
    }
}

/// Partitura: un MusicXML (se lee) o el objeto Score.
fn score_arg(v: Value) -> Result<Score, String> {
    match v {
        Value::String(s) => parse_music_xml(MusicXmlSource::Text(s)),
        v => serde_json::from_value(v).map_err(|e| e.to_string()),
    }
}

pub fn call(f: &str, a: &Args) -> Option<Result<Value, String>> {
    rutas!(f;
        // xml
        "parseXml" => ok(parse_xml(&a.req::<String>(0)?)?),
        "serializeXml" => ok(serialize_xml(&a.req(0)?, a.or(1, true)?)),
        "child" => ok(child(a.opt::<XmlNode>(0)?.as_ref(), &a.req::<String>(1)?)),
        "childrenOf" => ok(children_of(a.opt::<XmlNode>(0)?.as_ref(), &a.req::<String>(1)?)),
        "textOf" => ok(text_of(a.opt::<XmlNode>(0)?.as_ref(), &a.req::<String>(1)?)),
        // envoltorio: serializeXml(parseXml(texto), declaración) (conserva el orden de los atributos)
        "xmlRoundTrip" => ok(serialize_xml(&parse_xml(&a.req::<String>(0)?)?, a.or(1, true)?)),
        // musicxml
        "DYNAMIC_LEVEL" => ok(DYNAMIC_LEVEL.iter().map(|(k, v)| (k.to_string(), Value::from(*v))).collect::<Map<_, _>>()),
        "parseMusicXml" => ok(parse_music_xml(source(a.raw(0))?)?),
        "mergeMusicXml" => ok(merge_music_xml(&a.req::<Vec<String>>(0)?)?),
        "repairOmrPages" => ok(repair_omr_pages(&a.req::<Vec<String>>(0)?, a.or(1, Treble::default())?.treble.unwrap_or(false))?),
        "prepareForDisplay" => {
            let m = a.opt::<Meter>(2)?;
            ok(prepare_for_display(&a.req::<String>(0)?, &a.req::<String>(1)?, m.map(|m| (m.beats, m.beat_type)))?)
        },
        // perform (envoltorios: secAt y el resultado de expressiveTempo son funciones)
        "expressiveTempoAt" => {
            let f = expressive_tempo(&score_arg(a.raw(0))?);
            ok(a.req::<Vec<f64>>(1)?.into_iter().map(f).collect::<Vec<_>>())
        },
        "performScoreAt" => {
            let score = score_arg(a.raw(0))?;
            let opts: PerformOptions = a.or(1, PerformOptions::default())?;
            let clock: Clock = a.or(1, Clock::default())?;
            let spb = 60.0 / clock.bpm.unwrap_or(120.0);
            let notes = if clock.clock.as_deref() == Some("expressive") {
                let f = expressive_tempo(&score);
                perform_score(&score, &opts, &move |b: f64| b * spb / f(b))
            } else {
                perform_score(&score, &opts, &move |b: f64| b * spb)
            };
            ok(notes)
        },
    )
}
