//! La voz y el oído de Lyra, como en apps/desktop/assistant.cjs:
//!  - Voz: ElevenLabs (texto a voz), también en streaming: cada trozo del MP3 llega a la página en cuanto
//!    sale, y empieza a sonar sin esperar al final. Como mucho 2 peticiones a la vez (planes con pocas
//!    simultáneas); ante «demasiadas a la vez» (429) se espera y se reintenta.
//!  - Oído: Whisper (tools/stt.py) como un proceso de Python que se queda cargado: una ruta de WAV por línea,
//!    una línea JSON por respuesta.
//!  - ¿Qué canción es?: Shazam (tools/song_id.py).
use crate::asistente::{datos, log_error};
use crate::claves;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use futures_util::StreamExt;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::time::Duration;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{oneshot, watch, Mutex, Semaphore};

const ELEVEN: &str = "https://api.elevenlabs.io";

/* ---------------- Rutas de las herramientas ---------------- */

/// Python de las herramientas de iMelody (lo instala la app en %LOCALAPPDATA%\iMelody\tools).
pub fn python() -> PathBuf {
    herramientas().join("separator").join("Scripts").join("python.exe")
}

pub fn herramientas() -> PathBuf {
    std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir).join("iMelody").join("tools")
}

/// Un script de apps/desktop/tools: el instalado junto a la app o, al desarrollar, el del repositorio.
pub fn script(app: &AppHandle, nombre: &str) -> PathBuf {
    if let Ok(r) = app.path().resource_dir() {
        let p = r.join("tools").join(nombre);
        if p.exists() {
            return p;
        }
    }
    Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("..").join("desktop").join("tools").join(nombre)
}

fn comando(programa: &Path) -> Command {
    let mut c = Command::new(programa);
    c.env("PYTHONIOENCODING", "utf-8").env("PYTHONUTF8", "1").kill_on_drop(true);
    // Sin ventana de consola y con prioridad baja: trabaja igual, pero nunca le quita fluidez a la app.
    #[cfg(windows)]
    c.creation_flags(0x0800_0000 | 0x0000_4000); // CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS
    c
}

/// Lanza un proceso y espera su salida; si falla, el final de su salida de error.
pub async fn ejecutar(programa: &Path, args: &[&std::ffi::OsStr], limite: Duration) -> Result<String, String> {
    let mut c = comando(programa);
    c.args(args).stdin(std::process::Stdio::null());
    let salida = tokio::time::timeout(limite, c.output())
        .await
        .map_err(|_| "El proceso tardó demasiado y se canceló.".to_string())?
        .map_err(|e| e.to_string())?;
    if salida.status.success() {
        return Ok(String::from_utf8_lossy(&salida.stdout).into_owned());
    }
    let err = String::from_utf8_lossy(&salida.stderr);
    let cola: Vec<&str> = err.trim().lines().rev().take(3).collect();
    let cola: Vec<&str> = cola.into_iter().rev().collect();
    Err(if cola.is_empty() { format!("Terminó con código {:?}", salida.status.code()) } else { cola.join(" ") })
}

/* ---------------- Voz: ElevenLabs ---------------- */

fn cerebro_voz() -> &'static Value {
    static C: OnceLock<Value> = OnceLock::new();
    C.get_or_init(|| serde_json::from_str(include_str!("cerebro.json")).expect("cerebro.json válido"))
}

fn turnos() -> &'static Semaphore {
    static S: Semaphore = Semaphore::const_new(2);
    &S
}

fn http() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    // read_timeout: si ElevenLabs deja de mandar datos sin cerrar, la petición falla y suelta su turno
    // (si no, dos voces colgadas bloqueaban la voz para siempre).
    C.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(30))
            .build()
            .unwrap()
    })
}

struct ErrorEleven {
    status: u16,
    mensaje: String,
}

