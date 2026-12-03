//! Biblioteca de partituras: Documentos\iMelody\Partituras\<obra>\
//!   meta.json      título, origen, estado y páginas
//!   original.*     copia del archivo que añadiste
//!   xml\NNN.xml    MusicXML de cada página o movimiento, en orden (la app los une al abrirla)
//! Los PDF e imágenes se leen con Audiveris; antes cada página se pasa a una imagen de 300 ppp.
//! Es scores.cjs de la versión de Electron, con los mismos archivos: las dos versiones comparten biblioteca.
use crate::herramientas::{self as h, Cancelar, Opciones};
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Mutex as StdMutex, OnceLock};
use std::time::Duration;
use tauri::AppHandle;

/// Versión del conversor: lo que falló con una anterior se reintenta solo al actualizar.
const VERSION_CONVERSOR: u64 = 2;
pub const EXTENSIONES: &[&str] = &[".pdf", ".png", ".jpg", ".jpeg", ".tif", ".tiff", ".mxl", ".musicxml", ".xml", ".mid", ".midi"];
/// Lo que se recoge de tus carpetas del escritorio: sin MIDI, para no meter los MIDI sueltos que tengas ahí.
const EXT_ESCRITORIO: &[&str] = &[".pdf", ".png", ".jpg", ".jpeg", ".tif", ".tiff", ".mxl", ".musicxml", ".xml"];

pub fn biblioteca(app: &AppHandle) -> PathBuf {
    h::documentos(app, &["Partituras"])
}

/// Carpeta para dejar partituras nuevas: se procesan solas.
pub fn bandeja(app: &AppHandle) -> PathBuf {
    h::documentos(app, &["Partituras", "Añadir aquí"])
}

pub fn ext_de(p: &Path) -> String {
    p.extension().map(|e| format!(".{}", e.to_string_lossy().to_lowercase())).unwrap_or_default()
}

/// Para ordenar como localeCompare('es'): sin mayúsculas ni tildes.
pub fn clave_orden(s: &str) -> String {
    s.chars()
        .flat_map(char::to_lowercase)
        .map(|c| match c {
            'á' | 'à' | 'ä' | 'â' => 'a',
            'é' | 'è' | 'ë' | 'ê' => 'e',
            'í' | 'ì' | 'ï' | 'î' => 'i',
            'ó' | 'ò' | 'ö' | 'ô' => 'o',
            'ú' | 'ù' | 'ü' | 'û' => 'u',
            'ñ' => 'n',
            c => c,
        })
        .collect()
}

pub fn lista(app: &AppHandle) -> Vec<Value> {
    let raiz = biblioteca(app);
    let mut v: Vec<Value> = std::fs::read_dir(&raiz)
        .into_iter()
        .flatten()
        .filter_map(|e| e.ok())
        .filter(|e| e.path().is_dir())
        .filter_map(|e| h::leer_json(&e.path().join("meta.json")))
        .collect();
    v.sort_by_key(|m| clave_orden(m["title"].as_str().unwrap_or("")));
    v
}

/// La carpeta de una obra; un id con rutas («..», barras) no vale.
pub fn carpeta_obra(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    if id.is_empty() || id == "." || id == ".." || id.contains(['/', '\\', ':']) {
        return Err("Partitura no válida.".into());
    }
    Ok(biblioteca(app).join(id))
}

fn con(meta: &Value, cambios: Value) -> Value {
    let mut m = meta.as_object().cloned().unwrap_or_default();
    for (k, v) in cambios.as_object().cloned().unwrap_or_default() {
        m.insert(k, v);
    }
    Value::Object(m)
}

fn guardar_meta(app: &AppHandle, meta: &Value) {
    let Some(id) = meta["id"].as_str() else { return };
    let Ok(dir) = carpeta_obra(app, id) else { return };
    // Si la borraste mientras se convertía, no se vuelve a crear.
    if !dir.exists() {
        return;
    }
    let _ = h::escribir_json(&dir.join("meta.json"), meta);
    h::avisar(app, "scores:changed", meta.clone());
}

