// Puente mínimo entre la página y el sistema: la página no tiene acceso a Node y
// solo puede pedir estas operaciones concretas.
const { contextBridge, ipcRenderer, webFrame } = require('electron');

contextBridge.exposeInMainWorld('imelodyDesktop', {
  // Tamaño de toda la interfaz (como el zoom del navegador): textos, botones y dibujos a la vez.
  setZoom: (factor) => webFrame.setZoomFactor(Math.max(0.7, Math.min(1.8, Number(factor) || 1))),
  flStudioStatus: () => ipcRenderer.invoke('fl:status'),
  openInFlStudio: (bytes, name) => ipcRenderer.invoke('fl:open', bytes, name),
  saveMidi: (bytes, name) => ipcRenderer.invoke('midi:save', bytes, name),
  startDragMidi: (path) => ipcRenderer.send('midi:drag', path),
  updateFlScript: (text) => ipcRenderer.invoke('fl:update-script', text),
  openSoundSettings: () => ipcRenderer.invoke('system:open-sound-settings'),
  saveRecording: (bytes, name) => ipcRenderer.invoke('recording:save', bytes, name),
  // Dyli en el escritorio
  buddy: {
    toggle: () => ipcRenderer.invoke('buddy:toggle'),
    isOpen: () => ipcRenderer.invoke('buddy:is-open'),
    close: () => ipcRenderer.send('buddy:close'),
    openApp: (tab) => ipcRenderer.send('buddy:open-app', tab),
    interactive: (on) => ipcRenderer.send('buddy:interactive', !!on),
    move: (dx, dy) => ipcRenderer.send('buddy:move', dx, dy),
    setPos: (x, y) => ipcRenderer.send('buddy:setpos', x, y),
    driftInfo: () => ipcRenderer.invoke('buddy:drift-info'),
    clipboardUrl: () => ipcRenderer.invoke('buddy:clipboard'),
    // Viaje entre el escritorio y la app (18-nov).
    inApp: (on) => ipcRenderer.send('buddy:in-app', !!on),
    onAppFront: (fn) => {
      const listener = (_e, isFront, slot) => fn(!!isFront, slot || null);
      ipcRenderer.on('buddy:app-front', listener);
      return () => ipcRenderer.removeListener('buddy:app-front', listener);
    },
    // Desde la app: dónde está el sitio de Dyli en la barra y si Dyli está ahí.
    reportSlot: (rect) => ipcRenderer.send('app:dyli-slot', rect),
    onHere: (fn) => {
      const listener = (_e, here) => fn(!!here);
      ipcRenderer.on('app:dyli-here', listener);
      return () => ipcRenderer.removeListener('app:dyli-here', listener);
    },
    onHotkey: (fn) => {
      const listener = (_e, what) => fn(what);
      ipcRenderer.on('buddy:hotkey', listener);
      return () => ipcRenderer.removeListener('buddy:hotkey', listener);
    },
  },
  // El asistente de Dyli (Claude + ElevenLabs + Whisper). Las claves se guardan cifradas en el proceso principal.
  // Cosmo le pide algo a Lyra (lyraBridge.cjs)
  lyra: {
    onAsk: (fn) => {
      const l = (_e, id, text) => fn(id, text);
      ipcRenderer.on('lyra:ask', l);
      return () => ipcRenderer.removeListener('lyra:ask', l);
    },
    answer: (id, text) => ipcRenderer.send('lyra:answer', id, text),
  },
  assistant: {
    status: () => ipcRenderer.invoke('assistant:status'),
    setKeys: (patch) => ipcRenderer.invoke('assistant:set-keys', patch),
    chat: (requestId, messages) => ipcRenderer.invoke('assistant:chat', requestId, messages),
    onDelta: (fn) => {
      const listener = (_e, id, text) => fn(id, text);
      ipcRenderer.on('assistant:delta', listener);
      return () => ipcRenderer.removeListener('assistant:delta', listener);
    },
    speak: (text) => ipcRenderer.invoke('assistant:speak', text),
    speakStream: (reqId, text) => ipcRenderer.invoke('assistant:speak-stream', reqId, text),
    onAudio: (fn) => {
      const chunk = (_e, id, bytes) => fn(id, bytes);
      const end = (_e, id) => fn(id, null);
      ipcRenderer.on('assistant:audio', chunk);
      ipcRenderer.on('assistant:audio-end', end);
      return () => {
        ipcRenderer.removeListener('assistant:audio', chunk);
        ipcRenderer.removeListener('assistant:audio-end', end);
      };
    },
    designVoice: () => ipcRenderer.invoke('assistant:design-voice'),
    saveVoice: (id) => ipcRenderer.invoke('assistant:save-voice', id),
    myVoices: () => ipcRenderer.invoke('assistant:my-voices'),
    useVoice: (id) => ipcRenderer.invoke('assistant:use-voice', id),
    transcribe: (bytes) => ipcRenderer.invoke('assistant:transcribe', bytes),
    warmEar: () => ipcRenderer.invoke('assistant:warm-ear'),
    identifySong: (wavs) => ipcRenderer.invoke('assistant:identify-song', wavs),
  },
  // Micrófonos móviles («Dyli Mic»): la sala con código y el audio de cada móvil.
  phonemic: {
    open: () => ipcRenderer.invoke('phonemic:open'),
    close: () => ipcRenderer.invoke('phonemic:close'),
    status: () => ipcRenderer.invoke('phonemic:status'),
    onPlayers: (fn) => {
      const listener = (_e, players) => fn(players);
      ipcRenderer.on('phonemic:players', listener);
      return () => ipcRenderer.removeListener('phonemic:players', listener);
    },
    onAudio: (fn) => {
      const listener = (_e, player, bytes) => fn(player, bytes);
      ipcRenderer.on('phonemic:audio', listener);
      return () => ipcRenderer.removeListener('phonemic:audio', listener);
    },
  },
  onGoto: (fn) => {
    const listener = (_e, tab) => fn(tab);
    ipcRenderer.on('app:goto', listener);
    return () => ipcRenderer.removeListener('app:goto', listener);
  },
  // Partituras
  scores: {
    list: () => ipcRenderer.invoke('scores:list'),
    tools: () => ipcRenderer.invoke('scores:tools'),
    read: (id) => ipcRenderer.invoke('scores:read', id),
    add: () => ipcRenderer.invoke('scores:add'),
    addXml: (data) => ipcRenderer.invoke('scores:add-xml', data),
    importDesktop: () => ipcRenderer.invoke('scores:import-desktop'),
    retry: (id) => ipcRenderer.invoke('scores:retry', id),
    remove: (id) => ipcRenderer.invoke('scores:delete', id),
    reveal: (id) => ipcRenderer.invoke('scores:reveal', id),
    openOriginal: (id) => ipcRenderer.invoke('scores:open-original', id),
    onChanged: (fn) => {
      const listener = (_e, meta) => fn(meta);
      ipcRenderer.on('scores:changed', listener);
      return () => ipcRenderer.removeListener('scores:changed', listener);
    },
  },
  // Descargar partituras, tablaturas y letras con acordes (downloads.cjs)
  downloads: {
    searchScores: (query, page) => ipcRenderer.invoke('dl:search-scores', query, page),
    getScore: (item) => ipcRenderer.invoke('dl:get-score', item),
    fetchUrl: (url) => ipcRenderer.invoke('dl:fetch-url', url),
    pickFile: () => ipcRenderer.invoke('dl:pick-file'),
    lyrics: (query) => ipcRenderer.invoke('dl:lyrics', query),
    openSearch: (site, query) => ipcRenderer.invoke('dl:open-search', site, query),
    openInbox: () => ipcRenderer.invoke('dl:open-inbox'),
    saveText: (name, text, ext) => ipcRenderer.invoke('dl:save-text', name, text, ext),
  },
  // Vídeos y audios
  media: {
    list: () => ipcRenderer.invoke('media:list'),
    addFile: () => ipcRenderer.invoke('media:add-file'),
    pickFiles: () => ipcRenderer.invoke('media:pick-files'),
    addFiles: (paths, plan) => ipcRenderer.invoke('media:add-files', paths, plan),
    addUrl: (url, plan) => ipcRenderer.invoke('media:add-url', url, plan),
    extendPlan: (id, plan) => ipcRenderer.invoke('media:extend-plan', id, plan),
    addRecording: (bytes, title) => ipcRenderer.invoke('media:add-recording', bytes, title),
    read: (id, stem) => ipcRenderer.invoke('media:read', id, stem),
    videoUrl: (id) => ipcRenderer.invoke('media:video-url', id),
    stemNotes: (id, stem, background) => ipcRenderer.invoke('media:stem-notes', id, stem, !!background),
    hqStatus: (id) => ipcRenderer.invoke('media:hq-status', id),
    hqNotes: (id) => ipcRenderer.invoke('media:hq-notes', id),
    hqReset: (id) => ipcRenderer.invoke('media:hq-reset', id),
    onHqChanged: (fn) => {
      const listener = (_e, st) => fn(st);
      ipcRenderer.on('media:hq-changed', listener);
      return () => ipcRenderer.removeListener('media:hq-changed', listener);
    },
    beats: (id) => ipcRenderer.invoke('media:beats', id),
    instruments: (id, background) => ipcRenderer.invoke('media:instruments', id, !!background),
    videoTab: (id) => ipcRenderer.invoke('media:video-tab', id),
    plays: (id) => ipcRenderer.invoke('media:plays', id),
    analysis: (id) => ipcRenderer.invoke('media:analysis', id),
    saveAnalysis: (id, data) => ipcRenderer.invoke('media:save-analysis', id, data),
    savedNotes: (id, name) => ipcRenderer.invoke('media:saved-notes', id, name),
    saveNotes: (id, name, data) => ipcRenderer.invoke('media:save-notes', id, name, data),
    lyrics: (id, options) => ipcRenderer.invoke('media:lyrics', id, options),
    saveLyrics: (id, lyrics) => ipcRenderer.invoke('media:lyrics-save', id, lyrics),
    officialLyrics: (id, options) => ipcRenderer.invoke('media:lyrics-official', id, options),
    onLyricsProgress: (cb) => {
      const listener = (_e, payload) => cb(payload);
      ipcRenderer.on('media:lyrics-progress', listener);
      return () => ipcRenderer.removeListener('media:lyrics-progress', listener);
    },
    exportDaw: (id, midi, name, pad, bpm) => ipcRenderer.invoke('media:export-daw', id, midi, name, pad, bpm),
    retry: (id) => ipcRenderer.invoke('media:retry', id),
    pauseState: () => ipcRenderer.invoke('media:pause-state'),
    setPaused: (paused) => ipcRenderer.invoke('media:set-paused', paused),
    onPaused: (fn) => {
      const listener = (_e, st) => fn(st);
      ipcRenderer.on('media:paused', listener);
      return () => ipcRenderer.removeListener('media:paused', listener);
    },
    remove: (id) => ipcRenderer.invoke('media:delete', id),
    reveal: (id) => ipcRenderer.invoke('media:reveal', id),
    onChanged: (fn) => {
      const listener = (_e, meta) => fn(meta);
      ipcRenderer.on('media:changed', listener);
      return () => ipcRenderer.removeListener('media:changed', listener);
    },
  },
});
