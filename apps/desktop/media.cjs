// Vídeos y audios: Documentos\iMelody\Videos\<título>\
//   meta.json          título, origen, estado y pistas
//   video.mp4          el vídeo (si viene de un enlace) para verlo en la app
//   mix.mp3            la mezcla completa
//   <pista>.mp3        voz, batería, bajo, guitarra, piano y resto, separados con Demucs
const { app, dialog, ipcMain, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const T = require('./tools.cjs');
const OL = require('./lyricsOnline.cjs');

const MEDIA_EXTENSIONS = ['.mp4', '.mkv', '.webm', '.mov', '.avi', '.m4v', '.mp3', '.wav', '.flac', '.m4a', '.ogg', '.aac', '.opus'];
const VIDEO_EXTENSIONS = ['.mp4', '.webm', '.mov', '.m4v', '.mkv'];
const STEMS = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'];
const STEM_NAME = { vocals: 'voz', bass: 'bajo', guitar: 'guitarras', piano: 'piano', other: 'otros instrumentos', violin: 'violín', ukulele: 'ukelele' };
const mediaDir = () => T.documentsDir('Videos');

/* ---------------- Qué se analiza de cada vídeo (meta.plan) ---------------- */
// 15-nov: al añadir un vídeo se elige qué analizar (acordes, letra, karaoke, partituras de cada instrumento, TAB del
// vídeo) para no esperar por lo que no se va a usar. Sin plan (vídeos de antes, los que añade Dyli) se hace todo.
// La misma lógica está en apps/studio/src/analysisPlan.ts: si cambia aquí, cambiar allí.
const PART_IDS = ['guitar', 'bass', 'piano', 'drums', 'ukulele', 'violin', 'vocals', 'other'];
const FULL_PLAN = { chords: true, lyrics: true, karaoke: true, parts: PART_IDS, videoTab: true };
/** El plan que llega de la app, limpio y con lo que arrastra cada opción; null si no se eligió nada. */
function sanitizePlan(p) {
  if (!p || typeof p !== 'object') return null;
  const parts = PART_IDS.filter((id) => Array.isArray(p.parts) && p.parts.includes(id));
  const karaoke = !!p.karaoke;
  const lyrics = !!p.lyrics || karaoke;
  const videoTab = !!p.videoTab;
  const chords = !!p.chords || lyrics || parts.length > 0 || videoTab;
  return chords ? { chords, lyrics, karaoke, parts, videoTab } : null;
}
const planOf = (meta) => meta?.plan ?? FULL_PLAN;
const needsNotes = (plan, stem) => (stem === 'vocals' ? plan.karaoke || plan.parts.includes('vocals') : plan.parts.includes(stem));
const needsLyrics = (plan) => plan.lyrics || plan.karaoke;
const needsInstruments = (plan) => plan.parts.length > 0 || plan.videoTab;
function mergePlans(a, b) {
  return sanitizePlan({
    chords: a.chords || b.chords,
    lyrics: a.lyrics || b.lyrics,
    karaoke: a.karaoke || b.karaoke,
    parts: [...new Set([...a.parts, ...b.parts])],
    videoTab: a.videoTab || b.videoTab,
  });
}
/** Un plan pedido por la app: si llega, tiene que elegir algo. Sin plan (Dyli, la tablet) es «todo». */
function requestedPlan(p) {
  if (p === undefined || p === null) return null;
  const plan = sanitizePlan(p);
  if (!plan) throw new Error('Elige qué quieres analizar.');
  return plan;
}

/* ---------------- Descargas: yt-dlp propio y al día ---------------- */

/** YouTube cambia a menudo: un yt-dlp con meses deja de poder descargar (error 403). */
const YTDLP_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
const ytdlpStamp = () => path.join(T.TOOLS_DIR, 'yt-dlp-updated.txt');

/** Node.js resuelve los retos de JavaScript de YouTube que exigen las versiones actuales de yt-dlp. */
function nodeRuntime() {
  const candidates = [T.findOnPath('node.exe'), path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe')];
  return candidates.find((c) => c && fs.existsSync(c)) || null;
}

/** Actualiza el yt-dlp de iMelody (en su Python) si hace días que no se actualiza o si se pide. */
async function updateYtdlp(force = false) {
  try {
    const last = Number(fs.readFileSync(ytdlpStamp(), 'utf8')) || 0;
    if (!force && Date.now() - last < YTDLP_MAX_AGE_MS) return;
  } catch {
    /* nunca actualizado */
  }
  await T.runTool(T.PYTHON, ['-m', 'pip', 'install', '-U', '--quiet', 'yt-dlp[default]'], { timeoutMs: 5 * 60 * 1000 });
  fs.writeFileSync(ytdlpStamp(), String(Date.now()));
}

/** Lanza yt-dlp (el de iMelody si está; si no, el del sistema) con el motor de JavaScript. */
function ytdlp(args, options) {
  const node = nodeRuntime();
  const extra = ['--no-update', ...(node ? ['--js-runtimes', `node:${node}`] : [])];
  if (fs.existsSync(T.PYTHON)) return T.runTool(T.PYTHON, ['-m', 'yt_dlp', ...extra, ...args], options);
  const system = T.findOnPath('yt-dlp.exe');
  if (!system) throw new Error('Falta yt-dlp para descargar enlaces.');
  return T.runTool(system, [...extra, ...args], options);
}

/** Los errores de yt-dlp, en algo que se entienda. */
function friendlyDownloadError(message) {
  const m = String(message);
  if (/HTTP Error 403|Forbidden/i.test(m)) return 'YouTube bloqueó la descarga (error 403). Ya se actualizó el descargador: pulsa Reintentar.';
  if (/Sign in to confirm|not a bot/i.test(m)) return 'YouTube pide iniciar sesión para este vídeo. Prueba otro enlace o descárgalo y usa «Archivo de mi PC».';
  if (/Private video|unavailable|removed/i.test(m)) return 'El vídeo es privado o ya no está disponible.';
  if (/age|inappropriate/i.test(m)) return 'El vídeo tiene restricción de edad y no se puede descargar sin sesión.';
  if (/getaddrinfo|Unable to download webpage|timed out|Connection/i.test(m)) return 'No hay conexión con el sitio del vídeo. Revisa internet y pulsa Reintentar.';
  const error = /ERROR:\s*(.+)$/m.exec(m);
  return error ? `No se pudo descargar: ${error[1].trim()}` : `No se pudo descargar: ${m.slice(-200)}`;
}

const entryDir = (id) => {
  const dir = path.resolve(mediaDir(), String(id));
  if (!dir.startsWith(mediaDir() + path.sep)) throw new Error('Vídeo no válido.');
  return dir;
};

function listEntries() {
  const root = mediaDir();
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(root, d.name, 'meta.json')))
    .map((d) => T.readJson(path.join(root, d.name, 'meta.json'), null))
    .filter(Boolean)
    .sort((a, b) => String(b.added).localeCompare(String(a.added)));
}

