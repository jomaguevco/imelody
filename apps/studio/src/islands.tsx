/**
 * Puente para la interfaz en Rust (apps/studio-rs, Leptos): las secciones que aún son React se montan como
 * «islas» dentro de la app de Rust, y los servicios compartidos de JS (reproductor, volumen, Dyli) quedan a mano.
 *
 *   const isla = imelodyIslands.mount('ScalePanel', elemento, { musicKey })
 *   isla.update({ musicKey: otra })   // mismas props que el componente de React
 *   isla.unmount()
 *
 * Cada sección que se porta a Rust deja de montarse aquí; cuando no quede ninguna, este archivo se va.
 */
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { INSTRUMENTS } from '@imelody/audio';
import '@fontsource-variable/inter';
import '@fontsource-variable/manrope';
import './styles.css';
import { ListenPanel } from './components/ListenPanel';
import { WorksPanel } from './components/WorksPanel';
import { InstIcon, SheetPanel } from './components/SheetPanel';
import { VideoPanel } from './components/VideoPanel';
import { ExplorePanel } from './components/ExplorePanel';
import { TabsPanel } from './components/TabsPanel';
import { DownloadPanel } from './components/DownloadPanel';
import { ScalePanel } from './components/ScalePanel';
import { InstrumentPanel } from './components/InstrumentPanel';
import { CirclePanel } from './components/CirclePanel';
import { ProgressionPanel } from './components/ProgressionPanel';
import { MelodyPanel } from './components/MelodyPanel';
import { MidiPanel } from './components/MidiPanel';
import { ScoreEditorPanel } from './components/ScoreEditorPanel';
import { SongPanel } from './components/SongPanel';
import { TunerPanel } from './components/TunerPanel';
import { MidiStatus } from './components/MidiStatus';
import { Icon } from './icons';
import { DesktopBuddy } from './mascot/DesktopBuddy';
import { Splash } from './mascot/Splash';
import { mascot } from './mascot/store';
import { MY_INSTRUMENTS, SECTION_INSTRUMENT, getMyInstrument, setMyInstrument } from './myInstrument';
import { usePlayer, stopAllPlayback, INSTRUMENT_STORAGE_KEY } from './usePlayer';
import { getMasterVolume, setMasterVolume } from './masterVolume';
import * as notation from '@imelody/notation';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Comp = React.ComponentType<any>;

const COMPONENTES: Record<string, Comp> = {
  ListenPanel, WorksPanel, SheetPanel, VideoPanel, ExplorePanel, TabsPanel, DownloadPanel, ScalePanel,
  InstrumentPanel, CirclePanel, ProgressionPanel, MelodyPanel, MidiPanel, ScoreEditorPanel, SongPanel,
  TunerPanel, MidiStatus, DesktopBuddy, Splash, Icon, InstIcon,
};

interface Isla {
  update(props: Record<string, unknown>): void;
  unmount(): void;
}

function mount(nombre: string, el: HTMLElement, props: Record<string, unknown> = {}): Isla {
  const C = COMPONENTES[nombre];
  if (!C) throw new Error(`Isla desconocida: ${nombre}`);
  const root: Root = createRoot(el);
  let actuales = props;
  const pintar = () => root.render(<C {...actuales} />);
  pintar();
  return {
    update(p) {
      actuales = { ...actuales, ...p };
      pintar();
    },
    unmount() {
      // Desmontar dentro de un render de React avisa; se aplaza a la siguiente vuelta.
      queueMicrotask(() => root.unmount());
    },
  };
}

const player = usePlayer();

