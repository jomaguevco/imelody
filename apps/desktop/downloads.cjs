// Descargar partituras, tablaturas y letras con acordes.
//
// Fuentes:
//  - Partituras: Mutopia Project (dominio público y Creative Commons; PDF o MIDI exacto de la
//    partitura) y el corpus de music21 (sin internet, MusicXML). IMSLP, CPDL y MuseScore piden
//    CAPTCHA o cuenta: se abren en el navegador y lo que bajes se suelta en «Añadir aquí».
//  - Cualquier enlace directo: PDF, MusicXML/MXL, MIDI, imagen, Guitar Pro (.gp3/.gp4/.gp5),
//    ChordPro o texto. De una página web se toman sus bloques de texto preformateado (donde casi
//    todas las webs ponen tablaturas y cifrados) y los enlaces a archivos que tenga.
//  - Letras: LRCLIB (libre, sin clave), para ponerles tú los acordes.
//
// Lo que se baja se guarda en la biblioteca de siempre: partituras en
// Documentos\iMelody\Partituras\Añadir aquí\Descargadas…, con su FUENTES.txt (de dónde salió y
// con qué licencia). Las tablaturas y los cifrados vuelven a la página, que los guarda en
// Tablaturas y en Canciones con acordes. No se envía nada del usuario: solo lo que busca.
const { dialog, ipcMain, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const T = require('./tools.cjs');
const scores = require('./scores.cjs');
const lyrics = require('./lyricsOnline.cjs');

const USER_AGENT = 'iMelody/0.2 (aplicación de escritorio)';
const MAX_BYTES = 30 * 1024 * 1024;
const MUTOPIA = 'https://www.mutopiaproject.org/cgibin/make-table.cgi';

const SCORE_EXT = ['.pdf', '.mxl', '.musicxml', '.xml', '.mid', '.midi', '.png', '.jpg', '.jpeg', '.tif', '.tiff'];
const GP_EXT = ['.gp3', '.gp4', '.gp5'];
const NEWER_GP_EXT = ['.gp', '.gpx', '.gp6', '.gp7'];
const TEXT_EXT = ['.txt', '.cho', '.chopro', '.chordpro', '.crd', '.pro', '.tab', '.chord'];

/** Dónde caen las partituras descargadas (dentro de la bandeja vigilada, como los lotes de antes). */
const downloadsDir = (...parts) => {
  const dir = path.join(T.documentsDir('Partituras', 'Añadir aquí'), ...parts);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

/* ---------------- Red ---------------- */

function checkUrl(raw) {
  let u;
  try {
    u = new URL(String(raw).trim());
  } catch {
    throw new Error('Ese enlace no es válido.');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Solo se pueden descargar enlaces http o https.');
  return u;
}

/** Descarga con tiempo y tamaño máximos. Devuelve los bytes, el tipo y el nombre que trae. */
async function download(url, { timeoutMs = 30000 } = {}) {
  const u = checkUrl(url);
  let res;
  try {
    res = await fetch(u, { headers: { 'User-Agent': USER_AGENT, Accept: '*/*' }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new Error(e?.name === 'TimeoutError' ? 'La descarga tardó demasiado.' : 'No hay conexión o el sitio no responde.');
  }
  if (res.status === 403 || res.status === 401) throw new Error('Ese sitio no deja descargar sin entrar con tu cuenta o resolver un CAPTCHA: ábrelo en el navegador, descárgalo y suéltalo en «Añadir aquí».');
  if (!res.ok) throw new Error(`El sitio respondió ${res.status}.`);
  const declared = Number(res.headers.get('content-length')) || 0;
  if (declared > MAX_BYTES) throw new Error('El archivo es demasiado grande (más de 30 MB).');
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error('El archivo es demasiado grande (más de 30 MB).');
    chunks.push(Buffer.from(chunk));
  }
  const disposition = res.headers.get('content-disposition') || '';
  const named = /filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?/i.exec(disposition);
  const name = named ? decodeURIComponent(named[1] || named[2]) : decodeURIComponent(path.basename(new URL(res.url).pathname) || '');
  return { bytes: Buffer.concat(chunks), type: (res.headers.get('content-type') || '').toLowerCase(), name, finalUrl: res.url };
}

/** La extensión de lo descargado: la del nombre o, si no trae, la que dice su tipo o su contenido. */
function extensionOf({ name, type, bytes }) {
  const ext = path.extname(name || '').toLowerCase();
  if (ext && [...SCORE_EXT, ...GP_EXT, ...NEWER_GP_EXT, ...TEXT_EXT, '.html', '.htm'].includes(ext)) return ext;
  const head = bytes.subarray(0, 512).toString('latin1');
  if (head.startsWith('%PDF')) return '.pdf';
  if (head.startsWith('MThd')) return '.mid';
  if (head.startsWith('PK')) return '.mxl';
  if (/FICHIER GUITAR PRO v3/.test(head)) return '.gp3';
  if (/FICHIER GUITAR PRO v4/.test(head)) return '.gp4';
  if (/FICHIER GUITAR PRO v5/.test(head)) return '.gp5';
  if (/<score-partwise|<score-timewise/.test(bytes.subarray(0, 4096).toString('utf8'))) return '.musicxml';
  if (type.includes('pdf')) return '.pdf';
  if (type.includes('midi')) return '.mid';
  if (type.includes('image/png')) return '.png';
  if (type.includes('image/jpeg')) return '.jpg';
  if (type.includes('html')) return '.html';
  if (type.startsWith('text/')) return '.txt';
  return ext || '';
}

/** Texto en su codificación (UTF-8 o, si no lo es, Latin-1/Windows-1252: muchas webs de cifrados antiguas). */
function decodeText(bytes, type = '') {
  const declared = /charset=([\w-]+)/i.exec(type)?.[1]?.toLowerCase();
  const utf8 = bytes.toString('utf8');
  if (declared && declared !== 'utf-8' && declared !== 'utf8') {
    try {
      return new TextDecoder(declared).decode(bytes);
    } catch {
      /* codificación desconocida: se prueba UTF-8 */
    }
  }
  return utf8.includes('�') ? new TextDecoder('windows-1252').decode(bytes) : utf8;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ntilde: 'ñ', Ntilde: 'Ñ', aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', uuml: 'ü', Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú', iexcl: '¡', iquest: '¿' };
const decodeEntities = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) =>
    e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e] ?? m,
  );
const stripTags = (s) => decodeEntities(s.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''));

