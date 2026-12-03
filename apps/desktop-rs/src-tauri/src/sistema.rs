//! FL Studio, MIDI, grabaciones y la ventana de Sonido: lo mismo que hacía main.cjs en Electron.
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Manager};

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const SIN_VENTANA: u32 = 0x0800_0000; // CREATE_NO_WINDOW

fn salida(cmd: &str, args: &[&str]) -> String {
    let mut c = Command::new(cmd);
    c.args(args);
    #[cfg(windows)]
    c.creation_flags(SIN_VENTANA);
    c.output().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default()
}

/// Valor de `reg query`: la línea "  Nombre    REG_SZ    valor".
fn registro(clave: &str, valor: &str) -> Option<String> {
    let out = salida("reg", &["query", clave, "/v", valor]);
    out.lines().find_map(|l| {
        let l = l.trim();
        let resto = l.strip_prefix(valor)?.trim_start();
        let (_tipo, v) = resto.split_once(char::is_whitespace)?;
        (resto.starts_with("REG_")).then(|| v.trim().to_string())
    })
}

pub fn documentos(app: &AppHandle) -> PathBuf {
    let base = app.path().document_dir().unwrap_or_else(|_| std::env::temp_dir());
    let d = base.join("iMelody");
    let _ = std::fs::create_dir_all(&d);
    d
}

/// Igual que safeName de main.cjs: letras, números, espacio, _ . -; sin puntos al final; 80 caracteres.
pub fn nombre_seguro(n: &str) -> String {
    let limpio: String =
        n.chars().filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '_' | '.' | '-')).collect::<String>();
    let limpio = limpio.trim_end_matches('.').trim();
    let corto: String = limpio.chars().take(80).collect();
    if corto.is_empty() { "imelody".into() } else { corto }
}

/// "nombre.mid", "nombre 2.mid"…: nunca pisa un archivo anterior.
fn libre(dir: &Path, base: &str, ext: &str) -> PathBuf {
    let mut p = dir.join(format!("{base}.{ext}"));
    let mut i = 2;
    while p.exists() {
        p = dir.join(format!("{base} {i}.{ext}"));
        i += 1;
    }
    p
}

/// Bytes y nombre de un comando binario (cuerpo crudo + cabecera `name`).
fn bytes_y_nombre(req: &Request<'_>) -> (Vec<u8>, String) {
    let bytes = match req.body() {
        InvokeBody::Raw(b) => b.clone(),
        _ => Vec::new(),
    };
    let nombre = req
        .headers()
        .get("name")
        .and_then(|v| v.to_str().ok())
        .map(|v| percent_encoding::percent_decode_str(v).decode_utf8_lossy().into_owned())
        .unwrap_or_default();
    (bytes, nombre)
}

fn guardar_midi(app: &AppHandle, bytes: &[u8], nombre: &str) -> Result<PathBuf, String> {
    if bytes.len() < 14 || bytes.len() > 20 * 1024 * 1024 {
        return Err("Datos MIDI no válidos.".into());
    }
    let seguro = nombre_seguro(nombre);
    let base = seguro.strip_suffix(".mid").or_else(|| seguro.strip_suffix(".MID")).unwrap_or(&seguro);
    let destino = libre(&documentos(app), base, "mid");
    std::fs::write(&destino, bytes).map_err(|e| e.to_string())?;
    Ok(destino)
}

fn buscar_fl() -> Option<PathBuf> {
    for hive in ["HKLM", "HKCU"] {
        if let Some(p) = registro(&format!("{hive}\\SOFTWARE\\Image-Line\\Shared\\Paths"), "FL Studio") {
            let p = PathBuf::from(p);
            if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("exe")) && p.exists() {
                return Some(p);
            }
        }
    }
    for dir in ["C:\\Program Files\\Image-Line", "C:\\Program Files (x86)\\Image-Line"] {
        let Ok(rd) = std::fs::read_dir(dir) else { continue };
        let mut versiones: Vec<String> = rd
            .filter_map(|e| e.ok()?.file_name().into_string().ok())
            .filter(|n| n.starts_with("FL Studio ") && n[10..].starts_with(|c: char| c.is_ascii_digit()))
            .collect();
        versiones.sort();
        for v in versiones.iter().rev() {
            for exe in ["FL64.exe", "FL.exe"] {
                let p = Path::new(dir).join(v).join(exe);
                if p.exists() {
                    return Some(p);
                }
            }
        }
    }
    None
}

fn fl_abierto() -> bool {
    salida("tasklist", &["/FI", "IMAGENAME eq FL64.exe", "/FO", "CSV", "/NH"]).to_lowercase().contains("fl64.exe")
}

fn mostrar_en_carpeta(p: &Path) {
    let _ = Command::new("explorer").arg(format!("/select,{}", p.display())).spawn();
}

