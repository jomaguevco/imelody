/**
 * Teclado MIDI compartido por toda la app (pensado para el Arturia MiniLab 3, pero
 * sirve con cualquier controlador).
 *
 * Un único acceso Web MIDI para todos los paneles: se conecta una vez, escucha todas
 * las entradas (el MiniLab 3 abre dos puertos en Windows), sigue las conexiones en
 * caliente y hace sonar lo que se toca con el instrumento elegido en la barra superior.
 *
 * Los pads (notas por el canal 10) se tratan aparte como eventos 'pad', para que no se
 * mezclen con las notas del teclado ni ensucien los acordes.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { fromMidi, type Pitch } from '@imelody/core';
import {
  connectMidiAccess,
  isWebMidiSupported,
  isMinilabPort,
  minilabPadIndex,
  MINILAB3,
  type MidiAccessHandle,
  type MidiEvent,
  type MidiPortInfo,
} from '@imelody/audio';
import { usePlayer } from './usePlayer';
import { desktop } from './desktop';

export type MidiStatus = 'idle' | 'connecting' | 'connected' | 'unsupported' | 'denied';

export interface KeyNoteEvent {
  type: 'on' | 'off';
  midi: number;
  pitch: Pitch;
  /** 0–1 (0 en las sueltas). */
  velocity: number;
  /** De dónde viene: el aparato físico o el teclado en pantalla. */
  source: 'midi' | 'screen';
}

export interface PadEvent {
  type: 'on' | 'off';
  note: number;
  /** Pad 0–7 dentro del banco (-1 si la nota no es de un pad conocido). */
  index: number;
  /** Banco A (36–43) o B (44–51). */
  bank: 'A' | 'B';
  velocity: number;
}

export interface CcEvent {
  controller: number;
  value: number;
  channel: number;
}

export interface MidiKeyboardState {
  supported: boolean;
  status: MidiStatus;
  ports: MidiPortInfo[];
  /** Nombre para mostrar del aparato ("MiniLab 3" si se reconoce). */
  deviceLabel: string | null;
  /** Teclas pulsadas ahora mismo (solo teclado; no pads ni notas sostenidas por el pedal). */
  held: ReadonlySet<number>;
  sustain: boolean;
  /** -1…+1. */
  pitchBend: number;
  /** 0–127. */
  modWheel: number;
  /** Último valor de cada CC recibido. */
  cc: Readonly<Record<number, number>>;
  lastCc: CcEvent | null;
  /** ¿Lo que se toca suena por el reproductor de la app? */
  sound: boolean;
  error: string | null;
}

const AUTO_KEY = 'imelody.midi.auto';
const SOUND_KEY = 'imelody.midi.sound';

function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function storageSet(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* sin almacenamiento */
  }
}

function labelFor(ports: MidiPortInfo[]): string | null {
  if (!ports.length) return null;
  if (ports.some((p) => isMinilabPort(p.name))) return 'MiniLab 3';
  return (ports.find((p) => p.main) ?? ports[0]!).name;
}

/** Curva suave de velocidad: las pulsaciones flojas siguen sonando. */
const velocityCurve = (v: number) => Math.max(0.12, Math.min(1, Math.pow(v / 127, 0.85)));

// --- Gestor único ---------------------------------------------------------------

class MidiKeyboardManager {
  private state: MidiKeyboardState = {
    supported: isWebMidiSupported(),
    status: isWebMidiSupported() ? 'idle' : 'unsupported',
    ports: [],
    deviceLabel: null,
    held: new Set(),
    sustain: false,
    pitchBend: 0,
    modWheel: 0,
    cc: {},
    lastCc: null,
    sound: storageGet(SOUND_KEY) !== '0',
    error: null,
  };
  private listeners = new Set<() => void>();
  private noteSubs = new Set<(e: KeyNoteEvent) => void>();
  private padSubs = new Set<(e: PadEvent) => void>();
  private ccSubs = new Set<(e: CcEvent) => void>();
  private handle: MidiAccessHandle | null = null;
  private connecting: Promise<void> | null = null;
  /** Notas que suenan ahora (pulsadas o retenidas por el pedal). */
  private sounding = new Set<number>();
  /** Notas soltadas con el pedal pisado: se apagan al levantarlo. */
  private sustained = new Set<number>();
  private autoTried = false;

