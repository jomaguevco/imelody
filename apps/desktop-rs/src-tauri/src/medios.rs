//! Vídeos y audios: Documentos\iMelody\Videos\<título>\. Es media.cjs de la versión de Electron.
//!   meta.json      título, origen, estado y pistas
//!   video.mp4      el vídeo (si viene de un enlace) para verlo en la app
//!   mix.mp3        la mezcla completa
//!   <pista>.mp3    voz, batería, bajo, guitarra, piano y resto, separados con Demucs
//! Las canciones se procesan de una en una (la gráfica no da para dos). «Pausar procesado» congela las
//! herramientas de la que va a medias y no deja empezar las que esperan; lo que pides al abrir una canción
//! no se pausa. Cada análisis (notas, pulsos, instrumentos, TAB del vídeo, letra) se hace una sola vez
//! aunque lo pidan varias partes de la app a la vez, y se guarda junto a las pistas.
use crate::herramientas::{self as h, cortar_utf16, Opciones};
use crate::{asistente, letras, partituras};
use futures_util::future::{BoxFuture, FutureExt, Shared};
use regex::Regex;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::time::Duration;
use tauri::AppHandle;

const EXT_MEDIOS: &[&str] = &[".mp4", ".mkv", ".webm", ".mov", ".avi", ".m4v", ".mp3", ".wav", ".flac", ".m4a", ".ogg", ".aac", ".opus"];
const EXT_VIDEO: &[&str] = &[".mp4", ".webm", ".mov", ".m4v", ".mkv"];
const PISTAS: &[&str] = &["vocals", "drums", "bass", "guitar", "piano", "other"];
const GRUPO: &str = "songs";

macro_rules! re {
    ($s:expr) => {{
        static R: OnceLock<Regex> = OnceLock::new();
        R.get_or_init(|| Regex::new($s).unwrap())
    }};
}

fn nombre_pista(s: &str) -> &str {
    match s {
        "vocals" => "voz",
        "bass" => "bajo",
        "guitar" => "guitarras",
        "piano" => "piano",
        "other" => "otros instrumentos",
        "violin" => "violín",
        "ukulele" => "ukelele",
        o => o,
    }
}

fn ext_de(p: &Path) -> String {
    p.extension().map(|e| format!(".{}", e.to_string_lossy().to_lowercase())).unwrap_or_default()
}

fn verdad(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|x| x != 0.0),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

/// Une `cambio` sobre una copia de `base` (como `{ ...base, ...cambio }`).
fn con(base: &Value, cambio: Value) -> Value {
    let mut m = base.as_object().cloned().unwrap_or_default();
    if let Value::Object(c) = cambio {
        m.extend(c);
    }
    Value::Object(m)
}

/// Escribe un JSON sin dejar nunca un archivo a medias (temporal + renombrar).
fn escribir_atomico(p: &Path, v: &Value) -> Result<(), String> {
    let tmp = PathBuf::from(format!("{}.tmp", p.display()));
    std::fs::write(&tmp, serde_json::to_string(v).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, p).map_err(|e| e.to_string())
}

/* ---------------- Qué se analiza de cada vídeo (meta.plan) ---------------- */
// La misma lógica está en apps/studio/src/analysisPlan.ts: si cambia aquí, cambiar allí.

const PARTES: &[&str] = &["guitar", "bass", "piano", "drums", "ukulele", "violin", "vocals", "other"];

fn plan_completo() -> Value {
    json!({ "chords": true, "lyrics": true, "karaoke": true, "parts": PARTES, "videoTab": true })
}

/// El plan que llega de la app, limpio y con lo que arrastra cada opción; None si no se eligió nada.
pub fn limpiar_plan(p: &Value) -> Option<Value> {
    if !p.is_object() {
        return None;
    }
    let pedidas = p["parts"].as_array();
    let partes: Vec<&str> = PARTES.iter().copied().filter(|id| pedidas.is_some_and(|a| a.iter().any(|x| x == id))).collect();
    let karaoke = verdad(&p["karaoke"]);
    let letra = verdad(&p["lyrics"]) || karaoke;
    let tab = verdad(&p["videoTab"]);
    let acordes = verdad(&p["chords"]) || letra || !partes.is_empty() || tab;
    acordes.then(|| json!({ "chords": acordes, "lyrics": letra, "karaoke": karaoke, "parts": partes, "videoTab": tab }))
}

fn plan_de(meta: &Value) -> Value {
    if meta["plan"].is_null() { plan_completo() } else { meta["plan"].clone() }
}

fn pide_parte(plan: &Value, id: &str) -> bool {
    plan["parts"].as_array().is_some_and(|a| a.iter().any(|x| x == id))
}

fn necesita_notas(plan: &Value, pista: &str) -> bool {
    if pista == "vocals" { verdad(&plan["karaoke"]) || pide_parte(plan, "vocals") } else { pide_parte(plan, pista) }
}

fn necesita_letra(plan: &Value) -> bool {
    verdad(&plan["lyrics"]) || verdad(&plan["karaoke"])
}

fn necesita_instrumentos(plan: &Value) -> bool {
    plan["parts"].as_array().is_some_and(|a| !a.is_empty()) || verdad(&plan["videoTab"])
}

fn unir_planes(a: &Value, b: &Value) -> Option<Value> {
    let mut partes: Vec<Value> = a["parts"].as_array().cloned().unwrap_or_default();
    for x in b["parts"].as_array().cloned().unwrap_or_default() {
        if !partes.contains(&x) {
            partes.push(x);
        }
    }
    let o = |k: &str| verdad(&a[k]) || verdad(&b[k]);
    limpiar_plan(&json!({ "chords": o("chords"), "lyrics": o("lyrics"), "karaoke": o("karaoke"), "parts": partes, "videoTab": o("videoTab") }))
}

/// Un plan pedido por la app: si llega, tiene que elegir algo. Sin plan (Lyra, la tablet) es «todo».
fn plan_pedido(p: Option<Value>) -> Result<Option<Value>, String> {
    match p {
        None | Some(Value::Null) => Ok(None),
        Some(p) => limpiar_plan(&p).map(Some).ok_or_else(|| "Elige qué quieres analizar.".to_string()),
    }
}

/* ---------------- Carpetas y meta ---------------- */

fn raiz(app: &AppHandle) -> PathBuf {
    h::documentos(app, &["Videos"])
}

/// Un id es el nombre de una carpeta dentro de Videos: nunca una ruta que salga de ella. «a..b» vale
/// (los títulos pueden llevar puntos seguidos); «..» o una barra, no.
fn id_valido(id: &str) -> bool {
    !id.is_empty() && !id.contains(['/', '\\', ':']) && id != "." && id != ".."
}

fn carpeta(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    if !id_valido(id) {
        return Err("Vídeo no válido.".into());
    }
    let r = raiz(app);
    let d = r.join(id);
    // Un enlace o una unión de directorios dentro de Videos tampoco puede llevar fuera de ella.
    if let (Ok(real), Ok(base)) = (std::fs::canonicalize(&d), std::fs::canonicalize(&r)) {
        if !real.starts_with(&base) || real == base {
            return Err("Vídeo no válido.".into());
        }
    }
    Ok(d)
}

fn leer_meta(app: &AppHandle, id: &str) -> Option<Value> {
    h::leer_json(&carpeta(app, id).ok()?.join("meta.json"))
}

fn lista(app: &AppHandle) -> Vec<Value> {
    let Ok(rd) = std::fs::read_dir(raiz(app)) else { return Vec::new() };
    let mut v: Vec<Value> = rd
        .flatten()
        // file_type no sigue enlaces (como Dirent.isDirectory en Electron).
        .filter(|d| d.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|d| h::leer_json(&d.path().join("meta.json")))
        .collect();
    v.sort_by(|a, b| b["added"].as_str().unwrap_or("").cmp(a["added"].as_str().unwrap_or("")));
    v
}

/// Todo cambio de un meta.json pasa por aquí, de uno en uno: el que procesa y los comandos de la app nunca
/// se pisan, y cada cambio se aplica sobre lo último guardado (una ampliación del plan no se pierde).
fn candado_meta() -> &'static StdMutex<()> {
    static C: StdMutex<()> = StdMutex::new(());
    &C
}

