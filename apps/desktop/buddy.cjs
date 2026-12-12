// Dyli en el escritorio: una ventana pequeña, transparente y siempre encima, fuera de la app.
// Carga la misma página que iMelody con «#dyli» (la página dibuja solo a Dyli y su panel).
// - Las zonas vacías dejan pasar los clics al programa de detrás (la página avisa cuando el ratón
//   está sobre algo suyo).
// - Se arrastra cogiendo a Dyli; recuerda dónde lo dejaste y si estaba fuera al cerrar.
// - Un icono en la bandeja del sistema para mostrarlo, abrir iMelody o salir.
const { app, BrowserWindow, ipcMain, screen, Tray, Menu, nativeImage, clipboard, globalShortcut } = require('electron');
const fs = require('fs');
const path = require('path');

/* 18-nov («que repose justo arriba de la barra de tareas, que no desaparezca del escritorio» + fluidez): la ventana de
   Dyli ya no es una cajita que se mueve por la pantalla, sino una capa transparente del tamaño del área de trabajo
   (todo menos la barra de tareas) que deja pasar los clics salvo sobre Dyli y su panel. Dyli se mueve DENTRO de la
   página (transform, con decimales, a la frecuencia de la pantalla): la ventana nunca se mueve. W y H son la caja de
   Dyli dentro de la página. */
const W = 300;
const H = 672; // 580 + 92 de margen abajo para que el slime no se corte (ver .dyli-desk padding-bottom)
/** ¿La app está delante? (entonces Dyli vive en su barra de arriba) y dónde está su sitio allí (pantalla). */
const front = { app: false, slot: null };
/** Atajo global: grabar una idea desde cualquier programa (aunque iMelody no esté delante). */
/** Igual que LYRA_ENABLED en apps/studio/src/mascot/lyra.ts. */
const LYRA_ENABLED = false;
const RECORD_HOTKEY = 'CommandOrControl+Alt+R';
/** Atajo global: hablarle a Dyli. */
const TALK_HOTKEY = 'CommandOrControl+Alt+D';
let win = null;
const NO_DESK_LAYER = true;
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
  tray.setToolTip('Lyra · iMelody');
  tray.on('click', () => win && win.showInactive());
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Abrir iMelody', click: () => hooks.openApp() },
      { label: 'Guardar a Lyra', click: () => closeBuddy() },
      { type: 'separator' },
      { label: 'Salir', click: () => app.quit() },
    ]),
  );
}

function layerDisplay() {
  return win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay();
}
/* 18-nov: la capa cubre la pantalla ENTERA (también la barra de tareas): Dyli se apoya encima de la barra sin que su
   base ni su brillo se corten en el borde (antes la capa acababa justo ahí y parecía meterse detrás). Los clics la
   atraviesan, así que la barra se sigue usando igual. */
