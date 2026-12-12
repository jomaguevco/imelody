import { useCallback, useEffect, useRef, useState } from 'react';
import { key, parseNote, type Key, type Note, type Mode } from '@imelody/core';
import { INSTRUMENTS } from '@imelody/audio';
import { ListenPanel } from './components/ListenPanel';
import { WorksPanel } from './components/WorksPanel';
import { InstIcon, type SheetRequest } from './components/SheetPanel';
import { type MyInstrument, MY_INSTRUMENTS, SECTION_INSTRUMENT, getMyInstrument, instrumentInfo, useMyInstrument } from './myInstrument';
import { SheetPanel } from './components/SheetPanel';
import { VideoPanel } from './components/VideoPanel';
import { ExplorePanel } from './components/ExplorePanel';
import { TabsPanel } from './components/TabsPanel';
import { DownloadPanel } from './components/DownloadPanel';
import { Icon } from './icons';
import { DesktopBuddy } from './mascot/DesktopBuddy';
import { Splash } from './mascot/Splash';
import { mascot } from './mascot/store';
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
import { usePlayer, stopAllPlayback, INSTRUMENT_STORAGE_KEY } from './usePlayer';
import { getMasterVolume, setMasterVolume } from './masterVolume';

/** Tónicas seleccionables con ortografía habitual. */
const TONICS: { label: string; note: Note }[] = [
  'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'Db', 'Ab', 'Eb', 'Bb', 'F',
].map((s) => ({ label: s, note: parseNote(s)! }));

type Tab = 'works' | 'tuner' | 'listen' | 'explore' | 'sheets' | 'tabs' | 'downloads' | 'videos' | 'scales' | 'instruments' | 'circle' | 'progressions' | 'melody' | 'midi' | 'score' | 'song';

/* 18-nov: el menú se organiza por el instrumento que TOCAS (elegido arriba del menú). Primero lo tuyo (tus obras, ya
   abiertas en la vista de tu instrumento, y lo que necesitas para tocar), luego la biblioteca de donde salen las
   obras, y crear y aprender. Antes eran 14 secciones sueltas y una partitura, su tablatura y su piano vivían en
   sitios distintos. */
function tabGroups(inst: MyInstrument): { title: string; tabs: { id: Tab; label: string }[] }[] {
  const info = instrumentInfo(inst);
  const play: { id: Tab; label: string }[] = [{ id: 'works', label: `Obras ${info.of}` }];
  if (inst === 'piano') play.push({ id: 'midi', label: 'Teclado MIDI' });
  if (inst !== 'piano' && inst !== 'voice') play.push({ id: 'tuner', label: 'Afinador' });
  if (inst !== 'voice') play.push({ id: 'listen', label: 'Tocar libre' });
  const library: { id: Tab; label: string }[] = [
    { id: 'videos', label: inst === 'voice' ? 'Vídeos y karaoke' : 'Vídeos' },
    { id: 'sheets', label: 'Partituras' },
    { id: 'explore', label: 'Canciones con acordes' },
  ];
  if (info.tuning && inst !== 'violin') library.push({ id: 'tabs', label: 'Tablaturas' });
  // Partituras, tablaturas y letras con acordes de internet o de un archivo (para cualquier instrumento).
  // En Android no hay descargador (solo avisaba de que falta el PC): la sección no se ofrece.
  if (!(window as { imelodyMobile?: boolean }).imelodyMobile) library.push({ id: 'downloads', label: 'Descargar' });
  return [
    { title: info.label, tabs: play },
    { title: 'Biblioteca', tabs: library },
    {
      title: 'Crear',
      tabs: [
        { id: 'progressions', label: 'Progresiones' },
        { id: 'melody', label: 'Melodías' },
        { id: 'score', label: 'Escribir partitura' },
        { id: 'song', label: 'Compositor' },
      ],
    },
    {
      title: 'Aprender',
      tabs: [
        { id: 'scales', label: 'Escalas y acordes' },
        { id: 'instruments', label: 'Instrumentos' },
        { id: 'circle', label: 'Círculo de quintas' },
      ],
    },
  ];
}