#[tauri::command]
pub async fn fl_status() -> Value {
    tauri::async_runtime::spawn_blocking(|| {
        let p = buscar_fl();
        json!({ "installed": p.is_some(), "running": fl_abierto(), "path": p })
    })
    .await
    .unwrap_or_else(|_| json!({ "installed": false, "running": false, "path": null }))
}

#[tauri::command]
pub fn midi_save(app: AppHandle, request: Request<'_>) -> Value {
    let (b, n) = bytes_y_nombre(&request);
    match guardar_midi(&app, &b, &n) {
        Ok(p) => json!({ "ok": true, "path": p }),
        Err(m) => json!({ "ok": false, "message": m }),
    }
}

#[tauri::command]
pub fn fl_open(app: AppHandle, request: Request<'_>) -> Value {
    let (b, n) = bytes_y_nombre(&request);
    let destino = match guardar_midi(&app, &b, &n) {
        Ok(p) => p,
        Err(m) => return json!({ "ok": false, "message": m }),
    };
    // Con FL Studio abierto no le pasamos el archivo: podría sustituir tu proyecto.
    if fl_abierto() {
        mostrar_en_carpeta(&destino);
        return json!({ "ok": true, "mode": "saved", "path": destino,
            "message": "FL Studio ya está abierto y no toqué tu proyecto. Arrastra el MIDI al Channel Rack." });
    }
    let Some(fl) = buscar_fl() else {
        mostrar_en_carpeta(&destino);
        return json!({ "ok": true, "mode": "saved", "path": destino, "message": "No encontré FL Studio. MIDI guardado." });
    };
    if Command::new(fl).arg(&destino).spawn().is_err() {
        mostrar_en_carpeta(&destino);
    }
    json!({ "ok": true, "mode": "opened", "path": destino, "message": "Abriendo FL Studio con tu progresión…" })
}

/// Reescribe siempre el mismo script: FL Studio lo lee al lanzarlo desde el Piano Roll.
#[tauri::command]
pub fn fl_update_script(app: AppHandle, text: String) -> Value {
    if text.len() > 2 * 1024 * 1024 {
        return json!({ "ok": false });
    }
    let base = registro("HKCU\\SOFTWARE\\Image-Line\\Shared\\Paths", "Shared data")
        .map(PathBuf::from)
        .unwrap_or_else(|| documentos(&app).parent().map(|d| d.join("Image-Line")).unwrap_or_default());
    let dir = base.join("FL Studio").join("Settings").join("Piano roll scripts");
    let destino = dir.join("iMelody.pyscript");
    match std::fs::create_dir_all(&dir).and_then(|_| std::fs::write(&destino, text)) {
        Ok(()) => json!({ "ok": true, "path": destino }),
        Err(e) => json!({ "ok": false, "message": e.to_string() }),
    }
}

#[tauri::command]
pub fn recording_save(app: AppHandle, request: Request<'_>) -> Value {
    let (b, n) = bytes_y_nombre(&request);
    if b.len() < 44 || b.len() > 200 * 1024 * 1024 {
        return json!({ "ok": false, "message": "Grabación no válida." });
    }
    let dir = documentos(&app).join("Muestras");
    let _ = std::fs::create_dir_all(&dir);
    let destino = libre(&dir, &nombre_seguro(&n), "wav");
    match std::fs::write(&destino, b) {
        Ok(()) => json!({ "ok": true, "path": destino }),
        Err(e) => json!({ "ok": false, "message": e.to_string() }),
    }
}

/// Solo abre la ventana de Sonido de Windows: los cambios los haces tú.
#[tauri::command]
pub fn open_sound_settings() {
    let _ = Command::new("control").arg("mmsys.cpl,,1").spawn();
}

/// Arrastrar un MIDI exportado desde la app directamente a FL Studio (u otro programa). Solo archivos .mid de
/// Documentos/iMelody, como en Electron. Lo llama el `dragstart` de la página con el botón aún pulsado.
#[tauri::command]
pub fn midi_drag(app: AppHandle, window: tauri::WebviewWindow, path: String) -> Result<(), String> {
    // Una ruta de red se rechaza antes de tocar el disco: resolverla podría colgar la ventana.
    if path.starts_with(r"\\") || path.starts_with("//") {
        return Err("Ese archivo no se puede arrastrar.".into());
    }
    let base = std::fs::canonicalize(documentos(&app)).map_err(|e| e.to_string())?;
    let real = std::fs::canonicalize(&path).map_err(|_| "No encontré el MIDI.".to_string())?;
    let es_mid = real.extension().is_some_and(|e| e.eq_ignore_ascii_case("mid"));
    if !real.starts_with(&base) || real == base || !es_mid || !real.is_file() {
        return Err("Ese archivo no se puede arrastrar.".into());
    }
    #[cfg(windows)]
    {
        let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
        // El arrastre de Windows (OLE) tiene que empezar en el hilo de la ventana.
        app.run_on_main_thread(move || arrastre::arrastrar(hwnd, &real)).map_err(|e| e.to_string())?;
    }
    #[cfg(not(windows))]
    let _ = window;
    Ok(())
}

