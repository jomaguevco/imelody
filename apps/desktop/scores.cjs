// Biblioteca de partituras: Documentos\iMelody\Partituras\<obra>\
//   meta.json      título, origen, estado y páginas
//   original.*     copia del archivo que añadiste
//   xml\NNN.xml    MusicXML de cada página o movimiento, en orden (la app los une al abrirla)
// Los PDF e imágenes se leen con Audiveris; antes cada página se pasa a una imagen de 300 ppp.
const { app, dialog, ipcMain, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const T = require('./tools.cjs');

/** Versión del conversor: lo que falló con una anterior se reintenta solo al actualizar. */
const CONVERTER_VERSION = 2;
const SCORE_EXTENSIONS = ['.pdf', '.png', '.jpg', '.jpeg', '.tif', '.tiff', '.mxl', '.musicxml', '.xml', '.mid', '.midi'];
/**
 * Lo que se recoge de tus carpetas del escritorio: lo de siempre (sin MIDI, para no meter en la
 * biblioteca los MIDI sueltos que tengas ahí). Los MIDI entran al añadirlos, descargarlos o
 * soltarlos en «Añadir aquí».
 */
const DESKTOP_EXTENSIONS = ['.pdf', '.png', '.jpg', '.jpeg', '.tif', '.tiff', '.mxl', '.musicxml', '.xml'];
const libraryDir = () => T.documentsDir('Partituras');
/** Carpeta para dejar partituras nuevas: se procesan solas. */
const inboxDir = () => T.documentsDir('Partituras', 'Añadir aquí');

function listEntries() {
  const root = libraryDir();
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(root, d.name, 'meta.json')))
    .map((d) => T.readJson(path.join(root, d.name, 'meta.json'), null))
    .filter(Boolean)
    .sort((a, b) => a.title.localeCompare(b.title, 'es'));
}

const entryDir = (id) => {
  const dir = path.resolve(libraryDir(), String(id));
  if (!dir.startsWith(libraryDir() + path.sep)) throw new Error('Partitura no válida.');
  return dir;
};

function saveMeta(meta) {
  // Si la borraste mientras se convertía, no se vuelve a crear.
  if (!fs.existsSync(entryDir(meta.id))) return;
  T.writeJson(path.join(entryDir(meta.id), 'meta.json'), meta);
  T.broadcast('scores:changed', meta);
}

/**
 * Clave para no importar dos veces el mismo archivo: su contenido, no su nombre (renombrar o
 * mover una partitura ya importada no debe duplicarla).
 */
const keyOfBytes = (bytes) => 'sha1:' + require('crypto').createHash('sha1').update(bytes).digest('hex');
const sourceKey = (file) => keyOfBytes(fs.readFileSync(file));

/**
 * Una partitura descargada: se escribe en `file` (dentro de «Añadir aquí») y se importa. Si ya
 * estaba en la biblioteca (mismo contenido), no se guarda otra copia. `extra` queda en su meta.json
 * (de dónde salió y con qué licencia).
 */
function importBytes(bytes, file, extra = {}) {
  const existing = listEntries().find((e) => e.sourceKey === keyOfBytes(bytes));
  if (existing) return { meta: existing, isNew: false };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  return addFileEx(file, extra);
}

const kindOf = (ext) => (['.mxl', '.musicxml', '.xml'].includes(ext) ? 'musicxml' : ext === '.pdf' ? 'pdf' : ext === '.mid' || ext === '.midi' ? 'midi' : 'image');

/** Importa un archivo; devuelve su entrada y si es nueva (para contar bien lo añadido). */
function addFileEx(file, extra = {}) {
  const ext = path.extname(file).toLowerCase();
  if (!SCORE_EXTENSIONS.includes(ext)) return null;
  const key = sourceKey(file);
  // También la clave antigua (nombre|tamaño): lo importado con versiones anteriores.
  const legacy = `${path.basename(file).toLowerCase()}|${fs.statSync(file).size}`;
  const existing = listEntries().find((e) => e.sourceKey === key || e.sourceKey === legacy);
  if (existing) return { meta: existing, isNew: false };
  // El mismo archivo (misma ruta) con otro contenido: lo corregiste y lo guardaste encima. Se
  // actualiza esa partitura en vez de ignorar el cambio.
  const sameFile = listEntries().find((e) => e.source === file);
  if (sameFile) {
    fs.copyFileSync(file, path.join(entryDir(sameFile.id), `original${ext}`));
    const meta = { ...sameFile, sourceKey: key, ext, status: 'pending', progress: '', error: null };
    saveMeta(meta);
    enqueue(meta.id);
    return { meta, isNew: false };
  }
  const title = path.basename(file, ext).replace(/_/g, ' ').replace(/\s+–\s+/g, ' – ').trim();
  const dir = T.uniqueDir(libraryDir(), title);
  fs.copyFileSync(file, path.join(dir, `original${ext}`));
  const meta = {
    id: path.basename(dir),
    title,
    source: file,
    sourceKey: key,
    kind: kindOf(ext),
    ext,
    status: 'pending',
    progress: '',
    pages: 0,
    failedPages: [],
    error: null,
    added: new Date().toISOString(),
    ...extra,
  };
  saveMeta(meta);
  enqueue(meta.id);
  return { meta, isNew: true };
}
const addFile = (file) => addFileEx(file)?.meta ?? null;

