//! Funciones del grupo «arrange» por su nombre en TS (ver PORTING.md): analysis/songExport, leadSheet,
//! noteEdit, pianoPlayable, barCheck, pianoScore, singing, arrange, guitarParts, drumParts, videoTab y
//! karaokeVoice. Lo que en TS es un closure (beatClock, pulseClock, keySpeller, voiceActivity,
//! beatToSeconds) o una clase (SingScorer, VoiceFollower, KaraokeBall, OctaveShift) se prueba con
//! envoltorios con el mismo nombre que en paridad/casos/arrange.mjs.
//! `sig*`: señal sintética descrita en JSON (tonos como en listen y ráfagas de ruido o seno), generada
//! igual que en el archivo de casos y guardada en f32.
use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::{ok, Args};
use crate::analysis::arrange::*;
use crate::analysis::bar_check::*;
use crate::analysis::drum_parts::*;
use crate::analysis::guitar_parts::*;
use crate::analysis::karaoke_voice::*;
use crate::analysis::lead_sheet::*;
use crate::analysis::note_edit::*;
use crate::analysis::piano_playable::*;
use crate::analysis::piano_score::*;
use crate::analysis::singing::*;
use crate::analysis::song_export::*;
use crate::analysis::video_tab::*;
use crate::melody::random::create_rng;
use crate::rutas;
use crate::theory::key::Key;

#[derive(Deserialize)]
struct SigSpec {
    sr: f64,
    n: usize,
    #[serde(default)]
    tones: Vec<Vec<f64>>,
    #[serde(default)]
    bursts: Vec<Vec<f64>>,
    #[serde(default)]
    noise: f64,
    #[serde(default)]
    seed: Option<f64>,
    #[serde(default)]
    drive: f64,
}

