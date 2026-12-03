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
    scores: {
      list: () => invoke('scores_list'),
      tools: () => invoke('scores_tools'),
      read: (id) => invoke('scores_read', { id: String(id) }),
      add: () => invoke('scores_add'),
      addXml: (data) => invoke('scores_add_xml', { data }),
      importDesktop: () => invoke('scores_import_desktop'),
      retry: (id) => invoke('scores_retry', { id: String(id) }),
      remove: (id) => invoke('scores_delete', { id: String(id) }),
      reveal: (id) => invoke('scores_reveal', { id: id == null ? null : String(id) }),
      openOriginal: (id) => invoke('scores_open_original', { id: String(id) }),
      onChanged: (fn) => on('scores:changed', fn),
    },
    // Micrófonos móviles («Lyra Mic»): la sala con código y el audio de cada móvil.
    phonemic: {
      open: () => invoke('phonemic_open'),
      close: () => invoke('phonemic_close'),
      status: () => invoke('phonemic_status'),
      onPlayers: (fn) => on('phonemic:players', fn),
      onAudio: (fn) => on('phonemic:audio', (player, b64) => fn(player, fromB64(b64))),
    },
    media: {
      list: () => invoke('media_list'),
      addFile: () => invoke('media_add_file'),
      pickFiles: () => invoke('media_pick_files'),
      addFiles: (paths, plan) => invoke('media_add_files', { paths: Array.isArray(paths) ? paths : [], plan: plan ?? null }),
      addUrl: (url, plan) => invoke('media_add_url', { url: url == null ? null : String(url), plan: plan ?? null }),
      extendPlan: (id, plan) => invoke('media_extend_plan', { id: String(id), plan: plan ?? null }),
      addRecording: (bytes, title) => invokeBytes('media_add_recording', bytes, { title: title ?? '' }),
      // Electron daba un Uint8Array: la interfaz lo usa así (bytes.buffer, byteOffset).
      read: (id, stem) => invoke('media_read', { id: String(id), stem: String(stem) }).then((b) => u8(b)),
      videoUrl: (id) => invoke('media_video_url', { id: String(id) }),
      stemNotes: (id, stem, background) => invoke('media_stem_notes', { id: String(id), stem: String(stem), background: !!background }),
      hqStatus: (id) => invoke('media_hq_status', { id: String(id) }),
      hqNotes: (id) => invoke('media_hq_notes', { id: String(id) }),
      hqReset: (id) => invoke('media_hq_reset', { id: String(id) }),
      onHqChanged: (fn) => on('media:hq-changed', fn),
      beats: (id) => invoke('media_beats', { id: String(id) }),
      instruments: (id, background) => invoke('media_instruments', { id: String(id), background: !!background }),
      videoTab: (id) => invoke('media_video_tab', { id: String(id) }),
      plays: (id) => invoke('media_plays', { id: String(id) }),
      analysis: (id) => invoke('media_analysis', { id: String(id) }),
      saveAnalysis: (id, data) => invoke('media_save_analysis', { id: String(id), data: data ?? null }),
      savedNotes: (id, name) => invoke('media_saved_notes', { id: String(id), name: String(name) }),
      saveNotes: (id, name, data) => invoke('media_save_notes', { id: String(id), name: String(name), data: data ?? null }),
      lyrics: (id, options) => invoke('media_lyrics', { id: String(id), options: options ?? null }),
      saveLyrics: (id, lyrics) => invoke('media_lyrics_save', { id: String(id), lyrics: lyrics ?? null }),
      officialLyrics: (id, options) => invoke('media_lyrics_official', { id: String(id), options: options ?? null }),
      onLyricsProgress: (fn) => on('media:lyrics-progress', fn),
      exportDaw: (id, midi, name, pad, bpm) => invokeBytes('media_export_daw', midi, { id, name: name ?? '', pad: Number(pad) || 0, bpm: Number(bpm) || 0 }),
      retry: (id) => invoke('media_retry', { id: String(id) }),
      pauseState: () => invoke('media_pause_state'),
      setPaused: (paused) => invoke('media_set_paused', { paused: !!paused }),
      onPaused: (fn) => on('media:paused', fn),
      remove: (id) => invoke('media_delete', { id: String(id) }),
      reveal: (id) => invoke('media_reveal', { id: String(id) }),
      onChanged: (fn) => on('media:changed', fn),
    },
    downloads: {
      searchScores: (query, page) => invoke('dl_search_scores', { query: String(query ?? ''), page: Number(page) || 0 }),
      getScore: (item) => invoke('dl_get_score', { item: item ?? null }),
      fetchUrl: (url) => invoke('dl_fetch_url', { url: String(url ?? '') }),
      pickFile: () => invoke('dl_pick_file'),
      lyrics: (query) => invoke('dl_lyrics', { query: query ?? null }),
      openSearch: (site, query) => invoke('dl_open_search', { site: String(site), query: query == null ? null : String(query) }),
      openInbox: () => invoke('dl_open_inbox'),
      saveText: (name, text, ext) =>
        invoke('dl_save_text', { name: name == null ? null : String(name), text: text == null ? null : String(text), ext: ext == null ? null : String(ext) }),
    },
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

  /* Lo que suena en el PC («loopback»). En Electron, getDisplayMedia se concedía sin preguntar con el audio del
     sistema; WebView2 mostraría un selector. Aquí lo captura Rust (WASAPI) y se entrega como un MediaStream con
     la misma forma: una pista de audio sin procesar y una de imagen vacía (la interfaz la descarta). Varias
     capturas a la vez comparten una sola; al parar la última pista, se para. */
  const WORKLET = `class P extends AudioWorkletProcessor {
    constructor() {
      super(); this.q = []; this.at = 0; this.n = 0; this.max = sampleRate * 2 * 0.3;
      this.port.onmessage = (e) => {
        this.q.push(e.data); this.n += e.data.length;
        while (this.n > this.max && this.q.length > 1) { this.n -= this.q.shift().length - this.at; this.at = 0; }
      };
    }
    process(_i, out) {
      const L = out[0][0], R = out[0][1] || L;
      for (let i = 0; i < L.length; i++) {
        const b = this.q[0];
        if (!b) { L[i] = 0; R[i] = 0; continue; }
        L[i] = b[this.at]; R[i] = b[this.at + 1]; this.at += 2; this.n -= 2;
        if (this.at >= b.length) { this.q.shift(); this.at = 0; }
      }
      return true;
    }
  }
  registerProcessor('imelody-pc-audio', P);`;
  let pc = null; // { ready: Promise<{ctx, dest, id}>, users }
  const pcOpen = () => {
    if (pc) return pc.ready;
    const me = { users: 0 };
    me.ready = (async () => {
      const C = t().core;
      const canal = new C.Channel();
      let node = null;
      canal.onmessage = (buf) => {
        if (node && buf instanceof ArrayBuffer) node.port.postMessage(new Float32Array(buf), [buf]);
      };
      const info = await invoke('pc_audio_start', { canal });
      let ctx = null;
      try {
        ctx = new AudioContext({ sampleRate: info.rate });
        const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
        try {
          await ctx.audioWorklet.addModule(url);
        } finally {
          URL.revokeObjectURL(url);
        }
        node = new AudioWorkletNode(ctx, 'imelody-pc-audio', { numberOfInputs: 0, outputChannelCount: [2] });
        const dest = ctx.createMediaStreamDestination();
        node.connect(dest);
        void ctx.resume().catch(() => {});
        // Rust para la captura si la página deja de dar señales (al recargar, por ejemplo).
        const ping = setInterval(() => void invoke('pc_audio_ping', { id: info.id }).catch(() => {}), 2000);
        return { ctx, dest, id: info.id, ping };
      } catch (e) {
        void invoke('pc_audio_stop', { id: info.id }).catch(() => {});
        void ctx?.close().catch(() => {});
        throw e;
      }
    })();
    me.ready.catch(() => {
      if (pc === me) pc = null;
    });
    pc = me;
    return me.ready;
  };
  const pcRelease = (me) => {
    if (--me.users > 0) return;
    if (pc === me) pc = null;
    void me.ready.then(({ ctx, id, ping }) => {
      clearInterval(ping);
      void invoke('pc_audio_stop', { id }).catch(() => {});
      void ctx.close().catch(() => {});
    }, () => {});
  };
  // Una página recargada no hereda la captura de la anterior.
  void invoke('pc_audio_stop', {}).catch(() => {});
  const md = navigator.mediaDevices;
  const originalDisplay = md?.getDisplayMedia?.bind(md);
  if (md) {
    md.getDisplayMedia = async (constraints) => {
      if (!constraints || !constraints.audio) {
        if (originalDisplay) return originalDisplay(constraints);
        throw new DOMException('No disponible', 'NotSupportedError');
      }
      const ready = pcOpen();
      const me = pc;
      me.users++;
      let shared;
      try {
        shared = await ready;
      } catch (e) {
        me.users--;
        throw new DOMException(e instanceof Error ? e.message : String(e), 'NotReadableError');
      }
      const audio = shared.dest.stream.getAudioTracks()[0].clone();
      let released = false;
      const stopAudio = audio.stop.bind(audio);
      audio.stop = () => {
        stopAudio();
        if (!released) {
          released = true;
          pcRelease(me);
        }
      };
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 2;
      const video = canvas.captureStream(1).getVideoTracks()[0];
      return new MediaStream([video, audio]);
    };
  }
})();
