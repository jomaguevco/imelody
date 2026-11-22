/**
 * Iconos de línea fina (trazo 1,6, puntas redondeadas, 24×24), en la línea del menú de ElevenLabs: dibujos
 * mínimos que se leen de un vistazo y heredan el color del texto. Dibujados a mano para iMelody.
 */
import type { ReactElement } from 'react';

const P: Record<string, ReactElement> = {
  // Oír: ondas de sonido saliendo de un punto.
  listen: (
    <>
      <path d="M4 12h1.5M8 8v8M12 5v14M16 8.5v7M20 11v2" />
    </>
  ),
  // Explorar: brújula.
  explore: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M15.5 8.5l-2 5-5 2 2-5z" />
    </>
  ),
  // Leer partituras: libro abierto con una línea.
  sheets: (
    <>
      <path d="M3.5 5.5c2.8-.9 5.6-.6 8.5 1v12c-2.9-1.6-5.7-1.9-8.5-1z" />
      <path d="M20.5 5.5c-2.8-.9-5.6-.6-8.5 1v12c2.9-1.6 5.7-1.9 8.5-1z" />
    </>
  ),
  // Tablaturas: cuerdas con un traste y una nota.
  tabs: (
    <>
      <path d="M4 7h16M4 11h16M4 15h16M4 19h16" opacity="0.55" />
      <circle cx="9" cy="11" r="1.6" />
      <circle cx="15" cy="15" r="1.6" />
    </>
  ),
  // Descargar: flecha hacia abajo sobre una bandeja.
  downloads: (
    <>
      <path d="M12 4v11M7.5 10.5L12 15l4.5-4.5" />
      <path d="M4.5 15.5v2.5c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2v-2.5" />
    </>
  ),
  // Vídeos: pantalla con el triángulo de reproducir.
  videos: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="3.5" />
      <path d="M10.5 9.5v5l4-2.5z" />
    </>
  ),
  // Teclado MIDI: teclas.
  midi: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
      <path d="M8 5v8M12 5v14M16 5v8M7 13h2M15 13h2" />
    </>
  ),
  // Progresiones: acordes enlazados.
  progressions: (
    <>
      <circle cx="6" cy="17" r="2.2" />
      <circle cx="12" cy="7" r="2.2" />
      <circle cx="18" cy="17" r="2.2" />
      <path d="M7.2 15l3.6-6M13.2 9l3.6 6" />
    </>
  ),
  // Melodías: corchea.
  melody: (
    <>
      <path d="M9 17.5V6l9-2v11.5" />
      <circle cx="6.8" cy="17.5" r="2.3" />
      <circle cx="15.8" cy="15.5" r="2.3" />
    </>
  ),
  // Partitura: hoja con pentagrama.
  score: (
    <>
      <path d="M6 3.5h8.5L19 8v12.5H6z" />
      <path d="M14.5 3.5V8H19M8.5 12h8M8.5 15h8M8.5 18h5" />
    </>
  ),
  // Compositor: chispa.
  song: (
    <>
      <path d="M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9z" />
      <path d="M18.5 16v4M16.5 18h4" />
    </>
  ),
  // Escalas y acordes: escalera de notas.
  scales: (
    <>
      <circle cx="5.5" cy="18" r="1.5" />
      <circle cx="10" cy="14" r="1.5" />
      <circle cx="14.5" cy="10" r="1.5" />
      <circle cx="19" cy="6" r="1.5" />
    </>
  ),
  // Instrumentos: guitarra.
  instruments: (
    <>
      <path d="M14 10l5.5-5.5M17.5 3.5l3 3" />
      <path d="M12.5 8.5c-2-.6-4.4 0-5.8 1.6-1.2 1.3-.9 2.6-2.2 3.8-1.6 1.6-.4 5.1 2.6 5.6 2.3.4 4-1 4.6-2.7.5-1.5 1.6-1.6 2.6-2.6 1.4-1.4 1.6-3.5.8-5.1z" />
      <circle cx="9.5" cy="14.5" r="1.4" />
    </>
  ),
  // Círculo de quintas.
  circle: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="3.5" />
      <path d="M12 3.5v5M12 15.5v5M3.5 12h5M15.5 12h5" opacity="0.6" />
    </>
  ),
  // Afinador: aguja sobre un arco.
  tuner: (
    <>
      <path d="M4 16a8 8 0 0 1 16 0" />
      <path d="M12 16l3.5-5.5" />
      <circle cx="12" cy="16" r="1.4" />
    </>
  ),
};

export function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const body = P[name];
  if (!body) return null;
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {body}
    </svg>
  );
}