/// El objeto de datos lo hace el propio Explorador para ese archivo. El origen del arrastre es nuestro y mira
/// el estado físico del botón: si ya no está pulsado, el arrastre ni empieza; al soltarlo, siempre termina
/// (la app nunca queda esperando un arrastre que no existe).
/// canonicalize da «\\?\C:\…», que el Explorador no entiende: se quita ese prefijo (no en rutas de red).
fn sin_prefijo_largo(ruta: &str) -> &str {
    ruta.strip_prefix(r"\\?\").filter(|r| !r.starts_with("UNC")).unwrap_or(ruta)
}

#[cfg(windows)]
mod arrastre {
    use std::path::Path;
    use windows::core::{implement, HRESULT, HSTRING, PCWSTR};
    use windows::Win32::Foundation::{DRAGDROP_S_CANCEL, DRAGDROP_S_DROP, DRAGDROP_S_USEDEFAULTCURSORS, HWND, S_OK};
    use windows::core::BOOL;
    use windows::Win32::System::Com::{IBindCtx, IDataObject};
    use windows::Win32::System::Ole::{
        IDropSource, IDropSource_Impl, DROPEFFECT, DROPEFFECT_COPY,
    };
    use windows::Win32::System::SystemServices::MODIFIERKEYS_FLAGS;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
    use windows::Win32::UI::Shell::{BHID_DataObject, IShellItem, SHCreateItemFromParsingName, SHDoDragDrop};
    use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_SWAPBUTTON};

    fn boton_pulsado() -> bool {
        // Con los botones intercambiados (zurdos), el principal es el derecho.
        let vk = if unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0 { VK_RBUTTON } else { VK_LBUTTON };
        unsafe { GetAsyncKeyState(vk.0 as i32) as u16 & 0x8000 != 0 }
    }

    #[implement(IDropSource)]
    struct Origen;

    impl IDropSource_Impl for Origen_Impl {
        fn QueryContinueDrag(&self, escape: BOOL, _teclas: MODIFIERKEYS_FLAGS) -> HRESULT {
            if escape.as_bool() {
                DRAGDROP_S_CANCEL
            } else if !boton_pulsado() {
                DRAGDROP_S_DROP
            } else {
                S_OK
            }
        }
        fn GiveFeedback(&self, _efecto: DROPEFFECT) -> HRESULT {
            DRAGDROP_S_USEDEFAULTCURSORS
        }
    }

    pub fn arrastrar(hwnd: isize, ruta: &Path) {
        if !boton_pulsado() {
            return;
        }
        let texto = ruta.to_string_lossy();
        let ancho = HSTRING::from(super::sin_prefijo_largo(&texto));
        unsafe {
            let Ok(item) = SHCreateItemFromParsingName::<_, _, IShellItem>(PCWSTR(ancho.as_ptr()), None::<&IBindCtx>) else { return };
            let Ok(datos) = item.BindToHandler::<_, IDataObject>(None, &BHID_DataObject) else { return };
            let origen: IDropSource = Origen.into();
            let _ = SHDoDragDrop(Some(HWND(hwnd as *mut _)), &datos, &origen, DROPEFFECT_COPY);
        }
    }
}

#[tauri::command]
pub fn set_zoom(window: tauri::WebviewWindow, factor: f64) -> Result<(), String> {
    window.set_zoom(factor.clamp(0.7, 1.8)).map_err(|e| e.to_string())
}

#[cfg(test)]
mod pruebas {
    use super::*;

    #[test]
    fn rutas_para_el_explorador() {
        assert_eq!(sin_prefijo_largo(r"\\?\C:\Users\a\iMelody\x.mid"), r"C:\Users\a\iMelody\x.mid");
        assert_eq!(sin_prefijo_largo(r"C:\x.mid"), r"C:\x.mid");
        assert_eq!(sin_prefijo_largo(r"\\?\UNC\srv\x.mid"), r"\\?\UNC\srv\x.mid");
    }

    #[test]
    fn nombres_seguros_como_en_electron() {
        assert_eq!(nombre_seguro("Mi canción: ¿final?.mid"), "Mi canción final.mid");
        assert_eq!(nombre_seguro("..."), "imelody");
        assert_eq!(nombre_seguro("a/b\\c"), "abc");
        assert_eq!(nombre_seguro(&"x".repeat(100)).len(), 80);
    }
}