/// Escribe sin dejar nunca un meta.json a medias: quien lo lee a la vez ve el anterior o el nuevo.
fn escribir_meta(dir: &Path, meta: &Value) {
    let f = dir.join("meta.json");
    let tmp = dir.join("meta.json.tmp");
    if std::fs::write(&tmp, serde_json::to_string_pretty(meta).unwrap_or_default()).is_err() {
        return;
    }
    // Windows no deja reemplazar un archivo mientras otro lo tiene abierto: unos reintentos breves.
    for _ in 0..20 {
        if std::fs::rename(&tmp, &f).is_ok() {
            return;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let _ = std::fs::remove_file(&tmp);
}

fn guardar_meta(app: &AppHandle, meta: &Value) {
    let _c = candado_meta().lock().unwrap_or_else(|e| e.into_inner());
    if let Ok(d) = carpeta(app, meta["id"].as_str().unwrap_or("")) {
        if d.exists() {
            escribir_meta(&d, meta);
        }
    }
    h::avisar(app, "media:changed", meta.clone());
}

/// Aplica `cambio` sobre el meta.json guardado (o sobre `respaldo` si no se puede leer) y lo guarda.
fn cambiar_meta(app: &AppHandle, id: &str, respaldo: &Value, cambio: Value) -> Value {
    let _c = candado_meta().lock().unwrap_or_else(|e| e.into_inner());
    let Ok(d) = carpeta(app, id) else { return respaldo.clone() };
    let actual = h::leer_json(&d.join("meta.json")).unwrap_or_else(|| respaldo.clone());
    let nuevo = con(&actual, cambio);
    if d.exists() {
        escribir_meta(&d, &nuevo);
    }
    h::avisar(app, "media:changed", nuevo.clone());
    nuevo
}

fn ahora_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn crear(app: &AppHandle, titulo: &str, origen: &str, tipo: &str, plan: Option<Value>) -> Result<Value, String> {
    let dir = h::carpeta_unica(&raiz(app), titulo).map_err(|e| e.to_string())?;
    let mut meta = json!({
        "id": dir.file_name().unwrap_or_default().to_string_lossy(),
        "title": titulo,
        "source": origen,
        "kind": tipo,
        "video": null,
        "status": "pending",
        "progress": "En cola…",
        "stems": [],
        "error": null,
        "added": ahora_iso(),
    });
    if let Some(p) = plan {
        meta["plan"] = p;
    }
    guardar_meta(app, &meta);
    encolar(app, meta["id"].as_str().unwrap_or(""));
    Ok(meta)
}

/// El meta de la canción que se procesa: se cambia por partes y cada cambio se guarda y se avisa.
#[derive(Clone)]
struct Entrada {
    app: AppHandle,
    meta: Arc<StdMutex<Value>>,
}

impl Entrada {
    fn poner(&self, cambio: Value) {
        let mut g = self.meta.lock().unwrap();
        let id = g["id"].as_str().unwrap_or("").to_string();
        *g = cambiar_meta(&self.app, &id, &g, cambio);
    }
}

/* ---------------- Cola: una canción cada vez ---------------- */

#[derive(Default)]
struct Cola {
    pendientes: VecDeque<String>,
    trabajando: bool,
}

fn cola() -> &'static StdMutex<Cola> {
    static C: OnceLock<StdMutex<Cola>> = OnceLock::new();
    C.get_or_init(Default::default)
}

fn estado_pausa() -> Value {
    let c = cola().lock().unwrap();
    json!({ "paused": h::grupo_pausado(GRUPO), "pending": c.pendientes.len() + c.trabajando as usize })
}

fn archivo_pausa(app: &AppHandle) -> PathBuf {
    asistente::datos(app).join("media-paused.json")
}

fn encolar(app: &AppHandle, id: &str) {
    let arrancar = {
        let mut c = cola().lock().unwrap();
        if !c.pendientes.iter().any(|x| x == id) {
            c.pendientes.push_back(id.to_string());
        }
        !std::mem::replace(&mut c.trabajando, true)
    };
    if !arrancar {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            // En pausa no se empieza la siguiente (la que va a medias se congela en herramientas.rs).
            h::esperar_grupo(GRUPO).await;
            let Some(id) = ({
                let mut c = cola().lock().unwrap();
                let s = c.pendientes.pop_front();
                if s.is_none() {
                    c.trabajando = false;
                }
                s
            }) else {
                break;
            };
            if let Err(e) = procesar(&app, &id).await {
                if let Some(meta) = leer_meta(&app, &id) {
                    guardar_meta(&app, &con(&meta, json!({ "status": "failed", "error": e, "progress": "" })));
                }
            }
        }
    });
}

/* ---------------- yt-dlp propio y al día ---------------- */

/// YouTube cambia a menudo: un yt-dlp con días deja de poder descargar (error 403).
const YTDLP_EDAD_MAX_MS: i64 = 3 * 24 * 60 * 60 * 1000;

async fn actualizar_ytdlp(forzar: bool) -> Result<(), String> {
    let sello = h::carpeta().join("yt-dlp-updated.txt");
    let ultimo: i64 = std::fs::read_to_string(&sello).ok().and_then(|t| t.trim().parse().ok()).unwrap_or(0);
    let ahora = chrono::Utc::now().timestamp_millis();
    if !forzar && ahora - ultimo < YTDLP_EDAD_MAX_MS {
        return Ok(());
    }
    h::ejecutar(&h::python(), &["-m", "pip", "install", "-U", "--quiet", "yt-dlp[default]"], h::con_limite(5 * 60)).await?;
    std::fs::write(&sello, ahora.to_string()).map_err(|e| e.to_string())
}

/// Node.js resuelve los retos de JavaScript de YouTube que exigen las versiones actuales de yt-dlp.
fn node() -> Option<PathBuf> {
    let pf = std::env::var_os("ProgramFiles").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("C:\\Program Files"));
    h::en_path("node.exe").into_iter().chain([pf.join("nodejs").join("node.exe")]).find(|p| p.exists())
}

/// Lanza yt-dlp (el de iMelody si está; si no, el del sistema) con el motor de JavaScript.
async fn ytdlp(args: Vec<OsString>, op: Opciones<'_>) -> Result<String, String> {
    let mut todos: Vec<OsString> = vec!["--no-update".into()];
    if let Some(n) = node() {
        todos.push("--js-runtimes".into());
        let mut v = OsString::from("node:");
        v.push(n.as_os_str());
        todos.push(v);
    }
    todos.extend(args);
    if h::python().exists() {
        let mut a: Vec<OsString> = vec!["-m".into(), "yt_dlp".into()];
        a.extend(todos);
        return h::ejecutar(&h::python(), &a, op).await;
    }
    let sistema = h::en_path("yt-dlp.exe").ok_or("Falta yt-dlp para descargar enlaces.")?;
    h::ejecutar(&sistema, &todos, op).await
}

/// Los errores de yt-dlp, en algo que se entienda.
pub fn error_descarga(m: &str) -> String {
    let es = |r: &Regex| r.is_match(m);
    if es(re!(r"(?i)HTTP Error 403|Forbidden")) {
        return "YouTube bloqueó la descarga (error 403). Ya se actualizó el descargador: pulsa Reintentar.".into();
    }
    if es(re!(r"(?i)Sign in to confirm|not a bot")) {
        return "YouTube pide iniciar sesión para este vídeo. Prueba otro enlace o descárgalo y usa «Archivo de mi PC».".into();
    }
    if es(re!(r"(?i)Private video|unavailable|removed")) {
        return "El vídeo es privado o ya no está disponible.".into();
    }
    if es(re!(r"(?i)age|inappropriate")) {
        return "El vídeo tiene restricción de edad y no se puede descargar sin sesión.".into();
    }
    if es(re!(r"(?i)getaddrinfo|Unable to download webpage|timed out|Connection")) {
        return "No hay conexión con el sitio del vídeo. Revisa internet y pulsa Reintentar.".into();
    }
    match re!(r"(?m)ERROR:\s*(.+)$").captures(m) {
        Some(c) => format!("No se pudo descargar: {}", c[1].trim()),
        None => {
            let u: Vec<u16> = m.encode_utf16().collect();
            format!("No se pudo descargar: {}", String::from_utf16_lossy(&u[u.len().saturating_sub(200)..]))
        }
    }
}

/* ---------------- Procesar una canción ---------------- */

fn s(v: &Value) -> String {
    v.as_str().unwrap_or("").to_string()
}

