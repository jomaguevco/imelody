import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Rutas relativas para que el build funcione también cargado con file://
  // (necesario en el empaquetado de escritorio con Electron).
  base: './',
  server: { port: 5173, open: true },
});