/**
 * Una partitura hecha por la app (la de un instrumento de un vídeo) entra en la biblioteca como
 * MusicXML. `key` la identifica (vídeo + instrumento): guardarla otra vez la actualiza en vez de
 * duplicarla, así las correcciones nuevas sustituyen a las viejas.
 */
function addGeneratedXml(payload) {
  const title = String(payload?.title ?? '').trim().slice(0, 140) || 'Partitura';
  const xml = String(payload?.xml ?? '');
  const source = String(payload?.source ?? '').slice(0, 300);
  if (!xml.includes('<score-partwise') || xml.length > 20 * 1024 * 1024) throw new Error('La partitura no es un MusicXML válido.');
  const key = `gen:${String(payload?.key ?? title).slice(0, 300)}`;
  const existing = listEntries().find((e) => e.sourceKey === key);
  if (existing) {
    fs.writeFileSync(path.join(entryDir(existing.id), 'original.musicxml'), xml, 'utf8');
    const meta = { ...existing, title, source, ext: '.musicxml', kind: 'musicxml', status: 'pending', progress: '', error: null, updated: new Date().toISOString() };
    saveMeta(meta);
    enqueue(meta.id);
    return meta;
  }
  const dir = T.uniqueDir(libraryDir(), title);
  fs.writeFileSync(path.join(dir, 'original.musicxml'), xml, 'utf8');
  const meta = {
    id: path.basename(dir),
    title,
    source,
    sourceKey: key,
    generated: true,
    kind: 'musicxml',
    ext: '.musicxml',
    status: 'pending',
    progress: '',
    pages: 0,
    failedPages: [],
    error: null,
    added: new Date().toISOString(),
  };
  saveMeta(meta);
  enqueue(meta.id);
  return meta;
}

/* ---------------- Cola de conversión: una obra cada vez ---------------- */

const queue = [];
let working = false;
/** Lo que se está convirtiendo ahora y su proceso (para poder pararlo si la borras). */
let current = null;
const track = (child) => {
  if (current) current.child = child;
};

function enqueue(id) {
  if (!queue.includes(id)) queue.push(id);
  void pump();
}

async function pump() {
  if (working) return;
  working = true;
  while (queue.length) {
    const id = queue.shift();
    current = { id, child: null };
    try {
      await convert(id);
    } catch (e) {
      const meta = T.readJson(path.join(entryDir(id), 'meta.json'), null);
      if (meta) saveMeta({ ...meta, status: 'failed', error: e.message, progress: '', converter: CONVERTER_VERSION });
    }
  }
  working = false;
  current = null;
}

