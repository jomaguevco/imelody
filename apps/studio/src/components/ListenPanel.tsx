import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SECTION_INSTRUMENT, useMyInstrument } from '../myInstrument';
import {
  type Chord,
  type ChordCandidate,
  type DetectedNote,
  type Key,
  ChordTracker,
  DrumDetector,
  LISTEN_PROFILES,
  type ListenInstrument,
  MelodyTracker,
  ProgressionGate,
  type ChordTrust,
  chordsWithNote,
  soloNote,
  type ChordFilter,
  type FrameAnalysis,
  type QuantizeGrid,
  type Take,
  type TrackerState,
  quantizeTake,
  analyzeFrame,
  basicChordsFilter,
  keyChordsFilter,
  toMidi,
  candidateToChord,
  chord as makeChord,
  chroma,
  chordLabel,
  chordSymbol,
  detectCadence,
  estimateKeyFromChords,
  fromMidi,
  keyToString,
  noteToString,
  recommendedFrameSize,
  romansFromProgression,
  spellPitchClass,
  chordFunction,
  explainNextChords,
  FUNCTION_LABEL,
  type NextEffect,
  type Progression,
} from '@imelody/core';
import {
  type AudioInputDevice,
  type InputChannel,
  type LiveFrame,
  LiveInput,
  LiveInputError,
  downloadWav,
  encodePcm16Wav,
  isLiveInputSupported,
  listAudioInputs,
  onAudioDevicesChanged,
  isFakeMic,
  progressionToMidi,
} from '@imelody/audio';
import { usePlayer } from '../usePlayer';
import { desktop, sendToFlStudio } from '../desktop';
import { buildPianoRollScript, guitarVoicing } from '../flScript';
import { TakeRecorder } from './TakeRecorder';
import { GuidedPractice } from './GuidedPractice';
import { ChordStudy, type Heard } from './ChordStudy';
import { InstrumentChord, diagramKindOf } from './InstrumentChord';
import { DrumStage, EMPTY_DRUM_VIEW, type DrumView } from './DrumStage';
import { MelodyCoach, buildMelody, type MelodyNoteEntry } from './MelodyCoach';
import { appendSectionToSavedSong } from './SongPanel';
import { SmoothFill, SmoothPos } from './SmoothBar';

type Status = 'idle' | 'starting' | 'listening' | 'error';

interface LiveView {
  peakDb: number;
  channel: number;
  channelPeaksDb: number[];
  note: DetectedNote | null;
  /** Lo fiable que es el acorde mostrado. */
  trust: ChordTrust | null;
  /** El acorde mostrado ya es el último guardado. */
  saved: boolean;
  /** La nota más grave de un acorde, con su octava. */
  lowestNote: number | null;
  notes: DetectedNote[];
  chord: ChordCandidate | null;
  alternatives: ChordCandidate[];
  heard: Heard[];
  confirming: number;
}

const TRUST_TEXT: Record<ChordTrust, string> = {
  high: '● Muy fiable',
  medium: '● Dudoso: revisa que sea este',
  low: '● Poco fiable: no se guarda',
};

const EMPTY_VIEW: LiveView = { peakDb: -120, channel: 0, channelPeaksDb: [], note: null, trust: null, saved: false, lowestNote: null, notes: [], chord: null, alternatives: [], heard: [], confirming: 0 };

const EFFECT_LABEL: Record<NextEffect, string> = {
  resolve: 'Resuelve',
  tension: 'Tensión',
  surprise: 'Sorpresa',
  open: 'Abre',
  return: 'Vuelve a la tonalidad',
};

const CADENCE_LABEL: Record<string, string> = {
  authentic: 'Termina con fuerza: cadencia auténtica (V–I).',
  plagal: 'Termina suave: cadencia plagal (IV–I).',
  half: 'Queda en suspenso: semicadencia, pide continuar.',
  deceptive: 'Sorprende: cadencia rota.',
};

const ERROR_TEXT: Record<string, string> = {
  denied:
    'No hay permiso para usar la entrada de audio. Permítelo en el navegador y revisa Configuración de Windows › Privacidad › Micrófono.',
  'not-found': 'No se encontró esa entrada de audio. Revisa que la interfaz esté conectada y encendida.',
  busy:
    'FL Studio tiene ocupada la interfaz con ASIO4ALL. Cierra FL, pulsa Empezar a escuchar aquí y vuelve a abrirlo; o en FL ve a Opciones › Ajustes de audio y prueba "FL Studio ASIO" como dispositivo.',
  unsupported: 'Este navegador no permite capturar audio. Usa la app de escritorio, Chrome o Edge.',
  unknown: 'No se pudo abrir la entrada de audio.',
  unplugged: 'Se desconectó la interfaz de audio. Vuelve a conectarla, o elige otra entrada, y pulsa Empezar a escuchar.',
};

const DEVICE_KEY = 'imelody.listen.device';
const CHANNEL_KEY = 'imelody.listen.channel';
const SAMPLE_SECONDS = 20;

/** La UMC22 aparece en Windows con el nombre de su chip: "USB Audio CODEC". */
const INTERFACE_PATTERN = /USB Audio CODEC|UMC\d|U-?PHORIA|Behringer|Focusrite|Scarlett|Audient|MOTU|Steinberg|PreSonus/i;
const isUmc = (label: string) => /USB Audio CODEC|UMC\d|U-?PHORIA/i.test(label);
const isVirtualEntry = (d: AudioInputDevice) => d.id === 'default' || d.id === 'communications';

function deviceName(label: string): string {
  const clean = label.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, '').replace(/\s+\)/g, ')');
  return isUmc(label) ? `UMC22 · ${clean}` : clean;
}

function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function storageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* sin almacenamiento: se elegirá de nuevo la próxima vez */
  }
}

/** La entrada a usar: la que elegiste antes o, si no, tu interfaz de audio. */
function pickDevice(list: AudioInputDevice[]): AudioInputDevice | null {
  const real = list.filter((d) => !isVirtualEntry(d) && d.label);
  const remembered = storageGet(DEVICE_KEY);
  // Sin la interfaz, un micro de verdad: el predeterminado de Windows puede ser uno virtual y mudo (Iriun Webcam).
  return real.find((d) => d.label === remembered) ?? real.find((d) => INTERFACE_PATTERN.test(d.label)) ?? real.find((d) => !isFakeMic(d.label)) ?? null;
}

function levelAdvice(peakDb: number): { text: string; tone: 'ok' | 'warn' | 'bad' } {
  if (peakDb > -1) return { text: 'Saturando: baja la ganancia de la interfaz', tone: 'bad' };
  if (peakDb < -45) return { text: 'Sin señal o muy baja: toca y sube la ganancia', tone: 'warn' };
  if (peakDb < -30) return { text: 'Señal baja: sube un poco la ganancia', tone: 'warn' };
  return { text: 'Buen nivel', tone: 'ok' };
}

const chordKey = (c: Chord) => chordSymbol(c);

/** La rejilla que eligió el grabador: FL debe recibir la toma igual que se ve. */
function storedGrid(): QuantizeGrid {
  const saved = Number(storageGet('imelody.take.grid') ?? 0.5);
  return saved === 0 || saved === 0.25 || saved === 1 ? saved : 0.5;
}

const SESSION_KEY = 'imelody.listen.session';