/**
 * De una página web: su título, sus bloques preformateados (tablaturas, cifrados) y los enlaces a
 * archivos de partitura o tablatura. Nada específico de ningún sitio.
 */
function readPage(html, baseUrl) {
  const title = stripTags(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').replace(/\s+/g, ' ').trim();
  const blocks = [...html.matchAll(/<pre[^>]*>([\s\S]*?)<\/pre>/gi)].map((m) => stripTags(m[1]).replace(/\r/g, '')).filter((t) => t.trim().length > 20);
  const links = [];
  const seen = new Set();
  for (const m of html.matchAll(/<a\s[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let href;
    try {
      href = new URL(decodeEntities(m[1]), baseUrl).toString();
    } catch {
      continue;
    }
    const ext = path.extname(new URL(href).pathname).toLowerCase();
    if (![...SCORE_EXT.filter((e) => !['.png', '.jpg', '.jpeg', '.xml'].includes(e)), ...GP_EXT, '.cho', '.chordpro', '.crd'].includes(ext) || seen.has(href)) continue;
    seen.add(href);
    links.push({ url: href, label: stripTags(m[2]).replace(/\s+/g, ' ').trim().slice(0, 80) || path.basename(new URL(href).pathname), ext });
    if (links.length >= 40) break;
  }
  return { title, text: blocks.sort((a, b) => b.length - a.length).slice(0, 3).join('\n\n'), links };
}

/* ---------------- Mutopia ---------------- */

async function searchMutopia(query, page = 0) {
  const params = new URLSearchParams({ searchingfor: query, ...(page ? { startat: String(page * 10) } : {}) });
  const { bytes } = await download(`${MUTOPIA}?${params}`, { timeoutMs: 15000 });
  const html = bytes.toString('utf8');
  const results = [];
  for (const block of html.split('<table class="table-bordered result-table">').slice(1)) {
    const table = block.split('</table>')[0];
    const cells = [...table.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => stripTags(m[1]).replace(/\s+/g, ' ').trim());
    const link = (re) => new RegExp(`href="(https?://[^"]+${re})"`, 'i').exec(table)?.[1] ?? null;
    const id = /piece-info\.cgi\?id=(\d+)/.exec(table)?.[1];
    const instrument = cells.find((c) => /^for /i.test(c))?.replace(/^for /i, '') ?? '';
    const license = cells.find((c) => /public domain|creative commons|cc[- ]by/i.test(c)) ?? '';
    results.push({
      source: 'mutopia',
      title: cells[0] ?? 'Sin título',
      composer: (cells[1] ?? '').replace(/^by\s+/i, ''),
      opus: cells[2] && cells[2] !== ' ' ? cells[2] : '',
      instrument,
      style: cells[6] ?? '',
      license,
      page: id ? `https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=${id}` : null,
      preview: link('-preview\\.png'),
      formats: [
        ...(link('\\.mid') ? [{ format: 'midi', url: link('\\.mid') }] : []),
        ...(link('-a4\\.pdf') ? [{ format: 'pdf', url: link('-a4\\.pdf') }] : link('-let\\.pdf') ? [{ format: 'pdf', url: link('-let\\.pdf') }] : []),
      ],
    });
  }
  return { results, more: /startat=\d+[^"]*">Next/i.test(html) };
}

/* ---------------- Corpus de music21 ---------------- */

async function pythonTool(args, timeoutMs = 120000) {
  if (!T.toolsStatus().python) throw new Error('Falta Python en la carpeta de herramientas de iMelody.');
  let out;
  try {
    out = await T.runTool(T.PYTHON, ['-I', T.toolScript('score_tools.py'), ...args], { timeoutMs });
  } catch {
    throw new Error('La herramienta de partituras falló (¿falta music21 en la carpeta de herramientas?).');
  }
  const result = JSON.parse(out.trim().split(/\r?\n/).pop());
  if (result.error === 'missing-guitarpro') {
    throw new Error('Para leer Guitar Pro falta un componente. Instálalo una vez con: "%LOCALAPPDATA%\\iMelody\\tools\\separator\\Scripts\\python.exe" -m pip install PyGuitarPro');
  }
  if (result.error) throw new Error(result.error);
  return result;
}

const searchCorpus = async (query) => (await pythonTool(['corpus-search', query])).results.map((r) => ({ source: 'corpus', ...r, license: 'Corpus de music21 (libre)', formats: [{ format: 'musicxml' }] }));

/* ---------------- Guardar en la biblioteca ---------------- */

const SOURCE_FOLDER = { mutopia: 'Mutopia', corpus: 'Corpus music21', link: 'De enlaces' };
const SOURCE_NAME = { mutopia: 'Mutopia Project', corpus: 'Corpus de music21', link: 'Enlace' };

/** Anota en el FUENTES.txt de la carpeta de dónde salió cada archivo (como los lotes anteriores). */
function noteSource(dir, file, item) {
  const lines = [
    `* ${path.basename(file)}`,
    `    ${SOURCE_NAME[item.source] ?? item.source} — ${item.title}${item.composer ? ` · ${item.composer}` : ''}`,
    item.page ? `    Página: ${item.page}` : '',
    item.url ? `    Archivo: ${item.url}` : item.path ? `    Corpus: ${item.path}${item.number ? ` n.º ${item.number}` : ''}` : '',
    item.license ? `    Licencia/estado: ${item.license}` : '    Licencia/estado: la que indique el sitio de origen',
    `    Descargado: ${new Date().toLocaleDateString('es-ES')}`,
    '',
  ].filter((l) => l !== '');
  const notes = path.join(dir, 'FUENTES.txt');
  if (!fs.existsSync(notes)) fs.writeFileSync(notes, `FUENTES — ${path.basename(dir)}\nDescargado con iMelody. De dónde salió cada archivo y con qué licencia.\n\n`, 'utf8');
  fs.appendFileSync(notes, lines.join('\n') + '\n\n', 'utf8');
}

/** Nombre de archivo para una obra: «Compositor - Título». */
function fileTitle(item) {
  const composer = String(item.composer || '').replace(/\s*\(.*?\)\s*/g, ' ').trim();
  const last = composer.split(/\s+/).pop();
  return T.safeName(last && !String(item.title).includes(last) ? `${last} - ${item.title}` : item.title) || 'Partitura';
}

function uniqueFile(dir, base, ext) {
  let file = path.join(dir, base + ext);
  for (let i = 2; fs.existsSync(file); i++) file = path.join(dir, `${base} ${i}${ext}`);
  return file;
}

/** Guarda una partitura descargada y la pasa a la biblioteca (que la convierte sola). */
function storeScore(item, bytes, ext) {
  const dir = downloadsDir(item.source === 'link' ? 'Descargadas de enlaces' : 'Descargadas (dominio público)', SOURCE_FOLDER[item.source] ?? 'Otras');
  const file = uniqueFile(dir, fileTitle(item), ext);
  // Si ya se bajó antes (mismo contenido), no se guarda otra copia.
  const r = scores.importBytes(bytes, file, { sourceUrl: item.page || item.url || null, license: item.license || null, downloadedFrom: item.source });
  if (r.isNew) noteSource(dir, file, item);
  return r.meta;
}

async function getScore(item) {
  const format = item.format;
  if (item.source === 'corpus') {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'imelody-corpus-'));
    try {
      const out = path.join(tmp, 'obra.musicxml');
      await pythonTool(['corpus-export', String(item.path), item.number == null ? '-' : String(item.number), out]);
      return storeScore(item, fs.readFileSync(out), '.musicxml');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  const url = String(item.url || '');
  // Solo enlaces de Mutopia para lo que viene de su búsqueda.
  if (item.source === 'mutopia' && !/^https:\/\/www\.mutopiaproject\.org\//.test(url)) throw new Error('Enlace no válido.');
  const got = await download(url);
  const ext = extensionOf(got);
  if (format === 'midi' || ext === '.mid' || ext === '.midi') return storeScore(item, got.bytes, '.mid');
  if (!SCORE_EXT.includes(ext)) throw new Error('Lo descargado no es una partitura.');
  return storeScore(item, got.bytes, ext);
}

/* ---------------- Tablaturas y cifrados ---------------- */

async function readGp(bytes, ext) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'imelody-gp-'));
  try {
    const file = path.join(tmp, `tab${ext}`);
    fs.writeFileSync(file, bytes);
    return await pythonTool(['gp', file], 60000);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Lo que hay en un archivo descargado o elegido: partitura (ya guardada), Guitar Pro, texto o página. */
async function classify({ bytes, type, name, url }) {
  const ext = extensionOf({ bytes, type, name });
  const title = path.basename(name || '', path.extname(name || '')).replace(/[_+]/g, ' ').trim();
  if (NEWER_GP_EXT.includes(ext)) throw new Error('Ese Guitar Pro es de la versión 6 o posterior (.gp/.gpx): ábrelo en Guitar Pro o TuxGuitar y expórtalo como .gp5, o como MusicXML para Partituras.');
  if (GP_EXT.includes(ext)) return { kind: 'gp', title, gp: await readGp(bytes, ext) };
  if (ext === '.html' || ext === '.htm') {
    const page = readPage(decodeText(bytes, type), url || 'https://localhost/');
    return { kind: 'page', title: page.title || title, text: page.text, links: page.links };
  }
  if (TEXT_EXT.includes(ext) || (!ext && type.startsWith('text/'))) return { kind: 'text', title, text: decodeText(bytes, type), ext };
  if (SCORE_EXT.includes(ext)) {
    if (ext === '.xml' && !/<score-(partwise|timewise)/.test(bytes.subarray(0, 8192).toString('utf8'))) throw new Error('Ese XML no es una partitura MusicXML.');
    return { kind: 'score', meta: storeScore({ source: 'link', title: title || 'Partitura', url }, bytes, ext === '.midi' ? '.mid' : ext) };
  }
  throw new Error('No sé qué hacer con ese archivo. Formatos: PDF, MusicXML/MXL, MIDI, imagen, Guitar Pro 3-5, ChordPro o texto.');
}

/* ---------------- Búsquedas en el navegador (sitios sin descarga directa) ---------------- */

const BROWSER_SEARCH = {
  imslp: (q) => `https://imslp.org/index.php?title=Special:Search&search=${encodeURIComponent(q)}`,
  musescore: (q) => `https://musescore.com/sheetmusic?text=${encodeURIComponent(q)}`,
  cpdl: (q) => `https://www.cpdl.org/wiki/index.php?search=${encodeURIComponent(q)}`,
  songsterr: (q) => `https://www.songsterr.com/?pattern=${encodeURIComponent(q)}`,
  ultimateguitar: (q) => `https://www.ultimate-guitar.com/search.php?search_type=title&value=${encodeURIComponent(q)}`,
  cifraclub: (q) => `https://www.cifraclub.com/?q=${encodeURIComponent(q)}`,
  lacuerda: (q) => `https://acordes.lacuerda.net/busca.php?exp=${encodeURIComponent(q)}`,
};

function registerDownloads() {
  ipcMain.handle('dl:search-scores', async (_e, query, page = 0) => {
    const q = String(query ?? '').trim().slice(0, 120);
    if (!q) return { results: [], more: false, errors: [] };
    const errors = [];
    const [mut, corpus] = await Promise.all([
      searchMutopia(q, Number(page) || 0).catch((e) => (errors.push(`Mutopia: ${e.message}`), { results: [], more: false })),
      page ? Promise.resolve([]) : searchCorpus(q).catch((e) => (errors.push(`Corpus: ${e.message}`), [])),
    ]);
    return { results: [...mut.results, ...corpus], more: mut.more, errors };
  });
  ipcMain.handle('dl:get-score', (_e, item) => getScore(item ?? {}));
  ipcMain.handle('dl:fetch-url', async (_e, url) => {
    const got = await download(url);
    return classify({ ...got, url: got.finalUrl });
  });
  ipcMain.handle('dl:pick-file', async () => {
    const r = await dialog.showOpenDialog({
      title: 'Abrir tablatura, cifrado o partitura',
      properties: ['openFile'],
      filters: [
        { name: 'Tablaturas, cifrados y partituras', extensions: [...GP_EXT, ...TEXT_EXT, ...SCORE_EXT].map((e) => e.slice(1)) },
        { name: 'Todos los archivos', extensions: ['*'] },
      ],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const file = r.filePaths[0];
    if (fs.statSync(file).size > MAX_BYTES) throw new Error('El archivo es demasiado grande (más de 30 MB).');
    return classify({ bytes: fs.readFileSync(file), type: '', name: path.basename(file), url: null });
  });
  ipcMain.handle('dl:lyrics', async (_e, query) => {
    const artist = String(query?.artist ?? '').trim().slice(0, 120);
    const track = String(query?.track ?? '').trim().slice(0, 160);
    if (!track) throw new Error('Escribe al menos el título de la canción.');
    const { match } = await lyrics.searchExact({ artist, track, duration: 0 });
    if (!match) return null;
    const text = match.plainLyrics || String(match.syncedLyrics || '').replace(/^\[[\d:.]+\]\s?/gm, '');
    return { title: match.trackName, artist: match.artistName, album: match.albumName, text };
  });
  ipcMain.handle('dl:open-search', (_e, site, query) => {
    const make = BROWSER_SEARCH[String(site)];
    if (!make) return false;
    void shell.openExternal(make(String(query ?? '').trim().slice(0, 120)));
    return true;
  });
  ipcMain.handle('dl:open-inbox', () => {
    void shell.openPath(T.documentsDir('Partituras', 'Añadir aquí'));
    return true;
  });
  /** Guardar en disco un texto hecho en la app (cifrado en ChordPro o texto, tablatura). */
  ipcMain.handle('dl:save-text', async (_e, name, text, ext) => {
    const safeExt = ['txt', 'cho', 'chordpro'].includes(String(ext)) ? String(ext) : 'txt';
    const r = await dialog.showSaveDialog({
      title: 'Guardar',
      defaultPath: path.join(require('electron').app.getPath('documents'), `${T.safeName(name) || 'cancion'}.${safeExt}`),
      filters: [{ name: safeExt === 'txt' ? 'Texto' : 'ChordPro', extensions: [safeExt] }],
    });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, String(text ?? ''), 'utf8');
    return r.filePath;
  });
}

module.exports = { registerDownloads, readPage, extensionOf };