function saveMeta(meta) {
  T.writeJson(path.join(entryDir(meta.id), 'meta.json'), meta);
  T.broadcast('media:changed', meta);
}

function create(title, source, kind, plan = null) {
  const dir = T.uniqueDir(mediaDir(), title);
  const meta = {
    id: path.basename(dir),
    title,
    source,
    kind,
    video: null,
    status: 'pending',
    progress: 'En cola…',
    stems: [],
    error: null,
    added: new Date().toISOString(),
    ...(plan ? { plan } : {}),
  };
  saveMeta(meta);
  enqueue(meta.id);
  return meta;
}

/* ---------------- Cola: uno cada vez (la gráfica no da para dos) ---------------- */

const queue = [];
let working = false;

/* ---------------- Pausa del procesado (para que el karaoke vaya fluido) ---------------- */
// El botón «Pausar procesado» congela las herramientas de la canción que va a medias (sigue donde estaba
// al reanudar) y no deja empezar las que esperan. Lo que pidas al abrir una canción no se pausa.
// Se recuerda al cerrar la app.
const BG = { group: 'songs' };
const pauseFile = () => path.join(app.getPath('userData'), 'media-paused.json');
let resumeWaiters = [];
const isPaused = () => T.isGroupPaused('songs');
const waitResume = () => (isPaused() ? new Promise((r) => resumeWaiters.push(r)) : Promise.resolve());
const pauseState = () => ({ paused: isPaused(), pending: queue.length + (working ? 1 : 0) });
async function setPaused(paused) {
  if (paused) await T.pauseGroup('songs');
  else {
    await T.resumeGroup('songs');
    for (const r of resumeWaiters.splice(0)) r();
  }
  T.writeJson(pauseFile(), { paused: !!paused });
  T.broadcast('media:paused', pauseState());
  return pauseState();
}
function enqueue(id) {
  if (!queue.includes(id)) queue.push(id);
  void pump();
}
async function pump() {
  if (working) return;
  working = true;
  while (queue.length) {
    // En pausa no se empieza la siguiente canción (la que va a medias se congela en tools.cjs).
    await waitResume();
    const id = queue.shift();
    try {
      await processEntry(id);
    } catch (e) {
      const meta = T.readJson(path.join(entryDir(id), 'meta.json'), null);
      if (meta) saveMeta({ ...meta, status: 'failed', error: e.message, progress: '' });
    }
  }
  working = false;
}

