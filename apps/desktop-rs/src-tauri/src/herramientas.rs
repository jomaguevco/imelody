//! Herramientas externas de iMelody (en %LOCALAPPDATA%\iMelody\tools) y utilidades comunes: lanzar
//! procesos (con progreso, cancelación, tiempo límite y grupos que se pueden pausar), leer .mxl, nombres
//! de archivo seguros y la carpeta Documentos\iMelody. Es tools.cjs de la versión de Electron.
use serde_json::Value;
use std::collections::HashMap;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::sync::Notify;

/* ---------------- Rutas ---------------- */

pub fn carpeta() -> PathBuf {
    std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir).join("iMelody").join("tools")
}

pub fn python() -> PathBuf {
    carpeta().join("separator").join("Scripts").join("python.exe")
}

pub fn audiveris() -> PathBuf {
    carpeta().join("audiveris").join("Audiveris").join("Audiveris.exe")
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

/// Busca un ejecutable en el PATH y en los enlaces de winget.
pub fn en_path(exe: &str) -> Option<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    if let Some(l) = std::env::var_os("LOCALAPPDATA") {
        dirs.push(PathBuf::from(l).join("Microsoft").join("WinGet").join("Links"));
    }
    dirs.into_iter().filter(|d| !d.as_os_str().is_empty()).map(|d| d.join(exe)).find(|p| p.exists())
}

pub fn estado() -> Value {
    serde_json::json!({
        "audiveris": audiveris().exists(),
        "python": python().exists(),
        "ffmpeg": en_path("ffmpeg.exe").is_some(),
        "ytdlp": en_path("yt-dlp.exe").is_some(),
    })
}

/* ---------------- Documentos, nombres y JSON ---------------- */

/// Documentos\iMelody\<partes>, creada si no existe.
pub fn documentos(app: &AppHandle, partes: &[&str]) -> PathBuf {
    let mut d = app.path().document_dir().unwrap_or_else(|_| std::env::temp_dir()).join("iMelody");
    for p in partes {
        d.push(p);
    }
    let _ = std::fs::create_dir_all(&d);
    d
}

/// Los primeros `n` caracteres contados como JavaScript (unidades UTF-16), sin partir ninguno.
pub fn cortar_utf16(s: &str, n: usize) -> String {
    let mut usados = 0;
    s.chars()
        .take_while(|c| {
            usados += c.len_utf16();
            usados <= n
        })
        .collect()
}

/// Como safeName de tools.cjs, paso a paso: solo letras, números, espacio y _ . ( ) ' -; espacios
/// juntos en uno; sin puntos al final; sin espacios en los bordes; 90 caracteres.
pub fn nombre_seguro(n: &str) -> String {
    static R: OnceLock<regex::Regex> = OnceLock::new();
    let r = R.get_or_init(|| regex::Regex::new(r"[^\p{L}\p{N} _.()'-]").unwrap());
    let limpio = r.replace_all(n, "");
    let junto = limpio.split(' ').filter(|s| !s.is_empty()).collect::<Vec<_>>();
    // Como .replace(/\s+/g, ' '): los espacios de los bordes quedan (uno), se quitan después del punto final.
    let mut t = String::new();
    if limpio.starts_with(' ') && !junto.is_empty() {
        t.push(' ');
    }
    t.push_str(&junto.join(" "));
    if limpio.ends_with(' ') && !junto.is_empty() {
        t.push(' ');
    }
    let t = t.trim_end_matches('.').trim();
    let corto = cortar_utf16(t, 90);
    if corto.is_empty() { "sin nombre".into() } else { corto }
}

/// Carpeta nueva y única dentro de `padre` para `nombre` («Obra», «Obra 2»…).
/// create_dir (no create_dir_all) falla si ya existe: dos altas a la vez nunca reciben la misma carpeta.
pub fn carpeta_unica(padre: &Path, nombre: &str) -> std::io::Result<PathBuf> {
    std::fs::create_dir_all(padre)?;
    let base = nombre_seguro(nombre);
    let mut i = 1;
    loop {
        let d = if i == 1 { padre.join(&base) } else { padre.join(format!("{base} {i}")) };
        match std::fs::create_dir(&d) {
            Ok(()) => return Ok(d),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => i += 1,
            Err(e) => return Err(e),
        }
    }
}

pub fn leer_json(p: &Path) -> Option<Value> {
    serde_json::from_str(&std::fs::read_to_string(p).ok()?).ok()
}