async fn procesar(app: &AppHandle, id: &str) -> Result<(), String> {
    let dir = carpeta(app, id)?;
    let Some(meta) = h::leer_json(&dir.join("meta.json")) else { return Ok(()) };
    let ffmpeg = h::en_path("ffmpeg.exe").ok_or("Falta ffmpeg.")?;
    let e = Entrada { app: app.clone(), meta: Arc::new(StdMutex::new(meta.clone())) };
    // Avance total: lo de aquí llega al 85 %; el resto lo prepara la app al abrir la canción. La descarga
    // es el primer 15 % (si es un enlace).
    let d = if meta["kind"] == "url" { 15.0 } else { 0.0 };
    let pct = move |f: f64| (85f64.min(d + (85.0 - d) * f.clamp(0.0, 1.0))).round();
    let plan = plan_de(&meta);
    // Lo eligió el usuario: el violín y el ukelele se sacan aunque el reconocedor no los oiga.
    let explicito = !meta["plan"].is_null();
    let pistas_meta: Vec<String> = meta["stems"].as_array().into_iter().flatten().filter_map(|x| x.as_str().map(String::from)).collect();
    let separado = !pistas_meta.is_empty() && dir.join("mix.mp3").exists() && pistas_meta.iter().all(|p| dir.join(format!("{p}.mp3")).exists());
    // Añadir análisis a un vídeo listo: sigue abierto y usable; solo cambia el texto de lo que se hace.
    let ampliando = separado && meta["status"] == "ready";
    let paso = |progreso: &str, f: f64| {
        if ampliando {
            e.poner(json!({ "progress": progreso, "extending": true }));
        } else {
            e.poner(json!({ "status": "working", "progress": progreso, "percent": pct(f) }));
        }
    };
    let mut pistas = if separado { pistas_meta } else { Vec::new() };
    let fondo = || Opciones { grupo: Some(GRUPO), ..Default::default() };

    // 1. Origen: descargar del enlace o usar tu archivo.
    let mut entrada = PathBuf::from(s(&meta["source"]));
    if separado {
        // ya está todo en la carpeta
    } else if meta["kind"] == "url" {
        e.poner(json!({ "status": "working", "progress": "Preparando la descarga…", "error": null, "percent": 0 }));
        let _ = actualizar_ytdlp(false).await; // sin conexión con PyPI: se intenta con el que hay
        for f in std::fs::read_dir(&dir).map_err(|e| e.to_string())?.flatten() {
            if f.file_name().to_string_lossy().starts_with("video.") {
                let _ = std::fs::remove_file(f.path());
            }
        }
        let descargar = || {
            let e2 = e.clone();
            let mut a: Vec<OsString> = ["--no-playlist", "-f", "bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[height<=720][ext=mp4]/b", "--merge-output-format", "mp4", "--ffmpeg-location"]
                .iter()
                .map(OsString::from)
                .collect();
            a.push(ffmpeg.parent().unwrap_or(Path::new("")).into());
            a.push("-o".into());
            a.push(dir.join("video.%(ext)s").into());
            a.push(s(&meta["source"]).into());
            let op = Opciones {
                grupo: Some(GRUPO),
                limite: Duration::from_secs(30 * 60),
                en_linea: Some(Box::new(move |l: &str| {
                    if let Some(c) = re!(r"\[download\]\s+([\d.]+)%").captures(l) {
                        let v: f64 = c[1].parse().unwrap_or(0.0);
                        e2.poner(json!({ "progress": format!("Descargando… {} %", v.round()), "percent": (v / 100.0 * d).round() }));
                    }
                })),
                ..Default::default()
            };
            ytdlp(a, op)
        };
        if let Err(primero) = descargar().await {
            // YouTube cambió algo: se actualiza el descargador y se prueba otra vez.
            if !re!(r"(?i)403|Forbidden|Sign in|nsig|signature|player").is_match(&primero) {
                return Err(error_descarga(&primero));
            }
            e.poner(json!({ "progress": "Actualizando el descargador y reintentando…" }));
            let r = match actualizar_ytdlp(true).await {
                Ok(()) => descargar().await,
                Err(x) => Err(x),
            };
            r.map_err(|x| error_descarga(&x))?;
        }
        let video = std::fs::read_dir(&dir)
            .map_err(|e| e.to_string())?
            .flatten()
            .find(|f| f.file_name().to_string_lossy().starts_with("video."))
            .ok_or("No se pudo descargar el vídeo.")?;
        entrada = video.path();
        e.poner(json!({ "video": entrada }));
    } else if EXT_VIDEO.contains(&ext_de(&entrada).as_str()) {
        e.poner(json!({ "video": entrada }));
    }

    if !separado {
        // 2. Audio de la mezcla.
        e.poner(json!({ "status": "working", "progress": "Extrayendo el audio…", "percent": pct(0.0) }));
        let wav = dir.join("mix.wav");
        let a: Vec<OsString> = vec!["-y".into(), "-i".into(), entrada.clone().into(), "-vn".into(), "-ac".into(), "2".into(), "-ar".into(), "44100".into(), wav.clone().into()];
        h::ejecutar(&ffmpeg, &a, Opciones { limite: Duration::from_secs(20 * 60), ..fondo() }).await?;
        let mp3 = |de: &Path, a: &Path| -> Vec<OsString> {
            vec!["-y".into(), "-i".into(), de.into(), "-codec:a".into(), "libmp3lame".into(), "-b:a".into(), "192k".into(), a.into()]
        };
        h::ejecutar(&ffmpeg, &mp3(&wav, &dir.join("mix.mp3")), fondo()).await?;

        // 3. Separar instrumentos (gráfica NVIDIA si está; si no, procesador).
        if !h::python().exists() {
            return Err("Falta el separador de instrumentos.".into());
        }
        let sep = dir.join("sep");
        let separar = |dispositivo: &'static str| {
            let e2 = e.clone();
            let a: Vec<OsString> = vec!["-m".into(), "demucs".into(), "-n".into(), "htdemucs_6s".into(), "--device".into(), dispositivo.into(), "-o".into(), sep.clone().into(), wav.clone().into()];
            async move {
                let op = Opciones {
                    grupo: Some(GRUPO),
                    limite: Duration::from_secs(60 * 60),
                    en_linea: Some(Box::new(move |l: &str| {
                        if let Some(c) = re!(r"(\d+)%\|").captures(l) {
                            let v: f64 = c[1].parse().unwrap_or(0.0);
                            e2.poner(json!({ "progress": format!("Separando instrumentos… {} %", &c[1]), "percent": pct(0.04 + 0.46 * v / 100.0) }));
                        }
                    })),
                    ..Default::default()
                };
                h::ejecutar(&h::python(), &a, op).await
            }
        };
        e.poner(json!({ "progress": "Separando instrumentos…", "percent": pct(0.04) }));
        if separar("cuda").await.is_err() {
            e.poner(json!({ "progress": "Separando instrumentos con el procesador (más lento)…" }));
            separar("cpu").await?;
        }
        let pistas_dir = sep.join("htdemucs_6s").join("mix");
        for (k, p) in PISTAS.iter().enumerate() {
            let src = pistas_dir.join(format!("{p}.wav"));
            if !src.exists() {
                continue;
            }
            e.poner(json!({ "progress": format!("Preparando pistas… ({p})"), "percent": pct(0.5 + 0.03 * k as f64 / PISTAS.len() as f64) }));
            h::ejecutar(&ffmpeg, &mp3(&src, &dir.join(format!("{p}.mp3"))), fondo()).await?;
            pistas.push(p.to_string());
        }
        let _ = std::fs::remove_dir_all(&sep);
        let _ = std::fs::remove_file(&wav);
    }
    // Solo lo elegido: las notas de cada instrumento pedido.
    let con_notas: Vec<&str> = PISTAS_NOTAS.iter().copied().filter(|x| pistas.iter().any(|p| p == x) && necesita_notas(&plan, x)).collect();
    for (k, p) in con_notas.iter().enumerate() {
        paso(&format!("Transcribiendo nota a nota… ({})", nombre_pista(p)), 0.53 + 0.27 * k as f64 / con_notas.len().max(1) as f64);
        let _ = notas(app, id, p, true).await;
    }
    if necesita_instrumentos(&plan) {
        paso("Reconociendo los instrumentos de la canción…", 0.8);
        let inst = instrumentos(app, id, true).await;
        let oido = |iid: &str| inst["instruments"].as_array().is_some_and(|a| a.iter().any(|i| i["id"] == iid));
        if pide_parte(&plan, "violin") && (explicito || oido("violin")) {
            paso("Sacando la partitura del violín…", 0.86);
            let _ = notas(app, id, "violin", true).await;
        }
        if pide_parte(&plan, "ukulele") && (explicito || oido("ukelele")) {
            paso("Transcribiendo el ukelele…", 0.88);
            let _ = notas(app, id, "ukulele", true).await;
        }
    }
    if verdad(&plan["videoTab"]) {
        paso("Buscando una tablatura en la imagen del vídeo…", 0.9);
        let _ = tab_video(app, id, true).await;
    }
    if ampliando {
        e.poner(json!({ "progress": "", "extending": false }));
    } else {
        e.poner(json!({ "status": "ready", "progress": "", "stems": pistas, "percent": 85 }));
    }
    // La letra, sola (la canción ya se puede abrir mientras se saca).
    if necesita_letra(&plan) && pistas.iter().any(|p| p == "vocals") {
        let _ = letra(app, id, false, None, true).await;
    }
    Ok(())
}

/* ---------------- Trabajos que se hacen una sola vez ---------------- */

type Trabajo = Shared<BoxFuture<'static, Value>>;
type Trabajos = StdMutex<HashMap<String, Trabajo>>;

