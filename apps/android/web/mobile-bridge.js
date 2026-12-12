// iMelody en Android: crea window.imelodyDesktop (el mismo puente que usa la app de escritorio) con lo que la
// tablet sabe hacer. Lo que solo existe en el PC (FL Studio, arrastrar MIDI…) responde con un aviso claro.
// Se carga antes que la app (MainActivity lo inserta en index.html).
(function () {
  var A = window.ImelodyAndroid;
  if (!A) return;
  window.imelodyMobile = true;
  document.documentElement.classList.add('imelody-mobile');
  // Sin el resaltado azul de Android al tocar (ni el contorno de foco que deja el dedo en botones y enlaces).
  var css = document.createElement('style');
  css.textContent =
    '*{-webkit-tap-highlight-color:transparent!important}' +
    'button:focus:not(:focus-visible),a:focus:not(:focus-visible),[role=button]:focus:not(:focus-visible),[tabindex]:focus:not(:focus-visible){outline:none!important}' +
    'button,[role=button],[role=tab],a,label,summary{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}' +
    // Dyli flota en otra capa: el desenfoque del cristal no alcanza a la app de debajo, así que sus tarjetas van opacas
    'html.dyli-window .dyli-bubble,html.dyli-window .dyli-song,html.dyli-window .mascot-bubble{background:#1c1917!important;backdrop-filter:none!important}';
  document.head ? document.head.appendChild(css) : document.addEventListener('DOMContentLoaded', function () { document.head.appendChild(css); });

  function toBase64(bytes) {
    var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    var s = '';
    for (var i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function mimeOf(name) {
    var ext = (name.split('.').pop() || '').toLowerCase();
    return (
      { mid: 'audio/midi', midi: 'audio/midi', wav: 'audio/wav', webm: 'audio/webm', ogg: 'audio/ogg', mp3: 'audio/mpeg', m4a: 'audio/mp4', txt: 'text/plain', py: 'text/x-python', json: 'application/json', musicxml: 'application/vnd.recordare.musicxml+xml', xml: 'application/xml', pdf: 'application/pdf' }[ext] ||
      'application/octet-stream'
    );
  }
  function save(bytes, name) {
    var path = A.saveFile(toBase64(bytes), name, mimeOf(name));
    if (!path) return { ok: false, message: 'No se pudo guardar ' + name + ' en la tablet.' };
    A.toast('Guardado en ' + path);
    return { ok: true, path: path, message: 'Guardado en ' + path };
  }
  // Android no da la lista de micrófonos (ni sus nombres) hasta tener permiso: la primera vez que la app pide la
  // lista, se pide antes el micrófono (sale el aviso de Android) y luego se devuelve la lista completa.
  var md = navigator.mediaDevices;
  if (md && md.enumerateDevices) {
    var realEnum = md.enumerateDevices.bind(md);
    var unlocked = false;
    md.enumerateDevices = function () {
      if (unlocked) return realEnum();
      return realEnum().then(function (list) {
        var hasLabels = list.some(function (d) { return d.kind === 'audioinput' && d.label; });
        if (hasLabels) { unlocked = true; return list; }
        return md.getUserMedia({ audio: true }).then(
          function (s) { s.getTracks().forEach(function (t) { t.stop(); }); unlocked = true; return realEnum(); },
          function () { return list; }
        );
      });
    };
  }

  /* ---- llamadas asíncronas a Android y eventos (como ipcRenderer.invoke / .on en el escritorio) ---- */
  var seq = 0, waiting = {}, listeners = {};
  window.__imelodyNative = {
    done: function (id, ok, value) {
      var w = waiting[id];
      if (!w) return;
      delete waiting[id];
      ok ? w.resolve(value) : w.reject(new Error(value || 'Error en Android'));
    },
    emit: function (event, args) {
      (listeners[event] || []).slice().forEach(function (fn) {
        try { fn.apply(null, args); } catch (e) { console.error(e); }
      });
    },
  };
  function call(method) {
    var args = Array.prototype.slice.call(arguments, 1);
    return new Promise(function (resolve, reject) {
      var id = 'c' + ++seq;
      waiting[id] = { resolve: resolve, reject: reject };
      A.call(id, method, JSON.stringify(args));
    });
  }
  function on(event, fn) {
    (listeners[event] = listeners[event] || []).push(fn);
    return function () {
      listeners[event] = (listeners[event] || []).filter(function (f) { return f !== fn; });
    };
  }
  function fromBase64(b64) {
    var s = atob(b64), u8 = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
    return u8;
  }

  var assistant = {
    status: function () { return call('assistant.status'); },
    setKeys: function (patch) { return call('assistant.setKeys', patch || {}); },
    chat: function (id, messages) { return call('assistant.chat', id, messages); },
    onDelta: function (fn) { return on('assistant:delta', fn); },
    speak: function (text) {
      return call('assistant.speak', String(text)).then(function (b64) { return b64 ? fromBase64(b64) : null; });
    },
    speakStream: function (id, text) { return call('assistant.speakStream', id, String(text)); },
    onAudio: function (fn) {
      var a = on('assistant:audio', function (id, b64) { fn(id, fromBase64(b64)); });
      var b = on('assistant:audio-end', function (id) { fn(id, null); });
      return function () { a(); b(); };
    },
    designVoice: function () {
      return call('assistant.designVoice').then(function (list) {
        return list.map(function (v) { return { id: v.id, audio: fromBase64(v.audio) }; });
      });
    },
    saveVoice: function (id) { return call('assistant.saveVoice', id); },
    myVoices: function () { return call('assistant.myVoices'); },
    useVoice: function (id) { return call('assistant.useVoice', id); },
    transcribe: function (bytes) { return call('assistant.transcribe', toBase64(bytes)); },
    warmEar: function () { return call('assistant.warmEar'); },
    // identifySong (Shazam) vive en el PC: llegará con la conexión al PC por wifi.
  };

  /* ---- «Vídeos y canciones» en la tablet ----
     La lista vive en localStorage (compartido con Dyli flotante). Aquí solo se guardan los enlaces y archivos; el
     análisis (separar instrumentos, acordes, letra…) todavía no existe en Android: para conectarlo, define antes de
     que cargue la app window.imelodyMediaBackend = { analyze(meta, update) } y llama a update({status, progress, …})
     según avance (por ejemplo, pidiéndoselo al PC por wifi). Los métodos que faltan responden «aún no». */
  var MEDIA_KEY = 'imelody.mobile.media';
  var mediaListeners = [];
  function mediaLoad() {
    try { return JSON.parse(localStorage.getItem(MEDIA_KEY) || '[]'); } catch (e) { return []; }
  }
  function mediaSave(list) {
    try { localStorage.setItem(MEDIA_KEY, JSON.stringify(list)); return true; } catch (e) { return false; /* sin espacio */ }
  }
  function mediaEmit(meta) {
    mediaListeners.slice().forEach(function (fn) { try { fn(meta); } catch (e) { console.error(e); } });
  }
  function mediaUpdate(id, patch) {
    var list = mediaLoad(), meta = null;
    list = list.map(function (m) { if (m.id !== id) return m; meta = Object.assign({}, m, patch); return meta; });
    mediaSave(list);
    if (meta) mediaEmit(meta);
    return meta;
  }
  function mediaAdd(meta) {
    var list = mediaLoad();
    list.unshift(meta);
    if (!mediaSave(list)) throw new Error('No queda espacio en la app para guardar «' + meta.title + '».');
    mediaEmit(meta);
    var backend = window.imelodyMediaBackend;
    if (backend && typeof backend.analyze === 'function') {
      try { backend.analyze(meta, function (patch) { mediaUpdate(meta.id, patch); }); } catch (e) { console.error(e); }
    }
    return meta;
  }
  function titleOf(url) {
    var yt = /(?:youtu\.be\/|[?&]v=|\/shorts\/)([\w-]{6,})/.exec(url);
    if (yt) return 'YouTube · ' + yt[1];
    try { var u = new URL(url); return u.hostname.replace(/^www\./, '') + u.pathname.replace(/\/$/, ''); } catch (e) { return url; }
  }
  // Los enlaces (YouTube…) necesitan descargar y separar la canción: eso lo hace iMelody para PC.
  var WAITING = 'Los enlaces se analizan en iMelody para PC. En el teléfono, elige el archivo de la canción (audio o vídeo).';
  /* El archivo elegido se guarda entero en IndexedDB y queda «listo» con una sola pista: la mezcla, como «Otros».
     Con eso la pestaña analiza en el propio teléfono acordes, tonalidad, tempo, compases y melodía (el mismo motor
     que en el PC, sin separar instrumentos: en el banco de canciones del PC acierta casi lo mismo). */
  var objectUrls = {};
  function blobOf(id) { return idb('readonly', function (s) { return s.get(id); }, 'media'); }
  function addBlob(meta, blob) {
    return idb('readwrite', function (s) { return s.put(blob, meta.id); }, 'media').then(
      function () { return mediaAdd(Object.assign(meta, { status: 'ready', progress: '', stems: ['other'], video: /^video\//.test(blob.type) ? 'video' : null })); },
      function (e) { throw new Error('No cabe en el almacenamiento de la app: ' + (e && e.message || e)); }
    ).catch(function (e) {
      // Sin ficha no queda el archivo huérfano ocupando sitio.
      idb('readwrite', function (s) { return s.delete(meta.id); }, 'media').catch(function () {});
      A.toast(e.message);
      return null;
    });
  }
  // Dyli flotante y la app son dos páginas: lo que añade una se ve en la otra.
  window.addEventListener('storage', function (e) {
    if (e.key !== MEDIA_KEY) return;
    var old = {};
    try { JSON.parse(e.oldValue || '[]').forEach(function (m) { old[m.id] = JSON.stringify(m); }); } catch (x) { /* nada */ }
    mediaLoad().forEach(function (m) { if (old[m.id] !== JSON.stringify(m)) mediaEmit(m); });
  });
  var media = {
    list: function () {
      // Enlaces guardados con versiones anteriores: en el teléfono nunca se van a analizar, así que no se quedan
      // «preparándose» para siempre; dicen qué hacer.
      var all = mediaLoad(), changed = false;
      all.forEach(function (m) { if (m.kind === 'url' && m.status === 'pending') { m.status = 'failed'; m.error = WAITING; m.progress = ''; changed = true; } });
      if (changed) mediaSave(all);
      return Promise.resolve(all.filter(function (m) { return !m.deleted; }));
    },
    // Un enlace necesita descargar la canción y separarla: en el teléfono no se puede (lo hace iMelody para PC).
    addUrl: function () { return Promise.reject(new Error(WAITING)); },
    addFile: function () {
      return new Promise(function (resolve) {
        var input = document.createElement('input');
        input.type = 'file';
        input.accept = 'audio/*,video/*';
        input.multiple = true;
        input.onchange = function () {
          Promise.all(Array.prototype.map.call(input.files || [], function (f, i) {
            return addBlob({ id: 'm' + Date.now().toString(36) + i, title: f.name.replace(/\.[^.]+$/, ''), source: f.name, kind: 'file', video: null, status: 'working', progress: 'Guardando…', stems: [], error: null, added: new Date().toISOString() }, f);
          })).then(function (l) { resolve(l.filter(Boolean)); }, function () { resolve([]); });
        };
        // Si se cierra el selector sin elegir nada, la promesa no se queda colgada.
        input.oncancel = function () { resolve([]); };
        input.click();
      });
    },
    addRecording: function (bytes, title) {
      var r = save(bytes, (title || 'Grabación').replace(/[\\/:*?"<>|]/g, '_') + '.webm');
      return addBlob({ id: 'm' + Date.now().toString(36), title: title || 'Grabación', source: r.path || '', kind: 'file', video: null, status: 'working', progress: 'Guardando…', stems: [], error: null, added: new Date().toISOString() }, new Blob([bytes], { type: 'audio/webm' }));
    },
    // Cualquier pista es la mezcla: en el teléfono no se separan instrumentos.
    read: function (id) {
      return blobOf(id).then(function (b) {
        if (!b) throw new Error('No está el archivo de esta canción en la tablet.');
        return b.arrayBuffer();
      }).then(function (ab) { return new Uint8Array(ab); });
    },
    videoUrl: function (id) {
      if (objectUrls[id]) return Promise.resolve(objectUrls[id]);
      return blobOf(id).then(function (b) {
        if (!b || !/^video\//.test(b.type)) return null;
        return (objectUrls[id] = URL.createObjectURL(b));
      });
    },
    analysis: function (id) { return idb('readonly', function (s) { return s.get(id); }, 'analysis').then(function (a) { return a || null; }); },
    saveAnalysis: function (id, data) {
      // Borrada mientras se analizaba: no se resucita su análisis.
      if (!mediaLoad().some(function (m) { return m.id === id && !m.deleted; })) return Promise.resolve(false);
      return idb('readwrite', function (s) { return s.put(data, id); }, 'analysis').then(function () { return true; }, function () { return false; }); },
    retry: function (id) {
      var old = mediaLoad().filter(function (x) { return x.id === id; })[0];
      if (old && old.kind === 'file') {
        // Un archivo guardado: se borra su análisis y la pestaña lo vuelve a hacer al abrirlo.
        return idb('readwrite', function (s) { return s.delete(id); }, 'analysis').then(function () {
          return blobOf(id).then(function (b) { mediaUpdate(id, b ? { status: 'ready', progress: '', stems: ['other'], error: null } : { status: 'failed', error: 'Falta el archivo: vuelve a añadirlo.' }); return !!b; });
        });
      }
      // Un enlace no se puede preparar en el teléfono: sigue con su aviso en vez de quedarse «pendiente».
      if (old && old.kind === 'url') { mediaUpdate(id, { status: 'failed', error: WAITING, progress: '' }); return Promise.resolve(false); }
      var m = mediaUpdate(id, { status: 'pending', progress: WAITING, error: null });
      var backend = window.imelodyMediaBackend;
      if (m && backend && typeof backend.analyze === 'function') backend.analyze(m, function (patch) { mediaUpdate(id, patch); });
      return Promise.resolve(!!m);
    },
    remove: function (id) {
      mediaSave(mediaLoad().filter(function (m) { return m.id !== id; }));
      mediaEmit({ id: id, deleted: true });
      if (objectUrls[id]) { URL.revokeObjectURL(objectUrls[id]); delete objectUrls[id]; }
      return Promise.all([
        idb('readwrite', function (s) { return s.delete(id); }, 'media'),
        idb('readwrite', function (s) { return s.delete(id); }, 'analysis'),
      ]).then(function () { return true; }, function () { return false; });
    },
    reveal: function () { return Promise.resolve(false); },
    onChanged: function (fn) {
      mediaListeners.push(fn);
      return function () { mediaListeners = mediaListeners.filter(function (f) { return f !== fn; }); };
    },
  };
  /* ---- «Leer partituras» en la tablet: biblioteca de MusicXML ----
     Los MusicXML (.musicxml, .xml y .mxl comprimido) se guardan en IndexedDB y se abren aquí mismo. Los PDF y las
     fotos necesitan el lector de partituras del PC (Audiveris): se apuntan como pendientes. */
  var SCORES_KEY = 'imelody.mobile.scores';
  var scoreListeners = [];
  function scoresLoad() { try { return JSON.parse(localStorage.getItem(SCORES_KEY) || '[]'); } catch (e) { return []; } }
  function scoresSave(l) { try { localStorage.setItem(SCORES_KEY, JSON.stringify(l)); } catch (e) { /* sin espacio */ } }
  function scoreEmit(m) { scoreListeners.slice().forEach(function (fn) { try { fn(m); } catch (e) { console.error(e); } }); }
  var dbp = null;
  function db() {
    return dbp || (dbp = new Promise(function (res, rej) {
      var r = indexedDB.open('imelody-mobile', 2);
      // scores: MusicXML · media: el audio o vídeo de cada canción · analysis: sus acordes, tempo y compases
      r.onupgradeneeded = function () {
        ['scores', 'media', 'analysis'].forEach(function (n) { if (!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n); });
      };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    }));
  }
  function idb(mode, fn, store) {
    store = store || 'scores';
    return db().then(function (d) {
      return new Promise(function (res, rej) {
        var t = d.transaction(store, mode), q = fn(t.objectStore(store));
        t.oncomplete = function () { res(q && q.result); };
        t.onerror = function () { rej(t.error); };
      });
    });
  }
  /** .mxl = zip: se busca el archivo que nombra META-INF/container.xml (o el primer .xml/.musicxml). */
  function unzipMxl(buf) {
    var v = new DataView(buf), files = {}, p = 0;
    while (p + 30 <= buf.byteLength && v.getUint32(p, true) === 0x04034b50) {
      var method = v.getUint16(p + 8, true), csize = v.getUint32(p + 18, true);
      var nlen = v.getUint16(p + 26, true), xlen = v.getUint16(p + 28, true);
      var name = new TextDecoder().decode(new Uint8Array(buf, p + 30, nlen));
      var start = p + 30 + nlen + xlen;
      files[name] = { method: method, data: new Uint8Array(buf, start, csize) };
      p = start + csize;
    }
    var read = function (f) {
      if (f.method === 0) return Promise.resolve(new TextDecoder().decode(f.data));
      var s = new Blob([f.data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Response(s).text();
    };
    var pick = function (name) { return files[name] ? read(files[name]) : Promise.reject(new Error('El .mxl no trae la partitura.')); };
    if (files['META-INF/container.xml']) {
      return read(files['META-INF/container.xml']).then(function (c) {
        var m = /full-path="([^"]+)"/.exec(c);
        return pick(m ? m[1] : '');
      });
    }
    var first = Object.keys(files).filter(function (n) { return /\.(musicxml|xml)$/i.test(n) && n.indexOf('META-INF') !== 0; })[0];
    return pick(first || '');
  }
  function scoreTitle(xml, fallback) {
    var m = /<work-title>([^<]+)<\/work-title>/.exec(xml) || /<movement-title>([^<]+)<\/movement-title>/.exec(xml);
    return (m ? m[1] : fallback).trim();
  }
  function scoreAdd(meta, xml) {
    var list = scoresLoad().filter(function (m) { return m.id !== meta.id; });
    list.unshift(meta);
    var put = xml ? idb('readwrite', function (s) { return s.put(xml, meta.id); }) : Promise.resolve();
    return put.then(function () { scoresSave(list); scoreEmit(meta); return meta; });
  }
  var scores = {
    list: function () { return Promise.resolve(scoresLoad().filter(function (m) { return !m.deleted; })); },
    tools: function () { return Promise.resolve({ audiveris: false, python: false, ffmpeg: false, ytdlp: false }); },
    read: function (id) {
      return idb('readonly', function (s) { return s.get(id); }).then(function (xml) {
        if (!xml) throw new Error('Esta partitura todavía no se ha leído.');
        return [xml];
      });
    },
    add: function () {
      return new Promise(function (resolve) {
        var input = document.createElement('input');
        input.type = 'file';
        // PDF y fotos necesitan el lector de partituras (Audiveris) de iMelody para PC: aquí solo MusicXML.
        input.accept = '.musicxml,.xml,.mxl,application/vnd.recordare.musicxml+xml,application/vnd.recordare.musicxml,application/xml,text/xml';
        input.oncancel = function () { resolve(scoresLoad()); };
        input.multiple = true;
        input.onchange = function () {
          var files = Array.prototype.slice.call(input.files || []);
          Promise.all(files.map(function (f, i) {
            var id = 's' + Date.now().toString(36) + i, base = f.name.replace(/\.[^.]+$/, ''), now = new Date().toISOString();
            var meta = { id: id, title: base, source: f.name, kind: 'musicxml', status: 'ready', progress: '', pages: 1, failedPages: [], error: null, added: now };
            if (/\.mxl$/i.test(f.name)) {
              return f.arrayBuffer().then(unzipMxl).then(function (xml) { meta.title = scoreTitle(xml, base); return scoreAdd(meta, xml); },
                function (e) { meta.status = 'failed'; meta.error = e.message; return scoreAdd(meta, null); });
            }
            if (/\.(musicxml|xml)$/i.test(f.name)) {
              return f.text().then(function (xml) {
                if (!/<score-(partwise|timewise)/.test(xml)) { meta.status = 'failed'; meta.error = 'No es una partitura MusicXML.'; return scoreAdd(meta, null); }
                meta.title = scoreTitle(xml, base);
                return scoreAdd(meta, xml);
              });
            }
            // PDF o foto: los lee iMelody para PC (aquí no hay lector de partituras).
            meta.kind = /\.pdf$/i.test(f.name) ? 'pdf' : 'image';
            meta.status = 'failed';
            meta.error = 'Los PDF y las fotos de partituras se leen con iMelody para PC. Aquí abre MusicXML (.musicxml, .xml o .mxl).';
            return scoreAdd(meta, null);
          })).then(function () { resolve(scoresLoad()); }, function (e) { A.toast('No se pudo guardar la partitura: ' + (e && e.message || e)); resolve(scoresLoad()); });
        };
        input.click();
      });
    },
    addXml: function (data) {
      var old = scoresLoad().filter(function (m) { return m.key === data.key; })[0];
      var meta = { id: old ? old.id : 's' + Date.now().toString(36), key: data.key, title: data.title, source: data.source, kind: 'musicxml', status: 'ready', progress: '', pages: 1, failedPages: [], error: null, added: old ? old.added : new Date().toISOString() };
      return scoreAdd(meta, data.xml);
    },
    importDesktop: function () { return Promise.resolve({ folders: [], count: 0 }); },
    retry: function () { return Promise.resolve(false); },
    remove: function (id) {
      scoresSave(scoresLoad().filter(function (m) { return m.id !== id; }));
      return idb('readwrite', function (s) { return s.delete(id); }).then(function () { scoreEmit({ id: id, deleted: true }); return true; });
    },
    reveal: function () { return Promise.resolve(false); },
    openOriginal: function () { return Promise.resolve(false); },
    onChanged: function (fn) {
      scoreListeners.push(fn);
      return function () { scoreListeners = scoreListeners.filter(function (f) { return f !== fn; }); };
    },
  };
  window.addEventListener('storage', function (e) {
    if (e.key === SCORES_KEY) scoresLoad().forEach(scoreEmit);
  });

  // Compartir un enlace con iMelody desde YouTube, el navegador… (MainActivity lo recibe y lo manda aquí).
  on('share:url', function (url) {
    media.addUrl(url).then(function () { A.toast('Añadido a «Vídeos y canciones»'); }, function (e) { A.toast(e.message); });
  });

  /* ---- Web MIDI con el MIDI de Android (MidiBridge.java): teclados por USB o Bluetooth ----
     Solo en la ventana de la app (Dyli flotante no toca MIDI). Imita lo que usa @imelody/audio (midi-input.ts):
     access.inputs.forEach, access.onstatechange, input.addEventListener('midimessage'), input.open(). */
  // Se sustituye aunque el WebView traiga el suyo: el de Android System WebView no siempre ve los teclados USB.
  if (!(typeof A.isOverlay === 'function' && A.isOverlay())) {
    var midiInputs = new Map(), midiAccess = null;
    var MidiInput = function (p) {
      this.id = p.id; this.name = p.name; this.manufacturer = p.manufacturer; this.type = 'input';
      this.state = 'connected'; this.connection = 'open'; this.onmidimessage = null; this._fns = [];
    };
    MidiInput.prototype.addEventListener = function (t, fn) { if (t === 'midimessage') this._fns.push(fn); };
    MidiInput.prototype.removeEventListener = function (t, fn) { this._fns = this._fns.filter(function (f) { return f !== fn; }); };
    MidiInput.prototype.open = function () { return Promise.resolve(this); };
    MidiInput.prototype.close = function () { return Promise.resolve(this); };
    MidiInput.prototype._deliver = function (bytes) {
      var e = { data: new Uint8Array(bytes), timeStamp: performance.now(), target: this, currentTarget: this };
      if (this.onmidimessage) this.onmidimessage(e);
      this._fns.forEach(function (fn) { fn(e); });
    };
    var syncPorts = function (list) {
      var seen = {}, changes = [];
      list.forEach(function (p) {
        seen[p.id] = true;
        if (!midiInputs.has(p.id)) { var inp = new MidiInput(p); midiInputs.set(p.id, inp); changes.push(inp); }
      });
      midiInputs.forEach(function (inp, id) {
        if (!seen[id]) { inp.state = 'disconnected'; inp.connection = 'closed'; midiInputs.delete(id); changes.push(inp); }
      });
      if (midiAccess) changes.forEach(function (port) {
        var ev = { port: port };
        if (midiAccess.onstatechange) midiAccess.onstatechange(ev);
        midiAccess._fns.forEach(function (fn) { fn(ev); });
      });
    };
    on('midi:ports', syncPorts);
    on('midi:message', function (id, bytes) { var inp = midiInputs.get(id); if (inp) inp._deliver(bytes); });
    var requestMIDIAccess = function () {
      return call('midi.start').then(function (list) {
        if (!midiAccess) {
          midiAccess = {
            inputs: midiInputs, outputs: new Map(), sysexEnabled: false, onstatechange: null, _fns: [],
            addEventListener: function (t, fn) { if (t === 'statechange') this._fns.push(fn); },
            removeEventListener: function (t, fn) { this._fns = this._fns.filter(function (f) { return f !== fn; }); },
          };
        }
        syncPorts(list);
        return midiAccess;
      });
    };
    Object.defineProperty(navigator, 'requestMIDIAccess', { value: requestMIDIAccess, configurable: true, writable: true });
  }

  var buddy = {
    toggle: function () { return call('buddy.toggle'); },
    isOpen: function () { return call('buddy.isOpen'); },
    close: function () { A.buddyClose(); },
    openApp: function (tab) { A.buddyOpenApp(tab || ''); },
    interactive: function () {}, // en la tablet decide Android al tocar (ver MainActivity.Stage)
    move: function () { A.buddyMove(); },
    // Dyli lo mira cada 2 s con «¿Qué suena?» abierto; en la burbuja, leerlo le quita el foco un instante a la otra
    // app, así que como mucho una vez cada 6 s.
    clipboardUrl: (function () {
      var at = 0, lastUrl = null;
      return function () {
        if (Date.now() - at < 6000) return Promise.resolve(lastUrl);
        at = Date.now();
        return call('buddy.clipboardUrl').then(function (u) { lastUrl = u; return u; });
      };
    })(),
    onHotkey: function () { return function () {}; }, // sin atajos globales en la tablet
  };

  // Dyli en la burbuja sobre otras apps (BuddyService): la ventana solo ocupa lo que Dyli enseña. Aquí se mide la
  // unión de sus [data-hit] (Dyli, su menú, sus tarjetas) y se avisa cuando cambia; y se pide el teclado al escribir.
  if (typeof A.isOverlay === 'function' && A.isOverlay()) {
    var last = '';
    var measure = function () {
      var els = document.querySelectorAll('[data-hit]'), l = 1e9, t = 1e9, r = -1e9, b = -1e9;
      for (var i = 0; i < els.length; i++) {
        var q = els[i].getBoundingClientRect();
        if (q.width < 1 || q.height < 1) continue;
        l = Math.min(l, q.left); t = Math.min(t, q.top); r = Math.max(r, q.right); b = Math.max(b, q.bottom);
      }
      if (r < l) return;
      var pad = 10, key = [l - pad, t - pad, r + pad, b + pad].map(Math.round).join(',');
      if (key === last) return;
      last = key;
      var v = key.split(',').map(Number);
      A.setHitRect(v[0], v[1], v[2], v[3]);
    };
    setInterval(measure, 120);
    document.addEventListener('focusin', function (e) {
      if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) A.setFocusable(true);
    });
    document.addEventListener('focusout', function () { setTimeout(function () {
      var a = document.activeElement;
      if (!a || !/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) A.setFocusable(false);
    }, 50); });
  }

  var ONLY_PC = 'FL Studio solo está en el PC. El archivo se guardó en Descargas/iMelody de la tablet.';

  window.imelodyDesktop = {
    flStudioStatus: function () {
      return Promise.resolve({ installed: false, running: false, path: null });
    },
    openInFlStudio: function (bytes, name) {
      var r = save(bytes, name);
      return Promise.resolve(r.ok ? { ok: true, mode: 'saved', path: r.path, message: ONLY_PC } : r);
    },
    saveMidi: function (bytes, name) {
      return Promise.resolve(save(bytes, name));
    },
    startDragMidi: function () {},
    updateFlScript: function () {
      return Promise.resolve({ ok: false, message: 'El script de FL Studio se instala desde el PC.' });
    },
    openSoundSettings: function () {
      A.openSoundSettings();
      return Promise.resolve();
    },
    saveRecording: function (bytes, name) {
      return Promise.resolve(save(bytes, name));
    },
    assistant: assistant,
    buddy: buddy,
    media: media,
    scores: scores,
    onGoto: function (fn) { return on('app:goto', fn); },
  };
})();