async function convert(id) {
  const dir = entryDir(id);
  const meta = T.readJson(path.join(dir, 'meta.json'), null);
  if (!meta) return;
  const original = path.join(dir, `original${meta.ext}`);
  const xmlDir = path.join(dir, 'xml');
  fs.rmSync(xmlDir, { recursive: true, force: true });
  fs.mkdirSync(xmlDir, { recursive: true });

  if (meta.kind === 'musicxml') {
    const text = meta.ext === '.mxl' ? T.readMxl(original) : fs.readFileSync(original, 'utf8');
    fs.writeFileSync(path.join(xmlDir, '001.xml'), text, 'utf8');
    saveMeta({ ...meta, status: 'ready', pages: 1, progress: '' });
    return;
  }

  // MIDI (los de Mutopia salen de la partitura: notas y ritmo exactos) → MusicXML con music21.
  if (meta.kind === 'midi') {
    if (!T.toolsStatus().python) throw new Error('Falta Python en la carpeta de herramientas de iMelody.');
    saveMeta({ ...meta, status: 'converting', progress: 'Pasando el MIDI a partitura…', error: null });
    const out = await T.runTool(T.PYTHON, ['-I', T.toolScript('score_tools.py'), 'midi2xml', original, path.join(xmlDir, '001.xml'), meta.title], { timeoutMs: 5 * 60 * 1000, onSpawn: track });
    const result = JSON.parse(out.trim().split(/\r?\n/).pop());
    if (result.error || !fs.existsSync(path.join(xmlDir, '001.xml'))) throw new Error(`No se pudo leer el MIDI${result.error ? `: ${result.error}` : '.'}`);
    saveMeta({ ...meta, status: 'ready', pages: 1, progress: '', converter: CONVERTER_VERSION, error: null });
    return;
  }

  const status = T.toolsStatus();
  if (!status.audiveris || !status.python) {
    throw new Error('Falta el lector de partituras (Audiveris) o Python en la carpeta de herramientas de iMelody.');
  }

  // 1. Páginas a imagen de 300 ppp (los escaneos enormes se reducen).
  saveMeta({ ...meta, status: 'converting', progress: 'Preparando páginas…', error: null });
  const pagesDir = path.join(dir, 'pages');
  fs.rmSync(pagesDir, { recursive: true, force: true });
  const out = await T.runTool(T.PYTHON, [T.toolScript('pdf_pages.py'), original, pagesDir], { timeoutMs: 10 * 60 * 1000, onSpawn: track });
  const { pages, blank = 0 } = JSON.parse(out.trim().split(/\r?\n/).pop());
  if (!pages.length) throw new Error('Todas las páginas están en blanco.');
  saveMeta({ ...meta, status: 'converting', pages: pages.length, blankPages: blank, converter: CONVERTER_VERSION, progress: `Leyendo ${pages.length} página${pages.length > 1 ? 's' : ''}…` });

  // 2. Audiveris, página a página para poder contar el progreso y seguir si una falla.
  const omrDir = path.join(dir, 'omr');
  fs.rmSync(omrDir, { recursive: true, force: true });
  fs.mkdirSync(omrDir, { recursive: true });
  const failed = [];
  let order = 0;
  for (const [k, page] of pages.entries()) {
    saveMeta({ ...meta, status: 'converting', pages: pages.length, progress: `Leyendo página ${k + 1} de ${pages.length}…` });
    try {
      await T.runTool(T.AUDIVERIS, ['-batch', '-export', '-output', omrDir, '--', page], { timeoutMs: 15 * 60 * 1000, onSpawn: track });
    } catch {
      /* Audiveris termina con error si alguna parte de la página falla: se mira qué exportó. */
    }
    const base = path.basename(page, '.png');
    const produced = fs
      .readdirSync(omrDir)
      .filter((f) => f.startsWith(`${base}.`) && f.endsWith('.mxl'))
      .sort((a, b) => movementOf(a) - movementOf(b));
    if (!produced.length) failed.push(k + 1);
    for (const f of produced) {
      order += 1;
      fs.writeFileSync(path.join(xmlDir, `${String(order).padStart(3, '0')}.xml`), T.readMxl(path.join(omrDir, f)), 'utf8');
    }
  }
  if (order === 0) throw new Error('No se pudo leer ninguna página. ¿Es una partitura clara, sin fotos inclinadas?');
  saveMeta({ ...meta, status: 'ready', pages: pages.length, blankPages: blank, failedPages: failed, converter: CONVERTER_VERSION, progress: '', error: null });
}

/** "page-001.mvt3.mxl" → 3; "page-001.mxl" → 0. */
function movementOf(file) {
  const m = /\.mvt(\d+)\.mxl$/i.exec(file);
  return m ? Number(m[1]) : 0;
}

/* ---------------- Carpetas vigiladas ---------------- */

/** Tus carpetas de partituras del escritorio ("Partituras de Piano", "Partituras de Violin"…). */
function desktopScoreFolders() {
  const desktop = app.getPath('desktop');
  try {
    return fs
      .readdirSync(desktop, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /partitur|sheet|scores?\b/i.test(d.name))
      .map((d) => path.join(desktop, d.name));
  } catch {
    return [];
  }
}

function scoreFilesIn(dir, extensions = DESKTOP_EXTENSIONS) {
  const out = [];
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, d.name);
    if (d.isDirectory()) out.push(...scoreFilesIn(full, extensions));
    else if (extensions.includes(path.extname(d.name).toLowerCase())) out.push(full);
  }
  return out;
}