/// Clave para no importar dos veces el mismo archivo: su contenido, no su nombre.
pub fn clave_bytes(b: &[u8]) -> String {
    let d = Sha1::digest(b);
    format!("sha1:{}", d.iter().map(|x| format!("{x:02x}")).collect::<String>())
}

fn tipo_de(ext: &str) -> &'static str {
    match ext {
        ".mxl" | ".musicxml" | ".xml" => "musicxml",
        ".pdf" => "pdf",
        ".mid" | ".midi" => "midi",
        _ => "image",
    }
}

fn ahora() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

/// Importa un archivo; devuelve su entrada y si es nueva (para contar bien lo añadido).
pub fn agregar_archivo(app: &AppHandle, archivo: &Path, extra: Value) -> Option<(Value, bool)> {
    let ext = ext_de(archivo);
    if !EXTENSIONES.contains(&ext.as_str()) {
        return None;
    }
    let bytes = std::fs::read(archivo).ok()?;
    let clave = clave_bytes(&bytes);
    // También la clave antigua (nombre|tamaño): lo importado con versiones anteriores.
    let nombre = archivo.file_name()?.to_string_lossy().to_lowercase();
    let antigua = format!("{nombre}|{}", bytes.len());
    let todas = lista(app);
    if let Some(e) = todas.iter().find(|e| e["sourceKey"] == clave.as_str() || e["sourceKey"] == antigua.as_str()) {
        return Some((e.clone(), false));
    }
    let origen = archivo.to_string_lossy().to_string();
    // El mismo archivo (misma ruta) con otro contenido: lo corregiste y lo guardaste encima.
    if let Some(mismo) = todas.iter().find(|e| e["source"] == origen.as_str()) {
        let dir = carpeta_obra(app, mismo["id"].as_str()?).ok()?;
        std::fs::copy(archivo, dir.join(format!("original{ext}"))).ok()?;
        let meta = con(mismo, json!({ "sourceKey": clave, "ext": ext, "status": "pending", "progress": "", "error": null }));
        guardar_meta(app, &meta);
        encolar(app, meta["id"].as_str()?);
        return Some((meta, false));
    }
    let tallo = archivo.file_stem()?.to_string_lossy().to_string();
    let titulo = tallo.replace('_', " ").split_whitespace().collect::<Vec<_>>().join(" ");
    let dir = h::carpeta_unica(&biblioteca(app), &titulo).ok()?;
    std::fs::copy(archivo, dir.join(format!("original{ext}"))).ok()?;
    let mut meta = json!({
        "id": dir.file_name()?.to_string_lossy(),
        "title": titulo,
        "source": origen,
        "sourceKey": clave,
        "kind": tipo_de(&ext),
        "ext": ext,
        "status": "pending",
        "progress": "",
        "pages": 0,
        "failedPages": [],
        "error": null,
        "added": ahora(),
    });
    meta = con(&meta, extra);
    guardar_meta(app, &meta);
    encolar(app, meta["id"].as_str()?);
    Some((meta, true))
}