const ZOOM_KEY = 'imelody.zoom';
const ZOOM_STEPS = [0.9, 1, 1.1, 1.2, 1.3, 1.45];
/** En pantallas grandes la interfaz arranca un poco más grande: se lee sin forzar la vista. */
const DEFAULT_ZOOM = typeof window !== 'undefined' && window.screen.width >= 1800 ? 1.1 : 1;

function readZoom(): number {
  try {
    const v = Number(localStorage.getItem(ZOOM_KEY));
    return ZOOM_STEPS.includes(v) ? v : DEFAULT_ZOOM;
  } catch {
    return DEFAULT_ZOOM;
  }
}

function applyZoom(z: number) {
  const bridge = (window as unknown as { imelodyDesktop?: { setZoom?: (f: number) => void } }).imelodyDesktop;
  if (bridge?.setZoom) bridge.setZoom(z);
  else document.documentElement.style.zoom = String(z);
}

/** Pestañas que usan la tonalidad de la barra de arriba. */
const KEY_TABS = new Set<Tab>(['listen', 'scales', 'instruments', 'circle', 'progressions', 'melody', 'song']);
/** Pestañas que tocan a tempo (y donde tiene sentido el metrónomo). */
const TEMPO_TABS = new Set<Tab>(['listen', 'tabs', 'progressions', 'melody', 'midi', 'score', 'song']);