/// El mensaje que da ElevenLabs, como lo mostraba Electron.
pub fn mensaje_eleven(status: u16, cuerpo: &str) -> String {
    let detalle = serde_json::from_str::<Value>(cuerpo)
        .ok()
        .and_then(|j| match &j["detail"] {
            Value::String(s) => Some(s.clone()),
            d => d["message"].as_str().map(String::from).or_else(|| Some(j.to_string().chars().take(300).collect())),
        })
        .unwrap_or_default();
    let d = detalle.to_lowercase();
    if status == 401 && !d.contains("permission") && !d.contains("missing") {
        "La clave de ElevenLabs no es válida.".into()
    } else {
        format!("ElevenLabs ({status}): {}", if detalle.is_empty() { "error sin detalle" } else { &detalle })
    }
}

async fn eleven_una_vez(
    dir: &Path,
    metodo: reqwest::Method,
    ruta: &str,
    cuerpo: Option<&Value>,
    clave: &str,
) -> Result<reqwest::Response, ErrorEleven> {
    let mut req = http().request(metodo, format!("{ELEVEN}{ruta}")).header("xi-api-key", clave);
    if let Some(c) = cuerpo {
        req = req.json(c);
    }
    let r = req.send().await.map_err(|e| ErrorEleven { status: 0, mensaje: format!("ElevenLabs: {e}") })?;
    if r.status().is_success() {
        return Ok(r);
    }
    let status = r.status().as_u16();
    let mensaje = mensaje_eleven(status, &r.text().await.unwrap_or_default());
    if status != 429 {
        log_error(dir, ruta.split('?').next().unwrap_or(ruta), &mensaje);
    }
    Err(ErrorEleven { status, mensaje })
}

/// Una petición a ElevenLabs con turno (2 a la vez) y hasta 4 reintentos ante 429.
async fn eleven(dir: &Path, metodo: reqwest::Method, ruta: &str, cuerpo: Option<&Value>, clave: &str) -> Result<Value, String> {
    let _turno = turnos().acquire().await.map_err(|e| e.to_string())?;
    for intento in 0.. {
        match eleven_una_vez(dir, metodo.clone(), ruta, cuerpo, clave).await {
            Ok(r) => return r.json::<Value>().await.map_err(|e| e.to_string()),
            Err(e) if e.status == 429 && intento < 4 => tokio::time::sleep(Duration::from_millis(1500 * (intento + 1))).await,
            Err(e) => return Err(e.mensaje),
        }
    }
    unreachable!()
}

fn cuerpo_voz(texto: &str) -> Value {
    let c = cerebro_voz();
    json!({
        "text": texto.chars().take(2000).collect::<String>(),
        "model_id": c["tts_model"],
        "voice_settings": c["voice_settings"],
    })
}

fn ruta_voz(voice_id: &str) -> String {
    let id = percent_encoding::utf8_percent_encode(voice_id, percent_encoding::NON_ALPHANUMERIC);
    format!("/v1/text-to-speech/{id}/stream?output_format=mp3_44100_128")
}

/// ¿Hay algo que decir? Solo signos o emojis: ElevenLabs respondía 400 «empty text».
pub fn hay_que_decir(t: &str) -> bool {
    t.chars().any(char::is_alphanumeric)
}

/// Voz de una frase (MP3 entero). Sin voz configurada, vacío (la página lo toma como «sin voz»).
#[tauri::command]
pub async fn assistant_speak(app: AppHandle, text: String) -> Result<Response, String> {
    let dir = datos(&app);
    let k = claves::leer(&dir);
    if k.eleven.is_empty() || k.voice_id.is_empty() {
        return Ok(Response::new(Vec::new()));
    }
    let _turno = turnos().acquire().await.map_err(|e| e.to_string())?;
    let cuerpo = cuerpo_voz(&text);
    for intento in 0.. {
        match eleven_una_vez(&dir, reqwest::Method::POST, &ruta_voz(&k.voice_id), Some(&cuerpo), &k.eleven).await {
            Ok(r) => return Ok(Response::new(r.bytes().await.map_err(|e| e.to_string())?.to_vec())),
            Err(e) if e.status == 429 && intento < 4 => tokio::time::sleep(Duration::from_millis(1500 * (intento + 1))).await,
            Err(e) => return Err(e.mensaje),
        }
    }
    unreachable!()
}