/// Una partitura descargada: se escribe en `archivo` (dentro de «Añadir aquí») y se importa. Si ya estaba
/// (mismo contenido), no se guarda otra copia. `extra` queda en su meta.json (origen y licencia).
pub fn importar_bytes(app: &AppHandle, bytes: &[u8], archivo: &Path, extra: Value) -> Result<(Value, bool), String> {
    let clave = clave_bytes(bytes);
    if let Some(e) = lista(app).into_iter().find(|e| e["sourceKey"] == clave.as_str()) {
        return Ok((e, false));
    }
    if let Some(d) = archivo.parent() {
        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    std::fs::write(archivo, bytes).map_err(|e| e.to_string())?;
    agregar_archivo(app, archivo, extra).ok_or_else(|| "No se pudo añadir la partitura.".into())
}

/// Una partitura hecha por la app (la de un instrumento de un vídeo) entra como MusicXML. `key` la
/// identifica: guardarla otra vez la actualiza en vez de duplicarla.
fn agregar_xml(app: &AppHandle, datos: &Value) -> Result<Value, String> {
    let titulo: String = datos["title"].as_str().unwrap_or("").trim().chars().take(140).collect();
    let titulo = if titulo.is_empty() { "Partitura".to_string() } else { titulo };
    let xml = datos["xml"].as_str().unwrap_or("");
    let origen: String = datos["source"].as_str().unwrap_or("").chars().take(300).collect();
    if !xml.contains("<score-partwise") || xml.len() > 20 * 1024 * 1024 {
        return Err("La partitura no es un MusicXML válido.".into());
    }
    let k: String = datos["key"].as_str().unwrap_or(&titulo).chars().take(300).collect();
    let clave = format!("gen:{k}");
    if let Some(e) = lista(app).into_iter().find(|e| e["sourceKey"] == clave.as_str()) {
        let dir = carpeta_obra(app, e["id"].as_str().unwrap_or(""))?;
        std::fs::write(dir.join("original.musicxml"), xml).map_err(|e| e.to_string())?;
        let meta = con(&e, json!({ "title": titulo, "source": origen, "ext": ".musicxml", "kind": "musicxml",
            "status": "pending", "progress": "", "error": null, "updated": ahora() }));
        guardar_meta(app, &meta);
        encolar(app, meta["id"].as_str().unwrap_or(""));
        return Ok(meta);
    }
    let dir = h::carpeta_unica(&biblioteca(app), &titulo).map_err(|e| e.to_string())?;
    std::fs::write(dir.join("original.musicxml"), xml).map_err(|e| e.to_string())?;
    let meta = json!({
        "id": dir.file_name().unwrap().to_string_lossy(),
        "title": titulo, "source": origen, "sourceKey": clave, "generated": true,
        "kind": "musicxml", "ext": ".musicxml", "status": "pending", "progress": "",
        "pages": 0, "failedPages": [], "error": null, "added": ahora(),
    });
    guardar_meta(app, &meta);
    encolar(app, meta["id"].as_str().unwrap_or(""));
    Ok(meta)
}

/* ---------------- Cola de conversión: una obra cada vez ---------------- */

#[derive(Default)]
struct Cola {
    pendientes: VecDeque<String>,
    trabajando: bool,
    /// Lo que se está convirtiendo ahora y cómo pararlo (si la borras).
    actual: Option<(String, Cancelar)>,
}

fn cola() -> &'static StdMutex<Cola> {
    static C: OnceLock<StdMutex<Cola>> = OnceLock::new();
    C.get_or_init(Default::default)
}

pub fn encolar(app: &AppHandle, id: &str) {
    let arrancar = {
        let mut c = cola().lock().unwrap();
        if !c.pendientes.iter().any(|x| x == id) {
            c.pendientes.push_back(id.to_string());
        }
        !std::mem::replace(&mut c.trabajando, true)
    };
    if arrancar {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                let (id, k) = {
                    let mut c = cola().lock().unwrap();
                    let Some(id) = c.pendientes.pop_front() else {
                        c.trabajando = false;
                        c.actual = None;
                        break;
                    };
                    let k = Cancelar::default();
                    c.actual = Some((id.clone(), k.clone()));
                    (id, k)
                };
                if let Err(e) = convertir(&app, &id, &k).await {
                    if let Some(dir) = carpeta_obra(&app, &id).ok().filter(|d| d.exists()) {
                        if let Some(meta) = h::leer_json(&dir.join("meta.json")) {
                            guardar_meta(&app, &con(&meta, json!({ "status": "failed", "error": e, "progress": "", "converter": VERSION_CONVERSOR })));
                        }
                    }
                }
            }
        });
    }
}

/// "page-001.mvt3.mxl" → 3; "page-001.mxl" → 0.
pub fn movimiento(f: &str) -> u32 {
    let l = f.to_lowercase();
    l.strip_suffix(".mxl")
        .and_then(|s| s.rsplit_once(".mvt"))
        .and_then(|(_, n)| n.parse().ok())
        .unwrap_or(0)
}

