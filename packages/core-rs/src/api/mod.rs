//! Todas las funciones públicas por su nombre en TS, con argumentos y resultado en JSON.
//! Un argumento ausente o `null` cuenta como `undefined` de JS (parámetro por defecto).
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;

mod arrange;
mod dsp;
mod listen;
mod melody_song;
mod score;
mod songs;
mod tab;
mod theory;

pub struct Args<'a>(pub &'a [Value]);

impl<'a> Args<'a> {
    pub fn req<T: DeserializeOwned>(&self, i: usize) -> Result<T, String> {
        let v = self.0.get(i).cloned().unwrap_or(Value::Null);
        serde_json::from_value(v).map_err(|e| format!("argumento {i}: {e}"))
    }
    pub fn opt<T: DeserializeOwned>(&self, i: usize) -> Result<Option<T>, String> {
        match self.0.get(i) {
            None | Some(Value::Null) => Ok(None),
            Some(v) => serde_json::from_value(v.clone()).map(Some).map_err(|e| format!("argumento {i}: {e}")),
        }
    }
    pub fn or<T: DeserializeOwned>(&self, i: usize, def: T) -> Result<T, String> {
        Ok(self.opt(i)?.unwrap_or(def))
    }
    pub fn raw(&self, i: usize) -> Value {
        self.0.get(i).cloned().unwrap_or(Value::Null)
    }
}

pub fn ok<T: Serialize>(v: T) -> Result<Value, String> {
    serde_json::to_value(v).map_err(|e| e.to_string())
}

/// Cada módulo devuelve `None` si la función no es suya.
type Modulo = fn(&str, &Args) -> Option<Result<Value, String>>;
const MODULOS: &[Modulo] = &[theory::call, melody_song::call, tab::call, listen::call, dsp::call, score::call, songs::call, arrange::call];

pub fn call(nombre: &str, args: &[Value]) -> Result<Value, String> {
    let a = Args(args);
    for m in MODULOS {
        if let Some(r) = m(nombre, &a) {
            return r;
        }
    }
    Err(format!("función desconocida: {nombre}"))
}

/// `rutas!(f; "nombre" => cuerpo, …)`: cada cuerpo devuelve Result<Value, String>.
#[macro_export]
macro_rules! rutas {
    ($f:expr; $($name:literal => $body:expr),* $(,)?) => {
        match $f {
            $($name => Some((|| -> Result<serde_json::Value, String> { $body })()),)*
            _ => None,
        }
    };
}