export function App() {
  const [tonicLabel, setTonicLabel] = useState('C');
  const [mode, setMode] = useState<Mode>('major');
  const [tempo, setTempo] = useState(110);
  // Se abre donde lo dejaste (antes siempre en «Escuchar instrumento»).
  const [myInst, setMyInst] = useMyInstrument();
  const TAB_GROUPS = tabGroups(myInst);
  const [tab, setTab] = useState<Tab>(() => {
    try {
      const t = localStorage.getItem('imelody.tab') as Tab | null;
      return t && tabGroups(getMyInstrument()).some((g) => g.tabs.some((x) => x.id === t)) ? t : 'works';
    } catch {
      return 'works';
    }
  });
  // Otro instrumento: si su menú no tiene la sección abierta, a sus obras; y la app suena con él.
  const firstInstRun = useRef(true);
  useEffect(() => {
    if (firstInstRun.current) firstInstRun.current = false;
    else {
      const snd = SECTION_INSTRUMENT[myInst].sound;
      if (snd) void changeInstrument(snd);
    }
    if (!tabGroups(myInst).some((g) => g.tabs.some((x) => x.id === tab))) setTab('works');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myInst]);
  const [videoRequest, setVideoRequest] = useState<{ id: string; n: number; tab?: string } | null>(null);
  useEffect(() => {
    try {
      localStorage.setItem('imelody.tab', tab);
    } catch {
      /* solo esta sesión */
    }
  }, [tab]);
  // La app pesada se monta detrás de la pantalla de carga un poco después: así Dyli aparece fluido (antes el
  // montaje de todo a la vez trababa su animación de entrada).
  // La pantalla de carga avisa cuando ya está pintada y animándose (sus animaciones van por la GPU y no se traban).
  const [booted, setBooted] = useState(false);
  useEffect(() => window.imelodyDesktop?.onGoto?.((t) => setTab(t as Tab)), []);
  const [sheetRequest, setSheetRequest] = useState<SheetRequest | null>(null);
  /** Abrir una canción concreta de Explorar (p. ej. la de un vídeo) y poder volver a donde se estaba. */
  const [exploreRequest, setExploreRequest] = useState<{ id: string; returnTo: 'videos' | 'progressions' | null } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [audioStatus, setAudioStatus] = useState<'idle' | 'on' | 'error'>('idle');
  const [metroOn, setMetroOn] = useState(false);
  const [metroBeats, setMetroBeats] = useState(4);
  const [activeBeat, setActiveBeat] = useState(-1);
  const player = usePlayer();
  const [zoom, setZoom] = useState(readZoom);
  useEffect(() => {
    applyZoom(zoom);
    try {
      localStorage.setItem(ZOOM_KEY, String(zoom));
    } catch {
      /* solo esta sesión */
    }
  }, [zoom]);
  const stepZoom = useCallback((dir: number) => {
    setZoom((z) => {
      const i = ZOOM_STEPS.indexOf(z);
      const next = ZOOM_STEPS[Math.max(0, Math.min(ZOOM_STEPS.length - 1, (i < 0 ? 1 : i) + dir))]!;
      return next;
    });
  }, []);
  // Ctrl + / Ctrl − / Ctrl 0, como en el navegador.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey) return;
      if (e.key === '+' || e.key === '=') stepZoom(1);
      else if (e.key === '-') stepZoom(-1);
      else if (e.key === '0') setZoom(DEFAULT_ZOOM);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stepZoom]);
  const [instrument, setInstrument] = useState(player.instrument);
  const [volume, setVolume] = useState(getMasterVolume());
  const lastVolume = useRef(volume || 0.8);
  const changeVolume = (v: number) => {
    setVolume(v);
    setMasterVolume(v);
    if (v > 0) lastVolume.current = v;
  };
  const toggleMute = () => changeVolume(volume > 0 ? 0 : lastVolume.current);
  // Al cambiar de pestaña deja de sonar lo de la anterior (una canción, las pistas de un vídeo…).
  useEffect(() => stopAllPlayback(), [tab]);

  const changeInstrument = async (id: string) => {
    setInstrument(id);
    try {
      localStorage.setItem(INSTRUMENT_STORAGE_KEY, id);
    } catch {
      /* sin almacenamiento: solo para esta sesión */
    }
    await player.setInstrument(id);
    // Pequeña muestra del nuevo timbre (también desbloquea el audio si hace falta).
    try {
      await player.playPitches([{ letter: 'A', accidental: 0, octave: 4 }], 0.3);
    } catch {
      /* el audio se activará en la siguiente interacción */
    }
  };

  // El estado del indicador refleja el estado REAL del audio: si se desbloquea
  // solo al primer clic (auto-unlock), el indicador pasa a "activo" igualmente.
  useEffect(() => player.onState((s) => setAudioStatus(s)), [player]);

  // El metrónomo sigue el tempo y compás actuales mientras está sonando.
  useEffect(() => {
    if (metroOn) player.updateMetronome(tempo, metroBeats);
  }, [tempo, metroBeats, metroOn, player]);

  // Al desmontar, dejamos el metrónomo en silencio.
  useEffect(() => () => player.stopMetronome(), [player]);

  const stopMetronome = useCallback(() => {
    player.stopMetronome();
    setMetroOn(false);
    setActiveBeat(-1);
  }, [player]);

  const toggleMetronome = async () => {
    if (metroOn) {
      stopMetronome();
      return;
    }
    try {
      await player.startMetronome({
        bpm: tempo,
        beatsPerBar: metroBeats,
        onBeat: (beat, accent) => {
          setActiveBeat(beat);
          mascot.beat(accent);
        },
      });
      setMetroOn(true);
    } catch {
      setAudioStatus('error');
    }
  };

  const enableAudio = async () => {
    try {
      await player.start();
      await player.playPitches([{ letter: 'A', accidental: 0, octave: 4 }], 0.2);
    } catch {
      setAudioStatus('error');
    }
  };

  const tonic = TONICS.find((t) => t.label === tonicLabel)!.note;
  const currentKey: Key = key(tonic, mode);

  const setKeyFromCircle = (k: Key) => {
    // Buscamos una etiqueta de tónica conocida; si no, añadimos la ortografía.
    const found = TONICS.find((t) => t.note.letter === k.tonic.letter && t.note.accidental === k.tonic.accidental);
    if (found) setTonicLabel(found.label);
    setMode(k.mode);
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <img className="logo" src={`${import.meta.env.BASE_URL}icon.svg`} alt="" aria-hidden />
          <h1>iMelody</h1>
          {/* Dyli vive aquí, al lado del nombre (18-nov); con la app detrás, en el escritorio sobre la barra de tareas. */}
          <DesktopBuddy docked />
        </div>

        {/* Solo lo que usa la pestaña abierta: la tonalidad en teoría y composición; el tempo donde se toca a tempo. */}
        {KEY_TABS.has(tab) && (
          <div className="tb-group" title="La tonalidad con la que trabajan escalas, progresiones y melodías">
            <span className="tb-label">Tono</span>
            <select value={tonicLabel} onChange={(e) => setTonicLabel(e.target.value)} aria-label="Tónica">
              {TONICS.map((t) => (
                <option key={t.label} value={t.label}>{t.label}</option>
              ))}
            </select>
            <select value={mode} onChange={(e) => setMode(e.target.value as Mode)} aria-label="Modo">
              <option value="major">Mayor</option>
              <option value="minor">Menor</option>
            </select>
          </div>
        )}
        {TEMPO_TABS.has(tab) && (
          <div className="tb-group">
            <span className="tb-label">Tempo</span>
            <output className="lcd">{tempo}<small>BPM</small></output>
            <input className="tb-tempo" type="range" min={50} max={200} value={tempo} aria-label="Tempo" onChange={(e) => setTempo(Number(e.target.value))} />
            <button className={`tb-icon ${metroOn ? 'on' : ''}`} onClick={toggleMetronome} title={metroOn ? 'Parar el metrónomo' : 'Metrónomo'} aria-pressed={metroOn}>
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden><path fill="currentColor" d="M9.5 2h5l4.2 18.5A1.2 1.2 0 0 1 17.5 22h-11a1.2 1.2 0 0 1-1.2-1.5L9.5 2Zm1.5 2-1.4 6.3 4.9-3.5L14 4h-3Zm-2 9-1.6 7h11.2l-2.2-9.7-7.4 2.7Zm9.9-11.4 1.4 1.4-6 6-1.4-1.4 6-6Z" /></svg>
            </button>
            {metroOn && (
              <>
                <div className="beats" aria-hidden>
                  {Array.from({ length: metroBeats }, (_, i) => (
                    <span key={i} className={`beat ${i === 0 ? 'accent' : ''} ${i === activeBeat ? 'on' : ''}`} />
                  ))}
                </div>
                <select value={metroBeats} onChange={(e) => setMetroBeats(Number(e.target.value))} aria-label="Compás">
                  {[2, 3, 4, 6].map((b) => <option key={b} value={b}>{b}/4</option>)}
                </select>
              </>
            )}
          </div>
        )}

        <div className="spacer" />
        <MidiStatus compact />
        <div className="tb-group" title="Con qué instrumento suena la app">
          <span className="tb-label">Sonido</span>
          <select value={instrument} onChange={(e) => changeInstrument(e.target.value)} aria-label="Instrumento con el que suena">
            {INSTRUMENTS.map((i) => (
              <option key={i.id} value={i.id}>{i.label}</option>
            ))}
          </select>
        </div>
        <div className="tb-group tb-zoom" title="Tamaño de la interfaz (Ctrl + y Ctrl −)">
          <button className="tb-icon" onClick={() => stepZoom(-1)} disabled={zoom <= ZOOM_STEPS[0]!} aria-label="Hacer más pequeño">A−</button>
          <span className="tb-zoom-value">{Math.round(zoom * 100)} %</span>
          <button className="tb-icon" onClick={() => stepZoom(1)} disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]!} aria-label="Hacer más grande">A+</button>
        </div>
        <div className="tb-group tb-volume" title={`Volumen general: ${Math.round(volume * 100)} %`}>
          <button className="tb-icon" onClick={toggleMute} aria-label={volume > 0 ? 'Silenciar' : 'Quitar silencio'}>
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden>
              <path fill="currentColor" d="M4 9h4l5-4v14l-5-4H4z" />
              {volume > 0 && <path fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" d="M16 9.5a3.5 3.5 0 0 1 0 5" />}
              {volume > 0.5 && <path fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" d="M18.5 7a7 7 0 0 1 0 10" />}
              {volume === 0 && <path stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" d="M16 9l5 6m0-6-5 6" />}
            </svg>
          </button>
          <input type="range" min={0} max={1} step={0.01} value={volume} onChange={(e) => changeVolume(Number(e.target.value))} aria-label="Volumen general" style={{ ['--fill' as string]: `${volume * 100}%` }} />
        </div>
        {audioStatus !== 'on' && (
          <button className="btn small" onClick={enableAudio} title="El navegador necesita un clic para dejar sonar la app">
            {audioStatus === 'error' ? 'Sonido bloqueado: reintentar' : 'Activar sonido'}
          </button>
        )}
      </header>

      <Splash onMountApp={() => setBooted(true)} />
      {booted && (
      <div className="workspace">
        <nav className="tabs" aria-label="Secciones">
          <div className="inst-pick" role="radiogroup" aria-label="El instrumento que tocas">
            <span className="tab-group-title">Yo toco</span>
            <div className="inst-pick-row">
              {MY_INSTRUMENTS.map((i) => (
                <button key={i.id} role="radio" aria-checked={i.id === myInst} className={i.id === myInst ? 'active' : ''} onClick={() => setMyInst(i.id)} title={i.label}>
                  <InstIcon id={i.id} size={18} />
                </button>
              ))}
            </div>
            <span className="inst-pick-name">{instrumentInfo(myInst).label}</span>
          </div>
          {TAB_GROUPS.map((group) => (
            <div className="tab-group" key={group.title}>
              <div className="tab-group-title">{group.title}</div>
              {group.tabs.map((t) => (
                <button
                  key={t.id}
                  className={`tab ${tab === t.id ? 'active' : ''}`}
                  aria-current={tab === t.id ? 'page' : undefined}
                  onClick={() => setTab(t.id)}
                >
                  {t.id === 'works' ? <InstIcon id={myInst} /> : <Icon name={t.id} />}
                  {t.label}
                </button>
              ))}
            </div>
          ))}
        </nav>

        <main className="workspace-main">
          {audioStatus === 'error' && (
            <p className="notice-warn" style={{ marginTop: 0 }}>
              No se pudo iniciar el audio: {player.lastError ?? 'razón desconocida'}.
              Prueba a hacer clic de nuevo o revisa los permisos de sonido.
            </p>
          )}

      {/* Se oculta en vez de desmontarse: tu progresión y la escucha sobreviven al cambiar de pestaña. */}
      <div style={{ display: tab === 'listen' ? undefined : 'none' }}>
        <ListenPanel
          musicKey={currentKey}
          tempo={tempo}
          beatsPerBar={metroBeats}
          onStopMetronome={stopMetronome}
          onSelectKey={setKeyFromCircle}
          onOpenSong={() => setTab('song')}
          onError={(m) => setNotice(m)}
          active={tab === 'listen'}
          onTempoChange={setTempo}
        />
      </div>
      {/* Partituras y vídeos siguen montados: sus conversiones y la reproducción no se cortan al cambiar de pestaña. */}
      <div style={{ display: tab === 'sheets' ? undefined : 'none' }}>
        <SheetPanel
          onOpenProgressions={() => setTab('progressions')}
          onOpenTabs={() => setTab('tabs')}
          requested={sheetRequest}
          active={tab === 'sheets'}
          onReturnExplore={(songId) => {
            setExploreRequest({ id: songId, returnTo: null });
            setTab('explore');
          }}
          onReturnVideos={() => setTab('videos')}
          onReturnWorks={() => setTab('works')}
        />
      </div>
      <div style={{ display: tab === 'videos' ? undefined : 'none' }}>
        <VideoPanel active={tab === 'videos'} openRequest={videoRequest} onReturnWorks={() => setTab('works')} onShow={() => setTab('videos')} onOpenProgressions={() => setTab('progressions')} onOpenTabs={() => setTab('tabs')} onOpenExplore={(songId) => {
            setExploreRequest(songId ? { id: songId, returnTo: 'videos' } : null);
            setTab('explore');
          }}
          onOpenScore={(id) => {
            setSheetRequest((r) => ({ id, n: (r?.n ?? 0) + 1, returnTo: 'videos' }));
            setTab('sheets');
          }} />
      </div>
      {tab === 'works' && (
        <WorksPanel
          onOpenScore={(id) => {
            setSheetRequest((r) => ({ id, n: (r?.n ?? 0) + 1, returnTo: 'works' }));
            setTab('sheets');
          }}
          onOpenVideo={(id) => {
            setVideoRequest((r) => ({ id, n: (r?.n ?? 0) + 1, tab: myInst === 'voice' ? 'sing' : 'scores' }));
            setTab('videos');
          }}
          onGo={(t) => setTab(t)}
        />
      )}
      {tab === 'explore' && (
        <ExplorePanel
          onOpenProgressions={() => setTab('progressions')}
          onOpenTabs={() => setTab('tabs')}
          request={exploreRequest}
          onRequestHandled={() => setExploreRequest(null)}
          onReturn={(to) => setTab(to)}
          onOpenScore={(id, returnSongId) => {
            setSheetRequest((r) => ({ id, n: (r?.n ?? 0) + 1, returnSongId: returnSongId ?? `score-${id}` }));
            setTab('sheets');
          }}
        />
      )}
      {tab === 'tabs' && (
        <TabsPanel
          active
          tempo={tempo}
          onReturn={(to, songId, chain) => {
            // Volver a una canción de Explorar la vuelve a abrir (y conserva su «Volver al vídeo»).
            if (to === 'explore' && songId) setExploreRequest({ id: songId, returnTo: chain ?? null });
            setTab(to);
          }}
        />
      )}
      {tab === 'downloads' && (
        <DownloadPanel
          onOpenScore={(id) => {
            setSheetRequest((r) => ({ id, n: (r?.n ?? 0) + 1 }));
            setTab('sheets');
          }}
          onOpenSong={(id) => {
            setExploreRequest({ id, returnTo: null });
            setTab('explore');
          }}
          onOpenTabs={() => setTab('tabs')}
        />
      )}
      {tab === 'tuner' && <TunerPanel active />}
      {tab === 'scales' && <ScalePanel musicKey={currentKey} />}
      {tab === 'instruments' && <InstrumentPanel musicKey={currentKey} onError={(m) => setNotice(m)} />}
      {tab === 'circle' && <CirclePanel musicKey={currentKey} onSelectKey={setKeyFromCircle} />}
      {tab === 'progressions' && (
        <ProgressionPanel
          musicKey={currentKey}
          tempo={tempo}
          onPractice={(songId) => {
            setExploreRequest({ id: songId, returnTo: 'progressions' });
            setTab('explore');
          }}
        />
      )}
      {tab === 'melody' && <MelodyPanel musicKey={currentKey} tempo={tempo} />}
      {tab === 'midi' && <MidiPanel tempo={tempo} onError={(m) => setNotice(m)} />}
      {tab === 'score' && <ScoreEditorPanel tempo={tempo} onError={(m) => setNotice(m)} />}
      {tab === 'song' && <SongPanel defaultKey={currentKey} onError={(m) => setNotice(m)} />}

      {notice && (
        <p className="notice-warn" style={{ marginTop: 12 }} onClick={() => setNotice(null)}>
          {notice} <span className="muted" style={{ cursor: 'pointer' }}>(descartar)</span>
        </p>
      )}
        </main>
      </div>
      )}
    </div>
  );
}