async fn convertir(app: &AppHandle, id: &str, k: &Cancelar) -> Result<(), String> {
    let dir = carpeta_obra(app, id)?;
    let Some(meta) = h::leer_json(&dir.join("meta.json")) else { return Ok(()) };
    let ext = meta["ext"].as_str().unwrap_or("").to_string();
    let titulo = meta["title"].as_str().unwrap_or("").to_string();
    let original = dir.join(format!("original{ext}"));
    let xml_dir = dir.join("xml");
    let _ = std::fs::remove_dir_all(&xml_dir);
    std::fs::create_dir_all(&xml_dir).map_err(|e| e.to_string())?;
    let op = |segundos: u64| Opciones { limite: Duration::from_secs(segundos), cancelar: Some(k.clone()), ..Default::default() };

    match meta["kind"].as_str().unwrap_or("") {
        "musicxml" => {
            let texto = if ext == ".mxl" { h::leer_mxl(&original)? } else { std::fs::read_to_string(&original).map_err(|e| e.to_string())? };
            std::fs::write(xml_dir.join("001.xml"), texto).map_err(|e| e.to_string())?;
            guardar_meta(app, &con(&meta, json!({ "status": "ready", "pages": 1, "progress": "" })));
            return Ok(());
        }
        // MIDI (los de Mutopia salen de la partitura: notas y ritmo exactos) → MusicXML con music21.
        "midi" => {
            if !h::python().exists() {
                return Err("Falta Python en la carpeta de herramientas de iMelody.".into());
            }
            guardar_meta(app, &con(&meta, json!({ "status": "converting", "progress": "Pasando el MIDI a partitura…", "error": null })));
            let destino = xml_dir.join("001.xml");
            let script = h::script(app, "score_tools.py");
            let args = [
                "-I".as_ref(), "-X".as_ref(), "utf8".as_ref(), script.as_os_str(), "midi2xml".as_ref(),
                original.as_os_str(), destino.as_os_str(), titulo.as_ref(),
            ];
            let out = h::ejecutar(&h::python(), &args[..], op(5 * 60)).await?;
            let r = h::ultimo_json(&out).unwrap_or_default();
            if !r["error"].is_null() || !destino.exists() {
                let e = r["error"].as_str().map(|e| format!(": {e}")).unwrap_or_else(|| ".".into());
                return Err(format!("No se pudo leer el MIDI{e}"));
            }
            guardar_meta(app, &con(&meta, json!({ "status": "ready", "pages": 1, "progress": "", "converter": VERSION_CONVERSOR, "error": null })));
            return Ok(());
        }
        _ => {}
    }

    if !h::audiveris().exists() || !h::python().exists() {
        return Err("Falta el lector de partituras (Audiveris) o Python en la carpeta de herramientas de iMelody.".into());
    }
    // 1. Páginas a imagen de 300 ppp (los escaneos enormes se reducen).
    guardar_meta(app, &con(&meta, json!({ "status": "converting", "progress": "Preparando páginas…", "error": null })));
    let paginas_dir = dir.join("pages");
    let _ = std::fs::remove_dir_all(&paginas_dir);
    let script = h::script(app, "pdf_pages.py");
    let out = h::ejecutar(&h::python(), &[script.as_os_str(), original.as_os_str(), paginas_dir.as_os_str()], op(10 * 60)).await?;
    let r = h::ultimo_json(&out).ok_or("pdf_pages.py no respondió")?;
    let paginas: Vec<String> = r["pages"].as_array().into_iter().flatten().filter_map(|p| p.as_str().map(String::from)).collect();
    let en_blanco = r["blank"].as_u64().unwrap_or(0);
    if paginas.is_empty() {
        return Err("Todas las páginas están en blanco.".into());
    }
    let n = paginas.len();
    let s = if n > 1 { "s" } else { "" };
    guardar_meta(app, &con(&meta, json!({ "status": "converting", "pages": n, "blankPages": en_blanco,
        "converter": VERSION_CONVERSOR, "progress": format!("Leyendo {n} página{s}…") })));

    // 2. Audiveris, página a página para contar el progreso y seguir si una falla.
    let omr = dir.join("omr");
    let _ = std::fs::remove_dir_all(&omr);
    std::fs::create_dir_all(&omr).map_err(|e| e.to_string())?;
    let mut fallidas = Vec::new();
    let mut orden = 0;
    for (i, pagina) in paginas.iter().enumerate() {
        guardar_meta(app, &con(&meta, json!({ "status": "converting", "pages": n, "progress": format!("Leyendo página {} de {n}…", i + 1) })));
        // Audiveris termina con error si alguna parte de la página falla: se mira qué exportó.
        let r = h::ejecutar(&h::audiveris(), &["-batch".as_ref(), "-export".as_ref(), "-output".as_ref(), omr.as_os_str(), "--".as_ref(), pagina.as_ref()], op(15 * 60)).await;
        if matches!(&r, Err(e) if e == "Cancelado.") {
            return Err("Cancelado.".into());
        }
        let base = Path::new(pagina).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        let mut hechos: Vec<String> = std::fs::read_dir(&omr)
            .into_iter()
            .flatten()
            .filter_map(|e| e.ok()?.file_name().into_string().ok())
            .filter(|f| f.starts_with(&format!("{base}.")) && f.ends_with(".mxl"))
            .collect();
        hechos.sort_by_key(|f| movimiento(f));
        if hechos.is_empty() {
            fallidas.push(i + 1);
        }
        for f in hechos {
            orden += 1;
            let texto = h::leer_mxl(&omr.join(&f))?;
            std::fs::write(xml_dir.join(format!("{orden:03}.xml")), texto).map_err(|e| e.to_string())?;
        }
    }
    if orden == 0 {
        return Err("No se pudo leer ninguna página. ¿Es una partitura clara, sin fotos inclinadas?".into());
    }
    guardar_meta(app, &con(&meta, json!({ "status": "ready", "pages": n, "blankPages": en_blanco, "failedPages": fallidas,
        "converter": VERSION_CONVERSOR, "progress": "", "error": null })));
    Ok(())
}

