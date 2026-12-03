//! Funciones del grupo «tab» por su nombre en TS (ver PORTING.md).
use serde_json::Value;

use super::{ok, Args};
use crate::rutas;
use crate::tab::exercises::*;
use crate::tab::tab::*;

pub fn call(f: &str, a: &Args) -> Option<Result<Value, String>> {
    rutas!(f;
        "TUNINGS" => ok(&*TUNINGS),
        "tuningById" => ok(tuning_by_id(&a.req::<String>(0)?)),
        "fingerTab" => ok(finger_tab(&a.req::<Vec<TabEvent>>(0)?, &a.req(1)?, &a.or(2, TabOptions::default())?)),
        "bestOctaveShift" => ok(best_octave_shift(&a.req::<Vec<TabEvent>>(0)?, &a.req(1)?, &a.or(2, TabOptions::default())?)),
        "tabToText" => ok(tab_to_text(&a.req::<Vec<TabColumn>>(0)?, &a.req(1)?, &a.or(2, TabTextOptions::default())?)?),
        "parseTabText" => ok(parse_tab_text(&a.req::<String>(0)?, a.opt::<Tuning>(1)?.as_ref())?),
        "tabExercises" => ok(tab_exercises()),
    )
}