/// El trabajo `clave` en marcha o, si no hay, uno nuevo con `hacer`. Al terminar sale del mapa.
fn una_vez(mapa: &'static Trabajos, clave: String, hacer: impl FnOnce() -> BoxFuture<'static, Value>) -> Trabajo {
    let mut m = mapa.lock().unwrap();
    if let Some(t) = m.get(&clave) {
        return t.clone();
    }
    let fut = hacer();
    let k = clave.clone();
    let t = async move {
        let v = fut.await;
        mapa.lock().unwrap().remove(&k);
        v
    }
    .boxed()
    .shared();
    m.insert(clave, t.clone());
    t
}

macro_rules! trabajos {
    () => {{
        static T: OnceLock<Trabajos> = OnceLock::new();
        T.get_or_init(Default::default)
    }};
}

fn op_fondo(fondo: bool, minutos: u64) -> Opciones<'static> {
    Opciones { grupo: fondo.then_some(GRUPO), limite: Duration::from_secs(minutos * 60), ..Default::default() }
}

/* ---------------- Notas de cada pista ---------------- */

const PISTAS_NOTAS: &[&str] = &["guitar", "bass", "piano", "vocals", "other", "violin", "ukulele"];

/// De dónde salen las notas que no salen de su propia pista, y con qué script.
fn fuente_notas(pista: &str) -> (&str, &'static str) {
    match pista {
        "ukulele" => ("mix", "stem_notes.py"),
        "violin" => ("other", "violin_notes.py"),
        "piano" => ("mix", "piano_notes.py"),
        "vocals" => ("vocals", "vocal_melody.py"),
        p => (p, "stem_notes.py"),
    }
}

/// Versión del análisis de cada pista: si cambia, las canciones viejas se rehacen solas.
fn version_notas(pista: &str) -> Option<&'static str> {
    Some(match pista {
        "ukulele" => "uke-1",
        "guitar" => "kong-3",
        "bass" => "silent-1",
        "vocals" => "crepe-1",
        "other" => "silent-1",
        "piano" => "bytedance-2",
        "violin" => "kong-violin-1",
        _ => return None,
    })
}

fn solo_si_tiene_notas(v: Option<Value>) -> Value {
    v.filter(|c| verdad(&c["notes"])).unwrap_or(Value::Null)
}

async fn notas(app: &AppHandle, id: &str, pista: &str, fondo: bool) -> Result<Value, String> {
    if !PISTAS_NOTAS.contains(&pista) {
        return Err("Pista no válida.".into());
    }
    let dir = carpeta(app, id)?;
    // La versión en alta calidad (MuScriptor), si la pediste, manda sobre la rápida.
    if let Some(hq) = h::leer_json(&dir.join(format!("{pista}-notes-hq.json"))) {
        if hq["notes"].as_array().is_some_and(|a| !a.is_empty()) {
            return Ok(hq);
        }
    }
    let cache = dir.join(format!("{pista}-notes.json"));
    let guardada = h::leer_json(&cache);
    if let Some(c) = &guardada {
        let v = c.get("version").filter(|v| !v.is_null()).and_then(Value::as_str);
        if !c["notes"].is_null() && v == version_notas(pista) {
            return Ok(c.clone());
        }
    }
    let (pista_fuente, script) = fuente_notas(pista);
    let src = dir.join(format!("{pista_fuente}.mp3"));
    if !src.exists() || !h::python().exists() {
        return Ok(solo_si_tiene_notas(guardada));
    }
    // El piano solo si el vídeo tiene pista de piano.
    if pista == "piano" && !dir.join("piano.mp3").exists() {
        return Ok(solo_si_tiene_notas(guardada));
    }
    let app2 = app.clone();
    let pista2 = pista.to_string();
    let t = una_vez(trabajos!(), format!("{id}|{pista}"), move || {
        async move {
            let ok = if script == "vocal_melody.py" { crepe().await } else { true };
            let (script, con_pista) = if ok { (script, script == "stem_notes.py") } else { ("stem_notes.py", true) };
            let mut a: Vec<OsString> = vec![h::script(&app2, script).into(), src.into(), cache.clone().into()];
            if con_pista {
                a.push(pista2.into());
            }
            match h::ejecutar(&h::python(), &a, op_fondo(fondo, 20)).await {
                Ok(_) => h::leer_json(&cache).unwrap_or(Value::Null),
                Err(e) => {
                    eprintln!("Notas: {e}");
                    solo_si_tiene_notas(guardada)
                }
            }
        }
        .boxed()
    });
    Ok(t.await)
}

/// CREPE (torchcrepe) para la melodía de la voz: se instala la primera vez.
async fn crepe() -> bool {
    static LISTO: tokio::sync::Mutex<bool> = tokio::sync::Mutex::const_new(false);
    let mut listo = LISTO.lock().await;
    if *listo {
        return true;
    }
    let py = h::python();
    let ok = h::ejecutar(&py, &["-c", "import torchcrepe"], h::con_limite(60)).await.is_ok()
        || h::ejecutar(&py, &["-m", "pip", "install", "--quiet", "torchcrepe"], h::con_limite(20 * 60)).await.is_ok();
    *listo = ok;
    ok
}

/* ---------------- Bajo y guitarra en alta calidad (MuScriptor, opcional y lento) ---------------- */

fn ms_python() -> PathBuf {
    h::carpeta().join("muscriptor").join("Scripts").join("python.exe")
}

const HQ: &[(&str, &[&str])] = &[
    ("bass", &["acoustic_bass", "electric_bass", "contrabass"]),
    ("guitar", &["acoustic_guitar", "clean_electric_guitar", "distorted_electric_guitar"]),
];

fn hq_en_marcha() -> &'static StdMutex<HashMap<String, i64>> {
    static M: OnceLock<StdMutex<HashMap<String, i64>>> = OnceLock::new();
    M.get_or_init(Default::default)
}

fn hq_estado(app: &AppHandle, id: &str) -> Result<Value, String> {
    let dir = carpeta(app, id)?;
    let hecho = HQ.iter().all(|(p, _)| dir.join(format!("{p}-notes-hq.json")).exists());
    let inicio = hq_en_marcha().lock().unwrap().get(id).copied();
    let estado = if inicio.is_some() { "working" } else if hecho { "done" } else { "none" };
    Ok(json!({ "available": ms_python().exists(), "state": estado, "started": inicio }))
}

fn hq_lanzar(app: &AppHandle, id: &str) -> Result<Value, String> {
    let dir = carpeta(app, id)?;
    let src = dir.join("mix.mp3");
    if !ms_python().exists() {
        return Err("MuScriptor no está instalado.".into());
    }
    if !src.exists() {
        return Err("Este vídeo aún no está preparado.".into());
    }
    {
        let mut m = hq_en_marcha().lock().unwrap();
        if m.contains_key(id) {
            drop(m);
            return hq_estado(app, id);
        }
        m.insert(id.to_string(), chrono::Utc::now().timestamp_millis());
    }
    let avisar = |app: &AppHandle, id: &str| {
        if let Ok(e) = hq_estado(app, id) {
            h::avisar(app, "media:hq-changed", con(&json!({ "id": id }), e));
        }
    };
    avisar(app, id);
    let (app2, id2) = (app.clone(), id.to_string());
    tauri::async_runtime::spawn(async move {
        let out = dir.join("ms-notes.json");
        let instrumentos = HQ.iter().flat_map(|(_, i)| i.iter()).copied().collect::<Vec<_>>().join(",");
        let a: Vec<OsString> = vec![h::script(&app2, "ms_notes.py").into(), src.into(), out.clone().into(), "large".into(), instrumentos.into()];
        let r = h::ejecutar(&ms_python(), &a, h::con_limite(3 * 60 * 60)).await.and_then(|_| {
            let datos = h::leer_json(&out).filter(|d| !d["groups"].is_null()).ok_or("MuScriptor no devolvió notas.")?;
            for (p, _) in HQ {
                let ns: Vec<Value> = datos["groups"][p]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|n| json!([n[0], n[1], n[2], if n[3].is_null() { json!(0.8) } else { n[3].clone() }]))
                    .collect();
                let modelo = datos["model"].as_str().filter(|m| !m.is_empty()).unwrap_or("muscriptor-large");
                h::escribir_json(&dir.join(format!("{p}-notes-hq.json")), &json!({ "model": modelo, "instrument": p, "version": "hq", "notes": ns }))
                    .map_err(|e| e.to_string())?;
            }
            Ok(())
        });
        if let Err(e) = r {
            eprintln!("MuScriptor: {e}");
        }
        hq_en_marcha().lock().unwrap().remove(&id2);
        avisar(&app2, &id2);
    });
    hq_estado(app, id)
}

/* ---------------- Pulsos, instrumentos y TAB del vídeo ---------------- */

const VERSION_PULSOS: &str = "beat-this-final0-2";

