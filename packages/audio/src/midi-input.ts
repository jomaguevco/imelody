/**
 * Entrada MIDI en vivo vía Web MIDI API (teclados/controladores físicos).
 *
 * Dos niveles:
 *  - `parseMidiMessage`: traduce los bytes crudos a eventos tipados (nota, control,
 *    pitch bend…), con su canal. Es puro y se puede probar sin hardware.
 *  - `connectMidiAccess`: abre el acceso Web MIDI, escucha TODAS las entradas, sigue
 *    las conexiones/desconexiones en caliente y descarta los mensajes idénticos que
 *    llegan a la vez por dos puertos del mismo aparato.
 *
 * `connectMidiInput` se mantiene por compatibilidad (solo notas).
 * Degrada con elegancia si el navegador no soporta Web MIDI.
 */

import { fromMidi, type Pitch } from '@imelody/core';

// --- Eventos -------------------------------------------------------------------

export interface MidiNoteEvent {
  type: 'noteon' | 'noteoff';
  midi: number;
  pitch: Pitch;
  velocity: number;
}

export type MidiListener = (event: MidiNoteEvent) => void;

/** Evento MIDI de canal ya interpretado. `channel` va de 1 a 16. */
export type MidiEvent =
  | { kind: 'noteon'; channel: number; note: number; velocity: number }
  | { kind: 'noteoff'; channel: number; note: number; velocity: number }
  | { kind: 'cc'; channel: number; controller: number; value: number }
  /** Pitch bend normalizado a -1…+1 (0 = centro). */
  | { kind: 'pitchbend'; channel: number; value: number }
  | { kind: 'aftertouch'; channel: number; value: number }
  | { kind: 'program'; channel: number; program: number };

/**
 * Interpreta un mensaje MIDI de canal. Devuelve null para lo que no es de canal
 * (SysEx, reloj, active sensing…) o está incompleto. Un note-on con velocidad 0 es
 * un note-off, como dicta la norma.
 */
export function parseMidiMessage(data: ArrayLike<number>): MidiEvent | null {
  const status = data[0];
  if (status === undefined || status < 0x80 || status >= 0xf0) return null;
  const command = status & 0xf0;
  const channel = (status & 0x0f) + 1;
  const d1 = data[1];
  const d2 = data[2];
  switch (command) {
    case 0x90:
      if (d1 === undefined) return null;
      return (d2 ?? 0) > 0
        ? { kind: 'noteon', channel, note: d1, velocity: d2! }
        : { kind: 'noteoff', channel, note: d1, velocity: 0 };
    case 0x80:
      if (d1 === undefined) return null;
      return { kind: 'noteoff', channel, note: d1, velocity: d2 ?? 0 };
    case 0xb0:
      if (d1 === undefined || d2 === undefined) return null;
      return { kind: 'cc', channel, controller: d1, value: d2 };
    case 0xe0: {
      if (d1 === undefined || d2 === undefined) return null;
      const raw = (d2 << 7) | d1; // 0…16383, centro 8192
      const value = raw >= 8192 ? (raw - 8192) / 8191 : (raw - 8192) / 8192;
      return { kind: 'pitchbend', channel, value };
    }
    case 0xd0:
      if (d1 === undefined) return null;
      return { kind: 'aftertouch', channel, value: d1 };
    case 0xc0:
      if (d1 === undefined) return null;
      return { kind: 'program', channel, program: d1 };
    default:
      return null; // aftertouch polifónico: no se usa
  }
}

// --- Arturia MiniLab 3 (configuración de fábrica) ------------------------------

/**
 * Mapa de fábrica del Arturia MiniLab 3. Si el usuario lo cambia en el MIDI Control
 * Center los números serán otros; la app degrada a "controles genéricos".
 */
export const MINILAB3 = {
  /** Los pads mandan notas por el canal 10. */
  padChannel: 10,
  /** Banco A: 36–43; banco B: 44–51. */
  padNotes: [36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51],
  /** Encoders 1–8. */
  knobs: [74, 71, 76, 77, 93, 18, 19, 16],
  /** Faders 1–4. */
  faders: [82, 83, 85, 17],
  modWheel: 1,
  sustain: 64,
} as const;

/** Índice de pad (0–7) para una nota del canal de pads, o -1 si no es un pad conocido. */
export function minilabPadIndex(note: number): number {
  if (note >= 36 && note <= 51) return (note - 36) % 8;
  return -1;
}

/** ¿El nombre del puerto parece el puerto principal de un MiniLab 3? */
export function isMinilabMainPort(name: string): boolean {
  const n = name.toLowerCase();
  // Windows expone "Minilab3 MIDI" (teclas, pads, encoders) y "MIDIIN2 (Minilab3)"
  // (modo DAW). macOS: "Minilab3 MIDI" / "Minilab3 DIN THRU"…
  return /mini\s*lab\s*3/.test(n) && !/midiin\d|din\s*thru|mcu|daw/.test(n);
}

/** ¿El nombre del puerto es de un MiniLab 3 (cualquiera de sus puertos)? */
export function isMinilabPort(name: string): boolean {
  return /mini\s*lab\s*3/i.test(name);
}

// --- Acceso Web MIDI -----------------------------------------------------------

