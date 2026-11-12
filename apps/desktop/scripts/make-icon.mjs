// Genera el logo de iMelody: Pío, el orbe perla con su cresta-gorrito roja (⌒), con luz 3D de verdad (píxel a píxel):
//   apps/studio/public/icon.svg y apps/desktop/renderer/icon.svg (SVG con la imagen dentro, para la barra)
//   apps/studio/public/icon.png (256 px)
//   apps/desktop/assets/icon.png (1024x1024, cuadrado redondeado oscuro con un aura suave)
//   apps/desktop/assets/icon.ico (16..256)
// Uso: node apps/desktop/scripts/make-icon.mjs [--preview <carpeta>]
// Sin dependencias: PNG escrito a mano con zlib + CRC32.
//
// Material (el mismo que la mascota): luz envolvente suave (aspecto blandito, como un squishy), brillo
// interior translúcido abajo, reflejos lila/menta según la orientación, filo de luz, brillo satinado y un
// punto nítido, y oclusión abajo. Cara: dos ojos en cápsula con su punto de luz y un pico mínimo.

import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const desktop = resolve(here, '..');
const repo = resolve(desktop, '..', '..');

const BG = [12, 10, 9];
const L = (() => {
  const v = [-0.45, -0.55, 0.7];
  const n = Math.hypot(...v);
  return v.map((x) => x / n);
})();
const H = (() => {
  const v = [L[0], L[1], L[2] + 1];
  const n = Math.hypot(...v);
  return v.map((x) => x / n);
})();
const mix = (a, b, t) => a.map((x, i) => x + (b[i] - x) * t);
const clamp = (x) => Math.max(0, Math.min(255, x));

/** Color de la esfera en el punto (nx, ny) de su disco unidad. */
function sphere(nx, ny, small = false) {
  const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
  const ndl = nx * L[0] + ny * L[1] + nz * L[2];
  const wrap = Math.max(0, (ndl + 0.55) / 1.55); // luz envolvente: sombras suaves, como goma
  let c = [243, 240, 235].map((x) => x * (0.42 + 0.68 * wrap));
  // Reflejos iridiscentes: lila a un lado, menta al otro, más en los bordes.
  const edge = Math.pow(1 - nz, 1.4);
  c = mix(c, [214, 200, 246], Math.max(0, -nx * 0.6 + 0.2) * edge * 0.45);
  c = mix(c, [192, 236, 220], Math.max(0, nx * 0.7 - 0.1) * edge * 0.42);
  // Brillo interior (translúcido): la luz sale por abajo.
  const glow = Math.exp(-((nx * nx) + (ny - 0.55) ** 2) / 0.2);
  c = mix(c, [250, 234, 246], glow * 0.35);
  // Oclusión abajo.
  c = c.map((x) => x * (1 - 0.16 * Math.max(0, ny) ** 2));
  // Filo de luz (fresnel) arriba a la izquierda.
  const rim = Math.pow(1 - nz, 3) * Math.max(0, -nx - ny + 0.4);
  c = mix(c, [255, 255, 255], Math.min(1, rim * 0.6));
  // Satinado y punto de brillo.
  const ndh = Math.max(0, nx * H[0] + ny * H[1] + nz * H[2]);
  const spec = Math.pow(ndh, 22) * 0.45 + (small ? 0 : Math.pow(ndh, 260) * 0.75);
  c = mix(c, [255, 255, 255], Math.min(1, spec));
  return c;
}

const CA0 = (-146 * Math.PI) / 180;
const CA1 = (-34 * Math.PI) / 180;
/** Color de la cresta: tubo rojo perla (normal n), con los mismos reflejos y brillo que el cuerpo. */
function crestColor(nx, ny, nz, side) {
  const ndl = nx * L[0] + ny * L[1] + nz * L[2];
  const wrap = Math.max(0, (ndl + 0.55) / 1.55);
  let c = [228, 58, 80].map((x) => x * (0.45 + 0.7 * wrap));
  c = mix(c, [214, 200, 246], Math.max(0, -side) * 0.3);
  c = mix(c, [192, 236, 220], Math.max(0, side) * 0.18);
  const ndh = Math.max(0, nx * H[0] + ny * H[1] + nz * H[2]);
  c = mix(c, [255, 236, 240], Math.min(1, Math.pow(ndh, 18) * 0.6));
  return c;
}