/* ---------------- Carpetas vigiladas ---------------- */

/// Tus carpetas de partituras del escritorio ("Partituras de Piano", "Partituras de Violin"…).
fn carpetas_escritorio(app: &AppHandle) -> Vec<PathBuf> {
    use tauri::Manager;
    let Ok(esc) = app.path().desktop_dir() else { return Vec::new() };
    std::fs::read_dir(&esc)
        .into_iter()
        .flatten()
        .filter_map(|e| e.ok())
        .filter(|e| e.path().is_dir())
        .filter(|e| {
            let n = e.file_name().to_string_lossy().to_lowercase();
            n.contains("partitur") || n.contains("sheet") || n.split(|c: char| !c.is_alphanumeric()).any(|w| w == "score" || w == "scores")
        })
        .map(|e| e.path())
        .collect()
}

fn archivos_en(dir: &Path, exts: &[&str], out: &mut Vec<PathBuf>) {
    for e in std::fs::read_dir(dir).into_iter().flatten().filter_map(|e| e.ok()) {
        let p = e.path();
        if p.is_dir() {
            archivos_en(&p, exts, out);
        } else if exts.contains(&ext_de(&p).as_str()) {
            out.push(p);
        }
    }
}

fn vigilante() -> &'static StdMutex<Option<notify::RecommendedWatcher>> {
    static V: OnceLock<StdMutex<Option<notify::RecommendedWatcher>>> = OnceLock::new();
    V.get_or_init(Default::default)
}

