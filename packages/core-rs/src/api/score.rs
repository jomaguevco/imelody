//! Funciones del grupo «score» por su nombre en TS (ver PORTING.md).
//! Las que en TS devuelven o reciben funciones van con un envoltorio (`extra` de paridad/casos/score.mjs).
use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::{ok, Args};
use crate::rutas;
use crate::analysis::listen::FrameAnalysis;
use crate::score::analysis::*;
use crate::score::follower::*;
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

/// Envoltorio de ScoreFollower: crea el seguidor y lo alimenta con una secuencia de operaciones
/// (`["u", frame, ms]`, `["goto", i]`, `["stats"]`, `["hardest", n?]`); devuelve cada resultado.
fn follow(steps: Vec<PracticeStep>, options: FollowOptions, ops: &[Value]) -> Result<Value, String> {
    let arg = |op: &Value, i: usize| op.get(i).cloned().unwrap_or(Value::Null);
    let mut f = ScoreFollower::new(steps, options);
    let mut out = Vec::new();
    for op in ops {
        out.push(match op.get(0).and_then(Value::as_str).unwrap_or("") {
            "goto" => {
                f.go_to(serde_json::from_value(arg(op, 1)).map_err(|e| e.to_string())?);
                json!({ "index": f.index(), "done": f.done() })
            }
            "stats" => json!(f.measure_stats()),
            "hardest" => {
                let n: Option<usize> = serde_json::from_value(arg(op, 1)).map_err(|e| e.to_string())?;
                json!(f.hardest_measures(n.unwrap_or(3)))
            }
            _ => {
                let frame: FrameAnalysis = serde_json::from_value(arg(op, 1)).map_err(|e| e.to_string())?;
                let t: f64 = serde_json::from_value(arg(op, 2)).map_err(|e| e.to_string())?;
                json!(f.update(&frame, t))
            }
        });
    }
    Ok(json!({ "index": f.index(), "done": f.done(), "out": out }))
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
        // analysis
        "INSTRUMENT_RANGES" => ok(&INSTRUMENT_RANGES),
        "defaultTempo" => ok(default_tempo(a.req(0)?, a.req(1)?)),
        "analyzeScore" => ok(analyze_score(&score_arg(a.raw(0))?)?),
        // follower
        "practiceSteps" => ok(practice_steps(&score_arg(a.raw(0))?, &a.or(1, StepOptions::default())?)),
        // envoltorios del ScoreFollower: pasos de una partitura (o dados) y una secuencia de operaciones
        "followScore" => {
            let steps = practice_steps(&score_arg(a.raw(0))?, &a.or(1, StepOptions::default())?);
            follow(steps, a.or(2, FollowOptions::default())?, &a.req::<Vec<Value>>(3)?)
        },
        "followSteps" => follow(a.req(0)?, a.or(1, FollowOptions::default())?, &a.req::<Vec<Value>>(2)?),
    )
}
