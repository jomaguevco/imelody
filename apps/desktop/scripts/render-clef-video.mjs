// Renderiza la clave 3D de la pantalla de carga a un vídeo WebM con transparencia (VP9 + alfa):
//   apps/studio/public/splash/clef.webm
// Por qué un vídeo y no la clave viva (18-nov): en la AMD integrada el sombreador tardaba 0,2-0,5 s en compilar y
// congelaba la pantalla entera; con bordes suavizados costaba 13 ms por fotograma en una pantalla de ~120 Hz.
// El vídeo se pinta con supermuestreo 3×3 (bordes perfectos) y lo decodifica el sistema: fluido en cualquier equipo.
// Uso: node apps/desktop/scripts/render-clef-video.mjs   (necesita Chrome y ffmpeg con libvpx-vp9)
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..', '..');
const W = 372, H = 600, SS = 3, FPS = 60, SECONDS = 4.4;
const tmp = mkdtempSync(join(tmpdir(), 'clefvid-'));
const frames = join(tmp, 'f');
mkdirSync(frames);
execFileSync(join(repo, 'node_modules', '.bin', process.platform === 'win32' ? 'esbuild.cmd' : 'esbuild'),
  [join(here, 'clef-video-entry.ts'), '--bundle', `--outfile=${join(tmp, 'b.js')}`, '--log-level=warning'], { stdio: 'inherit', shell: process.platform === 'win32' });
writeFileSync(join(tmp, 'index.html'), '<html><body style="margin:0"><script src="b.js"></script></body></html>');
const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const port = 9447;
const ch = spawn(chrome, ['--headless=new', '--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', `--remote-debugging-port=${port}`,
  `--user-data-dir=${join(tmp, 'prof')}`, '--allow-file-access-from-files', 'about:blank']);
try {
  await new Promise((r) => setTimeout(r, 1500));
  const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const ws = new WebSocket(list.find((p) => p.type === 'page').webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const pend = {};
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend[m.id]) pend[m.id](m); };
  const send = (method, params) => new Promise((r) => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Page.navigate', { url: 'file:///' + join(tmp, 'index.html').split('\\').join('/') + `?w=${W}&h=${H}&ss=${SS}` });
  for (let i = 0; i < 100; i++) {
    await new Promise((r) => setTimeout(r, 100));
    const t = await send('Runtime.evaluate', { expression: 'document.title', returnByValue: true });
    if (t.result.result.value === 'ready') break;
    if (t.result.result.value === 'nogl') throw new Error('sin WebGL2');
  }
  const n = Math.round(SECONDS * FPS);
  for (let f = 0; f < n; f++) {
    const r = await send('Runtime.evaluate', { expression: `renderFrame(${f / FPS})`, returnByValue: true });
    writeFileSync(join(frames, `f${String(f).padStart(4, '0')}.png`), Buffer.from(r.result.result.value.split(',')[1], 'base64'));
    if (f % 30 === 0) process.stdout.write(`${f}/${n} `);
  }
  console.log();
} finally {
  ch.kill();
}
const out = join(repo, 'apps', 'studio', 'public', 'splash', 'clef.webm');
execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-framerate', String(FPS), '-i', join(frames, 'f%04d.png'),
  '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '22', '-auto-alt-ref', '0', '-row-mt', '1', out], { stdio: 'inherit' });
// Último fotograma también en PNG (cartel del vídeo: lo que se ve si el vídeo tarda en arrancar o no se puede).
execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-i', join(frames, 'f0000.png'), join(repo, 'apps', 'studio', 'public', 'splash', 'clef-first.png')]);
rmSync(tmp, { recursive: true, force: true });
console.log('ok', out);
