//! El cerebro de Lyra: Claude en streaming, con las mismas opciones que la versión de Electron
//! (apps/desktop/assistant.cjs): lo más barato que responde bien a preguntas sencillas de música. Claude
//! Haiku 5.5 (modelo en lyraBrain.cjs), esfuerzo bajo, velocidad normal y el prompt y las herramientas en
//! caché. Las claves nunca llegan a la página.
//!
//! Nuevo: cada consulta se apunta en `lyra-costos.jsonl` (tokens y costo en dólares), para medir cuánto
//! cuesta Lyra de verdad antes de decidir dónde más usar Claude.
use crate::claves;
use futures_util::StreamExt;
use serde_json::{json, Value};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use tauri::{AppHandle, Emitter, Manager};

const API: &str = "https://api.anthropic.com/v1/messages";
const VERSION_API: &str = "2026-10-21";

struct Cerebro {
    model: String,
    system: String,
    tools: Value,
}

fn cerebro() -> &'static Cerebro {
    static C: OnceLock<Cerebro> = OnceLock::new();
    C.get_or_init(|| {
        let v: Value = serde_json::from_str(include_str!("cerebro.json")).expect("cerebro.json válido");
        Cerebro {
            model: v["model"].as_str().unwrap_or_default().to_string(),
            system: v["system"].as_str().unwrap_or_default().to_string(),
            tools: v["tools"].clone(),
        }
    })
}

pub fn datos(app: &AppHandle) -> PathBuf {
    app.state::<crate::Rutas>().datos.clone()
}

pub fn log_error(dir: &Path, donde: &str, e: &str) {
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(dir.join("dyli-errors.log")) {
        let _ = writeln!(f, "{} {donde}: {e}", chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true));
    }
}

/* ---------------- Claves ---------------- */

#[tauri::command]
pub fn assistant_status(app: AppHandle) -> Value {
    let dir = datos(&app);
    let k = claves::leer(&dir);
    json!({
        "anthropic": !k.anthropic.is_empty(),
        "eleven": !k.eleven.is_empty(),
        "voice": !k.voice_id.is_empty(),
        "encryption": claves::cifrado_disponible(&dir),
    })
}

#[tauri::command]
pub fn assistant_set_keys(app: AppHandle, patch: Value) -> Result<Value, String> {
    let dir = datos(&app);
    if !claves::cifrado_disponible(&dir) {
        return Err("Windows no permite guardar claves cifradas en este equipo.".into());
    }
    let k = claves::actualizar(
        &dir,
        patch.get("anthropic").and_then(Value::as_str),
        patch.get("eleven").and_then(Value::as_str),
    )?;
    Ok(json!({ "anthropic": !k.anthropic.is_empty(), "eleven": !k.eleven.is_empty(), "voice": !k.voice_id.is_empty() }))
}

/* ---------------- Costo ---------------- */

fn n(u: &Value, campo: &str) -> u64 {
    u.get(campo).and_then(Value::as_u64).unwrap_or(0)
}

/// Precio en dólares por millón de tokens: (entrada, salida, escribir caché 5 min, leer caché).
/// Fuente: platform.claude.com/docs. Claude Haiku 5.5 tiene dos tarifas según el largo del prompt (todo lo
/// que entra: nuevo, escrito en caché y leído de caché): hasta 100.000 tokens, 0,10 / 0,50; más largo,
/// 0,50 / 2,50. La caché cuesta 1,25× al escribirla y 0,1× al leerla. Un modelo que no está aquí se
/// apunta sin costo (y se nombra).
pub fn precio(modelo: &str, prompt: u64) -> Option<[f64; 4]> {
    let (entrada, salida) = if modelo.starts_with("claude-haiku-5-5") {
        if prompt <= 100_000 { (0.10, 0.50) } else { (0.50, 2.50) }
    } else if modelo.starts_with("claude-opus-5-5") {
        (4.0, 20.0)
    } else {
        return None;
    };
    Some([entrada, salida, entrada * 1.25, entrada * 0.1])
}

