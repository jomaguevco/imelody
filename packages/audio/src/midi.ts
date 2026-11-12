/**
 * Exportación a archivos MIDI estándar (SMF tipo 0), sin dependencias.
 *
 * Convierte melodías y progresiones de @imelody/core en bytes .mid que se
 * pueden descargar e importar en cualquier DAW (Ableton, Logic, FL...).
 */

import {
  type Melody,
  type MelodyNote,
  type Progression,
  type Song,
  type DrumVoice,
  toMidi,
  fromMidi,
  voicing,
  arrangedSections,
  DRUM_VOICES,
  STEPS_PER_BEAT,
  drumHits,
} from '@imelody/core';

/** Nota MIDI de percusión (GM) para cada voz de batería. */
const DRUM_MIDI = Object.fromEntries(DRUM_VOICES.map((v) => [v.id, v.midi])) as Record<DrumVoice, number>;

const PPQ = 480; // pulsos (ticks) por negra

interface MidiEvent {
  tick: number;
  /** Bytes del mensaje MIDI (sin delta time). */
  data: number[];
}

/** Codificación de cantidad de longitud variable (VLQ) de MIDI. */
function writeVarLen(value: number): number[] {
  const bytes = [value & 0x7f];
  let v = value >> 7;
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v >>= 7;
  }
  return bytes;
}

function noteEvents(midi: number, startTick: number, durationTicks: number, velocity = 90): MidiEvent[] {
  const clamped = Math.max(0, Math.min(127, Math.round(midi)));
  return [
    { tick: startTick, data: [0x90, clamped, velocity] },
    { tick: startTick + durationTicks, data: [0x80, clamped, 0] },
  ];
}

interface TrackOptions {
  /** BPM: si se indica, se inserta un meta-evento de tempo al inicio. */
  bpm?: number;
  /** Nombre de la pista (meta-evento 0x03). */
  name?: string;
}

function buildTrack(events: MidiEvent[], options: TrackOptions = {}): number[] {
  const track: number[] = [];
  if (options.name) {
    // MIDI no fija una codificación de texto: sin acentos se lee igual en cualquier programa.
    const ascii = options.name.normalize('NFD').replace(/[^\x20-\x7e]/g, '');
    const bytes = [...ascii].map((c) => c.charCodeAt(0));
    track.push(0x00, 0xff, 0x03, ...writeVarLen(bytes.length), ...bytes);
  }
  if (options.bpm) {
    // Tempo meta-evento: microsegundos por negra (delta 0).
    const usPerBeat = Math.round(60_000_000 / options.bpm);
    track.push(
      0x00, 0xff, 0x51, 0x03,
      (usPerBeat >> 16) & 0xff,
      (usPerBeat >> 8) & 0xff,
      usPerBeat & 0xff,
    );
  }

  // En el mismo instante: primero los apagados, luego cambios de programa/controles y al final los
  // encendidos (si no, una nota en el tick 0 sonaría con el instrumento por defecto).
  const order = (d: number[]) => {
    const s = d[0]! & 0xf0;
    return s === 0x80 ? 0 : s === 0x90 ? (d[2] === 0 ? 0 : 2) : 1;
  };
  const sorted = [...events].sort((a, b) => a.tick - b.tick || order(a.data) - order(b.data) || a.data[0]! - b.data[0]!);
  let lastTick = 0;
  for (const ev of sorted) {
    const delta = ev.tick - lastTick;
    lastTick = ev.tick;
    track.push(...writeVarLen(delta), ...ev.data);
  }
  // Fin de pista.
  track.push(0x00, 0xff, 0x2f, 0x00);
  return track;
}

function trackChunk(trackBytes: number[]): number[] {
  const len = trackBytes.length;
  return [
    0x4d, 0x54, 0x72, 0x6b, // "MTrk"
    (len >> 24) & 0xff, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff,
    ...trackBytes,
  ];
}

/** Ensambla un archivo MIDI estándar a partir de una o varias pistas. */
function assembleFile(tracks: number[][]): Uint8Array {
  const format = tracks.length > 1 ? 1 : 0;
  const ntrks = tracks.length;
  const header = [
    0x4d, 0x54, 0x68, 0x64, // "MThd"
    0x00, 0x00, 0x00, 0x06, // longitud cabecera
    0x00, format,
    (ntrks >> 8) & 0xff, ntrks & 0xff,
    (PPQ >> 8) & 0xff, PPQ & 0xff,
  ];
  return Uint8Array.from([...header, ...tracks.flatMap(trackChunk)]);
}

