//! Funciones del grupo «melody_song» (melody/generator.ts, song/drums.ts, song/song.ts) por su nombre en TS.
use serde_json::{json, Value};

use super::{ok, Args};
use crate::melody::generator::*;
use crate::rutas;
use crate::song::drums::*;
use crate::song::song::*;
use crate::theory::chord::Chord;
use crate::theory::key::key_scale;
use crate::theory::roman::progression_from_romans;

pub fn call(f: &str, a: &Args) -> Option<Result<Value, String>> {
    rutas!(f;
        // melody/generator
        "generateMelody" => ok(generate_melody(&a.req(0)?)),
        "transposeMotif" => ok(transpose_motif(&a.req::<Vec<MelodyNote>>(0)?, a.req(1)?)),
        "invertMotif" => ok(invert_motif(&a.req::<Vec<MelodyNote>>(0)?)),
        "retrogradeMotif" => ok(retrograde_motif(&a.req::<Vec<MelodyNote>>(0)?)),
        "scaleTime" => ok(scale_time(&a.req::<Vec<MelodyNote>>(0)?, a.req(1)?)),
        // song/drums
        "DRUM_VOICES" => ok(DRUM_VOICES),
        "STEPS_PER_BEAT" => ok(STEPS_PER_BEAT),
        "DRUM_PRESETS" => ok(&*DRUM_PRESETS),
        "createDrumPattern" => ok(create_drum_pattern(a.req(0)?)),
        "cloneDrumPattern" => ok(clone_drum_pattern(&a.req(0)?)),
        "hasDrumHit" => ok(has_drum_hit(&a.req(0)?, &a.req::<String>(1)?, a.req(2)?)),
        "toggleDrumHit" => ok(toggle_drum_hit(&a.req(0)?, &a.req::<String>(1)?, a.req(2)?)),
        "isDrumPatternEmpty" => ok(is_drum_pattern_empty(&a.req(0)?)),
        "resizeDrumPattern" => ok(resize_drum_pattern(&a.req(0)?, a.req(1)?)),
        "drumHits" => ok(drum_hits(&a.req(0)?, a.req(1)?)),
        // song/song
        "reseedIds" => ok(reseed_ids(&a.req(0)?)),
        "createSong" => ok(create_song(&a.req(0)?)),
        "createSection" => ok(create_section(&a.req::<String>(0)?, a.opt::<String>(1)?.as_deref())),
        "addSection" => ok(add_section(&a.req(0)?, &a.req(1)?)),
        "setSectionChords" => ok(set_section_chords(&a.req(0)?, &a.req::<Vec<Chord>>(1)?, a.or(2, 4.0)?)),
        "sectionBeats" => ok(section_beats(&a.req(0)?)),
        "songBeats" => ok(song_beats(&a.req(0)?)),
        "songSeconds" => ok(song_seconds(&a.req(0)?)),
        "sectionKey" => ok(section_key(&a.req(0)?, &a.req(1)?)),
        "sectionProgression" => ok(section_progression(&a.req(0)?, &a.req(1)?)),
        "arrangedSections" => ok(arranged_sections(&a.req(0)?)),
        "updateSection" => ok(update_section(&a.req(0)?, &a.req(1)?)),
        "removeSection" => ok(remove_section(&a.req(0)?, &a.req::<String>(1)?)),
        "duplicateSection" => ok(duplicate_section(&a.req(0)?, &a.req::<String>(1)?)),
        "moveInArrangement" => ok(move_in_arrangement(&a.req(0)?, a.req(1)?, a.req(2)?)),
        "removeFromArrangement" => ok(remove_from_arrangement(&a.req(0)?, a.req(1)?)),
        "appendToArrangement" => ok(append_to_arrangement(&a.req(0)?, &a.req::<String>(1)?)),
        "serializeSong" => ok(serialize_song(&a.req(0)?)),
        "deserializeSong" => ok(deserialize_song(&a.req::<String>(0)?)?),
        // Envoltorios de las pruebas (ver `extra` en paridad/casos/melody_song.mjs).
        "songScript" => song_script(&a.req(0)?, &a.req::<Vec<Vec<Value>>>(1)?),
        "toggleSeq" => {
            let mut p = create_drum_pattern(a.req(0)?);
            let mut trazas = Vec::new();
            for (v, s) in a.req::<Vec<(String, f64)>>(1)? {
                p = toggle_drum_hit(&p, &v, s);
                trazas.push(has_drum_hit(&p, &v, s));
                trazas.push(is_drum_pattern_empty(&p));
            }
            ok(json!({
                "p": p, "trazas": trazas, "hits": drum_hits(&p, a.req(2)?),
                "resized": resize_drum_pattern(&p, 12.0), "clone": clone_drum_pattern(&p),
            }))
        },
        "motifChain" => {
            let m = a.req::<Vec<MelodyNote>>(0)?;
            ok(scale_time(&retrograde_motif(&invert_motif(&transpose_motif(&m, a.req(1)?))), a.req(2)?))
        },
    )
}