/** Lo último que tenías en la pestaña, leído una sola vez al arrancar. */
let sessionCache: { chords: Chord[]; melody: MelodyNoteEntry[]; played: WeakMap<Chord, number[]>; take: Take | null } | null = null;
function loadSession() {
  if (sessionCache) return sessionCache;
  const played = new WeakMap<Chord, number[]>();
  const session = { chords: [] as Chord[], melody: [] as MelodyNoteEntry[], played, take: null as Take | null };
  try {
    const saved = JSON.parse(storageGet(SESSION_KEY) ?? '{}') as {
      chords?: { chord: Chord; played: number[] }[];
      melody?: MelodyNoteEntry[];
      take?: Take | null;
    };
    for (const item of saved.chords ?? []) {
      session.chords.push(item.chord);
      played.set(item.chord, item.played ?? []);
    }
    session.melody = saved.melody ?? [];
    session.take = saved.take ?? null;
  } catch {
    /* guardado corrupto: se empieza de cero */
  }
  sessionCache = session;
  return session;
}

type ChordSet = 'basic' | 'key' | 'all';
const CHORD_SET_KEY = 'imelody.listen.chordset';
const INSTRUMENT_KEY = 'imelody.listen.instrument';

/** Orden y textos del selector de instrumento. */
const INSTRUMENTS: { id: ListenInstrument; hint: string }[] = [
  { id: 'electric', hint: 'Conecta la guitarra a la interfaz y rasguea.' },
  { id: 'acoustic', hint: 'Conéctala por su pastilla o ponle un micro delante, a un palmo de la boca, y rasguea.' },
  { id: 'bass', hint: 'Conecta el bajo a la interfaz. Reconoce cada nota, también en la cuerda Mi grave.' },
  { id: 'ukulele', hint: 'Por pastilla o micro. Entiende la afinación reentrante (sol agudo): no inventa inversiones.' },
  { id: 'charango', hint: 'Por pastilla o micro. Entiende sus órdenes dobles y su afinación reentrante.' },
  { id: 'violin', hint: 'Por pastilla o micro. Sigue cada nota aunque hagas vibrato, y las dobles cuerdas.' },
  { id: 'piano', hint: 'Un piano o teclado por cable o micro. Reconoce acordes con las dos manos e inversiones.' },
  { id: 'drums', hint: 'Pon un micro cerca de la batería. Distingue bombo, caja, toms y platos y calcula el tempo.' },
];
const isListenInstrument = (v: string | null): v is ListenInstrument => INSTRUMENTS.some((i) => i.id === v);

/** Lo que recibe cada herramienta (toma, práctica) por cada frame de audio analizado. */
export interface FrameEvent {
  frame: LiveFrame;
  analysis: FrameAnalysis;
  state: TrackerState;
}