pub fn escribir_json(p: &Path, v: &Value) -> std::io::Result<()> {
    std::fs::write(p, serde_json::to_string_pretty(v).unwrap_or_default())
}

/// Avisa a todas las ventanas (como broadcast de tools.cjs).
pub fn avisar(app: &AppHandle, evento: &str, datos: Value) {
    let _ = app.emit(evento, datos);
}

/// Lee un .mxl (MusicXML comprimido, un zip) y devuelve el texto de la partitura.
pub fn leer_mxl(archivo: &Path) -> Result<String, String> {
    let f = std::fs::File::open(archivo).map_err(|e| e.to_string())?;
    let mut zip = zip::ZipArchive::new(f).map_err(|_| "El .mxl no es un zip válido.".to_string())?;
    fn leer(zip: &mut zip::ZipArchive<std::fs::File>, nombre: &str) -> Option<String> {
        let mut e = zip.by_name(nombre).ok()?;
        let mut s = String::new();
        std::io::Read::read_to_string(&mut e, &mut s).ok()?;
        Some(s)
    }
    let raiz = leer(&mut zip, "META-INF/container.xml").and_then(|c| {
        let i = c.find("full-path=\"")? + 11;
        Some(c[i..].split('"').next()?.to_string())
    });
    if let Some(t) = raiz.and_then(|r| leer(&mut zip, &r)) {
        return Ok(t);
    }
    let nombres: Vec<String> = zip.file_names().map(String::from).collect();
    let principal = nombres.into_iter().find(|n| {
        let l = n.to_lowercase();
        !n.starts_with("META-INF") && (l.ends_with(".xml") || l.ends_with(".musicxml"))
    });
    principal.and_then(|n| leer(&mut zip, &n)).ok_or_else(|| "El .mxl no contiene una partitura.".into())
}

/* ---------------- Grupos que se pueden pausar ---------------- */
// Un proceso lanzado con `grupo` se congela entero (con sus hijos) al pausar el grupo y sigue donde
// estaba al reanudarlo: no se pierde lo hecho. Mientras está pausado no arranca ninguno nuevo del grupo y
// su tiempo límite no corre.

#[derive(Default)]
struct Grupo {
    pausado: bool,
    hijos: Vec<u32>,
    /// Cuándo se pausó (para descontar ese tiempo del límite de cada proceso).
    desde: Option<Instant>,
    /// Tiempo total que el grupo pasó en pausa.
    pausa_total: Duration,
}

fn grupos() -> &'static StdMutex<HashMap<String, Grupo>> {
    static G: OnceLock<StdMutex<HashMap<String, Grupo>>> = OnceLock::new();
    G.get_or_init(Default::default)
}

fn cambio_grupo() -> &'static Notify {
    static N: OnceLock<Notify> = OnceLock::new();
    N.get_or_init(Notify::new)
}

pub fn grupo_pausado(nombre: &str) -> bool {
    grupos().lock().unwrap().get(nombre).is_some_and(|g| g.pausado)
}

fn pausa_acumulada(nombre: &str) -> Duration {
    let g = grupos().lock().unwrap();
    g.get(nombre).map_or(Duration::ZERO, |g| g.pausa_total + g.desde.map_or(Duration::ZERO, |d| d.elapsed()))
}

// Congelar y descongelar se hace con el candado de los grupos tomado: así pausar, reanudar y registrar un
// proceso nuevo nunca se cruzan (un proceso no puede quedar congelado con el grupo ya reanudado).
pub fn pausar_grupo(nombre: &str) {
    let mut g = grupos().lock().unwrap();
    let g = g.entry(nombre.to_string()).or_default();
    if g.pausado {
        return;
    }
    g.pausado = true;
    g.desde = Some(Instant::now());
    arbol::congelar(&g.hijos, true);
}

pub fn reanudar_grupo(nombre: &str) {
    {
        let mut g = grupos().lock().unwrap();
        let Some(g) = g.get_mut(nombre) else { return };
        if !g.pausado {
            return;
        }
        g.pausado = false;
        if let Some(d) = g.desde.take() {
            g.pausa_total += d.elapsed();
        }
        arbol::congelar(&g.hijos, false);
    }
    cambio_grupo().notify_waiters();
}

