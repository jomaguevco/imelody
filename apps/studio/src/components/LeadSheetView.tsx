import { type MouseEvent as ReactMouseEvent, useEffect, useMemo, useRef, useState } from 'react';
import { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import { type Key, type LeadSheet, type Melody, SHEET_LEVEL_LABEL, type SheetLevel, beatClock, chroma, fromMidi, leadSheet, leadSheetXml, parseChordSymbol, pianoSheet, pianoSheetNotes, pianoSheetXml, playablePiano, pulseClock, simplifyChord, writtenBars, vocalLine } from '@imelody/core';
import { STOP_PLAYBACK_EVENT, stopAllPlayback, usePlayer } from '../usePlayer';
import { desktop } from '../desktop';
import { useOnScreen } from '../useOnScreen';

/** Las notas que dice la partitura (en negras desde el compás 1), a la altura a la que suenan. */
function sheetNotes(sheet: LeadSheet): { midi: number; start: number; duration: number }[] {
  const out: { midi: number; start: number; duration: number }[] = [];
  let tied: { midi: number; start: number; duration: number } | null = null;
  sheet.measures.forEach((m, mi) => {
    for (const ev of m.events) {
      const start = mi * sheet.beatsPerBar + ev.beat;
      if (ev.midi === null) {
        tied = null;
        continue;
      }
      const midi = ev.midi - sheet.octaveShift * 12;
      if (tied && tied.midi === midi && Math.abs(tied.start + tied.duration - start) < 1e-3) tied.duration += ev.length;
      else out.push((tied = { midi, start, duration: ev.length }));
      if (!ev.tie) tied = null;
    }
  });
  return out;
}

/** Los acordes escritos encima, como notas graves que duran hasta el siguiente. */
function sheetChordNotes(sheet: LeadSheet): { midi: number; start: number; duration: number }[] {
  const marks = sheet.measures.flatMap((m, mi) => m.chords.map((c) => ({ start: mi * sheet.beatsPerBar + c.beat, symbol: c.symbol })));
  const total = sheet.measures.length * sheet.beatsPerBar;
  return marks.flatMap((c, i) => {
    const chord = parseChordSymbol(c.symbol);
    if (!chord) return [];
    const end = marks[i + 1]?.start ?? total;
    const root = 48 + chroma(chord.root);
    const tones = chord.notes.map((n) => {
      let m = 48 + chroma(n);
      while (m <= root) m += 12;
      return m;
    });
    return [root, ...tones].map((midi) => ({ midi, start: c.start, duration: Math.max(0.5, end - c.start) }));
  });
}

const levelHint = (level: SheetLevel, voice: boolean): string =>
  level === 'facil'
    ? 'Negras y corcheas, sin adornos: para leerla a primera vista.'
    : level === 'medio'
      ? `Corcheas, como ${voice ? 'se canta' : 'suena'}, sin adornos muy cortos.`
      : `Semicorcheas, tal cual ${voice ? 'se cantó' : 'sonó'} (y tal cual lo oyó la red, con sus fallos).`;

/**
 * La melodía de la voz de un vídeo como partitura, con los acordes encima, en tres niveles de
 * dificultad. Sirve para tocar la canción con cualquier instrumento (violín, flauta, piano…).
 */
export function LeadSheetView({
  notes,
  bars: rawBars,
  songKey,
  bpm: rawBpm,
  beats,
  title,
  heading = 'Partitura de la voz',
  partName = 'Voz',
  clef = 'G',
  position,
  getPosition,
  onSeek,
  exact = false,
  saveKey,
  onOpenScore,
  beatsPerBar = 4,
  piano = false,
}: {
  /** Partitura de piano: dos pentagramas con todas las notas, no una sola línea de melodía. */
  piano?: boolean;
  /** Negras por compás (3 en un vals). */
  beatsPerBar?: number;
  /** Identifica esta partitura en la biblioteca (vídeo + instrumento): guardarla otra vez la actualiza. */
  saveKey?: string;
  /** Abre en la pestaña Partituras la que se acaba de guardar. */
  onOpenScore?: (id: string) => void;
  /** Notas ya corregidas a mano: se dibujan tal cual, sin la limpieza de la transcripción automática. */
  exact?: boolean;
  /** Reloj exacto de la canción (se lee en cada fotograma para que el marcador vaya fluido). */
  getPosition?: () => number;
  /** Segundo de la canción que suena: la partitura marca ese compás y lo sigue. */
  position?: number;
  /** Al pulsar un compás, la canción va a ese punto. */
  onSeek?: (t: number) => void;
  heading?: string;
  partName?: string;
  /** Clave: sol, o fa para el bajo. */
  clef?: 'G' | 'F';
  /** Notas de la pista transcritas por la red ([inicio, fin, midi, intensidad]). */
  notes: [number, number, number, number][];
  bars: { start: number; end: number; bar: string }[];
  songKey: Key | null;
  bpm: number | null;
  /** Pulsos detectados de la canción (s): el piano se coloca pulso a pulso, no por compases. */
  beats?: number[];
  title: string;
}) {
  const [level, setLevel] = useState<SheetLevel>('medio');
  const [error, setError] = useState<string | null>(null);
  // Piano: dos pentagramas con todas las notas (acordes y las dos manos). Lo demás: una sola línea.
  const line = useMemo(() => (piano ? [] : exact ? exactLine(notes) : vocalLine(notes)), [notes, exact, piano]);
  // Piano: el tempo como se escribiría (sin contar corcheas como pulsos), cada nota en su pulso real
  // y solo lo que una persona puede tocar, cada nota en su mano.
  // Juntar o partir compases solo en 4/4 (en 3/4 un vals rápido se escribe tal cual).
  const tempoFix = useMemo(() => (piano && beatsPerBar === 4 ? writtenBars(rawBars, rawBpm) : { bars: rawBars, bpm: rawBpm, factor: 1 as const }), [piano, rawBars, rawBpm, beatsPerBar]);
  const bars = tempoFix.bars;
  const bpm = tempoFix.bpm;
  const grand = useMemo(() => {
    if (!piano) return null;
    const playable = playablePiano(notes.filter((n) => n[1] > n[0]));
    return pianoSheet(playable, bars, { level, chordSymbol: simplifyChord, beatsPerBar, clock: pulseClock(bars, beats, beatsPerBar, tempoFix.factor) });
  }, [piano, notes, bars, level, beatsPerBar, beats, tempoFix.factor]);
  const sheet = useMemo<LeadSheet>(
    () =>
      grand
        ? { measures: grand.measures.map((m) => ({ events: [], chords: m.chords })), beatsPerBar: grand.beatsPerBar, octaveShift: 0, clef: 'G' }
        : leadSheet(line, bars, { level, chordSymbol: simplifyChord, key: songKey, clef, beatsPerBar }),
    [grand, line, bars, level, songKey, clef, beatsPerBar],
  );
  const buildXml = (t: string) => (grand ? pianoSheetXml(grand, { title: t, key: songKey, tempo: bpm, partName }) : leadSheetXml(sheet, { title: t, key: songKey, tempo: bpm, partName }));
  const xml = useMemo(() => buildXml(title), [sheet, grand, title, songKey, bpm, partName]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Piano: escuchar las notas tal como se tocaron (sin redondear a la rejilla), para comparar con la grabación. */
  const [asPlayed, setAsPlayed] = useState(false);
  const played = useMemo(() => {
    if (!piano) return [];
    const clock = beatClock(bars, beatsPerBar);
    return notes.filter((n) => n[1] > n[0]).map((n) => ({ midi: n[2], start: clock(n[0]), duration: Math.max(0.1, clock(n[1]) - clock(n[0])) }));
  }, [piano, notes, bars, beatsPerBar]);
  const ref = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  /** Dónde está dibujado cada compás (en píxeles dentro de la partitura), para seguir la canción. */
  const [boxes, setBoxes] = useState<MeasureBox[]>([]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.innerHTML = '';
    setError(null);
    setBoxes([]);
    // El reajuste al ancho lo hacemos nosotros: así, tras cada dibujo, se vuelven a medir los compases.
    const osmd = new OpenSheetMusicDisplay(el, { autoResize: false, backend: 'svg', drawTitle: false, drawPartNames: false });
    let alive = true;
    let loaded = false;
    let lastWidth = 0;
    const draw = () => {
      if (!alive || !loaded) return;
      lastWidth = el.clientWidth;
      // Piano: como mucho 4 compases por línea (≈ 400 px cada uno). Con dos pentagramas y acordes, OSMD
      // metía 8 y todo quedaba apretado e ilegible; así se ve como una partitura de piano impresa.
      if (piano) (osmd.EngravingRules as unknown as { RenderXMeasuresPerLineAkaSystem: number }).RenderXMeasuresPerLineAkaSystem = Math.max(2, Math.min(4, Math.floor(el.clientWidth / 400)));
      osmd.render();
      setBoxes(measureBoxes(osmd));
    };
    osmd
      .load(xml)
      .then(() => {
        loaded = true;
        draw();
      })
      .catch((e: unknown) => setError(`No se pudo dibujar: ${e instanceof Error ? e.message : String(e)}`));
    let timer = 0;
    const ro = new ResizeObserver(() => {
      if (Math.abs(el.clientWidth - lastWidth) < 8) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(draw, 200);
    });
    ro.observe(el);
    return () => {
      alive = false;
      ro.disconnect();
      window.clearTimeout(timer);
      try {
        osmd.clear();
      } catch {
        /* ya liberada */
      }
    };
  }, [xml]);

  /* ---------- Escuchar la partitura sola (sin el vídeo), tal como está escrita ---------- */
  const player = usePlayer();
  /** Sonando la partitura: desde qué negra y a qué tempo (null: no suena). */
  const [synth, setSynth] = useState<{ from: number; bpm: number } | null>(null);
  const synthRef = useRef(synth);
  synthRef.current = synth;
  const [rate, setRate] = useState(1);
  const [withChords, setWithChords] = useState(false);
  const written = useMemo(() => (grand ? pianoSheetNotes(grand) : sheetNotes(sheet)), [grand, sheet]);
  const chordNotes = useMemo(() => sheetChordNotes(sheet), [sheet]);
  const bpm0 = bpm ?? 100;
  const playSheet = async (fromBar = 0) => {
    // Lo demás se calla (el vídeo incluido): así se oye solo lo que dice la partitura.
    stopAllPlayback();
    const from = fromBar * sheet.beatsPerBar;
    const bpm = Math.max(30, (bpm0 || 100) * rate);
    const notes = [...(asPlayed && piano ? played : written), ...(withChords ? chordNotes : [])]
      .filter((n) => n.start + n.duration > from + 1e-3)
      .map((n) => {
        const start = Math.max(0, n.start - from);
        return { pitch: fromMidi(n.midi), start, duration: n.duration - (start - (n.start - from)) };
      });
    if (!notes.length) return;
    const melody: Melody = { notes, beatsPerBar: sheet.beatsPerBar, bars: Math.max(1, sheet.measures.length - fromBar), seed: 0 };
    setSynth({ from, bpm });
    await player.playMelody(melody, bpm);
  };
  const stopSheet = () => {
    if (!synthRef.current) return;
    setSynth(null);
    player.stop();
  };
  // Si otra cosa pide silencio (otra pestaña, el vídeo), deja de sonar.
  useEffect(() => {
    const off = () => setSynth(null);
    window.addEventListener(STOP_PLAYBACK_EVENT, off);
    return () => window.removeEventListener(STOP_PLAYBACK_EVENT, off);
  }, []);
  useEffect(
    () => () => {
      if (synthRef.current) player.stop();
    },
    [player],
  );

  /* ---------- Guardar en la biblioteca de Partituras ---------- */
  const scoresBridge = desktop()?.scores;
  const [saved, setSaved] = useState<{ text: string; id?: string } | null>(null);
  const saveToLibrary = async () => {
    if (!scoresBridge?.addXml) return;
    const full = `${title} · ${heading} (${SHEET_LEVEL_LABEL[level].toLowerCase()})`;
    setSaved({ text: 'Guardando…' });
    try {
      const meta = await scoresBridge.addXml({
        title: full,
        xml: buildXml(full),
        source: `Vídeo «${title}» · ${heading}`,
        key: saveKey ?? `${title}|${partName}|${heading}`,
      });
      setSaved({ text: '✓ Guardada en Partituras', id: meta.id });
    } catch (e) {
      setSaved({ text: `No se pudo guardar: ${e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)}` });
    }
  };

  // Seguir la canción: el reloj se lee en cada fotograma y se mueve el marcador directamente,
  // sin redibujar nada (así va fluido y a la par del sonido). Si suena la partitura sola, sigue a esa.
  const follow = true;
  const onScreen = useOnScreen(scrollRef);
  const nowBarRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const posRef = useRef(position ?? 0);
  posRef.current = position ?? 0;
  useEffect(() => {
    if (!follow) return;
    let raf = 0;
    let lastBar = -2;
    let lastLine = -1;
    let synthStarted = false;
    let synthWait = 0;
    let lastSynth: { from: number; bpm: number } | null = null;
    const bpb = sheet.beatsPerBar;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      // Fuera de la vista (o plegada), la partitura no se sigue: nada que mover en este fotograma.
      if (!onScreen.current && !synthRef.current) return;
      const nb = nowBarRef.current;
      const hd = headRef.current;
      if (!nb || !hd) return;
      let i: number;
      let frac: number;
      const s = synthRef.current;
      if (s !== lastSynth) {
        // Otra reproducción (p. ej. desde otro compás): hasta que arranque, no cuenta como terminada.
        lastSynth = s;
        synthStarted = false;
        synthWait = 0;
      }
      if (s) {
        const sp = player.sequencePosition;
        if (sp === null) {
          // Aún no empezó (unos fotogramas) o ya terminó.
          if (synthStarted || ++synthWait > 240) {
            synthStarted = false;
            synthWait = 0;
            setSynth(null);
          }
          return;
        }
        synthStarted = true;
        const beat = s.from + (sp * s.bpm) / 60;
        i = Math.floor(beat / bpb);
        frac = (beat - i * bpb) / bpb;
      } else {
        const t = getPosition ? getPosition() : posRef.current;
        i = lastBar >= 0 && bars[lastBar] && t >= bars[lastBar]!.start && t < bars[lastBar]!.end ? lastBar : bars.findIndex((b) => t >= b.start && t < b.end);
        const bar = bars[i];
        frac = bar ? Math.min(1, Math.max(0, (t - bar.start) / (bar.end - bar.start))) : 0;
      }
      const box = i >= 0 ? boxes[i] : undefined;
      if (!box) {
        nb.style.opacity = '0';
        hd.style.opacity = '0';
        lastBar = -2;
        return;
      }
      if (i !== lastBar) {
        lastBar = i;
        nb.style.opacity = '1';
        hd.style.opacity = '1';
        nb.style.transform = `translate(${box.x}px, ${box.y - 8}px)`;
        nb.style.width = `${box.w}px`;
        nb.style.height = `${box.h + 16}px`;
        hd.style.height = `${box.h + 24}px`;
        // Al cambiar de línea, se lleva a la vista con suavidad.
        if (box.y !== lastLine) {
          lastLine = box.y;
          const sc = scrollRef.current;
          if (sc) {
            const top = box.y - 50;
            if (top < sc.scrollTop || top + 170 > sc.scrollTop + sc.clientHeight) sc.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
          }
        }
      }
      hd.style.transform = `translate(${box.x + box.lead + (box.w - box.lead) * frac}px, ${box.y - 12}px)`;
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [follow, getPosition, bars, boxes, sheet.beatsPerBar, player]);

  const clickSheet = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const i = boxes.findIndex((b) => b && x >= b.x && x <= b.x + b.w && y >= b.y - 30 && y <= b.y + b.h + 10);
    if (i < 0) return;
    // Sonando la partitura sola, el clic la hace sonar desde ese compás; si no, la canción va ahí.
    if (synth) void playSheet(i);
    else if (onSeek && bars[i]) onSeek(bars[i]!.start + 0.01);
  };

  const download = () => {
    const url = URL.createObjectURL(new Blob([xml], { type: 'application/vnd.recordare.musicxml+xml' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${title.replace(/[\\/:*?"<>|]/g, '').slice(0, 80) || 'cancion'} - ${partName.toLowerCase()} (${SHEET_LEVEL_LABEL[level].toLowerCase()}).musicxml`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div>
      <div className="row" style={{ gap: 4, alignItems: 'baseline', flexWrap: 'wrap' }}>
        <strong>{heading}</strong>
        <span className="muted" style={{ fontSize: 13 }}>Dificultad:</span>
        {(Object.keys(SHEET_LEVEL_LABEL) as SheetLevel[]).map((l) => (
          <button key={l} className={`btn small ${level === l ? '' : 'ghost'}`} onClick={() => setLevel(l)} title={levelHint(l, partName === 'Voz')}>{SHEET_LEVEL_LABEL[l]}</button>
        ))}
        <div className="spacer" />
        {scoresBridge?.addXml && (
          <button className="btn small" onClick={() => void saveToLibrary()} title="La guarda en la pestaña Partituras, para leerla, escucharla y practicarla sin el vídeo. Guardarla otra vez la actualiza.">
            Guardar en Partituras
          </button>
        )}
        <button className="btn small ghost" onClick={download} title="Para abrirla en MuseScore, Sibelius o en la pestaña Partituras">MusicXML</button>
      </div>
      {saved && (
        <p className="muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
          {saved.text}
          {saved.id && onOpenScore && <button className="btn ghost small" style={{ marginLeft: 8 }} onClick={() => onOpenScore(saved.id!)}>Abrirla en Partituras</button>}
        </p>
      )}
      {/* La partitura sola, sintetizada: lo que dice el papel, sin la grabación encima. Así se oyen sus fallos. */}
      <div className="row sheet-listen">
        {synth ? (
          <button className="btn small" onClick={stopSheet}>■ Parar la partitura</button>
        ) : (
          <button className="btn small" onClick={() => void playSheet(0)} disabled={!written.length} title="Suena solo lo escrito, con el instrumento elegido arriba y sin el vídeo: compáralo de oído con la grabación">
            ▶ Escuchar la partitura sola
          </button>
        )}
        <select className="video-mini-select" value={rate} onChange={(e) => setRate(Number(e.target.value))} aria-label="Velocidad de la partitura" title="Más despacio para oír nota a nota">
          {[1, 0.75, 0.5].map((r) => <option key={r} value={r}>{r === 1 ? 'A tempo' : `${Math.round(r * 100)} %`}</option>)}
        </select>
        <label className="muted" style={{ fontSize: 13, display: 'inline-flex', gap: 6, alignItems: 'center' }}>
          <input type="checkbox" checked={withChords} onChange={(e) => setWithChords(e.target.checked)} />
          con los acordes
        </label>
        {piano && (
          <label className="muted" style={{ fontSize: 13, display: 'inline-flex', gap: 6, alignItems: 'center' }} title="Las notas con sus tiempos reales, sin redondear a la partitura: así suena lo más parecido a la grabación">
            <input type="checkbox" checked={asPlayed} onChange={(e) => setAsPlayed(e.target.checked)} />
            como se tocó (sin redondear)
          </label>
        )}
        <span className="muted" style={{ fontSize: 12 }}>{synth ? 'Clic en un compás para oírla desde ahí.' : 'Para oír los fallos: si algo suena raro aquí, está mal escrito.'}</span>
      </div>
      <p className="muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
        {levelHint(level, partName === 'Voz')}
        {sheet.octaveShift > 0 ? ` Escrita una octava más alta de como suena, para leerla en clave de ${clef === 'F' ? 'fa' : 'sol'}.` : sheet.octaveShift < 0 ? ' Escrita una octava más baja de como suena.' : ''}
      </p>
      {error && <p className="notice-warn">{error}</p>}
      <div className={follow ? 'sheet-follow' : undefined} ref={scrollRef}>
        <div className="sheet-follow-inner" onClick={clickSheet} style={onSeek ? { cursor: 'pointer' } : undefined}>
          <div className="sheet-view" ref={ref} />
          {follow && (
            <>
              <div className="sheet-now-bar" ref={nowBarRef} />
              <div className="sheet-playhead" ref={headRef} />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Notas corregidas: una sola línea en orden, sin solapes. */
function exactLine(notes: [number, number, number, number][]): [number, number, number][] {
  const line = notes.filter((n) => n[1] > n[0]).map((n) => [n[0], n[1], n[2]] as [number, number, number]).sort((a, b) => a[0] - b[0]);
  for (let i = 0; i + 1 < line.length; i++) line[i]![1] = Math.min(line[i]![1], line[i + 1]![0]);
  return line.filter((n) => n[1] > n[0]);
}

interface MeasureBox {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Lo que ocupan la clave y la armadura al principio de una línea (ahí aún no hay notas). */
  lead: number;
}

/** Recuadro de cada compás tal como quedó dibujado (OSMD mide en unidades de 10 px por el zoom). */
function measureBoxes(osmd: OpenSheetMusicDisplay): MeasureBox[] {
  const unit = 10 * (osmd.zoom || 1);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const list = ((osmd as any).GraphicSheet?.MeasureList ?? []) as any[][];
  return list.map((staves) => {
    const all = (staves ?? []).filter(Boolean);
    const m = all[0];
    const ps = m?.PositionAndShape;
    if (!ps) return undefined as unknown as MeasureBox;
    // En el piano, el recuadro abarca los dos pentagramas (del de arriba al de abajo).
    const lastY = all[all.length - 1]?.PositionAndShape?.AbsolutePosition?.y ?? ps.AbsolutePosition.y;
    return {
      x: ps.AbsolutePosition.x * unit,
      y: ps.AbsolutePosition.y * unit,
      w: ps.Size.width * unit,
      h: (lastY - ps.AbsolutePosition.y + 4) * unit,
      lead: (m.beginInstructionsWidth ?? 0) * unit,
    };
  });
}