function layerBounds() {
  return layerDisplay().bounds;
}
function openBuddy() {
  // Lyra vive SOLO dentro de iMelody: esta capa del escritorio ya no se abre nunca, la pida quien la pida.
  if (NO_DESK_LAYER) return;
  if (win && !win.isDestroyed()) {
    win.showInactive();
    return;
  }
  const a = layerBounds();
  win = new BrowserWindow({
    x: a.x,
    y: a.y,
    width: a.width,
    height: a.height,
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
    title: 'Lyra',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.cjs'),
      backgroundThrottling: false,
    },
  });
  // Por encima de las ventanas normales (también de FL Studio o del navegador).
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setIgnoreMouseEvents(true, { forward: true });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'), { hash: 'dyli' });
  win.once('ready-to-show', () => {
    if (!win) return;
    win.showInactive();
    // Windows recorta al crearla las ventanas que tapan la barra de tareas: se vuelve a poner del tamaño de la pantalla.
    const b = layerBounds();
    win.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
  });
  // Si cambia la pantalla (resolución, barra de tareas), la capa se ajusta.
  const fit = () => {
    if (!win || win.isDestroyed()) return;
    const b = layerBounds();
    win.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
  };
  screen.on('display-metrics-changed', fit);
  // La barra de tareas también es «siempre encima»: al hacer clic en ella pasaba por delante de Dyli. Cada poco, la
  // capa se vuelve a poner arriba (sin robar el foco).
  const keepTop = setInterval(() => {
    if (win && !win.isDestroyed() && win.isVisible()) win.moveTop();
  }, 1500);
  win.on('closed', () => clearInterval(keepTop));
  win.on('closed', () => {
    screen.removeListener('display-metrics-changed', fit);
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
  // Lyra apagada por ahora (apps/studio/src/mascot/lyra.ts): Ctrl+Alt+R y Ctrl+Alt+D no se reservan.
  if (!LYRA_ENABLED) return;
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

/* Paseo por el escritorio (18-nov): lo calcula la página en cada fotograma (desk/useDrift.ts; antes iba aquí con
   setInterval y en Windows los temporizadores van a saltos de 15,6 ms: la ventana avanzaba a trompicones). Aquí solo se
   coloca la ventana donde pide y se le dice el área de trabajo y dónde está el ratón. */
const ORB_FROM_BOTTOM = 92 + 42; // centro del orbe desde el borde de abajo de la ventana (margen del slime + medio orbe)
const driftState = { home: null, setAt: 0 };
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
    dragTimer = setTimeout(() => {
      // Donde lo sueltas es su nueva casa; vuelve a pasear desde ahí.
      if (drag) driftState.home = { x: Math.round(drag.x), y: Math.round(drag.y) };
      drag = null;
    }, 400);
    // Con el tamaño fijo en cada movimiento: en Windows con escalado (125 %), setPosition en una ventana transparente
    // la hacía crecer un píxel cada vez y, al arrastrar a Dyli, la ventana (y la tarjeta de la canción) se agrandaba.
    win.setBounds({ x: Math.round(drag.x), y: Math.round(drag.y), width: W, height: H });
  });
  // Paseo (desk/useDrift.ts): la página pide la posición en cada fotograma.
  ipcMain.on('buddy:setpos', (e, x, y) => {
    if (!win || e.sender !== win.webContents || drag) return;
    const nx = Math.round(Number(x)), ny = Math.round(Number(y));
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;
    driftState.setAt = Date.now();
    win.setBounds({ x: nx, y: ny, width: W, height: H });
  });
  ipcMain.handle('buddy:drift-info', (e) => {
    if (!win || e.sender !== win.webContents) return null;
    const layer = win.getBounds();
    const area = layerDisplay().workArea;
    return { area, layer, cursor: screen.getCursorScreenPoint(), W, H, fromBottom: ORB_FROM_BOTTOM, appFront: front.app, slot: front.slot };
  });
  // La página de la capa dice si Dyli se ha ido a la app (llegó a su sitio de la barra) o ha vuelto al escritorio.
  ipcMain.on('buddy:in-app', (e, inApp) => {
    if (!win || e.sender !== win.webContents) return;
    const m = hooks.mainWindow?.();
    if (m && !m.isDestroyed()) m.webContents.send('app:dyli-here', !!inApp);
  });
  // La app dice dónde está el sitio de Dyli en su barra (px de la página → pantalla).
  ipcMain.on('app:dyli-slot', (e, rect) => {
    const m = hooks.mainWindow?.();
    if (!m || m.isDestroyed() || e.sender !== m.webContents || !rect) return;
    const cb = m.getContentBounds();
    const z = m.webContents.getZoomFactor() || 1;
    front.slot = { x: cb.x + (rect.x + rect.w / 2) * z, y: cb.y + (rect.y + rect.h / 2) * z, size: rect.h * z };
    if (win && !win.isDestroyed()) win.webContents.send('buddy:app-front', front.app, front.slot);
  });
  // Con la app abierta Dyli está dentro de ella: la ventana del escritorio solo se abre al cerrar la app.
  registerHotkeys();
}

const buddyWindow = () => (win && !win.isDestroyed() ? win : null);

/** La app pasa delante (Dyli se va a su barra de arriba) o detrás (Dyli vuelve al escritorio). */
function setAppFront(isFront) {
  if (front.app === !!isFront) return;
  front.app = !!isFront;
  if (!front.app) {
    // Se va del todo de la app al instante (la capa lo hace aparecer en su sitio y bajar a la barra de tareas).
    const m = hooks.mainWindow?.();
    if (m && !m.isDestroyed()) m.webContents.send('app:dyli-here', false);
  }
  if (win && !win.isDestroyed()) win.webContents.send('buddy:app-front', front.app, front.slot);
}

module.exports = { registerBuddy, openBuddy, closeBuddy, hideBuddy, buddyWindow, setAppFront, buddyClosedAt: () => closedAt };
