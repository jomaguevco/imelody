// Proceso principal de Electron: abre una ventana que carga la app web ya
// compilada (apps/studio/dist, copiada a ./renderer). Sin servidor: file://.
const { app, BrowserWindow, Menu, shell, ipcMain, nativeImage, session, desktopCapturer } = require('electron');
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { registerScores } = require('./scores.cjs');
const { registerMedia } = require('./media.cjs');
const { registerBuddy, openBuddy, buddyWindow, setAppFront, buddyClosedAt } = require('./buddy.cjs');
/** Cuándo se cerró la ventana de iMelody (para saber qué fue lo último en cerrarse). */
let mainClosedAt = 0;

/** Registro de lo que pasa con las ventanas (en dyli-errors.log), para diagnosticar. */
const dbgLog = (m) => {
  try {
    fs.appendFileSync(path.join(app.getPath('userData'), 'dyli-errors.log'), `${new Date().toISOString()} main: ${m}\n`);
  } catch {
    /* sin registro */
  }
};
/** Saliendo de verdad (Salir en la bandeja): entonces no se queda Dyli en segundo plano. */
let quitting = false;
app.on('before-quit', () => {
  quitting = true;
});
const { registerAssistant } = require('./assistant.cjs');
const { registerPhoneMic } = require('./phonemic.cjs');

let mainWin = null;
/* Una sola iMelody: si ya está en segundo plano (Dyli en el escritorio) y la vuelves a abrir desde el menú Inicio, se
   trae su ventana (antes arrancaba otra copia entera, con otro Dyli). */
let openAppRef = null;
const firstInstance = app.requestSingleInstanceLock();
if (!firstInstance) app.quit();
else app.on('second-instance', () => openAppRef?.());

// Dyli puede hablar y escuchar sin que antes hayas hecho clic (al decir su nombre o con el atajo).
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// 18-nov: que Chromium nunca mueva volúmenes de Windows por su cuenta. Su control automático de ganancia «analógico»
// ajusta el volumen del dispositivo de captura; con la captura del sonido del PC (loopback) ese dispositivo es la
// salida, y el volumen de iMelody en el mezclador bajaba solo. Las capturas ya piden la señal sin procesar
// (studio/src/pcAudio.ts); esto es la red de seguridad (el control digital de ganancia sigue funcionando).
app.commandLine.appendSwitch('disable-features', 'WebRtcAllowInputVolumeAdjustment');

const IMAGE_LINE_DIRS = ['C:\\Program Files\\Image-Line', 'C:\\Program Files (x86)\\Image-Line'];
const FL_EXECUTABLES = ['FL64.exe', 'FL.exe'];

/** Icono de arrastre: 1×1 transparente (startDrag exige una imagen no vacía). */
const DRAG_ICON = nativeImage.createFromDataURL(
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
);

function run(file, args) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true }, (error, stdout) => resolve(error ? '' : stdout));
  });
}