async function processEntry(id) {
  const dir = entryDir(id);
  let meta = T.readJson(path.join(dir, 'meta.json'), null);
  if (!meta) return;
  const tools = T.toolsStatus();
  const ffmpeg = T.findOnPath('ffmpeg.exe');
  if (!ffmpeg) throw new Error('Falta ffmpeg.');
  const update = (patch) => {
    meta = { ...meta, ...patch };
    saveMeta(meta);
  };
  /* Avance total (14-nov: «un porcentaje de avance… para que esté todo preparado»). El procesado de aquí llega al
     85 %; el 15 % restante es la preparación que hace la app al abrir la canción (acordes, partituras, letra:
     VideoPanel). La descarga es el primer 15 % (si es un enlace); `f` va de 0 a 1 en el resto. */
  const D = meta.kind === 'url' ? 15 : 0;
  const pct = (f) => Math.round(Math.min(85, D + (85 - D) * Math.max(0, Math.min(1, f))));
  const plan = planOf(meta);
  /** Lo eligió el usuario: el violín y el ukelele se sacan aunque el reconocedor no los oiga. */
  const explicit = !!meta.plan;
  // Ya separado (se añaden cosas a un vídeo que ya estaba, o se reintenta): no se descarga ni se separa otra vez.
  const separated = Array.isArray(meta.stems) && meta.stems.length > 0 && fs.existsSync(path.join(dir, 'mix.mp3')) && meta.stems.every((s) => fs.existsSync(path.join(dir, `${s}.mp3`)));
  /** Añadir análisis a un vídeo listo: sigue abierto y usable; solo cambia el texto de lo que se hace. */
  const extending = separated && meta.status === 'ready';
  const step = (progress, f) => update(extending ? { progress, extending: true } : { status: 'working', progress, percent: pct(f) });
  let stems = separated ? meta.stems : [];

  // 1. Origen: descargar del enlace o usar tu archivo.
  let input = meta.source;
  if (separated) {
    /* ya está todo en la carpeta */
  } else if (meta.kind === 'url') {
    update({ status: 'working', progress: 'Preparando la descarga…', error: null, percent: 0 });
    try {
      await updateYtdlp();
    } catch {
      /* sin conexión con PyPI: se intenta con el que hay */
    }
    for (const f of fs.readdirSync(dir)) if (f.startsWith('video.')) fs.rmSync(path.join(dir, f), { force: true });
    const download = () =>
      ytdlp(
        ['--no-playlist', '-f', 'bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[height<=720][ext=mp4]/b', '--merge-output-format', 'mp4', '--ffmpeg-location', path.dirname(ffmpeg), '-o', path.join(dir, 'video.%(ext)s'), meta.source],
        {
          ...BG,
          timeoutMs: 30 * 60 * 1000,
          onLine: (l) => {
            const m = /\[download\]\s+([\d.]+)%/.exec(l);
            if (m) update({ progress: `Descargando… ${Math.round(Number(m[1]))} %`, percent: Math.round((Number(m[1]) / 100) * D) });
          },
        },
      );
    try {
      await download();
    } catch (first) {
      // YouTube cambió algo: se actualiza el descargador y se prueba otra vez.
      if (!/403|Forbidden|Sign in|nsig|signature|player/i.test(String(first.message))) throw new Error(friendlyDownloadError(first.message));
      update({ progress: 'Actualizando el descargador y reintentando…' });
      try {
        await updateYtdlp(true);
        await download();
      } catch (second) {
        throw new Error(friendlyDownloadError(second.message));
      }
    }
    const file = fs.readdirSync(dir).find((f) => f.startsWith('video.'));
    if (!file) throw new Error('No se pudo descargar el vídeo.');
    input = path.join(dir, file);
    update({ video: input });
  } else if (VIDEO_EXTENSIONS.includes(path.extname(input).toLowerCase())) {
    update({ video: input });
  }

  if (!separated) {
  // 2. Audio de la mezcla.
  update({ status: 'working', progress: 'Extrayendo el audio…', percent: pct(0) });
  const wav = path.join(dir, 'mix.wav');
  await T.runTool(ffmpeg, ['-y', '-i', input, '-vn', '-ac', '2', '-ar', '44100', wav], { ...BG, timeoutMs: 20 * 60 * 1000 });
  await T.runTool(ffmpeg, ['-y', '-i', wav, '-codec:a', 'libmp3lame', '-b:a', '192k', path.join(dir, 'mix.mp3')], BG);

  // 3. Separar instrumentos (gráfica NVIDIA si está; si no, procesador).
  if (!tools.python) throw new Error('Falta el separador de instrumentos.');
  const sepDir = path.join(dir, 'sep');
  const separate = (device) =>
    T.runTool(T.PYTHON, ['-m', 'demucs', '-n', 'htdemucs_6s', '--device', device, '-o', sepDir, wav], {
      ...BG,
      timeoutMs: 60 * 60 * 1000,
      onLine: (l) => {
        const m = /(\d+)%\|/.exec(l);
        if (m) update({ progress: `Separando instrumentos… ${m[1]} %`, percent: pct(0.04 + 0.46 * (Number(m[1]) / 100)) });
      },
    });
  update({ progress: 'Separando instrumentos…', percent: pct(0.04) });
  try {
    await separate('cuda');
  } catch {
    update({ progress: 'Separando instrumentos con el procesador (más lento)…' });
    await separate('cpu');
  }
  const stemDir = path.join(sepDir, 'htdemucs_6s', 'mix');
  for (const [k, s] of STEMS.entries()) {
    const src = path.join(stemDir, `${s}.wav`);
    if (!fs.existsSync(src)) continue;
    update({ progress: `Preparando pistas… (${s})`, percent: pct(0.5 + (0.03 * k) / STEMS.length) });
    await T.runTool(ffmpeg, ['-y', '-i', src, '-codec:a', 'libmp3lame', '-b:a', '192k', path.join(dir, `${s}.mp3`)], BG);
    stems.push(s);
  }
  fs.rmSync(sepDir, { recursive: true, force: true });
  fs.rmSync(wav, { force: true });
  }
  // Solo lo elegido: las notas de cada instrumento pedido (la guitarra, separada en solista y acompañamiento).
  const noteStems = NOTE_STEMS.filter((x) => stems.includes(x) && needsNotes(plan, x));
  for (const [k, s] of noteStems.entries()) {
    step(`Transcribiendo nota a nota… (${STEM_NAME[s] ?? s})`, 0.53 + (0.27 * k) / Math.max(1, noteStems.length));
    await stemNotesJob(id, s, true).catch(() => null);
  }
  if (needsInstruments(plan)) {
    step('Reconociendo los instrumentos de la canción…', 0.8);
    const inst = await instrumentsJob(id, true).catch(() => null);
    const heard = (iid) => !!inst?.instruments?.some((i) => i.id === iid);
    if (plan.parts.includes('violin') && (explicit || heard('violin'))) {
      step('Sacando la partitura del violín…', 0.86);
      await stemNotesJob(id, 'violin', true).catch(() => null);
    }
    if (plan.parts.includes('ukulele') && (explicit || heard('ukelele'))) {
      step('Transcribiendo el ukelele…', 0.88);
      await stemNotesJob(id, 'ukulele', true).catch(() => null);
    }
  }
  if (plan.videoTab) {
    step('Buscando una tablatura en la imagen del vídeo…', 0.9);
    await videoTabJob(id, true).catch(() => null);
  }
  update(extending ? { progress: '', extending: false } : { status: 'ready', progress: '', stems, percent: 85 });
  // La letra, sola (la canción ya se puede abrir mientras se saca).
  if (needsLyrics(plan) && stems.includes('vocals')) await lyricsJob(id, { background: true }).catch(() => {});
}

/* ---------------- Notas de cada pista (Basic Pitch) ---------------- */
// Guitarra, bajo, piano y voz se transcriben nota a nota con Basic Pitch (red neuronal) y se guardan
// junto a las pistas (<pista>-notes.json). Se hace sola al terminar de separar; si se abre una canción
// sin ellas, se piden al abrirla. La guitarra además se separa por el estéreo en solista y
// acompañamiento cuando están en sitios distintos de la mezcla (guitar_layers.py): cada capa se
// transcribe aparte, que acierta mucho más que repartir después las notas de una sola pista.
const noteJobs = new Map();