export function ListenPanel({
  musicKey,
  tempo,
  beatsPerBar,
  onStopMetronome,
  onSelectKey,
  onOpenSong,
  onError,
  active = true,
  onTempoChange,
}: {
  musicKey: Key;
  tempo: number;
  beatsPerBar: number;
  onStopMetronome: () => void;
  onSelectKey: (k: Key) => void;
  onOpenSong: () => void;
  onError?: (m: string) => void;
  /** La pestaña está a la vista: solo entonces responden los atajos de teclado. */
  active?: boolean;
  /** Cambia el tempo de toda la app (lo usa la batería). */
  onTempoChange?: (bpm: number) => void;
}) {
  const player = usePlayer();
  const [status, setStatus] = useState<Status>('idle');
  const [errorText, setErrorText] = useState<string | null>(null);
  const [devices, setDevices] = useState<AudioInputDevice[]>([]);
  const [deviceId, setDeviceId] = useState<string>('');
  const [channel, setChannel] = useState<InputChannel>(() => {
    const saved = storageGet(CHANNEL_KEY);
    return saved === '0' ? 0 : saved === '1' ? 1 : 'auto';
  });
  const [monoMix, setMonoMix] = useState(false);
  const [sampleProgress, setSampleProgress] = useState<number | null>(null);
  const [channels, setChannels] = useState(1);
  const [sampleRate, setSampleRate] = useState(0);
  const [view, setView] = useState<LiveView>(EMPTY_VIEW);
  const [autoCapture, setAutoCapture] = useState(true);
  const [chords, setChords] = useState<Chord[]>(() => loadSession().chords);
  const [lastDetected, setLastDetected] = useState<Chord | null>(null);
  const [beats, setBeats] = useState(4);
  const [message, setMessage] = useState<string | null>(null);
  const [sampleSaved, setSampleSaved] = useState<string | null>(null);
  const [draggable, setDraggable] = useState<string | null>(null);
  const [useDetectedKey, setUseDetectedKey] = useState(true);
  const [chordSet, setChordSet] = useState<ChordSet>(() => {
    const saved = storageGet(CHORD_SET_KEY);
    return saved === 'key' || saved === 'all' ? saved : 'basic';
  });
  /** Acorde que se está practicando: índice en la progresión o un acorde suelto. */
  const [study, setStudy] = useState<{ chord: Chord; index: number | null } | null>(null);
  const [justAdded, setJustAdded] = useState<Chord | null>(null);
  /** Aviso con "Deshacer" tras cada cambio de la progresión. */
  const [undoHint, setUndoHint] = useState<string | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  /** Se está tocando con distorsión (pedalera o amplificador simulado). */
  const [effects, setEffects] = useState(false);
  const [instrument, setInstrument] = useState<ListenInstrument>(() => {
    const saved = storageGet(INSTRUMENT_KEY);
    return isListenInstrument(saved) ? saved : 'electric';
  });
  const [drumView, setDrumView] = useState<DrumView>(EMPTY_DRUM_VIEW);
  const [melodyMode, setMelodyMode] = useState(false);
  const [melodyEntries, setMelodyEntries] = useState<MelodyNoteEntry[]>(() => loadSession().melody);
  const [otherInputHasSignal, setOtherInputHasSignal] = useState(false);
  const [take, setTake] = useState<Take | null>(() => loadSession().take);
  /** Herramienta que está usando la guitarra: mientras tanto no se captura la progresión. */
  const [activeTool, setActiveTool] = useState<'take' | 'practice' | null>(null);

  const inputRef = useRef<LiveInput | null>(null);
  const trackerRef = useRef(new ChordTracker());
  const gateRef = useRef(new ProgressionGate());
  const trustRef = useRef(new WeakMap<Chord, ChordTrust>());
  const keyRef = useRef(musicKey);
  const autoRef = useRef(autoCapture);
  const lastPaintRef = useRef(0);
  const identicalFramesRef = useRef(0);
  const playedRef = useRef(loadSession().played);
  const melodyTrackerRef = useRef(new MelodyTracker());
  const melodyHandlerRef = useRef<((midi: number) => void) | null>(null);
  const filterRef = useRef<ChordFilter | undefined>(undefined);
  const capturePausedRef = useRef(false);
  const melodyModeRef = useRef(false);
  const channelRef = useRef(channel);
  const silentFramesRef = useRef(0);
  const frameHandlersRef = useRef(new Set<(event: FrameEvent) => void>());
  const historyRef = useRef<{ chords: Chord[]; melody: MelodyNoteEntry[] }[]>([]);
  const chordsRef = useRef(chords);
  const melodyRef = useRef(melodyEntries);
  const distortionRef = useRef(0);
  const instrumentRef = useRef(instrument);
  const drumRef = useRef(new DrumDetector());
  instrumentRef.current = instrument;
  chordsRef.current = chords;
  melodyRef.current = melodyEntries;
  keyRef.current = musicKey;
  autoRef.current = autoCapture;
  capturePausedRef.current = study !== null || activeTool !== null || !active;
  melodyModeRef.current = melodyMode;
  channelRef.current = channel;

  const refreshDevices = useCallback(async () => {
    try {
      const list = await listAudioInputs();
      setDevices(list);
      const chosen = pickDevice(list);
      // Si la elegida ya no está (se desenchufó la UMC22), no se guarda su id viejo: se pasa a la que haya.
      setDeviceId((current) => (current && list.some((d) => d.id === current) ? current : chosen?.id ?? ''));
    } catch {
      /* sin permiso aún: la lista se rellena al empezar a escuchar */
    }
  }, []);

  useEffect(() => {
    void refreshDevices();
    return onAudioDevicesChanged(() => void refreshDevices());
  }, [refreshDevices]);

  useEffect(() => () => inputRef.current?.stop(), []);

  /** Guarda el estado actual antes de cambiar la progresión, para poder deshacerlo. */
  const remember = useCallback((hint: string) => {
    historyRef.current.push({ chords: chordsRef.current, melody: melodyRef.current });
    if (historyRef.current.length > 50) historyRef.current.shift();
    setCanUndo(true);
    setUndoHint(hint);
  }, []);

  const undo = useCallback(() => {
    const last = historyRef.current.pop();
    if (!last) return;
    setChords(last.chords);
    setMelodyEntries(last.melody);
    setStudy(null);
    setCanUndo(historyRef.current.length > 0);
    setUndoHint(null);
    setMessage('Deshecho.');
    // Si deshaces un acorde guardado, tocarlo otra vez debe poder guardarlo de nuevo.
    trackerRef.current.forgetLastCommit();
    gateRef.current.forgetLastCommit();
  }, []);

  const stop = useCallback(() => {
    inputRef.current?.stop();
    inputRef.current = null;
    setSampleProgress(null);
    setStatus('idle');
    setView(EMPTY_VIEW);
  }, []);

  const start = async (id = deviceId) => {
    setStatus('starting');
    setErrorText(null);
    setMonoMix(false);
    identicalFramesRef.current = 0;
    inputRef.current?.stop();
    const input = new LiveInput();
    inputRef.current = input;
    trackerRef.current.reset();
    gateRef.current.reset();
    melodyTrackerRef.current.reset();
    drumRef.current.reset();
    setDrumView(EMPTY_DRUM_VIEW);
    silentFramesRef.current = 0;
    try {
      const info = await input.start({
        deviceId: id || undefined,
        channel: channelRef.current,
        frameSize: recommendedFrameSize,
        onInterrupted: () => {
          // ¿Se desenchufó o la acaparó otro programa? Mirando si sigue conectada.
          void listAudioInputs()
            .then((list) => list.some((d) => d.id === id))
            .catch(() => true)
            .then((still) => setErrorText(still || !id ? ERROR_TEXT.busy! : ERROR_TEXT.unplugged!));
          setStatus('error');
        },
        onFrame: (frame) => {
          // La batería no tiene notas: otro detector, y ni acordes ni progresión.
          if (instrumentRef.current === 'drums') {
            const drums = drumRef.current;
            const hits = drums.update(frame.samples, frame.sampleRate, frame.timeMs);
            if (hits.length === 0 && frame.timeMs - lastPaintRef.current < 80) return;
            lastPaintRef.current = frame.timeMs;
            const recent = drums.recentHits();
            setDrumView({ hits: [...recent], last: recent[recent.length - 1] ?? null, bpm: drums.tempo(), nowMs: frame.timeMs });
            setView((v) => ({ ...v, peakDb: frame.peakDb, channel: frame.channel, channelPeaksDb: frame.channelPeaksDb }));
            return;
          }
          const filter = filterRef.current;
          const instrumentNow = instrumentRef.current;
          const analysis = analyzeFrame(frame.samples, frame.sampleRate, { key: keyRef.current, filter, instrument: instrumentNow });
          const state = trackerRef.current.update(analysis, frame.timeMs, { key: keyRef.current, filter, instrument: instrumentNow });
          for (const handler of frameHandlersRef.current) handler({ frame, analysis, state });
          if (melodyModeRef.current) {
            const note = melodyTrackerRef.current.update(analysis, frame.timeMs);
            if (note !== null) melodyHandlerRef.current?.(note);
          }
          // Silencio digital absoluto y sostenido: otro programa se quedó con la interfaz.
          silentFramesRef.current = frame.peakDb <= -119 ? silentFramesRef.current + 1 : 0;
          if (silentFramesRef.current === 60) setErrorText(ERROR_TEXT.busy!);
          if (silentFramesRef.current === 0) setErrorText((t) => (t === ERROR_TEXT.busy ? null : t));
          // Más de 2 s con los dos canales idénticos: no es casualidad.
          if (frame.channelsIdentical) {
            identicalFramesRef.current += 1;
            if (identicalFramesRef.current === 40) setMonoMix(true);
          } else if (frame.channelPeaksDb.every((db) => db > -90)) {
            identicalFramesRef.current = 0;
            setMonoMix(false);
          }
          // Practicando acordes o melodía no se guarda nada en la progresión: ni siquiera cuenta.
          const capturing = !capturePausedRef.current && !melodyModeRef.current;
          const gate = capturing ? gateRef.current.update(analysis, state, frame.timeMs, instrumentNow) : null;
          if (gate?.commit) {
            const committed = candidateToChord(gate.commit, keyRef.current);
            playedRef.current.set(committed, gate.commitNotes);
            if (gate.trust) trustRef.current.set(committed, gate.trust);
            setLastDetected(committed);
            if (autoRef.current) {
              remember(`Guardado ${chordSymbol(committed)}`);
              setChords((prev) => [...prev, committed]);
              setJustAdded(committed);
            }
          }
          // ¿Suena con distorsión? Solo se mide mientras se toca; el detector ya se adapta solo.
          if (!state.belowFloor && analysis.distortion !== undefined) {
            distortionRef.current += (analysis.distortion - distortionRef.current) * 0.05;
            const d = distortionRef.current;
            setEffects((on) => (on ? d > 0.3 : d > 0.55));
          }
          // La interfaz se repinta menos que el análisis.
          if (frame.timeMs - lastPaintRef.current < 80) return;
          lastPaintRef.current = frame.timeMs;
          // Lo que no destaca del reposo de la entrada (zumbido, cuerdas vibrando) no se muestra.
          const notes = state.belowFloor ? [] : analysis.notes;
          const pitchClasses = new Set(notes.map((n) => ((n.midi % 12) + 12) % 12));
          // En el bajo manda la nota recién tocada: la cola de la anterior no la convierte en acorde.
          const isBass = instrumentNow === 'bass';
          const bassPitch = isBass && analysis.pitch && analysis.pitch.clarity >= 0.7 ? analysis.pitch : null;
          let solo = state.belowFloor
            ? null
            : soloNote(analysis) ?? (bassPitch ? { midi: bassPitch.midi, frequency: bassPitch.frequency, cents: bassPitch.cents, strength: 1 } : null);
          // Un acorde de piano que se apaga deja sonar sobre todo su tecla grave: sin un ataque nuevo,
          // esa nota sigue siendo el acorde, no una tecla sola.
          if (solo && instrumentNow === 'piano' && state.chord && analysis.newNote === null && !melodyModeRef.current) {
            const pcs = new Set(candidateToChord(state.chord).notes.map(chroma));
            if (pcs.has(((solo.midi % 12) + 12) % 12)) solo = null;
          }
          setView({
            peakDb: frame.peakDb,
            channel: frame.channel,
            channelPeaksDb: frame.channelPeaksDb,
            // Una nota sola se nombra por su periodo: un armónico no la convierte en acorde.
            note: solo ?? (pitchClasses.size === 1 ? notes[0]! : null),
            lowestNote: solo || state.belowFloor || pitchClasses.size < 2 ? null : analysis.lowestNote,
            notes: solo ? [solo] : notes,
            // En el bajo, notas seguidas no son un acorde: solo cuenta si suena uno ahora mismo.
            chord: solo || (isBass && analysis.candidates.length === 0) ? null : (gate?.chord ?? state.chord),
            trust: solo ? null : (gate?.trust ?? null),
            saved: !!gate?.alreadySaved,
            alternatives: solo ? [] : state.alternatives,
            heard: state.heard,
            confirming: gate && !gate.alreadySaved ? gate.progress : 0,
          });
          // ¿La señal está en la otra entrada? Con la UMC22, la guitarra entra por la 2.
          const peaks = frame.channelPeaksDb;
          if (peaks.length === 2) {
            const other = peaks[frame.channel === 0 ? 1 : 0]!;
            setOtherInputHasSignal(other > -40 && other > peaks[frame.channel]! + 15);
          }
        },
      });
      setChannels(info.channels);
      setSampleRate(info.sampleRate);
      const list = await listAudioInputs();
      setDevices(list);
      if (!id) {
        // La primera vez los nombres no se conocen hasta tener permiso: ahora sí, pasamos
        // a tu interfaz en vez de quedarnos con la predeterminada de Windows.
        const chosen = pickDevice(list);
        if (chosen) {
          setDeviceId(chosen.id);
          // Se recuerda: practicar en Partituras, Tablaturas o Explorar usa esta misma entrada.
          storageSet(DEVICE_KEY, chosen.label);
          // La UMC22 tiene el micro en la entrada 1 y el instrumento en la 2.
          if (isUmc(chosen.label) && storageGet(CHANNEL_KEY) === null) {
            channelRef.current = 1;
            setChannel(1);
            storageSet(CHANNEL_KEY, '1');
          }
          void start(chosen.id);
          return;
        }
        const active = list.find((d) => !isVirtualEntry(d) && d.label === info.label.replace(/^(Default|Predeterminado|Communications) - /, ''));
        if (active) setDeviceId(active.id);
      }
      setStatus('listening');
    } catch (e) {
      inputRef.current = null;
      const kind = e instanceof LiveInputError ? e.kind : 'unknown';
      setErrorText(ERROR_TEXT[kind] ?? ERROR_TEXT.unknown!);
      setStatus('error');
    }
  };

  const changeDevice = (id: string) => {
    setDeviceId(id);
    const device = devices.find((d) => d.id === id);
    if (device) storageSet(DEVICE_KEY, device.label);
    if (status === 'listening') void start(id);
  };

  const changeChannel = (value: InputChannel) => {
    setChannel(value);
    storageSet(CHANNEL_KEY, String(value));
    inputRef.current?.setChannel(value);
  };

  /** Graba lo que entra por la interfaz para ajustar el detector con tu sonido real. */
  const recordSample = async () => {
    const input = inputRef.current;
    if (!input) return;
    setSampleProgress(0);
    setMessage(null);
    try {
      const { channels: audio, sampleRate: rate } = await input.record(SAMPLE_SECONDS, setSampleProgress);
      const bytes = encodePcm16Wav(audio, rate);
      const name = `muestra ${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}`;
      const bridge = desktop();
      if (bridge) {
        const saved = await bridge.saveRecording(bytes, name);
        if (!saved.ok) throw new Error(saved.message ?? 'No se pudo guardar la muestra.');
        setSampleSaved(saved.path ?? null);
      } else {
        downloadWav(bytes, name);
        setSampleSaved(`${name}.wav (en Descargas)`);
      }
    } catch (e) {
      onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setSampleProgress(null);
    }
  };

  const changeInstrument = (value: ListenInstrument) => {
    setInstrument(value);
    instrumentRef.current = value;
    storageSet(INSTRUMENT_KEY, value);
    // Lo oído con otro instrumento no vale para este.
    trackerRef.current.reset();
    gateRef.current.reset();
    melodyTrackerRef.current.reset();
    drumRef.current.reset();
    distortionRef.current = 0;
    setEffects(false);
    setLastDetected(null);
    setDrumView(EMPTY_DRUM_VIEW);
    setView((v) => ({ ...EMPTY_VIEW, peakDb: v.peakDb, channel: v.channel, channelPeaksDb: v.channelPeaksDb }));
    if (value === 'drums') {
      setMelodyMode(false);
      setStudy(null);
    }
  };  // «Yo toco» cambia lo que se escucha (Tocar libre).
  const [myInst] = useMyInstrument();
  const firstInst = useRef(true);
  useEffect(() => {
    if (firstInst.current) {
      firstInst.current = false;
      return;
    }
    const want = SECTION_INSTRUMENT[myInst].listen as ListenInstrument | undefined;
    if (want && want !== instrumentRef.current) changeInstrument(want);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myInst]);


  const changeChordSet = (value: ChordSet) => {
    setChordSet(value);
    storageSet(CHORD_SET_KEY, value);
  };

  const registerFrameHandler = useCallback((handler: (event: FrameEvent) => void) => {
    const handlers = frameHandlersRef.current;
    handlers.add(handler);
    return () => {
      handlers.delete(handler);
    };
  }, []);

  const playedOf = useCallback((c: Chord) => playedRef.current.get(c) ?? [], []);
  const getInput = useCallback(() => inputRef.current, []);
  const getFilter = useCallback(() => filterRef.current, []);

  /** Una herramienta toma la guitarra: pausa lo demás, también el metrónomo general. */
  const toolBusy = useCallback(
    (tool: 'take' | 'practice', busy: boolean) => {
      setActiveTool(busy ? tool : null);
      if (busy) {
        setStudy(null);
        setMelodyMode(false);
        player.stop();
        onStopMetronome();
      }
    },
    [onStopMetronome, player],
  );
  const onTakeBusy = useCallback((busy: boolean) => toolBusy('take', busy), [toolBusy]);
  const onPracticeBusy = useCallback((busy: boolean) => toolBusy('practice', busy), [toolBusy]);

  const useTakeChords = (t: Take) => {
    const list = t.chords.map((c) => {
      playedRef.current.set(c.chord, c.played);
      return c.chord;
    });
    remember('Progresión sustituida por la toma');
    setChords(list);
    setMelodyEntries([]);
    setMessage('La toma ya es tu progresión.');
  };

  const registerNoteHandler = useCallback((handler: ((midi: number) => void) | null) => {
    melodyHandlerRef.current = handler;
  }, []);

  /* ---------------- Tonalidad y progresión ---------------- */

  const keyEstimate = useMemo(() => estimateKeyFromChords(chords)[0]?.key ?? null, [chords]);
  const activeKey = useDetectedKey && keyEstimate ? keyEstimate : musicKey;

  const progression = useMemo<Progression>(
    () => ({ key: activeKey, chords, romans: romansFromProgression(activeKey, chords) }),
    [activeKey, chords],
  );
  const cadence = useMemo(() => detectCadence(progression), [progression]);
  const suggestions = useMemo(() => {
    const seen = new Set<string>();
    return explainNextChords(progression).filter((s) => {
      const k = chordKey(s.chord);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }, [progression]);
  const lastChord = chords[chords.length - 1] ?? null;
  const lastRoman = progression.romans[progression.romans.length - 1] ?? '';

  const secondsPerChord = (60 / tempo) * beats;

  // El filtro elegido se aplica al detector en directo.
  useEffect(() => {
    filterRef.current =
      chordSet === 'all' ? undefined : chordSet === 'key' ? keyChordsFilter(activeKey) : basicChordsFilter;
  }, [chordSet, activeKey]);

  // El último acorde añadido se resalta un momento.
  useEffect(() => {
    if (!justAdded) return;
    const timer = window.setTimeout(() => setJustAdded(null), 1600);
    return () => window.clearTimeout(timer);
  }, [justAdded]);

  // El aviso de "Deshacer" se queda unos segundos; Ctrl+Z sigue funcionando después.
  useEffect(() => {
    if (!undoHint) return;
    const timer = window.setTimeout(() => setUndoHint(null), 6000);
    return () => window.clearTimeout(timer);
  }, [undoHint]);

  useEffect(() => {
    storageSet(
      SESSION_KEY,
      JSON.stringify({
        chords: chords.map((chord) => ({ chord, played: playedRef.current.get(chord) ?? [] })),
        melody: melodyEntries,
        take,
      }),
    );
  }, [chords, melodyEntries, take]);

  // Mantiene al día el script de FL: siempre tiene tu progresión y tu melodía actuales.
  useEffect(() => {
    const bridge = desktop();
    if (!bridge) return;
    const melody = buildMelody(melodyEntries, chords.length, beats);
    void bridge.updateFlScript(
      buildPianoRollScript({
        chords: chords.map((c) => ({ name: chordSymbol(c), notes: guitarVoicing(c, playedRef.current.get(c) ?? []) })),
        melody: melody.notes.map((n) => ({ midi: toMidi(n.pitch), start: n.start, length: n.duration })),
        beatsPerChord: beats,
        take: take
          ? (() => {
              const q = quantizeTake(take, storedGrid());
              return {
                bpm: q.bpm,
                chords: q.chords.map((c) => ({ name: chordSymbol(c.chord), notes: guitarVoicing(c.chord, c.played), start: c.beat, length: c.length })),
                melody: q.notes.map((n) => ({ midi: n.midi, start: n.beat, length: n.length })),
              };
            })()
          : null,
      }),
    );
  }, [chords, melodyEntries, beats, take]);

  const hearChord = (c: Chord) => {
    player.stop();
    player.playChord(c, 1.2).catch((e) => onError?.(e instanceof Error ? e.message : String(e)));
  };
  /** Tu último acorde y el sugerido, seguidos: para oír el paso, no solo el acorde. */
  const hearStep = (c: Chord) => {
    if (!lastChord) return hearChord(c);
    player.stop();
    player
      .playProgression({ key: activeKey, chords: [lastChord, c], romans: [] }, 1)
      .catch((e) => onError?.(e instanceof Error ? e.message : String(e)));
  };
  const hearAll = () => {
    if (chords.length === 0) return;
    player.stop();
    player.playProgression(progression, secondsPerChord).catch((e) => onError?.(e instanceof Error ? e.message : String(e)));
  };

  const addChord = (c: Chord) => {
    remember(`Añadido ${chordSymbol(c)}`);
    setChords((prev) => [...prev, c]);
    trackerRef.current.forgetLastCommit();
    gateRef.current.forgetLastCommit();
  };
  const removeChord = (i: number) => {
    const removed = chords[i];
    remember(`Quitado ${removed ? chordSymbol(removed) : ''}`);
    setChords((prev) => prev.filter((_, n) => n !== i));
    setMelodyEntries((prev) =>
      prev.filter((e) => e.chordIndex !== i).map((e) => (e.chordIndex > i ? { ...e, chordIndex: e.chordIndex - 1 } : e)),
    );
    setStudy((s) => (s && s.index === i ? null : s && s.index !== null && s.index > i ? { ...s, index: s.index - 1 } : s));
    trackerRef.current.forgetLastCommit();
    gateRef.current.forgetLastCommit();
  };
  /** Corrige un acorde guardado sin perder dónde estaba ni la melodía tocada sobre él. */
  const replaceAt = (i: number, c: Chord) => {
    const old = chords[i];
    if (!old) return;
    remember(`${chordSymbol(old)} → ${chordSymbol(c)}`);
    playedRef.current.set(c, playedRef.current.get(old) ?? []);
    // Lo has elegido tú: es tan seguro como puede ser.
    trustRef.current.set(c, 'high');
    setChords((prev) => prev.map((x, n) => (n === i ? c : x)));
    setStudy({ chord: c, index: i });
    hearChord(c);
  };
  const clear = () => {
    if (chords.length || melodyEntries.length) remember('Progresión borrada');
    setChords([]);
    setMelodyEntries([]);
    setMelodyMode(false);
    setStudy(null);
    setDraggable(null);
    setMessage(null);
    trackerRef.current.forgetLastCommit();
    gateRef.current.forgetLastCommit();
  };

  /* ---------------- FL Studio y Compositor ---------------- */

  const midiBytes = () => progressionToMidi(progression, tempo, beats);
  const midiName = () => `${keyToString(activeKey)} - ${chords.map(chordSymbol).join(' ')}`.replace(/\//g, '-').slice(0, 70);

  const sendToFl = async () => {
    const result = await sendToFlStudio(midiBytes(), midiName());
    setMessage(result.message);
    if (result.ok && result.path) setDraggable(result.path);
    if (!result.ok) onError?.(result.message);
  };

  const prepareDrag = async () => {
    const bridge = desktop();
    if (!bridge) return;
    const saved = await bridge.saveMidi(midiBytes(), midiName());
    if (saved.ok && saved.path) {
      setDraggable(saved.path);
      setMessage('Listo: arrastra el botón "Arrástrame a FL Studio" hasta el Channel Rack o el Playlist.');
    } else {
      onError?.(saved.message ?? 'No se pudo guardar el MIDI.');
    }
  };

  const sendToSong = () => {
    try {
      appendSectionToSavedSong(chords, beats, activeKey, tempo);
      onOpenSong();
    } catch (e) {
      onError?.(e instanceof Error ? e.message : String(e));
    }
  };

  /* ---------------- Vista ---------------- */

  // Tocando sobre la progresión lo que importa es la nota: el acorde que resuena no la tapa.
  const playingNotes = melodyMode || activeTool === 'take';
  const shownChord = view.chord && !melodyMode ? candidateToChord(view.chord, musicKey) : null;
  const noteChords = activeTool === 'take' && take?.chords.length ? take.chords.map((c) => c.chord) : chords;
  const noteFit = view.note && playingNotes && noteChords.length ? (chordsWithNote(view.note.midi, noteChords).length ? 'in' : 'out') : '';
  const isDrums = instrument === 'drums';
  const profile = LISTEN_PROFILES[instrument];
  const diagramKind = diagramKindOf(instrument);
  const diagramOf = (c: Chord | null) => (c ? <InstrumentChord chord={c} kind={diagramKind} /> : null);

  const alternatives = view.alternatives
    .filter((a) => !view.chord || a.root !== view.chord.root || a.type !== view.chord.type)
    .slice(0, 4)
    .map((a) => candidateToChord(a, musicKey));

  const level = levelAdvice(view.peakDb);
  const levelPercent = Math.max(0, Math.min(100, ((view.peakDb + 60) / 60) * 100));
  const listening = status === 'listening';
  const isDesktop = !!desktop();
  const supported = isLiveInputSupported();

  // Atajos: con la guitarra en las manos no siempre hay una mano libre para el ratón.
  const shortcutsRef = useRef({ active, toggle: () => {}, add: () => {}, removeLast: () => {}, undo });
  shortcutsRef.current = {
    active,
    toggle: () => (listening ? stop() : status !== 'starting' && supported && void start()),
    add: () => shownChord && addChord(shownChord),
    removeLast: () => chords.length > 0 && removeChord(chords.length - 1),
    undo,
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (/^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName) || target.isContentEditable)) return;
      const keys = shortcutsRef.current;
      // La pestaña sigue montada aunque no se vea: el Compositor tiene sus propios atajos.
      if (!keys.active) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        keys.undo();
      } else if (e.ctrlKey || e.metaKey || e.altKey) {
        return;
      } else if (e.code === 'Space' && target?.tagName !== 'BUTTON') {
        e.preventDefault();
        keys.toggle();
      } else if (e.key === 'Enter' && target?.tagName !== 'BUTTON') {
        e.preventDefault();
        keys.add();
      } else if (e.key === 'Delete') {
        e.preventDefault();
        keys.removeLast();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  /** Variantes de un acorde guardado: lo que el detector suele confundir con él. */
  const variantsOf = (c: Chord): Chord[] => {
    const types = ['major', 'minor', 'dominant7', 'minor7', 'major7', 'sus2', 'sus4', 'power'];
    const out = types.filter((t) => t !== c.type).map((t) => makeChord(c.root, t));
    // Mismo acorde sin la inversión: a veces el bajo leído es un resto de otra cuerda.
    if (c.bass) out.unshift(makeChord(c.root, c.type));
    return out;
  };

  const noteName = view.note ? noteToString(fromMidi(view.note.midi, flatsIn(musicKey))) : null;
  const notesText = [...new Set(view.notes.map((n) => noteToString(spellPitchClass(n.midi, musicKey))))].join(' · ');

  return (
    <div className="panel">
      <h2>Escuchar {profile.label.toLowerCase()}</h2>
      <p className="hint">
        {INSTRUMENTS.find((i) => i.id === instrument)?.hint}{' '}
        {isDrums
          ? 'Ves cada golpe y el patrón que tocas, y puedes pasar su tempo al resto de la app.'
          : 'iMelody reconoce la nota o el acorde, arma tu progresión, te sugiere cómo seguir y la manda a FL Studio.'}{' '}
        <strong>Solo tienes que tocar.</strong>
      </p>
      <p className="listen-keys muted">
        <kbd>Espacio</kbd> escuchar / parar{!isDrums && <> · <kbd>Intro</kbd> añadir el acorde que suena · <kbd>Supr</kbd> quitar el último</>} ·{' '}
        <kbd>Ctrl</kbd>+<kbd>Z</kbd> deshacer
      </p>

      {!supported && <p className="notice-warn">{ERROR_TEXT.unsupported}</p>}

      {/* Paso 1: entrada */}
      <div className="row" style={{ marginBottom: 12, alignItems: 'flex-end' }}>
        <div className="field" style={{ minWidth: 240, flex: '1 1 260px' }}>
          <label>Entrada de audio (tu interfaz)</label>
          <select value={deviceId} onChange={(e) => changeDevice(e.target.value)} disabled={status === 'starting'}>
            {!deviceId && <option value="">Elige tu interfaz…</option>}
            {devices.filter((d) => d.id && !isVirtualEntry(d)).map((d) => (
              <option key={d.id} value={d.id}>{deviceName(d.label)}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>Canal</label>
          <select
            value={String(channel)}
            onChange={(e) => {
              const v = e.target.value;
              changeChannel(v === 'auto' ? 'auto' : (Number(v) as 0 | 1));
            }}
          >
            <option value="auto">El más fuerte</option>
            <option value="0">Entrada 1</option>
            <option value="1">Entrada 2</option>
          </select>
        </div>
        {listening ? (
          <button className="btn ghost" onClick={stop}>■ Dejar de escuchar</button>
        ) : (
          <button className="btn" onClick={() => void start()} disabled={status === 'starting' || !supported}>
            {status === 'starting' ? 'Conectando…' : 'Empezar a escuchar'}
          </button>
        )}
      </div>

      {errorText && <p className="notice-warn" style={{ marginTop: 0 }}>{errorText}</p>}

      <div className="row" style={{ marginBottom: 12 }}>
        <div className="field" style={{ flexDirection: 'row', alignItems: 'center' }}>
          <label style={{ margin: 0 }}>Instrumento</label>
          <select value={instrument} onChange={(e) => changeInstrument(e.target.value as ListenInstrument)} aria-label="Instrumento que se escucha">
            {INSTRUMENTS.map((i) => (
              <option key={i.id} value={i.id}>{LISTEN_PROFILES[i.id].label}</option>
            ))}
          </select>
        </div>
        {!isDrums && (
        <div className="field" style={{ flexDirection: 'row', alignItems: 'center' }}>
          <label style={{ margin: 0 }}>Reconocer</label>
          <select value={chordSet} onChange={(e) => changeChordSet(e.target.value as ChordSet)}>
            <option value="basic">Acordes básicos (recomendado)</option>
            <option value="key">Solo los de la tonalidad ({keyToString(activeKey)})</option>
            <option value="all">Todos, también aug, dim, m7b5…</option>
          </select>
        </div>
        )}
      </div>

      {otherInputHasSignal && listening && !monoMix && (
        <p style={{ color: 'var(--warn)', marginTop: 0 }}>
          La señal está entrando por la otra entrada.{' '}
          <button className="btn small" onClick={() => changeChannel(view.channel === 0 ? 1 : 0)}>Escuchar esa</button>
        </p>
      )}

      {monoMix && listening && (
        <div className="listen-warning">
          <strong>Windows está mezclando las entradas de tu interfaz (micrófono + guitarra)</strong>
          <p>
            Tu interfaz está en mono, y así la guitarra no se puede separar del micro. Se arregla una sola vez:
          </p>
          <ol>
            <li>Abre <strong>Sonido › Grabar</strong> y haz doble clic en <strong>Micrófono · USB Audio CODEC</strong>.</li>
            <li>En <strong>Opciones avanzadas</strong>, elige <strong>2 canales, 16 bits, 48000 Hz</strong> y pulsa Aceptar.</li>
            <li>Aquí, pulsa <strong>Dejar de escuchar</strong> y vuelve a empezar.</li>
          </ol>
          {desktop() && (
            <button className="btn small" onClick={() => void desktop()?.openSoundSettings()}>Abrir Sonido de Windows</button>
          )}
        </div>
      )}

      {listening && (
        <div className="listen-level" title={`${view.peakDb.toFixed(0)} dBFS`}>
          <div className="listen-meter"><SmoothFill className={level.tone} value={levelPercent / 100} /></div>
          <span className={`listen-level-text ${level.tone}`}>{level.text}</span>
          <span className="muted" style={{ fontSize: 12 }}>
            {channels > 1 ? `Escuchando entrada ${view.channel + 1} · ` : ''}{(sampleRate / 1000).toFixed(1)} kHz
          </span>
          {effects && (
            <span
              className="listen-effects"
              title="Con distorsión, iMelody pide más pruebas antes de nombrar una 7.ª y no depende del ataque de la púa. Si ves acordes sin tocar, activa la puerta de ruido (NR) de tu pedalera."
            >
              Distorsión detectada · modo efectos
            </span>
          )}
        </div>
      )}

      {listening && !monoMix && view.channelPeaksDb.length > 1 && (
        <div className="listen-channels">
          {view.channelPeaksDb.map((db, i) => (
            <button
              key={i}
              className={`listen-channel ${view.channel === i ? 'active' : ''}`}
              onClick={() => changeChannel(i as 0 | 1)}
              title="Escuchar esta entrada"
            >
              <span>Entrada {i + 1}</span>
              <div className="listen-meter"><SmoothFill value={(db + 60) / 60} /></div>
            </button>
          ))}
          <span className="muted" style={{ fontSize: 12 }}>Toca y pulsa la entrada que se mueve.</span>
        </div>
      )}

      {/* Paso 2: lo que suena */}
      {isDrums ? (
        <DrumStage view={drumView} listening={listening} tempo={tempo} onUseTempo={onTempoChange} />
      ) : (
      <div className="listen-stage">
        <div className="listen-now" aria-live="polite">
          <span className="listen-eyebrow">{view.note && !shownChord ? 'Nota' : 'Acorde'}</span>
          {shownChord ? (
            <>
              <span className={`listen-chord ${view.trust ? `trust-${view.trust}` : ''}`}>{chordSymbol(shownChord)}</span>
              <span className="muted">{chordLabel(shownChord)}</span>
              {view.trust && (
                <span className={`listen-trust trust-${view.trust}`}>{TRUST_TEXT[view.trust]}{view.saved ? ' · ya guardado' : ''}</span>
              )}
              {view.confirming > 0 && !study && !melodyMode && autoCapture && (
                <span className={`listen-confirm ${view.trust ? `trust-${view.trust}` : ''}`} title="Sigue tocando este acorde 3 segundos para guardarlo">
                  <SmoothFill value={view.confirming} />
                </span>
              )}
            </>
          ) : view.note ? (
            <>
              <span className={`listen-chord ${noteFit ? `note-${noteFit}` : ''}`}>{noteName}</span>
              {noteFit && <span className={`listen-trust note-${noteFit}`}>{noteFit === 'in' ? '✓ Está en tu progresión' : '✕ No está en tu progresión'}</span>}
              <Tuner cents={view.note.cents} />
            </>
          ) : (
            <>
              <span className="listen-chord idle">{lastDetected ? chordSymbol(lastDetected) : '—'}</span>
              <span className="muted">
                {listening
                  ? lastDetected ? 'Último guardado · sigue tocando' : 'Toca un acorde durante 3 segundos para guardarlo'
                  : 'Pulsa “Empezar a escuchar”'}
              </span>
            </>
          )}
          <span className="listen-notes">
            {notesText ? `Notas: ${notesText}` : ' '}
            {view.lowestNote !== null && !profile.reentrant ? ` · Bajo: ${noteToString(fromMidi(view.lowestNote, flatsIn(musicKey)))}` : ''}
          </span>
        </div>
        <div className="listen-diagram">{diagramOf(shownChord ?? lastDetected)}</div>
      </div>
      )}

      {listening && (
        <div className="row" style={{ marginTop: 10 }}>
          <button className="btn ghost small" disabled={sampleProgress !== null} onClick={() => void recordSample()}>
            {sampleProgress === null ? `● Grabar muestra de ${SAMPLE_SECONDS} s` : `● Grabando… ${Math.round(sampleProgress * 100)} %`}
          </button>
          <span className="muted" style={{ fontSize: 12 }}>
            {sampleSaved ? `Guardada: ${sampleSaved}` : '¿Se equivoca? Toca unos acordes mientras graba: sirve para ajustar el detector a tu instrumento.'}
          </span>
        </div>
      )}

      {alternatives.length > 0 && listening && !isDrums && (
        <div className="chips" style={{ marginTop: 10 }}>
          <span className="muted" style={{ fontSize: 13, alignSelf: 'center' }}>¿No era ese? También podría ser:</span>
          {alternatives.map((c) => (
            <button key={chordKey(c)} className="chip" onClick={() => (chords.length && view.saved ? replaceAt(chords.length - 1, c) : addChord(c))}>
              {chordSymbol(c)}
            </button>
          ))}
        </div>
      )}

      {study && (
        <div style={{ marginTop: 14 }}>
          <ChordStudy
            chord={study.chord}
            played={playedRef.current.get(study.chord) ?? []}
            heard={view.heard}
            listening={listening}
            onClose={() => setStudy(null)}
            kind={diagramKind}
          />
        </div>
      )}

      {/* Paso 3: progresión */}
      <div className="card" style={{ marginTop: 18, display: isDrums ? 'none' : undefined }}>
        <div className="row">
          <h3 style={{ margin: 0 }}>Tu progresión</h3>
          {chords.length > 0 && (
            <span className="muted" style={{ fontSize: 13 }}>
              {useDetectedKey && keyEstimate ? 'Parece ' : 'En '}
              <strong>{keyToString(activeKey)}</strong>
            </span>
          )}
          <div className="spacer" />
          {undoHint ? (
            <span className="listen-undo" role="status">
              {undoHint}
              <button className="btn ghost small" onClick={undo}>↶ Deshacer</button>
            </span>
          ) : (
            canUndo && (
              <button className="btn ghost small" onClick={undo} title="Ctrl+Z">↶ Deshacer</button>
            )
          )}
          <label className="muted" style={{ fontSize: 13, display: 'inline-flex', gap: 6, alignItems: 'center' }}>
            <input type="checkbox" checked={autoCapture} onChange={(e) => setAutoCapture(e.target.checked)} />
            Capturar al tocar
          </label>
          {!autoCapture && (
            <button className="btn small" disabled={!shownChord} onClick={() => shownChord && addChord(shownChord)}>
              ＋ Añadir {shownChord ? chordSymbol(shownChord) : ''}
            </button>
          )}
        </div>

        {chords.length === 0 ? (
          <p className="muted" style={{ marginBottom: 0 }}>
            Toca el mismo acorde durante 3 segundos: se guarda aquí. Las notas sueltas y lo que suena de paso no se guardan.
            Haz clic en un acorde guardado para ver cómo tocarlo o corregirlo.
          </p>
        ) : (
          <>
            <div className="listen-prog">
              {chords.map((c, i) => (
                <div
                  className={[
                    'listen-prog-chord',
                    study?.index === i ? 'selected' : '',
                    c === justAdded ? 'added' : '',
                    trustRef.current.get(c) ? `trust-${trustRef.current.get(c)}` : '',
                    shownChord && chordSymbol(shownChord) === chordSymbol(c) ? 'sounding' : '',
                  ].join(' ')}
                  key={i}
                >
                  <button
                    className="listen-prog-main"
                    onClick={() => {
                      hearChord(c);
                      setStudy({ chord: c, index: i });
                    }}
                    title="Ver cómo tocarlo"
                  >
                    <strong>{chordSymbol(c)}</strong>
                    <span className="muted">{progression.romans[i]}</span>
                  </button>
                  <button className="listen-prog-x" onClick={() => removeChord(i)} aria-label={`Quitar ${chordSymbol(c)}`}>×</button>
                </div>
              ))}
            </div>
            {study && study.index !== null && chords[study.index] && (
              <div className="chips listen-fix" style={{ marginTop: 10 }}>
                <span className="muted" style={{ fontSize: 13, alignSelf: 'center' }}>
                  ¿No era <strong>{chordSymbol(chords[study.index]!)}</strong>? Cámbialo por:
                </span>
                {variantsOf(chords[study.index]!).map((v) => (
                  <button key={chordKey(v)} className="chip" onClick={() => replaceAt(study.index!, v)}>
                    {chordSymbol(v)}
                  </button>
                ))}
              </div>
            )}
            {CADENCE_LABEL[cadence] && <p className="muted" style={{ fontSize: 13, margin: '10px 0 0' }}>{CADENCE_LABEL[cadence]}</p>}

            <div className="row" style={{ marginTop: 12 }}>
              <button className="btn ghost" onClick={hearAll}>▶ Escuchar</button>
              <div className="field" style={{ flexDirection: 'row', alignItems: 'center' }}>
                <label style={{ margin: 0 }}>Duración</label>
                <select value={beats} onChange={(e) => setBeats(Number(e.target.value))}>
                  <option value={1}>1 pulso</option>
                  <option value={2}>2 pulsos</option>
                  <option value={4}>1 compás</option>
                  <option value={8}>2 compases</option>
                </select>
              </div>
              <div className="spacer" />
              {keyEstimate && (
                <label className="muted" style={{ fontSize: 13, display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                  <input type="checkbox" checked={useDetectedKey} onChange={(e) => setUseDetectedKey(e.target.checked)} />
                  Tonalidad automática
                </label>
              )}
              {keyEstimate && useDetectedKey && (
                <button className="btn ghost small" onClick={() => onSelectKey(keyEstimate)}>Usar en toda la app</button>
              )}
              <button className="btn ghost small" onClick={clear}>Empezar de nuevo</button>
            </div>
          </>
        )}
      </div>

      {/* Paso 4: cómo seguir */}
      {suggestions.length > 0 && !isDrums && (
        <div className="card" style={{ marginTop: 14 }}>
          <h3 style={{ marginTop: 0 }}>{chords.length ? '¿Qué acorde sigue?' : '¿No sabes por dónde empezar? Prueba con…'}</h3>
          {lastChord && (
            <p className="muted" style={{ fontSize: 13, marginTop: -4 }}>
              Estás en <strong>{chordSymbol(lastChord)}</strong>{lastRoman ? ` (${lastRoman})` : ''}: {FUNCTION_LABEL[chordFunction(activeKey, lastChord)]}.
            </p>
          )}
          <div className="listen-suggestions">
            {suggestions.map(({ chord: c, roman, effect, reason }) => (
              <div className="listen-suggestion" key={chordKey(c)}>
                <strong>{chordSymbol(c)} <span className="muted" style={{ fontSize: 13, fontWeight: 400 }}>{roman}</span></strong>
                <span className={`next-effect next-${effect}`}>{EFFECT_LABEL[effect]}</span>
                {diagramOf(c)}
                <p className="next-reason">{reason}</p>
                <div className="row" style={{ justifyContent: 'center', gap: 6 }}>
                  <button className="btn ghost small" onClick={() => hearChord(c)} aria-label={`Escuchar ${chordSymbol(c)}`}>▶</button>
                  {lastChord && (
                    <button className="btn ghost small" onClick={() => hearStep(c)} aria-label={`Escuchar ${chordSymbol(lastChord)} → ${chordSymbol(c)}`}>
                      ▶ {chordSymbol(lastChord)} → {chordSymbol(c)}
                    </button>
                  )}
                  <button className="btn ghost small" onClick={() => setStudy({ chord: c, index: null })} aria-label={`Practicar ${chordSymbol(c)}`}>Practicar</button>
                  <button className="btn small" onClick={() => addChord(c)} aria-label={`Añadir ${chordSymbol(c)}`}>＋</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Práctica guiada */}
      {chords.length > 0 && !isDrums && (
        <div className="card" style={{ marginTop: 14 }}>
          <h3 style={{ margin: 0 }}>Practica la progresión</h3>
          <GuidedPractice
            chords={chords}
            playedOf={playedOf}
            listening={listening}
            registerFrameHandler={registerFrameHandler}
            onBusy={onPracticeBusy}
            busyElsewhere={activeTool === 'take'}
            kind={diagramKind}
          />
        </div>
      )}

      {/* Toma con ritmo */}
      {!isDrums && (
      <div className="card" style={{ marginTop: 14 }}>
        <h3 style={{ margin: 0 }}>Grabar con ritmo</h3>
        <TakeRecorder
          listening={listening}
          input={getInput}
          registerFrameHandler={registerFrameHandler}
          chords={chords}
          playedOf={playedOf}
          musicKey={activeKey}
          filter={getFilter}
          tempo={tempo}
          beatsPerBar={beatsPerBar}
          beatsPerChord={beats}
          take={take}
          onTake={setTake}
          onBusy={onTakeBusy}
          busyElsewhere={activeTool === 'practice'}
          onUseChords={useTakeChords}
          onMessage={setMessage}
          onError={onError}
          instrument={instrument}
        />
      </div>
      )}

      {/* Paso 5: melodía */}
      {chords.length > 0 && !isDrums && (
        <div className="card" style={{ marginTop: 14 }}>
          <div className="row">
            <h3 style={{ margin: 0 }}>Crea la melodía</h3>
            <div className="spacer" />
            <button className={`btn small ${melodyMode ? '' : 'ghost'}`} onClick={() => {
              melodyTrackerRef.current.reset();
              setMelodyMode(!melodyMode);
              setActiveTool(null);
              setStudy(null);
            }}>
              {melodyMode ? '■ Terminar melodía' : 'Tocar notas sobre estos acordes'}
            </button>
          </div>
          {melodyMode && (
            <div style={{ marginTop: 12 }}>
              <MelodyCoach
                chords={chords}
                musicKey={activeKey}
                tempo={tempo}
                beats={beats}
                listening={listening}
                entries={melodyEntries}
                onEntries={setMelodyEntries}
                registerNoteHandler={registerNoteHandler}
                onMessage={setMessage}
                onError={onError}
              />
            </div>
          )}
          {!melodyMode && melodyEntries.length > 0 && (
            <p className="muted" style={{ margin: '8px 0 0', fontSize: 13 }}>Tienes {melodyEntries.length} notas guardadas.</p>
          )}
        </div>
      )}

      {/* Paso 6: a FL Studio */}
      {chords.length > 0 && !isDrums && (
        <div className="card listen-send" style={{ marginTop: 14 }}>
          <h3 style={{ marginTop: 0 }}>Llévala a tu canción</h3>
          <div className="row">
            <button className="btn" onClick={() => void sendToFl()}>
              {isDesktop ? 'Abrir en FL Studio' : 'Descargar MIDI para FL Studio'}
            </button>
            {isDesktop && (
              draggable ? (
                <button
                  className="btn ghost listen-drag"
                  draggable
                  onDragStart={(e) => {
                    e.preventDefault();
                    desktop()?.startDragMidi(draggable);
                  }}
                >
                  Arrástrame a FL Studio
                </button>
              ) : (
                <button className="btn ghost" onClick={() => void prepareDrag()}>Preparar para arrastrar</button>
              )
            )}
            <button className="btn ghost" onClick={sendToSong}>Enviar al Compositor</button>
          </div>
          {message && <p className="muted" style={{ fontSize: 13, margin: '10px 0 0' }}>{message}</p>}
          {isDesktop && (
            <p style={{ fontSize: 13, margin: '10px 0 0' }}>
              <strong>Con FL Studio abierto:</strong> en el Piano Roll del canal que quieras, pulsa la <strong>llave inglesa</strong> y luego <strong>Scripts › iMelody</strong>.
              Eliges si insertar la toma con su ritmo, acordes, melodía, solo el bajo o un arpegio, con vista previa, y pulsas Accept. Siempre tiene lo último de aquí.
            </p>
          )}
          <p className="muted" style={{ fontSize: 12, margin: '8px 0 0' }}>
            El MIDI lleva tus acordes a {tempo} BPM, con {beats === 4 ? 'un compás' : beats === 8 ? 'dos compases' : `${beats} pulso${beats > 1 ? 's' : ''}`} por acorde.
            {isDesktop && ' Se guarda en Documentos\\iMelody.'}
          </p>
        </div>
      )}
    </div>
  );
}

/** ¿La armadura usa bemoles? Decide cómo escribir las notas alteradas sueltas. */
function flatsIn(k: Key): boolean {
  return spellPitchClass(10, k).accidental < 0;
}

/** Afinador: aguja de -50 a +50 cents. */
function Tuner({ cents }: { cents: number }) {
  const clamped = Math.max(-50, Math.min(50, cents));
  const inTune = Math.abs(cents) <= 5;
  return (
    <div className="listen-tuner" aria-label={`${Math.round(cents)} cents`}>
      <div className="listen-tuner-track">
        <SmoothPos className={inTune ? 'ok' : ''} value={(50 + clamped) / 100} />
      </div>
      <span className={inTune ? 'listen-tuned' : 'muted'}>
        {inTune ? 'Afinada' : cents < 0 ? `${Math.round(-cents)} cents baja` : `${Math.round(cents)} cents alta`}
      </span>
    </div>
  );
}
