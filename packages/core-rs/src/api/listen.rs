//! Funciones del grupo «listen» por su nombre en TS (ver PORTING.md): analysis/pitch, listen,
//! songChords, take, pianoPractice y songBleed. Las clases (ChordTracker, ProgressionGate,
//! MelodyTracker, ProgressionPractice, PianoScorer, MicPianoEar, SongBleedGate) se prueban con
//! envoltorios que las crean, las alimentan con una secuencia y devuelven todo lo que respondieron.
//! `synth*`: señal sintética descrita en JSON (senos con armónicos, vibrato, ruido con semilla),
//! generada igual que en paridad/casos/listen.mjs para no meter miles de muestras en los casos.
use serde::Deserialize;
use serde_json::{json, Value};

use super::{ok, Args};
use crate::analysis::listen::*;
use crate::analysis::piano_practice::*;
use crate::analysis::pitch::*;
use crate::analysis::song_bleed::*;
use crate::analysis::song_chords::*;
use crate::analysis::take::*;
use crate::melody::random::create_rng;
use crate::rutas;
use crate::theory::chord::Chord;
use crate::theory::key::Key;

/// Señal sintética: `{ sr, n, tones: [[freq, amp, nh=1, roll=0.5, start=0, decay=0, vibRate=0, vibCents=0, stop=0]], noise, seed, drive }`.
#[derive(Deserialize)]
struct SynthSpec {
    sr: f64,
    n: usize,
    #[serde(default)]
    tones: Vec<Vec<f64>>,
    #[serde(default)]
    noise: f64,
    #[serde(default)]
    seed: Option<f64>,
    #[serde(default)]
    drive: f64,
}

fn synth(spec: &SynthSpec) -> Vec<f32> {
    let tones: Vec<[f64; 9]> = spec
        .tones
        .iter()
        .map(|t| {
            let d = [0.0, 0.0, 1.0, 0.5, 0.0, 0.0, 0.0, 0.0, 0.0];
            std::array::from_fn(|i| t.get(i).copied().unwrap_or(d[i]))
        })
        .collect();
    let pi = std::f64::consts::PI;
    let mut rng = create_rng(spec.seed.unwrap_or(1.0));
    let mut ph = vec![0.0f64; tones.len()];
    let mut out = vec![0f32; spec.n];
    for (i, o) in out.iter_mut().enumerate() {
        let t = i as f64 / spec.sr;
        let mut x = 0.0f64;
        for (k, tone) in tones.iter().enumerate() {
            let [freq, amp, nh, roll, start, decay, vib_rate, vib_cents, stop] = *tone;
            if t < start || (stop > 0.0 && t >= stop) {
                continue;
            }
            let f = if vib_cents != 0.0 { freq * 2f64.powf((vib_cents * (2.0 * pi * vib_rate * t).sin()) / 1200.0) } else { freq };
            ph[k] += (2.0 * pi * f) / spec.sr;
            let env = amp * (-decay * (t - start)).exp();
            let mut g = 1.0;
            let mut h = 1.0;
            while h <= nh {
                x += env * g * (h * ph[k]).sin();
                g *= roll;
                h += 1.0;
            }
        }
        if spec.drive > 0.0 {
            x = (spec.drive * x).tanh() / spec.drive.tanh();
        }
        if spec.noise > 0.0 {
            x += spec.noise * (2.0 * rng.next() - 1.0);
        }
        *o = x as f32;
    }
    out
}

fn to_f64(v: &[f32]) -> Vec<f64> {
    v.iter().map(|&x| x as f64).collect()
}

/// `null` | `"basic"` | `{ key }` → filtro de acordes (en TS: basicChordsFilter o keyChordsFilter(key)).
fn filter_of(v: &Value) -> Result<Option<ChordFilter>, String> {
    match v {
        Value::Null => Ok(None),
        Value::String(s) if s == "basic" => Ok(Some(basic_chords_filter_fn())),
        Value::Object(o) if o.contains_key("key") => {
            let k: Key = serde_json::from_value(o["key"].clone()).map_err(|e| e.to_string())?;
            Ok(Some(key_chords_filter(&k)))
        }
        _ => Err(format!("filtro desconocido: {v}")),
    }
}

