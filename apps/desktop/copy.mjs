// Copia el build de la app web (apps/studio/dist) a ./renderer para que
// Electron la cargue con file://. Se ejecuta antes de empaquetar/arrancar.
import { cpSync, rmSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..', 'studio', 'dist');
const dest = join(here, 'renderer');

if (!existsSync(src)) {
  console.error(`\n[desktop] No se encuentra ${src}.`);
  console.error('[desktop] Compila antes la app web:  npm run build --workspace apps/studio\n');
  process.exit(1);
}

rmSync(dest, { recursive: true, force: true });
cpSync(src, dest, { recursive: true });
console.log(`[desktop] Copiado:\n  ${src}\n  → ${dest}`);