/// Costo de una respuesta.
pub fn costo(modelo: &str, u: &Value) -> Option<f64> {
    let t = [n(u, "input_tokens"), n(u, "output_tokens"), n(u, "cache_creation_input_tokens"), n(u, "cache_read_input_tokens")];
    let p = precio(modelo, t[0] + t[2] + t[3])?;
    Some(t.iter().zip(p).map(|(t, p)| *t as f64 * p / 1e6).sum())
}

/// La línea que se apunta por consulta en `lyra-costos.jsonl`.
pub fn registro(request_id: i64, modelo: &str, uso: &Value, ms: u128) -> Value {
    let mut linea = json!({
        "fecha": chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
        "consulta": request_id,
        "modelo": modelo,
        "entrada": n(uso, "input_tokens"),
        "salida": n(uso, "output_tokens"),
        "cache_escrita": n(uso, "cache_creation_input_tokens"),
        "cache_leida": n(uso, "cache_read_input_tokens"),
        "usd": costo(modelo, uso).map_or(0.0, |c| (c * 1e7).round() / 1e7),
        "ms": ms,
    });
    if costo(modelo, uso).is_none() {
        linea["sin_tarifa"] = json!(modelo);
    }
    linea
}

fn apuntar_costo(dir: &Path, linea: &Value) {
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(dir.join("lyra-costos.jsonl")) {
        let _ = writeln!(f, "{linea}");
    }
}

/// Resumen de lo gastado: hoy, este mes y en total (lee `lyra-costos.jsonl`).
#[tauri::command]
pub fn assistant_costs(app: AppHandle) -> Value {
    let texto = std::fs::read_to_string(datos(&app).join("lyra-costos.jsonl")).unwrap_or_default();
    let hoy = chrono::Utc::now().format("%Y-%m-%d").to_string();
    let mes = &hoy[..7];
    let mut r = [(0u64, 0.0f64); 3];
    for l in texto.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()) {
        let f = l["fecha"].as_str().unwrap_or("");
        let usd = l["usd"].as_f64().unwrap_or(0.0);
        for (i, ok) in [f.starts_with(&hoy), f.starts_with(mes), true].into_iter().enumerate() {
            if ok {
                r[i].0 += 1;
                r[i].1 += usd;
            }
        }
    }
    let p = |(c, u): (u64, f64)| json!({ "consultas": c, "usd": (u * 1e4).round() / 1e4 });
    json!({ "hoy": p(r[0]), "mes": p(r[1]), "total": p(r[2]) })
}

/* ---------------- Chat en streaming ---------------- */

/// Arma la respuesta completa a partir de los eventos del stream (lo que en el SDK es `finalMessage()`).
#[derive(Default)]
pub struct Armado {
    pub modelo: String,
    pub bloques: Vec<Value>,
    json_parcial: Vec<String>,
    pub stop_reason: Value,
    pub uso: Value,
    /// Llegó `message_stop`: la respuesta está completa.
    pub completo: bool,
}

pub enum Paso {
    Nada,
    Texto(String),
    /// Error dentro del stream: código HTTP equivalente (429 límite, 529 sobrecarga…) y mensaje.
    Error(u16, String),
}

