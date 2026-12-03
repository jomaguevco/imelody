// window.imelodyDesktop sobre Tauri: la misma forma que tenía el preload de Electron
// (apps/desktop/preload.cjs), así la interfaz (apps/studio) no cambia.
// Cada grupo se agrega cuando su parte en Rust está lista; lo que falta no aparece y la
// interfaz se comporta como en el navegador.
(() => {
  if (window.imelodyDesktop) return;
  const t = () => window.__TAURI__;
  const invoke = (cmd, args) => t().core.invoke(cmd, args);
  /** Bytes grandes (MIDI, WAV) van como cuerpo binario; lo demás, en cabeceras. */
  const invokeBytes = (cmd, bytes, headers) =>
    t().core.invoke(cmd, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []), {
      headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, encodeURIComponent(String(v ?? ''))])),
    });
  /** Escucha un evento del proceso principal; devuelve cómo dejar de escuchar (síncrono, como en Electron). */
  const on = (event, fn) => {
    let off = null;
    let cancelled = false;
    t().event.listen(event, (e) => fn(...(Array.isArray(e.payload) ? e.payload : [e.payload]))).then((u) => {
      if (cancelled) u();
      else off = u;
    });
    return () => {
      cancelled = true;
      off?.();
    };
  };

  window.imelodyDesktop = {
    runtime: 'tauri',
    setZoom: (factor) => invoke('set_zoom', { factor: Math.max(0.7, Math.min(1.8, Number(factor) || 1)) }),
    flStudioStatus: () => invoke('fl_status'),
    openInFlStudio: (bytes, name) => invokeBytes('fl_open', bytes, { name }),
    saveMidi: (bytes, name) => invokeBytes('midi_save', bytes, { name }),
    startDragMidi: (path) => void invoke('midi_drag', { path }).catch(() => {}),
    updateFlScript: (text) => invoke('fl_update_script', { text }),
    openSoundSettings: () => invoke('open_sound_settings'),
    saveRecording: (bytes, name) => invokeBytes('recording_save', bytes, { name }),
    onGoto: (fn) => on('app:goto', fn),
    assistant: {
      status: () => invoke('assistant_status'),
      setKeys: (patch) => invoke('assistant_set_keys', { patch }),
      chat: (requestId, messages) => invoke('assistant_chat', { requestId, messages }),
      onDelta: (fn) => on('assistant:delta', fn),
      // La voz (ElevenLabs) y el oído (Whisper) llegan en la siguiente etapa: sin voz, Lyra escribe.
      speak: async () => null,
      speakStream: async () => null,
      onAudio: () => () => {},
      transcribe: async () => {
        throw new Error('El dictado por voz aún no está en la versión de escritorio en Rust.');
      },
      warmEar: async () => false,
    },
  };
})();