async fn pulsos(app: &AppHandle, id: &str) -> Result<Value, String> {
    let dir = carpeta(app, id)?;
    let cache = dir.join("beats.json");
    if let Some(c) = h::leer_json(&cache).filter(|c| !c["beats"].is_null() && c["version"] == VERSION_PULSOS) {
        return Ok(c);
    }
    let src = dir.join("mix.mp3");
    if !src.exists() || !h::python().exists() {
        return Ok(Value::Null);
    }
    let app2 = app.clone();
    Ok(una_vez(trabajos!(), id.to_string(), move || {
        async move {
            let a: Vec<OsString> = vec![h::script(&app2, "beats.py").into(), src.into(), cache.clone().into()];
            match h::ejecutar(&h::python(), &a, h::con_limite(10 * 60)).await {
                Ok(_) => h::leer_json(&cache).unwrap_or(Value::Null),
                Err(e) => {
                    eprintln!("Pulsos: {e}");
                    Value::Null
                }
            }
        }
        .boxed()
    })
    .await)
}

async fn instrumentos(app: &AppHandle, id: &str, fondo: bool) -> Value {
    let Ok(dir) = carpeta(app, id) else { return Value::Null };
    let cache = dir.join("instruments.json");
    if let Some(c) = h::leer_json(&cache).filter(|c| !c["instruments"].is_null()) {
        return c;
    }
    let srcs: Vec<PathBuf> = ["other", "piano", "drums"].iter().map(|p| dir.join(format!("{p}.mp3"))).filter(|f| f.exists()).collect();
    if srcs.is_empty() || !h::python().exists() {
        return Value::Null;
    }
    let app2 = app.clone();
    una_vez(trabajos!(), id.to_string(), move || {
        async move {
            let mut a: Vec<OsString> = vec![h::script(&app2, "instruments.py").into(), cache.clone().into()];
            a.extend(srcs.into_iter().map(OsString::from));
            match h::ejecutar(&h::python(), &a, op_fondo(fondo, 20)).await {
                Ok(_) => h::leer_json(&cache).unwrap_or(Value::Null),
                Err(e) => {
                    eprintln!("Instrumentos: {e}");
                    Value::Null
                }
            }
        }
        .boxed()
    })
    .await
}

const VERSION_TAB: i64 = 1;

/// La partitura y la TAB sobreimpresas en muchos covers: se leen de la imagen y cada número se alinea
/// con la misma nota que oye la red en el audio (video-tab.json).
async fn tab_video(app: &AppHandle, id: &str, fondo: bool) -> Value {
    let Ok(dir) = carpeta(app, id) else { return Value::Null };
    let cache = dir.join("video-tab.json");
    if let Some(c) = h::leer_json(&cache).filter(|c| c["version"] == VERSION_TAB && c.get("aligned").is_some()) {
        return c;
    }
    let video = h::leer_json(&dir.join("meta.json")).map(|m| s(&m["video"])).filter(|v| !v.is_empty() && Path::new(v).exists());
    let ffmpeg = h::en_path("ffmpeg.exe");
    let (Some(video), Some(ffmpeg)) = (video, ffmpeg) else { return Value::Null };
    if !h::python().exists() {
        return Value::Null;
    }
    let (app2, id2) = (app.clone(), id.to_string());
    una_vez(trabajos!(), id.to_string(), move || {
        async move {
            let r: Result<Value, String> = async {
                let a: Vec<OsString> = vec![h::script(&app2, "tab_from_video.py").into(), video.into(), ffmpeg.into(), cache.clone().into()];
                h::ejecutar(&h::python(), &a, op_fondo(fondo, 30)).await?;
                let datos = h::leer_json(&cache);
                if !datos.as_ref().is_some_and(|d| verdad(&d["found"])) {
                    h::escribir_json(&cache, &json!({ "found": false, "version": VERSION_TAB, "aligned": 0 })).map_err(|e| e.to_string())?;
                    return Ok(h::leer_json(&cache).unwrap_or(Value::Null));
                }
                // Las notas que oye la red, del mismo instrumento, para afinar el momento de cada número.
                let inst = if datos.as_ref().is_some_and(|d| d["instrument"] == "ukulele") { "ukulele" } else { "guitar" };
                let oidas = notas(&app2, &id2, inst, false).await.unwrap_or(Value::Null);
                let archivo = cache.with_file_name(format!("{inst}-notes.json"));
                if oidas["notes"].as_array().is_some_and(|a| !a.is_empty()) && archivo.exists() {
                    let a: Vec<OsString> = vec![h::script(&app2, "tab_from_video.py").into(), "--align".into(), cache.clone().into(), archivo.into()];
                    if let Err(e) = h::ejecutar(&h::python(), &a, h::con_limite(10 * 60)).await {
                        eprintln!("Alinear TAB: {e}");
                    }
                }
                let mut d = h::leer_json(&cache).unwrap_or(Value::Null);
                if d.is_object() {
                    d["version"] = json!(VERSION_TAB);
                    if d["aligned"].is_null() {
                        d["aligned"] = json!(0);
                    }
                    h::escribir_json(&cache, &d).map_err(|e| e.to_string())?;
                }
                Ok(d)
            }
            .await;
            r.unwrap_or_else(|e| {
                eprintln!("TAB del vídeo: {e}");
                Value::Null
            })
        }
        .boxed()
    })
    .await
}

/* ---------------- Letra: oficial (LRCLIB) y transcrita de la voz (Whisper) ---------------- */

fn avance_letra(app: &AppHandle, id: &str, mensaje: &str, extra: Value) {
    h::avisar(app, "media:lyrics-progress", con(&json!({ "id": id, "message": mensaje }), extra));
}

async fn asegurar_whisper(app: &AppHandle) {
    let py = h::python();
    for (modulo, paquete) in [("faster_whisper", "faster-whisper"), ("whisper", "openai-whisper")] {
        if h::ejecutar(&py, &["-c", &format!("import {modulo}")], h::con_limite(60)).await.is_err() {
            h::avisar(app, "media:lyrics-progress", json!({ "message": "Instalando el reconocimiento de voz (Whisper, solo la primera vez)…" }));
            if let Err(e) = h::ejecutar(&py, &["-m", "pip", "install", "--quiet", paquete], h::con_limite(20 * 60)).await {
                eprintln!("{paquete}: {e}");
            }
        }
    }
}

/// Duración de la canción en segundos (para elegir la versión con la misma duración en LRCLIB).
async fn duracion(dir: &Path) -> f64 {
    let Some(probe) = h::en_path("ffprobe.exe") else { return 0.0 };
    let Some(f) = ["mix.mp3", "vocals.mp3"].iter().map(|f| dir.join(f)).find(|f| f.exists()) else { return 0.0 };
    let a: Vec<OsString> = vec!["-v".into(), "error".into(), "-show_entries".into(), "format=duration".into(), "-of".into(), "csv=p=0".into(), f.into()];
    h::ejecutar(&probe, &a, h::con_limite(30)).await.ok().and_then(|t| t.trim().parse().ok()).unwrap_or(0.0)
}

fn num(v: &Value) -> f64 {
    v.as_f64().unwrap_or(0.0)
}

/// La letra oficial guardada o, si no se ha buscado, la busca en LRCLIB. Si no se encontró, se vuelve a
/// probar pasadas dos semanas. Sin conexión falla y no guarda nada.
async fn letra_oficial(app: &AppHandle, id: &str, refrescar: bool) -> Result<Value, String> {
    let dir = carpeta(app, id)?;
    let archivo = dir.join("lyrics-official.json");
    let guardada = h::leer_json(&archivo);
    let vieja = guardada.as_ref().is_some_and(|c| {
        let t = c["fetchedAt"].as_str().and_then(|f| chrono::DateTime::parse_from_rfc3339(f).ok()).map_or(0, |d| d.timestamp_millis());
        !verdad(&c["match"]) && chrono::Utc::now().timestamp_millis() - t > 14 * 24 * 3600 * 1000
    });
    if let Some(c) = &guardada {
        if !refrescar && !vieja {
            return Ok(c.clone());
        }
    }
    let meta = h::leer_json(&dir.join("meta.json")).unwrap_or(json!({}));
    if !verdad(&meta["title"]) {
        return Ok(guardada.unwrap_or(Value::Null));
    }
    let g = guardada.clone().unwrap_or(json!({}));
    let dur = if num(&g["duration"]) != 0.0 { num(&g["duration"]) } else { duracion(&dir).await };
    avance_letra(app, id, "Buscando la letra oficial…", json!({}));
    // Vídeos con solo el título («Babydoll»): el canal de YouTube dice el artista.
    let subidor = if !g["uploader"].is_null() {
        g["uploader"].clone()
    } else if meta["kind"] == "url" {
        letras::canal_youtube(&s(&meta["source"])).await.map_or(Value::Null, Value::from)
    } else {
        Value::Null
    };
    let hallada = letras::buscar_oficial(&json!({ "title": meta["title"], "duration": dur, "uploader": subidor }), Duration::from_secs(8)).await?;
    let mut r = json!({ "source": "lrclib", "fetchedAt": ahora_iso(), "duration": dur, "uploader": subidor, "query": hallada["query"], "match": hallada["match"] });
    if verdad(&g["use"]) {
        r["use"] = g["use"].clone();
    }
    h::escribir_json(&archivo, &r).map_err(|e| e.to_string())?;
    Ok(r)
}

