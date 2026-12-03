//! theory/* y melody/random por nombre de función de TS.
use serde_json::{json, Value};

use super::{ok, Args};
use crate::melody::random::create_rng;
use crate::rutas;
use crate::theory::chord::*;
use crate::theory::instrument::*;
use crate::theory::interval::*;
use crate::theory::key::*;
use crate::theory::note::*;
use crate::theory::progression::*;
use crate::theory::roman::*;
use crate::theory::scale::*;

pub fn call(f: &str, a: &Args) -> Option<Result<Value, String>> {
    rutas!(f;
        // note
        "note" => ok(note(a.req(0)?, a.or(1, 0)?)),
        "pitch" => ok(pitch(a.req(0)?, a.req(1)?, a.req(2)?)),
        "isPitch" => ok(a.req::<Note>(0)?.is_pitch()),
        "parseNote" => ok(parse_note(&a.req::<String>(0)?)),
        "chroma" => ok(chroma(&a.req(0)?)),
        "toMidi" => ok(to_midi(&a.req(0)?)),
        "toFrequency" => ok(to_frequency(&a.req(0)?, a.or(1, DEFAULT_TUNING_A4)?)),
        "fromMidi" => ok(from_midi(a.req(0)?, a.or(1, false)?)),
        "noteToString" => ok(note_to_string(&a.req(0)?)),
        "noteToAscii" => ok(note_to_ascii(&a.req(0)?)),
        "isEnharmonic" => ok(is_enharmonic(&a.req(0)?, &a.req(1)?)),
        "isSameNote" => ok(is_same_note(&a.req(0)?, &a.req(1)?)),
        "letterIndex" => ok(letter_index(&a.req(0)?)),
        "letterAt" => ok(letter_at(a.req(0)?)),
        // interval
        "interval" => ok(interval(a.req(0)?, a.req(1)?)),
        "fromQuality" => ok(from_quality(a.req(0)?, &a.req::<String>(1)?)?),
        "parseInterval" => ok(parse_interval(&a.req::<String>(0)?)),
        "intervalNumber" => ok(interval_number(&a.req(0)?)),
        "intervalQuality" => ok(interval_quality(&a.req(0)?)),
        "intervalName" => ok(interval_name(&a.req(0)?)),
        "negateInterval" => ok(negate_interval(&a.req(0)?)),
        "addIntervals" => ok(add_intervals(&a.req(0)?, &a.req(1)?)),
        "transpose" => ok(transpose(&a.req(0)?, &a.req(1)?)),
        "intervalBetween" => ok(interval_between(&a.req(0)?, &a.req(1)?)),
        "INTERVALS" => ok(intervals().into_iter().map(|(k, v)| (k.to_string(), json!(v))).collect::<serde_json::Map<_, _>>()),
        // scale
        "scale" => ok(scale(&a.req(0)?, &a.req::<String>(1)?)?),
        "scaleChromas" => ok(scale_chromas(&a.req(0)?)),
        "scaleContains" => ok(scale_contains(&a.req(0)?, &a.req(1)?)),
        "scaleDegreeOf" => ok(scale_degree_of(&a.req(0)?, &a.req(1)?)),
        "scaleNoteAtDegree" => ok(scale_note_at_degree(&a.req(0)?, a.req(1)?)),
        "scaleToString" => ok(scale_to_string(&a.req(0)?)),
        "listScaleTypes" => ok(list_scale_types()),
        // chord
        "chord" => ok(chord(&a.req(0)?, &a.req::<String>(1)?)?),
        "invert" => ok(invert(&a.req(0)?, a.req(1)?)),
        "withBass" => ok(with_bass(&a.req(0)?, &a.req(1)?)),
        "chordSymbol" => ok(chord_symbol(&a.req(0)?)),
        "chordToString" => ok(chord_to_string(&a.req(0)?)),
        "chordLabel" => ok(chord_label(&a.req(0)?)),
        "parseChordSymbol" => ok(parse_chord_symbol(&a.req::<String>(0)?)),
        "detectChords" => ok(detect_chords(&a.req::<Vec<Note>>(0)?)),
        "listChordTypes" => ok(list_chord_types()),
        "voicing" => ok(voicing(&a.req(0)?, a.or(1, 4)?)),
        // key
        "fifths" => ok(fifths(&a.req(0)?)),
        "key" => ok(key(&a.req(0)?, a.req(1)?)),
        "keySignature" => ok(key_signature(&a.req(0)?)),
        "keyAccidentals" => ok(key_accidentals(&a.req(0)?)),
        "keyScale" => ok(key_scale(&a.req(0)?)),
        "relativeKey" => ok(relative_key(&a.req(0)?)),
        "parallelKey" => ok(parallel_key(&a.req(0)?)),
        "diatonicChords" => ok(diatonic_chords(&a.req(0)?, a.or(1, false)?)),
        "keyToString" => ok(key_to_string(&a.req(0)?)),
        "keyContains" => ok(key_contains(&a.req(0)?, &a.req(1)?)),
        // circle
        "circleOfFifths" => ok(circle_of_fifths()),
        "fifthsAway" => ok(fifths_away(&a.req(0)?, a.req(1)?)),
        "positionOfKey" => ok(position_of_key(&a.req(0)?)),
        "neighborKeys" => ok(neighbor_keys(&a.req(0)?)),
        "circleDistance" => ok(circle_distance(&a.req(0)?, &a.req(1)?)),
        "circleToString" => ok(circle_to_string()),
        // roman + harmony
        "chordFromRoman" => ok(chord_from_roman(&a.req(0)?, &a.req::<String>(1)?)),
        "romanNumeralOf" => ok(roman_numeral_of(&a.req(0)?, &a.req(1)?)),
        "progressionFromRomans" => ok(progression_from_romans(&a.req(0)?, &a.req::<Vec<String>>(1)?)),
        "romansFromProgression" => ok(romans_from_progression(&a.req(0)?, &a.req::<Vec<Chord>>(1)?)),
        "chordFunction" => ok(chord_function(&a.req(0)?, &a.req(1)?)),
        "harmonizeNote" => ok(harmonize_note(&a.req(0)?, &a.req(1)?, a.or(2, false)?)),
        "harmonizeMelody" => ok(harmonize_melody(&a.req(0)?, &a.req::<Vec<Note>>(1)?, a.or(2, false)?)),
        "borrowedChords" => ok(borrowed_chords(&a.req(0)?)),
        "secondaryDominants" => ok(secondary_dominants(&a.req(0)?)),
        "voiceLeadingDistance" => ok(voice_leading_distance(&a.req(0)?, &a.req(1)?)),
        // progression
        "PROGRESSION_TEMPLATES" => ok(&*PROGRESSION_TEMPLATES),
        "PRACTICE_TEMPLATE" => ok(&*PRACTICE_TEMPLATE),
        "realizeTemplate" => ok(realize_template(&a.req(0)?, &a.req(1)?)),
        "progressionFrom" => ok(progression_from(&a.req(0)?, &a.req::<Vec<String>>(1)?)),
        "suggestProgressions" => ok(suggest_progressions(&a.req(0)?, &a.or(1, ProgressionFilter::default())?)),
        "progressionGenres" => ok(progression_genres()),
        "detectCadence" => ok(detect_cadence(&a.req(0)?)),
        "explainNextChords" => ok(explain_next_chords(&a.req(0)?)),
        "suggestNextChords" => ok(suggest_next_chords(&a.req(0)?)),
        "progressionToString" => ok(progression_to_string(&a.req(0)?)),
        "FUNCTION_LABEL" => ok(json!({
            "tonic": function_label(TonalFunction::Tonic),
            "subdominant": function_label(TonalFunction::Subdominant),
            "dominant": function_label(TonalFunction::Dominant),
            "other": function_label(TonalFunction::Other),
        })),
        // instrument + chord-shapes
        "degreeSymbol" => ok(degree_symbol(&a.req(0)?)),
        "chordHighlight" => ok(chord_highlight(&a.req(0)?)),
        "scaleHighlight" => ok(scale_highlight(&a.req(0)?)),
        "STRING_INSTRUMENTS" => ok(string_instruments()),
        "getStringInstrument" => ok(get_string_instrument(&a.req::<String>(0)?)),
        "fretChroma" => ok(fret_chroma(&a.req(0)?, a.req(1)?)),
        "fretPitch" => ok(fret_pitch(&a.req(0)?, a.req(1)?, a.or(2, false)?)),
        "findChordShape" => ok(find_chord_shape(&a.req(0)?, &a.req(1)?)),
        "libraryFrets" => ok(library_frets(&a.req::<String>(0)?, a.req(1)?, &a.req::<String>(2)?)),
        "guitarShapesFor" => ok(guitar_shapes_for(a.req(0)?, &a.req::<String>(1)?)),
        "guitarFretsToMidi" => ok(guitar_frets_to_midi(&a.req::<Vec<Option<i32>>>(0)?)),
        "rankGuitarShapes" => ok(rank_guitar_shapes(a.req(0)?, &a.req::<String>(1)?, &a.req::<Vec<i32>>(2)?)),
        "shapeFromFrets" => ok(shape_from_frets(&a.req(0)?, &a.req::<Vec<Option<i32>>>(1)?, &a.req(2)?)),
        "suggestChordShape" => ok(suggest_chord_shape(&a.req(0)?, a.opt(1)?, &a.req::<String>(2)?, &a.req(3)?)),
        // random: la secuencia de un RNG (en TS, createRNG devuelve un objeto con funciones)
        "rngSeq" => {
            let mut r = create_rng(a.or(0, 1.0)?);
            let n: usize = a.req(1)?;
            ok((0..n).map(|_| r.next()).collect::<Vec<_>>())
        },
        "rngOps" => {
            let mut r = create_rng(a.or(0, 1.0)?);
            let w: Vec<f64> = a.req(1)?;
            ok(json!([r.int(-3, 9), r.weighted(&w), r.chance(0.5), r.int(0, 100), r.weighted(&w)]))
        },
    )
}
