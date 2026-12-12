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
import { LYRA_ENABLED } from './mascot/lyra';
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
        if (fuera || !LYRA_ENABLED) return;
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
  midiKeyboard: (): Promise<unknown> => import('./useMidiKeyboard').then((m) => m.midiKeyboardManager),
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
  /**
   * «MIDI», «Editor» y «Compositor» en Rust: lo que aún es de @imelody/audio (leer .mid, canción a MIDI/WAV, el mapa
   * del MiniLab 3) y enviar a FL Studio (desktop.ts).
   */
  audioExtra: () =>
    Promise.all([import('@imelody/audio'), import('./desktop')]).then(([a, d]) => ({
      midiToMelody: a.midiToMelody,
      songToMidi: a.songToMidi,
      renderSongToWav: a.renderSongToWav,
      MINILAB3: a.MINILAB3,
      sendToFlStudio: d.sendToFlStudio,
    })),
  /** «Partituras» en Rust: la partitura dibujada con OpenSheetMusicDisplay (mismas opciones que SheetPanel). */
  partituraOsmd: (el: HTMLElement, opciones: object) =>
    import('opensheetmusicdisplay').then((m) => new m.OpenSheetMusicDisplay(el, opciones as ConstructorParameters<typeof m.OpenSheetMusicDisplay>[1])),
  /** Con las notas cayendo (cascada de piano), Dyli casi se congela. */
  mascotFocus: (on: boolean) => mascot.focus(on),
  /** Entradas de audio para elegir el micrófono del piano (listAudioInputs de @imelody/audio). */
  listAudioInputs: () => import('@imelody/audio').then((a) => a.listAudioInputs()),
  /**
   * «Explorar» en Rust (apps/studio-rs/src/secciones/explorar): las piezas de React que aún no tienen port propio.
   * `pieza(nombre, el, props)` monta FollowTab, LeadSheetView o PianoFall (las partes de SongParts) y devuelve
   * { update(props), unmount() }. `cancionVideo(cbs)` es la canción de un vídeo (useVideoSong + useLyrics) sin nada a
   * la vista: `cbs.estado` recibe { status, audioReady, playing, position, duration, analysis, meta } en cada cambio y
   * `cbs.compases` los compases de la grabación (SongBar[]). Devuelve { poner({ id, letra }), toggle, pause, seek,
   * getBeat, getPosition, letra(el | null, props), instrumentos(el | null, props), cerrar }: `letra` e `instrumentos`
   * pintan LyricsChords y VideoInstruments (con SectionCardFlat) dentro de `el`, con el estado de esa canción.
   */
  explorar: {
    pieza(nombre: 'FollowTab' | 'LeadSheetView' | 'PianoFall', el: HTMLElement, props: Record<string, unknown> = {}) {
      const root = createRoot(el);
      let actuales = props;
      let C: Comp | null = null;
      let fuera = false;
      const pintar = () => {
        if (C && !fuera) root.render(<C {...actuales} />);
      };
      const carga: Promise<unknown> =
        nombre === 'FollowTab'
          ? import('./components/FollowTab').then((m) => m.FollowTab)
          : nombre === 'LeadSheetView'
            ? import('./components/LeadSheetView').then((m) => m.LeadSheetView)
            : import('./components/PianoFall').then((m) => m.PianoFall);
      void carga.then((c) => {
        C = c as Comp;
        pintar();
      });
      return {
        update(p: Record<string, unknown>) {
          actuales = { ...actuales, ...p };
          pintar();
        },
        unmount() {
          fuera = true;
          queueMicrotask(() => root.unmount());
        },
      };
    },
    cancionVideo(cbs: Partial<Record<'estado' | 'compases', (v: unknown) => void>>) {
      const root = createRoot(document.createElement('div'));
      type Hueco = { el: HTMLElement; props: Record<string, unknown> } | null;
      let opciones: { id: string | null; letra: boolean } = { id: null, letra: false };
      let letra: Hueco = null;
      let instrumentos: Hueco = null;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const ref: { vs: any } = { vs: null };
      let cerrada = false;
      let Puente: Comp | null = null;
      const pintar = () => {
        if (!cerrada && Puente) root.render(<Puente />);
      };
      void Promise.all([
        import('./useVideoSong'),
        import('./components/LyricsChords'),
        import('./components/VideoInstruments'),
        import('./components/SectionCard'),
        import('@imelody/core'),
        import('react-dom'),
      ]).then(([v, l, vi, sc, core, dom]) => {
        if (cerrada) return;
        Puente = () => {
          const vs = v.useVideoSong(opciones.id);
          ref.vs = vs;
          const lyricsState = l.useLyrics(vs.status === 'ready' && opciones.letra ? opciones.id : null);
          const chords = React.useMemo(() => (vs.analysis?.bars?.length ? core.barChordSegments(vs.analysis.bars, core.simplifyChord) : []), [vs.analysis]);
          const { status, audioReady, playing, position, duration } = vs;
          const analysis = !!vs.analysis;
          const meta = !!vs.meta;
          React.useEffect(() => cbs.estado?.({ status, audioReady, playing, position, duration, analysis, meta }), [status, audioReady, playing, position, duration, analysis, meta]);
          React.useEffect(() => cbs.compases?.(vs.timeline), [vs.timeline]);
          return (
            <>
              {letra && dom.createPortal(<l.LyricsChords lyricsState={lyricsState} chords={chords} position={vs.position} onSeek={vs.seek} {...letra.props} />, letra.el)}
              {instrumentos &&
                vs.analysis &&
                vs.meta &&
                dom.createPortal(
                  <sc.SectionCardFlat.Provider value={true}>
                    <vi.VideoInstruments songId={opciones.id ?? undefined} analysis={vs.analysis} stems={vs.meta.stems} notes={vs.notes} position={vs.position} onSeek={vs.seek}
                      playing={vs.playing} getPosition={vs.getPosition} songInstruments={vs.instruments} title="" {...instrumentos.props} />
                  </sc.SectionCardFlat.Provider>,
                  instrumentos.el,
                )}
            </>
          );
        };
        pintar();
      });
      return {
        poner(o: { id: string | null; letra: boolean }) {
          opciones = o;
          pintar();
        },
        toggle: () => ref.vs?.toggle(),
        pause: () => ref.vs?.pause(),
        seek: (t: number) => ref.vs?.seek(t),
        getBeat: (): number | null => ref.vs?.getBeat() ?? null,
        getPosition: (): number => ref.vs?.getPosition() ?? 0,
        letra(el: HTMLElement | null, props: Record<string, unknown> = {}) {
          letra = el ? { el, props } : null;
          pintar();
        },
        instrumentos(el: HTMLElement | null, props: Record<string, unknown> = {}) {
          instrumentos = el ? { el, props } : null;
          pintar();
        },
        cerrar() {
          cerrada = true;
          queueMicrotask(() => root.unmount());
        },
      };
    },
  },
  /**
   * «Tocar libre» (Escuchar) en Rust: lo que aún es JS de ListenPanel, TakeRecorder y MelodyCoach. La entrada de
   * audio (LiveInput: dispositivo, canal, muestra en WAV y el reloj de la toma), la toma con metrónomo
   * (scheduleTake), los MIDI, FL Studio (desktop.ts, flScript.ts) y el volumen. El análisis de cada frame lo hace
   * Rust (imelody-core).
   */
  escuchar: () =>
    Promise.all([import('@imelody/audio'), import('./desktop'), import('./flScript'), import('./masterVolume'), import('./usePlayer')]).then(
      ([a, d, f, v, u]) => ({
        soportado: a.isLiveInputSupported(),
        nuevaEntrada: () => new a.LiveInput(),
        /** `e instanceof LiveInputError ? e.kind : 'unknown'`. */
        tipoError: (e: unknown) => (e instanceof a.LiveInputError ? e.kind : 'unknown'),
        listAudioInputs: a.listAudioInputs,
        onAudioDevicesChanged: a.onAudioDevicesChanged,
        isFakeMic: a.isFakeMic,
        encodePcm16Wav: a.encodePcm16Wav,
        downloadWav: a.downloadWav,
        progressionToMidi: a.progressionToMidi,
        melodyToMidi: a.melodyToMidi,
        takeToMidi: a.takeToMidi,
        scheduleTake: a.scheduleTake,
        /** Las grabaciones del instrumento elegido, si ya están cargadas (las tomas suenan con él). */
        muestrasToma: () => {
          const set = a.sampleSetOf(player.instrument);
          return set ? a.loadedSampleSet(set) : null;
        },
        cargarMuestrasToma: () => {
          const set = a.sampleSetOf(player.instrument);
          if (set) a.loadSampleSet(set).catch(() => {/* sin muestras suena un sintetizador */});
        },
        adaptarMidis: (midis: number[]) => a.adaptMidisForInstrument(player.instrument, midis),
        volumen: () => v.perceptualGain(v.getMasterVolume()),
        nuevoContexto: () => new AudioContext({ latencyHint: 'interactive' }),
        sendToFlStudio: d.sendToFlStudio,
        buildPianoRollScript: f.buildPianoRollScript,
        guitarVoicing: f.guitarVoicing,
        STOP_PLAYBACK_EVENT: u.STOP_PLAYBACK_EVENT,
      }),
    ),
  /**
   * «Vídeos» en Rust (apps/studio-rs/src/secciones/videos): lo que sigue en JS.
   * - `analizar(req, onProgress)`: el análisis de una canción entera en su hilo aparte (mediaAnalysis.worker.ts, el
   *   mismo de VideoPanel); `req` es un MediaAnalysisRequest y sus Float32Array se transfieren.
   * - `mascota`: el store de Dyli (status, cheer, react, say). `alVolumen(cb)`: onMasterVolume (promesa de la baja).
   * - `dyli()`: registerVideoControl, takePendingCommand y bestTitleMatch (mascot/dyliCommands.ts).
   * - `piezas(cbs)`: useLyrics del vídeo abierto sin nada a la vista (`cbs.estado` recibe { letra } = si hay letra).
   *   Devuelve { poner({ id, letra }), letra(el | null, props), cantar(el | null, props), instrumentos(el | null,
   *   props), cerrar }: pintan LyricsChords (con ese useLyrics), SingPractice (con su letra, sus palabras y `voiced` de
   *   `props.voz`, la pista de voz descomprimida) y VideoInstruments (con SectionCardFlat) dentro de `el`.
   */
  videos: {
    analizar(req: Record<string, unknown>, onProgress: (p: number) => void): Promise<unknown> {
      return new Promise((resolve, reject) => {
        const worker = new Worker(new URL('./mediaAnalysis.worker.ts', import.meta.url), { type: 'module' });
        worker.onerror = (ev) => {
          worker.terminate();
          reject(new Error(ev.message || 'error en el análisis'));
        };
        worker.onmessage = (e: MessageEvent<{ progress?: number; result?: unknown }>) => {
          if (e.data.progress !== undefined) onProgress(e.data.progress);
          if (e.data.result) {
            worker.terminate();
            resolve(e.data.result);
          }
        };
        const bufs = ['harmonic', 'bass', 'guitar', 'drums', 'vocals'].map((k) => req[k]).filter((x): x is Float32Array => x instanceof Float32Array).map((x) => x.buffer);
        worker.postMessage(req, bufs);
      });
    },
    mascota: {
      status: (key: string, text: string | null, progress: number | null = null) => mascot.status(key, text, progress),
      cheer: (text?: string) => mascot.cheer(text),
      react: (kind: Parameters<typeof mascot.react>[0]) => mascot.react(kind),
      say: (text: string, ms?: number) => mascot.say(text, ms),
    },
    alVolumen: (cb: (v: number) => void) => import('./masterVolume').then((m) => m.onMasterVolume(cb)),
    dyli: () => import('./mascot/dyliCommands'),
    piezas(cbs: Partial<Record<'estado', (v: unknown) => void>>) {
      const root = createRoot(document.createElement('div'));
      type Hueco = { el: HTMLElement; props: Record<string, unknown> } | null;
      let opciones: { id: string | null; letra: boolean } = { id: null, letra: false };
      const huecos: Record<'letra' | 'cantar' | 'instrumentos', Hueco> = { letra: null, cantar: null, instrumentos: null };
      let cerrada = false;
      let Puente: Comp | null = null;
      const pintar = () => {
        if (!cerrada && Puente) root.render(<Puente />);
      };
      void Promise.all([
        import('./components/LyricsChords'),
        import('./components/SingPractice'),
        import('./components/VideoInstruments'),
        import('./components/SectionCard'),
        import('@imelody/core'),
        import('react-dom'),
      ]).then(([l, s, vi, sc, core, dom]) => {
        if (cerrada) return;
        const Letra = l.LyricsChords as Comp;
        const Cantar = s.SingPractice as Comp;
        const Instrumentos = vi.VideoInstruments as Comp;
        Puente = () => {
          const lyrics = l.useLyrics(opciones.id, opciones.letra);
          const hay = !!lyrics.lyrics;
          React.useEffect(() => cbs.estado?.({ letra: hay }), [hay]);
          const words = React.useMemo(() => (lyrics.lyrics ? lyrics.lyrics.segments.flatMap((sg) => sg.words.map((w) => ({ start: w.start, end: w.end }))) : undefined), [lyrics.lyrics]);
          const lines = React.useMemo(() => (lyrics.lyrics ? core.lyricsDataLines(lyrics.lyrics) : []), [lyrics.lyrics]);
          const voz = (huecos.cantar?.props.voz ?? null) as AudioBuffer | null;
          const voiced = React.useMemo(() => (voz ? core.voiceActivity(voz.getChannelData(0), voz.sampleRate) : null), [voz]);
          const { letra, cantar, instrumentos } = huecos;
          return (
            <>
              {letra && dom.createPortal(<Letra lyricsState={lyrics} {...letra.props} />, letra.el)}
              {cantar && dom.createPortal(<Cantar {...cantar.props} lyrics={lines} words={words} voiced={voiced} />, cantar.el)}
              {instrumentos &&
                dom.createPortal(
                  <sc.SectionCardFlat.Provider value={true}>
                    <Instrumentos key={String(instrumentos.props.songId ?? '')} {...instrumentos.props} />
                  </sc.SectionCardFlat.Provider>,
                  instrumentos.el,
                )}
            </>
          );
        };
        pintar();
      });
      const hueco = (k: 'letra' | 'cantar' | 'instrumentos') => (el: HTMLElement | null, props: Record<string, unknown> = {}) => {
        huecos[k] = el ? { el, props } : null;
        pintar();
      };
      return {
        poner(o: { id: string | null; letra: boolean }) {
          opciones = o;
          pintar();
        },
        letra: hueco('letra'),
        cantar: hueco('cantar'),
        instrumentos: hueco('instrumentos'),
        cerrar() {
          cerrada = true;
          queueMicrotask(() => root.unmount());
        },
      };
    },
  },
};

declare global {
  interface Window {
    imelodyIslands: typeof islas;
  }
}

window.imelodyIslands = islas;
window.dispatchEvent(new Event('imelody-islands-ready'));