/// Espera a que el grupo deje de estar en pausa (vuelve enseguida si no lo está).
pub async fn esperar_grupo(nombre: &str) {
    loop {
        let avisado = cambio_grupo().notified();
        if !grupo_pausado(nombre) {
            return;
        }
        avisado.await;
    }
}

/* ---------------- Lanzar procesos ---------------- */

/// Para poder parar un proceso desde fuera (p. ej. al borrar lo que se está convirtiendo).
#[derive(Clone, Default)]
pub struct Cancelar(Arc<StdMutex<(bool, Option<u32>)>>);

impl Cancelar {
    pub fn parar(&self) {
        let mut g = self.0.lock().unwrap();
        g.0 = true;
        if let Some(pid) = g.1 {
            arbol::matar(pid);
        }
    }
    fn fijar(&self, pid: Option<u32>) -> bool {
        let mut g = self.0.lock().unwrap();
        g.1 = pid;
        !g.0
    }
}

pub struct Opciones<'a> {
    pub limite: Duration,
    pub en_linea: Option<Box<dyn Fn(&str) + Send + Sync + 'a>>,
    pub grupo: Option<&'a str>,
    pub cancelar: Option<Cancelar>,
    pub carpeta: Option<&'a Path>,
}

impl Default for Opciones<'_> {
    fn default() -> Self {
        Opciones { limite: Duration::from_secs(30 * 60), en_linea: None, grupo: None, cancelar: None, carpeta: None }
    }
}

pub fn con_limite<'a>(segundos: u64) -> Opciones<'a> {
    Opciones { limite: Duration::from_secs(segundos), ..Default::default() }
}

/// Parte en líneas (con \r o \n: las barras de progreso usan \r) lo que va llegando.
#[derive(Default)]
pub struct Lineas {
    resto: Vec<u8>,
}

impl Lineas {
    pub fn agregar(&mut self, trozo: &[u8]) -> Vec<String> {
        self.resto.extend_from_slice(trozo);
        let mut out = Vec::new();
        while let Some(i) = self.resto.iter().position(|b| *b == b'\n' || *b == b'\r') {
            let l: Vec<u8> = self.resto.drain(..=i).collect();
            let t = String::from_utf8_lossy(&l[..l.len() - 1]).into_owned();
            if !t.trim().is_empty() {
                out.push(t);
            }
        }
        out
    }
}

