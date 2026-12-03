//! iMelody de escritorio en Rust (Tauri 2). Sustituye a apps/desktop (Electron) parte por parte: la
//! interfaz (apps/studio) es la misma y habla con Rust por `window.imelodyDesktop` (puente.js).
mod asistente;
mod audiopc;
mod claves;
mod descargas;
mod fonemic;
mod herramientas;
mod letras;
mod medios;
mod partituras;
mod sistema;
mod voz;

use std::path::PathBuf;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

/// Carpeta de datos: la misma que usaba Electron (%APPDATA%\@imelody\desktop), así se conservan las
/// claves de Lyra, sus registros y lo demás.
pub struct Rutas {
    pub datos: PathBuf,
}

fn carpeta_datos(app: &tauri::AppHandle) -> PathBuf {
    let base = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .or_else(|| app.path().config_dir().ok())
        .unwrap_or_else(std::env::temp_dir);
    let d = base.join("@imelody").join("desktop");
    let _ = std::fs::create_dir_all(&d);
    d
}

/// Opciones de WebView2 (Chromium): Lyra habla sin esperar un clic, y Chromium nunca mueve volúmenes de
/// Windows por su cuenta (ver main.cjs, 18-nov). Se conservan las opciones que Tauri pone por defecto.
const ARGS_NAVEGADOR: &str = "--autoplay-policy=no-user-gesture-required \
--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,WebRtcAllowInputVolumeAdjustment";

fn abrir_ventana(app: &tauri::AppHandle) -> tauri::Result<()> {
    // La interfaz en Rust (rs.html, apps/studio-rs); IMELODY_UI=react abre la de React entera (index.html).
    let pagina = if std::env::var("IMELODY_UI").is_ok_and(|v| v == "react") { "index.html" } else { "rs.html" };
    let w = WebviewWindowBuilder::new(app, "main", WebviewUrl::App(pagina.into()))
        .title("iMelody")
        .inner_size(1280.0, 860.0)
        .min_inner_size(900.0, 600.0)
        .background_color(tauri::window::Color(12, 10, 9, 255))
        .visible(false)
        .additional_browser_args(ARGS_NAVEGADOR)
        .initialization_script(include_str!("puente.js"))
        .build()?;
    #[cfg(windows)]
    w.with_webview(|wv| permisos::conceder(&wv))?;
    w.maximize()?;
    w.show()?;
    Ok(())
}

/// La página local solo necesita audio (guitarra y micro) y MIDI: eso se concede sin preguntar, como en
/// Electron; cualquier otro permiso se niega sin mostrar el diálogo de WebView2.
#[cfg(windows)]
mod permisos {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::PermissionRequestedEventHandler;

    pub fn conceder(wv: &tauri::webview::PlatformWebview) {
        // SAFETY: llamadas COM sobre el WebView2 vivo de esta ventana, en el hilo de la interfaz.
        unsafe {
            let Ok(core) = wv.controller().CoreWebView2() else { return };
            let manejador = PermissionRequestedEventHandler::create(Box::new(|_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut tipo = COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION;
                args.PermissionKind(&mut tipo)?;
                let permitido = [
                    COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
                    COREWEBVIEW2_PERMISSION_KIND_CAMERA,
                    COREWEBVIEW2_PERMISSION_KIND_MIDI_SYSTEM_EXCLUSIVE_MESSAGES,
                ]
                .contains(&tipo);
                args.SetState(if permitido { COREWEBVIEW2_PERMISSION_STATE_ALLOW } else { COREWEBVIEW2_PERMISSION_STATE_DENY })
            }));
            let mut token = 0i64;
            let _ = core.add_PermissionRequested(&manejador, &mut token);
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Una sola iMelody: abrirla otra vez trae la ventana que ya está.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let datos = carpeta_datos(app.handle());
            app.manage(Rutas { datos });
            app.manage(voz::Oido::default());
            abrir_ventana(app.handle())?;
            partituras::iniciar(app.handle());
            medios::iniciar(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            sistema::set_zoom,
            sistema::fl_status,
            sistema::fl_open,
            sistema::midi_save,
            sistema::midi_drag,
            sistema::fl_update_script,
            sistema::open_sound_settings,
            sistema::recording_save,
            asistente::assistant_status,
            asistente::assistant_set_keys,
            asistente::assistant_chat,
            asistente::assistant_costs,
            voz::assistant_speak,
            voz::assistant_speak_stream,
            voz::assistant_design_voice,
            voz::assistant_my_voices,
            voz::assistant_use_voice,
            voz::assistant_save_voice,
            voz::assistant_transcribe,
            voz::assistant_warm_ear,
            voz::assistant_identify_song,
            partituras::scores_list,
            partituras::scores_tools,
            partituras::scores_read,
            partituras::scores_add,
            partituras::scores_add_xml,
            partituras::scores_import_desktop,
            partituras::scores_retry,
            partituras::scores_delete,
            partituras::scores_reveal,
            partituras::scores_open_original,
            descargas::dl_search_scores,
            descargas::dl_get_score,
            descargas::dl_fetch_url,
            descargas::dl_pick_file,
            descargas::dl_lyrics,
            descargas::dl_open_search,
            descargas::dl_open_inbox,
            descargas::dl_save_text,
            audiopc::pc_audio_start,
            audiopc::pc_audio_stop,
            audiopc::pc_audio_ping,
            fonemic::phonemic_open,
            fonemic::phonemic_close,
            fonemic::phonemic_status,
            medios::media_list,
            medios::media_add_file,
            medios::media_pick_files,
            medios::media_add_files,
            medios::media_extend_plan,
            medios::media_add_recording,
            medios::media_add_url,
            medios::media_read,
            medios::media_stem_notes,
            medios::media_hq_status,
            medios::media_hq_notes,
            medios::media_hq_reset,
            medios::media_beats,
            medios::media_analysis,
            medios::media_save_analysis,
            medios::media_instruments,
            medios::media_plays,
            medios::media_video_tab,
            medios::media_saved_notes,
            medios::media_save_notes,
            medios::media_lyrics,
            medios::media_lyrics_official,
            medios::media_lyrics_save,
            medios::media_export_daw,
            medios::media_video_url,
            medios::media_retry,
            medios::media_delete,
            medios::media_reveal,
            medios::media_pause_state,
            medios::media_set_paused,
        ])
        .build(tauri::generate_context!())
        .expect("no se pudo iniciar iMelody")
        .run(|app, ev| {
            // Whisper es un proceso aparte: en Windows no se cierra solo con la app.
            if let tauri::RunEvent::Exit = ev {
                app.state::<voz::Oido>().cerrar();
            }
        });
}
