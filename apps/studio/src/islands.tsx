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
  /** Descargar una progresión como MIDI (progressionToMidi + downloadMidi de @imelody/audio). Lo usa Progresiones. */
  descargarProgresionMidi: (p: unknown, tempo: number, pulsos: number, nombre: string) =>
    import('@imelody/audio').then((a) => a.downloadMidi(a.progressionToMidi(p as Parameters<typeof a.progressionToMidi>[0], tempo, pulsos), nombre)),
  /**
   * Teclado MIDI compartido (useMidiKeyboard.ts) sin React, para secciones en Rust (Progresiones). `cbs.estado` recibe
   * { status, ports, deviceLabel, held, sustain } en cada cambio; `nota`, `pad` y `cc`, los eventos con `held` (teclas
   * pulsadas en ese momento). Devuelve { conectar, pulsar, soltar, cerrar }.
   */
  midiTeclado: (cbs: Partial<Record<'estado' | 'nota' | 'pad' | 'cc', (v: unknown) => void>>) => {
    const root = createRoot(document.createElement('div'));
    const kbRef: { kb: { connect(): Promise<void>; press(m: number, v?: number): void; release(m: number): void } | null } = { kb: null };
    let cerrada = false;
    void import('./useMidiKeyboard').then((m) => {
      if (cerrada) return;
      const conHeld = (e: object) => ({ ...e, held: [...m.midiKeyboardState().held] });
      const Puente = () => {
        const kb = m.useMidiKeyboard();
        kbRef.kb = kb;
        const { status, ports, deviceLabel, held, sustain } = kb;
        React.useEffect(() => cbs.estado?.({ status, ports, deviceLabel, held: [...held], sustain }), [status, ports, deviceLabel, held, sustain]);
        m.useMidiNotes((e) => cbs.nota?.(conHeld(e)));
        m.useMidiPads((e) => cbs.pad?.(conHeld(e)));
        m.useMidiCc((e) => cbs.cc?.(conHeld(e)));
        return null;
      };
      root.render(<Puente />);
    });
    return {
      conectar: () => kbRef.kb?.connect(),
      pulsar: (midi: number, vel?: number) => kbRef.kb?.press(midi, vel),
      soltar: (midi: number) => kbRef.kb?.release(midi),
      cerrar: () => {
        cerrada = true;
        queueMicrotask(() => root.unmount());
      },
    };
  },
};

declare global {
  interface Window {
    imelodyIslands: typeof islas;
  }
}

window.imelodyIslands = islas;
window.dispatchEvent(new Event('imelody-islands-ready'));