/// Voz en streaming: `assistant:audio` [id, trozo en base64] por cada trozo y `assistant:audio-end` [id].
#[tauri::command]
pub async fn assistant_speak_stream(app: AppHandle, window: tauri::WebviewWindow, req_id: i64, text: String) -> bool {
    // Solo a la ventana que lo pidió (como Electron con event.sender): otra ventana con el mismo número de
    // petición no recibe audio ajeno.
    let destino = window.label().to_string();
    let fin = |app: &AppHandle| {
        let _ = app.emit_to(destino.as_str(), "assistant:audio-end", json!([req_id]));
    };
    if !hay_que_decir(&text) {
        fin(&app);
        return false;
    }
    let dir = datos(&app);
    let k = claves::leer(&dir);
    if k.eleven.is_empty() || k.voice_id.is_empty() {
        return false;
    }
    let Ok(_turno) = turnos().acquire().await else { return false };
    let cuerpo = cuerpo_voz(&text);
    for intento in 0.. {
        match eleven_una_vez(&dir, reqwest::Method::POST, &ruta_voz(&k.voice_id), Some(&cuerpo), &k.eleven).await {
            Ok(r) => {
                let mut s = r.bytes_stream();
                while let Some(trozo) = s.next().await {
                    match trozo {
                        Ok(b) if !b.is_empty() => {
                            let _ = app.emit_to(destino.as_str(), "assistant:audio", json!([req_id, B64.encode(&b)]));
                        }
                        Ok(_) => {}
                        Err(e) => {
                            log_error(&dir, "speak-stream", &e.to_string());
                            fin(&app);
                            return false;
                        }
                    }
                }
                fin(&app);
                return true;
            }
            Err(e) if e.status == 429 && intento < 4 => tokio::time::sleep(Duration::from_millis(1200 * (intento + 1))).await,
            Err(e) => {
                log_error(&dir, "speak-stream", &e.mensaje);
                fin(&app);
                return false;
            }
        }
    }
    unreachable!()
}

fn clave_eleven(app: &AppHandle) -> Result<(PathBuf, claves::Claves), String> {
    let dir = datos(app);
    let k = claves::leer(&dir);
    if k.eleven.is_empty() {
        return Err("Falta la clave de ElevenLabs.".into());
    }
    Ok((dir, k))
}

/// Diseñar la voz de Lyra: 3 muestras por cada descripción, para elegir.
#[tauri::command]
pub async fn assistant_design_voice(app: AppHandle) -> Result<Vec<Value>, String> {
    let (dir, k) = clave_eleven(&app)?;
    let c = cerebro_voz();
    let mut todas = Vec::new();
    for desc in c["voice_descriptions"].as_array().into_iter().flatten() {
        let cuerpo = json!({ "voice_description": desc, "text": c["voice_sample"], "model_id": "eleven_ttv_v3" });
        let r = eleven(&dir, reqwest::Method::POST, "/v1/text-to-voice/design?output_format=mp3_44100_128", Some(&cuerpo), &k.eleven).await?;
        for p in r["previews"].as_array().into_iter().flatten() {
            todas.push(json!({ "id": p["generated_voice_id"], "audio": p["audio_base_64"] }));
        }
    }
    Ok(todas)
}