// Tipos mínimos de Web MIDI para no depender de @types/webmidi.
interface MidiMessage {
  data: Uint8Array | null;
  timeStamp?: number;
}
interface MidiInputPort {
  id?: string;
  name?: string | null;
  manufacturer?: string | null;
  state?: 'connected' | 'disconnected';
  connection?: 'open' | 'closed' | 'pending';
  open?: () => Promise<unknown>;
  addEventListener(type: 'midimessage', fn: (e: MidiMessage) => void): void;
  removeEventListener(type: 'midimessage', fn: (e: MidiMessage) => void): void;
}
interface MidiConnectionEvent {
  port?: { type?: string; id?: string; state?: string } | null;
}
interface MidiAccess {
  inputs: { forEach(cb: (input: MidiInputPort, key: string) => void): void };
  onstatechange: ((e: MidiConnectionEvent) => void) | null;
}

/** ¿El entorno soporta Web MIDI? */
export function isWebMidiSupported(): boolean {
  return typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator;
}

export interface MidiPortInfo {
  id: string;
  name: string;
  /** ¿Es el puerto principal de un MiniLab 3? */
  main: boolean;
  /** El puerto existe pero no se pudo abrir (p. ej. lo tiene otro programa). */
  busy: boolean;
}

export interface MidiAccessHandle {
  /** Puertos de entrada conectados ahora mismo. */
  ports(): MidiPortInfo[];
  /** Cancela todas las suscripciones. */
  dispose(): void;
}

export interface MidiAccessOptions {
  /** Cada mensaje de canal ya interpretado, con el puerto de origen. */
  onEvent(event: MidiEvent, port: MidiPortInfo): void;
  /** Se llama cuando cambia la lista de puertos (conexión/desconexión en caliente). */
  onPortsChange?(ports: MidiPortInfo[]): void;
  /** Ventana (ms) en la que un mensaje idéntico de otro puerto se considera duplicado. */
  dedupeMs?: number;
}

/**
 * Abre Web MIDI y escucha todas las entradas, incluidas las que se conecten después.
 * Lanza si no hay soporte o el usuario deniega el permiso.
 */
export async function connectMidiAccess(opts: MidiAccessOptions): Promise<MidiAccessHandle> {
  if (!isWebMidiSupported()) {
    throw new Error('Web MIDI no está soportado en este entorno.');
  }
  const request = (navigator as unknown as {
    requestMIDIAccess(o?: { sysex?: boolean }): Promise<MidiAccess>;
  }).requestMIDIAccess;
  const access = await request.call(navigator, { sysex: false });
  const dedupeMs = opts.dedupeMs ?? 8;

  const attached = new Map<string, { port: MidiInputPort; info: MidiPortInfo; fn: (e: MidiMessage) => void }>();
  // Último mensaje visto por contenido: si llega igual desde OTRO puerto casi a la vez, se descarta.
  const recent = new Map<string, { portId: string; at: number }>();
  let disposed = false;

  const portsList = (): MidiPortInfo[] => [...attached.values()].map((a) => ({ ...a.info }));
  const notify = () => opts.onPortsChange?.(portsList());

  const attach = (port: MidiInputPort, key: string) => {
    const id = port.id ?? key;
    if (attached.has(id) || port.state === 'disconnected') return;
    const name = (port.name ?? '').trim() || 'Entrada MIDI';
    const info: MidiPortInfo = { id, name, main: isMinilabMainPort(name), busy: false };
    const fn = (e: MidiMessage) => {
      if (disposed || !e.data) return;
      const evt = parseMidiMessage(e.data);
      if (!evt) return;
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const sig = Array.prototype.join.call(e.data, ',');
      const prev = recent.get(sig);
      if (prev && prev.portId !== id && now - prev.at < dedupeMs) return;
      recent.set(sig, { portId: id, at: now });
      if (recent.size > 256) recent.clear();
      opts.onEvent(evt, info);
    };
    port.addEventListener('midimessage', fn);
    attached.set(id, { port, info, fn });
    // Abrirlo explícitamente permite detectar si otro programa (FL Studio…) lo tiene en exclusiva.
    if (typeof port.open === 'function') {
      port.open().catch(() => {
        info.busy = true;
        notify();
      });
    }
  };

  const detach = (id: string) => {
    const a = attached.get(id);
    if (!a) return;
    a.port.removeEventListener('midimessage', a.fn);
    attached.delete(id);
  };

  const sync = () => {
    const seen = new Set<string>();
    access.inputs.forEach((port, key) => {
      const id = port.id ?? key;
      if (port.state === 'disconnected') return;
      seen.add(id);
      attach(port, key);
    });
    for (const id of [...attached.keys()]) if (!seen.has(id)) detach(id);
    notify();
  };

  sync();
  const prevHandler = access.onstatechange;
  access.onstatechange = (e) => {
    if (disposed) return;
    if (!e.port || e.port.type === 'input' || e.port.type === undefined) sync();
  };

  return {
    ports: portsList,
    dispose() {
      disposed = true;
      for (const id of [...attached.keys()]) detach(id);
      access.onstatechange = prevHandler ?? null;
    },
  };
}

// --- API antigua (solo notas) ---------------------------------------------------

export interface MidiInputHandle {
  /** Nombres de los dispositivos de entrada detectados. */
  inputs: string[];
  /** Cancela la suscripción y libera el acceso. */
  dispose(): void;
}

/**
 * Conecta todas las entradas MIDI disponibles y envía los eventos de nota al
 * listener. Lanza si el navegador no soporta Web MIDI o el usuario lo deniega.
 */
export async function connectMidiInput(listener: MidiListener): Promise<MidiInputHandle> {
  const handle = await connectMidiAccess({
    onEvent(e) {
      if (e.kind === 'noteon' || e.kind === 'noteoff') {
        listener({ type: e.kind, midi: e.note, pitch: fromMidi(e.note), velocity: e.velocity });
      }
    },
  });
  return { inputs: handle.ports().map((p) => p.name), dispose: () => handle.dispose() };
}
