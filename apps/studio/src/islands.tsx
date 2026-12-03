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
