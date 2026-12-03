//! Funciones del grupo «dsp» por su nombre en TS (ver PORTING.md). Las clases van por el nombre de la clase con
//! el mismo envoltorio que `paridad/casos/dsp.mjs`: se crean, se alimentan con una secuencia y se devuelve todo.
use std::cell::RefCell;
use std::rc::Rc;

use serde::Deserialize;
use serde_json::{json, Value};

use super::{ok, Args};
use crate::analysis::bleed_gate::BleedGate;
use crate::analysis::drums::*;
use crate::analysis::gap_gate::GapGate;
use crate::analysis::lyrics::*;
use crate::analysis::mic_bleed_canceller::{MicBleedCanceller, MicBleedOptions};
use crate::analysis::one_euro::OneEuroFilter;
use crate::analysis::own_voice::*;
use crate::analysis::song_canceller::SongCanceller;
use crate::analysis::voice_coach::*;
use crate::analysis::voice_profile::*;
use crate::analysis::wave_motion::WaveMotion;
use crate::rutas;

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct Params {
    min_cutoff: Option<f64>,
    beta: Option<f64>,
    d_cutoff: Option<f64>,
    margin: Option<f64>,
    max_len: Option<f64>,
    quiet_ref: Option<f64>,
    percentile: Option<f64>,
    w1: Option<f64>,
    w2: Option<f64>,
    vmax: Option<f64>,
    soft_cap: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Opts {
    gap: Option<f64>,
    duration: Option<f64>,
}

/// Una operación de la secuencia: 'reset' o una lista de argumentos.
fn is_reset(op: &Value) -> bool {
    op.as_str() == Some("reset") || op.get(0).and_then(Value::as_str) == Some("reset")
}

fn num(op: &Value, i: usize) -> Option<f64> {
    op.get(i).and_then(Value::as_f64)
}

fn f32s(v: &[f64]) -> Vec<f32> {
    v.iter().map(|&x| x as f32).collect()
}

/// Cada `stride`-ésima muestra empezando en `off % stride` (para no llenar el JSON).
fn every(x: &[f32], stride: usize, off: usize) -> Vec<f32> {
    x.iter().enumerate().filter(|(i, _)| i % stride == off % stride).map(|(_, &v)| v).collect()
}

fn one_euro(p: Params, ops: Vec<Value>) -> Value {
    let mut f = OneEuroFilter::new(p.min_cutoff, p.beta, p.d_cutoff);
    ops.iter()
        .map(|op| {
            if is_reset(op) {
                f.reset();
                json!(f.value())
            } else {
                json!([f.filter(num(op, 0).unwrap_or(f64::NAN), num(op, 1).unwrap_or(f64::NAN)), f.value()])
            }
        })
        .collect()
}

fn gap_gate(p: Params, ops: Vec<Value>) -> Value {
    let mut g = GapGate::new(p.margin, p.max_len, p.quiet_ref, p.percentile);
    ops.iter()
        .map(|op| {
            if is_reset(op) {
                g.reset();
                json!(g.learned())
            } else {
                json!([g.pass(num(op, 0).unwrap(), num(op, 1).unwrap(), op[2].as_bool().unwrap_or(false)), g.learned()])
            }
        })
        .collect()
}

fn bleed_gate(p: Params, ops: Vec<Value>) -> Value {
    let mut g = BleedGate::new(p.margin, p.max_len, p.quiet_ref);
    ops.iter()
        .map(|op| {
            if is_reset(op) {
                g.reset();
                json!(g.learned())
            } else {
                json!([g.pass(num(op, 0).unwrap(), num(op, 1).unwrap(), num(op, 2), num(op, 3)), g.learned()])
            }
        })
        .collect()
}

fn wave_motion(p: Params, ops: Vec<Value>) -> Value {
    let mut w = WaveMotion::new(p.w1, p.w2, p.vmax, p.soft_cap);
    ops.iter()
        .map(|op| {
            if op[0].as_str() == Some("place") {
                w.place(num(op, 1).unwrap());
            } else {
                w.step(num(op, 1).unwrap(), num(op, 2).unwrap(), num(op, 3));
            }
            json!([w.y, w.v, w.u])
        })
        .collect()
}

fn song_canceller(a: &Args) -> Result<Value, String> {
    let sr: f64 = a.req(0)?;
    let cap: Vec<f64> = a.req(2)?;
    let refs: Vec<f64> = a.req(3)?;
    let block: usize = a.req(4)?;
    let stride: usize = a.req(5)?;
    let mut c = SongCanceller::new(sr, a.opt(1)?);
    let mut res = Vec::new();
    for (b, i) in (0..cap.len()).step_by(block).enumerate() {
        let r = if i < refs.len() { &refs[i..(i + block).min(refs.len())] } else { &[][..] };
        let out = c.process(&f32s(&cap[i..(i + block).min(cap.len())]), &f32s(r));
        res.push(json!({ "delay": c.delay, "gain": c.gain, "confidence": c.confidence, "n": out.len(), "out": every(&out, stride, b) }));
    }
    ok(res)
}

fn mic_bleed(a: &Args) -> Result<Value, String> {
    let opts: MicBleedOptions = a.or(0, MicBleedOptions::default())?;
    let ops: Vec<Value> = a.req(1)?;
    let stride: usize = a.req(2)?;
    let mut m = MicBleedCanceller::new(&opts);
    let mut res = Vec::new();
    for (k, op) in ops.iter().enumerate() {
        let data = || serde_json::from_value::<Vec<f64>>(op[1].clone()).map_err(|e| e.to_string());
        res.push(match op[0].as_str() {
            Some("reset") => {
                m.reset();
                json!(m.delay_frames())
            }
            Some("ref") => {
                m.push_reference(&data()?);
                json!(m.delay_frames())
            }
            _ => {
                let r = m.process(&f32s(&data()?));
                json!({ "n": r.samples.len(), "samples": every(&r.samples, stride, k), "residualDb": r.residual_db, "bleedDb": r.bleed_db, "active": r.active, "delay": m.delay_frames() })
            }
        });
    }
    ok(res)
}

fn own_voice_gate(frames: Vec<Vec<f64>>) -> Value {
    let mut g = OwnVoiceGate::new();
    let res: Vec<Value> = frames.iter().map(|f| json!([g.judge(f[0], f[1]), g.coupling()])).collect();
    let tail = &g.log[g.log.len().saturating_sub(12)..];
    json!({ "res": res, "logLen": g.log.len(), "log": tail })
}

fn own_voice_track(frames: Vec<Vec<f64>>) -> Value {
    let gate = Rc::new(RefCell::new(OwnVoiceGate::new()));
    let mut t = [OwnVoiceTrack::new(gate.clone()), OwnVoiceTrack::new(gate.clone())];
    frames
        .iter()
        .map(|f| {
            let k = f.get(2).copied().unwrap_or(0.0) as usize;
            let v = t[k].judge(f[0], f[1]);
            json!([v, t[k].corr, gate.borrow().coupling()])
        })
        .collect()
}

fn drum_detector(a: &Args) -> Result<Value, String> {
    let signal: Vec<f64> = a.req(0)?;
    let sr: f64 = a.req(1)?;
    let frame_len: usize = a.req(2)?;
    let hop: usize = a.req(3)?;
    let gaps: Option<Vec<f64>> = a.opt(4)?;
    let mut d = DrumDetector::new();
    let mut res = Vec::new();
    let mut t = 0.0;
    let (mut end, mut k) = (frame_len, 0);
    while end <= signal.len() {
        t += (hop as f64 / sr) * 1000.0 + gaps.as_ref().map_or(0.0, |g| g[k % g.len()]);
        res.push(d.update(&signal[end - frame_len..end], sr, t));
        end += hop;
        k += 1;
    }
    ok(json!({ "res": res, "recent": d.recent_hits(), "tempo": d.tempo() }))
}

pub fn call(f: &str, a: &Args) -> Option<Result<Value, String>> {
    rutas!(f;
        // oneEuro, gapGate, bleedGate, waveMotion (envoltorios de las clases)
        "OneEuroFilter" => ok(one_euro(a.or(0, Params::default())?, a.req(1)?)),
        "GapGate" => ok(gap_gate(a.or(0, Params::default())?, a.req(1)?)),
        "BleedGate" => ok(bleed_gate(a.or(0, Params::default())?, a.req(1)?)),
        "WaveMotion" => ok(wave_motion(a.or(0, Params::default())?, a.req(1)?)),
        // voiceProfile
        "VOICE_TEST" => ok(json!({ "silence": VOICE_TEST.silence, "hold": VOICE_TEST.hold, "siren": VOICE_TEST.siren, "total": VOICE_TEST.total })),
        "analyzeVoiceTest" => ok(analyze_voice_test(&a.req::<Vec<VoiceTestFrame>>(0)?, a.req(1)?)),
        "voiceSettings" => ok(voice_settings(a.opt::<VoiceProfile>(0)?.as_ref())),
        // songCanceller
        "SongCanceller" => song_canceller(a),
        // ownVoice
        "PC_AUDIBLE_DB" => ok(PC_AUDIBLE_DB),
        "ownVoice" => ok(OWN_VOICE.with(|g| serde_json::to_value(&*g.borrow()).map_err(|e| e.to_string()))?),
        "OwnVoiceGate" => ok(own_voice_gate(a.req(0)?)),
        "OwnVoiceTrack" => ok(own_voice_track(a.req(0)?)),
        "rmsDb" => ok(rms_db(&f32s(&a.req::<Vec<f64>>(0)?))),
        "isHallucination" => ok(is_hallucination(&a.req::<String>(0)?)),
        "isStopPhrase" => ok(is_stop_phrase(&a.req::<String>(0)?)),
        // micBleedCanceller
        "MicBleedCanceller" => mic_bleed(a),
        // voiceCoach
        "COACH_STEP" => ok(COACH_STEP),
        "COACH_HOLD_S" => ok(COACH_HOLD_S),
        "COACH_STEP_TIMEOUT_S" => ok(COACH_STEP_TIMEOUT_S),
        "classifyRead" => ok(classify_read(a.req(0)?, a.req(1)?, a.opt(2)?)),
        "judgeStep" => ok(judge_step(&a.req(0)?)),
        "buildVoiceFilter" => ok(build_voice_filter(a.req(0)?, &a.req::<Vec<ScaleStep>>(1)?, a.req(2)?)),
        "learnFromSong" => ok(learn_from_song(&a.req(0)?, &a.req::<Vec<SongFrame>>(1)?, &a.req::<String>(2)?, a.req(3)?)),
        "filterReading" => ok(filter_reading(a.req(0)?, &a.req(1)?, a.opt(2)?)),
        // lyrics
        "lyricLines" => ok(lyric_lines(&a.req::<Vec<LyricSegment>>(0)?, &a.or(1, LyricLinesOptions::default())?)),
        "lyricsWithChords" => ok(lyrics_with_chords(&a.req::<Vec<LyricLine>>(0)?, &a.req::<Vec<ChordSpan>>(1)?, a.opt::<Opts>(2)?.and_then(|o| o.gap))?),
        "retimeLine" => ok(retime_line(&a.req(0)?, &a.req::<String>(1)?)),
        "alignLyrics" => ok(align_lyrics(&a.req::<Vec<LyricWord>>(0)?, &a.req::<String>(1)?)),
        "parseLrc" => ok(parse_lrc(&a.opt::<String>(0)?.unwrap_or_default())),
        "lyricTokens" => ok(lyric_tokens(&a.req::<String>(0)?)),
        "fitOfficialLyrics" => ok(fit_official_lyrics(&a.req(0)?, &a.req::<Vec<LyricWord>>(1)?, a.opt::<Opts>(2)?.and_then(|o| o.duration))),
        "lyricsDataLines" => ok(lyrics_data_lines(&a.req(0)?)),
        // drums
        "DRUM_LABELS" => ok(DRUM_LABELS.iter().map(|(k, v)| (k.to_string(), json!(v))).collect::<serde_json::Map<_, _>>()),
        "DrumDetector" => drum_detector(a),
        "estimateTempo" => ok(estimate_tempo(&a.req::<Vec<DrumHit>>(0)?)),
    )
}