const islas = {
  mount,
  componentes: Object.keys(COMPONENTES),
  player,
  instruments: INSTRUMENTS.map((i) => ({ id: i.id, label: i.label })),
  instrumentStorageKey: INSTRUMENT_STORAGE_KEY,
  myInstruments: MY_INSTRUMENTS,
  sectionInstrument: SECTION_INSTRUMENT,
  getMyInstrument,
  setMyInstrument,
  getMasterVolume,
  setMasterVolume,
  stopAllPlayback,
  mascotBeat: (accent: boolean) => mascot.beat(accent),
  /** Pentagramas (VexFlow) hasta que el dibujo pase a Rust. */
  notation,
  /**
   * Afinador en Rust: la entrada de audio de useInstrumentInput sin React (mismas claves, mismos avisos, cuenta como
   * práctica) y Dyli. El análisis de cada frame lo hace Rust (imelody-core).
   */
  afinador: {
    /** Si se pone un MediaStream, se usa en vez del micrófono (pruebas con una señal sintética). */
    streamPrueba: null as MediaStream | null,
    /**
     * Abre la entrada (desde un clic). `onFrame(frame)` recibe el LiveFrame; `onError(texto)` si se corta después.
     * Devuelve `{ stop }` o rechaza con el texto del aviso.
     */
    async start(
      onFrame: (frame: unknown) => void,
      onError: (mensaje: string) => void,
      frameSize: (sampleRate: number) => number,
      keys: { device: string; channel: string } = { device: 'imelody.listen.device', channel: 'imelody.listen.channel' },
    ): Promise<{ stop(): void }> {
      const audio = await import('@imelody/audio');
      const { trackPractice } = await import('./mascot/desk/practice');
      const ERRORES: Record<string, string> = {
        denied: 'No hay permiso para usar la entrada de audio.',
        'not-found': 'No se encontró la interfaz de audio. Revisa que esté conectada.',
        busy: 'Otro programa (FL Studio con ASIO4ALL) tiene ocupada la interfaz.',
        unsupported: 'Este navegador no permite capturar audio.',
      };
      const leer = (k: string) => {
        try {
          return localStorage.getItem(k);
        } catch {
          return null;
        }
      };
      const input = new audio.LiveInput();
      let vivo = true;
      let soltar = () => {};
      const stop = () => {
        vivo = false;
        input.stop();
        soltar();
      };
      try {
        const label = leer(keys.device);
        const prueba = window.imelodyIslands.afinador.streamPrueba;
        const picked = prueba ? { id: undefined } : await audio.pickWorkingAudioInput(label);
        const device = picked.id ? { id: picked.id } : undefined;
        const saved = leer(keys.channel);
        await input.start({
          deviceId: device?.id,
          channel: saved === '0' ? 0 : saved === '1' ? 1 : 'auto',
          frameSize,
          stream: prueba ?? undefined,
          onInterrupted: () => {
            void audio.resolveAudioInput(label).then((now) => onError(now.missing || !device ? 'Se desconectó la entrada de audio. Conéctala y vuelve a empezar.' : ERRORES.busy!));
            stop();
          },
          onFrame: (frame) => {
            if (vivo) onFrame(frame);
          },
        });
      } catch (e) {
        input.stop();
        const kind = e instanceof audio.LiveInputError ? e.kind : 'unknown';
        throw ERRORES[kind] ?? 'No se pudo abrir la entrada de audio.';
      }
      soltar = trackPractice(() => vivo && !document.hidden);
      return { stop };
    },
    /** Dyli dentro del afinador: `set({ mood, lean, level })` cambia lo que hace. */
    mascota(el: HTMLElement, size: number) {
      let estado = { mood: 'idle', lean: 0, level: 0 };
      let root: Root | null = null;
      let fuera = false;
      void import('./mascot/Mascot').then(({ Mascot }) => {
        if (fuera) return;
        root = createRoot(el);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        root.render(<Mascot size={size} getState={() => estado as any} beats={false} />);
      });
      return {
        set(s: typeof estado) {
          estado = s;
        },
        unmount() {
          fuera = true;
          const r = root;
          if (r) queueMicrotask(() => r.unmount());
        },
      };
    },
    cheer: () => mascot.cheer(undefined, 'tuned'),
    /** Pío de «alta»/«baja» y la cara de duda. */
    lado: (side: 'sharp' | 'flat') => {
      mascot.sound(side);
      mascot.react('question', false);
    },
  },
  /** «Melodías»: exportar a MIDI y a audio (@imelody/audio). */
  melodyExport: () =>
    import('@imelody/audio').then((m) => ({
      melodyToMidi: m.melodyToMidi,
      downloadMidi: m.downloadMidi,
      renderMelodyToWav: m.renderMelodyToWav,
      downloadWav: m.downloadWav,
    })),
  /** Teclado MIDI compartido sin React: getState, subscribe, onNote, onPad, autoConnect, connect. */
  midiKeyboard: () => import('./useMidiKeyboard').then((m) => m.midiKeyboardManager),
};

declare global {
  interface Window {
    imelodyIslands: typeof islas;
  }
}

window.imelodyIslands = islas;
window.dispatchEvent(new Event('imelody-islands-ready'));
