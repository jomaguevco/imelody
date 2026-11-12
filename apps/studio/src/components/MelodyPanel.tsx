import { useEffect, useMemo, useRef, useState } from 'react';
import {
  type Key,
  type Contour,
  type Melody,
  scale,
  listScaleTypes,
  generateMelody,
  suggestProgressions,
  realizeTemplate,
  PROGRESSION_TEMPLATES,
} from '@imelody/core';
import { renderMelody } from '@imelody/notation';
import { melodyToMidi, downloadMidi, renderMelodyToWav, downloadWav } from '@imelody/audio';
import { usePlayer } from '../usePlayer';
import { useMidiKeyboard, useMidiPads } from '../useMidiKeyboard';
import { useMidiRecorder } from '../useMidiRecorder';
import { MidiStatus, PadLegend } from './MidiStatus';
import { MidiRecordBar, useRecordSettings } from './MidiRecordBar';
import type { Progression } from '@imelody/core';

const CONTOURS: { id: Contour; label: string }[] = [
  { id: 'wave', label: 'Ondulado' },
  { id: 'ascending', label: 'Ascendente' },
  { id: 'descending', label: 'Descendente' },
  { id: 'arch', label: 'Arco' },
  { id: 'random', label: 'Libre' },
];

export function MelodyPanel({ musicKey, tempo }: { musicKey: Key; tempo: number }) {
  const player = usePlayer();
  const staffRef = useRef<HTMLDivElement>(null);
  const [rendering, setRendering] = useState(false);

  const [scaleType, setScaleType] = useState(musicKey.mode === 'major' ? 'major' : 'minor');
  const [contour, setContour] = useState<Contour>('wave');

  // La escala base sigue al modo de la tonalidad (mayor/menor) de la barra.
  useEffect(() => {
    setScaleType(musicKey.mode === 'major' ? 'major' : 'minor');
  }, [musicKey.mode]);
  const [density, setDensity] = useState(0.65);
  const [bars, setBars] = useState(4);
  const [seed, setSeed] = useState(7);
  const [useProgression, setUseProgression] = useState(true);
  const [templateId, setTemplateId] = useState('pop-axis');

  // Plantillas de progresión compatibles con el modo actual.
  const templates = useMemo(
    () => PROGRESSION_TEMPLATES.filter((t) => t.mode === 'any' || t.mode === musicKey.mode),
    [musicKey.mode],
  );

  useEffect(() => {
    if (!templates.find((t) => t.id === templateId) && templates[0]) {
      setTemplateId(templates[0].id);
    }
  }, [templates, templateId]);

  const progression = useMemo(() => {
    const tpl = templates.find((t) => t.id === templateId) ?? templates[0];
    return tpl ? realizeTemplate(musicKey, tpl) : suggestProgressions(musicKey)[0];
  }, [musicKey, templateId, templates]);

  const melody = useMemo<Melody>(
    () =>
      generateMelody({
        scale: scale(musicKey.tonic, scaleType),
        progression: useProgression ? progression : undefined,
        bars,
        beatsPerBar: 4,
        density,
        contour,
        seed,
      }),
    [musicKey, scaleType, useProgression, progression, bars, density, contour, seed],
  );

  useEffect(() => {
    if (staffRef.current) renderMelody(staffRef.current, melody, { clef: 'treble' });
  }, [melody]);

  const accompaniment = () =>
    useProgression && progression && progression.chords.length > 0 ? progression : undefined;

  const playAll = async () => {
    // Una sola sesión de Transport: melodía + acordes juntos y sin solaparse
    // con una reproducción anterior.
    await player.playMelody(melody, tempo, { progression: accompaniment() });
  };

  const exportAudio = async () => {
    setRendering(true);
    try {
      const bytes = await renderMelodyToWav(melody, tempo, {
        instrumentId: player.instrument,
        progression: accompaniment(),
      });
      downloadWav(bytes, 'melodia');
    } finally {
      setRendering(false);
    }
  };

  return (
    <div className="panel">
      <h2>Descubridor de melodías</h2>
      <p className="hint">
        Genera ideas melódicas sobre tu escala, guiadas por una progresión. La misma semilla
        reproduce siempre la misma melodía: cambia la semilla para descubrir variaciones.
      </p>

      <div className="row gap" style={{ marginBottom: 12 }}>
        <div className="field">
          <label>Escala</label>
          <select value={scaleType} onChange={(e) => setScaleType(e.target.value)}>
            {listScaleTypes().map((s) => (
              <option key={s.type} value={s.type}>{s.label}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>Contorno</label>
          <select value={contour} onChange={(e) => setContour(e.target.value as Contour)}>
            {CONTOURS.map((c) => (
              <option key={c.id} value={c.id}>{c.label}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>Compases</label>
          <select value={bars} onChange={(e) => setBars(Number(e.target.value))}>
            {[2, 4, 8].map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
        </div>
        <div className="field">
          <label>Densidad · {Math.round(density * 100)}%</label>
          <input type="range" min={0.2} max={1} step={0.05} value={density}
            onChange={(e) => setDensity(Number(e.target.value))} />
        </div>
      </div>

      <div className="row gap" style={{ marginBottom: 14 }}>
        <label className="row" style={{ gap: 6 }}>
          <input type="checkbox" checked={useProgression} onChange={(e) => setUseProgression(e.target.checked)} />
          <span className="muted">Guiar con progresión</span>
        </label>
        {useProgression && (
          <div className="field">
            <label>Progresión guía</label>
            <select value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>{t.name} ({t.romans.join('-')})</option>
              ))}
            </select>
          </div>
        )}
      </div>

      <div className="notation" ref={staffRef} />

      <div className="row" style={{ marginTop: 14 }}>
        <button className="btn" onClick={playAll}>Escuchar</button>
        <button className="btn ghost" onClick={() => setSeed(Math.floor(Math.random() * 99999))}>
          Nueva variación
        </button>
        <button className="btn ghost" onClick={() => downloadMidi(melodyToMidi(melody, tempo), 'melodia')}>
          Exportar MIDI
        </button>
        <button className="btn ghost" onClick={exportAudio} disabled={rendering}>
          {rendering ? 'Generando audio…' : 'Exportar audio'}
        </button>
        <div className="spacer" />
        <span className="muted">semilla #{seed} · {melody.notes.length} notas</span>
      </div>

      <RecordedMelody tempo={tempo} accompaniment={accompaniment()} />
    </div>
  );
}

/** Pads mientras se graba una melodía (banco A o B, igual). */
const PADS = ['Grabar / detener', 'Escuchar', 'Parar', null, null, null, null, null];

/**
 * Grabar una melodía tocándola en el teclado MIDI, al tempo de la barra y cuantizada.
 * Se puede escuchar sola o sobre la progresión guía, y exportar a MIDI o audio.
 */
function RecordedMelody({ tempo, accompaniment }: { tempo: number; accompaniment?: Progression }) {
  const player = usePlayer();
  const kb = useMidiKeyboard();
  const staffRef = useRef<HTMLDivElement>(null);
  const [settings, setSettings] = useRecordSettings();
  const recorder = useMidiRecorder({ tempo, grid: settings.grid, metronome: settings.metronome });
  const { melody, recording } = recorder;
  const [withChords, setWithChords] = useState(true);
  const [rendering, setRendering] = useState(false);
  const [padHit, setPadHit] = useState(-1);

  useEffect(() => {
    if (!staffRef.current) return;
    if (melody) renderMelody(staffRef.current, melody, { clef: 'treble' });
    else staffRef.current.innerHTML = '';
  }, [melody]);

  const backing = withChords ? accompaniment : undefined;
  const play = async () => {
    if (melody) await player.playMelody(melody, tempo, { progression: backing }).catch(() => {});
  };
  const exportAudio = async () => {
    if (!melody) return;
    setRendering(true);
    try {
      const bytes = await renderMelodyToWav(melody, tempo, { instrumentId: player.instrument, progression: backing });
      downloadWav(bytes, 'melodia-grabada');
    } finally {
      setRendering(false);
    }
  };

  useMidiPads((e) => {
    if (e.type !== 'on') {
      setPadHit(-1);
      return;
    }
    setPadHit(e.index);
    if (e.index === 0) recorder.toggle();
    else if (e.index === 1 && !recording) void play();
    else if (e.index === 2) player.stop();
  });

  const connected = kb.status === 'connected' && kb.ports.length > 0;

  return (
    <div className="card" style={{ marginTop: 18 }}>
      <div className="row">
        <h3 style={{ margin: 0 }}>Grabar desde el teclado MIDI</h3>
        <MidiStatus compact />
      </div>
      <p className="muted" style={{ fontSize: 13 }}>
        Toca tu propia melodía: se graba a {tempo} BPM y se ajusta a la rejilla elegida. Con el metrónomo activado hay
        un compás de cuenta atrás antes de empezar.
      </p>
      <MidiRecordBar recorder={recorder} settings={settings} onSettings={setSettings} tempo={tempo} />
      {melody && (
        <>
          <div className="notation" ref={staffRef} style={{ marginTop: 12 }} />
          <div className="row" style={{ marginTop: 10 }}>
            <button className="btn" onClick={play} disabled={recording}>Escuchar</button>
            {accompaniment && (
              <label className="row" style={{ gap: 6 }}>
                <input type="checkbox" checked={withChords} onChange={(e) => setWithChords(e.target.checked)} />
                <span className="muted" style={{ fontSize: 13 }}>Con la progresión guía</span>
              </label>
            )}
            <button className="btn ghost" onClick={() => downloadMidi(melodyToMidi(melody, tempo), 'melodia-grabada')} disabled={recording}>
              Exportar MIDI
            </button>
            <button className="btn ghost" onClick={exportAudio} disabled={recording || rendering}>
              {rendering ? 'Generando audio…' : 'Exportar audio'}
            </button>
            <button className="btn ghost" onClick={() => recorder.setMelody(null)} disabled={recording}>Descartar</button>
            <div className="spacer" />
            <span className="muted">{melody.notes.length} notas · {melody.bars} compases</span>
          </div>
        </>
      )}
      {!melody && !recording && !connected && (
        <p className="muted" style={{ fontSize: 13, marginBottom: 0 }}>
          Sin teclado conectado también puedes grabar con el teclado en pantalla de la pestaña MIDI.
        </p>
      )}
      {connected && (
        <div style={{ marginTop: 12 }}>
          <PadLegend items={PADS} active={padHit} />
        </div>
      )}
    </div>
  );
}
