/**
 * Dyli, el compañero: vive abajo del menú lateral, siempre a la vista (en la esquina se perdía). Saluda al
 * abrir la app, comenta cada sección al entrar (con un saltito), cuenta lo que está haciendo la app con una
 * barra de avance (mientras «piensa») y canta como un pájaro según cómo se siente. Al tocarlo da un consejo.
 */
import { useEffect, useRef, useState } from 'react';
import { Mascot } from './Mascot';
import { DyliSlot } from './DyliSlot';
import { setDyliHome, useDyliHome } from './home';
import { setSoundMuted, soundMuted } from './sounds';
import { type MascotState, mascot } from './store';

/** Lo que dice al entrar en cada sección (amable y útil). */
const SECTION_LINES: Record<string, string[]> = {
  listen: ['Toca algo y te digo qué acordes suenan.', 'Te escucho. Toca cuando quieras.'],
  explore: ['¿Qué canción tocamos hoy?', 'Busca una canción y te enseño a acompañarla.'],
  sheets: ['Abre una partitura y la tocamos juntos.', 'Tus partituras, listas para leer.'],
  tabs: ['Tablaturas que avanzan con la música.', '¿Qué riff aprendemos?'],
  videos: ['Dame un vídeo y lo separo en instrumentos.', 'Aquí saco acordes, letra y partituras de tus canciones.'],
  midi: ['Conecta tu teclado y suena aquí.', '¿Probamos tu teclado MIDI?'],
  progressions: ['Hay 59 progresiones para inspirarte.', 'Elige una progresión y te enseño a tocarla.'],
  melody: ['Inventemos una melodía.', 'Una melodía nueva te espera.'],
  score: ['Escribe tu partitura nota a nota.', 'A componer.'],
  song: ['Hagamos una canción entera.', 'Tu próxima canción empieza aquí.'],
  scales: ['Escalas y acordes, de uno en uno.', 'Aprendamos una escala.'],
  instruments: ['Cada instrumento, nota a nota.', '¿Qué instrumento exploramos?'],
  circle: ['El círculo de quintas: el mapa de la música.', 'Gira el círculo y mira cómo se relacionan los tonos.'],
  tuner: ['Toca una cuerda: te digo si subirla o bajarla.', 'Afinemos juntos.'],
};
const TIPS = [
  'Activa el metrónomo de arriba y bailo a tu tempo.',
  'En «Progresiones» tienes 14 para practicar escuchándote.',
  'Al añadir un vídeo separo voz, bajo, guitarra, piano y batería.',
  'En el karaoke, la bola se pega a la barra cuando aciertas.',
  'Las partituras se guardan en «Leer partituras».',
];
const greeting = () => {
  const h = new Date().getHours();
  return h < 6 ? '¿Tocamos de madrugada? Aquí estoy.' : h < 13 ? '¡Buenos días! ¿Qué tocamos hoy?' : h < 20 ? '¡Buenas tardes! ¿Qué tocamos hoy?' : '¡Buenas noches! ¿Una canción antes de dormir?';
};

export function MascotCompanion({ section }: { section: string }) {
  const [, setTick] = useState(0);
  const [muted, setMuted] = useState(soundMuted);
  const [line, setLine] = useState(greeting);
  const desk = window.imelodyDesktop?.buddy;
  const [onDesk, setOnDesk] = useState(false);
  useEffect(() => {
    if (!desk) return undefined;
    const check = () => void desk.isOpen().then(setOnDesk).catch(() => {});
    check();
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, [desk]);
  /* Dyli solo está en un sitio: al abrir la app, aquí (en el escritorio queda su huevo). El botón lo muda de lado;
     también tocar el huevo del otro lado. */
  const home = useDyliHome();
  useEffect(() => {
    setDyliHome('app');
  }, []);
  const toggleDesk = async () => {
    if (!desk) return;
    if (home === 'app') {
      // Que la ventana del escritorio esté abierta (si la guardaste desde la bandeja) y mudarlo allí.
      if (!(await desk.isOpen().catch(() => false))) await desk.toggle();
      setOnDesk(true);
      setDyliHome('desk');
    } else setDyliHome('app');
  };
  useEffect(() => mascot.subscribe(() => setTick((t) => t + 1)), []);
  // Saludo al abrir; después, una frase al entrar en cada sección.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      // Después de la pantalla de carga (si no, Dyli celebraba en ella y se veía agitado).
      const id = window.setTimeout(() => mascot.cheer(), 3200);
      return () => window.clearTimeout(id);
    }
    const lines = SECTION_LINES[section];
    if (lines) {
      setLine(lines[Math.floor(Math.random() * lines.length)]!);
      mascot.cheerAt = performance.now(); // saltito, sin sonido (cambiar de sección no debe hacer ruido)
    }
    return undefined;
  }, [section]);

  const status = mascot.current();
  const flash = mascot.flash && mascot.flash.until > performance.now() ? mascot.flash.text : null;
  const text = home === 'desk' ? 'Estoy en tu escritorio. Toca el huevo para traerme aquí.' : flash ?? status?.text ?? line;
  const getState = (): MascotState => ({
    mood: mascot.busy ? 'thinking' : performance.now() - mascot.cheerAt < 1800 ? 'happy' : 'idle',
    lean: 0,
    level: 0,
  });
  const poke = () => {
    // El sonido y la cara los pone Dyli según cuántas veces lo toques (sorpresa, cariño, mareo).
    mascot.say(TIPS[Math.floor(Math.random() * TIPS.length)]!, 4500);
  };
  const toggleMute = () => {
    setSoundMuted(!muted);
    setMuted(!muted);
    if (muted) window.setTimeout(() => mascot.sound('pip'), 50);
  };

  return (
    <div className="pio-card" role="complementary" aria-label="Dyli, tu compañero">
      <div className="pio-head">
        <DyliSlot awake={home === 'app'} size={96} onEggClick={() => setDyliHome('app')} eggTitle="Dyli está en tu escritorio: toca el huevo para traerlo aquí">
          <Mascot size={96} getState={getState} onClick={poke} title="Dyli (tócalo para un consejo)" />
        </DyliSlot>
      </div>
      <div className="pio-text">
        <div className="pio-name">
          Dyli
          <button className="pio-mute" onClick={toggleMute} aria-label={muted ? 'Activar sus sonidos' : 'Silenciar sus sonidos'} title={muted ? 'Activar sus sonidos' : 'Silenciar sus sonidos'}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M11 5L6 9H3v6h3l5 4z" />
              {muted ? <path d="M22 9l-6 6M16 9l6 6" /> : <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" />}
            </svg>
          </button>
        </div>
        <p className="pio-line" role="status" aria-live="polite">{text}</p>
        {!flash && status?.progress != null && (
          <i className="pio-progress">
            <b style={{ width: `${Math.round(Math.max(0, Math.min(1, status.progress)) * 100)}%` }} />
          </i>
        )}
        {desk && (
          <button className="pio-desk" onClick={() => void toggleDesk()} title="Dyli flota sobre tus programas: te dice el tono de lo que suena, afina y marca el tempo">
            {home === 'app' ? 'Llevar a Dyli al escritorio' : 'Traer a Dyli aquí'}
          </button>
        )}
      </div>
    </div>
  );
}