/// Saca la letra: primero la oficial (rápido, por internet) y después lo que oye Whisper en la voz.
/// Un solo trabajo por canción; avisa del progreso y de que terminó.
async fn letra(app: &AppHandle, id: &str, forzar: bool, idioma: Option<String>, fondo: bool) -> Value {
    let (app2, id2) = (app.clone(), id.to_string());
    una_vez(trabajos!(), id.to_string(), move || {
        async move {
            let r: Result<Value, String> = async {
                let dir = carpeta(&app2, &id2)?;
                if let Err(e) = letra_oficial(&app2, &id2, false).await {
                    eprintln!("LRCLIB: {e}"); // sin conexión: queda la transcrita
                }
                let cache = dir.join("lyrics.json");
                if let Some(c) = h::leer_json(&cache).filter(|c| !c["segments"].is_null()) {
                    if !forzar {
                        return Ok(c);
                    }
                }
                let src = dir.join("vocals.mp3");
                if !src.exists() || !h::python().exists() {
                    return Ok(Value::Null);
                }
                avance_letra(&app2, &id2, "Preparando el reconocimiento de voz…", json!({}));
                asegurar_whisper(&app2).await;
                let idioma = idioma.filter(|l| re!(r"^[a-z]{2}$").is_match(l)).unwrap_or_else(|| "auto".into());
                let titulo = h::leer_json(&dir.join("meta.json")).map(|m| s(&m["title"])).unwrap_or_default();
                let a: Vec<OsString> = vec![h::script(&app2, "lyrics.py").into(), src.into(), cache.clone().into(), h::carpeta().join("whisper-models").into(), idioma.into(), titulo.into()];
                let (app3, id3) = (app2.clone(), id2.clone());
                let op = Opciones {
                    grupo: fondo.then_some(GRUPO),
                    limite: Duration::from_secs(30 * 60),
                    en_linea: Some(Box::new(move |l: &str| {
                        if !l.contains(['%', '|']) {
                            avance_letra(&app3, &id3, l.trim(), json!({}));
                        }
                    })),
                    ..Default::default()
                };
                h::ejecutar(&h::python(), &a, op).await?;
                Ok(h::leer_json(&cache).unwrap_or(Value::Null))
            }
            .await;
            avance_letra(&app2, &id2, "", json!({ "done": true }));
            r.unwrap_or_else(|e| {
                eprintln!("Whisper: {e}");
                Value::Null
            })
        }
        .boxed()
    })
    .await
}

/* ---------------- Comandos ---------------- */

#[tauri::command]
pub fn media_list(app: AppHandle) -> Vec<Value> {
    lista(&app)
}

async fn elegir_medios(app: &AppHandle, titulo: &str) -> Vec<PathBuf> {
    partituras::elegir(app, titulo, "Vídeo y audio", EXT_MEDIOS, true).await
}

fn titulo_de(f: &Path) -> String {
    f.file_stem().unwrap_or_default().to_string_lossy().into_owned()
}

#[tauri::command]
pub async fn media_add_file(app: AppHandle) -> Result<Vec<Value>, String> {
    let fs = elegir_medios(&app, "Añadir vídeo o audio").await;
    fs.iter().map(|f| crear(&app, &titulo_de(f), &f.to_string_lossy(), "file", None)).collect()
}

/// Elegir primero el archivo y después qué analizar (el botón «Analizar» de la app).
#[tauri::command]
pub async fn media_pick_files(app: AppHandle) -> Vec<String> {
    elegir_medios(&app, "Elegir vídeo o audio").await.into_iter().map(|p| p.to_string_lossy().into_owned()).collect()
}

#[tauri::command]
pub fn media_add_files(app: AppHandle, paths: Option<Vec<Value>>, plan: Option<Value>) -> Result<Vec<Value>, String> {
    let elegido = plan_pedido(plan)?;
    let fs: Vec<PathBuf> = paths
        .unwrap_or_default()
        .iter()
        .map(|p| PathBuf::from(match p { Value::String(t) => t.clone(), o => o.to_string() }))
        .filter(|f| f.is_absolute() && EXT_MEDIOS.contains(&ext_de(f).as_str()) && f.exists())
        .collect();
    if fs.is_empty() {
        return Err("No se encuentra el archivo.".into());
    }
    fs.iter().map(|f| crear(&app, &titulo_de(f), &f.to_string_lossy(), "file", elegido.clone())).collect()
}

/// Añadir análisis a un vídeo que ya estaba (p. ej. el karaoke después de haber pedido solo acordes).
#[tauri::command]
pub fn media_extend_plan(app: AppHandle, id: String, plan: Option<Value>) -> Result<Value, String> {
    let meta = h::leer_json(&carpeta(&app, &id)?.join("meta.json")).ok_or("Vídeo no encontrado.")?;
    let Some(mas) = plan_pedido(plan)? else { return Ok(meta) };
    let dir = carpeta(&app, &id)?;
    let nuevo = {
        let _c = candado_meta().lock().unwrap_or_else(|e| e.into_inner());
        let mut n = h::leer_json(&dir.join("meta.json")).unwrap_or(meta);
        n["plan"] = unir_planes(&plan_de(&n), &mas).unwrap_or(Value::Null);
        escribir_meta(&dir, &n);
        n
    };
    h::avisar(&app, "media:changed", nuevo.clone());
    encolar(&app, &id);
    Ok(nuevo)
}

fn cabecera(r: &tauri::ipc::Request<'_>, k: &str) -> String {
    let v = r.headers().get(k).and_then(|v| v.to_str().ok()).unwrap_or("");
    percent_encoding::percent_decode_str(v).decode_utf8_lossy().into_owned()
}

fn cuerpo<'a>(r: &'a tauri::ipc::Request<'_>) -> &'a [u8] {
    match r.body() {
        tauri::ipc::InvokeBody::Raw(b) => b,
        _ => &[],
    }
}

/// Nombre limpio como en Electron: sin \ / : * ? " < > |, 80 caracteres.
fn nombre_limpio(n: &str, cambio: &str, defecto: &str) -> String {
    let t = re!(r#"[\\/:*?"<>|]"#).replace_all(n, cambio);
    let t = cortar_utf16(&t, 80).trim().to_string();
    if t.is_empty() { defecto.into() } else { t }
}

#[tauri::command]
pub fn media_add_recording(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<Value, String> {
    let b = cuerpo(&request);
    if b.len() < 1000 || b.len() > 300 * 1024 * 1024 {
        return Err("Grabación no válida.".into());
    }
    let dir = asistente::datos(&app).join("lyra-captures");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let f = dir.join(format!("{}.webm", chrono::Utc::now().timestamp_millis()));
    std::fs::write(&f, b).map_err(|e| e.to_string())?;
    let t = cabecera(&request, "title");
    let nombre = nombre_limpio(if t.is_empty() { "Canción del PC" } else { &t }, " ", "Canción del PC");
    crear(&app, &nombre, &f.to_string_lossy(), "file", None)
}

#[tauri::command]
pub async fn media_add_url(app: AppHandle, url: Option<String>, plan: Option<Value>) -> Result<Value, String> {
    let texto = url.unwrap_or_default().trim().to_string();
    let elegido = plan_pedido(plan)?;
    if !re!(r"(?i)^https?://\S+$").is_match(&texto) {
        return Err("Pega un enlace que empiece por http.".into());
    }
    let a: Vec<OsString> = ["--no-playlist", "--skip-download", "--print", "%(title)s", &texto].iter().map(OsString::from).collect();
    let titulo = ytdlp(a, h::con_limite(90))
        .await
        .ok()
        .and_then(|t| t.trim().lines().last().map(|l| l.trim().to_string()))
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| "Vídeo".into());
    crear(&app, &titulo, &texto, "url", elegido)
}

#[tauri::command]
pub fn media_read(app: AppHandle, id: String, stem: String) -> Result<tauri::ipc::Response, String> {
    if stem != "mix" && !PISTAS.contains(&stem.as_str()) {
        return Err("Pista no válida.".into());
    }
    let b = std::fs::read(carpeta(&app, &id)?.join(format!("{stem}.mp3"))).map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(b))
}

#[tauri::command]
pub async fn media_stem_notes(app: AppHandle, id: String, stem: String, background: Option<bool>) -> Result<Value, String> {
    notas(&app, &id, &stem, background.unwrap_or(false)).await
}