const watchers = [];
function watchFolders() {
  for (const w of watchers.splice(0)) w.close();
  const timers = new Map();
  for (const dir of [inboxDir(), ...desktopScoreFolders()]) {
    const extensions = dir === inboxDir() ? SCORE_EXTENSIONS : DESKTOP_EXTENSIONS;
    try {
      const w = fs.watch(dir, { recursive: true }, (_event, name) => {
        if (!name) return;
        const file = path.join(dir, name);
        if (!extensions.includes(path.extname(file).toLowerCase())) return;
        // Espera a que el archivo termine de copiarse.
        clearTimeout(timers.get(file));
        timers.set(
          file,
          setTimeout(() => {
            if (fs.existsSync(file)) {
              try {
                // Un archivo que aún se está copiando cambia de tamaño: se importa cuando deja de crecer.
                const a = fs.statSync(file).size;
                setTimeout(() => {
                  try {
                    if (fs.existsSync(file) && fs.statSync(file).size === a && a > 0) addFile(file);
                  } catch {
                    /* bloqueado: se reintentará con el siguiente aviso */
                  }
                }, 800);
              } catch {
                /* archivo aún bloqueado: se reintentará con el siguiente aviso */
              }
            }
          }, 2500),
        );
      });
      watchers.push(w);
    } catch {
      /* carpeta no accesible */
    }
  }
}

function registerScores() {
  ipcMain.handle('scores:list', () => listEntries());
  ipcMain.handle('scores:tools', () => T.toolsStatus());
  ipcMain.handle('scores:read', (_e, id) => {
    const xmlDir = path.join(entryDir(id), 'xml');
    if (!fs.existsSync(xmlDir)) return [];
    return fs
      .readdirSync(xmlDir)
      .filter((f) => f.endsWith('.xml'))
      .sort()
      .map((f) => fs.readFileSync(path.join(xmlDir, f), 'utf8'));
  });
  ipcMain.handle('scores:add', async () => {
    const r = await dialog.showOpenDialog({
      title: 'Añadir partituras',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Partituras', extensions: SCORE_EXTENSIONS.map((e) => e.slice(1)) }],
    });
    if (r.canceled) return [];
    return r.filePaths.map(addFileEx).filter(Boolean).map((x) => x.meta);
  });
  ipcMain.handle('scores:add-xml', (_e, payload) => addGeneratedXml(payload));
  ipcMain.handle('scores:import-desktop', () => {
    const folders = desktopScoreFolders();
    let added = 0;
    let already = 0;
    for (const f of folders) for (const file of scoreFilesIn(f)) {
      const r = addFileEx(file);
      if (r?.isNew) added++;
      else if (r) already++;
    }
    watchFolders();
    return { folders, count: added, already };
  });
  ipcMain.handle('scores:retry', (_e, id) => {
    // Se ve enseguida que vuelve a la cola (aunque haya otra conversión antes).
    const meta = T.readJson(path.join(entryDir(String(id)), 'meta.json'), null);
    if (meta) saveMeta({ ...meta, status: 'pending', error: null, progress: '' });
    enqueue(String(id));
    return true;
  });
  ipcMain.handle('scores:delete', async (_e, id) => {
    id = String(id);
    // Si se está convirtiendo, se para (Audiveris o Python tienen sus archivos abiertos).
    const q = queue.indexOf(id);
    if (q >= 0) queue.splice(q, 1);
    if (current?.id === id) current.child?.kill();
    for (let attempt = 0; ; attempt++) {
      try {
        fs.rmSync(entryDir(id), { recursive: true, force: true });
        break;
      } catch (e) {
        if (attempt >= 5) throw new Error('No se pudo borrar: algún archivo sigue abierto. Prueba otra vez en unos segundos.');
        await new Promise((r) => setTimeout(r, 400));
      }
    }
    T.broadcast('scores:changed', { id, deleted: true });
    return true;
  });
  ipcMain.handle('scores:reveal', (_e, id) => {
    const dir = id ? entryDir(id) : inboxDir();
    const original = id ? fs.readdirSync(dir).find((f) => f.startsWith('original')) : null;
    if (original) shell.showItemInFolder(path.join(dir, original));
    else void shell.openPath(dir);
    return true;
  });
  ipcMain.handle('scores:open-original', (_e, id) => {
    const dir = entryDir(id);
    const original = fs.readdirSync(dir).find((f) => f.startsWith('original'));
    if (original) void shell.openPath(path.join(dir, original));
    return true;
  });

  // Al arrancar: retomar lo que quedó a medias y vigilar las carpetas.
  app.whenReady().then(() => {
    for (const e of listEntries()) {
      const stale = e.status === 'failed' && e.converter !== CONVERTER_VERSION;
      if (e.status === 'pending' || e.status === 'converting' || stale) enqueue(e.id);
    }
    watchFolders();
  });
}

module.exports = { registerScores, importBytes };
