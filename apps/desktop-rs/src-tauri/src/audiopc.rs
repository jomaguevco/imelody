//! Lo que suena en el PC («loopback»). En Electron, getDisplayMedia se concedía sin preguntar con
//! `audio: 'loopback'`; WebView2 mostraría un selector de pantalla. Aquí lo captura Windows (WASAPI en modo
//! loopback sobre la salida predeterminada) y el puente lo entrega a la página como un MediaStream normal.
//!
//! Sale siempre sin procesar (float 32 bits, estéreo, 48 kHz): ni cancelación de eco ni control de ganancia,
//! como pedía pcAudio.ts. Los trozos (~20 ms) van por un canal de Tauri como bytes, sin base64.
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::ipc::{Channel, InvokeResponseBody};

pub const RITMO: u32 = 48_000;
pub const CANALES: u16 = 2;

/// Sin noticias de la página durante este tiempo (se recargó, se colgó), la captura se para sola: así tampoco
/// se acumula audio sin fin en la cola hacia una página que ya no lo recoge.
const SIN_LATIDO: Duration = Duration::from_secs(6);

/// La última vez que la página dijo que sigue escuchando.
pub type Latido = Arc<Mutex<Instant>>;

/// La captura en marcha: su número (para no parar una más nueva), su señal de parada y su latido.
static ACTUAL: Mutex<Option<(u64, Arc<AtomicBool>, Latido)>> = Mutex::new(None);
static SIGUIENTE: AtomicU64 = AtomicU64::new(1);

fn parar_actual() {
    if let Some((_, alto, _)) = ACTUAL.lock().unwrap_or_else(|e| e.into_inner()).take() {
        alto.store(true, Ordering::Relaxed);
    }
}

/// La página sigue escuchando (cada 2 s).
#[tauri::command]
pub fn pc_audio_ping(id: u64) {
    if let Some((n, _, latido)) = ACTUAL.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        if *n == id {
            *latido.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
        }
    }
}