/** Eje de la cresta (bandera de corchea) en coordenadas 0..1 del icono, y su grosor (que se afina). */
const FLAG = (() => {
  const P = [[0.47, 0.34], [0.455, 0.16], [0.63, 0.13], [0.655, 0.27]];
  const pts = [];
  for (let i = 0; i <= 48; i++) {
    const t = i / 48;
    const u = 1 - t;
    const x = u * u * u * P[0][0] + 3 * u * u * t * P[1][0] + 3 * u * t * t * P[2][0] + t * t * t * P[3][0];
    const y = u * u * u * P[0][1] + 3 * u * u * t * P[1][1] + 3 * u * t * t * P[2][1] + t * t * t * P[3][1];
    const w = 0.062 * (1 - t) + 0.016 + 0.03 * Math.sin(Math.PI * t) * t;
    pts.push({ x, y, w });
  }
  return pts;
})();
/** ¿El punto (x, y) está en la cresta? Devuelve la normal del trazo y cuánto se aparta del eje (-1..1). */
function flagAt(x, y) {
  let best = null;
  for (let i = 0; i < FLAG.length - 1; i++) {
    const a = FLAG[i];
    const b = FLAG[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l2));
    const qx = a.x + dx * t;
    const qy = a.y + dy * t;
    const d = Math.hypot(x - qx, y - qy);
    const half = (a.w + (b.w - a.w) * t) / 2;
    if (d <= half && (!best || d / half < Math.abs(best.k))) {
      const l = Math.sqrt(l2) || 1;
      let nx = -dy / l;
      let ny = dx / l;
      const side = (x - qx) * nx + (y - qy) * ny >= 0 ? 1 : -1;
      best = { nx: nx * side, ny: ny * side, k: d / half };
    }
  }
  return best;
}

/** Distancia con signo a una cápsula vertical centrada en (0,0): medio ancho w, medio alto h. */
function capsule(px, py, w, h) {
  const qy = Math.max(Math.abs(py) - (h - w), 0);
  return Math.hypot(px, qy) - w;
}

