// El logo de iMelody sale de la propia mascota: pide a la app (abierta con --remote-debugging-port y
// localStorage «imelody.debug» = 1) el retrato de Dyli pintado por su mismo motor 3D (mascot/portrait.ts) en cada
// tamaño, y escribe:
//   apps/studio/public/icon.svg y icon.png (256), apps/desktop/renderer/icon.svg,
//   apps/desktop/assets/icon.png (1024) e icon.ico (16..256).
// Uso: node apps/desktop/scripts/logo-from-mascot.mjs <puerto> [carpeta de vista previa]
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const desktop = resolve(here, '..');
const repo = resolve(desktop, '..', '..');
const port = process.argv[2] ?? '9333';
const preview = process.argv[3];

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const ws = new WebSocket(list.find((p) => p.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let id = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) pending.get(m.id)(m), pending.delete(m.id);
});
const evaluate = (expression) =>
  new Promise((resolve) => {
    const i = ++id;
    pending.set(i, (m) => resolve(m.result?.result?.value));
    ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
  });
const png = async (size) => {
  const url = await evaluate(`window.__mascotPortrait ? window.__mascotPortrait(${size}) : null`);
  if (!url) throw new Error('La app no expone __mascotPortrait (¿falta imelody.debug = 1?)');
  return Buffer.from(url.split(',')[1], 'base64');
};

function encodeIco(images) {
  const head = Buffer.alloc(6);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = 6 + 16 * images.length;
  const dir = images.map(({ size, data }) => {
    const e = Buffer.alloc(16);
    e[0] = size >= 256 ? 0 : size;
    e[1] = size >= 256 ? 0 : size;
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    return e;
  });
  return Buffer.concat([head, ...dir, ...images.map((i) => i.data)]);
}

const p256 = await png(256);
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256"><image width="256" height="256" href="data:image/png;base64,${p256.toString('base64')}"/></svg>\n`;
writeFileSync(join(repo, 'apps', 'studio', 'public', 'icon.svg'), svg);
writeFileSync(join(repo, 'apps', 'studio', 'public', 'icon.png'), p256);
writeFileSync(join(desktop, 'renderer', 'icon.svg'), svg);
const p1024 = await png(1024);
writeFileSync(join(desktop, 'assets', 'icon.png'), p1024);
const sizes = [16, 24, 32, 48, 64, 128, 256];
const ico = [];
for (const size of sizes) ico.push({ size, data: await png(size) });
writeFileSync(join(desktop, 'assets', 'icon.ico'), encodeIco(ico));
if (preview) {
  mkdirSync(preview, { recursive: true });
  writeFileSync(join(preview, 'logo-1024.png'), p1024);
  writeFileSync(join(preview, 'logo-32.png'), ico[2].data);
}
ws.close();
console.log('logo generado desde la mascota');