impl Armado {
    pub fn evento(&mut self, ev: &Value) -> Paso {
        match ev["type"].as_str().unwrap_or("") {
            "message_start" => {
                self.modelo = ev["message"]["model"].as_str().unwrap_or("").to_string();
                self.uso = ev["message"]["usage"].clone();
            }
            "content_block_start" => {
                let i = ev["index"].as_u64().unwrap_or(0) as usize;
                while self.bloques.len() <= i {
                    self.bloques.push(Value::Null);
                    self.json_parcial.push(String::new());
                }
                self.bloques[i] = ev["content_block"].clone();
            }
            "content_block_delta" => {
                let i = ev["index"].as_u64().unwrap_or(0) as usize;
                let Some(b) = self.bloques.get_mut(i) else { return Paso::Nada };
                let d = &ev["delta"];
                let anexa = |b: &mut Value, campo: &str, s: &str| {
                    let previo = b[campo].as_str().unwrap_or("").to_string();
                    b[campo] = Value::String(previo + s);
                };
                match d["type"].as_str().unwrap_or("") {
                    "text_delta" => {
                        let t = d["text"].as_str().unwrap_or("");
                        anexa(b, "text", t);
                        return Paso::Texto(t.to_string());
                    }
                    "input_json_delta" => self.json_parcial[i].push_str(d["partial_json"].as_str().unwrap_or("")),
                    "thinking_delta" => anexa(b, "thinking", d["thinking"].as_str().unwrap_or("")),
                    "signature_delta" => anexa(b, "signature", d["signature"].as_str().unwrap_or("")),
                    _ => {}
                }
            }
            "content_block_stop" => {
                let i = ev["index"].as_u64().unwrap_or(0) as usize;
                if let Some(b) = self.bloques.get_mut(i) {
                    if b["type"].as_str().is_some_and(|t| t.ends_with("tool_use")) {
                        let parcial = &self.json_parcial[i];
                        if !parcial.is_empty() {
                            b["input"] = serde_json::from_str(parcial).unwrap_or(json!({}));
                        } else if b["input"].is_null() {
                            b["input"] = json!({});
                        }
                    }
                }
            }
            "message_delta" => {
                if !ev["delta"]["stop_reason"].is_null() {
                    self.stop_reason = ev["delta"]["stop_reason"].clone();
                }
                if let (Some(u), Some(nuevo)) = (self.uso.as_object_mut(), ev["usage"].as_object()) {
                    for (k, v) in nuevo {
                        if !v.is_null() {
                            u.insert(k.clone(), v.clone());
                        }
                    }
                }
            }
            "message_stop" => self.completo = true,
            "error" => {
                let status = match ev["error"]["type"].as_str().unwrap_or("") {
                    "rate_limit_error" => 429,
                    "overloaded_error" => 529,
                    "invalid_request_error" => 400,
                    "authentication_error" => 401,
                    _ => 500,
                };
                let m = ev["error"]["message"].as_str().unwrap_or("error en el stream").to_string();
                return Paso::Error(status, m);
            }
            _ => {}
        }
        Paso::Nada
    }
}

enum Fallo {
    Http { status: u16, mensaje: String },
    Red(String),
    Stream(String),
}

async fn una_vez(
    app: &AppHandle,
    destino: &str,
    clave: &str,
    request_id: i64,
    messages: &Value,
) -> Result<Armado, Fallo> {
    let c = cerebro();
    let cuerpo = json!({
        "model": c.model,
        "max_tokens": 16000,
        "stream": true,
        "output_config": { "effort": "low" },
        "system": [{ "type": "text", "text": c.system, "cache_control": { "type": "ephemeral" } }],
        "tools": c.tools,
        "messages": messages,
    });
    let r = http()
        .post(API)
        .header("x-api-key", clave)
        .header("anthropic-version", VERSION_API)
        .json(&cuerpo)
        .send()
        .await
        .map_err(|e| Fallo::Red(e.to_string()))?;
    let status = r.status().as_u16();
    if !r.status().is_success() {
        let t = r.text().await.unwrap_or_default();
        let mensaje = serde_json::from_str::<Value>(&t)
            .ok()
            .and_then(|v| v["error"]["message"].as_str().map(String::from))
            .unwrap_or(t);
        return Err(Fallo::Http { status, mensaje });
    }
    let mut armado = Armado::default();
    let mut envio = false;
    let mut lector = LectorSse::default();
    let mut s = r.bytes_stream();
    while let Some(trozo) = s.next().await {
        let trozo = trozo.map_err(|e| if envio { Fallo::Stream(e.to_string()) } else { Fallo::Red(e.to_string()) })?;
        for ev in lector.agregar(&trozo) {
            match armado.evento(&ev) {
                Paso::Texto(t) => {
                    envio = true;
                    let _ = app.emit_to(destino, "assistant:delta", json!([request_id, t]));
                }
                Paso::Error(status, m) => {
                    return Err(if envio { Fallo::Stream(m) } else { Fallo::Http { status, mensaje: m } })
                }
                Paso::Nada => {}
            }
        }
    }
    if !armado.completo {
        let m = "la respuesta de Claude se cortó antes de terminar".to_string();
        return Err(if envio { Fallo::Stream(m) } else { Fallo::Red(m) });
    }
    Ok(armado)
}