fn analyze_opts(a: &Args, i: usize, filter: usize) -> Result<AnalyzeOptions, String> {
    let mut o: AnalyzeOptions = a.or(i, AnalyzeOptions::default())?;
    o.filter = filter_of(&a.raw(filter))?;
    Ok(o)
}

fn op_name(op: &Value) -> &str {
    op.get(0).and_then(Value::as_str).unwrap_or("")
}

fn op_arg<T: serde::de::DeserializeOwned>(op: &Value, i: usize) -> Result<T, String> {
    serde_json::from_value(op.get(i).cloned().unwrap_or(Value::Null)).map_err(|e| format!("op {i}: {e}"))
}

fn op_opt<T: serde::de::DeserializeOwned>(op: &Value, i: usize) -> Result<Option<T>, String> {
    match op.get(i) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => serde_json::from_value(v.clone()).map(Some).map_err(|e| format!("op {i}: {e}")),
    }
}

fn f32s(v: Vec<f32>) -> Vec<f64> {
    to_f64(&v)
}

pub fn call(f: &str, a: &Args) -> Option<Result<Value, String>> {
    rutas!(f;
        // pitch
        "estimatePitch" => ok(estimate_pitch(&a.req::<Vec<f64>>(0)?, a.req(1)?, &a.or(2, DEFAULT_PITCH_RANGE)?)),
        // listen
        "basicChordsFilter" => ok(basic_chords_filter(a.req(0)?, &a.req::<String>(1)?)),
        "LISTEN_PROFILES" => ok(LISTEN_PROFILES.iter().map(|(_, k, p)| (k.to_string(), json!(p))).collect::<serde_json::Map<_, _>>()),
        "profileOf" => ok(profile_of(a.opt(0)?)),
        "magnitudeSpectrum" => ok(magnitude_spectrum(&a.req::<Vec<f64>>(0)?)?),
        "recommendedFrameSize" => ok(recommended_frame_size(a.req(0)?)),
        "chordFromPitchWeights" => ok(chord_from_pitch_weights(&a.req::<Vec<f64>>(0)?, a.opt(1)?, &a.or(2, PitchWeightsOptions::default())?)),
        "analyzeFrame" => ok(analyze_frame(&a.req::<Vec<f64>>(0)?, a.req(1)?, &a.or(2, AnalyzeOptions::default())?)?),
        "soloNote" => ok(solo_note(&a.req(0)?)),
        "spellPitchClass" => ok(spell_pitch_class(a.req(0)?, a.opt::<Key>(1)?.as_ref())),
        "candidateToChord" => ok(candidate_to_chord(&a.req(0)?, a.opt::<Key>(1)?.as_ref())?),
        "PROGRESSION_HOLD_MS" => ok(PROGRESSION_HOLD_MS),
        "checkAgainstChord" => ok(check_against_chord(&a.req(0)?, &a.req::<Vec<HeardNote>>(1)?, a.or(2, EXTRA_MIN_STRENGTH)?)),
        "chordsWithNote" => ok(chords_with_note(a.req(0)?, &a.req::<Vec<Chord>>(1)?)),
        "judgeMelodyNote" => ok(judge_melody_note(a.req(0)?, &a.req(1)?, &a.req(2)?)),
        "estimateKeyFromChords" => ok(estimate_key_from_chords(&a.req::<Vec<Chord>>(0)?)),
        // songChords
        "onsetEnvelope" => ok(f32s(onset_envelope(&a.req::<Vec<f32>>(0)?, a.req(1)?, a.or(2, 0.01)?))),
        "trackBeats" => ok(track_beats(&a.req::<Vec<f32>>(0)?, a.or(1, f64::NAN)?, a.or(2, f64::NAN)?, a.or(3, f64::NAN)?)),
        "songTuning" => ok(song_tuning(&a.req::<Vec<TuningSample>>(0)?)),
        "noteChromaAt" => {
            #[derive(Deserialize)]
            struct Cursor { i: usize }
            let mut c = a.req::<Cursor>(2)?.i;
            ok(note_chroma_at(&a.req::<Vec<[f64; 4]>>(0)?, a.req(1)?, &mut c, a.or(3, 0.1)?))
        },
        "regularBeats" => ok(regular_beats(a.req(0)?, a.or(1, 0.5)?)),
        "keyFromChroma" => ok(key_from_chroma(&a.req::<Vec<f64>>(0)?)),
        "chordsFromAudio" => ok(chords_from_audio(&a.req::<Vec<ChromaFrame>>(0)?, &a.req::<Vec<f64>>(1)?, &a.or(2, AudioChordOptions::default())?)),
        "barChordSegments" => ok(bar_chord_segments(&a.req::<Vec<AudioBar>>(0)?, &|s: &str| s.to_string())),
        "neuralMeter" => ok(neural_meter(&a.req::<Vec<f64>>(0)?, &a.req::<Vec<f64>>(1)?, a.or(2, 4)?)),
        // take
        "takeBeats" => {
            let t: Value = a.req(0)?;
            ok(take_beats(t["bars"].as_f64().unwrap_or(f64::NAN), t["beatsPerBar"].as_f64().unwrap_or(f64::NAN)))
        },
        "msToBeat" => ok(ms_to_beat(a.req(0)?, a.req(1)?, a.req(2)?)),
        "quantizeBeat" => ok(quantize_beat(a.req(0)?, a.req(1)?)),
        "closeChordLengths" => ok(close_chord_lengths(&a.req::<Vec<TakeChord>>(0)?, a.req(1)?)),
        "closeNoteLengths" => ok(close_note_lengths(&a.req::<Vec<TakeNote>>(0)?, a.req(1)?, a.or(2, 2.0)?)),
        "quantizeTake" => ok(quantize_take(&a.req(0)?, a.req(1)?)),
        "chordAtBeat" => ok(chord_at_beat(&a.req::<Vec<TakeChord>>(0)?, a.req(1)?)),
        "uniformTakeChords" => ok(uniform_take_chords(&a.req::<Vec<PlayedChord>>(0)?, a.req(1)?, a.req(2)?)),
        // pianoPractice
        "PIANO_GRADE_LABEL" => ok(json!({
            "perfecto": piano_grade_label(PianoGrade::Perfecto),
            "genial": piano_grade_label(PianoGrade::Genial),
            "bien": piano_grade_label(PianoGrade::Bien),
            "fallo": piano_grade_label(PianoGrade::Fallo),
        })),

        // ---- envoltorios (extra en paridad/casos/listen.mjs) ----
        "keyChordsFilterOn" => {
            let filt = key_chords_filter(&a.req(0)?);
            let pairs: Vec<(i32, String)> = a.req(1)?;
            ok(pairs.iter().map(|(r, t)| filt(*r, t)).collect::<Vec<_>>())
        },
        "chordFromPitchWeightsFiltered" => {
            let opts = PitchWeightsOptions { key: a.opt(2)?, filter: filter_of(&a.raw(3))? };
            ok(chord_from_pitch_weights(&a.req::<Vec<f64>>(0)?, a.opt(1)?, &opts))
        },
        "synth" => ok(f32s(synth(&a.req(0)?))),
        "synthPitch" => {
            let s = to_f64(&synth(&a.req(0)?));
            let ends: Vec<usize> = a.req(1)?;
            let len: usize = a.req(2)?;
            let sr = a.req::<SynthSpec>(0)?.sr;
            let range = a.or(3, DEFAULT_PITCH_RANGE)?;
            ok(ends.iter().map(|&e| estimate_pitch(&s[e.saturating_sub(len)..e], sr, &range)).collect::<Vec<_>>())
        },
        "synthSpectrum" => ok(magnitude_spectrum(&to_f64(&synth(&a.req(0)?)))?),
        "synthOnset" => {
            let spec: SynthSpec = a.req(0)?;
            ok(f32s(onset_envelope(&synth(&spec), spec.sr, a.or(1, 0.01)?)))
        },
        "synthBeats" => {
            let spec: SynthSpec = a.req(0)?;
            let hop: f64 = a.req(1)?;
            let env = onset_envelope(&synth(&spec), spec.sr, hop);
            ok(track_beats(&env, hop, a.req(2)?, spec.n as f64 / spec.sr))
        },
        "synthAnalyze" => {
            let spec: SynthSpec = a.req(0)?;
            let s = to_f64(&synth(&spec));
            let size: usize = a.req(1)?;
            let ends: Vec<usize> = a.req(2)?;
            let opts = analyze_opts(a, 3, 4)?;
            let mut out = Vec::new();
            for e in ends {
                out.push(analyze_frame(&s[e.saturating_sub(size)..e], spec.sr, &opts)?);
            }
            ok(out)
        },
        "synthListen" => {
            let spec: SynthSpec = a.req(0)?;
            let s = to_f64(&synth(&spec));
            let size: usize = a.req(1)?;
            let hop: usize = a.req(2)?;
            let aopts = analyze_opts(a, 3, 6)?;
            let mut tracker = ChordTracker::new(a.or(4, TrackerOptions::default())?);
            let mut uopts: UpdateOptions = a.or(5, UpdateOptions::default())?;
            uopts.filter = filter_of(&a.raw(6))?;
            let mut gate = ProgressionGate::new(a.or(7, PROGRESSION_HOLD_MS)?);
            let mut melody = MelodyTracker::new();
            let mut out = Vec::new();
            let mut end = size;
            while end <= s.len() {
                let frame = analyze_frame(&s[end - size..end], spec.sr, &aopts)?;
                let t = (end as f64 / spec.sr) * 1000.0;
                let state = tracker.update(&frame, t, &uopts);
                let g = gate.update(&frame, &state, t, uopts.instrument);
                let m = melody.update(&frame, t);
                out.push(json!({ "s": state, "g": g, "m": m, "o": melody.last_note_onset_ms }));
                end += hop;
            }
            ok(out)
        },
        "trackerOps" => {
            let mut tracker = ChordTracker::new(a.or(0, TrackerOptions::default())?);
            let ops: Vec<Value> = a.req(1)?;
            let mut out = Vec::new();
            for op in &ops {
                match op_name(op) {
                    "forget" => { tracker.forget_last_commit(); out.push(Value::Null) },
                    "reset" => { tracker.reset(); out.push(Value::Null) },
                    _ => {
                        let mut u: UpdateOptions = op_opt(op, 3)?.unwrap_or_default();
                        u.filter = filter_of(&op.get(4).cloned().unwrap_or(Value::Null))?;
                        out.push(json!(tracker.update(&op_arg(op, 1)?, op_arg(op, 2)?, &u)));
                    }
                }
            }
            ok(out)
        },
        "gateOps" => {
            let mut gate = ProgressionGate::new(a.or(0, PROGRESSION_HOLD_MS)?);
            let ops: Vec<Value> = a.req(1)?;
            let mut out = Vec::new();
            for op in &ops {
                match op_name(op) {
                    "forget" => { gate.forget_last_commit(); out.push(Value::Null) },
                    "reset" => { gate.reset(); out.push(Value::Null) },
                    _ => {
                        // [_, frame, t, chord|null, belowFloor]: el estado del tracker se resume en lo que mira la puerta.
                        let state = TrackerState {
                            chord: op_opt(op, 3)?,
                            alternatives: vec![],
                            commit: None,
                            commit_notes: vec![],
                            commit_onset_ms: 0.0,
                            confirming: 0.0,
                            onset: false,
                            below_floor: op_opt(op, 4)?.unwrap_or(false),
                            heard: vec![],
                        };
                        out.push(json!(gate.update(&op_arg(op, 1)?, &state, op_arg(op, 2)?, op_opt(op, 5)?)));
                    }
                }
            }
            ok(out)
        },
        "melodyOps" => {
            let mut m = MelodyTracker::new();
            let ops: Vec<Value> = a.req(0)?;
            let mut out = Vec::new();
            for op in &ops {
                if op_name(op) == "reset" {
                    m.reset();
                    out.push(Value::Null);
                } else {
                    let r = m.update(&op_arg(op, 1)?, op_arg(op, 2)?);
                    out.push(json!([r, m.last_note_onset_ms]));
                }
            }
            ok(out)
        },
        "practiceOps" => {
            let mut p = ProgressionPractice::new(a.req(0)?);
            let ops: Vec<(Vec<HeardNote>, bool, f64)> = a.req(1)?;
            let mut frames = Vec::new();
            for (heard, onset, t) in &ops {
                frames.push(p.update(heard, *onset, *t)?);
            }
            ok(json!({ "frames": frames, "stats": p.stats() }))
        },
        "pianoScorerOps" => {
            let mut s = PianoScorer::new(a.req(0)?);
            let ops: Vec<Value> = a.req(1)?;
            let mut out = Vec::new();
            for op in &ops {
                out.push(match op_name(op) {
                    "press" => json!(s.press_at(op_arg(op, 1)?, op_arg(op, 2)?, op_opt(op, 3)?.unwrap_or(false))),
                    "advance" => json!(s.advance(op_arg(op, 1)?)),
                    "wrong" => { s.wrong_while_waiting(); Value::Null },
                    "complete" => json!(s.complete_waiting(op_arg(op, 1)?)),
                    "done" => json!(s.done()),
                    _ => json!(s.result()),
                });
            }
            ok(json!({ "out": out, "score": s.score, "combo": s.combo, "bestCombo": s.best_combo, "wrong": s.wrong }))
        },
        "micEarOps" => {
            let mut ear = MicPianoEar::new();
            let ops: Vec<Value> = a.req(0)?;
            let mut out = Vec::new();
            for op in &ops {
                if op_name(op) == "reset" {
                    ear.reset();
                    out.push(Value::Null);
                } else {
                    let app: Vec<i32> = op_opt(op, 3)?.unwrap_or_default();
                    out.push(json!(ear.hear(&op_arg(op, 1)?, op_arg(op, 2)?, &app)));
                }
            }
            ok(out)
        },
        "bleedOps" => {
            let mut g = SongBleedGate::new(a.or(0, 16)?, a.or(1, 2.0)?, a.or(2, 0.2)?);
            let ops: Vec<Value> = a.req(3)?;
            let mut out = Vec::new();
            for op in &ops {
                match op_name(op) {
                    "ref" => {
                        let spec: SynthSpec = op_arg(op, 1)?;
                        g.push_reference(&synth(&spec), spec.sr)?;
                        out.push(Value::Null);
                    }
                    "reset" => { g.reset(); out.push(Value::Null) },
                    _ => {
                        let spec: SynthSpec = op_arg(op, 1)?;
                        out.push(json!(g.judge(&synth(&spec), spec.sr, op_arg(op, 2)?)?));
                    }
                }
            }
            ok(out)
        },
        "noteChromaAtCursor" => {
            let notes: Vec<[f64; 4]> = a.req(0)?;
            let ts: Vec<f64> = a.req(1)?;
            let mut c = 0usize;
            let mut out = Vec::new();
            for t in ts {
                let ch = note_chroma_at(&notes, t, &mut c, a.or(2, 0.1)?);
                out.push(json!({ "chroma": ch, "cursor": c }));
            }
            ok(out)
        },
    )
}
