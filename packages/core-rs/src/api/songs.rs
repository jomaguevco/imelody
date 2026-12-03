//! Funciones del grupo «songs» por su nombre en TS (ver PORTING.md).
use serde_json::Value;

use super::{ok, Args};
use crate::rutas;
use crate::songs::chord_sheet::*;
use crate::songs::songbook::*;
use crate::songs::structure::*;

pub fn call(f: &str, a: &Args) -> Option<Result<Value, String>> {
    rutas!(f;
        // songbook
        "SONGBOOK" => ok(&*SONGBOOK),
        "parseSectionsText" => ok(parse_sections_text(&a.req::<String>(0)?)),
        "sectionsToText" => ok(sections_to_text(&a.req::<Vec<SongbookSection>>(0)?)),
        "barsFromChordTimes" => ok(bars_from_chord_times(&a.req::<Vec<ChordTime>>(0)?, a.req(1)?, a.or(2, 4.0)?)),
        "timedBars" => ok(timed_bars(&a.req::<Vec<ChordTime>>(0)?, a.req(1)?, a.or(2, 4.0)?)),
        "songChords" => ok(song_chords(&a.req(0)?)),
        "songChordSymbols" => ok(song_chord_symbols(&a.req(0)?)),
        "songTimeline" => ok(song_timeline(&a.req(0)?)),
        "songMelody" => ok(song_melody(&a.req(0)?)?),
        // structure
        "mainProgressions" => ok(main_progressions(&a.req::<Vec<String>>(0)?, a.or(1, 3.0)?)),
        "mainProgression" => ok(main_progression(&a.req::<Vec<String>>(0)?)),
        "simplifyChord" => ok(simplify_chord(&a.req::<String>(0)?)),
        "simplifyBar" => ok(simplify_bar(&a.req::<String>(0)?)),
        "songSections" => ok(song_sections(&a.req::<Vec<String>>(0)?, a.or(1, 4)?)),
        "playableSong" => ok(playable_song(&a.req::<Vec<String>>(0)?)),
        "transposeSymbol" => ok(transpose_symbol(&a.req::<String>(0)?, a.req(1)?)),
        "suggestCapo" => ok(suggest_capo(&a.req::<Vec<String>>(0)?, a.or(1, 7.0)?)),
        // chordSheet
        "normalizeChordSymbol" => ok(normalize_chord_symbol(&a.req::<String>(0)?)),
        "isChordLine" => ok(is_chord_line(&a.req::<String>(0)?)),
        "sectionHeading" => ok(section_heading(&a.req::<String>(0)?)),
        "looksLikeChordPro" => ok(looks_like_chord_pro(&a.req::<String>(0)?)),
        "parseChordPro" => ok(parse_chord_pro(&a.req::<String>(0)?)),
        "parseChordsOverLyrics" => ok(parse_chords_over_lyrics(&a.req::<String>(0)?)),
        "parseChordSheet" => ok(parse_chord_sheet(&a.req::<String>(0)?)),
        "chordSheetChordCount" => ok(chord_sheet_chord_count(&a.req(0)?)),
        "chordLineAbove" => ok(chord_line_above(&a.req(0)?)),
        "chordSheetToText" => ok(chord_sheet_to_text(&a.req(0)?, None)),
        "chordSheetToChordPro" => ok(chord_sheet_to_chord_pro(&a.req(0)?, None)),
        "chordSheetSections" => ok(chord_sheet_sections(&a.req(0)?)),
        // Envoltorios de prueba (paridad/casos/songs.mjs: extra): leer un texto y volver a escribirlo,
        // con los acordes transportados `semis` semitonos (transposeSymbol) si se da.
        "sheetTextRoundTrip" => {
            let sheet = parse_chord_sheet(&a.req::<String>(0)?);
            let semis: Option<f64> = a.opt(1)?;
            let t = semis.map(|n| move |s: &str| transpose_symbol(s, n));
            let tf = t.as_ref().map(|f| f as &dyn Fn(&str) -> String);
            ok((chord_sheet_to_text(&sheet, tf), chord_sheet_to_chord_pro(&sheet, tf), chord_sheet_sections(&sheet), chord_sheet_chord_count(&sheet)))
        },
    )
}