/// Lanza un proceso y espera a que termine. Devuelve su salida; si el código no es 0, el error son las
/// últimas líneas de su salida de error.
pub async fn ejecutar<S: AsRef<OsStr>>(programa: &Path, args: &[S], op: Opciones<'_>) -> Result<String, String> {
    if let Some(g) = op.grupo {
        esperar_grupo(g).await;
    }
    let mut c = Command::new(programa);
    c.args(args)
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUTF8", "1")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    if let Some(d) = op.carpeta {
        c.current_dir(d);
    }
    // Sin consola y con prioridad baja: trabajan igual, pero nunca le quitan fluidez a la app (medido en
    // Electron: el karaoke daba tirones mientras se rehacía el piano de las canciones).
    #[cfg(windows)]
    c.creation_flags(0x0800_0000 | 0x0000_4000);
    let mut hijo = c.spawn().map_err(|e| format!("No se pudo abrir {}: {e}", programa.display()))?;
    let pid = hijo.id();
    if let Some(k) = &op.cancelar {
        if !k.fijar(pid) {
            let _ = hijo.start_kill();
            return Err("Cancelado.".into());
        }
    }
    if let (Some(g), Some(pid)) = (op.grupo, pid) {
        let mut gs = grupos().lock().unwrap();
        let gr = gs.entry(g.to_string()).or_default();
        gr.hijos.push(pid);
        if gr.pausado {
            arbol::congelar(&[pid], true);
        }
    }
    let mut out_r = hijo.stdout.take().unwrap();
    let mut err_r = hijo.stderr.take().unwrap();
    let lineas = StdMutex::new(Lineas::default());
    let en_linea = &op.en_linea;
    let alimentar = |b: &[u8]| {
        if let Some(f) = en_linea {
            for l in lineas.lock().unwrap().agregar(b) {
                f(&l);
            }
        }
    };
    let leer = async {
        let mut out = Vec::new();
        let mut err = Vec::new();
        let (mut b1, mut b2) = ([0u8; 8192], [0u8; 8192]);
        let (mut fin1, mut fin2) = (false, false);
        while !(fin1 && fin2) {
            tokio::select! {
                n = out_r.read(&mut b1), if !fin1 => match n { Ok(0) | Err(_) => fin1 = true, Ok(n) => { out.extend_from_slice(&b1[..n]); alimentar(&b1[..n]); } },
                n = err_r.read(&mut b2), if !fin2 => match n {
                    Ok(0) | Err(_) => fin2 = true,
                    Ok(n) => {
                        err.extend_from_slice(&b2[..n]);
                        if err.len() > 20000 { err.drain(..err.len() - 20000); }
                        alimentar(&b2[..n]);
                    }
                },
            }
        }
        (out, err, hijo.wait().await)
    };
    tokio::pin!(leer);
    // El tiempo límite no corre mientras el grupo está pausado.
    let inicio = Instant::now();
    let pausa0 = op.grupo.map(pausa_acumulada).unwrap_or_default();
    let resultado = loop {
        tokio::select! {
            r = &mut leer => break Some(r),
            _ = tokio::time::sleep(Duration::from_millis(500)) => {
                let pausa = op.grupo.map(pausa_acumulada).unwrap_or_default().saturating_sub(pausa0);
                if inicio.elapsed().saturating_sub(pausa) > op.limite { break None; }
            }
        }
    };
    if let (Some(g), Some(pid)) = (op.grupo, pid) {
        if let Some(gr) = grupos().lock().unwrap().get_mut(g) {
            gr.hijos.retain(|p| *p != pid);
        }
    }
    if let Some(k) = &op.cancelar {
        k.fijar(None);
    }
    let Some((out, err, estado)) = resultado else {
        if let Some(pid) = pid {
            arbol::matar(pid);
        }
        return Err("El proceso tardó demasiado y se canceló.".into());
    };
    if let Some(f) = &op.en_linea {
        let resto = std::mem::take(&mut lineas.lock().unwrap().resto);
        let t = String::from_utf8_lossy(&resto);
        if !t.trim().is_empty() {
            f(&t);
        }
    }
    let estado = estado.map_err(|e| e.to_string())?;
    if estado.success() {
        return Ok(String::from_utf8_lossy(&out).into_owned());
    }
    if op.cancelar.as_ref().is_some_and(|k| k.0.lock().unwrap().0) {
        return Err("Cancelado.".into());
    }
    let err = String::from_utf8_lossy(&err);
    let ult: Vec<&str> = err.trim().lines().collect();
    let cola = ult[ult.len().saturating_sub(3)..].join(" ");
    Err(if cola.is_empty() { format!("Terminó con código {}", estado.code().unwrap_or(-1)) } else { cola })
}

/// La última línea JSON de la salida de una herramienta (las de Python terminan así).
pub fn ultimo_json(salida: &str) -> Option<Value> {
    salida.lines().rev().map(str::trim).find(|l| l.starts_with('{')).and_then(|l| serde_json::from_str(l).ok())
}

/* ---------------- Árbol de procesos (Windows) ---------------- */

#[cfg(windows)]
mod arbol {
    use std::collections::HashSet;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, Thread32First, Thread32Next, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS, TH32CS_SNAPTHREAD, THREADENTRY32,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, OpenThread, ResumeThread, SuspendThread, TerminateProcess, PROCESS_TERMINATE, THREAD_SUSPEND_RESUME,
    };

    /// El proceso y todos sus descendientes.
    fn arbol(raices: &[u32]) -> HashSet<u32> {
        let mut todos = HashSet::new();
        // SAFETY: instantánea de procesos de Windows; la estructura lleva su tamaño, el handle se cierra.
        unsafe {
            let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return raices.iter().copied().collect() };
            let mut pares = Vec::new();
            let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
            if Process32FirstW(snap, &mut e).is_ok() {
                loop {
                    pares.push((e.th32ProcessID, e.th32ParentProcessID));
                    if Process32NextW(snap, &mut e).is_err() {
                        break;
                    }
                }
            }
            let _ = CloseHandle(snap);
            let mut cola: Vec<u32> = raices.to_vec();
            while let Some(p) = cola.pop() {
                if todos.insert(p) {
                    cola.extend(pares.iter().filter(|(_, padre)| *padre == p).map(|(h, _)| *h));
                }
            }
        }
        todos
    }

    /// Congela (o descongela) todos los hilos del árbol de procesos.
    pub fn congelar(raices: &[u32], parar: bool) {
        if raices.is_empty() {
            return;
        }
        let pids = arbol(raices);
        // SAFETY: instantánea de hilos; cada hilo se abre solo para suspender/reanudar y se cierra.
        unsafe {
            let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) else { return };
            let mut t = THREADENTRY32 { dwSize: std::mem::size_of::<THREADENTRY32>() as u32, ..Default::default() };
            if Thread32First(snap, &mut t).is_ok() {
                loop {
                    if pids.contains(&t.th32OwnerProcessID) {
                        if let Ok(h) = OpenThread(THREAD_SUSPEND_RESUME, false, t.th32ThreadID) {
                            if parar {
                                SuspendThread(h);
                            } else {
                                ResumeThread(h);
                            }
                            let _ = CloseHandle(h);
                        }
                    }
                    if Thread32Next(snap, &mut t).is_err() {
                        break;
                    }
                }
            }
            let _ = CloseHandle(snap);
        }
    }

    /// Termina el proceso y sus hijos (Demucs, ffmpeg… lanzan otros procesos).
    pub fn matar(raiz: u32) {
        for pid in arbol(&[raiz]) {
            // SAFETY: handle abierto solo para terminar y cerrado enseguida.
            unsafe {
                if let Ok(h) = OpenProcess(PROCESS_TERMINATE, false, pid) {
                    let _ = TerminateProcess(h, 1);
                    let _ = CloseHandle(h);
                }
            }
        }
    }
}

