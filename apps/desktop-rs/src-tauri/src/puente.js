// window.imelodyDesktop sobre Tauri: la misma forma que tenía el preload de Electron
// (apps/desktop/preload.cjs), así la interfaz (apps/studio) no cambia.
// Cada grupo se agrega cuando su parte en Rust está lista; lo que falta no aparece y la
// interfaz se comporta como en el navegador.
(() => {
  if (window.imelodyDesktop) return;
  const t = () => window.__TAURI__;
  /** Los errores de Rust llegan como texto: se vuelven Error (con .message), como en Electron. */
  const asError = (e) => {
    throw e instanceof Error ? e : new Error(typeof e === 'string' ? e : JSON.stringify(e));
  };
  const invoke = (cmd, args) => t().core.invoke(cmd, args).catch(asError);
  const u8 = (b) => (b instanceof Uint8Array ? b : new Uint8Array(b ?? []));
  /** Bytes grandes (MIDI, WAV) van como cuerpo binario; lo demás, en cabeceras. */
  const invokeBytes = (cmd, bytes, headers = {}) =>
    t()
      .core.invoke(cmd, u8(bytes), {
        headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, encodeURIComponent(String(v ?? ''))])),
      })
      .catch(asError);
  /** Texto base64 → bytes (el audio que llega en eventos). */
  const fromB64 = (s) => {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  };
  /** Respuesta binaria de Rust (ArrayBuffer); vacía = nada. */
  const bytesOrNull = (buf) => {
    const b = buf instanceof ArrayBuffer ? new Uint8Array(buf) : u8(buf);
    return b.length ? b : null;
  };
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
      speak: (text) => invoke('assistant_speak', { text: String(text ?? '') }).then(bytesOrNull),
      speakStream: (reqId, text) => invoke('assistant_speak_stream', { reqId, text: String(text ?? '') }),
      onAudio: (fn) => {
        const offChunk = on('assistant:audio', (id, b64) => fn(id, fromB64(b64)));
        const offEnd = on('assistant:audio-end', (id) => fn(id, null));
        return () => {
          offChunk();
          offEnd();
        };
      },
      designVoice: () =>
        invoke('assistant_design_voice').then((list) => list.map((v) => ({ id: v.id, audio: fromB64(v.audio ?? '') }))),
      saveVoice: (id) => invoke('assistant_save_voice', { id: String(id) }),
      myVoices: () => invoke('assistant_my_voices'),
      useVoice: (id) => invoke('assistant_use_voice', { id: String(id) }),
      transcribe: (bytes) => invokeBytes('assistant_transcribe', bytes),
      warmEar: () => invoke('assistant_warm_ear'),
      identifySong: (wavs) => {
        const list = (Array.isArray(wavs) ? wavs : []).map(u8);
        const all = new Uint8Array(list.reduce((n, b) => n + b.length, 0));
        let at = 0;
        for (const b of list) {
          all.set(b, at);
          at += b.length;
        }
        return invokeBytes('assistant_identify_song', all, { lens: list.map((b) => b.length).join(',') });
      },
    },
  };
})();
