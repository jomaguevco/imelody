import { SectionCard } from './SectionCard';
import type { SongInstrument } from '../desktop';
import { useEffect, useMemo, useState } from 'react';
import { useMyInstrument } from '../myInstrument';
import { LeadSheetView } from './LeadSheetView';
import { FollowTab } from './FollowTab';
import {
  DRUM_VOICES,
  beatClock,
  beatNotesToTabEvents,
  chordTrackNotes,
  drumTrackNotes,
  fromMidi,
  guitarPassages,
  guitarTabEvents,
  TAB_LEVEL_LABEL,
  type TabLevel,
  hitsFromNotes,
  noteToString,
  notesToBeats,
  separateGuitars,
  GUITAR_ROLE_LABEL,
  SOLO_LABEL,
  type GuitarSeparation,
  type BeatNote,
  type DrumPattern,
  type GuitarHit,
  type TabEvent,
  type TimedNote,
  parseEditedNotes,
  suspiciousBars,
  type EditedNotesFile,
  timedNotesToTabEvents,
  videoTabEvents,
  videoTabTuning,
  type VideoTabFile,
} from '@imelody/core';
import { downloadMidi, multitrackToMidi, type MidiTrackSpec } from '@imelody/audio';
import type { MediaAnalysisResult } from '../mediaAnalysis.worker';
import { VideoGuitar } from './VideoGuitar';
import { NoteEditor } from './NoteEditor';
import { PianoFall } from './PianoFall';
import { ARRANGE_LABEL, ArrangeView, type ArrangeSources } from './ArrangeView';
import type { ArrangeTarget, TimedNote4 } from '@imelody/core';
import { desktop } from '../desktop';
import { type AnalysisPlan, type PartId, needsNotes } from '../analysisPlan';

export type StemNoteState = {
  status: 'working' | 'done' | 'none';
  notes?: TimedNote[];
  /** Guitarra: notas de la solista separadas por el estéreo (vacío: el estéreo dice que no hay solista). */
  lead?: TimedNote[];
  layers?: { split?: string };
};
export type StemNotes = Partial<Record<'guitar' | 'bass' | 'piano' | 'vocals' | 'other' | 'violin', StemNoteState>>;

type InstTab = 'ukulele' | 'guitar' | 'bass' | 'drums' | 'piano' | 'violin' | 'other' | 'voice';
/** Cómo se oye la canción mientras se sigue un instrumento. */
export type MixMode = 'all' | 'solo' | 'without';
const STEM_OF: Record<InstTab, string> = { ukulele: 'mix', guitar: 'guitar', bass: 'bass', drums: 'drums', piano: 'piano', violin: 'other', other: 'other', voice: 'vocals' };
const INST_NAME: Record<InstTab, string> = { ukulele: 'el ukelele', guitar: 'la guitarra', bass: 'el bajo', drums: 'la batería', piano: 'el piano', violin: 'los otros instrumentos (con el violín)', other: 'los otros instrumentos', voice: 'la voz' };
const TAB_LABEL: Record<InstTab, string> = { ukulele: 'Ukelele', guitar: 'Guitarra', bass: 'Bajo', drums: 'Batería', piano: 'Piano / teclado', violin: 'Violín', other: 'Otros instrumentos', voice: 'Voz' };

const name = (m: number) => noteToString(fromMidi(m));
const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** Una rejilla de batería de un compás (como el Channel Rack de FL Studio). */
function DrumGrid({ pattern, now = -1 }: { pattern: DrumPattern; now?: number }) {
  const voices = DRUM_VOICES.filter((v) => pattern.hits[v.id]?.length);
  if (!voices.length) return <p className="muted" style={{ margin: 0 }}>Sin golpes.</p>;
  return (
    <div className="drum-grid" style={{ gridTemplateColumns: `110px repeat(${pattern.steps}, 1fr)` }}>
      {voices.map((v) => (
        <div key={v.id} style={{ display: 'contents' }}>
          <span className="drum-grid-label">{v.label}</span>
          {Array.from({ length: pattern.steps }, (_, s) => (
            <span key={s} className={`drum-cell ${pattern.hits[v.id]!.includes(s) ? 'on' : ''} ${s % 4 === 0 ? 'beat' : ''} ${s === now ? 'now' : ''}`} />
          ))}
        </div>
      ))}
    </div>
  );
}

/**
 * Todos los instrumentos de la canción del vídeo: qué hace cada uno, su tablatura o su ritmo, y
 * un MIDI multipista con todo para abrirlo en FL Studio.
 */