/// Las voces de tu cuenta de ElevenLabs (las tuyas primero).
#[tauri::command]
pub async fn assistant_my_voices(app: AppHandle) -> Result<Value, String> {
    let (dir, k) = clave_eleven(&app)?;
    let r = eleven(&dir, reqwest::Method::GET, "/v1/voices", None, &k.eleven).await?;
    let mut voces: Vec<(String, String, String)> = r["voices"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|v| {
            let s = |c: &str| v[c].as_str().unwrap_or("").to_string();
            (s("voice_id"), s("name"), s("category"))
        })
        .collect();
    voces.sort_by(|a, b| (a.2 == "premade").cmp(&(b.2 == "premade")).then_with(|| a.1.cmp(&b.1)));
    let voces: Vec<Value> = voces.into_iter().map(|(id, name, category)| json!({ "id": id, "name": name, "category": category })).collect();
    Ok(json!({ "voices": voces, "current": if k.voice_id.is_empty() { Value::Null } else { json!(k.voice_id) } }))
}

#[tauri::command]
pub async fn assistant_use_voice(app: AppHandle, id: String) -> Result<Value, String> {
    let (dir, k) = clave_eleven(&app)?;
    let r = eleven(&dir, reqwest::Method::GET, "/v1/voices", None, &k.eleven).await?;
    let v = r["voices"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|v| v["voice_id"].as_str() == Some(id.as_str()))
        .ok_or("Esa voz no está en tu cuenta.")?;
    claves::poner_voz(&dir, &id)?;
    Ok(json!({ "id": v["voice_id"], "name": v["name"] }))
}

#[tauri::command]
pub async fn assistant_save_voice(app: AppHandle, id: String) -> Result<bool, String> {
    let (dir, k) = clave_eleven(&app)?;
    let cuerpo = json!({
        "voice_name": "Lyra (iMelody)",
        "voice_description": cerebro_voz()["voice_description"],
        "generated_voice_id": id,
    });
    let r = eleven(&dir, reqwest::Method::POST, "/v1/text-to-voice", Some(&cuerpo), &k.eleven).await?;
    let nueva = r["voice_id"].as_str().ok_or("ElevenLabs no devolvió la voz.")?;
    claves::poner_voz(&dir, nueva)?;
    Ok(true)
}

/* ---------------- Oído: Whisper ---------------- */

type Espera = oneshot::Sender<Result<String, String>>;

/// Las peticiones en curso, en orden, y si el proceso ya se cerró. Van juntas bajo el mismo candado: una
/// petición nunca entra en la cola después de que el lector la vació al cerrarse Whisper.
#[derive(Default)]
pub struct Cola {
    pend: VecDeque<Espera>,
    cerrado: bool,
}

struct Whisper {
    /// Número de proceso: distingue a un Whisper recién abierto del que se esperaba.
    num: u64,
    entrada: ChildStdin,
    esperando: Arc<StdMutex<Cola>>,
    listo: watch::Receiver<Option<Result<(), String>>>,
    vivo: watch::Receiver<bool>,
    hijo: Child,
}

/// El proceso de Whisper (uno solo, se queda cargado). Se cierra al salir de la app.
#[derive(Default)]
pub struct Oido(Mutex<Option<Whisper>>);

impl Oido {
    pub fn cerrar(&self) {
        if let Ok(mut g) = self.0.try_lock() {
            if let Some(w) = g.as_mut() {
                let _ = w.hijo.start_kill();
            }
        }
    }
}

/// Atiende la salida de Whisper: {"ready": true} al cargar, y luego una línea {"text"|"error"} por
/// cada WAV, en orden. Si el proceso se cierra, todo lo pendiente falla (no se queda esperando).
pub fn atender_linea(linea: &str, esperando: &StdMutex<Cola>, listo: &watch::Sender<Option<Result<(), String>>>) {
    let l = linea.trim();
    if !l.starts_with('{') {
        return;
    }
    let Ok(m) = serde_json::from_str::<Value>(l) else { return };
    if m["ready"].as_bool() == Some(true) {
        let _ = listo.send(Some(Ok(())));
        return;
    }
    if let Some(w) = esperando.lock().unwrap().pend.pop_front() {
        let _ = w.send(match m["error"].as_str() {
            Some(e) => Err(e.to_string()),
            None => Ok(m["text"].as_str().unwrap_or("").to_string()),
        });
    }
}

