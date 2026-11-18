// Dyli en el escritorio: una ventana pequeña, transparente y siempre encima, fuera de la app.
// Carga la misma página que iMelody con «#dyli» (la página dibuja solo a Dyli y su panel).
// - Las zonas vacías dejan pasar los clics al programa de detrás (la página avisa cuando el ratón
//   está sobre algo suyo).
// - Se arrastra cogiendo a Dyli; recuerda dónde lo dejaste y si estaba fuera al cerrar.
// - Un icono en la bandeja del sistema para mostrarlo, abrir iMelody o salir.
const { app, BrowserWindow, ipcMain, screen, Tray, Menu, nativeImage, clipboard, globalShortcut } = require('electron');
const fs = require('fs');
const path = require('path');

const W = 300;
const H = 580;
/** Atajo global: grabar una idea desde cualquier programa (aunque iMelody no esté delante). */
const RECORD_HOTKEY = 'CommandOrControl+Alt+R';
/** Atajo global: hablarle a Dyli. */
const TALK_HOTKEY = 'CommandOrControl+Alt+D';
let win = null;
/** Cuándo se cerró por última vez la ventana de Dyli. */
let closedAt = 0;
let tray = null;
let hooks = { openApp: () => {} };

const statePath = () => path.join(app.getPath('userData'), 'dyli.json');
function readState() {
  try {
    return JSON.parse(fs.readFileSync(statePath(), 'utf8'));
  } catch {
    return {};
  }
}
function writeState(patch) {
  try {
    fs.writeFileSync(statePath(), JSON.stringify({ ...readState(), ...patch }));
  } catch {
    /* sin guardar: no pasa nada */
  }
}

/** Una posición dentro de alguna pantalla (si desconectaste un monitor, vuelve a la principal). */
function placement() {
  const s = readState();
  if (Number.isFinite(s.x) && Number.isFinite(s.y)) {
    // Si la ventana cambió de alto, se conserva dónde estaba su borde de abajo (donde se apoya Dyli).
    s.y += (Number.isFinite(s.h) ? s.h : 380) - H;
    const inside = screen.getAllDisplays().some((d) => {
      const a = d.workArea;
      return s.x + W / 2 > a.x && s.x + W / 2 < a.x + a.width && s.y + H / 2 > a.y && s.y + H / 2 < a.y + a.height;
    });
    if (inside) return { x: s.x, y: s.y };
  }
  const a = screen.getPrimaryDisplay().workArea;
  return { x: a.x + a.width - W - 24, y: a.y + a.height - H };
}

function makeTray() {
  if (tray) return;
  const icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.png')).resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip('Dyli · iMelody');
  tray.on('click', () => win && win.showInactive());
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Abrir iMelody', click: () => hooks.openApp() },
      { label: 'Guardar a Dyli', click: () => closeBuddy() },
      { type: 'separator' },
      { label: 'Salir', click: () => app.quit() },
    ]),
  );
}

function openBuddy() {
  if (win && !win.isDestroyed()) {
    win.showInactive();
    return;
  }
  const { x, y } = placement();
  win = new BrowserWindow({
    x,
    y,
    width: W,
    height: H,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    title: 'Dyli',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.cjs'),
      backgroundThrottling: false,
    },
  });
  // Por encima de las ventanas normales (también de FL Studio o del navegador).
  win.setAlwaysOnTop(true, 'floating');
  win.setIgnoreMouseEvents(true, { forward: true });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'), { hash: 'dyli' });
  win.once('ready-to-show', () => win && win.showInactive());
  win.on('moved', () => {
    if (!win) return;
    const [bx, by] = win.getPosition();
    writeState({ x: bx, y: by, h: H });
  });
  win.on('closed', () => {
    closedAt = Date.now();
    win = null;
    if (tray) tray.destroy();
    tray = null;
  });
  writeState({ open: true });
  makeTray();
}