/* ---------------- Bajo y guitarra en alta calidad (MuScriptor, opcional y lento) ---------------- */
// En BabySlakh (20 canciones) MuScriptor large sobre la mezcla acierta más que Demucs + Basic Pitch:
// bajo F1 0,62 frente a 0,47; guitarra 0,31 frente a 0,22. Pero tarda de 12 a 48 min por canción en la
// gráfica del usuario, así que es un botón aparte. Deja <pista>-notes-hq.json y stemNotesJob los prefiere.
const MS_PY = path.join(T.TOOLS_DIR, 'muscriptor', 'Scripts', 'python.exe');
const HQ_STEMS = { bass: ['acoustic_bass', 'electric_bass', 'contrabass'], guitar: ['acoustic_guitar', 'clean_electric_guitar', 'distorted_electric_guitar'] };
const hqJobs = new Map(); // id -> { started }
function hqStatus(id) {
  const dir = entryDir(id);
  const doneAll = Object.keys(HQ_STEMS).every((st) => fs.existsSync(path.join(dir, `${st}-notes-hq.json`)));
  const job = hqJobs.get(id);
  return { available: fs.existsSync(MS_PY), state: job ? 'working' : doneAll ? 'done' : 'none', started: job?.started ?? null };
}
function hqJob(id) {
  const dir = entryDir(id);
  const src = path.join(dir, 'mix.mp3');
  if (!fs.existsSync(MS_PY)) throw new Error('MuScriptor no está instalado.');
  if (!fs.existsSync(src)) throw new Error('Este vídeo aún no está preparado.');
  if (hqJobs.has(id)) return hqStatus(id);
  const out = path.join(dir, 'ms-notes.json');
  hqJobs.set(id, { started: Date.now() });
  T.broadcast('media:hq-changed', { id, ...hqStatus(id) });
  const instruments = Object.values(HQ_STEMS).flat().join(',');
  T.runTool(MS_PY, [T.toolScript('ms_notes.py'), src, out, 'large', instruments], { timeoutMs: 3 * 60 * 60 * 1000 })
    .then(() => {
      const data = T.readJson(out, null);
      if (!data?.groups) throw new Error('MuScriptor no devolvió notas.');
      for (const st of Object.keys(HQ_STEMS)) {
        const notes = (data.groups[st] || []).map((n) => [n[0], n[1], n[2], n[3] ?? 0.8]);
        T.writeJson(path.join(dir, `${st}-notes-hq.json`), { model: data.model || 'muscriptor-large', instrument: st, version: 'hq', notes });
      }
    })
    .catch((err) => console.error('MuScriptor:', err))
    .finally(() => {
      hqJobs.delete(id);
      T.broadcast('media:hq-changed', { id, ...hqStatus(id) });
    });
  return hqStatus(id);
}
const NOTE_STEMS = ['guitar', 'bass', 'piano', 'vocals', 'other', 'violin', 'ukulele'];
/** Notas que no salen de su propia pista: el violín se saca de «otros» siguiendo su altura (violin_notes.py). */
// El piano se saca de la mezcla con su modelo propio (piano_notes.py): la pista «piano» de Demucs pierde
// las notas que el separador manda a otras pistas (banco: F1 0,54 antes, 0,93 ahora).
// La voz con CREPE (vocal_melody.py): barras del karaoke más fieles a lo que se canta que Basic Pitch.
const NOTE_SOURCE = { ukulele: { stem: 'mix', script: 'stem_notes.py' }, violin: { stem: 'other', script: 'violin_notes.py' }, piano: { stem: 'mix', script: 'piano_notes.py' }, vocals: { stem: 'vocals', script: 'vocal_melody.py' } };
/**
 * Versión del análisis de cada pista: si cambia, las canciones viejas se rehacen solas. «silent-1»: una
 * pista casi vacía ya no se transcribe (Basic Pitch inventaba cientos de notas con el ruido del separador).
 */
const NOTES_VERSION = { ukulele: 'uke-1', guitar: 'kong-3', bass: 'silent-1', vocals: 'crepe-1', other: 'silent-1', piano: 'bytedance-2', violin: 'kong-violin-1' };

function stemNotesJob(id, stem, background = false) {
  if (!NOTE_STEMS.includes(stem)) return Promise.reject(new Error('Pista no válida.'));
  const dir = entryDir(id);
  // La versión en alta calidad (MuScriptor), si la pediste, manda sobre la rápida.
  const hq = T.readJson(path.join(dir, `${stem}-notes-hq.json`), null);
  if (hq?.notes?.length) return Promise.resolve(hq);
  const cache = path.join(dir, `${stem}-notes.json`);
  const cached = T.readJson(cache, null);
  if (cached?.notes && (cached.version ?? null) === (NOTES_VERSION[stem] ?? null)) return Promise.resolve(cached);
  const source = NOTE_SOURCE[stem] ?? { stem, script: 'stem_notes.py' };
  const src = path.join(dir, `${source.stem}.mp3`);
  if (!fs.existsSync(src) || !fs.existsSync(T.PYTHON)) return Promise.resolve(cached?.notes ? cached : null);
  // El piano solo si el vídeo tiene pista de piano (si Demucs no oyó piano, no se busca en la mezcla).
  if (stem === 'piano' && !fs.existsSync(path.join(dir, 'piano.mp3'))) return Promise.resolve(cached?.notes ? cached : null);
  const key = `${id}|${stem}`;
  if (!noteJobs.has(key)) {
    noteJobs.set(
      key,
      (source.script === 'vocal_melody.py' ? ensureCrepe() : Promise.resolve(true))
        .then((ok) =>
          ok
            ? T.runTool(T.PYTHON, [T.toolScript(source.script), src, cache, ...(source.script === 'stem_notes.py' ? [stem] : [])], { ...(background ? BG : {}), timeoutMs: 20 * 60 * 1000 })
            : // Sin CREPE: la voz como antes (Basic Pitch).
              T.runTool(T.PYTHON, [T.toolScript('stem_notes.py'), src, cache, stem], { ...(background ? BG : {}), timeoutMs: 20 * 60 * 1000 }),
        )
        .then(() => T.readJson(cache, null))
        .catch((err) => {
          console.error('Basic Pitch:', err);
          return cached?.notes ? cached : null;
        })
        .finally(() => noteJobs.delete(key)),
    );
  }
  return noteJobs.get(key);
}

/* ---------------- Pulsos y compases (red «Beat This!») ---------------- */
// tools/beats.py: los pulsos y comienzos de compás de la mezcla, con o sin batería. Se guarda en beats.json.
const BEATS_VERSION = 'beat-this-final0-2';
const beatJobs = new Map();
function beatsJob(id) {
  const dir = entryDir(id);
  const cache = path.join(dir, 'beats.json');
  const cached = T.readJson(cache, null);
  if (cached?.beats && cached.version === BEATS_VERSION) return Promise.resolve(cached);
  const src = path.join(dir, 'mix.mp3');
  if (!fs.existsSync(src) || !fs.existsSync(T.PYTHON)) return Promise.resolve(null);
  if (!beatJobs.has(id)) {
    beatJobs.set(
      id,
      T.runTool(T.PYTHON, [T.toolScript('beats.py'), src, cache], { timeoutMs: 10 * 60 * 1000 })
        .then(() => T.readJson(cache, null))
        .catch((err) => {
          console.error('Pulsos:', err);
          return null;
        })
        .finally(() => beatJobs.delete(id)),
    );
  }
  return beatJobs.get(id);
}