fn arrancar(app: &AppHandle, num: u64) -> Result<Whisper, String> {
    let modelos = herramientas().join("whisper-models");
    let mut c = comando(&python());
    c.arg(script(app, "stt.py"))
        .arg(&modelos)
        .arg("auto")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());
    let mut hijo = c.spawn().map_err(|e| format!("No se pudo abrir Whisper: {e}"))?;
    let entrada = hijo.stdin.take().ok_or("Whisper sin entrada")?;
    let salida = hijo.stdout.take().ok_or("Whisper sin salida")?;
    let esperando: Arc<StdMutex<Cola>> = Arc::default();
    let (tx_listo, listo) = watch::channel(None);
    let (tx_vivo, vivo) = watch::channel(true);
    let pend = esperando.clone();
    tauri::async_runtime::spawn(async move {
        let mut lineas = BufReader::new(salida).lines();
        while let Ok(Some(l)) = lineas.next_line().await {
            atender_linea(&l, &pend, &tx_listo);
        }
        let _ = tx_vivo.send(false);
        tx_listo.send_if_modified(|v| {
            if v.is_none() {
                *v = Some(Err("Whisper se cerró.".into()));
                true
            } else {
                false
            }
        });
        let mut cola = pend.lock().unwrap();
        cola.cerrado = true;
        for w in cola.pend.drain(..) {
            let _ = w.send(Err("Whisper se cerró.".into()));
        }
    });
    Ok(Whisper { num, entrada, esperando, listo, vivo, hijo })
}

/// Espera a que Whisper termine de cargar (unos segundos la primera vez).
async fn esperar_listo(mut listo: watch::Receiver<Option<Result<(), String>>>) -> Result<(), String> {
    let v = listo.wait_for(Option::is_some).await.map_err(|_| "Whisper se cerró.".to_string())?;
    v.clone().unwrap()
}

/// El Whisper vivo (o uno nuevo si no hay o se cerró): su número y su señal de «listo».
async fn whisper(app: &AppHandle) -> Result<(u64, watch::Receiver<Option<Result<(), String>>>), String> {
    static NUM: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let oido = app.state::<Oido>();
    let mut g = oido.0.lock().await;
    if g.as_ref().map_or(true, |w| !*w.vivo.borrow()) {
        *g = Some(arrancar(app, NUM.fetch_add(1, std::sync::atomic::Ordering::Relaxed))?);
    }
    let w = g.as_ref().unwrap();
    Ok((w.num, w.listo.clone()))
}

/// Precargar Whisper (al abrir la función de hablar) para que la primera frase no espere.
#[tauri::command]
pub async fn assistant_warm_ear(app: AppHandle) -> bool {
    match whisper(&app).await {
        Ok((_, listo)) => esperar_listo(listo).await.is_ok(),
        Err(_) => false,
    }
}

/// Tu voz (WAV) a texto.
#[tauri::command]
pub async fn assistant_transcribe(app: AppHandle, request: Request<'_>) -> Result<String, String> {
    let InvokeBody::Raw(bytes) = request.body() else { return Ok(String::new()) };
    if bytes.len() < 1000 {
        return Ok(String::new());
    }
    let carpeta = datos(&app).join("dyli-stt");
    std::fs::create_dir_all(&carpeta).map_err(|e| e.to_string())?;
    // Nombre único aunque lleguen dos en el mismo milisegundo: ninguna pisa ni borra el audio de otra.
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let archivo = carpeta.join(format!("voz-{}-{n}.wav", chrono::Utc::now().timestamp_millis()));
    std::fs::write(&archivo, bytes).map_err(|e| e.to_string())?;
    let r = transcribir_archivo(&app, &archivo).await;
    let _ = std::fs::remove_file(&archivo);
    r
}