/** Convierte una toma con ritmo en un MIDI multipista: tempo, acordes y melodía. */
export function takeToMidi(
  take: {
    chords: { midis: number[]; beat: number; length: number }[];
    notes: { midi: number; beat: number; length: number }[];
  },
  bpm: number,
): Uint8Array {
  const tracks: number[][] = [buildTrack([], { bpm, name: 'iMelody' })];
  const ticks = (beats: number) => Math.round(beats * PPQ);
  if (take.chords.length > 0) {
    const events = take.chords.flatMap((c) =>
      c.midis.flatMap((m) => noteEvents(m, ticks(c.beat), Math.max(1, ticks(c.length)), 80)),
    );
    tracks.push(buildTrack(events, { name: 'Acordes' }));
  }
  if (take.notes.length > 0) {
    const events = take.notes.flatMap((n) => noteEvents(n.midi, ticks(n.beat), Math.max(1, ticks(n.length)), 95));
    tracks.push(buildTrack(events, { name: 'Melodia' }));
  }
  return assembleFile(tracks);
}

/** Convierte una melodía en bytes de archivo MIDI. */
export function melodyToMidi(melody: Melody, bpm = 120): Uint8Array {
  const events: MidiEvent[] = [];
  for (const n of melody.notes) {
    events.push(
      ...noteEvents(toMidi(n.pitch), Math.round(n.start * PPQ), Math.round(n.duration * PPQ)),
    );
  }
  return assembleFile([buildTrack(events, { bpm, name: 'Melodía' })]);
}

/** Eventos de acordes de una progresión, desplazados `offsetBeats` pulsos. */
function progressionEvents(
  progression: Progression,
  beatsPerChord: number,
  offsetBeats: number,
  baseOctave: number,
): MidiEvent[] {
  const events: MidiEvent[] = [];
  progression.chords.forEach((chord, i) => {
    const startTick = Math.round((offsetBeats + i * beatsPerChord) * PPQ);
    const durTick = Math.round(beatsPerChord * PPQ);
    for (const p of voicing(chord, baseOctave)) {
      events.push(...noteEvents(toMidi(p), startTick, durTick, 80));
    }
  });
  return events;
}

/** Convierte una progresión (cada acorde dura `beatsPerChord`) en bytes MIDI. */
export function progressionToMidi(
  progression: Progression,
  bpm = 120,
  beatsPerChord = 4,
  baseOctave = 4,
): Uint8Array {
  const events = progressionEvents(progression, beatsPerChord, 0, baseOctave);
  return assembleFile([buildTrack(events, { bpm, name: 'Acordes' })]);
}

/**
 * Convierte una canción completa en un archivo MIDI multipista (formato 1):
 * una pista de tempo, una de acordes y una de melodía, recorriendo el arreglo.
 * Las secciones con varios slots de acorde respetan la duración de cada slot.
 */
export function songToMidi(song: Song, baseOctave = 4): Uint8Array {
  const chordEvents: MidiEvent[] = [];
  const melodyEvents: MidiEvent[] = [];
  const drumEvents: MidiEvent[] = [];
  let beatOffset = 0;

  for (const section of arrangedSections(song)) {
    // Acordes: cada slot mantiene su propia duración en pulsos.
    let slotBeat = beatOffset;
    for (const slot of section.chords) {
      for (const p of voicing(slot.chord, baseOctave)) {
        chordEvents.push(
          ...noteEvents(toMidi(p), Math.round(slotBeat * PPQ), Math.round(slot.beats * PPQ), 80),
        );
      }
      slotBeat += slot.beats;
    }
    // Melodías: sus tiempos son relativos al inicio de la sección.
    for (const melody of section.melodies) {
      for (const n of melody.notes) {
        melodyEvents.push(
          ...noteEvents(
            toMidi(n.pitch),
            Math.round((beatOffset + n.start) * PPQ),
            Math.round(n.duration * PPQ),
          ),
        );
      }
    }
    // Avanzamos por la duración de la sección (acordes; si no hay, por melodía).
    const chordBeats = section.chords.reduce((s, c) => s + c.beats, 0);
    const melodyBeats = section.melodies.reduce(
      (max, m) => Math.max(max, m.bars * m.beatsPerBar),
      0,
    );
    const sectionDur = Math.max(chordBeats, melodyBeats);
    // Batería: el patrón se repite en bucle a lo largo de la sección.
    if (section.drums && sectionDur > 0) {
      const hitTicks = Math.round((1 / STEPS_PER_BEAT) * PPQ);
      for (const { voice, beat } of drumHits(section.drums, sectionDur)) {
        const note = DRUM_MIDI[voice];
        const startTick = Math.round((beatOffset + beat) * PPQ);
        // Percusión en canal 10 (índice 9): note-on 0x99 / note-off 0x89.
        drumEvents.push({ tick: startTick, data: [0x99, note, 100] });
        drumEvents.push({ tick: startTick + hitTicks, data: [0x89, note, 0] });
      }
    }
    beatOffset += sectionDur;
  }

  const tempoTrack = buildTrack([], { bpm: song.tempo, name: song.title });
  const tracks = [
    tempoTrack,
    buildTrack(chordEvents, { name: 'Acordes' }),
    buildTrack(melodyEvents, { name: 'Melodía' }),
  ];
  if (drumEvents.length) tracks.push(buildTrack(drumEvents, { name: 'Batería' }));
  return assembleFile(tracks);
}

