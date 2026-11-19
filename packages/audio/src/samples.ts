/**
 * Muestras de instrumentos reales (grabaciones, no síntesis).
 *
 * Los archivos van en la app web, en `public/samples/<instrumento>/<nota>.mp3`
 * (con `s` por sostenido: `Ds4.mp3` = D#4). Hay una muestra cada tercera menor
 * aproximadamente; las notas intermedias se obtienen reafinando la más cercana.
 * Origen y licencias en `public/samples/CREDITS.txt`.
 *
 * Se cargan con XMLHttpRequest y no con fetch porque en Electron la app se abre
 * desde `file://`, donde fetch no puede leer archivos locales.
 */

export type SampleSetId =
  | 'piano'
  /** Capas suave (v4) y fuerte (v12) del mismo piano Salamander: el timbre cambia con la fuerza. */
  | 'piano-soft'
  | 'piano-loud'
  | 'guitar-acoustic'
  | 'guitar-nylon'
  | 'guitar-electric'
  | 'bass-electric'
  | 'violin'
  | 'cello'
  | 'flute'
  | 'harmonium';

/** Notas grabadas de cada instrumento. */
export const SAMPLE_SETS: Record<SampleSetId, string[]> = {
  'piano': ['A0', 'C1', 'D#1', 'F#1', 'A1', 'C2', 'D#2', 'F#2', 'A2', 'C3', 'D#3', 'F#3', 'A3', 'C4', 'D#4', 'F#4', 'A4', 'C5', 'D#5', 'F#5', 'A5', 'C6', 'D#6', 'F#6', 'A6', 'C7', 'D#7', 'F#7', 'A7', 'C8'],
  'piano-soft': ['A0', 'C1', 'D#1', 'F#1', 'A1', 'C2', 'D#2', 'F#2', 'A2', 'C3', 'D#3', 'F#3', 'A3', 'C4', 'D#4', 'F#4', 'A4', 'C5', 'D#5', 'F#5', 'A5', 'C6', 'D#6', 'F#6', 'A6', 'C7', 'D#7', 'F#7', 'A7', 'C8'],
  'piano-loud': ['A0', 'C1', 'D#1', 'F#1', 'A1', 'C2', 'D#2', 'F#2', 'A2', 'C3', 'D#3', 'F#3', 'A3', 'C4', 'D#4', 'F#4', 'A4', 'C5', 'D#5', 'F#5', 'A5', 'C6', 'D#6', 'F#6', 'A6', 'C7', 'D#7', 'F#7', 'A7', 'C8'],
  'guitar-acoustic': ['D2', 'F2', 'G#2', 'B2', 'D3', 'F3', 'G#3', 'B3', 'D4', 'F4', 'G#4', 'B4', 'D5'],
  'guitar-nylon': ['B1', 'D2', 'F#2', 'A2', 'C#3', 'E3', 'G3', 'B3', 'D#4', 'F#4', 'A4', 'C#5', 'E5', 'G5', 'A#5'],
  'guitar-electric': ['C#2', 'E2', 'A2', 'C3', 'D#3', 'F#3', 'A3', 'C4', 'D#4', 'F#4', 'A4', 'C5', 'D#5', 'F#5', 'A5', 'C6'],
  'bass-electric': ['C#1', 'E1', 'G1', 'A#1', 'C#2', 'E2', 'G2', 'A#2', 'C#3', 'E3', 'G3', 'A#3', 'C#4', 'E4', 'G4', 'A#4', 'C#5'],
  'violin': ['G3', 'C4', 'E4', 'G4', 'C5', 'E5', 'G5', 'C6', 'E6', 'G6', 'C7'],
  'cello': ['C2', 'D#2', 'G2', 'A#2', 'C#3', 'E3', 'G3', 'A#3', 'C#4', 'E4', 'G4', 'B4', 'C5'],
  'flute': ['C4', 'E4', 'A4', 'C5', 'E5', 'A5', 'C6', 'E6', 'A6', 'C7'],
  'harmonium': ['C2', 'D#2', 'F#2', 'A2', 'C3', 'D#3', 'F#3', 'A3', 'C4', 'D#4', 'G4', 'A#4', 'C#5', 'D5'],
};

let baseUrl = './samples/';

/** Cambia la carpeta de las muestras (por defecto `./samples/`, junto a index.html). */
export function setSampleBaseUrl(url: string): void {
  baseUrl = url.endsWith('/') ? url : `${url}/`;
}

const NOTE_INDEX: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** 'D#4' → 63. */
export function noteNameToMidi(name: string): number {
  const m = /^([A-G])(#?)(-?\d)$/.exec(name);
  if (!m) throw new Error(`Nota no válida: ${name}`);
  return NOTE_INDEX[m[1]!]! + (m[2] ? 1 : 0) + 12 * (Number(m[3]) + 1);
}

function loadArrayBuffer(url: string): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url);
    xhr.responseType = 'arraybuffer';
    // Desde file:// el estado es 0 aunque la lectura haya ido bien.
    xhr.onload = () =>
      (xhr.status === 200 || xhr.status === 0) && xhr.response
        ? resolve(xhr.response as ArrayBuffer)
        : reject(new Error(`No se pudo cargar ${url} (${xhr.status})`));
    xhr.onerror = () => reject(new Error(`No se pudo cargar ${url}`));
    xhr.send();
  });
}

let decoder: BaseAudioContext | null = null;
/** Contexto solo para decodificar: no suena, así que no necesita un gesto del usuario. */
function decodingContext(): BaseAudioContext {
  return (decoder ??= new OfflineAudioContext(2, 1, 48000));
}

/** Muestras decodificadas, por nota ('D#4' → AudioBuffer). */
export type SampleBuffers = Record<string, AudioBuffer>;

const cache = new Map<SampleSetId, Promise<SampleBuffers>>();
const ready = new Map<SampleSetId, SampleBuffers>();

/**
 * Carga (una sola vez) las muestras de un instrumento. Un AudioBuffer sirve en
 * cualquier contexto, así que se comparten entre la reproducción, la exportación
 * a WAV y las tomas grabadas.
 */
export function loadSampleSet(id: SampleSetId): Promise<SampleBuffers> {
  let pending = cache.get(id);
  if (!pending) {
    pending = Promise.all(
      SAMPLE_SETS[id].map(async (note) => {
        const data = await loadArrayBuffer(`${baseUrl}${id}/${note.replace('#', 's')}.mp3`);
        return [note, await decodingContext().decodeAudioData(data)] as const;
      }),
    ).then((entries) => {
      const buffers = Object.fromEntries(entries);
      ready.set(id, buffers);
      return buffers;
    });
    // Si falla (archivos que faltan), se podrá reintentar más tarde.
    pending.catch(() => cache.delete(id));
    cache.set(id, pending);
  }
  return pending;
}

/** Muestras ya cargadas, o null si todavía no lo están. */
export function loadedSampleSet(id: SampleSetId): SampleBuffers | null {
  return ready.get(id) ?? null;
}

/** La muestra más cercana a una nota MIDI y cuánto hay que reafinarla. */
export function nearestSample(buffers: SampleBuffers, midi: number): { buffer: AudioBuffer; playbackRate: number } {
  let best = '';
  let bestDist = Infinity;
  for (const note of Object.keys(buffers)) {
    const d = Math.abs(noteNameToMidi(note) - midi);
    if (d < bestDist) {
      bestDist = d;
      best = note;
    }
  }
  return { buffer: buffers[best]!, playbackRate: Math.pow(2, (midi - noteNameToMidi(best)) / 12) };
}
