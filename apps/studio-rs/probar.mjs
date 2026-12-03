// Prueba la interfaz en Rust sin la app de escritorio ni la pantalla del usuario: sirve apps/studio/dist con
// `vite preview`, abre rs.html en un Edge headless (perfil temporal, puerto propio) y evalúa un script de prueba.
//
//   node apps/studio-rs/probar.mjs <prueba.js> [puerto]
//
// prueba.js es el cuerpo de una función async que recibe `ayuda` ({ esperar, seccion, tab, elegir, errores })
// y devuelve lo que quieras ver (se imprime como JSON). Antes: ./build.sh y `npx vite build` en apps/studio.
// Lo que necesita la app de escritorio (window.imelodyDesktop, micrófono real…) no está aquí: eso se prueba en la app.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [, , archivo, puertoTxt] = process.argv;
if (!archivo) {
  console.error('uso: node probar.mjs <prueba.js> [puerto]');
  process.exit(2);
}
const base = Number(puertoTxt ?? 4300 + Math.floor(Math.random() * 500));
const puertoWeb = base, puertoCdp = process.env.APP ? Number(process.env.APP) : base + 1000;
const studio = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../studio');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

// APP=9333: no se lanza nada; se usa la app de escritorio ya abierta con
// WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333 (la forma preferida: una sola ventana).
const enApp = process.env.APP ? Number(process.env.APP) : 0;
const nada = { kill() {} };
const web = enApp ? nada : spawn(process.execPath, [path.join(studio, '../../node_modules/vite/bin/vite.js'), 'preview', '--host', '127.0.0.1', '--port', String(puertoWeb), '--strictPort', '--open', 'false'], { cwd: studio, stdio: 'ignore' });
const perfil = enApp ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'imelody-edge-'));
const edge = enApp ? nada : spawn(EDGE, ['--headless=new', `--remote-debugging-port=${puertoCdp}`, `--user-data-dir=${perfil}`, '--no-first-run', '--autoplay-policy=no-user-gesture-required', '--window-size=1400,1000', 'about:blank'], { stdio: 'ignore' });

const cerrar = (codigo) => {
  edge.kill();
  web.kill();
  setTimeout(() => {
    try {
      if (perfil) fs.rmSync(perfil, { recursive: true, force: true });
    } catch {
      /* Edge aún lo tiene abierto: se queda en temporales */
    }
    process.exit(codigo);
  }, 500);
};

try {
  let pagina;
  for (let i = 0; i < 60 && !pagina; i++) {
    await esperar(250);
    try {
      const lista = await (await fetch(`http://127.0.0.1:${puertoCdp}/json`)).json();
      pagina = lista.find((p) => p.type === 'page' && (!enApp || p.url.includes('rs.html')));
    } catch {
      /* Edge arrancando */
    }
  }
  if (!pagina) throw new Error('Edge headless no arrancó');
  const ws = new WebSocket(pagina.webSocketDebuggerUrl);
  await new Promise((r, e) => ((ws.onopen = r), (ws.onerror = e)));
  let id = 0;
  const pendientes = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pendientes.has(d.id)) pendientes.get(d.id)(d);
  };
  const cdp = (method, params = {}) => new Promise((r) => {
    pendientes.set(++id, r);
    ws.send(JSON.stringify({ id, method, params }));
  });
  for (let i = 0; i < (enApp ? 0 : 40); i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${puertoWeb}/rs.html`)).ok) break;
    } catch {
      /* vite arrancando */
    }
    await esperar(250);
  }
  if (enApp) await cdp('Page.reload', {});
  else await cdp('Page.navigate', { url: `http://127.0.0.1:${puertoWeb}/rs.html` });
  await esperar(1500);
  const cuerpo = fs.readFileSync(archivo, 'utf8');
  const expr = `(async () => {
    const errores = [];
    const oe = console.error;
    console.error = (...a) => { errores.push(a.map(String).join(' ').slice(0, 300)); oe(...a); };
    window.addEventListener('error', (e) => errores.push('error: ' + e.message));
    window.addEventListener('unhandledrejection', (e) => errores.push('promesa: ' + (e.reason?.message ?? e.reason)));
    const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
    for (let i = 0; i < 80 && !document.querySelector('nav.tabs'); i++) await esperar(250);
    const tab = async (texto) => { [...document.querySelectorAll('.tab')].find((b) => b.textContent.includes(texto)).click(); await esperar(600); };
    const seccion = () => document.querySelector('.workspace-main > :not([style*="none"]):not(p)');
    const elegir = async (sel, valor) => { sel.value = valor; sel.dispatchEvent(new Event('change', { bubbles: true })); sel.dispatchEvent(new Event('input', { bubbles: true })); await esperar(300); };
    const ayuda = { esperar, tab, seccion, elegir, errores };
    const r = await (async (ayuda) => { ${cuerpo} })(ayuda);
    return JSON.stringify({ resultado: r, errores }, null, 1);
  })()`;
  const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, timeout: 120000 });
  if (r.result?.exceptionDetails) {
    console.log('EXCEPCIÓN:', r.result.exceptionDetails.exception?.description ?? JSON.stringify(r.result.exceptionDetails));
    cerrar(1);
  } else {
    console.log(r.result?.result?.value);
    cerrar(0);
  }
} catch (e) {
  console.error(e);
  cerrar(1);
}