/** SDF de un cuadrado redondeado centrado (medio lado h, radio de esquina r). */
function sdBox(px, py, h, r) {
  const qx = Math.abs(px) - (h - r);
  const qy = Math.abs(py) - (h - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

/**
 * El logo: Pío encapsulado. Su cuerpo blanco ocupa todo el icono con la forma del cuadrado redondeado (como
 * un cojín blandito: bordes que se curvan hacia atrás, luz arriba a la izquierda), con su cresta roja, sus ojos
 * en cápsula y su pico. Fuera, transparente.
 */
function render(size) {
  const px = new Uint8ClampedArray(size * size * 4);
  const half = size * 0.47;
  const rad = size * 0.22;
  const bevel = size * 0.2;
  const c = size / 2;
  const SS = size <= 64 ? 4 : size <= 256 ? 3 : 2;
  const eps = size * 0.002;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let acc = [0, 0, 0];
      let hits = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const fx = x + (sx + 0.5) / SS;
          const fy = y + (sy + 0.5) / SS;
          const lx = fx - c;
          const ly = fy - c;
          const d = sdBox(lx, ly, half, rad);
          if (d > 0) continue;
          // Normal del cojín: en el borde se inclina hacia fuera (gradiente de la distancia); dentro, una
          // cúpula muy suave hacia el centro.
          const gx = (sdBox(lx + eps, ly, half, rad) - sdBox(lx - eps, ly, half, rad)) / (2 * eps);
          const gy = (sdBox(lx, ly + eps, half, rad) - sdBox(lx, ly - eps, half, rad)) / (2 * eps);
          const t = Math.min(1, -d / bevel);
          const slope = Math.pow(1 - t, 1.6) * 0.95;
          let nx = gx * slope + (lx / half) * 0.22;
          let ny = gy * slope + (ly / half) * 0.22;
          const nn = Math.hypot(nx, ny);
          if (nn > 0.97) {
            nx *= 0.97 / nn;
            ny *= 0.97 / nn;
          }
          let col = sphere(nx, ny, size < 48);
          // Cresta: la bandera de una corchea (♪), roja, saliendo de la coronilla y rizándose a la derecha.
          {
            const hit = flagAt(fx / size, fy / size);
            if (hit) col = crestColor(hit.nx * hit.k, hit.ny * hit.k, Math.sqrt(Math.max(0, 1 - hit.k * hit.k)), hit.nx);
          }
          // Ojos (cápsulas) con su punto de luz.
          for (const s of [-1, 1]) {
            const ex = c + s * size * 0.155;
            const ey = size * 0.545;
            if (capsule(fx - ex, fy - ey, size * 0.046, size * 0.105) < 0) col = [18, 16, 16];
            if (size >= 32 && Math.hypot(fx - (ex + size * 0.012), fy - (ey - size * 0.05)) < size * 0.017) col = [250, 250, 250];
          }
          // Pico (más visible).
          if (size >= 24) {
            const bx = (fx - c) / size;
            const by = (fy - size * 0.69) / size;
            // Pico rojo perla (como la cresta): mitad de arriba ancha con la punta hacia abajo, más clara arriba.
            if (by > -0.024 && by < 0.04 && Math.abs(bx) < 0.062 * (1 - (by + 0.024) / 0.064)) {
              const k = (by + 0.024) / 0.064;
              col = mix([255, 150, 166], [196, 40, 70], Math.min(1, k * 1.3));
            }
            // Mitad de abajo, pequeña.
            if (by >= 0.046 && by < 0.07 && Math.abs(bx) < 0.034 * (1 - (by - 0.046) / 0.024)) col = [168, 30, 58];
          }
          acc = acc.map((v, i) => v + col[i]);
          hits++;
        }
      }
      const i = (y * size + x) * 4;
      if (hits) {
        px[i] = clamp(acc[0] / hits);
        px[i + 1] = clamp(acc[1] / hits);
        px[i + 2] = clamp(acc[2] / hits);
      }
      px[i + 3] = clamp((hits / (SS * SS)) * 255);
    }
  }
  return px;
}

// --- PNG ---
const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(buf) { let c = 0xffffffff; for (const v of buf) c = CRC[(c ^ v) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(px, w, h) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; Buffer.from(px.buffer, y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1); }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
function encodeIco(images) {
  const head = Buffer.alloc(6); head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(images.length, 4);
  let offset = 6 + 16 * images.length;
  const dir = images.map(({ size, png }) => {
    const e = Buffer.alloc(16);
    e[0] = size >= 256 ? 0 : size; e[1] = size >= 256 ? 0 : size; e[2] = 0; e[3] = 0;
    e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6); e.writeUInt32LE(png.length, 8); e.writeUInt32LE(offset, 12);
    offset += png.length; return e;
  });
  return Buffer.concat([head, ...dir, ...images.map((i) => i.png)]);
}

// --- salida ---
const bar = encodePng(render(256), 256, 256);
const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 256 256" width="256" height="256"><image width="256" height="256" href="data:image/png;base64,${bar.toString('base64')}"/></svg>\n`;
writeFileSync(join(repo, 'apps', 'studio', 'public', 'icon.svg'), svg);
writeFileSync(join(repo, 'apps', 'studio', 'public', 'icon.png'), bar);
writeFileSync(join(desktop, 'renderer', 'icon.svg'), svg);
writeFileSync(join(desktop, 'assets', 'icon.png'), encodePng(render(1024), 1024, 1024));
const icoSizes = [16, 24, 32, 48, 64, 128, 256];
writeFileSync(join(desktop, 'assets', 'icon.ico'), encodeIco(icoSizes.map((size) => ({ size, png: encodePng(render(size), size, size) }))));

const pi = process.argv.indexOf('--preview');
if (pi > 0) {
  const out = process.argv[pi + 1];
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'preview-512.png'), encodePng(render(512), 512, 512));
  writeFileSync(join(out, 'preview-32.png'), encodePng(render(32), 32, 32));
}
console.log('icon.svg, icon.png e icon.ico generados');