/* ---------------- Qué instrumentos suenan (clasificador AudioSet) ---------------- */
// tools/instruments.py escucha las pistas «otros», «piano» y «batería» y dice qué instrumentos suenan
// y cuándo (violín, trompeta, saxo, flauta, acordeón…). Se guarda en instruments.json.
const instrumentJobs = new Map();
function instrumentsJob(id, background = false) {
  const dir = entryDir(id);
  const cache = path.join(dir, 'instruments.json');
  const cached = T.readJson(cache, null);
  if (cached?.instruments) return Promise.resolve(cached);
  const srcs = ['other', 'piano', 'drums'].map((s) => path.join(dir, `${s}.mp3`)).filter((f) => fs.existsSync(f));
  if (!srcs.length || !fs.existsSync(T.PYTHON)) return Promise.resolve(null);
  if (!instrumentJobs.has(id)) {
    instrumentJobs.set(
      id,
      T.runTool(T.PYTHON, [T.toolScript('instruments.py'), cache, ...srcs], { ...(background ? BG : {}), timeoutMs: 20 * 60 * 1000 })
        .then(() => T.readJson(cache, null))
        .catch((err) => {
          console.error('Instrumentos:', err);
          return null;
        })
        .finally(() => instrumentJobs.delete(id)),
    );
  }
  return instrumentJobs.get(id);
}

/* ---------------- Tablatura que se ve en el vídeo ---------------- */
// Muchos covers (de ukelele, de guitarra) llevan la partitura y la TAB sobreimpresas. tools/tab_from_video.py
// las lee de la imagen (cuerda y traste exactos, compás a compás) y saca cuándo suena cada número de la marca
// de «ya tocado» del vídeo; luego cada número se alinea con la misma nota que oye la red en el audio. Es
// mucho más exacto que transcribir de oído: se guarda en video-tab.json y la app la muestra la primera.
const VIDEO_TAB_VERSION = 1;
const videoTabJobs = new Map();
function videoTabJob(id, background = false) {
  const dir = entryDir(id);
  const cache = path.join(dir, 'video-tab.json');
  const cached = T.readJson(cache, null);
  if (cached && cached.version === VIDEO_TAB_VERSION && cached.aligned !== undefined) return Promise.resolve(cached);
  const meta = T.readJson(path.join(dir, 'meta.json'), null);
  const video = meta?.video && fs.existsSync(meta.video) ? meta.video : null;
  const ffmpeg = T.findOnPath('ffmpeg.exe');
  if (!video || !ffmpeg || !fs.existsSync(T.PYTHON)) return Promise.resolve(null);
  if (!videoTabJobs.has(id)) {
    videoTabJobs.set(
      id,
      (async () => {
        await T.runTool(T.PYTHON, [T.toolScript('tab_from_video.py'), video, ffmpeg, cache], { ...(background ? BG : {}), timeoutMs: 30 * 60 * 1000 });
        let data = T.readJson(cache, null);
        if (!data?.found) {
          T.writeJson(cache, { found: false, version: VIDEO_TAB_VERSION, aligned: 0 });
          return T.readJson(cache, null);
        }
        // Las notas que oye la red, del mismo instrumento, para afinar el momento de cada número.
        const heard = data.instrument === 'ukulele' ? await stemNotesJob(id, 'ukulele').catch(() => null) : await stemNotesJob(id, 'guitar').catch(() => null);
        const heardFile = path.join(dir, data.instrument === 'ukulele' ? 'ukulele-notes.json' : 'guitar-notes.json');
        if (heard?.notes?.length && fs.existsSync(heardFile)) {
          await T.runTool(T.PYTHON, [T.toolScript('tab_from_video.py'), '--align', cache, heardFile], { timeoutMs: 10 * 60 * 1000 }).catch((e) => console.error('Alinear TAB:', e));
        }
        data = T.readJson(cache, null);
        if (data) {
          data.version = VIDEO_TAB_VERSION;
          data.aligned ??= 0;
          T.writeJson(cache, data);
        }
        return data;
      })()
        .catch((err) => {
          console.error('TAB del vídeo:', err);
          return null;
        })
        .finally(() => videoTabJobs.delete(id)),
    );
  }
  return videoTabJobs.get(id);
}

/* ---------------- Letra: oficial (LRCLIB) y transcrita de la voz (Whisper) ---------------- */
// Se saca sola al terminar de separar la voz (y al abrir una canción que aún no la tiene):
//  - lyrics-official.json: la letra oficial de LRCLIB (o que no la hay), para no volver a pedirla;
//  - lyrics.json: lo que oyó Whisper en la voz, con el momento de cada palabra. Si la corriges a mano
//    se guarda con «edited» y no se vuelve a transcribir encima.
// La app muestra la oficial (texto exacto) con los tiempos de Whisper; sin conexión, la transcrita.

const lyricJobs = new Map();
const lyricsProgress = (id, message, extra = {}) => T.broadcast('media:lyrics-progress', { id, message, ...extra });

// faster-whisper corre el modelo más preciso (large-v3) en 6 GB de GPU; openai-whisper queda de reserva.
/** CREPE (torchcrepe, con sus pesos) para la melodía de la voz: se instala la primera vez. */
let crepeReady = null;
function ensureCrepe() {
  crepeReady ??= T.runTool(T.PYTHON, ['-c', 'import torchcrepe'], { timeoutMs: 60 * 1000 })
    .then(() => true)
    .catch(() =>
      T.runTool(T.PYTHON, ['-m', 'pip', 'install', '--quiet', 'torchcrepe'], { timeoutMs: 20 * 60 * 1000 })
        .then(() => true)
        .catch((e) => {
          console.error('torchcrepe', e);
          crepeReady = null;
          return false;
        }),
    );
  return crepeReady;
}