#[tauri::command]
pub fn pc_audio_start(canal: Channel<InvokeResponseBody>) -> Result<Value, String> {
    parar_actual();
    let alto = Arc::new(AtomicBool::new(false));
    let numero = SIGUIENTE.fetch_add(1, Ordering::Relaxed);
    let latido: Latido = Arc::new(Mutex::new(Instant::now()));
    *ACTUAL.lock().unwrap_or_else(|e| e.into_inner()) = Some((numero, alto.clone(), latido.clone()));
    #[cfg(windows)]
    {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::Builder::new()
            .name("audio-pc".into())
            .spawn(move || wasapi::capturar(canal, alto, latido, tx))
            .map_err(|e| e.to_string())?;
        // Espera a que la primera apertura diga si hay salida de audio.
        match rx.recv_timeout(std::time::Duration::from_secs(5)) {
            Ok(Ok(())) => {}
            Ok(Err(e)) => {
                parar_actual();
                return Err(e);
            }
            Err(_) => {
                parar_actual();
                return Err("El audio del PC no respondió.".into());
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (canal, alto, latido);
        return Err("Solo en Windows.".into());
    }
    Ok(json!({ "rate": RITMO, "channels": CANALES, "id": numero }))
}

/// `id`: la captura que se quiere parar (si ya hay otra más nueva, no se toca).
#[tauri::command]
pub fn pc_audio_stop(id: Option<u64>) {
    let mut g = ACTUAL.lock().unwrap_or_else(|e| e.into_inner());
    if id.is_none() || g.as_ref().map(|x| x.0) == id {
        if let Some((_, alto, _)) = g.take() {
            alto.store(true, Ordering::Relaxed);
        }
    }
}

#[cfg(windows)]
mod wasapi {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc::Sender;
    use std::sync::Arc;
    use std::time::Duration;

    use tauri::ipc::{Channel, InvokeResponseBody};
    use windows::Win32::Media::Audio::{
        eConsole, eRender, IAudioCaptureClient, IAudioClient, IMMDeviceEnumerator, MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_SILENT,
        AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, AUDCLNT_STREAMFLAGS_LOOPBACK, AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
        WAVEFORMATEX,
    };
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED};

    use super::{Latido, CANALES, RITMO, SIN_LATIDO};

    const BYTES_POR_CUADRO: usize = CANALES as usize * 4;
    /// ~20 ms por mensaje.
    const TROZO: usize = RITMO as usize / 50 * BYTES_POR_CUADRO;

    struct Abierto {
        cliente: IAudioClient,
        captura: IAudioCaptureClient,
    }

    /// Abre la salida predeterminada en loopback; Windows convierte a nuestro formato (float, 2 canales, 48 kHz).
    unsafe fn abrir() -> windows::core::Result<Abierto> {
        let en: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let dispositivo = en.GetDefaultAudioEndpoint(eRender, eConsole)?;
        let cliente: IAudioClient = dispositivo.Activate(CLSCTX_ALL, None)?;
        let formato = WAVEFORMATEX {
            wFormatTag: 3, // WAVE_FORMAT_IEEE_FLOAT
            nChannels: CANALES,
            nSamplesPerSec: RITMO,
            nAvgBytesPerSec: RITMO * BYTES_POR_CUADRO as u32,
            nBlockAlign: BYTES_POR_CUADRO as u16,
            wBitsPerSample: 32,
            cbSize: 0,
        };
        let banderas = AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
        // 200 ms de búfer (en unidades de 100 ns).
        cliente.Initialize(AUDCLNT_SHAREMODE_SHARED, banderas, 2_000_000, 0, &formato, None)?;
        let captura: IAudioCaptureClient = cliente.GetService()?;
        cliente.Start()?;
        Ok(Abierto { cliente, captura })
    }

    /// Vacía lo que haya llegado; Err si el dispositivo dejó de valer (cambiaste de altavoces, etc.).
    unsafe fn leer(a: &Abierto, acumulado: &mut Vec<u8>) -> windows::core::Result<()> {
        loop {
            let n = a.captura.GetNextPacketSize()?;
            if n == 0 {
                return Ok(());
            }
            let mut datos: *mut u8 = std::ptr::null_mut();
            let mut cuadros = 0u32;
            let mut banderas = 0u32;
            a.captura.GetBuffer(&mut datos, &mut cuadros, &mut banderas, None, None)?;
            let len = cuadros as usize * BYTES_POR_CUADRO;
            if banderas & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32) != 0 || datos.is_null() {
                acumulado.resize(acumulado.len() + len, 0);
            } else {
                acumulado.extend_from_slice(std::slice::from_raw_parts(datos, len));
            }
            a.captura.ReleaseBuffer(cuadros)?;
        }
    }

    pub fn capturar(canal: Channel<InvokeResponseBody>, alto: Arc<AtomicBool>, latido: Latido, listo: Sender<Result<(), String>>) {
        let com = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        if com.is_err() {
            let _ = listo.send(Err(format!("No pude escuchar el audio del PC: {}", com.message())));
            return;
        }
        let mut listo = Some(listo);
        let mut acumulado: Vec<u8> = Vec::with_capacity(TROZO * 2);
        'abrir: while !alto.load(Ordering::Relaxed) {
            let a = match unsafe { abrir() } {
                Ok(a) => a,
                Err(e) => {
                    if let Some(l) = listo.take() {
                        let _ = l.send(Err(format!("No pude escuchar el audio del PC: {}", e.message())));
                        break;
                    }
                    // Sin salida de audio por ahora (p. ej. se desconectaron los auriculares): se reintenta.
                    std::thread::sleep(Duration::from_millis(500));
                    continue;
                }
            };
            if let Some(l) = listo.take() {
                let _ = l.send(Ok(()));
            }
            while !alto.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(10));
                if latido.lock().unwrap_or_else(|e| e.into_inner()).elapsed() > SIN_LATIDO {
                    alto.store(true, Ordering::Relaxed);
                    break;
                }
                if unsafe { leer(&a, &mut acumulado) }.is_err() {
                    unsafe {
                        let _ = a.cliente.Stop();
                    }
                    continue 'abrir;
                }
                while acumulado.len() >= TROZO {
                    let resto = acumulado.split_off(TROZO);
                    let trozo = std::mem::replace(&mut acumulado, resto);
                    // La página ya no escucha (ventana cerrada o recargada): se para sola.
                    if canal.send(InvokeResponseBody::Raw(trozo)).is_err() {
                        alto.store(true, Ordering::Relaxed);
                        break;
                    }
                }
            }
            unsafe {
                let _ = a.cliente.Stop();
            }
        }
        unsafe {
            CoUninitialize();
        }
    }
}