fn sig(spec: &SigSpec) -> Vec<f32> {
    let fill = |t: &Vec<f64>, d: &[f64]| -> Vec<f64> { (0..d.len()).map(|i| t.get(i).copied().unwrap_or(d[i])).collect() };
    let tones: Vec<Vec<f64>> = spec.tones.iter().map(|t| fill(t, &[0.0, 0.0, 1.0, 0.5, 0.0, 0.0, 0.0, 0.0, 0.0])).collect();
    let bursts: Vec<Vec<f64>> = spec.bursts.iter().map(|b| fill(b, &[0.0, 0.0, 0.0, 0.0, 0.0])).collect();
    let pi = std::f64::consts::PI;
    let mut rng = create_rng(spec.seed.unwrap_or(1.0));
    let mut ph = vec![0.0f64; tones.len()];
    let mut out = vec![0f32; spec.n];
    for (i, o) in out.iter_mut().enumerate() {
        let t = i as f64 / spec.sr;
        let r = 2.0 * rng.next() - 1.0;
        let mut x = 0.0f64;
        for (k, tone) in tones.iter().enumerate() {
            let (freq, amp, nh, roll, start, decay, vib_rate, vib_cents, stop) = (tone[0], tone[1], tone[2], tone[3], tone[4], tone[5], tone[6], tone[7], tone[8]);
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
        for b in &bursts {
            let (start, amp, decay, freq, stop) = (b[0], b[1], b[2], b[3], b[4]);
            if t < start || (stop > 0.0 && t >= stop) {
                continue;
            }
            let env = amp * (-decay * (t - start)).exp();
            x += if freq > 0.0 { env * (2.0 * pi * freq * (t - start)).sin() } else { env * r };
        }
        if spec.drive > 0.0 {
            x = (spec.drive * x).tanh() / spec.drive.tanh();
        }
        if spec.noise > 0.0 {
            x += spec.noise * r;
        }
        *o = x as f32;
    }
    out
}

fn ident(s: &str) -> String {
    s.to_string()
}

fn pairs<V: serde::Serialize>(list: &[(&str, V)]) -> Result<Value, String> {
    let mut m = Map::new();
    for (k, v) in list {
        m.insert(k.to_string(), serde_json::to_value(v).map_err(|e| e.to_string())?);
    }
    Ok(Value::Object(m))
}

fn op_arg<T: serde::de::DeserializeOwned>(op: &Value, i: usize) -> Result<T, String> {
    serde_json::from_value(op.get(i).cloned().unwrap_or(Value::Null)).map_err(|e| format!("op {i}: {e}"))
}

#[derive(Deserialize)]
struct UpdateJson {
    #[serde(rename = "nowMs")]
    now_ms: f64,
    dt: f64,
    #[serde(rename = "noteMidi", default)]
    note_midi: Option<f64>,
    #[serde(rename = "restMidi")]
    rest_midi: f64,
    scoring: bool,
    #[serde(default)]
    next: Option<NextNote>,
    #[serde(rename = "guideMidi", default)]
    guide_midi: Option<f64>,
}

/// `{ poly }` de las opciones de noteEdit.
fn poly_of(a: &Args, i: usize) -> bool {
    a.raw(i).get("poly").and_then(Value::as_bool).unwrap_or(false)
}

pub fn call(f: &str, a: &Args) -> Option<Result<Value, String>> {
    rutas!(f;
        // songExport
        "beatClockAt" => {
            let c = beat_clock(&a.req::<Vec<TimedBar>>(0)?, a.or(1, 4.0)?);
            ok(a.req::<Vec<f64>>(2)?.iter().map(|&t| c.at(t)).collect::<Vec<_>>())
        },
        "notesToBeats" => ok(notes_to_beats(&a.req::<Vec<TimedNote>>(0)?, &a.req::<Vec<TimedBar>>(1)?, &a.or(2, NotesToBeatsOptions::default())?)),
        "beatNotesToTabEvents" => ok(beat_notes_to_tab_events(&a.req::<Vec<BeatNote>>(0)?, a.or(1, 0.0)?, a.or(2, f64::INFINITY)?, a.or(3, 4.0)?)),
        "chordTrackNotes" => ok(chord_track_notes(&a.req::<Vec<TimedBar>>(0)?, a.or(1, 4.0)?)),
        "drumTrackNotes" => ok(drum_track_notes(&a.req::<Vec<crate::song::drums::DrumPattern>>(0)?, a.or(1, 4.0)?)),
        // leadSheet
        "SHEET_LEVEL_LABEL" => pairs(&SHEET_LEVEL_LABEL),
        "XML_DIVISIONS" => ok(XML_DIVISIONS),
        "XML_TYPE" => ok(Map::from_iter(XML_TYPE.iter().map(|(k, t, d)| (k.to_string(), json!([t, d]))))),
        "XML_KIND" => pairs(&XML_KIND),
        "vocalLine" => {
            let min: Option<f64> = a.raw(1).get("minLength").and_then(Value::as_f64);
            ok(vocal_line(&a.req::<Vec<[f64; 4]>>(0)?, min)?)
        },
        "figures" => ok(figures(a.req(0)?, a.req(1)?, a.req(2)?, a.or(3, false)?)),
        "leadSheet" => ok(lead_sheet(&a.req::<Vec<LineNote>>(0)?, &a.req::<Vec<TimedBar>>(1)?, &a.or(2, LeadSheetOptions::default())?, &ident)),
        "keySpellerOn" => {
            let k: Option<Key> = a.opt(0)?;
            let s = KeySpeller::new(k.as_ref());
            let sig = Map::from_iter(s.signature.iter().map(|(l, v)| (l.as_str().to_string(), json!(v))));
            let spell: Vec<_> = a.req::<Vec<i32>>(1)?.iter().map(|&pc| s.spell(pc)).collect();
            let octave: Vec<f64> = a.req::<Vec<f64>>(2)?.iter().map(|&m| s.octave_of(m, &s.spell((((m % 12.0) + 12.0) % 12.0) as i32))).collect();
            ok(json!({ "fifths": s.fifths, "signature": sig, "spell": spell, "octave": octave }))
        },
        "xmlEscape" => ok(xml_escape(&a.req::<String>(0)?)),
        "leadSheetXml" => ok(lead_sheet_xml(&a.req(0)?, &a.req(1)?)),
        "leadSheetXmlFrom" => {
            let sheet = lead_sheet(&a.req::<Vec<LineNote>>(0)?, &a.req::<Vec<TimedBar>>(1)?, &a.or(2, LeadSheetOptions::default())?, &ident);
            ok(lead_sheet_xml(&sheet, &a.req(3)?))
        },
        // noteEdit
        "DOUBT_CONFIDENCE" => ok(DOUBT_CONFIDENCE),
        "toEditNotes" => ok(to_edit_notes(&a.req::<Vec<Vec<Option<f64>>>>(0)?, &a.or::<Vec<bool>>(1, vec![])?, poly_of(a, 2))),
        "fromEditNotes" => ok(from_edit_notes(&a.req::<Vec<EditNote>>(0)?)),
        "editedNotesFile" => ok(edited_notes_file(&a.req::<Vec<EditNote>>(0)?, &a.req::<String>(1)?, &a.req::<String>(2)?)),
        "parseEditedNotes" => ok(parse_edited_notes(&a.raw(0))),
        "notesHash" => ok(notes_hash(&a.req::<Vec<Vec<f64>>>(0)?)),
        "nextNoteId" => ok(next_note_id(&a.req::<Vec<EditNote>>(0)?)),
        "transposeNote" => ok(transpose_note(&a.req::<Vec<EditNote>>(0)?, a.req(1)?, a.req(2)?)),
        "resizeNote" => ok(resize_note(&a.req::<Vec<EditNote>>(0)?, a.req(1)?, a.req(2)?, poly_of(a, 3))),
        "splitNote" => ok(split_note(&a.req::<Vec<EditNote>>(0)?, a.req(1)?, a.opt(2)?)),
        "mergeWithNext" => ok(merge_with_next(&a.req::<Vec<EditNote>>(0)?, a.req(1)?)),
        "deleteNote" => ok(delete_note(&a.req::<Vec<EditNote>>(0)?, a.req(1)?)),
        "addNote" => ok(add_note(&a.req::<Vec<EditNote>>(0)?, a.req(1)?, a.req(2)?, a.req(3)?, poly_of(a, 4))),
        "setChecked" => ok(set_checked(&a.req::<Vec<EditNote>>(0)?, a.req(1)?, a.req(2)?)),
        "doubtReason" => ok(doubt_reason(&a.req::<Vec<EditNote>>(0)?, a.req(1)?, a.or(2, DOUBT_CONFIDENCE)?, poly_of(a, 3))),
        "doubtReasonAll" => {
            let list = a.req::<Vec<EditNote>>(0)?;
            let (thr, poly) = (a.or(1, DOUBT_CONFIDENCE)?, poly_of(a, 2));
            ok((-1..=list.len() as i64).map(|i| doubt_reason(&list, i as f64, thr, poly)).collect::<Vec<_>>())
        },
        "reviewProgress" => ok(review_progress(&a.req::<Vec<EditNote>>(0)?)),
        "solfegeName" => ok(solfege_name(a.req(0)?)),
        "durationName" => ok(duration_name(a.req(0)?)),
        "notePlace" => ok(note_place(&a.req::<Vec<TimedBar>>(0)?, &a.req(1)?, a.or(2, 4.0)?)),
        "sixteenthAt" => ok(sixteenth_at(&a.req::<Vec<TimedBar>>(0)?, a.req(1)?, a.or(2, 4.0)?)),
        // pianoPlayable
        "HAND_SPAN" => ok(HAND_SPAN),
        "HAND_MAX_NOTES" => ok(HAND_MAX_NOTES),
        "playablePiano" => ok(playable_piano(&a.req::<Vec<[f64; 4]>>(0)?, &a.or(1, PlayableOptions::default())?)),
        "pulseClockAt" => {
            let bars = a.req::<Vec<TimedBar>>(0)?;
            let beats: Option<Vec<f64>> = a.opt(1)?;
            let c = pulse_clock(&bars, beats.as_deref(), a.or(2, 4.0)?, a.or(3, 1.0)?);
            ok(a.req::<Vec<f64>>(4)?.iter().map(|&t| c.at(t)).collect::<Vec<_>>())
        },
        "writtenBars" => ok(written_bars(&a.req::<Vec<TimedBar>>(0)?, a.opt(1)?)),
        // barCheck
        "suspiciousBars" => ok(suspicious_bars(&a.req::<Vec<[f64; 4]>>(0)?, &a.req::<Vec<TimedBar>>(1)?, a.opt::<Key>(2)?.as_ref())),
        // pianoScore
        "pianoSheet" => ok(piano_sheet(&a.req::<Vec<Vec<f64>>>(0)?, &a.req::<Vec<TimedBar>>(1)?, &a.or(2, PianoSheetOptions::default())?, None, &ident)),
        "pianoSheetPulse" => {
            let bars = a.req::<Vec<TimedBar>>(1)?;
            let o: PianoSheetOptions = a.or(2, PianoSheetOptions::default())?;
            let beats: Vec<f64> = a.req(3)?;
            let c = pulse_clock(&bars, Some(&beats), o.beats_per_bar.unwrap_or(4.0), a.or(4, 1.0)?);
            let clock = |t: f64| c.at(t);
            ok(piano_sheet(&a.req::<Vec<Vec<f64>>>(0)?, &bars, &o, Some(&clock), &ident))
        },
        "tripletBeats" => ok(triplet_beats(&a.req::<Vec<f64>>(0)?)),
        "pianoSheetNotes" => ok(piano_sheet_notes(&a.req(0)?)),
        "pianoSheetNotesFrom" => ok(piano_sheet_notes(&piano_sheet(&a.req::<Vec<Vec<f64>>>(0)?, &a.req::<Vec<TimedBar>>(1)?, &a.or(2, PianoSheetOptions::default())?, None, &ident))),
        "pianoSheetXml" => ok(piano_sheet_xml(&a.req(0)?, &a.req(1)?)),
        "pianoSheetXmlFrom" => {
            let sheet = piano_sheet(&a.req::<Vec<Vec<f64>>>(0)?, &a.req::<Vec<TimedBar>>(1)?, &a.or(2, PianoSheetOptions::default())?, None, &ident);
            ok(piano_sheet_xml(&sheet, &a.req(3)?))
        },
        // singing
        "SING_TOLERANCE" => pairs(&SING_TOLERANCE),
        "SING_LEVEL_LABEL" => pairs(&SING_LEVEL_LABEL),
        "RATING_LABEL" => pairs(&RATING_LABEL),
        "pitchErrorCents" => ok(pitch_error_cents(a.req(0)?, a.req(1)?)),
        "noteAt" => ok(note_at(&a.req::<Vec<LineNote>>(0)?, a.req(1)?)),
        "octaveRefs" => ok(octave_refs(&a.req::<Vec<LineNote>>(0)?, a.req(1)?)),
        "foldToRefs" => ok(fold_to_refs(a.req(0)?, &a.req::<Vec<f64>>(1)?)),
        "singPhrases" => ok(sing_phrases(&a.req::<Vec<LineNote>>(0)?, a.or(1, 0.8)?)),
        "ratePhrase" => ok(rate_phrase(a.req(0)?)),
        "singScorerOps" => {
            let line: Vec<LineNote> = a.req(0)?;
            let tol = match a.raw(1) {
                Value::Null => Some(sing_tolerance(SingLevel::Media)),
                v => serde_json::from_value::<SingLevel>(v).ok().map(sing_tolerance),
            };
            let mut s = SingScorer::new(line, tol, a.or(2, 0.1)?);
            let mut out = Vec::new();
            for op in a.req::<Vec<Value>>(3)? {
                out.push(match op.get(0).and_then(Value::as_str).unwrap_or("") {
                    "u" => json!(s.update(op_arg(&op, 1)?, op_arg(&op, 2)?)),
                    "reset" => {
                        s.reset();
                        Value::Null
                    }
                    "acc" => json!(s.phrase_accuracy(op_arg(&op, 1)?)),
                    "at" => json!(s.phrase_at(op_arg(&op, 1)?)),
                    "list" => json!(s.phrase_list()),
                    _ => json!(s.result()),
                });
            }
            ok(json!({ "out": out, "combo": s.combo, "bestCombo": s.best_combo }))
        },
        "singTargets" => {
            let words: Option<Vec<WordSpan>> = a.raw(1).get("words").cloned().map(serde_json::from_value).transpose().map_err(|e| e.to_string())?;
            ok(sing_targets(&a.req::<Vec<LineNote>>(0)?, words.as_deref(), None))
        },
        "voiceActivityAt" => {
            let spec: SigSpec = a.req(0)?;
            let v = VoiceActivity::new(&sig(&spec), spec.sr);
            ok(a.req::<Vec<f64>>(1)?.iter().map(|&t| v.is_voiced(t)).collect::<Vec<_>>())
        },
        "singTargetsSig" => {
            let spec: SigSpec = a.req(1)?;
            let v = VoiceActivity::new(&sig(&spec), spec.sr);
            let f = |t: f64| v.is_voiced(t);
            ok(sing_targets(&a.req::<Vec<LineNote>>(0)?, None, Some(&f)))
        },
        // arrange
        "MELODY_RANGE" => pairs(&MELODY_RANGE),
        "MELODY_SOURCE_LABEL" => pairs(&MELODY_SOURCE_LABEL),
        "skyline" => ok(skyline(&a.req::<Vec<TimedNote4>>(0)?, a.or(1, 0.0)?, a.or(2, true)?)),
        "pickMelody" => ok(pick_melody(&a.req(0)?, a.or(1, 16.0)?)?),
        "fitRange" => ok(fit_range(&a.req::<Vec<Vec<f64>>>(0)?, a.req(1)?, a.req(2)?)),
        "bassLine" => ok(bass_line(&a.req::<Vec<TimedBar>>(0)?, &a.req(1)?)),
        "accompanimentRhythm" => ok(accompaniment_rhythm(&a.req::<Vec<TimedBar>>(0)?, &a.req::<Vec<TimedNote4>>(1)?, a.or(2, 4.0)?)),
        "chordAccompaniment" => ok(chord_accompaniment(&a.req::<String>(0)?, &a.req::<Vec<TimedBar>>(1)?, &a.req::<Vec<Vec<f64>>>(2)?, a.req(3)?, a.or(4, 4.0)?)),
        "beatToSecondsAt" => {
            let bars = a.req::<Vec<TimedBar>>(0)?;
            let bpb = a.or(1, 4.0)?;
            ok(a.req::<Vec<f64>>(2)?.iter().map(|&b| beat_to_seconds(&bars, bpb, b)).collect::<Vec<_>>())
        },
        "pianoArrangement" => {
            let melody: Option<Vec<Line3>> = a.opt(1)?;
            ok(piano_arrangement(&a.req::<Vec<TimedBar>>(0)?, melody.as_deref(), &a.req::<Vec<Vec<f64>>>(2)?, a.or(3, 4.0)?))
        },
        // guitarParts
        "TAB_LEVEL_LABEL" => pairs(&TAB_LEVEL_LABEL),
        "PASSAGE_LABEL" => pairs(&PASSAGE_LABEL),
        "SOLO_LABEL" => pairs(&SOLO_LABEL),
        "GUITAR_ROLE_LABEL" => pairs(&GUITAR_ROLE_LABEL),
        "sigGuitar" => {
            let spec: SigSpec = a.req(0)?;
            ok(transcribe_guitar(&sig(&spec), spec.sr, a.opt(1)?)?)
        },
        "isPowerChord" => ok(is_power_chord(&a.req(0)?)),
        "guitarPassages" => ok(guitar_passages(&a.req::<Vec<GuitarHit>>(0)?, &a.req::<Vec<TimedBar>>(1)?, a.raw(2).get("exactNotes").and_then(Value::as_bool).unwrap_or(false))),
        "guitarVoicing" => ok(guitar_voicing(&a.req::<String>(0)?)),
        "guitarTabEvents" => ok(guitar_tab_events(
            &a.req::<Vec<GuitarHit>>(0)?,
            &a.req::<Vec<TimedBar>>(1)?,
            &a.req::<Vec<PassageKind>>(2)?,
            a.req(3)?,
            a.opt(4)?,
            &a.or(5, TabEventsOptions::default())?
        )),
        "keyScalePcs" => ok(key_scale_pcs(a.req(0)?, a.req(1)?)),
        "hitsFromNotes" => ok(hits_from_notes(&a.req::<Vec<[f64; 4]>>(0)?)),
        "separateGuitars" => ok(separate_guitars(&a.req::<Vec<[f64; 4]>>(0)?, &a.req::<Vec<TimedBar>>(1)?, &a.or(2, SeparateOptions::default())?)?),
        "splitGuitarLayers" => ok(split_guitar_layers(&a.req::<Vec<GuitarHit>>(0)?, &a.req::<Vec<TimedBar>>(1)?)),
        // drumParts
        "sigDrums" => {
            let spec: SigSpec = a.req(0)?;
            ok(transcribe_drums(&sig(&spec), spec.sr))
        },
        "drumBars" => ok(drum_bars(&a.req::<Vec<DrumStroke>>(0)?, &a.req::<Vec<TimedBar>>(1)?, a.or(2, 4.0)?)),
        "drumGrooves" => ok(drum_grooves(&a.req::<Vec<crate::song::drums::DrumPattern>>(0)?, a.or(1, 4.0)?)),
        // videoTab
        "videoTabTuning" => ok(video_tab_tuning(&a.req(0)?)),
        "timedNotesToTabEvents" => ok(timed_notes_to_tab_events(&a.req::<Vec<TimedTabNote>>(0)?, &a.req::<Vec<TimedBar>>(1)?, a.req(2)?, &a.req::<String>(3)?, a.or(4, 0.25)?)),
        "videoTabEvents" => ok(video_tab_events(&a.req(0)?, &a.req::<Vec<TimedBar>>(1)?, a.req(2)?)),
        // karaokeVoice
        "FOLD_SAFE" => ok(FOLD_SAFE),
        "VOICE_HOLD_MS" => ok(VOICE_HOLD_MS),
        "foldReading" => ok(fold_reading(a.req(0)?, a.opt(1)?, &a.req::<Vec<f64>>(2)?, a.or(3, FOLD_SAFE)?)),
        "foldToVoice" => ok(fold_to_voice(a.req(0)?, a.req(1)?)),
        "melodyGuide" => ok(melody_guide(&a.req::<Vec<Vec<f64>>>(0)?, a.req(1)?, a.or(2, 0.12)?, a.or(3, 0.1)?)),
        "followerOps" => {
            let mut fo = VoiceFollower::default();
            let mut out = Vec::new();
            for op in a.req::<Vec<Value>>(0)? {
                fo.feed(op_arg(&op, 0)?, op_arg(&op, 1)?, op_arg(&op, 2)?);
                out.push(json!(fo));
            }
            ok(out)
        },
        "ballOps" => {
            let mut ball = KaraokeBall::new(a.or(0, KaraokeBallOptions::default())?);
            let mut follow = VoiceFollower::default();
            let mut out = Vec::new();
            for op in a.req::<Vec<Value>>(1)? {
                if op.get(0).and_then(Value::as_str) == Some("reset") {
                    ball.reset();
                    out.push(Value::Null);
                    continue;
                }
                let uj: UpdateJson = op_arg(&op, 1)?;
                let reading: Option<f64> = op_arg(&op, 2)?;
                let target: Option<f64> = op_arg(&op, 3)?;
                let tol: f64 = op_arg(&op, 4)?;
                follow.feed(reading, uj.now_ms, target);
                let u = BallUpdate { now_ms: uj.now_ms, dt: uj.dt, note_midi: uj.note_midi, rest_midi: uj.rest_midi, scoring: uj.scoring, next: uj.next, guide_midi: uj.guide_midi };
                let note = uj.note_midi;
                let score = move |p: Option<f64>| matches!((p, note), (Some(p), Some(n)) if (p - n).abs() < tol);
                ball.update(&u, &follow, &score);
                out.push(json!({
                    "y": ball.y, "v": ball.v, "pitch": ball.pitch, "hit": ball.hit, "lock": ball.lock, "mag": ball.mag, "antic": ball.antic,
                    "voiced": ball.voiced, "scoreHit": ball.score_hit, "hitFor": ball.hit_for, "missFor": ball.miss_for,
                    "onBar": note.map(|n| ball.on_bar(n, None)),
                }));
            }
            ok(out)
        },
        "octaveShiftOps" => {
            let mut o = OctaveShift::new(a.or(0, 0.0)?);
            let mut out = Vec::new();
            for op in a.req::<Vec<Value>>(1)? {
                o.feed(op_arg(&op, 0)?, op_arg(&op, 1)?);
                out.push(o.shift());
            }
            ok(out)
        },
    )
}