fn vigilar(app: &AppHandle) {
    use notify::{RecursiveMode, Watcher};
    let bandeja_dir = bandeja(app);
    let carpetas: Vec<PathBuf> = std::iter::once(bandeja_dir.clone()).chain(carpetas_escritorio(app)).collect();
    // Cada archivo que cambia espera a terminar de copiarse: un número por archivo descarta los avisos viejos.
    let turnos: std::sync::Arc<StdMutex<HashMap<PathBuf, u64>>> = Default::default();
    let app2 = app.clone();
    let w = notify::recommended_watcher(move |ev: notify::Result<notify::Event>| {
        let Ok(ev) = ev else { return };
        for archivo in ev.paths {
            let exts = if archivo.starts_with(&bandeja_dir) { EXTENSIONES } else { EXT_ESCRITORIO };
            if !exts.contains(&ext_de(&archivo).as_str()) {
                continue;
            }
            let turno = {
                let mut t = turnos.lock().unwrap();
                let n = t.entry(archivo.clone()).or_default();
                *n += 1;
                *n
            };
            let (app, turnos) = (app2.clone(), turnos.clone());
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(2500)).await;
                if turnos.lock().unwrap().get(&archivo) != Some(&turno) {
                    return;
                }
                // Un archivo que aún se está copiando cambia de tamaño: se importa cuando deja de crecer.
                let Ok(a) = std::fs::metadata(&archivo).map(|m| m.len()) else { return };
                tokio::time::sleep(Duration::from_millis(800)).await;
                if std::fs::metadata(&archivo).map(|m| m.len()).ok() == Some(a) && a > 0 {
                    agregar_archivo(&app, &archivo, json!({}));
                }
            });
        }
    });
    let Ok(mut w) = w else { return };
    for c in carpetas {
        let _ = w.watch(&c, RecursiveMode::Recursive);
    }
    *vigilante().lock().unwrap() = Some(w);
}

/// Al arrancar: retomar lo que quedó a medias y vigilar las carpetas.
pub fn iniciar(app: &AppHandle) {
    for e in lista(app) {
        let st = e["status"].as_str().unwrap_or("");
        let viejo = st == "failed" && e["converter"].as_u64() != Some(VERSION_CONVERSOR);
        if st == "pending" || st == "converting" || viejo {
            encolar(app, e["id"].as_str().unwrap_or(""));
        }
    }
    vigilar(app);
}

/* ---------------- Comandos ---------------- */

#[tauri::command]
pub fn scores_list(app: AppHandle) -> Vec<Value> {
    lista(&app)
}

#[tauri::command]
pub fn scores_tools() -> Value {
    h::estado()
}

#[tauri::command]
pub fn scores_read(app: AppHandle, id: String) -> Result<Vec<String>, String> {
    let d = carpeta_obra(&app, &id)?.join("xml");
    let mut f: Vec<PathBuf> = std::fs::read_dir(&d).into_iter().flatten().filter_map(|e| e.ok()).map(|e| e.path()).filter(|p| ext_de(p) == ".xml").collect();
    f.sort();
    f.iter().map(|p| std::fs::read_to_string(p).map_err(|e| e.to_string())).collect()
}

/// El diálogo de abrir archivos de Windows; devuelve las rutas elegidas (vacío si se cancela).
pub async fn elegir(app: &AppHandle, titulo: &str, filtro: &str, exts: &[&str], varios: bool) -> Vec<PathBuf> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let exts: Vec<String> = exts.iter().map(|e| e.trim_start_matches('.').to_string()).collect();
    let exts: Vec<&str> = exts.iter().map(String::as_str).collect();
    let d = app.dialog().file().set_title(titulo).add_filter(filtro, &exts);
    if varios {
        d.pick_files(move |r| {
            let _ = tx.send(r.unwrap_or_default());
        });
    } else {
        d.pick_file(move |r| {
            let _ = tx.send(r.into_iter().collect());
        });
    }
    rx.await.unwrap_or_default().into_iter().filter_map(|p| p.into_path().ok()).collect()
}

#[tauri::command]
pub async fn scores_add(app: AppHandle) -> Vec<Value> {
    let elegidos = elegir(&app, "Añadir partituras", "Partituras", EXTENSIONES, true).await;
    elegidos.iter().filter_map(|f| agregar_archivo(&app, f, json!({}))).map(|(m, _)| m).collect()
}

#[tauri::command]
pub fn scores_add_xml(app: AppHandle, data: Value) -> Result<Value, String> {
    agregar_xml(&app, &data)
}