export function VideoInstruments({
  analysis,
  stems,
  notes,
  position,
  title,
  onSeek,
  onOpenTab,
  onVoiceTab,
  scale,
  onLoop,
  onExportDaw,
  playing = false,
  getPosition,
  onTogglePlay,
  mixOf,
  onMix,
  songInstruments,
  songId,
  onOpenScore,
  plan,
  onAskPart,
}: {
  /** Qué se pidió analizar (sin plan: todo). Lo no pedido sale como pestaña para pedirlo. */
  plan?: AnalysisPlan;
  onAskPart?: (part: PartId) => void;
  /** Carpeta de la canción (para guardar las notas corregidas a mano). */
  songId?: string;
  /** Abre en Partituras una partitura guardada desde aquí. */
  onOpenScore?: (id: string) => void;
  /** Instrumentos reconocidos en la canción (violín, trompeta…) y cuándo suenan. */
  songInstruments?: SongInstrument[] | null;
  /** Reloj exacto de la canción, para que partitura y tablatura avancen fluidas. */
  getPosition?: () => number;
  /** ¿Suena la canción? */
  playing?: boolean;
  onTogglePlay?: () => void;
  /** Cómo se oye ahora una pista (toda la canción, solo ella o sin ella). */
  mixOf?: (stem: string) => MixMode;
  onMix?: (stem: string, mode: MixMode) => void;
  analysis: MediaAnalysisResult;
  stems: string[];
  notes: StemNotes;
  position: number;
  title: string;
  onSeek: (t: number) => void;
  onOpenTab?: (title: string, events: TabEvent[], tuningId: string) => void;
  onVoiceTab?: () => void;
  scale?: number[];
  onLoop?: (start: number, end: number, label: string) => void;
  /** Guarda el MIDI y las pistas en WAV en una carpeta para FL Studio (app de escritorio). */
  onExportDaw?: (midi: Uint8Array, name: string, padSeconds: number) => Promise<string>;
}) {
  const [exporting, setExporting] = useState<string | null>(null);
  /**
   * Los compases, con los de entrada (anacrusa) que falten delante (15-nov, Reminiscence: el primer compás detectado
   * empieza en 5,56 s y el ukelele ya toca desde 4,4 s; esas notas caían todas en el primer golpe y se perdían en la
   * TAB y en la partitura). Se añaden compases de la misma duración que el primero hasta cubrir la primera nota.
   */
  const bars = useMemo(() => {
    const b = analysis.bars;
    if (!b.length) return b;
    const firstOf = (ns?: number[][] | null) => (ns?.length ? Math.min(...ns.map((n) => n[0]!)) : Infinity);
    const earliest = Math.min(
      firstOf(notes.guitar?.notes),
      firstOf(notes.bass?.notes),
      firstOf(notes.piano?.notes),
      firstOf(notes.other?.notes),
      firstOf(notes.vocals?.notes),
      ...analysis.melody.slice(0, 1).map((m) => m.time),
    );
    const len = b[0]!.end - b[0]!.start;
    if (!Number.isFinite(earliest) || len <= 0 || earliest > b[0]!.start - 0.15) return b;
    const k = Math.min(4, Math.ceil((b[0]!.start - earliest - 0.05) / len));
    const pre = Array.from({ length: k }, (_, i) => ({ ...b[0]!, start: b[0]!.start - (k - i) * len, end: b[0]!.start - (k - i - 1) * len, bar: '' }));
    return [...pre, ...b];
  }, [analysis.bars, analysis.melody, notes.guitar, notes.bass, notes.piano, notes.other, notes.vocals]);
  const hasViolin = !!songInstruments?.some((i) => i.id === 'violin');
  /** Pestaña elegida: un instrumento de la grabación (InstTab) o un arreglo («arr:guitar»…). */
  const [tabChoice, setTab] = useState<string>('');
  const [myInst] = useMyInstrument();
  const [layer, setLayer] = useState<'main' | 'lead'>('main');
  /** Cuánto se simplifica la tablatura de guitarra (se recuerda). */
  const [tabLevel, setTabLevelState] = useState<TabLevel>(() => {
    try {
      const v = localStorage.getItem('imelody.tabLevel');
      return v === 'facil' || v === 'completa' ? v : 'media';
    } catch {
      return 'media';
    }
  });
  const setTabLevel = (l: TabLevel) => {
    setTabLevelState(l);
    try {
      localStorage.setItem('imelody.tabLevel', l);
    } catch {
      /* solo esta sesión */
    }
  };
  const barIdx = bars.findIndex((b) => position >= b.start && position < b.end);
  /** Tiempos por compás de la canción (3 en valses y boleros; lo saca la red de pulsos). */
  const bpb = analysis.beatsPerBar ?? 4;
  const clock = useMemo(() => beatClock(bars, bpb), [bars, bpb]);
  /** Cada partitura se guarda en Partituras con una clave fija (vídeo + parte): guardarla otra vez la actualiza. */
  const sheetProps = (part: string) => ({ saveKey: `video:${songId ?? title}:${part}`, onOpenScore });

  /* ---------- Guitarra: notas de la red neuronal si las hay; si no, las del espectro ---------- */
  const guitar = useMemo(() => {
    const exact = notes.guitar?.notes;
    const hits: GuitarHit[] = exact ? hitsFromNotes(exact) : (analysis.guitar?.hits ?? []);
    if (!hits.length) return null;
    // Con notas exactas se separan acompañamiento y solista nota a nota, y se buscan los solos (donde
    // no se canta y la guitarra sube). Con el espectro no hay notas fiables para separar.
    const layers: Pick<GuitarSeparation, 'main' | 'lead' | 'leadBars' | 'barRole' | 'solos'> = exact
      ? separateGuitars(exact, bars, {
          vocals: analysis.levels?.vocals ?? undefined,
          guitarLevel: analysis.levels?.guitar ?? undefined,
          // Si las guitarras están en sitios distintos de la mezcla, ya se sabe cuál es cuál (85-95 % de acierto).
          leadNotes: notes.guitar?.layers?.split === 'pan' || notes.guitar?.layers?.split === 'center-sides' ? (notes.guitar.lead ?? []) : undefined,
        })
      : { main: hits, lead: [] as GuitarHit[], leadBars: 0, barRole: [], solos: [] };
    const view = (h: GuitarHit[], lead = false) => ({ hits: h, ...guitarPassages(h, bars, { exactNotes: !!exact }), source: exact ? ('ia' as const) : ('espectro' as const), lead });
    return { main: view(layers.main), lead: layers.lead.length ? view(layers.lead, true) : null, leadBars: layers.leadBars, layers, exact: !!exact };
  }, [notes.guitar, analysis.guitar, analysis.levels, bars]);

  /** Notas de la guitarra elegida (acompañamiento o solista), para su partitura. */
  const guitarLayerNotes = useMemo(() => {
    const all = notes.guitar?.notes as [number, number, number, number][] | undefined;
    if (!guitar?.exact || !all) return [] as [number, number, number, number][];
    const hits = layer === 'lead' && guitar.lead ? guitar.layers.lead : guitar.layers.main;
    const starts = hits.map((h) => h.time).sort((a, b) => a - b);
    return all.filter((n) => {
      let lo = 0;
      let hi = starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid]! <= n[0] + 1e-6) lo = mid;
        else hi = mid - 1;
      }
      return starts.length > 0 && n[0] - starts[lo]! < 0.08 && n[0] >= starts[lo]! - 1e-6;
    });
  }, [notes.guitar, guitar, layer]);

  /** Tablatura de la guitarra elegida, en negras desde el primer compás. */
  const guitarEvents = useMemo(() => {
    const g = guitar ? (layer === 'lead' && guitar.lead ? guitar.lead : guitar.main) : null;
    if (!g) return [] as TabEvent[];
    return guitarTabEvents(g.hits, bars, g.barKinds, bpb, undefined, { scale: g.source === 'ia' ? undefined : scale, lead: g.lead, level: tabLevel }) as TabEvent[];
  }, [guitar, layer, bars, scale, tabLevel]);

  /** Reproducir y elegir qué se oye, encima de la partitura o la tablatura de cada instrumento. */
  const followBar = (t: InstTab) => {
    const stem = STEM_OF[t];
    const mode = mixOf?.(stem) ?? 'all';
    return (
      <div className="follow-bar">
        {onTogglePlay && (
          <button className="btn small follow-play" onClick={onTogglePlay} title={playing ? 'Pausa' : 'Reproducir la canción: la partitura y la tablatura avanzan a la par'}>
            {playing ? 'Pausa' : 'Reproducir'}
          </button>
        )}
        {onMix && (
          <>
            <span className="follow-label">Se oye</span>
            <button className={`btn small ${mode === 'all' ? '' : 'ghost'}`} onClick={() => onMix(stem, 'all')}>Toda la canción</button>
            <button className={`btn small ${mode === 'solo' ? '' : 'ghost'}`} onClick={() => onMix(stem, 'solo')} title="Silencia todo lo demás">Solo {INST_NAME[t]}</button>
            <button className={`btn small ${mode === 'without' ? '' : 'ghost'}`} onClick={() => onMix(stem, 'without')} title="Para tocarlo tú encima">Sin {INST_NAME[t]}</button>
          </>
        )}
        <span className="follow-time">{barIdx >= 0 ? `Compás ${barIdx + 1} · ${fmt(position)}` : fmt(position)}</span>
      </div>
    );
  };

  /* ---------- Bajo y piano ---------- */
  const bass = useMemo(() => (notes.bass?.notes ? notesToBeats(notes.bass.notes, bars, { monophonic: true }) : null), [notes.bass, bars]);
  const bassEvents = useMemo(() => (bass ? (beatNotesToTabEvents(bass, 0, Infinity, bpb) as TabEvent[]) : []), [bass, bpb]);
  /** El violín: sus notas solo en los tramos en que el reconocedor lo oye (fuera, sería otro instrumento). */
  const violinSegs = useMemo(() => songInstruments?.find((i) => i.id === 'violin')?.segments ?? [], [songInstruments]);
  const violinNotes = useMemo(() => (notes.violin?.notes ?? []).filter((n) => violinSegs.some(([a, b]) => n[0] >= a - 0.5 && n[0] < b + 0.5)) as [number, number, number, number][], [notes.violin, violinSegs]);
  /**
   * Las notas del violín corregidas a mano (violin-notes-edited.json): mandan sobre las automáticas en
   * la partitura, el MusicXML y el MIDI. undefined mientras se leen; null si no hay correcciones.
   */
  const [violinEdited, setViolinEdited] = useState<EditedNotesFile | null | undefined>(undefined);
  useEffect(() => {
    const media = desktop()?.media;
    if (!songId || !media?.savedNotes) {
      setViolinEdited(null);
      return;
    }
    let gone = false;
    media
      .savedNotes(songId, 'violin')
      .then((d) => {
        if (!gone) setViolinEdited(parseEditedNotes(d));
      })
      .catch(() => {
        if (!gone) setViolinEdited(null);
      });
    return () => {
      gone = true;
    };
  }, [songId]);
  const saveViolin = async (file: EditedNotesFile | null) => {
    const media = desktop()?.media;
    if (songId && media?.saveNotes) await media.saveNotes(songId, 'violin', file);
    setViolinEdited(file);
  };
  const violinScore = violinEdited ? violinEdited.notes : violinNotes;
  /** El piano corregido a mano (piano-notes-edited.json): manda sobre lo automático en todo. */
  const [pianoEdited, setPianoEdited] = useState<EditedNotesFile | null | undefined>(undefined);
  useEffect(() => {
    const media = desktop()?.media;
    if (!songId || !media?.savedNotes) {
      setPianoEdited(null);
      return;
    }
    let gone = false;
    media
      .savedNotes(songId, 'piano')
      .then((d) => !gone && setPianoEdited(parseEditedNotes(d)))
      .catch(() => !gone && setPianoEdited(null));
    return () => {
      gone = true;
    };
  }, [songId]);
  const savePiano = async (file: EditedNotesFile | null) => {
    const media = desktop()?.media;
    if (songId && media?.saveNotes) await media.saveNotes(songId, 'piano', file);
    setPianoEdited(file);
  };
  const pianoAuto = useMemo(() => (notes.piano?.notes ?? []) as [number, number, number, number][], [notes.piano]);
  const pianoScore = useMemo(() => (pianoEdited ? (pianoEdited.notes as [number, number, number, number][]) : pianoAuto), [pianoEdited, pianoAuto]);
  const pianoSuspects = useMemo(() => (pianoAuto.length ? suspiciousBars(pianoScore, bars, analysis.key) : []), [pianoAuto.length, pianoScore, bars, analysis.key]);
  const piano = useMemo(() => (pianoScore.length ? notesToBeats(pianoScore, bars, { beatsPerBar: bpb }) : null), [pianoScore, bars, bpb]);
  const violin = useMemo(() => (violinScore.length ? notesToBeats(violinScore, bars, { monophonic: true, beatsPerBar: bpb }) : null), [violinScore, bars, bpb]);
  const otherNames = (songInstruments ?? []).filter((i) => i.stems.includes('other')).map((i) => i.label).join(', ');
  /** Lo que no es voz, batería, bajo, guitarra ni piano: cuerdas, vientos, metales, sintetizadores… */
  const other = useMemo(() => (notes.other?.notes ? notesToBeats(notes.other.notes, bars, { beatsPerBar: bpb }) : null), [notes.other, bars, bpb]);
  const inBar = (list: BeatNote[] | null) => (list && barIdx >= 0 ? list.filter((n) => n.beat >= barIdx * bpb && n.beat < barIdx * bpb + bpb) : []);

  /* ---------- MIDI multipista para FL Studio ---------- */
  /**
   * El MIDI y el audio tienen que encajar en FL Studio: el primer compás de la canción va a una barra
   * entera (tras los compases de entrada que hagan falta) y el audio lleva delante el silencio justo
   * para que ese compás caiga en la misma barra.
   */
  const bpm = analysis.bpm ?? 100;
  const leadBars = bars.length ? Math.ceil((bars[0]!.start * bpm) / 60 / bpb - 1e-6) : 0;
  const padSeconds = bars.length ? Math.max(0, (leadBars * bpb * 60) / bpm - bars[0]!.start) : 0;
  const buildMidi = (): Uint8Array => {
    const tracks: MidiTrackSpec[] = [];
    const chords = chordTrackNotes(bars, bpb);
    tracks.push({ name: 'Acordes', channel: 0, program: 4, notes: chords.chords });
    tracks.push({ name: bass ? 'Bajo' : 'Bajo (fundamentales)', channel: 1, program: 33, notes: bass ?? chords.roots });
    const guitarNotes = (hits: GuitarHit[]) => {
      if (guitar?.exact && notes.guitar?.notes) {
        const times = new Set(hits.map((h) => h.time));
        // Las notas de cada golpe (un golpe agrupa las que empiezan dentro de 80 ms).
        const starts = [...times].sort((a, b) => a - b);
        const mine = notes.guitar.notes.filter((n) => {
          let lo = 0;
          let hi = starts.length - 1;
          while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (starts[mid]! <= n[0] + 1e-6) lo = mid;
            else hi = mid - 1;
          }
          return starts.length > 0 && n[0] - starts[lo]! < 0.08 && n[0] >= starts[lo]! - 1e-6;
        });
        return notesToBeats(mine, bars, { beatsPerBar: bpb });
      }
      return hits.flatMap((h) => h.midis.map((m) => ({ midi: m, beat: Math.round(clock(h.time) * 4) / 4, length: 0.5, velocity: 90 })));
    };
    if (guitar) {
      tracks.push({ name: guitar.lead ? 'Guitarra acompañamiento' : 'Guitarra', channel: 2, program: 25, notes: guitarNotes(guitar.layers.main) });
      if (guitar.lead) tracks.push({ name: 'Guitarra solista', channel: 3, program: 27, notes: guitarNotes(guitar.layers.lead) });
    }
    if (piano) tracks.push({ name: 'Piano', channel: 4, program: 0, notes: piano });
    if (violin?.length) tracks.push({ name: 'Violin', channel: 7, program: 40, notes: violin });
    if (other?.length) tracks.push({ name: 'Otros (cuerdas, vientos, sintes)', channel: 6, program: 48, notes: other });
    if (analysis.melody.length) {
      const mel = analysis.melody.map((n, i) => {
        const beat = Math.round(clock(n.time) * 4) / 4;
        const next = analysis.melody[i + 1];
        const end = next ? Math.round(clock(next.time) * 4) / 4 : beat + 1;
        return { midi: n.midi, beat, length: Math.max(0.25, Math.min(2, end - beat)), velocity: 95 };
      });
      tracks.push({ name: 'Voz (melodia)', channel: 5, program: 73, notes: mel });
    }
    if (analysis.drums) tracks.push({ name: 'Bateria', channel: 9, notes: drumTrackNotes(analysis.drums.bars, bpb) });
    const shift = leadBars * bpb;
    for (const t of tracks) t.notes = t.notes.map((n) => ({ ...n, beat: n.beat + shift })).filter((n) => n.beat >= 0);
    return multitrackToMidi(tracks, bpm, bpb);
  };
  const safeTitle = title.replace(/[\\/:*?"<>|]/g, '').slice(0, 80) || 'cancion';
  const exportMidi = () => downloadMidi(buildMidi(), `${safeTitle} (iMelody)`);
  const exportDaw = async () => {
    if (!onExportDaw) return;
    setExporting('Preparando el MIDI y las pistas en WAV…');
    try {
      const dir = await onExportDaw(buildMidi(), safeTitle, padSeconds);
      setExporting(`✓ Guardado en ${dir}`);
    } catch (e) {
      setExporting(`No se pudo exportar: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  /* ---------- Ukelele y TAB del vídeo ---------- */
  // La TAB que se ve en la imagen del vídeo (cuerda y traste exactos) y, si suena un ukelele, lo que oye
  // la red sobre la mezcla (Demucs no tiene pista de ukelele: lo reparte entre guitarra, piano, voz y otros).
  const [videoTab, setVideoTab] = useState<VideoTabFile | null>(null);
  const [ukeNotes, setUkeNotes] = useState<StemNoteState | undefined>(undefined);
  const hasUke = !!songInstruments?.some((i) => i.id === 'ukelele');
  useEffect(() => {
    const media = desktop()?.media;
    setVideoTab(null);
    // La TAB de la imagen solo si se pidió (leerla tarda).
    if (!songId || !media?.videoTab || (plan && !plan.videoTab)) return;
    let alive = true;
    media.videoTab(songId).then((v) => alive && setVideoTab(v)).catch(() => {});
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [songId, plan?.videoTab]);
  /** El ukelele de oído: si se pidió (o la guitarra, que en un vídeo de ukelele toca lo mismo, o la TAB del vídeo). */
  const ukeWanted = !plan || plan.parts.includes('ukulele') || plan.parts.includes('guitar') || plan.videoTab;
  useEffect(() => {
    const media = desktop()?.media;
    setUkeNotes(undefined);
    if (!songId || !media?.stemNotes || !ukeWanted || !(hasUke || videoTab?.instrument === 'ukulele')) return;
    let alive = true;
    setUkeNotes({ status: 'working' });
    media
      .stemNotes(songId, 'ukulele')
      .then((r) => alive && setUkeNotes(r?.notes?.length ? { status: 'done', notes: r.notes } : { status: 'none' }))
      .catch(() => alive && setUkeNotes({ status: 'none' }));
    return () => {
      alive = false;
    };
  }, [songId, hasUke, videoTab?.instrument, ukeWanted]);
  const videoTabOk = !!videoTab?.found && !!videoTab.notes?.length;
  const videoEvents = useMemo(() => (videoTabOk ? videoTabEvents(videoTab!, bars, bpb) : []), [videoTab, videoTabOk, bars, bpb]);
  const ukeEvents = useMemo(
    () => (ukeNotes?.notes?.length ? timedNotesToTabEvents(ukeNotes.notes.map((n) => ({ time: n[0], midi: n[2] })), bars, bpb, 'ukulele') : []),
    [ukeNotes, bars, bpb],
  );
  /** Partitura de lo que lee el vídeo: cada número dura hasta el siguiente. */
  const videoSheet = useMemo(() => {
    if (!videoTabOk) return [] as [number, number, number, number][];
    const ns = videoTab!.notes!.slice().sort((a, b) => a.onset - b.onset);
    const times = [...new Set(ns.map((n) => n.onset))];
    return ns.map((n) => {
      const next = times.find((t) => t > n.onset + 0.03) ?? n.onset + 1;
      return [n.onset, Math.min(next, n.onset + 2), n.midi, 0.8] as [number, number, number, number];
    });
  }, [videoTab, videoTabOk]);

  /*
   * ---------- Guitarra desde el ukelele ----------
   * 15-nov («mira la de ukulele, compárala a la de la guitarra, haz bien la transformación»): en un cover de ukelele
   * Demucs mete el ukelele en la pista «guitarra» y la red de guitarra lo transcribía mal (Reminiscence: 36 % de
   * acierto contra la TAB del vídeo, con notas graves que no existen). Si lo que suena es un ukelele (la TAB del vídeo
   * es de ukelele, o el reconocedor lo oye en casi toda la canción), la guitarra toca LAS MISMAS NOTAS que el ukelele
   * (la TAB del vídeo si la hay; si no, lo que oye la red de ukelele), colocadas en el mástil de la guitarra.
   */
  const ukeSeconds = (songInstruments?.find((i) => i.id === 'ukelele')?.segments ?? []).reduce((a, [x, y]) => a + (y - x), 0);
  const songSeconds = bars.length ? bars[bars.length - 1]!.end - bars[0]!.start : 0;
  const ukeSong = videoTab?.instrument === 'ukulele' || (hasUke && songSeconds > 0 && ukeSeconds >= 0.5 * songSeconds);
  const ukeSourceNotes = useMemo<[number, number, number, number][]>(
    () => (videoTabOk && videoTab!.instrument === 'ukulele' ? videoSheet : ((ukeNotes?.notes as [number, number, number, number][] | undefined) ?? [])),
    [videoTabOk, videoTab, videoSheet, ukeNotes],
  );
  const [showGuitarNet, setShowGuitarNet] = useState(false);
  const fromUke = ukeSong && ukeSourceNotes.length > 0 && !showGuitarNet;
  /**
   * La TAB del ukelele pasada a guitarra con LA MISMA FORMA DE MANO: las 4 cuerdas agudas de la guitarra con cejilla
   * en el 5 son las del ukelele (Sol-Do-Mi-La), así que cada nota va en la cuerda equivalente, 5 trastes más arriba
   * (La→mi, Mi→si, Do→sol). La cuerda Sol del ukelele es aguda (Sol4): va en la si (3 trastes más arriba que el
   * traste de ukelele + 5) o, si esa ya suena en el mismo golpe, en la sol. Mismas notas, mismo sonido que el vídeo.
   * Sin TAB del vídeo (solo lo que oye la red), la digitación la elige el buscador de posiciones.
   */
  const ukeGuitarEvents = useMemo(() => {
    if (!ukeSong || !ukeSourceNotes.length) return [] as TabEvent[];
    if (videoTabOk && videoTab!.instrument === 'ukulele') {
      const byOnset = new Map<number, { onset: number; midi: number; string: number }[]>();
      for (const n of videoTab!.notes!) {
        const g = byOnset.get(n.onset) ?? [];
        g.push(n);
        byOnset.set(n.onset, g);
      }
      const timed: { time: number; midi: number; string?: number }[] = [];
      for (const g of byOnset.values()) {
        const used = new Set<number>();
        // Primero las cuerdas La, Mi y Do (fijas); luego la Sol aguda donde quepa.
        for (const n of g.filter((x) => x.string !== 4)) {
          used.add(n.string);
          timed.push({ time: n.onset, midi: n.midi, string: n.string });
        }
        for (const n of g.filter((x) => x.string === 4)) {
          const row = !used.has(2) && n.midi - 59 <= 19 ? 2 : !used.has(3) && n.midi - 55 <= 19 ? 3 : undefined;
          if (row) used.add(row);
          timed.push({ time: n.onset, midi: n.midi, ...(row ? { string: row } : {}) });
        }
      }
      timed.sort((x, y) => x.time - y.time);
      return timedNotesToTabEvents(timed, bars, bpb, 'guitar') as TabEvent[];
    }
    return timedNotesToTabEvents(ukeSourceNotes.map((n) => ({ time: n[0], midi: n[2] })), bars, bpb, 'guitar') as TabEvent[];
  }, [ukeSong, ukeSourceNotes, videoTabOk, videoTab, bars, bpb]);

  /* ---------- Qué pestañas hay: lo que suena y, para lo que no, su arreglo ---------- */
  // Una pista «suena» mientras se transcribe o si tiene notas; si la red no sacó nada (pista vacía), no.
  const sounds = (s?: StemNoteState) => !!s && s.status !== 'none';
  const has = (stem: string) => stems.includes(stem);
  const present: Record<InstTab, boolean> = {
    ukulele: videoTab?.instrument === 'ukulele' || hasUke,
    guitar: (has('guitar') && (sounds(notes.guitar) || !!guitar)) || (ukeSong && ukeSourceNotes.length > 0),
    bass: has('bass') && sounds(notes.bass),
    drums: has('drums') && !!analysis.drums,
    piano: has('piano') && sounds(notes.piano),
    violin: hasViolin && has('other'),
    other: has('other') && sounds(notes.other),
    voice: has('vocals') && (sounds(notes.vocals) || analysis.melody.length > 0),
  };
  const ARR_FOR: Partial<Record<InstTab, ArrangeTarget>> = { guitar: 'guitar', bass: 'bass', piano: 'piano', violin: 'violin' };
  /** Lo que se pidió analizar de cada pestaña (la voz: su partitura o el karaoke). */
  const PART_OF: Record<InstTab, PartId> = { ukulele: 'ukulele', guitar: 'guitar', bass: 'bass', drums: 'drums', piano: 'piano', violin: 'violin', other: 'other', voice: 'vocals' };
  const asked = (t: InstTab) => !plan || needsNotes(plan, PART_OF[t]);
  /** Puede que suene (tiene su pista, o el reconocedor lo oye): si no se pidió, se ofrece pedirlo. */
  const plausible: Record<InstTab, boolean> = {
    ukulele: hasUke || videoTab?.instrument === 'ukulele',
    guitar: has('guitar'),
    bass: has('bass'),
    drums: has('drums'),
    piano: has('piano'),
    violin: hasViolin,
    other: has('other'),
    voice: has('vocals'),
  };
  const tabList: { id: string; label: string; arrange?: ArrangeTarget; ask?: InstTab }[] = [];
  for (const t of ['ukulele', 'guitar', 'bass', 'drums', 'piano', 'violin', 'other', 'voice'] as InstTab[]) {
    if (!asked(t) && plausible[t]) tabList.push({ id: `ask:${t}`, label: `${TAB_LABEL[t].replace(' / teclado', '')} ＋`, ask: t });
    else if (present[t] && asked(t)) tabList.push({ id: t, label: TAB_LABEL[t] });
    else if (ARR_FOR[t]) tabList.push({ id: `arr:${ARR_FOR[t]}`, label: `${TAB_LABEL[t].replace(' / teclado', '')} (arreglo)`, arrange: ARR_FOR[t] });
  }
  for (const a of ['ukelele', 'charango', 'flute'] as ArrangeTarget[]) if (!(a === 'ukelele' && (present.ukulele || tabList.some((x) => x.ask === 'ukulele')))) tabList.push({ id: `arr:${a}`, label: ARRANGE_LABEL[a], arrange: a });
  // Sin elegir: la pestaña de tu instrumento (lo que suena o, si no suena, su arreglo).
  const preferred = (() => {
    const want = ({ piano: 'piano', guitar: 'guitar', bass: 'bass', ukulele: 'ukulele', violin: 'violin', voice: 'voice' } as Record<string, string>)[myInst] ?? 'guitar';
    const arr = ({ piano: 'arr:piano', guitar: 'arr:guitar', bass: 'arr:bass', ukulele: 'arr:ukelele', violin: 'arr:violin' } as Record<string, string>)[myInst];
    return tabList.find((t) => t.id === want || t.id === `ask:${want}`)?.id ?? (arr && tabList.some((t) => t.id === arr) ? arr : tabList[0]!.id);
  })();
  const tab = tabList.some((t) => t.id === tabChoice) ? tabChoice : preferred;
  /** Las pestañas de tu instrumento (lo que suena, su arreglo o pedirlo). */
  const MINE: Record<string, string[]> = { piano: ['piano', 'arr:piano', 'ask:piano'], guitar: ['guitar', 'arr:guitar', 'ask:guitar'], bass: ['bass', 'arr:bass', 'ask:bass'], ukulele: ['ukulele', 'arr:ukelele', 'ask:ukulele'], violin: ['violin', 'arr:violin', 'ask:violin', 'arr:flute'], voice: ['voice', 'ask:voice'] };
  const mineTab = (id: string) => (MINE[myInst] ?? []).includes(id);
  const [showOthers, setShowOthers] = useState(false);
  const arrangeTarget = tabList.find((t) => t.id === tab)?.arrange ?? null;
  const askTab = tabList.find((t) => t.id === tab)?.ask ?? null;
  /** Lo que suena en la canción, para sacar los arreglos (las pistas vacías no cuentan). */
  const arrangeSources = useMemo<ArrangeSources>(() => {
    const ok = (s?: StemNoteState) => (s?.status === 'done' && s.notes?.length ? (s.notes as TimedNote4[]) : undefined);
    return {
      vocals: ok(notes.vocals),
      violin: violinScore.length ? (violinScore as TimedNote4[]) : undefined,
      other: ok(notes.other),
      guitarLead: notes.guitar?.lead?.length ? (notes.guitar.lead as TimedNote4[]) : undefined,
      piano: pianoScore.length ? pianoScore : undefined,
      guitar: ok(notes.guitar),
      bass: ok(notes.bass),
    };
  }, [notes, violinScore]);

  const status = (s?: StemNoteState) =>
    !s ? null : s.status === 'working' ? <p className="muted">Transcribiendo nota a nota con la red neuronal… (unos segundos)</p> : s.status === 'none' && !s.notes ? <p className="muted">No se pudo transcribir esta pista: o casi no suena, o falta la herramienta de transcripción (Basic Pitch).</p> : null;

  return (
    <SectionCard
      id="instruments"
      title="Instrumentos de la canción"
      actions={
        <>
          {onExportDaw && <button className="btn small" onClick={() => void exportDaw()} disabled={exporting?.startsWith('Preparando')} title="Carpeta con el MIDI (acordes, bajo, guitarras, piano, voz y batería en pistas distintas, con el tempo y los compases) y cada pista de audio en WAV. Todo empieza en el segundo 0: en FL Studio encajan arrastrándolas al principio de la Playlist.">Exportar para FL Studio (MIDI + pistas WAV)</button>}
          <button className={`btn small ${onExportDaw ? 'ghost' : ''}`} onClick={exportMidi} title="Un archivo .mid con una pista por instrumento">{onExportDaw ? 'Solo el MIDI' : 'MIDI multipista para FL Studio'}</button>
        </>
      }
    >
    <div className="video-instruments">
      {exporting && <p className="muted" style={{ margin: '4px 0 0', fontSize: 13 }}>{exporting}</p>}
      {songInstruments && songInstruments.length > 0 && (
        <div className="song-instruments">
          <span className="field-label">Suenan además</span>
          {songInstruments.map((i) => (
            <span key={i.id} className="song-instrument" title={`Confianza del reconocedor: ${Math.round(i.confidence * 100)} %. Clic en un tramo para ir a ese momento.`}>
              <strong>{i.label}</strong>
              {i.segments.slice(0, 4).map(([a, b]) => (
                <button key={a} className="mini" onClick={() => onSeek(a)}>{fmt(a)}–{fmt(b)}</button>
              ))}
              {i.segments.length > 4 && <span className="muted">+{i.segments.length - 4}</span>}
            </span>
          ))}
        </div>
      )}
      <div className="explore-categories" role="tablist">
        {tabList.filter((t) => showOthers || t.id === tab || mineTab(t.id)).map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={`explore-category ${tab === t.id ? 'active' : ''} ${t.arrange ? 'is-arrangement' : ''}`} onClick={() => setTab(t.id)}
            title={t.arrange ? 'No suena en la grabación: partitura y tablatura sacadas de los instrumentos que sí suenan' : undefined}>
            {t.label}
          </button>
        ))}
        {tabList.some((t) => !mineTab(t.id)) && (
          <button className="explore-category ghost" onClick={() => setShowOthers((v) => !v)} title="Por defecto solo se ve tu instrumento («Yo toco»)">
            {showOthers ? 'Solo mi instrumento' : 'Ver otros instrumentos'}
          </button>
        )}
      </div>

      {askTab && (
        <div className="ana-notasked" style={{ marginTop: 10 }}>
          <p className="muted">No pediste {INST_NAME[askTab]} al analizar este vídeo, así que no se sacó su partitura ni su tablatura.</p>
          {onAskPart && <button className="btn small" onClick={() => onAskPart(PART_OF[askTab])}>Analizar {INST_NAME[askTab]} ahora</button>}
        </div>
      )}
      {arrangeTarget && (
        <div style={{ marginTop: 10 }}>
          {onTogglePlay && (
            <div className="follow-bar">
              <button className="btn small follow-play" onClick={onTogglePlay}>{playing ? 'Pausa' : 'Reproducir'}</button>
              <span className="follow-time">{barIdx >= 0 ? `Compás ${barIdx + 1} · ${fmt(position)}` : fmt(position)}</span>
            </div>
          )}
          <ArrangeView key={arrangeTarget} target={arrangeTarget} sources={arrangeSources} bars={bars} songKey={analysis.key} bpm={analysis.bpm} title={title}
            position={position} getPosition={getPosition} onSeek={onSeek} sheetProps={sheetProps} playing={playing} onTogglePlay={onTogglePlay}
            why={['ukelele', 'charango', 'flute'].includes(arrangeTarget) ? `Arreglo para ${ARRANGE_LABEL[arrangeTarget].toLowerCase()}` : `En la grabación no hay ${ARRANGE_LABEL[arrangeTarget].toLowerCase()}: esto es un arreglo`} />
        </div>
      )}

      {tab === 'ukulele' && (
        <div style={{ marginTop: 10 }}>
          {videoTabOk ? (
            <>
              <p className="muted" style={{ fontSize: 13, margin: '0 0 8px' }}>
                <b>Tablatura leída de la imagen del vídeo</b>: cuerda y traste exactos como los muestra el vídeo
                {videoTab!.highlight ? ', y cada nota cuando el vídeo la marca como tocada' : ''}
                {videoTab!.aligned ? `, ajustada al sonido (${videoTab!.aligned} de ${videoTab!.notes!.length} notas)` : ''}.
              </p>
              <details className="inst-sheet" open>
                <summary>Tablatura del vídeo ({videoTab!.instrument === 'ukulele' ? 'ukelele' : 'guitarra'})</summary>
                <FollowTab beatsPerBar={bpb} events={videoEvents} tuningId={videoTabTuning(videoTab!)} bars={bars} position={position} getPosition={getPosition} onSeek={onSeek} />
                {onOpenTab && <button className="btn small ghost" style={{ marginTop: 6 }} onClick={() => onOpenTab('Ukelele (TAB del vídeo)', videoEvents, videoTabTuning(videoTab!))}>Abrir en Tablaturas</button>}
              </details>
              <details className="inst-sheet">
                <summary>Partitura del ukelele</summary>
                <LeadSheetView beatsPerBar={bpb} notes={videoSheet} bars={bars} songKey={analysis.key} bpm={analysis.bpm} title={title} heading="Ukelele" partName="Ukelele" {...sheetProps('ukulele-video')} position={position} getPosition={getPosition} onSeek={onSeek} />
              </details>
            </>
          ) : (
            <p className="muted" style={{ fontSize: 13, margin: '0 0 8px' }}>
              El vídeo no muestra una tablatura legible: esta sale de oído (red neuronal sobre la mezcla, afinación de ukelele GCEA).
            </p>
          )}
          {ukeNotes?.status === 'working' && <p className="muted">Transcribiendo el ukelele con la red neuronal…</p>}
          {!videoTabOk && ukeEvents.length > 0 && (
            <>
              <details className="inst-sheet" open>
                <summary>Tablatura de oído (ukelele)</summary>
                <FollowTab beatsPerBar={bpb} events={ukeEvents} tuningId="ukulele" bars={bars} position={position} getPosition={getPosition} onSeek={onSeek} />
                {onOpenTab && <button className="btn small ghost" style={{ marginTop: 6 }} onClick={() => onOpenTab('Ukelele', ukeEvents, 'ukulele')}>Abrir en Tablaturas</button>}
              </details>
              <details className="inst-sheet">
                <summary>Partitura del ukelele</summary>
                <LeadSheetView beatsPerBar={bpb} notes={ukeNotes!.notes as [number, number, number, number][]} bars={bars} songKey={analysis.key} bpm={analysis.bpm} title={title} heading="Ukelele" partName="Ukelele" {...sheetProps('ukulele')} position={position} getPosition={getPosition} onSeek={onSeek} />
              </details>
            </>
          )}
        </div>
      )}

      {tab === 'guitar' && ukeSong && ukeSourceNotes.length > 0 && (
        <div className="row" style={{ gap: 6, marginTop: 10, flexWrap: 'wrap' }}>
          <span className="muted" style={{ fontSize: 13 }}>
            {fromUke
              ? `En este vídeo suena un ukelele, no una guitarra: esto es lo que toca el ukelele ${videoTabOk && videoTab!.instrument === 'ukulele' ? '(la TAB del vídeo)' : ''} pasado a la guitarra: mismas notas y la misma forma de mano, 5 trastes más arriba (con cejilla en el 5, los mismos trastes que el ukelele en las 4 cuerdas agudas).`
              : 'Lo que oyó la red de guitarra en su pista (aquí es el ukelele, y se equivoca a menudo).'}
          </span>
          <button className="btn small ghost" onClick={() => setShowGuitarNet((v) => !v)}>{fromUke ? 'Ver lo que oyó la red de guitarra' : 'Volver a la del ukelele'}</button>
        </div>
      )}
      {tab === 'guitar' && fromUke && (
        <div style={{ marginTop: 10 }}>
          {followBar('ukulele')}
          <details className="inst-sheet">
            <summary>Partitura para guitarra (las notas del ukelele)</summary>
            <LeadSheetView beatsPerBar={bpb} notes={ukeSourceNotes} bars={bars} songKey={analysis.key} bpm={analysis.bpm} title={title} heading="Guitarra (desde el ukelele)" partName="Guitarra" {...sheetProps('guitar-from-uke')} position={position} getPosition={getPosition} onSeek={onSeek} />
          </details>
          <details className="inst-sheet" open>
            <summary>Tablatura para guitarra que sigue la canción</summary>
            <FollowTab beatsPerBar={bpb} events={ukeGuitarEvents} tuningId="guitar" bars={bars} position={position} getPosition={getPosition} onSeek={onSeek} />
            {onOpenTab && <button className="btn small ghost" style={{ marginTop: 6 }} onClick={() => onOpenTab('Guitarra (desde el ukelele)', ukeGuitarEvents, 'guitar')}>Abrir en Tablaturas</button>}
          </details>
        </div>
      )}
      {tab === 'guitar' && !fromUke && (
        <div style={{ marginTop: 10 }}>
          {followBar('guitar')}
          {status(notes.guitar)}
          {guitar?.lead && (
            <div className="row" style={{ gap: 4, marginBottom: 8 }}>
              <button className={`btn small ${layer === 'main' ? '' : 'ghost'}`} onClick={() => setLayer('main')}>Acompañamiento</button>
              <button className={`btn small ${layer === 'lead' ? '' : 'ghost'}`} onClick={() => setLayer('lead')}>Solista ({guitar.leadBars} compases)</button>
              <span className="muted" style={{ fontSize: 12 }}>
                {barIdx >= 0 && guitar.layers.barRole[barIdx] ? `Ahora: ${GUITAR_ROLE_LABEL[guitar.layers.barRole[barIdx]!]}.` : 'Una guitarra lleva los acordes y la otra la melodía o el solo.'}
              </span>
            </div>
          )}
          {guitar && guitar.layers.solos.length > 0 && (
            <div className="row" style={{ gap: 4, marginBottom: 8, flexWrap: 'wrap' }}>
              {guitar.layers.solos.map((s) => (
                <button key={s.fromBar} className="btn small ghost" onClick={() => { setLayer('lead'); onSeek(s.start); }} title={`Compases ${s.fromBar + 1}–${s.toBar}: sin voz y con la guitarra al frente`}>
                  ▶ {SOLO_LABEL[s.kind]} · {fmt(s.start)}–{fmt(s.end)}
                </button>
              ))}
            </div>
          )}
          {guitar?.exact && guitarLayerNotes.length ? (
            <details className="inst-sheet">
              <summary>Partitura de la guitarra{guitar.lead ? (layer === 'lead' ? ' solista' : ' de acompañamiento') : ''}</summary>
              <LeadSheetView beatsPerBar={bpb} notes={guitarLayerNotes} bars={bars} songKey={analysis.key} bpm={analysis.bpm} title={title} heading={guitar.lead && layer === 'lead' ? 'Guitarra solista' : 'Guitarra'} partName="Guitarra" {...sheetProps(layer === 'lead' ? 'guitar-lead' : 'guitar')} position={position} getPosition={getPosition} onSeek={onSeek} />
            </details>
          ) : null}
          {guitarEvents.length > 0 && (
            <details className="inst-sheet" open>
              <summary>Tablatura que sigue la canción</summary>
              <div className="row tab-level-row">
                <span className="field-label">Dificultad</span>
                <div className="seg seg-small" role="group" aria-label="Dificultad de la tablatura">
                  {(Object.keys(TAB_LEVEL_LABEL) as TabLevel[]).map((l) => (
                    <button key={l} className={tabLevel === l ? 'active' : ''} onClick={() => setTabLevel(l)}
                      title={l === 'facil' ? 'Un golpe por tiempo en el acompañamiento y solo las notas claras del solo' : l === 'media' ? 'Corcheas en el acompañamiento; el solo sin las notas más flojas' : 'Todo lo que se oyó, en semicorcheas'}>
                      {TAB_LEVEL_LABEL[l]}
                    </button>
                  ))}
                </div>
              </div>
              <FollowTab beatsPerBar={bpb} events={guitarEvents} tuningId="guitar" bars={bars} position={position} getPosition={getPosition} onSeek={onSeek} />
            </details>
          )}
          <VideoGuitar
            guitar={guitar ? (layer === 'lead' && guitar.lead ? guitar.lead : guitar.main) : null}
            heading={guitar?.lead ? (layer === 'lead' ? 'Guitarra solista' : 'Guitarra de acompañamiento') : undefined}
            bars={bars}
            position={position}
            onSeek={onSeek}
            onOpenTab={onOpenTab ? (t, ev) => onOpenTab(t, ev, 'guitar') : undefined}
            scale={scale}
            aiWorking={notes.guitar?.status === 'working'}
            onLoop={onLoop}
          />
        </div>
      )}

      {tab === 'bass' && (
        <div style={{ marginTop: 10 }}>
          {followBar('bass')}
          {status(notes.bass)}
          {bass && bass.length > 0 && (
            <details className="inst-sheet" open>
              <summary>Tablatura del bajo que sigue la canción</summary>
              <FollowTab beatsPerBar={bpb} events={bassEvents} tuningId="bass" bars={bars} position={position} getPosition={getPosition} onSeek={onSeek} />
            </details>
          )}
          {notes.bass?.notes?.length ? (
            <details className="inst-sheet">
              <summary>Partitura del bajo</summary>
              <LeadSheetView beatsPerBar={bpb} notes={notes.bass.notes as [number, number, number, number][]} bars={bars} songKey={analysis.key} bpm={analysis.bpm} title={title} heading="Bajo" partName="Bajo" {...sheetProps('bass')} clef="F" position={position} getPosition={getPosition} onSeek={onSeek} />
            </details>
          ) : null}
          {bass && (
            <>
              <p style={{ margin: '0 0 6px' }}>
                <strong>{bass.length} notas</strong> <span className="muted">· de {name(Math.min(...bass.map((n) => n.midi)))} a {name(Math.max(...bass.map((n) => n.midi)))}</span>
              </p>
              <div className="video-now-notes">
                <span className="listen-eyebrow">{barIdx >= 0 ? `Ahora (compás ${barIdx + 1})` : 'Reproduce para ver lo que suena' }</span>
                <span>{inBar(bass).map((n) => name(n.midi)).join(' · ') || '—'}</span>
              </div>
              {onOpenTab && (
                <div className="row" style={{ marginTop: 8 }}>
                  <button className="btn small" onClick={() => onOpenTab('Bajo completo', beatNotesToTabEvents(bass, 0, Infinity, bpb) as TabEvent[], 'bass')}>Tablatura del bajo</button>
                  {barIdx >= 0 && <button className="btn ghost small" onClick={() => onOpenTab(`Bajo desde ${fmt(bars[barIdx]!.start)}`, beatNotesToTabEvents(bass, barIdx, barIdx + 8, bpb) as TabEvent[], 'bass')}>Tablatura desde aquí (8 compases)</button>}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {tab === 'drums' && (
        <div style={{ marginTop: 10 }}>
          {followBar('drums')}
          {!analysis.drums ? (
            <p className="muted">No se oye batería clara en este vídeo.</p>
          ) : (
            <>
              <p className="muted" style={{ margin: '0 0 8px', fontSize: 13 }}>
                Cada fila es una pieza y cada casilla una semicorchea (4 por tiempo), como el Channel Rack de FL Studio. Es
                una transcripción aproximada de la pista de batería separada.
              </p>
              {barIdx >= 0 && analysis.drums.bars[barIdx] && (
                <div className="drum-block now">
                  <strong>Compás que suena ahora ({barIdx + 1})</strong>
                  <DrumGrid pattern={analysis.drums.bars[barIdx]!} now={Math.floor(((position - bars[barIdx]!.start) / (bars[barIdx]!.end - bars[barIdx]!.start)) * 16)} />
                </div>
              )}
              {analysis.drums.grooves.map((g, i) => (
                <div key={i} className="drum-block">
                  <div className="row">
                    <strong>{i === 0 ? 'Ritmo principal' : `Ritmo ${i + 1}`}</strong>
                    <span className="muted" style={{ fontSize: 12 }}>suena en {g.bars.length} compases</span>
                    <div className="spacer" />
                    <button className="btn ghost small" onClick={() => onSeek(bars[g.bars[0]!]!.start)}>▶ Escucharlo ({fmt(bars[g.bars[0]!]!.start)})</button>
                    {onLoop && <button className="btn ghost small" title="Repetir un compás de este ritmo" onClick={() => onLoop(bars[g.bars[0]!]!.start, bars[g.bars[0]!]!.end, i === 0 ? 'ritmo principal' : `ritmo ${i + 1}`)}></button>}
                  </div>
                  <DrumGrid pattern={g.pattern} />
                </div>
              ))}
            </>
          )}
        </div>
      )}

      {tab === 'piano' && (
        <div style={{ marginTop: 10 }}>
          {followBar('piano')}
          {status(notes.piano)}
          {notes.piano?.notes?.length ? (
            <details className="inst-sheet" open>
              <summary>Tutorial: las notas caen sobre el teclado</summary>
              <PianoFall notes={pianoScore} bars={bars} getPosition={getPosition} playing={playing} onTogglePlay={onTogglePlay} onSeek={onSeek}
                onPlayAlong={onMix ? (on) => onMix('piano', on ? 'without' : 'all') : undefined} />
            </details>
          ) : null}
          {notes.piano?.notes?.length ? (
            <details className="inst-sheet">
              <summary>Partitura del piano (las dos manos)</summary>
              <LeadSheetView beatsPerBar={bpb} notes={pianoScore} bars={bars} songKey={analysis.key} bpm={analysis.bpm} title={title} heading={pianoEdited ? 'Piano (corregido)' : 'Piano'} partName="Piano" piano beats={analysis.beats} {...sheetProps('piano')} position={position} getPosition={getPosition} onSeek={onSeek} />
            </details>
          ) : null}
          {pianoEdited !== undefined && (pianoEdited || pianoAuto.length > 0) && (
            <details className="inst-sheet">
              <summary>
                Corregir las notas del piano
                {pianoSuspects.length > 0 && <span className="ne-suspect-count"> · ⚠ {pianoSuspects.length} compases para revisar</span>}
              </summary>
              <p className="muted" style={{ margin: '4px 0 8px', fontSize: 13 }}>
                Empieza por los compases marcados con ⚠: tienen notas fuera de la armonía o acordes que no caben en dos manos.
                Elige una nota y escúchala (suena la grabación con el piano solo y luego la nota). Aquí se pueden tocar varias
                notas a la vez. Las correcciones se guardan solas, y la partitura, el tutorial y el MIDI pasan a usarlas.
              </p>
              <NoteEditor
                beatsPerBar={bpb}
                key={`${songId}-piano`}
                autoNotes={pianoAuto}
                initial={pianoEdited}
                onSave={savePiano}
                bars={bars}
                position={position}
                playing={playing}
                onSeek={onSeek}
                onTogglePlay={onTogglePlay}
                mixOf={mixOf}
                onMix={onMix}
                stem="piano"
                label="el piano"
                poly
                suspects={pianoSuspects}
              />
            </details>
          )}
          {piano && (
            <>
              <p style={{ margin: '0 0 6px' }}><strong>{piano.length} notas</strong> <span className="muted">· van en la pista «Piano» del MIDI</span></p>
              <div className="video-now-notes">
                <span className="listen-eyebrow">{barIdx >= 0 ? `Ahora (compás ${barIdx + 1})` : 'Reproduce para ver lo que suena' }</span>
                <span>{[...new Set(inBar(piano).map((n) => name(n.midi)))].join(' · ') || '—'}</span>
              </div>
            </>
          )}
        </div>
      )}

      {tab === 'violin' && (
        <div style={{ marginTop: 10 }}>
          {followBar('violin')}
          <p className="muted" style={{ margin: '0 0 8px', fontSize: 13 }}>
            Se saca de la pista «otros» siguiendo la altura del violín (sin el vibrato), solo en los tramos en que se oye:{' '}
            {violinSegs.map(([a, b]) => `${fmt(a)}–${fmt(b)}`).join(', ')}. Acierta un 79 % de las notas cuando el violín lleva
            la melodía solo, y bastante menos (un 30-40 %) si otro instrumento melódico suena a la vez. Repásala de oído.
          </p>
          {status(notes.violin)}
          {violinScore.length ? (
            <details className="inst-sheet" open>
              <summary>Partitura del violín{violinEdited ? ' (corregida a mano)' : ''}</summary>
              <LeadSheetView beatsPerBar={bpb} notes={violinScore} exact={!!violinEdited} bars={bars} songKey={analysis.key} bpm={analysis.bpm} title={title} heading={violinEdited ? 'Violín (corregida)' : 'Violín'} partName="Violín" {...sheetProps('violin')} position={position} getPosition={getPosition} onSeek={onSeek} />
            </details>
          ) : notes.violin?.status === 'done' ? <p className="muted">No hay notas claras de violín en sus tramos.</p> : null}
          {violinEdited !== undefined && (violinEdited || notes.violin?.status === 'done') && (
            <details className="inst-sheet" open>
              <summary>Corregir las notas del violín</summary>
              <p className="muted" style={{ margin: '4px 0 8px', fontSize: 13 }}>
                Elige una nota y escúchala: suena el trozo de la grabación con la pista «otros» sola y después la nota con el
                instrumento elegido arriba. Las dudosas van en otro color. Las correcciones se guardan solas, y la partitura, el
                MusicXML y el MIDI pasan a usarlas.
              </p>
              <NoteEditor
                beatsPerBar={bpb}
                key={songId}
                autoNotes={violinNotes}
                initial={violinEdited}
                onSave={saveViolin}
                bars={bars}
                position={position}
                playing={playing}
                onSeek={onSeek}
                onTogglePlay={onTogglePlay}
                mixOf={mixOf}
                onMix={onMix}
                stem="other"
                label="el violín"
              />
            </details>
          )}
        </div>
      )}

      {tab === 'other' && (
        <div style={{ marginTop: 10 }}>
          {followBar('other')}
          <p className="muted" style={{ margin: '0 0 8px', fontSize: 13 }}>
            {otherNames
              ? <>En esta pista suenan: <strong>{otherNames}</strong>. </>
              : 'Todo lo que no es voz, batería, bajo, guitarra ni piano (cuerdas, vientos, sintetizadores…). '}
            El separador los junta en una sola pista: si suenan dos a la vez, aquí van juntos.
          </p>
          {status(notes.other)}
          {notes.other?.notes?.length ? (
            <details className="inst-sheet" open>
              <summary>Partitura de los otros instrumentos (melodía)</summary>
              <LeadSheetView beatsPerBar={bpb} notes={notes.other.notes as [number, number, number, number][]} bars={bars} songKey={analysis.key} bpm={analysis.bpm} title={title} heading="Otros instrumentos · melodía" partName="Otros" {...sheetProps('other')} position={position} getPosition={getPosition} onSeek={onSeek} />
            </details>
          ) : null}
          {other && (
            <>
              <p style={{ margin: '0 0 6px' }}><strong>{other.length} notas</strong> <span className="muted">· van en la pista «Otros» del MIDI</span></p>
              <div className="video-now-notes">
                <span className="listen-eyebrow">{barIdx >= 0 ? `Ahora (compás ${barIdx + 1})` : 'Reproduce para ver lo que suena'}</span>
                <span>{[...new Set(inBar(other).map((n) => name(n.midi)))].join(' · ') || '—'}</span>
              </div>
            </>
          )}
        </div>
      )}

      {tab === 'voice' && (
        <div style={{ marginTop: 10 }}>
          {followBar('voice')}
          {status(notes.vocals)}
          {notes.vocals?.notes?.length ? (
            <div style={{ marginBottom: 12 }}>
              <LeadSheetView beatsPerBar={bpb} notes={notes.vocals.notes as [number, number, number, number][]} bars={bars} songKey={analysis.key} bpm={analysis.bpm} title={title} heading="Voz" {...sheetProps('voice')} position={position} getPosition={getPosition} onSeek={onSeek} />
            </div>
          ) : null}
          {analysis.melody.length ? (
            <>
              <p className="muted" style={{ margin: '0 0 6px' }}>Melodía de la voz: {analysis.melody.slice(0, 32).map((n) => name(n.midi)).join(' ')}{analysis.melody.length > 32 ? '…' : ''}</p>
              {onVoiceTab && <button className="btn small" onClick={onVoiceTab}>Melodía de la voz en tablatura</button>}
            </>
          ) : (
            <p className="muted">No se detecta una melodía de voz clara.</p>
          )}
        </div>
      )}
    </div>
    </SectionCard>
  );
}