#[tauri::command]
pub fn media_hq_status(app: AppHandle, id: String) -> Result<Value, String> {
    hq_estado(&app, &id)
}

#[tauri::command]
pub fn media_hq_notes(app: AppHandle, id: String) -> Result<Value, String> {
    hq_lanzar(&app, &id)
}

#[tauri::command]
pub fn media_hq_reset(app: AppHandle, id: String) -> Result<Value, String> {
    let dir = carpeta(&app, &id)?;
    for (p, _) in HQ {
        let _ = std::fs::remove_file(dir.join(format!("{p}-notes-hq.json")));
    }
    hq_estado(&app, &id)
}

#[tauri::command]
pub async fn media_beats(app: AppHandle, id: String) -> Result<Value, String> {
    pulsos(&app, &id).await
}

/// Acordes, tempo y compases ya calculados (analysis.json): así no se rehace al abrir el vídeo.
#[tauri::command]
pub fn media_analysis(app: AppHandle, id: String) -> Result<Value, String> {
    Ok(h::leer_json(&carpeta(&app, &id)?.join("analysis.json")).unwrap_or(Value::Null))
}

#[tauri::command]
pub fn media_save_analysis(app: AppHandle, id: String, data: Option<Value>) -> Result<bool, String> {
    let d = data.filter(|d| d["result"].is_object() && d["result"]["bars"].is_array()).ok_or("Análisis no válido.")?;
    escribir_atomico(&carpeta(&app, &id)?.join("analysis.json"), &d)?;
    Ok(true)
}

#[tauri::command]
pub async fn media_instruments(app: AppHandle, id: String, background: Option<bool>) -> Result<Value, String> {
    carpeta(&app, &id)?;
    Ok(instrumentos(&app, &id, background.unwrap_or(false)).await)
}

/// Qué instrumentos suenan de verdad en un vídeo (para «Yo toco»): solo lee lo ya hecho.
#[tauri::command]
pub fn media_plays(app: AppHandle, id: String) -> Result<Value, String> {
    static CACHE: OnceLock<StdMutex<HashMap<String, (String, Value)>>> = OnceLock::new();
    let dir = carpeta(&app, &id)?;
    let sello = std::fs::read_dir(&dir)
        .map(|rd| {
            let mut v: Vec<String> = rd
                .flatten()
                .filter_map(|f| {
                    let n = f.file_name().to_string_lossy().into_owned();
                    let sirve = n.ends_with("-notes.json") || n == "instruments.json" || n == "video-tab.json";
                    let t = f.metadata().ok()?.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis();
                    sirve.then(|| format!("{n}:{t}"))
                })
                .collect();
            v.sort();
            v.join("|")
        })
        .unwrap_or_default();
    let cache = CACHE.get_or_init(Default::default);
    if let Some((s, v)) = cache.lock().unwrap().get(&id) {
        if *s == sello {
            return Ok(v.clone());
        }
    }
    let cuenta = |p: &str| h::leer_json(&dir.join(format!("{p}-notes.json"))).and_then(|j| j["notes"].as_array().map(Vec::len)).unwrap_or(0);
    let inst = h::leer_json(&dir.join("instruments.json")).unwrap_or(Value::Null);
    let vtab = h::leer_json(&dir.join("video-tab.json")).unwrap_or(Value::Null);
    let violin: f64 = inst["instruments"].as_array().into_iter().flatten().filter(|i| i["id"] == "violin").map(|i| num(&i["seconds"])).sum();
    let v = json!({ "piano": cuenta("piano"), "guitar": cuenta("guitar"), "bass": cuenta("bass"), "vocals": cuenta("vocals"), "violinSeconds": violin, "ukulele": vtab["instrument"] == "ukulele" });
    cache.lock().unwrap().insert(id, (sello, v.clone()));
    Ok(v)
}

#[tauri::command]
pub async fn media_video_tab(app: AppHandle, id: String) -> Result<Value, String> {
    carpeta(&app, &id)?;
    Ok(tab_video(&app, &id, false).await)
}

/// Notas corregidas a mano (<pista>-notes-edited.json): recalcular las automáticas nunca las toca.
fn archivo_editadas(app: &AppHandle, id: &str, nombre: &str) -> Result<PathBuf, String> {
    if !PISTAS_NOTAS.contains(&nombre) {
        return Err("Pista no válida.".into());
    }
    Ok(carpeta(app, id)?.join(format!("{nombre}-notes-edited.json")))
}

#[tauri::command]
pub fn media_saved_notes(app: AppHandle, id: String, name: String) -> Result<Value, String> {
    Ok(h::leer_json(&archivo_editadas(&app, &id, &name)?).unwrap_or(Value::Null))
}

/// Guardar null es «volver a la automática»: las correcciones pasan a <pista>-notes-edited.bak.json.
#[tauri::command]
pub fn media_save_notes(app: AppHandle, id: String, name: String, data: Option<Value>) -> Result<bool, String> {
    let f = archivo_editadas(&app, &id, &name)?;
    match data {
        None | Some(Value::Null) => {
            if f.exists() {
                std::fs::rename(&f, f.with_file_name(format!("{name}-notes-edited.bak.json"))).map_err(|e| e.to_string())?;
            }
            Ok(true)
        }
        Some(d) if d["notes"].is_array() => escribir_atomico(&f, &d).map(|_| true),
        Some(_) => Err("Notas no válidas.".into()),
    }
}

/// Sin `create` solo devuelve la guardada; con `force` la vuelve a transcribir.
#[tauri::command]
pub async fn media_lyrics(app: AppHandle, id: String, options: Option<Value>) -> Result<Value, String> {
    let o = options.unwrap_or(json!({}));
    let guardada = h::leer_json(&carpeta(&app, &id)?.join("lyrics.json"));
    if let Some(c) = guardada.filter(|c| !c["segments"].is_null()) {
        if !verdad(&o["force"]) {
            return Ok(c);
        }
    }
    if !verdad(&o["create"]) {
        return Ok(Value::Null);
    }
    Ok(letra(&app, &id, verdad(&o["force"]), o["language"].as_str().map(String::from), verdad(&o["background"])).await)
}

/// La oficial guardada (o buscarla); `use` elige cuál se muestra; `artist`/`track` buscan otra.
#[tauri::command]
pub async fn media_lyrics_official(app: AppHandle, id: String, options: Option<Value>) -> Result<Value, String> {
    let o = options.unwrap_or(json!({}));
    let dir = carpeta(&app, &id)?;
    let archivo = dir.join("lyrics-official.json");
    if o["use"] == "official" || o["use"] == "transcribed" {
        let Some(g) = h::leer_json(&archivo) else { return Ok(Value::Null) };
        let n = con(&g, json!({ "use": o["use"] }));
        h::escribir_json(&archivo, &n).map_err(|e| e.to_string())?;
        return Ok(n);
    }
    let tema = s(&o["track"]).trim().to_string();
    if !tema.is_empty() {
        let g = h::leer_json(&archivo);
        let gd = g.as_ref().map_or(0.0, |g| num(&g["duration"]));
        let dur = if gd != 0.0 { gd } else { duracion(&dir).await };
        let artista = match &o["artist"] {
            Value::Null => String::new(),
            Value::String(t) => t.trim().to_string(),
            v => v.to_string(),
        };
        let hallada = letras::buscar_exacta(&artista, &tema, dur, Duration::from_secs(8))
            .await
            .map_err(|_| "No hay conexión con LRCLIB. Revisa internet y vuelve a probar.".to_string())?;
        if hallada["match"].is_null() {
            return Ok(con(&g.unwrap_or(json!({})), json!({ "notFound": true })));
        }
        let subidor = g.as_ref().map_or(Value::Null, |g| g["uploader"].clone());
        let r = json!({ "source": "lrclib", "fetchedAt": ahora_iso(), "duration": dur, "uploader": subidor, "query": hallada["query"], "match": hallada["match"], "manual": true, "use": "official" });
        h::escribir_json(&archivo, &r).map_err(|e| e.to_string())?;
        return Ok(r);
    }
    if verdad(&o["cachedOnly"]) {
        return Ok(h::leer_json(&archivo).unwrap_or(Value::Null));
    }
    Ok(match letra_oficial(&app, &id, verdad(&o["refresh"])).await {
        Ok(v) => v,
        Err(_) => h::leer_json(&archivo).unwrap_or(Value::Null),
    })
}

#[tauri::command]
pub fn media_lyrics_save(app: AppHandle, id: String, lyrics: Option<Value>) -> Result<bool, String> {
    let l = lyrics.filter(|l| l["segments"].is_array()).ok_or("Letra no válida.")?;
    h::escribir_json(&carpeta(&app, &id)?.join("lyrics.json"), &con(&l, json!({ "edited": true }))).map_err(|e| e.to_string())?;
    Ok(true)
}