/** Busca FL Studio: primero la ruta que registra el instalador, luego el disco. */
async function findFlStudio() {
  for (const hive of ['HKLM', 'HKCU']) {
    const out = await run('reg', ['query', `${hive}\\SOFTWARE\\Image-Line\\Shared\\Paths`, '/v', 'FL Studio']);
    const match = /FL Studio\s+REG_\w+\s+(.+\.exe)/i.exec(out);
    if (match && fs.existsSync(match[1].trim())) return match[1].trim();
  }
  for (const dir of IMAGE_LINE_DIRS) {
    if (!fs.existsSync(dir)) continue;
    const versions = fs
      .readdirSync(dir)
      .filter((d) => /^FL Studio \d/.test(d))
      .sort()
      .reverse();
    for (const version of versions) {
      for (const exe of FL_EXECUTABLES) {
        const candidate = path.join(dir, version, exe);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  return null;
}

async function isFlRunning() {
  const out = await run('tasklist', ['/FI', 'IMAGENAME eq FL64.exe', '/FO', 'CSV', '/NH']);
  return /FL64\.exe/i.test(out);
}

/** Todo lo exportado queda aquí: Documentos\iMelody. */
function exportDir() {
  const dir = path.join(app.getPath('documents'), 'iMelody');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function safeName(name) {
  const clean = String(name ?? '')
    .replace(/[^\p{L}\p{N} _.-]/gu, '')
    .replace(/\.+$/, '')
    .trim()
    .slice(0, 80);
  return clean || 'imelody';
}

/** Guarda sin pisar nunca un archivo anterior: "nombre.mid", "nombre 2.mid"... */
function saveMidi(bytes, name) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 14 || bytes.length > 20 * 1024 * 1024) {
    throw new Error('Datos MIDI no válidos.');
  }
  const base = safeName(name).replace(/\.mid$/i, '');
  const dir = exportDir();
  let target = path.join(dir, `${base}.mid`);
  for (let i = 2; fs.existsSync(target); i++) target = path.join(dir, `${base} ${i}.mid`);
  fs.writeFileSync(target, bytes);
  return target;
}

/** Carpeta de scripts del Piano Roll, según la ruta de datos que registra FL Studio. */
async function pianoRollScriptsDir() {
  const out = await run('reg', ['query', 'HKCU\\SOFTWARE\\Image-Line\\Shared\\Paths', '/v', 'Shared data']);
  const match = /Shared data\s+REG_\w+\s+(.+)/i.exec(out);
  const base = match ? match[1].trim() : path.join(app.getPath('documents'), 'Image-Line');
  return path.join(base, 'FL Studio', 'Settings', 'Piano roll scripts');
}

function registerIpc() {
  // Reescribe siempre el mismo archivo: FL Studio lo lee al lanzarlo desde el Piano Roll.
  ipcMain.handle('fl:update-script', async (_event, text) => {
    if (typeof text !== 'string' || text.length > 2 * 1024 * 1024) return { ok: false };
    try {
      const dir = await pianoRollScriptsDir();
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, 'iMelody.pyscript');
      fs.writeFileSync(target, text, 'utf8');
      return { ok: true, path: target };
    } catch (e) {
      return { ok: false, message: e.message };
    }
  });

  // Solo abre la ventana de Sonido de Windows: los cambios los haces tú.
  ipcMain.handle('system:open-sound-settings', () => {
    spawn('control', ['mmsys.cpl,,1'], { detached: true, stdio: 'ignore' }).unref();
  });

  ipcMain.handle('recording:save', (_event, bytes, name) => {
    if (!(bytes instanceof Uint8Array) || bytes.length < 44 || bytes.length > 200 * 1024 * 1024) {
      return { ok: false, message: 'Grabación no válida.' };
    }
    const dir = path.join(exportDir(), 'Muestras');
    fs.mkdirSync(dir, { recursive: true });
    const base = safeName(name);
    let target = path.join(dir, `${base}.wav`);
    for (let i = 2; fs.existsSync(target); i++) target = path.join(dir, `${base} ${i}.wav`);
    fs.writeFileSync(target, bytes);
    return { ok: true, path: target };
  });

  ipcMain.handle('fl:status', async () => {
    const flPath = await findFlStudio();
    return { installed: !!flPath, running: await isFlRunning(), path: flPath };
  });

  ipcMain.handle('midi:save', (_event, bytes, name) => {
    try {
      return { ok: true, path: saveMidi(bytes, name) };
    } catch (e) {
      return { ok: false, message: e.message };
    }
  });

  ipcMain.handle('fl:open', async (_event, bytes, name) => {
    let target;
    try {
      target = saveMidi(bytes, name);
    } catch (e) {
      return { ok: false, message: e.message };
    }

    // Con FL Studio abierto no le pasamos el archivo: podría sustituir tu proyecto.
    // Dejamos el MIDI listo para arrastrarlo y lo mostramos en el Explorador.
    if (await isFlRunning()) {
      shell.showItemInFolder(target);
      return {
        ok: true,
        mode: 'saved',
        path: target,
        message: 'FL Studio ya está abierto y no toqué tu proyecto. Arrastra el MIDI al Channel Rack.',
      };
    }

    const flPath = await findFlStudio();
    if (!flPath) {
      shell.showItemInFolder(target);
      return { ok: true, mode: 'saved', path: target, message: 'No encontré FL Studio. MIDI guardado.' };
    }
    const child = spawn(flPath, [target], { detached: true, stdio: 'ignore' });
    child.on('error', () => shell.showItemInFolder(target));
    child.unref();
    return { ok: true, mode: 'opened', path: target, message: 'Abriendo FL Studio con tu progresión…' };
  });

  // Arrastrar un archivo desde la app directamente a FL Studio.
  ipcMain.on('midi:drag', (event, filePath) => {
    const resolved = path.resolve(String(filePath));
    const inside = resolved.startsWith(exportDir() + path.sep);
    if (!inside || !resolved.toLowerCase().endsWith('.mid') || !fs.existsSync(resolved)) return;
    event.sender.startDrag({ file: resolved, icon: DRAG_ICON });
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#0c0a09',
    title: 'iMelody',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.cjs'),
      // Debe seguir escuchando la guitarra aunque FL Studio esté en primer plano.
      backgroundThrottling: false,
    },
  });

  // Abrir maximizada; se muestra ya con su tamaño final para que no dé un salto.
  win.once('ready-to-show', () => {
    win.maximize();
    win.show();
  });

  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWin = win;
  // Al cerrar la ventana, iMelody sigue en segundo plano con Dyli en el escritorio (para salir del todo:
  // icono de la bandeja → Salir). La ventana sí se cierra (no gasta memoria ni gráfica escondida).
  win.on('close', () => {
    dbgLog('close (saliendo=' + quitting + ')');
    if (quitting) return;
    const had = !!buddyWindow();
    openBuddy();
    const w = buddyWindow();
    const tell = () => w && !w.isDestroyed() && w.webContents.send('buddy:hotkey', 'background');
    if (w) had ? tell() : w.webContents.once('did-finish-load', () => setTimeout(tell, 1500));
  });
  // ¿La app está delante? Dyli viaja entre la barra de arriba de la app y la barra de tareas (buddy.cjs).
  win.on('focus', () => setAppFront(true));
  for (const ev of ['blur', 'minimize', 'hide']) win.on(ev, () => setAppFront(false));
  win.on('closed', () => {
    setAppFront(false);
    mainClosedAt = Date.now();
    if (mainWin === win) mainWin = null;
  });

  // Abrir enlaces externos en el navegador del sistema, no dentro de la app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

app.whenReady().then(() => {
  if (!firstInstance) return;
  // La página local solo necesita audio (guitarra y micro), MIDI y pantalla completa (el karaoke).
  const allowed = new Set(['media', 'midi', 'midiSysex', 'fullscreen']);
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(allowed.has(permission));
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));
  // Cantar juntos por Discord: el sonido del PC (donde llega la voz del amigo). En Windows,
  // «loopback» captura todo lo que suena; la app luego resta su propia canción. La imagen de la
  // pantalla no se usa (el navegador exige pedirla junto al audio): la página la descarta al momento.
  session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
    desktopCapturer
      .getSources({ types: ['screen'] })
      .then((sources) => callback(sources[0] ? { video: sources[0], audio: 'loopback' } : {}))
      .catch(() => callback({}));
  });

  registerIpc();
  registerScores();
  registerMedia();
  registerAssistant();
  registerPhoneMic();
  createWindow();
  // 18-nov: Dyli siempre está (capa del escritorio); con la app delante se va a su barra de arriba.
  setTimeout(() => openBuddy(), 2500);
  // Dyli puede abrir iMelody (o traerla delante) y llevarte a una sección.
  registerBuddy({
    mainWindow: () => mainWin,
    openApp: (openAppRef = (tab) => {
      if (!mainWin) createWindow();
      const w = mainWin;
      if (!w) return;
      if (w.isMinimized()) w.restore();
      w.show();
      w.focus();
      if (tab) {
        const send = () => w.webContents.send('app:goto', tab);
        if (w.webContents.isLoading()) w.webContents.once('did-finish-load', () => setTimeout(send, 800));
        else send();
      }
    }),
  });
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// Si lo último que se cerró fue la ventana de iMelody, la app sigue en segundo plano con Dyli en el escritorio.
// Se sale de verdad con «Salir» en la bandeja o al guardar a Dyli sin la ventana abierta.
app.on('window-all-closed', () => {
  dbgLog(`todas las ventanas cerradas (saliendo=${quitting}, Dyli cerrado después=${buddyClosedAt() > mainClosedAt})`);
  // ¿Lo último en cerrarse fue Dyli (lo guardaste)? Entonces se sale.
  if (quitting || buddyClosedAt() > mainClosedAt) {
    if (process.platform !== 'darwin') app.quit();
    return;
  }
  openBuddy();
  const w = buddyWindow();
  if (w) w.webContents.once('did-finish-load', () => setTimeout(() => !w.isDestroyed() && w.webContents.send('buddy:hotkey', 'background'), 1500));
});