async fn transcribir_archivo(app: &AppHandle, archivo: &Path) -> Result<String, String> {
    for _ in 0..3 {
        let (num, listo) = whisper(app).await?;
        esperar_listo(listo).await?;
        let (tx, rx) = oneshot::channel();
        {
            let oido = app.state::<Oido>();
            let mut g = oido.0.lock().await;
            // ¿Sigue siendo el mismo Whisper que se esperó? Si lo reemplazaron mientras tanto, se vuelve a
            // esperar al nuevo (no se le escribe a uno que aún carga).
            let Some(w) = g.as_mut().filter(|w| w.num == num) else { continue };
            {
                let mut cola = w.esperando.lock().unwrap();
                if cola.cerrado {
                    continue;
                }
                // En la cola antes de escribir: la respuesta nunca llega antes que su espera.
                cola.pend.push_back(tx);
            }
            let linea = format!("{}\n", archivo.display());
            if let Err(e) = async { w.entrada.write_all(linea.as_bytes()).await?; w.entrada.flush().await }.await {
                // No se escribió: se quita su espera (la última, nadie más escribe con el candado tomado),
                // para que la próxima respuesta no se la lleve otra petición.
                w.esperando.lock().unwrap().pend.pop_back();
                return Err(format!("Whisper: {e}"));
            }
        }
        // Red de seguridad: una frase nunca tarda minutos.
        return match tokio::time::timeout(Duration::from_secs(120), rx).await {
            Ok(r) => r.unwrap_or_else(|_| Err("Whisper se cerró.".into())),
            Err(_) => Err("Whisper tardó demasiado.".into()),
        };
    }
    Err("Whisper se reinició varias veces; prueba otra vez.".into())
}

/* ---------------- ¿Qué canción es? (Shazam) ---------------- */

/// Trozos de audio (WAV; el primero, el que más se oye) → Shazam (song_id.py). Llegan juntos en el
/// cuerpo; la cabecera `lens` dice dónde empieza cada uno.
#[tauri::command]
pub async fn assistant_identify_song(app: AppHandle, request: Request<'_>) -> Result<Value, String> {
    let InvokeBody::Raw(todo) = request.body() else { return Ok(json!({ "ok": false, "error": "no se oyó nada" })) };
    let largos: Vec<usize> = request
        .headers()
        .get("lens")
        .and_then(|v| v.to_str().ok())
        .map(|v| percent_encoding::percent_decode_str(v).decode_utf8_lossy().into_owned())
        .unwrap_or_default()
        .split(',')
        .filter_map(|n| n.trim().parse().ok())
        .collect();
    let trozos = partir(todo, &largos);
    let trozos: Vec<&[u8]> = trozos.into_iter().filter(|b| b.len() > 20000).take(3).collect();
    if trozos.is_empty() {
        return Ok(json!({ "ok": false, "error": "no se oyó nada" }));
    }
    let carpeta = std::env::temp_dir().join(format!("dyli-song-{}", chrono::Utc::now().timestamp_millis()));
    let r = identificar(&app, &carpeta, &trozos).await;
    let _ = std::fs::remove_dir_all(&carpeta);
    // Los fallos también van como respuesta (ok: false), igual que en Electron.
    Ok(r.unwrap_or_else(|e| json!({ "ok": false, "error": e.chars().take(200).collect::<String>() })))
}

/// Parte el cuerpo según los largos; si no cuadran, no se inventa nada.
pub fn partir<'a>(todo: &'a [u8], largos: &[usize]) -> Vec<&'a [u8]> {
    if largos.iter().sum::<usize>() != todo.len() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut i = 0;
    for &n in largos {
        out.push(&todo[i..i + n]);
        i += n;
    }
    out
}