#[cfg(not(windows))]
mod arbol {
    pub fn congelar(_: &[u32], _: bool) {}
    pub fn matar(_: u32) {}
}

#[cfg(test)]
mod pruebas {
    use super::*;

    #[test]
    fn nombres_seguros_como_tools_cjs() {
        assert_eq!(nombre_seguro("  Bach:  Suite   (n.º 1)… "), "Bach Suite (n.º 1)");
        assert_eq!(nombre_seguro("¿?"), "sin nombre");
        assert_eq!(nombre_seguro("L'été.."), "L'été");
    }

    #[test]
    fn lineas_con_retorno_de_carro() {
        let mut l = Lineas::default();
        assert_eq!(l.agregar(b"10%\r20"), vec!["10%"]);
        assert_eq!(l.agregar(b"%\r\nlisto\n"), vec!["20%", "listo"]);
    }

    #[test]
    fn ultima_linea_json() {
        assert_eq!(ultimo_json("aviso\n{\"pages\":[1]}\n\n").unwrap()["pages"][0], 1);
        assert!(ultimo_json("nada").is_none());
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn ejecuta_con_progreso_error_y_limite() {
        let cmd = Path::new("C:\\Windows\\System32\\cmd.exe");
        let vistas = StdMutex::new(Vec::new());
        let op = Opciones { en_linea: Some(Box::new(|l: &str| vistas.lock().unwrap().push(l.to_string()))), ..Default::default() };
        let out = ejecutar(cmd, &["/c", "echo uno&& echo dos"], op).await.unwrap();
        assert!(out.contains("uno") && out.contains("dos"));
        assert_eq!(vistas.lock().unwrap().len(), 2);
        let e = ejecutar(cmd, &["/c", "echo mal 1>&2 && exit 3"], Opciones::default()).await.unwrap_err();
        assert!(e.contains("mal"), "{e}");
        let t = Instant::now();
        let e = ejecutar(cmd, &["/c", "ping -n 30 127.0.0.1 >nul"], con_limite(1)).await.unwrap_err();
        assert!(e.contains("tardó demasiado") && t.elapsed() < Duration::from_secs(5), "{e}");
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn un_grupo_pausado_no_consume_su_limite() {
        let cmd = Path::new("C:\\Windows\\System32\\cmd.exe");
        let t = Instant::now();
        let tarea = tokio::spawn(async move {
            let op = Opciones { grupo: Some("prueba"), limite: Duration::from_secs(3), ..Default::default() };
            ejecutar(cmd, &["/c", "ping -n 3 127.0.0.1 >nul"], op).await
        });
        tokio::time::sleep(Duration::from_millis(300)).await;
        pausar_grupo("prueba");
        tokio::time::sleep(Duration::from_secs(3)).await;
        reanudar_grupo("prueba");
        // Dura ~2 s de trabajo + 3 s en pausa: pasa el límite de 3 s en reloj, pero no en trabajo.
        assert!(tarea.await.unwrap().is_ok());
        assert!(t.elapsed() >= Duration::from_secs(4));
    }
}