// --- Importación de archivos MIDI -----------------------------------------

/** Resultado de leer un archivo MIDI: la melodía y el tempo detectado. */
export interface ImportedMidi {
  melody: Melody;
  /** BPM del primer meta-evento de tempo (120 si no había). */
  bpm: number;
}

/**
 * Lee un archivo MIDI estándar (SMF formato 0 o 1) y reconstruye una melodía.
 *
 * Junta las notas de todas las pistas en una sola melodía (sus tiempos van en
 * pulsos, así que la reproducción respeta el ritmo aunque cambie el tempo).
 * Soporta running status, note-on con velocidad 0 como note-off, meta-eventos
 * de tempo y compás, y salta sysex/controladores. Lanza si no es un MIDI válido.
 */
export function midiToMelody(bytes: Uint8Array): ImportedMidi {
  let pos = 0;
  const u16 = (at: number) => (bytes[at]! << 8) | bytes[at + 1]!;
  const u32 = (at: number) =>
    ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0;

  const isTag = (at: number, tag: string) =>
    tag.split('').every((c, i) => bytes[at + i] === c.charCodeAt(0));

  if (bytes.length < 14 || !isTag(0, 'MThd')) {
    throw new Error('No es un archivo MIDI válido.');
  }
  const headerLen = u32(4);
  const ntrks = u16(10);
  const division = u16(12);
  // Solo soportamos división por pulsos (PPQ); ante SMPTE usamos 480 por defecto.
  const ppq = division & 0x8000 ? 480 : division || 480;
  pos = 8 + headerLen;

  /** Lee una cantidad de longitud variable (VLQ) avanzando `pos`. */
  const readVarLen = (): number => {
    let value = 0;
    for (let i = 0; i < 4; i++) {
      const b = bytes[pos++]!;
      value = (value << 7) | (b & 0x7f);
      if ((b & 0x80) === 0) break;
    }
    return value;
  };

  const notes: MelodyNote[] = [];
  let bpm = 120;
  let beatsPerBar = 4;
  // Notas abiertas por (canal, nota) → tick de inicio.
  const open = new Map<number, number>();

  for (let track = 0; track < ntrks && pos + 8 <= bytes.length; track++) {
    if (!isTag(pos, 'MTrk')) break;
    const trackLen = u32(pos + 4);
    const trackEnd = pos + 8 + trackLen;
    pos += 8;

    let absTick = 0;
    let runningStatus = 0;

    while (pos < trackEnd) {
      absTick += readVarLen();
      let status = bytes[pos]!;
      if (status & 0x80) {
        pos++;
        runningStatus = status;
      } else {
        status = runningStatus; // running status: reutiliza el último estado
      }

      if (status === 0xff) {
        // Meta-evento: tipo + longitud + datos.
        const type = bytes[pos++]!;
        const len = readVarLen();
        if (type === 0x51 && len === 3) {
          const us = (bytes[pos]! << 16) | (bytes[pos + 1]! << 8) | bytes[pos + 2]!;
          if (us > 0) bpm = Math.round(60_000_000 / us);
        } else if (type === 0x58 && len >= 2) {
          const numerator = bytes[pos]!;
          const denominator = 1 << bytes[pos + 1]!;
          if (denominator === 4 && numerator > 0) beatsPerBar = numerator;
        }
        pos += len;
      } else if (status === 0xf0 || status === 0xf7) {
        // Sysex: lo saltamos.
        pos += readVarLen();
      } else {
        const command = status & 0xf0;
        const channel = status & 0x0f;
        if (command === 0x90 || command === 0x80) {
          const note = bytes[pos++]!;
          const velocity = bytes[pos++]!;
          const key = (channel << 8) | note;
          if (command === 0x90 && velocity > 0) {
            open.set(key, absTick);
          } else {
            const startTick = open.get(key);
            if (startTick !== undefined) {
              open.delete(key);
              notes.push({
                pitch: fromMidi(note),
                start: startTick / ppq,
                duration: Math.max((absTick - startTick) / ppq, 1 / ppq),
              });
            }
          }
        } else if (command === 0xc0 || command === 0xd0) {
          pos += 1; // program change / channel pressure: 1 byte de datos
        } else {
          pos += 2; // control, pitch bend, aftertouch: 2 bytes de datos
        }
      }
    }
    pos = trackEnd; // realinea por si algún evento dejó `pos` desfasado
  }

  notes.sort((a, b) => a.start - b.start || toMidi(a.pitch) - toMidi(b.pitch));
  const end = notes.reduce((m, n) => Math.max(m, n.start + n.duration), 0);
  const melody: Melody = {
    notes,
    beatsPerBar,
    bars: Math.max(1, Math.ceil(end / beatsPerBar)),
    seed: 0,
  };
  return { melody, bpm };
}