  getState = (): MidiKeyboardState => this.state;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  private set(patch: Partial<MidiKeyboardState>): void {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }

  onNote(fn: (e: KeyNoteEvent) => void): () => void {
    this.noteSubs.add(fn);
    return () => { this.noteSubs.delete(fn); };
  }
  onPad(fn: (e: PadEvent) => void): () => void {
    this.padSubs.add(fn);
    return () => { this.padSubs.delete(fn); };
  }
  onCc(fn: (e: CcEvent) => void): () => void {
    this.ccSubs.add(fn);
    return () => { this.ccSubs.delete(fn); };
  }

  /** Conexión automática: en escritorio siempre; en el navegador, si ya se conectó antes. */
  autoConnect(): void {
    if (this.autoTried) return;
    this.autoTried = true;
    if (!this.state.supported) return;
    if (desktop() || storageGet(AUTO_KEY) === '1') void this.connect(true);
  }

  connect(silent = false): Promise<void> {
    if (!this.state.supported) {
      this.set({ status: 'unsupported' });
      return Promise.resolve();
    }
    if (this.handle) return Promise.resolve();
    if (this.connecting) return this.connecting;
    this.set({ status: 'connecting', error: null });
    // Desbloquea el audio si estamos dentro de un gesto del usuario.
    usePlayer().start().catch(() => {/* se desbloqueará al primer clic */});
    this.connecting = connectMidiAccess({
      onEvent: (e) => this.handleEvent(e),
      onPortsChange: (ports) => this.handlePorts(ports),
    })
      .then((h) => {
        this.handle = h;
        storageSet(AUTO_KEY, '1');
        const ports = h.ports();
        this.set({ status: 'connected', ports, deviceLabel: labelFor(ports) });
      })
      .catch((err: unknown) => {
        this.set({
          status: 'denied',
          error: silent ? null : err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        this.connecting = null;
      });
    return this.connecting;
  }

  disconnect(): void {
    this.handle?.dispose();
    this.handle = null;
    storageSet(AUTO_KEY, null);
    this.allNotesOff();
    this.set({ status: 'idle', ports: [], deviceLabel: null });
  }

  setSound(on: boolean): void {
    if (!on) this.silence();
    storageSet(SOUND_KEY, on ? '1' : '0');
    this.set({ sound: on });
  }

  /** Teclado en pantalla: se comporta igual que una tecla física. */
  press(midi: number, velocity = 0.8): void {
    this.keyOn(midi, velocity, 'screen');
  }
  release(midi: number): void {
    this.keyOff(midi, 'screen');
  }

  /** Suelta todo (al desconectar un aparato, para no dejar notas colgadas). */
  allNotesOff(): void {
    for (const m of [...this.state.held]) this.keyOff(m, 'midi');
    this.sustained.clear();
    this.silence();
    if (this.state.sustain) this.set({ sustain: false });
  }

  private silence(): void {
    const player = usePlayer();
    for (const m of this.sounding) player.noteOff(fromMidi(m));
    this.sounding.clear();
    this.sustained.clear();
  }

  private handlePorts(ports: MidiPortInfo[]): void {
    const lost = this.state.ports.some((p) => !ports.find((q) => q.id === p.id));
    if (lost) this.allNotesOff();
    this.set({ ports, deviceLabel: labelFor(ports) });
  }

  private handleEvent(e: MidiEvent): void {
    switch (e.kind) {
      case 'noteon':
      case 'noteoff': {
        if (e.channel === MINILAB3.padChannel) {
          const index = minilabPadIndex(e.note);
          const evt: PadEvent = {
            type: e.kind === 'noteon' ? 'on' : 'off',
            note: e.note,
            index,
            bank: e.note >= 44 ? 'B' : 'A',
            velocity: e.velocity / 127,
          };
          for (const fn of this.padSubs) fn(evt);
          return;
        }
        if (e.kind === 'noteon') this.keyOn(e.note, velocityCurve(e.velocity), 'midi');
        else this.keyOff(e.note, 'midi');
        return;
      }
      case 'cc': {
        if (e.controller === MINILAB3.sustain) {
          const down = e.value >= 64;
          if (down !== this.state.sustain) {
            if (!down) this.releaseSustained();
            this.set({ sustain: down });
          }
        } else if (e.controller === MINILAB3.modWheel) {
          this.set({ modWheel: e.value });
        } else if (e.controller === 123 || e.controller === 120) {
          // All notes off / all sound off.
          this.allNotesOff();
        }
        const ev: CcEvent = { controller: e.controller, value: e.value, channel: e.channel };
        this.set({ cc: { ...this.state.cc, [e.controller]: e.value }, lastCc: ev });
        for (const fn of this.ccSubs) fn(ev);
        return;
      }
      case 'pitchbend':
        this.set({ pitchBend: e.value });
        return;
      default:
        return;
    }
  }

  private keyOn(midi: number, velocity: number, source: KeyNoteEvent['source']): void {
    if (midi < 0 || midi > 127) return;
    const pitch = fromMidi(midi);
    if (this.state.sound) {
      const player = usePlayer();
      // Volver a tocar una nota que aún suena (p. ej. retenida por el pedal): se reataca.
      if (this.sounding.has(midi)) player.noteOff(pitch);
      this.sustained.delete(midi);
      this.sounding.add(midi);
      player.noteOn(pitch, velocity).catch(() => {/* audio aún no desbloqueado */});
    }
    if (!this.state.held.has(midi)) {
      const held = new Set(this.state.held);
      held.add(midi);
      this.set({ held });
    }
    const evt: KeyNoteEvent = { type: 'on', midi, pitch, velocity, source };
    for (const fn of this.noteSubs) fn(evt);
  }

  private keyOff(midi: number, source: KeyNoteEvent['source']): void {
    if (!this.state.held.has(midi)) return; // suelta sin pulsación previa: se ignora
    const pitch = fromMidi(midi);
    if (this.sounding.has(midi)) {
      if (this.state.sustain && source === 'midi') {
        this.sustained.add(midi);
      } else {
        usePlayer().noteOff(pitch);
        this.sounding.delete(midi);
      }
    }
    const held = new Set(this.state.held);
    held.delete(midi);
    this.set({ held });
    const evt: KeyNoteEvent = { type: 'off', midi, pitch, velocity: 0, source };
    for (const fn of this.noteSubs) fn(evt);
  }

  private releaseSustained(): void {
    const player = usePlayer();
    for (const m of this.sustained) {
      if (this.state.held.has(m)) continue; // sigue pulsada: no se apaga
      player.noteOff(fromMidi(m));
      this.sounding.delete(m);
    }
    this.sustained.clear();
  }
}

const manager = new MidiKeyboardManager();

export interface MidiKeyboard extends MidiKeyboardState {
  connect(): Promise<void>;
  disconnect(): void;
  setSound(on: boolean): void;
  press(midi: number, velocity?: number): void;
  release(midi: number): void;
  allNotesOff(): void;
}

const actions = {
  connect: () => manager.connect(false),
  disconnect: () => manager.disconnect(),
  setSound: (on: boolean) => manager.setSound(on),
  press: (midi: number, velocity?: number) => manager.press(midi, velocity),
  release: (midi: number) => manager.release(midi),
  allNotesOff: () => manager.allNotesOff(),
};

/** Estado del teclado MIDI compartido (se re-renderiza con cada cambio). */
export function useMidiKeyboard(): MidiKeyboard {
  const state = useSyncExternalStore(manager.subscribe, manager.getState, manager.getState);
  useEffect(() => manager.autoConnect(), []);
  return { ...state, ...actions };
}

/** Se suscribe a las teclas (no pads). El callback puede cambiar entre renders. */
export function useMidiNotes(fn: (e: KeyNoteEvent) => void): void {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => manager.onNote((e) => ref.current(e)), []);
}

/** Se suscribe a los pads (notas del canal 10). */
export function useMidiPads(fn: (e: PadEvent) => void): void {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => manager.onPad((e) => ref.current(e)), []);
}

/** Se suscribe a los controles (encoders, faders, pedal…). */
export function useMidiCc(fn: (e: CcEvent) => void): void {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => manager.onCc((e) => ref.current(e)), []);
}

/** Lectura del estado sin React (para lógica puntual). */
export const midiKeyboardState = (): MidiKeyboardState => manager.getState();

/** El gestor compartido, sin React (para la interfaz en Rust: ver islands.tsx). */
export const midiKeyboardManager = manager;
