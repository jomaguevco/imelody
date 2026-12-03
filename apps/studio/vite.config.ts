import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Rutas relativas para que el build funcione también cargado con file://
  // (necesario en el empaquetado de escritorio con Electron).
  base: './',
  server: { port: 5173, open: true },
  // Las pruebas (apps/studio-rs/probar.mjs) usan `vite preview`: nunca abrir el navegador del usuario.
  preview: { open: false },
  // index.html: la app React completa; rs.html: la app en Rust (apps/studio-rs) con las islas que faltan.
  build: { rollupOptions: { input: { index: 'index.html', rs: 'rs.html' } } },
});
