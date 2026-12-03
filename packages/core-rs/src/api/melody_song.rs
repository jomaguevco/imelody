//! Funciones del grupo «melody_song» por su nombre en TS (ver PORTING.md).
use serde_json::Value;

use super::Args;

pub fn call(_f: &str, _a: &Args) -> Option<Result<Value, String>> {
    None
}