#[tauri::command]
pub fn scores_import_desktop(app: AppHandle) -> Value {
    let carpetas = carpetas_escritorio(&app);
    let (mut nuevas, mut ya) = (0, 0);
    for c in &carpetas {
        let mut fs = Vec::new();
        archivos_en(c, EXT_ESCRITORIO, &mut fs);
        for f in fs {
            match agregar_archivo(&app, &f, json!({})) {
                Some((_, true)) => nuevas += 1,
                Some(_) => ya += 1,
                None => {}
            }
        }
    }
    vigilar(&app);
    json!({ "folders": carpetas, "count": nuevas, "already": ya })
}

#[tauri::command]
pub fn scores_retry(app: AppHandle, id: String) -> Result<bool, String> {
    // Se ve enseguida que vuelve a la cola (aunque haya otra conversión antes).
    if let Some(meta) = h::leer_json(&carpeta_obra(&app, &id)?.join("meta.json")) {
        guardar_meta(&app, &con(&meta, json!({ "status": "pending", "error": null, "progress": "" })));
    }
    encolar(&app, &id);
    Ok(true)
}

#[tauri::command]
pub async fn scores_delete(app: AppHandle, id: String) -> Result<bool, String> {
    let dir = carpeta_obra(&app, &id)?;
    // Si se está convirtiendo, se para (Audiveris o Python tienen sus archivos abiertos).
    {
        let mut c = cola().lock().unwrap();
        c.pendientes.retain(|x| *x != id);
        if let Some((actual, k)) = &c.actual {
            if *actual == id {
                k.parar();
            }
        }
    }
    for intento in 0.. {
        match std::fs::remove_dir_all(&dir) {
            Ok(()) => break,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
            Err(_) if intento < 5 => tokio::time::sleep(Duration::from_millis(400)).await,
            Err(_) => return Err("No se pudo borrar: algún archivo sigue abierto. Prueba otra vez en unos segundos.".into()),
        }
    }
    h::avisar(&app, "scores:changed", json!({ "id": id, "deleted": true }));
    Ok(true)
}

fn original_de(dir: &Path) -> Option<PathBuf> {
    std::fs::read_dir(dir).ok()?.filter_map(|e| e.ok()).map(|e| e.path()).find(|p| {
        p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("original"))
    })
}

#[tauri::command]
pub fn scores_reveal(app: AppHandle, id: Option<String>) -> Result<bool, String> {
    let id = id.filter(|i| !i.is_empty());
    let dir = match &id {
        Some(i) => carpeta_obra(&app, i)?,
        None => bandeja(&app),
    };
    match id.as_ref().and_then(|_| original_de(&dir)) {
        Some(o) => mostrar(&o),
        None => abrir(&app, &dir),
    }
    Ok(true)
}

#[tauri::command]
pub fn scores_open_original(app: AppHandle, id: String) -> Result<bool, String> {
    if let Some(o) = original_de(&carpeta_obra(&app, &id)?) {
        abrir(&app, &o);
    }
    Ok(true)
}

/// Muestra el archivo seleccionado en el Explorador.
pub fn mostrar(p: &Path) {
    let _ = tauri_plugin_opener::reveal_item_in_dir(p);
}

/// Abre una carpeta o archivo con el programa de Windows que le toca.
pub fn abrir(app: &AppHandle, p: &Path) {
    use tauri_plugin_opener::OpenerExt;
    let _ = app.opener().open_path(p.to_string_lossy(), None::<&str>);
}

#[cfg(test)]
mod pruebas {
    use super::*;

    #[test]
    fn movimientos_y_orden() {
        assert_eq!(movimiento("page-001.mvt3.mxl"), 3);
        assert_eq!(movimiento("page-001.mxl"), 0);
        let mut v = vec!["Óscar", "zeta", "Ana", "álamo"];
        v.sort_by_key(|s| clave_orden(s));
        assert_eq!(v, ["álamo", "Ana", "Óscar", "zeta"]);
    }

    #[test]
    fn clave_por_contenido() {
        assert_eq!(clave_bytes(b"abc"), "sha1:a9993e364706816aba3e25717850c26c9cd0d89d");
    }
}