export interface MidiTrackSpec {
  name: string;
  /** Canal MIDI 0–15 (9 = batería GM). */
  channel: number;
  /** Programa GM (instrumento) para que suene parecido al abrirlo; se ignora en la batería. */
  program?: number;
  notes: { midi: number; beat: number; length: number; velocity: number }[];
}

/**
 * MIDI multipista (tipo 1): una pista por instrumento, con tempo y compás. Se abre en FL Studio
 * (y cualquier DAW) con cada instrumento en su canal y las barras de compás en su sitio.
 */
export function multitrackToMidi(tracks: MidiTrackSpec[], bpm: number, beatsPerBar = 4): Uint8Array {
  const head = buildTrack([], { bpm, name: 'iMelody' });
  // Compás (meta 0x58) justo después del tempo, antes del fin de pista.
  head.splice(head.length - 4, 0, 0x00, 0xff, 0x58, 0x04, beatsPerBar, 2, 24, 8);
  const ticks = (beats: number) => Math.round(beats * PPQ);
  const out: number[][] = [head];
  for (const t of tracks) {
    if (!t.notes.length) continue;
    const ch = t.channel & 0x0f;
    const events: MidiEvent[] = [];
    if (t.program !== undefined && ch !== 9) events.push({ tick: 0, data: [0xc0 | ch, t.program & 0x7f] });
    // Por altura: sin duplicados y cada nota acaba como tarde donde empieza la siguiente de la misma
    // altura (si no, el apagado de una cortaría la otra).
    const byPitch = new Map<number, { start: number; end: number; vel: number }[]>();
    for (const n of t.notes) {
      if (!Number.isFinite(n.beat) || !Number.isFinite(n.length) || !Number.isFinite(n.midi) || n.beat < 0) continue;
      const midi = Math.max(0, Math.min(127, Math.round(n.midi)));
      const start = ticks(n.beat);
      const list = byPitch.get(midi) ?? [];
      list.push({ start, end: start + Math.max(1, ticks(n.length)), vel: Math.max(1, Math.min(127, Math.round(n.velocity || 90))) });
      byPitch.set(midi, list);
    }
    for (const [midi, list] of byPitch) {
      list.sort((a, b) => a.start - b.start);
      for (let i = 0; i < list.length; i++) {
        const n = list[i]!;
        if (i > 0 && list[i - 1]!.start === n.start) continue;
        const next = list.slice(i + 1).find((x) => x.start > n.start);
        const end = next ? Math.min(n.end, next.start) : n.end;
        events.push({ tick: n.start, data: [0x90 | ch, midi, n.vel] }, { tick: Math.max(n.start + 1, end), data: [0x80 | ch, midi, 0] });
      }
    }
    out.push(buildTrack(events, { name: t.name }));
  }
  return assembleFile(out);
}

/** Crea un Blob descargable a partir de los bytes MIDI (entorno navegador). */
export function midiBlob(bytes: Uint8Array): Blob {
  return new Blob([bytes as unknown as BlobPart], { type: 'audio/midi' });
}

/** Dispara la descarga de un archivo MIDI en el navegador. */
export function downloadMidi(bytes: Uint8Array, filename = 'imelody.mid'): void {
  const url = URL.createObjectURL(midiBlob(bytes));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.mid') ? filename : `${filename}.mid`;
  a.click();
  URL.revokeObjectURL(url);
}
