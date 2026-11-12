// Herramientas externas que usa iMelody (instaladas en %LOCALAPPDATA%\iMelody\tools) y utilidades
// comunes: lanzar procesos, leer .mxl (zip) y avisar a la ventana.
const { app, BrowserWindow } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const TOOLS_DIR = path.join(process.env.LOCALAPPDATA || app.getPath('userData'), 'iMelody', 'tools');
const AUDIVERIS = path.join(TOOLS_DIR, 'audiveris', 'Audiveris', 'Audiveris.exe');
const PYTHON = path.join(TOOLS_DIR, 'separator', 'Scripts', 'python.exe');

/** Las herramientas .py viajan sin empaquetar (asarUnpack): Python no puede leer dentro del asar. */
function toolScript(name) {
  return path.join(__dirname, 'tools', name).replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
}

/** Busca un ejecutable en el PATH y en los enlaces de winget. */
function findOnPath(exe) {
  const dirs = (process.env.PATH || '').split(path.delimiter);
  dirs.push(path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Links'));
  for (const d of dirs) {
    const candidate = path.join(d, exe);
    if (d && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function toolsStatus() {
  return {
    audiveris: fs.existsSync(AUDIVERIS),
    python: fs.existsSync(PYTHON),
    ffmpeg: !!findOnPath('ffmpeg.exe'),
    ytdlp: !!findOnPath('yt-dlp.exe'),
  };
}

/**
 * Lanza un proceso y espera a que termine. `onLine` recibe cada línea de salida (progreso).
 * Rechaza con el final de la salida de error si el código no es 0.
 */
function runTool(file, args, { onLine, timeoutMs = 30 * 60 * 1000, cwd, onSpawn } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { windowsHide: true, cwd, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' } });
    // Las herramientas (separar pistas, transcribir, leer partituras) van con prioridad baja: trabajan
    // igual, pero nunca le quitan fluidez a lo que haces en la app (medido: el karaoke daba tirones
    // mientras se rehacía el piano de las canciones en segundo plano).
    try {
      if (child.pid) require('os').setPriority(child.pid, require('os').constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      /* sin permiso para cambiarla: sigue con la normal */
    }
    // Quien lo lanza puede guardarse el proceso para cancelarlo (p. ej. al borrar lo que convierte).
    onSpawn?.(child);
    let out = '';
    let err = '';
    let partial = '';
    const feed = (chunk, isErr) => {
      const text = chunk.toString('utf8');
      if (isErr) err = (err + text).slice(-20000);
      else out += text;
      partial += text;
      const lines = partial.split(/\r|\n/);
      partial = lines.pop() ?? '';
      for (const l of lines) if (l.trim() && onLine) onLine(l);
    };
    child.stdout.on('data', (c) => feed(c, false));
    child.stderr.on('data', (c) => feed(c, true));
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('El proceso tardó demasiado y se canceló.'));
    }, timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(err.trim().split(/\r?\n/).slice(-3).join(' ') || `Terminó con código ${code}`));
    });
  });
}

/** Lee un .mxl (MusicXML comprimido, un zip) y devuelve el texto de la partitura. */
function readMxl(file) {
  const buf = fs.readFileSync(file);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('El .mxl no es un zip válido.');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let k = 0; k < count; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    entries.set(name, { method, compSize, local });
    p += 46 + nameLen + extraLen + commentLen;
  }
  const extract = (name) => {
    const e = entries.get(name);
    if (!e) return null;
    const n = buf.readUInt16LE(e.local + 26);
    const x = buf.readUInt16LE(e.local + 28);
    const data = buf.subarray(e.local + 30 + n + x, e.local + 30 + n + x + e.compSize);
    return (e.method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8');
  };
  const container = extract('META-INF/container.xml');
  const rootPath = container && /full-path="([^"]+)"/.exec(container)?.[1];
  const main = rootPath && entries.has(rootPath) ? rootPath : [...entries.keys()].find((k) => !k.startsWith('META-INF') && /\.(xml|musicxml)$/i.test(k));
  const text = main ? extract(main) : null;
  if (!text) throw new Error('El .mxl no contiene una partitura.');
  return text;
}

function broadcast(channel, payload) {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send(channel, payload);
}

function documentsDir(...parts) {
  const dir = path.join(app.getPath('documents'), 'iMelody', ...parts);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function safeName(name) {
  const clean = String(name ?? '')
    .replace(/[^\p{L}\p{N} _.()'-]/gu, '')
    .replace(/\s+/g, ' ')
    .replace(/\.+$/, '')
    .trim()
    .slice(0, 90);
  return clean || 'sin nombre';
}

/** Carpeta nueva y única dentro de `parent` para `name`. */
function uniqueDir(parent, name) {
  const base = safeName(name);
  let dir = path.join(parent, base);
  for (let i = 2; fs.existsSync(dir); i++) dir = path.join(parent, `${base} ${i}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
}

module.exports = {
  AUDIVERIS,
  PYTHON,
  TOOLS_DIR,
  toolScript,
  findOnPath,
  toolsStatus,
  runTool,
  readMxl,
  broadcast,
  documentsDir,
  safeName,
  uniqueDir,
  readJson,
  writeJson,
};
