/**
 * El instrumento que TOCAS (18-nov): la app se organiza a su alrededor. El menú, la biblioteca de obras y la vista con la
 * que se abre cada obra (cascada para el piano, tablatura para las cuerdas, partitura para el violín, karaoke para la voz)
 * dependen de él. No es el «Sonido» de arriba (con qué suena la app): ese lo eliges tú aparte y nunca se cambia solo.
 */
import { useEffect, useState } from 'react';
import type { ListenInstrument } from '@imelody/core';

export type MyInstrument = 'piano' | 'guitar' | 'bass' | 'ukulele' | 'violin' | 'voice';

export interface MyInstrumentInfo {
  id: MyInstrument;
  label: string;
  /** «de piano», «de guitarra»… para los títulos. */
  of: string;
  /** Perfil de escucha para practicar con el micro. */
  listen: ListenInstrument;
  /** Afinación de la tablatura (null: no se toca con tablatura). */
  tuning: string | null;
  /** Cómo se reconoce en el título o la ruta de una partitura. */
  match: RegExp;
}

export const MY_INSTRUMENTS: MyInstrumentInfo[] = [
  { id: 'piano', label: 'Piano', of: 'de piano', listen: 'piano', tuning: null, match: /piano|pno|teclado|keyboard|clave|harpsichord|órgano|organ/i },
  { id: 'guitar', label: 'Guitarra', of: 'de guitarra', listen: 'acoustic', tuning: 'guitar', match: /guitar/i },
  { id: 'bass', label: 'Bajo', of: 'de bajo', listen: 'bass', tuning: 'bass', match: /\bbajo\b|\bbass\b|contrabajo|chelo|cello/i },
  { id: 'ukulele', label: 'Ukelele', of: 'de ukelele', listen: 'ukulele', tuning: 'ukulele', match: /ukel|ukul|charango/i },
  { id: 'violin', label: 'Violín', of: 'de violín', listen: 'violin', tuning: 'violin', match: /viol[ií]n(?!ch)|vln|flaut|flute|oboe|clarinet/i },
  { id: 'voice', label: 'Voz', of: 'para cantar', listen: 'piano', tuning: null, match: /\bvoz\b|voice|coro|choir|canci[oó]n|song|soprano|lied/i },
];

export const instrumentInfo = (id: MyInstrument): MyInstrumentInfo => MY_INSTRUMENTS.find((i) => i.id === id)!;

const KEY = 'imelody.myInstrument';
const EVT = 'imelody-my-instrument';

export function getMyInstrument(): MyInstrument {
  try {
    const v = localStorage.getItem(KEY) as MyInstrument | null;
    if (v && MY_INSTRUMENTS.some((i) => i.id === v)) return v;
  } catch {
    /* sin almacenamiento */
  }
  return 'piano';
}

/**
 * Lo que cada sección guarda de «su» instrumento, para el que tocas. Al elegir instrumento se escribe todo: así
 * Tocar libre, Canciones, Progresiones, Afinador, Tablaturas e Instrumentos se abren ya con el tuyo (18-nov: el
 * usuario pidió que al cambiar de instrumento «cambie todo, en todas las secciones»).
 */
export const SECTION_INSTRUMENT: Record<MyInstrument, { listen?: string; diagram?: string; tuning?: string; sound?: string; theory: string }> = {
  piano: { listen: 'piano', diagram: 'piano', sound: 'piano', theory: 'piano' },
  guitar: { listen: 'acoustic', diagram: 'guitar', tuning: 'guitar', sound: 'guitar-acoustic', theory: 'guitar' },
  bass: { listen: 'bass', diagram: 'bass', tuning: 'bass', sound: 'bass-electric', theory: 'bass' },
  ukulele: { listen: 'ukulele', diagram: 'ukelele', tuning: 'ukulele', sound: 'guitar-nylon', theory: 'ukelele' },
  violin: { listen: 'violin', diagram: 'violin', tuning: 'violin', sound: 'violin', theory: 'violin' },
  voice: { theory: 'piano' },
};

export function setMyInstrument(id: MyInstrument): void {
  try {
    localStorage.setItem(KEY, id);
    const m = SECTION_INSTRUMENT[id];
    if (m.listen) localStorage.setItem('imelody.listen.instrument', m.listen);
    if (m.diagram) {
      localStorage.setItem('imelody.explore.instrument', m.diagram);
      localStorage.setItem('imelody.progressions.instrument', m.diagram);
    }
    if (m.tuning) {
      localStorage.setItem('imelody.tuner.tuning', m.tuning);
      localStorage.setItem('imelody.tabs.tuning', m.tuning);
    }
  } catch {
    /* solo esta sesión */
  }
  window.dispatchEvent(new CustomEvent(EVT, { detail: id }));
}

export function useMyInstrument(): [MyInstrument, (id: MyInstrument) => void] {
  const [v, setV] = useState<MyInstrument>(getMyInstrument);
  useEffect(() => {
    const on = () => setV(getMyInstrument());
    window.addEventListener(EVT, on);
    return () => window.removeEventListener(EVT, on);
  }, []);
  return [v, setMyInstrument];
}

/** Para qué instrumentos sirve una partitura, por su título y su carpeta (lo que no dice nada, vale para todos). */
export function scoreInstruments(text: string): MyInstrument[] {
  const hits = MY_INSTRUMENTS.filter((i) => i.match.test(text)).map((i) => i.id);
  return hits.length ? hits : MY_INSTRUMENTS.map((i) => i.id);
}

/** Iconos de línea de cada instrumento (24×24, trazo heredado). */
export const INSTRUMENT_PATH: Record<MyInstrument, string> = {
  piano: 'M3 6h18v12H3zM7 6v7M11 6v7M15 6v7M19 6v7M9 13v5M13 13v5M17 13v5M5 13v5',
  // Guitarra: dos curvas del cuerpo, boca, mástil largo y clavijero.
  guitar: 'M3.6 16.4a4.6 4.6 0 1 0 9.2 0 4.6 4.6 0 1 0-9.2 0M9 11.9a3 3 0 1 1 4.6 2.6M9.2 15a1.2 1.2 0 1 0 2.4 0 1.2 1.2 0 1 0-2.4 0M13.2 10.8 19.2 4.8M18.4 3.6l2 2',
  // Bajo: cuerpo pequeño y mástil más largo.
  bass: 'M3 18a3.6 3.6 0 1 0 7.2 0 3.6 3.6 0 1 0-7.2 0M7.6 14.6a2.4 2.4 0 1 1 3.5 2M10.4 13.6 21 3M20 2l2 2M7.2 17.8l.01.01',
  // Ukelele: cuerpo redondo pequeño y mástil corto.
  ukulele: 'M5 15.5a4 4 0 1 0 8 0 4 4 0 1 0-8 0M9 14.3a1.2 1.2 0 1 0 0 .01M12 12.5 16.5 8M15.6 6.6l2 2 1.6-1.6-2-2z',
  // Violín: cuerpo con cintura, efes y voluta.
  violin: 'M12 6.5c-2.6 0-3.6 1.4-3.1 3.3.3 1.3-1.1 1.7-1.1 3.6 0 3.1 2 5.1 4.2 5.1s4.2-2 4.2-5.1c0-1.9-1.4-2.3-1.1-3.6.5-1.9-.5-3.3-3.1-3.3ZM12 6.5V2.5M11 2.5h2M10.6 12.2v2.2M13.4 12.2v2.2M12 18.5v2.5',
  voice: 'M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3ZM6 11a6 6 0 0 0 12 0M12 17v4M9 21h6',
};