async function ensureWhisper() {
  for (const [mod, pkg] of [['faster_whisper', 'faster-whisper'], ['whisper', 'openai-whisper']]) {
    try {
      await T.runTool(T.PYTHON, ['-c', `import ${mod}`], { timeoutMs: 60 * 1000 });
    } catch {
      T.broadcast('media:lyrics-progress', { message: 'Instalando el reconocimiento de voz (Whisper, solo la primera vez)…' });
      await T.runTool(T.PYTHON, ['-m', 'pip', 'install', '--quiet', pkg], { timeoutMs: 20 * 60 * 1000 }).catch((e) => console.error(pkg, e));
    }
  }
}

/** Duración de la canción en segundos (para elegir la versión con la misma duración en LRCLIB). */
async function songDuration(dir) {
  const probe = T.findOnPath('ffprobe.exe');
  const file = ['mix.mp3', 'vocals.mp3'].map((f) => path.join(dir, f)).find((f) => fs.existsSync(f));
  if (!probe || !file) return 0;
  try {
    return Number((await T.runTool(probe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { timeoutMs: 30 * 1000 })).trim()) || 0;
  } catch {
    return 0;
  }
}

/**
 * La letra oficial guardada (lyrics-official.json) o, si no se ha buscado, la busca en LRCLIB.
 * Si no se encontró, se vuelve a probar pasadas dos semanas (LRCLIB crece). Sin conexión lanza
 * un error y no guarda nada (se intentará la próxima vez).
 */
async function officialLyrics(id, { refresh = false } = {}) {
  const dir = entryDir(String(id));
  const file = path.join(dir, 'lyrics-official.json');
  const cached = T.readJson(file, null);
  const stale = cached && !cached.match && Date.now() - (Date.parse(cached.fetchedAt) || 0) > 14 * 24 * 3600 * 1000;
  if (cached && !refresh && !stale) return cached;
  const meta = T.readJson(path.join(dir, 'meta.json'), {});
  if (!meta.title) return cached;
  const duration = cached?.duration || (await songDuration(dir));
  lyricsProgress(String(id), 'Buscando la letra oficial…');
  // Vídeos con solo el título («Babydoll»): el canal de YouTube dice el artista.
  const uploader = cached?.uploader ?? (meta.kind === 'url' ? await OL.youtubeChannel(meta.source).catch(() => null) : null);
  const found = await OL.findOfficialLyrics({ title: meta.title, duration, uploader });
  const record = { source: 'lrclib', fetchedAt: new Date().toISOString(), duration, uploader, query: found.query, match: found.match, ...(cached?.use ? { use: cached.use } : {}) };
  T.writeJson(file, record);
  return record;
}

/**
 * Saca la letra de una canción: primero la oficial (rápido, por internet) y después lo que oye
 * Whisper en la voz (en la GPU). Un solo trabajo por canción; avisa del progreso y de que terminó.
 */
function lyricsJob(id, options = {}) {
  const key = String(id);
  if (lyricJobs.has(key)) return lyricJobs.get(key);
  const job = (async () => {
    const dir = entryDir(key);
    try {
      await officialLyrics(key);
    } catch (err) {
      console.error('LRCLIB:', err.message); // sin conexión: queda la transcrita
    }
    const cache = path.join(dir, 'lyrics.json');
    const cached = T.readJson(cache, null);
    if (cached?.segments && !options.force) return cached;
    const src = path.join(dir, 'vocals.mp3');
    if (!fs.existsSync(src) || !fs.existsSync(T.PYTHON)) return null;
    lyricsProgress(key, 'Preparando el reconocimiento de voz…');
    await ensureWhisper();
    const language = typeof options.language === 'string' && /^[a-z]{2}$/.test(options.language) ? options.language : 'auto';
    await T.runTool(T.PYTHON, [T.toolScript('lyrics.py'), src, cache, path.join(T.TOOLS_DIR, 'whisper-models'), language, String(T.readJson(path.join(dir, 'meta.json'), {}).title ?? '')], {
      ...(options.background ? BG : {}),
      timeoutMs: 30 * 60 * 1000,
      onLine: (line) => {
        if (!/[%|]/.test(line)) lyricsProgress(key, line.trim());
      },
    });
    return T.readJson(cache, null);
  })()
    .catch((err) => {
      console.error('Whisper:', err);
      return null;
    })
    .finally(() => {
      lyricJobs.delete(key);
      lyricsProgress(key, '', { done: true });
    });
  lyricJobs.set(key, job);
  return job;
}