/// Separa los eventos SSE. Junta bytes (no texto): un carácter partido entre dos trozos de red se
/// reconstruye entero. Acepta líneas terminadas en \n o en \r\n.
#[derive(Default)]
pub struct LectorSse {
    buf: Vec<u8>,
}

impl LectorSse {
    pub fn agregar(&mut self, trozo: &[u8]) -> Vec<Value> {
        self.buf.extend(trozo.iter().copied().filter(|b| *b != b'\r'));
        let mut eventos = Vec::new();
        while let Some(fin) = self.buf.windows(2).position(|w| w == b"\n\n") {
            let bloque: Vec<u8> = self.buf.drain(..fin + 2).collect();
            let texto = String::from_utf8_lossy(&bloque);
            let datos: Vec<&str> = texto.lines().filter_map(|l| l.strip_prefix("data:")).map(str::trim_start).collect();
            if let Ok(ev) = serde_json::from_str::<Value>(&datos.join("\n")) {
                eventos.push(ev);
            }
        }
        eventos
    }
}

fn http() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| reqwest::Client::builder().connect_timeout(std::time::Duration::from_secs(15)).build().unwrap())
}

/// Un paso de la conversación (una respuesta de Claude). El texto llega en trozos (`assistant:delta`)
/// mientras se escribe; la página ejecuta las herramientas y vuelve a llamar.
#[tauri::command]
pub async fn assistant_chat(app: AppHandle, window: tauri::WebviewWindow, request_id: i64, messages: Value) -> Value {
    // El texto va solo a la ventana que preguntó.
    let destino = window.label().to_string();
    let dir = datos(&app);
    let k = claves::leer(&dir);
    if k.anthropic.is_empty() {
        return json!({ "error": "Falta la clave de Claude (Anthropic).", "kind": "nokey" });
    }
    let inicio = std::time::Instant::now();
    let mut r = una_vez(&app, &destino, &k.anthropic, request_id, &messages).await;
    // Claude saturado (529) antes de escribir nada: un segundo intento (lo fallido no se cobra).
    if let Err(Fallo::Http { status: 529, mensaje }) = &r {
        log_error(&dir, "chat (saturado, se repite)", mensaje);
        r = una_vez(&app, &destino, &k.anthropic, request_id, &messages).await;
    }
    match r {
        Ok(a) => {
            let modelo = if a.modelo.is_empty() { cerebro().model.clone() } else { a.modelo.clone() };
            apuntar_costo(&dir, &registro(request_id, &modelo, &a.uso, inicio.elapsed().as_millis()));
            json!({ "content": a.bloques.into_iter().filter(|b| !b.is_null()).collect::<Vec<_>>(), "stop_reason": a.stop_reason })
        }
        Err(Fallo::Http { status: 401, .. }) => json!({ "error": "La clave de Claude no es válida.", "kind": "auth" }),
        Err(Fallo::Http { status: 429, .. }) => {
            json!({ "error": "Demasiadas preguntas seguidas; espera un momento.", "kind": "rate" })
        }
        Err(Fallo::Http { status, mensaje, .. }) => {
            log_error(&dir, "chat", &mensaje);
            let corto: String = mensaje.chars().take(200).collect();
            json!({ "error": format!("Claude respondió {status}: {corto}"), "kind": "api" })
        }
        Err(Fallo::Red(e)) => {
            log_error(&dir, "chat", &e);
            json!({ "error": "No hay conexión con Claude.", "kind": "net" })
        }
        Err(Fallo::Stream(e)) => {
            log_error(&dir, "chat", &e);
            json!({ "error": e.chars().take(200).collect::<String>(), "kind": "other" })
        }
    }
}