/// Exportar para FL Studio: una carpeta «FL Studio» con el MIDI multipista y cada pista en WAV (44,1 kHz,
/// 16 bits), todas desde el segundo 0 para que encajen al arrastrarlas a la Playlist.
#[tauri::command]
pub async fn media_export_daw(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let id = cabecera(&request, "id");
    let dir = carpeta(&app, &id)?;
    let meta = h::leer_json(&dir.join("meta.json")).ok_or("Vídeo no encontrado.")?;
    let ffmpeg = h::en_path("ffmpeg.exe").ok_or("Falta ffmpeg.")?;
    let out = dir.join("FL Studio");
    std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
    let nombre = cabecera(&request, "name");
    let base = if nombre.is_empty() { s(&meta["title"]) } else { nombre };
    let seguro = nombre_limpio(if base.is_empty() { "cancion" } else { &base }, "", "cancion");
    std::fs::write(out.join(format!("{seguro} (MIDI).mid")), cuerpo(&request)).map_err(|e| e.to_string())?;
    let relleno: f64 = cabecera(&request, "pad").parse().unwrap_or(0.0);
    let bpm: f64 = cabecera(&request, "bpm").parse().unwrap_or(0.0);
    let tempo = if bpm != 0.0 { format!("{} BPM", bpm.round()) } else { "el del MIDI".into() };
    let leeme = [
        format!("Tempo: {tempo} (pon el mismo en FL Studio)."),
        "Arrastra el .mid y los .wav al principio de la Playlist (compás 1).".into(),
        format!("El audio lleva {relleno:.3} s de silencio delante para que el primer compás de la canción caiga en una barra, igual que en el MIDI."),
        "Si el tempo de la grabación se mueve un poco, puede haber una pequeña deriva hacia el final.".into(),
    ]
    .join("\r\n");
    // Con marca UTF-8 para que el Bloc de notas muestre bien las tildes.
    std::fs::write(out.join("LEEME.txt"), format!("\u{FEFF}{leeme}\r\n")).map_err(|e| e.to_string())?;
    let etiqueta = |p: &str| match p {
        "vocals" => "Voz",
        "drums" => "Bateria",
        "bass" => "Bajo",
        "guitar" => "Guitarra",
        "piano" => "Piano",
        "other" => "Otros",
        _ => "Mezcla completa",
    };
    let ms = (relleno * 1000.0).round().max(0.0) as i64;
    for p in PISTAS.iter().copied().chain(["mix"]) {
        let src = dir.join(format!("{p}.mp3"));
        if !src.exists() {
            continue;
        }
        let mut a: Vec<OsString> = vec!["-y".into(), "-i".into(), src.into()];
        if ms > 0 {
            a.push("-af".into());
            a.push(format!("adelay={ms}:all=1").into());
        }
        for x in ["-ar", "44100", "-c:a", "pcm_s16le"] {
            a.push(x.into());
        }
        a.push(out.join(format!("{seguro} - {}.wav", etiqueta(p))).into());
        h::ejecutar(&ffmpeg, &a, h::con_limite(5 * 60)).await?;
    }
    partituras::abrir(&app, &out);
    Ok(out.to_string_lossy().into_owned())
}

/// El vídeo para la etiqueta <video>: WebView2 no abre file://, así que se sirve por el protocolo de
/// recursos de Tauri, que solo deja leer los archivos que se permiten uno a uno aquí.
#[tauri::command]
pub fn media_video_url(app: AppHandle, id: String) -> Result<Value, String> {
    let dir = carpeta(&app, &id)?;
    let Some(meta) = h::leer_json(&dir.join("meta.json")) else { return Ok(Value::Null) };
    let v = PathBuf::from(s(&meta["video"]));
    if v.as_os_str().is_empty() || !v.exists() {
        return Ok(Value::Null);
    }
    // Solo un vídeo: el descargado en la carpeta de la canción o el archivo que importaste (su origen).
    // Aunque alguien cambie meta.json, la página no puede leer así otro archivo del PC.
    let es_video = EXT_VIDEO.contains(&ext_de(&v).as_str());
    let real = std::fs::canonicalize(&v).ok();
    let en_su_carpeta = real.as_ref().zip(std::fs::canonicalize(&dir).ok()).is_some_and(|(r, d)| r.starts_with(d));
    let es_su_origen = meta["kind"] == "file" && real.is_some() && real == std::fs::canonicalize(s(&meta["source"])).ok();
    if !es_video || !(en_su_carpeta || es_su_origen) {
        return Ok(Value::Null);
    }
    use tauri::Manager;
    app.asset_protocol_scope().allow_file(&v).map_err(|e| e.to_string())?;
    let enc = percent_encoding::utf8_percent_encode(&v.to_string_lossy(), URI_COMPONENTE).to_string();
    Ok(json!(format!("http://asset.localhost/{enc}")))
}

/// Lo que encodeURIComponent deja sin codificar (como convertFileSrc de Tauri).
const URI_COMPONENTE: &percent_encoding::AsciiSet =
    &percent_encoding::NON_ALPHANUMERIC.remove(b'-').remove(b'_').remove(b'.').remove(b'!').remove(b'~').remove(b'*').remove(b'\'').remove(b'(').remove(b')');

#[tauri::command]
pub fn media_retry(app: AppHandle, id: String) -> Result<bool, String> {
    carpeta(&app, &id)?;
    encolar(&app, &id);
    Ok(true)
}

#[tauri::command]
pub fn media_delete(app: AppHandle, id: String) -> Result<bool, String> {
    let d = carpeta(&app, &id)?;
    if d.exists() {
        std::fs::remove_dir_all(&d).map_err(|e| e.to_string())?;
    }
    h::avisar(&app, "media:changed", json!({ "id": id, "deleted": true }));
    Ok(true)
}

#[tauri::command]
pub fn media_reveal(app: AppHandle, id: String) -> Result<bool, String> {
    partituras::abrir(&app, &carpeta(&app, &id)?);
    Ok(true)
}

#[tauri::command]
pub fn media_pause_state() -> Value {
    estado_pausa()
}

#[tauri::command]
pub fn media_set_paused(app: AppHandle, paused: Option<bool>) -> Value {
    let p = paused.unwrap_or(false);
    if p { h::pausar_grupo(GRUPO) } else { h::reanudar_grupo(GRUPO) }
    let _ = h::escribir_json(&archivo_pausa(&app), &json!({ "paused": p }));
    let e = estado_pausa();
    h::avisar(&app, "media:paused", e.clone());
    e
}

/// Al abrir la app: retomar lo que quedó a medias (si lo dejaste en pausa, sigue en pausa).
pub fn iniciar(app: &AppHandle) {
    if h::leer_json(&archivo_pausa(app)).is_some_and(|v| v["paused"] == true) {
        h::pausar_grupo(GRUPO);
    }
    for e in lista(app) {
        if e["status"] == "pending" || e["status"] == "working" || verdad(&e["extending"]) {
            encolar(app, e["id"].as_str().unwrap_or(""));
        }
    }
}

#[cfg(test)]
mod pruebas {
    use super::*;

    /// Los mismos casos pasados por sanitizePlan y mergePlans de media.cjs (scripts/paridad.cjs).
    #[test]
    fn paridad_con_javascript() {
        let c: Value = serde_json::from_str(include_str!("../tests/paridad/medios.json")).unwrap();
        let mut fallos = Vec::new();
        for p in c["planes"].as_array().unwrap() {
            let r = limpiar_plan(&p["entrada"]).unwrap_or(Value::Null);
            if r != p["salida"] {
                fallos.push(format!("limpiar_plan({}): JS {} / Rust {r}", p["entrada"], p["salida"]));
            }
        }
        for u in c["uniones"].as_array().unwrap() {
            let r = unir_planes(&u["a"], &u["b"]).unwrap_or(Value::Null);
            if r != u["salida"] {
                fallos.push(format!("unir_planes: JS {} / Rust {r}", u["salida"]));
            }
        }
        for e in c["errores"].as_array().unwrap() {
            let r = error_descarga(e["entrada"].as_str().unwrap());
            if r != e["salida"] {
                fallos.push(format!("error_descarga: JS {} / Rust {r}", e["salida"]));
            }
        }
        assert!(fallos.is_empty(), "{} diferencias:\n{}", fallos.len(), fallos.join("\n"));
    }

    #[test]
    fn ids_que_salen_de_la_carpeta_no_valen() {
        for malo in ["", ".", "..", "../x", "a\\..\\b", "a/b", "C:x", "..\\Documentos"] {
            assert!(!id_valido(malo), "{malo:?} no debería valer");
        }
        for bueno in ["Coldplay - Yellow", "Canción 2", "Hips Don't Lie (Official 4K Video)", "Wait.. what", "...Baby One More Time"] {
            assert!(id_valido(bueno));
        }
    }
}