/* 17-nov: los atajos se registran UNA vez y van a donde esté Dyli: con la app abierta, a Dyli de la app; con la app
   cerrada, al del escritorio (antes solo existían mientras estaba abierta la ventana del escritorio). */
function sendHotkey(what) {
  const target = win && !win.isDestroyed() ? win : hooks.mainWindow?.();
  if (!target || target.isDestroyed()) return;
  if (target === win) win.showInactive();
  target.webContents.send('buddy:hotkey', what);
}
function registerHotkeys() {
  try {
    globalShortcut.register(RECORD_HOTKEY, () => sendHotkey('record'));
  } catch {
    /* otro programa ya usa el atajo: se graba con el botón */
  }
  try {
    globalShortcut.register(TALK_HOTKEY, () => sendHotkey('talk'));
  } catch {
    /* ocupado: se le habla con el botón */
  }
}

/** Con la app abierta, Dyli vive en ella: la ventana del escritorio se cierra sin más (no cuenta como «guardarlo»). */
function hideBuddy() {
  if (win && !win.isDestroyed()) win.close();
}

function closeBuddy() {
  writeState({ open: false });
  if (win && !win.isDestroyed()) win.close();
}

/** Arrastre en curso: la posición con decimales (ver «buddy:move»). */
let drag = null;
let dragTimer = null;

function registerBuddy(options) {
  hooks = { ...hooks, ...options };
  ipcMain.handle('buddy:toggle', () => {
    if (win && !win.isDestroyed()) closeBuddy();
    else openBuddy();
    return !!(win && !win.isDestroyed()) && readState().open === true;
  });
  ipcMain.handle('buddy:is-open', () => !!(win && !win.isDestroyed()));
  ipcMain.on('buddy:close', () => closeBuddy());
  // El enlace copiado (para llevar a iMelody el vídeo de YouTube que estás viendo).
  ipcMain.handle('buddy:clipboard', () => {
    const t = clipboard.readText().trim();
    return /^https?:\/\/\S+$/i.test(t) ? t : null;
  });
  ipcMain.on('buddy:open-app', (_e, tab) => hooks.openApp(typeof tab === 'string' ? tab : undefined));
  // La página dice si el ratón está sobre algo suyo; si no, los clics atraviesan la ventana.
  ipcMain.on('buddy:interactive', (e, on) => {
    if (win && e.sender === win.webContents) win.setIgnoreMouseEvents(!on, { forward: true });
  });
  // Arrastrar a Dyli: la página manda cuánto se movió el ratón (en la pantalla).
  ipcMain.on('buddy:move', (e, dx, dy) => {
    if (!win || e.sender !== win.webContents) return;
    // La posición del arrastre se lleva con decimales aquí (leerla de la ventana en cada paso la redondeaba y, con el
    // escalado al 125 %, Dyli se iba desplazando solo); se vuelve a leer al empezar cada arrastre.
    if (!drag) {
      const [bx, by] = win.getPosition();
      drag = { x: bx, y: by };
    }
    drag.x += Number(dx || 0);
    drag.y += Number(dy || 0);
    clearTimeout(dragTimer);
    dragTimer = setTimeout(() => (drag = null), 400);
    // Con el tamaño fijo en cada movimiento: en Windows con escalado (125 %), setPosition en una ventana transparente
    // la hacía crecer un píxel cada vez y, al arrastrar a Dyli, la ventana (y la tarjeta de la canción) se agrandaba.
    win.setBounds({ x: Math.round(drag.x), y: Math.round(drag.y), width: W, height: H });
  });
  // Con la app abierta Dyli está dentro de ella: la ventana del escritorio solo se abre al cerrar la app.
  registerHotkeys();
}

const buddyWindow = () => (win && !win.isDestroyed() ? win : null);

module.exports = { registerBuddy, openBuddy, closeBuddy, hideBuddy, buddyWindow, buddyClosedAt: () => closedAt };