#[cfg(test)]
mod pruebas {
    use super::*;

    #[test]
    fn arma_texto_y_herramienta_del_stream() {
        let evs = [
            json!({"type":"message_start","message":{"model":"claude-haiku-5-5","usage":{"input_tokens":10,"cache_read_input_tokens":3000,"output_tokens":1}}}),
            json!({"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}),
            json!({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Ho"}}),
            json!({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"la"}}),
            json!({"type":"content_block_stop","index":0}),
            json!({"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"t1","name":"set_metronome","input":{}}}),
            json!({"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\"bpm\":"}}),
            json!({"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"90}"}}),
            json!({"type":"content_block_stop","index":1}),
            json!({"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":40}}),
            json!({"type":"message_stop"}),
        ];
        let mut a = Armado::default();
        let mut texto = String::new();
        for e in &evs {
            if let Paso::Texto(t) = a.evento(e) {
                texto += &t;
            }
        }
        assert_eq!(texto, "Hola");
        assert_eq!(a.bloques[0]["text"], "Hola");
        assert_eq!(a.bloques[1]["input"], json!({"bpm": 90}));
        assert_eq!(a.stop_reason, "tool_use");
        assert_eq!(a.uso["input_tokens"], 10);
        assert_eq!(a.uso["output_tokens"], 40);
        assert!(a.completo);
    }

    #[test]
    fn sse_con_utf8_partido_y_crlf() {
        let todo = "event: content_block_delta\r\ndata: {\"type\":\"x\",\"t\":\"canción ♪\"}\r\n\r\nevent: ping\ndata: {\"type\":\"ping\"}\n\n".as_bytes();
        // Corta en cada posición posible, también a mitad de «ó» y de «♪».
        for corte in 1..todo.len() {
            let mut l = LectorSse::default();
            let mut evs = l.agregar(&todo[..corte]);
            evs.extend(l.agregar(&todo[corte..]));
            assert_eq!(evs.len(), 2, "corte {corte}");
            assert_eq!(evs[0]["t"], "canción ♪");
            assert_eq!(evs[1]["type"], "ping");
        }
    }

    #[test]
    fn error_en_el_stream_conserva_su_tipo() {
        let mut a = Armado::default();
        let p = a.evento(&json!({"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}));
        assert!(matches!(p, Paso::Error(529, _)));
    }

    #[test]
    fn costo_de_haiku_con_sus_dos_tarifas() {
        // Una pregunta típica: 40 tokens nuevos, 3.000 leídos de caché, 120 de respuesta.
        let u = json!({"input_tokens":40,"output_tokens":120,"cache_read_input_tokens":3000});
        let c = costo("claude-haiku-5-5", &u).unwrap();
        assert!((c - (40.0 * 0.10 + 120.0 * 0.50 + 3000.0 * 0.01) / 1e6).abs() < 1e-15);
        // La primera, que escribe la caché: 1,25 × 0,10.
        let u = json!({"input_tokens":10,"output_tokens":0,"cache_creation_input_tokens":1_000_000});
        assert!(costo("claude-haiku-5-5", &u).unwrap() > 0.6); // más de 100.000 tokens: tarifa alta (0,625)
        let u = json!({"input_tokens":0,"output_tokens":0,"cache_creation_input_tokens":100_000});
        assert!((costo("claude-haiku-5-5", &u).unwrap() - 0.0125).abs() < 1e-12);
        assert!(costo("claude-otro", &u).is_none());
        let r = registro(7, "claude-haiku-5-5", &json!({"input_tokens":500,"output_tokens":100}), 900);
        assert_eq!(r["usd"], json!(0.0001));
        assert!(r.get("sin_tarifa").is_none());
        assert_eq!(registro(8, "claude-x", &json!({}), 1)["sin_tarifa"], "claude-x");
    }
}