async fn identificar(app: &AppHandle, carpeta: &Path, trozos: &[&[u8]]) -> Result<Value, String> {
    std::fs::create_dir_all(carpeta).map_err(|e| e.to_string())?;
    let mut archivos = Vec::new();
    for (i, b) in trozos.iter().enumerate() {
        let f = carpeta.join(format!("trozo-{i}.wav"));
        std::fs::write(&f, b).map_err(|e| e.to_string())?;
        archivos.push(f);
    }
    asegurar_shazam().await?;
    let script = script(app, "song_id.py");
    // -I (aislado) hace que Python ignore PYTHONIOENCODING; -X utf8 lo hace escribir en UTF-8 igual (si no,
    // «reconoció» llegaba roto, también en la versión de Electron).
    let mut args: Vec<&std::ffi::OsStr> = vec!["-I".as_ref(), "-X".as_ref(), "utf8".as_ref(), script.as_os_str()];
    args.extend(archivos.iter().map(|f| f.as_os_str()));
    let out = ejecutar(&python(), &args, Duration::from_secs(45)).await?;
    let linea = out.lines().rev().find(|l| l.trim().starts_with('{'));
    Ok(linea.and_then(|l| serde_json::from_str(l).ok()).unwrap_or_else(|| json!({ "ok": false, "error": "Shazam no respondió" })))
}

/// Instala shazamio la primera vez (en el Python de las herramientas).
async fn asegurar_shazam() -> Result<(), String> {
    static LISTO: Mutex<bool> = Mutex::const_new(false);
    let mut listo = LISTO.lock().await;
    if *listo {
        return Ok(());
    }
    let py = python();
    if ejecutar(&py, &["-c".as_ref(), "import shazamio".as_ref()], Duration::from_secs(60)).await.is_err() {
        let args: [&std::ffi::OsStr; 5] = ["-m".as_ref(), "pip".as_ref(), "install".as_ref(), "--quiet".as_ref(), "shazamio".as_ref()];
        ejecutar(&py, &args, Duration::from_secs(600)).await?;
    }
    *listo = true;
    Ok(())
}

#[cfg(test)]
mod pruebas {
    use super::*;

    #[test]
    fn solo_habla_si_hay_letras_o_numeros() {
        assert!(!hay_que_decir("¡¿…?! 🎵"));
        assert!(hay_que_decir("Sí"));
        assert!(hay_que_decir("7"));
    }

    #[test]
    fn mensajes_de_eleven_como_en_electron() {
        assert_eq!(mensaje_eleven(401, r#"{"detail":{"message":"Invalid API key"}}"#), "La clave de ElevenLabs no es válida.");
        assert_eq!(mensaje_eleven(401, r#"{"detail":"missing_permissions"}"#), "ElevenLabs (401): missing_permissions");
        assert_eq!(mensaje_eleven(500, ""), "ElevenLabs (500): error sin detalle");
    }

    #[test]
    fn parte_los_trozos_de_audio() {
        let todo = [1u8, 2, 3, 4, 5];
        assert_eq!(partir(&todo, &[2, 3]), vec![&[1u8, 2][..], &[3, 4, 5][..]]);
        assert!(partir(&todo, &[2, 2]).is_empty());
    }

    #[test]
    fn whisper_responde_en_orden_y_avisa_al_cargar() {
        let esperando = StdMutex::new(Cola::default());
        let (tx, rx) = watch::channel(None);
        let (a, mut ra) = oneshot::channel();
        let (b, mut rb) = oneshot::channel();
        esperando.lock().unwrap().pend.extend([a, b]);
        atender_linea("cargando modelo…", &esperando, &tx);
        atender_linea(r#"{"ready": true, "device": "cuda"}"#, &esperando, &tx);
        assert!(matches!(*rx.borrow(), Some(Ok(()))));
        atender_linea(r#"{"text": "pon el metrónomo a 90"}"#, &esperando, &tx);
        atender_linea(r#"{"error": "audio vacío"}"#, &esperando, &tx);
        assert_eq!(ra.try_recv().unwrap(), Ok("pon el metrónomo a 90".to_string()));
        assert_eq!(rb.try_recv().unwrap(), Err("audio vacío".to_string()));
    }
}