/// Guion de canción: crea, añade secciones, duplica, mueve… y devuelve el resultado y sus derivados.
fn song_script(params: &SongParams, ops: &[Vec<Value>]) -> Result<Value, String> {
    let arg = |op: &[Value], i: usize| Args(op).req::<Value>(i);
    let mut s = create_song(params);
    for op in ops {
        let a = Args(&op[1..]);
        let t: String = Args(op).req(0)?;
        let idx = |a: &Args, i| -> Result<Option<usize>, String> {
            let x: f64 = a.req(i)?;
            Ok((x >= 0.0 && x.fract() == 0.0).then_some(x as usize))
        };
        let id_at = |s: &Song, i: Option<usize>| i.and_then(|i| s.sections.get(i)).map_or("nope".to_string(), |x| x.id.clone());
        let sec_at = |s: &Song, i: Option<usize>| i.and_then(|i| s.sections.get(i)).cloned();
        match t.as_str() {
            "sec" => {
                let mut sec = create_section(&a.req::<String>(0)?, a.opt::<String>(1)?.as_deref());
                if let Some(romans) = a.opt::<Vec<String>>(2)? {
                    sec = set_section_chords(&sec, &progression_from_romans(&s.key, &romans), a.or(3, 4.0)?);
                }
                s = add_section(&s, &sec);
            }
            "dup" => s = duplicate_section(&s, &id_at(&s, idx(&a, 0)?)),
            "move" => s = move_in_arrangement(&s, a.req(0)?, a.req(1)?),
            "rmArr" => s = remove_from_arrangement(&s, a.req(0)?),
            "append" => s = append_to_arrangement(&s, &id_at(&s, idx(&a, 0)?)),
            "rm" => s = remove_section(&s, &id_at(&s, idx(&a, 0)?)),
            "key" | "drums" | "lyrics" | "melody" => {
                if let Some(mut sec) = sec_at(&s, idx(&a, 0)?) {
                    match t.as_str() {
                        "key" => sec.key = Some(a.req(1)?),
                        "drums" => sec.drums = Some(DRUM_PRESETS[a.req::<usize>(1)?].pattern.clone()),
                        "lyrics" => sec.lyrics = Some(a.req(1)?),
                        _ => {
                            let progression = section_progression(&s, &sec);
                            let opts = MelodyOptions {
                                scale: key_scale(&section_key(&s, &sec)),
                                progression: Some(progression),
                                bars: None,
                                beats_per_bar: None,
                                center_octave: None,
                                range: None,
                                density: None,
                                stepwise_bias: None,
                                contour: None,
                                seed: Some(a.req(1)?),
                            };
                            sec.melodies.push(generate_melody(&opts));
                        }
                    }
                    s = update_section(&s, &sec);
                }
            }
            "roundtrip" => s = deserialize_song(&serialize_song(&s))?,
            _ => return Err(format!("operación desconocida: {}", arg(op, 0)?)),
        }
    }
    ok(json!({
        "song": s,
        "json": serialize_song(&s),
        "beats": song_beats(&s),
        "seconds": song_seconds(&s),
        "arranged": arranged_sections(&s).iter().map(|x| x.id.clone()).collect::<Vec<_>>(),
        "romans": s.sections.iter().map(|x| section_progression(&s, x).romans).collect::<Vec<_>>(),
    }))
}