function registerMedia() {
  ipcMain.handle('media:list', () => listEntries());
  ipcMain.handle('media:add-file', async () => {
    const r = await dialog.showOpenDialog({
      title: 'Añadir vídeo o audio',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Vídeo y audio', extensions: MEDIA_EXTENSIONS.map((e) => e.slice(1)) }],
    });
    if (r.canceled) return [];
    return r.filePaths.map((f) => create(path.basename(f, path.extname(f)), f, 'file'));
  });
  // Elegir primero el archivo y después qué analizar (el botón «Analizar» de la app).
  ipcMain.handle('media:pick-files', async () => {
    const r = await dialog.showOpenDialog({
      title: 'Elegir vídeo o audio',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Vídeo y audio', extensions: MEDIA_EXTENSIONS.map((e) => e.slice(1)) }],
    });
    return r.canceled ? [] : r.filePaths;
  });
  ipcMain.handle('media:add-files', (_e, paths, plan) => {
    const chosen = requestedPlan(plan);
    const files = (Array.isArray(paths) ? paths : []).map(String).filter((f) => path.isAbsolute(f) && MEDIA_EXTENSIONS.includes(path.extname(f).toLowerCase()) && fs.existsSync(f));
    if (!files.length) throw new Error('No se encuentra el archivo.');
    return files.map((f) => create(path.basename(f, path.extname(f)), f, 'file', chosen));
  });
  // Añadir análisis a un vídeo que ya estaba (p. ej. el karaoke después de haber pedido solo acordes).
  ipcMain.handle('media:extend-plan', (_e, id, plan) => {
    const dir = entryDir(String(id));
    const meta = T.readJson(path.join(dir, 'meta.json'), null);
    if (!meta) throw new Error('Vídeo no encontrado.');
    const add = requestedPlan(plan);
    if (!add) return meta;
    const next = { ...meta, plan: mergePlans(planOf(meta), add) };
    saveMeta(next);
    enqueue(next.id);
    return next;
  });
  ipcMain.handle('media:add-recording', (_e, bytes, title) => {
    if (!(bytes instanceof Uint8Array) || bytes.length < 1000 || bytes.length > 300 * 1024 * 1024) throw new Error('Grabación no válida.');
    const dir = path.join(app.getPath('userData'), 'dyli-captures');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${Date.now()}.webm`);
    fs.writeFileSync(file, bytes);
    const name = String(title || 'Canción del PC').replace(/[\\/:*?"<>|]/g, ' ').slice(0, 80).trim() || 'Canción del PC';
    return create(name, file, 'file');
  });
  ipcMain.handle('media:add-url', async (_e, url, plan) => {
    const text = String(url ?? '').trim();
    const chosen = requestedPlan(plan);
    if (!/^https?:\/\/\S+$/i.test(text)) throw new Error('Pega un enlace que empiece por http.');
    let title = 'Vídeo';
    try {
      title = (await ytdlp(['--no-playlist', '--skip-download', '--print', '%(title)s', text], { timeoutMs: 90 * 1000 })).trim().split(/\r?\n/).pop() || title;
    } catch {
      /* sin título: se usa el genérico */
    }
    return create(title, text, 'url', chosen);
  });
  ipcMain.handle('media:read', (_e, id, stem) => {
    const name = stem === 'mix' ? 'mix' : STEMS.includes(stem) ? stem : null;
    if (!name) throw new Error('Pista no válida.');
    return new Uint8Array(fs.readFileSync(path.join(entryDir(id), `${name}.mp3`)));
  });
  ipcMain.handle('media:stem-notes', (_e, id, stem, background) => stemNotesJob(String(id), stem, !!background));
  ipcMain.handle('media:hq-status', (_e, id) => hqStatus(String(id)));
  ipcMain.handle('media:hq-notes', (_e, id) => hqJob(String(id)));
  ipcMain.handle('media:hq-reset', (_e, id) => {
    for (const st of Object.keys(HQ_STEMS)) fs.rmSync(path.join(entryDir(String(id)), `${st}-notes-hq.json`), { force: true });
    return hqStatus(String(id));
  });
  ipcMain.handle('media:beats', (_e, id) => beatsJob(String(id)));
  // Análisis de acordes, tempo y compases (analysis.json): así no se rehace al abrir el vídeo y
  // Explorar puede mostrar la letra, las partituras y la canción original sin abrir el vídeo.
  ipcMain.handle('media:analysis', (_e, id) => T.readJson(path.join(entryDir(String(id)), 'analysis.json'), null));
  ipcMain.handle('media:save-analysis', (_e, id, data) => {
    if (!data || typeof data !== 'object' || !data.result || !Array.isArray(data.result.bars)) throw new Error('Análisis no válido.');
    const file = path.join(entryDir(String(id)), 'analysis.json');
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
    fs.renameSync(tmp, file);
    return true;
  });
  ipcMain.handle('media:instruments', (_e, id, background) => instrumentsJob(String(id), !!background));
  /* 18-nov: qué instrumentos suenan DE VERDAD en un vídeo (para «Yo toco»): las notas que se transcribieron de cada
     pista, el violín del reconocedor y si la TAB del vídeo es de ukelele. Solo lee lo ya hecho; nunca lanza trabajos. */
  const playsCache = new Map();
  ipcMain.handle('media:plays', (_e, id) => {
    const dir = entryDir(String(id));
    const stamp = (() => {
      try {
        return fs.readdirSync(dir).filter((f) => f.endsWith('-notes.json') || f === 'instruments.json' || f === 'video-tab.json').map((f) => `${f}:${fs.statSync(path.join(dir, f)).mtimeMs}`).join('|');
      } catch {
        return '';
      }
    })();
    const hit = playsCache.get(id);
    if (hit && hit.stamp === stamp) return hit.value;
    const count = (stem) => {
      const j = T.readJson(path.join(dir, `${stem}-notes.json`), null);
      return Array.isArray(j?.notes) ? j.notes.length : 0;
    };
    const inst = T.readJson(path.join(dir, 'instruments.json'), null);
    const vtab = T.readJson(path.join(dir, 'video-tab.json'), null);
    const violinSeconds = (inst?.instruments ?? []).filter((i) => i.id === 'violin').reduce((a, i) => a + (i.seconds ?? 0), 0);
    const value = { piano: count('piano'), guitar: count('guitar'), bass: count('bass'), vocals: count('vocals'), violinSeconds, ukulele: vtab?.instrument === 'ukulele' };
    playsCache.set(id, { stamp, value });
    return value;
  });
  ipcMain.handle('media:video-tab', (_e, id) => videoTabJob(String(id)));
  // Notas corregidas a mano (<pista>-notes-edited.json, p. ej. el violín). Es un archivo aparte:
  // recalcular las automáticas (<pista>-notes.json) nunca lo toca. Guardar null es «volver a la
  // automática»: las correcciones no se borran, pasan a <pista>-notes-edited.bak.json.
  const editedNotesFile = (id, name) => {
    if (!NOTE_STEMS.includes(String(name))) throw new Error('Pista no válida.');
    return path.join(entryDir(String(id)), `${name}-notes-edited.json`);
  };
  ipcMain.handle('media:saved-notes', (_e, id, name) => T.readJson(editedNotesFile(id, name), null));
  ipcMain.handle('media:save-notes', (_e, id, name, data) => {
    const file = editedNotesFile(id, name);
    if (data === null) {
      if (fs.existsSync(file)) fs.renameSync(file, file.replace(/\.json$/, '.bak.json'));
      return true;
    }
    if (!data || typeof data !== 'object' || !Array.isArray(data.notes)) throw new Error('Notas no válidas.');
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
    fs.renameSync(tmp, file);
    return true;
  });
  // Letra (ver «Letra» arriba). Sin `create` solo devuelve la guardada; con `force` la vuelve a transcribir.
  ipcMain.handle('media:lyrics', async (_e, id, options = {}) => {
    const cached = T.readJson(path.join(entryDir(String(id)), 'lyrics.json'), null);
    if (cached?.segments && !options.force) return cached;
    if (!options.create) return null;
    return lyricsJob(id, options);
  });
  // Letra oficial: la guardada (o buscarla si falta); `use` elige cuál se muestra; `artist`/`track`
  // buscan otra («Buscar otra», cuando la encontrada no era la canción).
  ipcMain.handle('media:lyrics-official', async (_e, id, options = {}) => {
    const dir = entryDir(String(id));
    const file = path.join(dir, 'lyrics-official.json');
    if (options.use === 'official' || options.use === 'transcribed') {
      const cached = T.readJson(file, null);
      if (!cached) return null;
      const next = { ...cached, use: options.use };
      T.writeJson(file, next);
      return next;
    }
    if (typeof options.track === 'string' && options.track.trim()) {
      const cached = T.readJson(file, null);
      const duration = cached?.duration || (await songDuration(dir));
      let found;
      try {
        found = await OL.searchExact({ artist: String(options.artist ?? '').trim(), track: options.track.trim(), duration });
      } catch {
        throw new Error('No hay conexión con LRCLIB. Revisa internet y vuelve a probar.');
      }
      if (!found.match) return { ...(cached ?? {}), notFound: true };
      const record = { source: 'lrclib', fetchedAt: new Date().toISOString(), duration, uploader: cached?.uploader ?? null, query: found.query, match: found.match, manual: true, use: 'official' };
      T.writeJson(file, record);
      return record;
    }
    if (options.cachedOnly) return T.readJson(file, null);
    try {
      return await officialLyrics(id, { refresh: !!options.refresh });
    } catch {
      return T.readJson(file, null);
    }
  });
  ipcMain.handle('media:lyrics-save', async (_e, id, lyrics) => {
    if (!lyrics || !Array.isArray(lyrics.segments)) throw new Error('Letra no válida.');
    T.writeJson(path.join(entryDir(String(id)), 'lyrics.json'), { ...lyrics, edited: true });
    return true;
  });

  // Exportar para FL Studio: una carpeta «FL Studio» dentro del vídeo con el MIDI multipista y
  // cada pista separada en WAV (44,1 kHz, 16 bits), todas desde el segundo 0 para que encajen al
  // arrastrarlas a la Playlist.
  ipcMain.handle('media:export-daw', async (_e, id, midiBytes, name, padSeconds = 0, bpm = 0) => {
    const dir = entryDir(String(id));
    const meta = T.readJson(path.join(dir, 'meta.json'), null);
    if (!meta) throw new Error('Vídeo no encontrado.');
    const ffmpeg = T.findOnPath('ffmpeg.exe');
    if (!ffmpeg) throw new Error('Falta ffmpeg.');
    const out = path.join(dir, 'FL Studio');
    fs.mkdirSync(out, { recursive: true });
    const safe = String(name || meta.title || 'cancion').replace(/[\\/:*?"<>|]/g, '').slice(0, 80).trim() || 'cancion';
    fs.writeFileSync(path.join(out, `${safe} (MIDI).mid`), Buffer.from(midiBytes));
    // Una nota con el tempo, por si FL Studio no lo toma del MIDI.
    // Con marca UTF-8 para que el Bloc de notas muestre bien las tildes.
    fs.writeFileSync(
      path.join(out, 'LEEME.txt'),
      '\uFEFF' +
        [`Tempo: ${Number(bpm) ? Math.round(Number(bpm)) + ' BPM' : 'el del MIDI'} (pon el mismo en FL Studio).`,
          'Arrastra el .mid y los .wav al principio de la Playlist (compás 1).',
          `El audio lleva ${(Number(padSeconds) || 0).toFixed(3)} s de silencio delante para que el primer compás de la canción caiga en una barra, igual que en el MIDI.`,
          'Si el tempo de la grabación se mueve un poco, puede haber una pequeña deriva hacia el final.',
        ].join('\r\n') + '\r\n',
    );
    const LABEL = { vocals: 'Voz', drums: 'Bateria', bass: 'Bajo', guitar: 'Guitarra', piano: 'Piano', other: 'Otros' };
    for (const s of [...STEMS, 'mix']) {
      const src = path.join(dir, `${s}.mp3`);
      if (!fs.existsSync(src)) continue;
      const label = s === 'mix' ? 'Mezcla completa' : LABEL[s];
      // Silencio delante para que el primer compás caiga en una barra entera, igual que en el MIDI.
      const pad = Math.max(0, Math.round(Number(padSeconds) * 1000));
      const filter = pad > 0 ? ['-af', `adelay=${pad}:all=1`] : [];
      await T.runTool(ffmpeg, ['-y', '-i', src, ...filter, '-ar', '44100', '-c:a', 'pcm_s16le', path.join(out, `${safe} - ${label}.wav`)], { timeoutMs: 5 * 60 * 1000 });
    }
    void shell.openPath(out);
    return out;
  });
  ipcMain.handle('media:video-url', (_e, id) => {
    const meta = T.readJson(path.join(entryDir(id), 'meta.json'), null);
    return meta?.video && fs.existsSync(meta.video) ? pathToFileURL(meta.video).href : null;
  });
  ipcMain.handle('media:retry', (_e, id) => {
    enqueue(String(id));
    return true;
  });
  ipcMain.handle('media:delete', (_e, id) => {
    fs.rmSync(entryDir(id), { recursive: true, force: true });
    T.broadcast('media:changed', { id, deleted: true });
    return true;
  });
  ipcMain.handle('media:reveal', (_e, id) => {
    void shell.openPath(entryDir(id));
    return true;
  });
  ipcMain.handle('media:pause-state', () => pauseState());
  ipcMain.handle('media:set-paused', (_e, paused) => setPaused(!!paused));
  // Retomar lo que quedó a medias (si lo dejaste en pausa, sigue en pausa).
  if (T.readJson(pauseFile(), null)?.paused) void T.pauseGroup('songs');
  for (const e of listEntries()) if (e.status === 'pending' || e.status === 'working' || e.extending) enqueue(e.id);
}

module.exports = { registerMedia };
