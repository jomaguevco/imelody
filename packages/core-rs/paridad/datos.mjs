// Vuelca los catálogos de datos de @imelody/core (TS) a JSON para que el crate los incluya tal cual.
// Así los datos son idénticos por construcción; la paridad se comprueba solo sobre la lógica.
// Cada módulo tiene su archivo en paridad/datos/<modulo>.mjs: export default (C) => ({ nombre: valor }).
// Uso: node paridad/datos.mjs   (antes: npm run build en packages/core)
import fs from 'node:fs';
import * as C from '../../core/dist/index.js';

const salida = new URL('../src/datos/', import.meta.url);
fs.mkdirSync(salida, { recursive: true });
const dir = new URL('./datos/', import.meta.url);
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.mjs')).sort()) {
  const { default: datos } = await import(new URL(f, dir));
  for (const [nombre, valor] of Object.entries(datos(C))) {
    const texto = JSON.stringify(valor);
    fs.writeFileSync(new URL(`${nombre}.json`, salida), texto);
    console.log(`${f}: ${nombre} ${texto.length} bytes`);
  }
}
