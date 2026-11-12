import { type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addNote,
  beatClock,
  deleteNote,
  doubtReason,
  editedNotesFile,
  fromMidi,
  mergeWithNext,
  notePlace,
  notesHash,
  resizeNote,
  reviewProgress,
  setChecked,
  sixteenthAt,
  solfegeName,
  splitNote,
  toEditNotes,
  transposeNote,
  type EditNote,
  type EditedNotesFile,
  type TimedBar,
  type TimedNote,
  type SuspectBar,
} from '@imelody/core';
import { useHistory } from '../useHistory';
import { usePlayer } from '../usePlayer';
import type { MixMode } from './VideoInstruments';

const BEATS_DEFAULT = 4;
const TRACK_H = 64;
const CHIP_H = 18;
const SAVE_DELAY_MS = 700;
const fmtTime = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
const dec = (x: number) => String(Math.round(x * 100) / 100).replace('.', ',');

/**
 * Corrector de una transcripción automática (el violín): un piano-roll por compás, sincronizado
 * con la canción, para escuchar cada nota, cambiarle la altura o la duración, partirla, unirla,
 * borrarla o añadir las que faltan. Se usa casi todo con el teclado. Las correcciones se guardan
 * solas en un archivo aparte, que manda sobre la automática en la partitura, el MusicXML y el MIDI.
 */
export function NoteEditor({
  autoNotes,
  initial,
  onSave,
  bars,
  position,
  playing,
  onSeek,
  onTogglePlay,
  mixOf,
  onMix,
  stem,
  label,
  poly = false,
  suspects = [],
  beatsPerBar = BEATS_DEFAULT,
}: {
  /** Tiempos por compás de la canción (3 en valses y boleros). */
  beatsPerBar?: number;
  /** Piano: varias notas a la vez (acordes); solo se estorban las de la misma tecla. */
  poly?: boolean;
  /** Compases que conviene revisar primero (y por qué). */
  suspects?: SuspectBar[];
  /** Notas de la transcripción automática ([inicio, fin, midi, confianza]). */
  autoNotes: TimedNote[];
  /** Correcciones guardadas al abrir (null si no hay). */
  initial: EditedNotesFile | null;
  /** Guarda las correcciones; null vuelve a la automática. */
  onSave: (file: EditedNotesFile | null) => Promise<void>;
  bars: TimedBar[];
  position: number;
  playing: boolean;
  onSeek: (t: number) => void;
  onTogglePlay?: () => void;
  mixOf?: (stem: string) => MixMode;
  onMix?: (stem: string, mode: MixMode) => void;
  /** Pista que se deja sola al escuchar una nota («other» para el violín). */
  stem: string;
  /** Nombre del instrumento en la ayuda («el violín»). */
  label: string;
}) {
  const BEATS = beatsPerBar;
  const player = usePlayer();
  const autoHash = useMemo(() => notesHash(autoNotes), [autoNotes]);
  /** La lista automática tal cual (el mismo objeto): si las notas vuelven a ser esta, no hay correcciones. */
  const autoListRef = useRef<EditNote[] | null>(null);
  const lastSavedRef = useRef<EditNote[] | null>(null);
  const baseRef = useRef<string>(initial?.base || autoHash);
  const [notes, setNotes, history] = useHistory<EditNote[]>(() => (initial ? toEditNotes(initial.notes, initial.checked, { poly }) : toEditNotes(autoNotes, [], { poly })), 0);
  // Lo que se abrió es lo guardado (y, sin correcciones, la automática). Se toma del estado ya
  // creado, no del inicializador (que en modo estricto se llama dos veces).
  const initDone = useRef(false);
  if (!initDone.current) {
    initDone.current = true;
    lastSavedRef.current = notes;
    if (!initial) autoListRef.current = notes;
  }
  const [hasEdits, setHasEdits] = useState(!!initial);
  const [saveState, setSaveState] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const autoHashRef = useRef(autoHash);

  // La transcripción automática llega más tarde o se recalcula: sin correcciones, se toma la nueva.
  useEffect(() => {
    if (autoHashRef.current === autoHash) return;
    autoHashRef.current = autoHash;
    const fresh = toEditNotes(autoNotes, [], { poly });
    if (!hasEdits && (notes === autoListRef.current || notes.length === 0)) {
      autoListRef.current = fresh;
      lastSavedRef.current = fresh;
      baseRef.current = autoHash;
      history.reset(fresh);
    } else {
      // Con correcciones, se guarda la nueva solo como destino de «Volver a la automática».
      autoListRef.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoHash]);

  /* ---------- Guardado automático ---------- */
  const saveTimer = useRef(0);
  const pending = useRef<EditedNotesFile | null | undefined>(undefined);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const flush = useCallback(() => {
    window.clearTimeout(saveTimer.current);
    const data = pending.current;
    if (data === undefined) return;
    pending.current = undefined;
    setSaveState('Guardando…');
    onSaveRef
      .current(data)
      .then(() => setSaveState(data ? 'Correcciones guardadas' : 'Vuelve a usarse la automática'))
      .catch((e: unknown) => setSaveState(`No se pudo guardar: ${e instanceof Error ? e.message : String(e)}`));
  }, []);
  useEffect(() => {
    if (notes === lastSavedRef.current) return;
    lastSavedRef.current = notes;
    if (notes === autoListRef.current) {
      // Deshecho todo o «Volver a la automática»: sin archivo de correcciones.
      pending.current = null;
      setHasEdits(false);
      flush();
      return;
    }
    setHasEdits(true);
    pending.current = editedNotesFile(notes, baseRef.current);
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(flush, SAVE_DELAY_MS);
  }, [notes, flush]);
  // Al cerrar, lo pendiente se guarda ya.
  useEffect(() => () => flush(), [flush]);

  /* ---------- Selección ---------- */
  const sorted = useMemo(() => [...notes].sort((a, b) => a.start - b.start || a.midi - b.midi), [notes]);
  // En el piano la «confianza» es la fuerza de la nota: una muy floja (< 0,12) es la dudosa.
  const doubts = useMemo(() => sorted.map((_, i) => doubtReason(sorted, i, poly ? 0.12 : undefined, { poly })), [sorted, poly]);
  const selIndex = sorted.findIndex((n) => n.id === selected);
  const sel = selIndex >= 0 ? sorted[selIndex]! : null;
  const lastSelTime = useRef(0);
  if (sel) lastSelTime.current = sel.start;
  // Si la nota elegida desaparece (deshacer, borrar), se elige la más cercana en el tiempo.
  useEffect(() => {
    if (selected !== null && selIndex >= 0) return;
    if (!sorted.length) {
      if (selected !== null) setSelected(null);
      return;
    }
    if (selected === null) return;
    let best = sorted[0]!;
    for (const n of sorted) if (Math.abs(n.start - lastSelTime.current) < Math.abs(best.start - lastSelTime.current)) best = n;
    setSelected(best.id);
  }, [sorted, selected, selIndex]);

  const progress = reviewProgress(notes);
  const pendingDoubts = doubts.filter(Boolean).length;
  const clock = useMemo(() => beatClock(bars, BEATS), [bars, BEATS]);
  const barOf = useCallback((t: number) => Math.max(0, Math.min(bars.length - 1, Math.floor(clock(t) / BEATS))), [clock, bars.length]);
  const nowBar = bars.findIndex((b) => position >= b.start && position < b.end);

  /* ---------- Escuchar ---------- */
  const playingRef = useRef(playing);
  playingRef.current = playing;
  // Las funciones de la canción, siempre las últimas (el temporizador de escuchar las usa más tarde).
  const songRef = useRef({ onTogglePlay, onMix });
  songRef.current = { onTogglePlay, onMix };
  const listenTimer = useRef(0);
  const listenState = useRef<{ restore: MixMode | null } | null>(null);
  const endListen = useCallback(() => {
    window.clearTimeout(listenTimer.current);
    const st = listenState.current;
    listenState.current = null;
    if (!st) return;
    if (playingRef.current) songRef.current.onTogglePlay?.();
    if (st.restore) songRef.current.onMix?.(stem, st.restore);
  }, [stem]);
  // Al cerrar el corrector a media escucha: se para y la mezcla vuelve a como estaba.
  useEffect(() => () => endListen(), [endListen]);
  const tone = (midi: number) => void player.playPitches([fromMidi(midi)], 0.8).catch(() => undefined);
  /** El trozo de la canción con la pista sola (~1 s) y, después, la nota con el instrumento elegido. */
  const listen = (n: EditNote) => {
    endListen();
    if (!onTogglePlay) {
      onSeek(n.start);
      tone(n.midi);
      return;
    }
    const prev = mixOf?.(stem) ?? null;
    if (onMix && prev !== 'solo') onMix(stem, 'solo');
    onSeek(Math.max(0, n.start - 0.15));
    if (!playingRef.current) onTogglePlay();
    listenState.current = { restore: onMix && prev && prev !== 'solo' ? prev : null };
    const seconds = Math.min(2.5, Math.max(1, n.end - n.start + 0.35));
    listenTimer.current = window.setTimeout(() => {
      endListen();
      tone(n.midi);
    }, seconds * 1000);
  };

  /* ---------- Acciones ---------- */
  const select = (id: number | null) => setSelected(id);
  const move = (step: number) => {
    if (!sorted.length) return;
    const i = selIndex < 0 ? (step > 0 ? 0 : sorted.length - 1) : Math.max(0, Math.min(sorted.length - 1, selIndex + step));
    select(sorted[i]!.id);
  };
  const nextDoubt = () => {
    if (!sorted.length) return;
    for (let k = 1; k <= sorted.length; k++) {
      const i = (Math.max(selIndex, -1) + k) % sorted.length;
      if (doubts[i]) {
        select(sorted[i]!.id);
        return;
      }
    }
    setSaveState('No quedan notas dudosas sin revisar.');
  };
  const transpose = (semis: number) => sel && setNotes((l) => transposeNote(l, sel.id, semis));
  const resize = (sixteenths: number) => sel && setNotes((l) => resizeNote(l, sel.id, sixteenths * sixteenthAt(bars, sel.start), { poly }));
  const split = () => {
    if (!sel) return;
    const r = splitNote(notes, sel.id);
    if (r.secondId === null) return;
    setNotes(r.notes);
  };
  const merge = () => sel && setNotes((l) => mergeWithNext(l, sel.id));
  const remove = () => {
    if (!sel) return;
    const r = deleteNote(notes, sel.id);
    setNotes(r.notes);
    select(r.selected);
  };
  const addAt = (start: number, midi: number) => {
    const r = addNote(notes, start, sixteenthAt(bars, start, BEATS) * 4, midi, { poly });
    if (!r) {
      setSaveState('Ahí no cabe otra nota.');
      return;
    }
    setNotes(r.notes);
    select(r.id);
  };
  const add = () => {
    if (sel) {
      const next = sorted[selIndex + 1];
      // Sin hueco detrás, la nueva ocupa la segunda mitad de la elegida (luego se le cambia la altura).
      const start = next && next.start - sel.end < 0.05 ? (sel.start + sel.end) / 2 : sel.end;
      addAt(start, sel.midi);
    } else addAt(position, sorted.length ? sorted[sorted.length - 1]!.midi : 69);
  };
  const toggleChecked = () => sel && setNotes((l) => setChecked(l, sel.id, !sel.checked));
  /* ---------- Compases sospechosos: dónde escuchar primero ---------- */
  const suspectOf = useMemo(() => new Map(suspects.map((s) => [s.bar, s])), [suspects]);
  const nextSuspect = () => {
    if (!suspects.length) {
      setSaveState('No hay compases sospechosos.');
      return;
    }
    const from = sel ? barOf(sel.start) : -1;
    const target = suspects.find((s) => s.bar > from) ?? suspects[0]!;
    const first = sorted.find((n) => barOf(n.start) === target.bar);
    if (first) select(first.id);
    const bar = bars[target.bar];
    if (bar) onSeek(bar.start + 0.01);
    setSaveState(`Compás ${target.bar + 1}: ${target.why}`);
  };
  /** Revisada y a la siguiente sin revisar. */
  const confirmNext = () => {
    if (!sel) return move(1);
    const list = setChecked(notes, sel.id, true);
    setNotes(list);
    const after = sorted.slice(selIndex + 1).find((n) => !n.checked) ?? sorted[selIndex + 1];
    if (after) select(after.id);
  };
  const revert = () => {
    const fresh = toEditNotes(autoNotes, [], { poly });
    autoListRef.current = fresh;
    baseRef.current = autoHash;
    setNotes(fresh);
  };

  /* ---------- Teclado ---------- */
  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    if (t.closest('input, textarea, select')) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (ctrl && k === 'z') {
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) history.redo();
      else history.undo();
      return;
    }
    if (ctrl && k === 'y') {
      e.preventDefault();
      e.stopPropagation();
      history.redo();
      return;
    }
    if (ctrl || e.altKey) return;
    switch (k) {
      case 'ArrowLeft':
        if (e.shiftKey) resize(-1);
        else move(-1);
        break;
      case 'ArrowRight':
        if (e.shiftKey) resize(1);
        else move(1);
        break;
      case 'ArrowUp':
        transpose(e.shiftKey ? 12 : 1);
        break;
      case 'ArrowDown':
        transpose(e.shiftKey ? -12 : -1);
        break;
      case 'Delete':
      case 'Backspace':
        remove();
        break;
      case ' ':
        if (sel) listen(sel);
        break;
      case 'Enter':
        if (e.shiftKey) toggleChecked();
        else confirmNext();
        break;
      case 'n':
        nextDoubt();
        break;
      case 's':
        nextSuspect();
        break;
      case 't':
        if (sel) tone(sel.midi);
        break;
      case 'd':
        split();
        break;
      case 'u':
        merge();
        break;
      case 'a':
      case 'Insert':
        add();
        break;
      case 'Home':
        if (sorted.length) select(sorted[0]!.id);
        break;
      case 'End':
        if (sorted.length) select(sorted[sorted.length - 1]!.id);
        break;
      case 'Escape':
        // Solo corta una escucha en marcha; si no, Esc sigue volviendo a la lista de vídeos.
        if (!listenState.current) return;
        endListen();
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  /* ---------- Piano-roll por compás ---------- */
  const rootRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<number, HTMLDivElement>());
  const range = useMemo(() => {
    if (!sorted.length) return { lo: 60, hi: 84 };
    let lo = Math.min(...sorted.map((n) => n.midi));
    let hi = Math.max(...sorted.map((n) => n.midi));
    if (hi - lo < 12) {
      const pad = Math.ceil((12 - (hi - lo)) / 2);
      lo -= pad;
      hi += pad;
    }
    return { lo, hi };
  }, [sorted]);
  const rows = useMemo(() => {
    const map = new Map<number, EditNote[]>();
    for (const n of sorted) {
      const b = barOf(n.start);
      if (!map.has(b)) map.set(b, []);
      map.get(b)!.push(n);
    }
    if (nowBar >= 0 && !map.has(nowBar)) map.set(nowBar, []);
    if (!map.size && bars.length) map.set(0, []);
    return [...map.entries()].sort((a, b) => a[0] - b[0]);
  }, [sorted, barOf, nowBar, bars.length]);

  // La nota elegida, siempre a la vista; al reproducir, el compás que suena. Solo se mueve la lista
  // de compases del corrector, nunca la página: con scrollIntoView la página entera bajaba hasta
  // aquí en cada compás y no dejaba mirar la partitura de arriba mientras sonaba.
  const rollRef = useRef<HTMLDivElement>(null);
  const showRow = (bar: number) => {
    const box = rollRef.current;
    const row = rowRefs.current.get(bar);
    if (!box || !row) return;
    // .ne-roll es `position: relative`: offsetTop de la fila ya es relativo a la lista.
    const top = row.offsetTop;
    const bottom = top + row.offsetHeight;
    if (top < box.scrollTop) box.scrollTo({ top: Math.max(0, top - 8), behavior: 'smooth' });
    else if (bottom > box.scrollTop + box.clientHeight) box.scrollTo({ top: bottom - box.clientHeight + 8, behavior: 'smooth' });
  };
  useEffect(() => {
    if (!sel) return;
    showRow(barOf(sel.start));
  }, [sel?.id, barOf]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!playing || nowBar < 0 || listenState.current) return;
    showRow(nowBar);
  }, [playing, nowBar]); // eslint-disable-line react-hooks/exhaustive-deps

  const topOf = (midi: number) => ((range.hi - midi) / Math.max(1, range.hi - range.lo)) * (TRACK_H - CHIP_H);
  const clickTrack = (e: ReactMouseEvent<HTMLDivElement>, barIndex: number) => {
    const bar = bars[barIndex];
    if (!bar) return;
    const r = e.currentTarget.getBoundingClientRect();
    const frac = Math.round(Math.max(0, Math.min(0.999, (e.clientX - r.left) / r.width)) * 16) / 16;
    const midi = Math.round(range.hi - ((e.clientY - r.top - CHIP_H / 2) / (TRACK_H - CHIP_H)) * (range.hi - range.lo));
    addAt(bar.start + frac * (bar.end - bar.start), midi);
  };
  const focusRoot = () => rootRef.current?.focus({ preventScroll: true });

  const place = sel ? notePlace(bars, sel) : null;
  const selDoubt = selIndex >= 0 ? doubts[selIndex] : null;
  const pct = progress.total ? Math.round((progress.checked / progress.total) * 100) : 0;

  return (
    <div className="note-editor" ref={rootRef} tabIndex={0} onKeyDown={onKey} aria-label={`Corrector de notas de ${label}`}>
      <div className="row ne-head">
        <div className="ne-progress" title={`${pendingDoubts} notas dudosas sin revisar`}>
          <strong>{progress.checked} de {progress.total} notas revisadas</strong>
          <span className="ne-progress-bar"><span style={{ width: `${pct}%` }} /></span>
          <span className="muted">{pendingDoubts ? `${pendingDoubts} dudosas por revisar` : 'Ninguna dudosa sin revisar'}</span>
        </div>
        <div className="spacer" />
        <span className={`ne-badge ${hasEdits ? 'edited' : ''}`}>{hasEdits ? 'Versión corregida' : 'Versión automática'}</span>
        <button className="btn small ghost" onClick={history.undo} disabled={!history.canUndo} title="Deshacer (Ctrl+Z)">Deshacer</button>
        <button className="btn small ghost" onClick={history.redo} disabled={!history.canRedo} title="Rehacer (Ctrl+Y)">Rehacer</button>
        {hasEdits && (
          <button className="btn small ghost" onClick={revert} title="La partitura vuelve a la transcripción automática. Se puede deshacer con Ctrl+Z, y tus correcciones quedan además en una copia de seguridad.">
            Volver a la automática
          </button>
        )}
      </div>
      {hasEdits && initial && initial.base && initial.base !== autoHash && (
        <p className="notice-warn">La transcripción automática ha cambiado desde que la corregiste. Se mantienen tus correcciones.</p>
      )}

      <div className="ne-detail">
        {sel && place ? (
          <>
            <span className="ne-name">{solfegeName(sel.midi)}</span>
            <span className="ne-meta">
              Compás {place.bar} · tiempo {dec(place.beat)} · {place.figure} ({dec(sel.end - sel.start)} s) · {fmtTime(sel.start)}
              <br />
              {sel.checked ? (
                <span className="ne-ok">Revisada</span>
              ) : selDoubt ? (
                <span className="ne-doubt-text">Dudosa: {selDoubt}</span>
              ) : (
                <span className="muted">Sin revisar</span>
              )}
              <span className="muted"> · confianza {Math.round(sel.conf * 100)} %</span>
            </span>
          </>
        ) : (
          <span className="muted">{sorted.length ? 'Elige una nota (clic, o las flechas) para corregirla.' : 'No hay notas. Pulsa «Añadir nota» o haz doble clic en un compás.'}</span>
        )}
      </div>

      <div className="row ne-actions">
        <button className="btn small" onClick={() => sel && listen(sel)} disabled={!sel} title="Escuchar la grabación con la pista sola y después la nota con tu instrumento (Espacio)">Escuchar</button>
        <button className="btn small ghost" onClick={() => sel && tone(sel.midi)} disabled={!sel} title="Solo la nota, con el instrumento elegido arriba (T)">Tono</button>
        <span className="seg seg-small" role="group" aria-label="Altura">
          <button onClick={() => transpose(-12)} disabled={!sel} title="Una octava abajo (Mayús+Abajo)">−8va</button>
          <button onClick={() => transpose(-1)} disabled={!sel} title="Un semitono abajo (Abajo)">−1</button>
          <button onClick={() => transpose(1)} disabled={!sel} title="Un semitono arriba (Arriba)">+1</button>
          <button onClick={() => transpose(12)} disabled={!sel} title="Una octava arriba (Mayús+Arriba)">+8va</button>
        </span>
        <span className="seg seg-small" role="group" aria-label="Duración">
          <button onClick={() => resize(-1)} disabled={!sel} title="Una semicorchea más corta (Mayús+Izquierda)">Más corta</button>
          <button onClick={() => resize(1)} disabled={!sel} title="Una semicorchea más larga, sin pisar la siguiente (Mayús+Derecha)">Más larga</button>
        </span>
        <button className="btn small ghost" onClick={split} disabled={!sel} title="Partir en dos por la mitad (D)">Dividir</button>
        <button className="btn small ghost" onClick={merge} disabled={!sel || selIndex >= sorted.length - 1} title="Unir con la siguiente: queda esta altura (U)">Unir con la siguiente</button>
        <button className="btn small ghost" onClick={remove} disabled={!sel} title="Borrar (Supr)">Borrar</button>
        <button className="btn small ghost" onClick={add} title="Añadir una nota detrás de la elegida, o donde va la canción (A)">Añadir nota</button>
        <button className={`btn small ${sel?.checked ? '' : 'ghost'}`} onClick={toggleChecked} disabled={!sel} title="Marcar o desmarcar como revisada (Mayús+Intro). Intro la marca y pasa a la siguiente.">
          {sel?.checked ? 'Revisada' : 'Marcar revisada'}
        </button>
        <button className="btn small ghost" onClick={nextDoubt} disabled={!pendingDoubts} title="Ir a la siguiente nota dudosa sin revisar (N)">Siguiente dudosa</button>
        {suspects.length > 0 && <button className="btn small ne-suspect-btn" onClick={nextSuspect} title="Ir al siguiente compás que conviene revisar (S)">⚠ Siguiente compás sospechoso ({suspects.length})</button>}
      </div>

      <div className="ne-roll" ref={rollRef} onMouseDown={focusRoot}>
        {rows.map(([b, list]) => {
          const bar = bars[b];
          const span = bar ? bar.end - bar.start : 1;
          const isNow = b === nowBar;
          return (
            <div key={b} className={`ne-row ${isNow ? 'now' : ''} ${suspectOf.has(b) ? 'suspect' : ''}`} title={suspectOf.get(b)?.why} ref={(el) => (el ? rowRefs.current.set(b, el) : rowRefs.current.delete(b))}>
              <button className="mini ne-bar" onClick={() => bar && onSeek(bar.start + 0.01)} title={bar ? `Ir al compás ${b + 1} (${fmtTime(bar.start)})${suspectOf.has(b) ? `: revisar, ${suspectOf.get(b)!.why}` : ''}` : undefined}>
                {suspectOf.has(b) ? '⚠ ' : ''}{b + 1}
              </button>
              <div className="ne-track" style={{ height: TRACK_H }} onDoubleClick={(e) => e.target === e.currentTarget && clickTrack(e, b)} title="Doble clic en un hueco para añadir una nota ahí">
                {Array.from({ length: BEATS - 1 }, (_, i) => i + 1).map((q) => (
                  <span key={q} className="ne-beat" style={{ left: `${(q / BEATS) * 100}%` }} />
                ))}
                {list.map((n) => {
                  const i = sorted.indexOf(n);
                  const left = Math.max(0, (clock(n.start) - b * BEATS) / BEATS) * 100;
                  const width = Math.min(100 - left, ((clock(n.end) - clock(n.start)) / BEATS) * 100);
                  const doubt = doubts[i];
                  return (
                    <div
                      key={n.id}
                      role="button"
                      className={`ne-note ${n.id === selected ? 'sel' : ''} ${doubt ? 'doubt' : ''} ${n.checked ? 'checked' : ''}`}
                      style={{ left: `${left}%`, width: `${Math.max(0.5, width)}%`, top: topOf(n.midi), height: CHIP_H }}
                      title={`${solfegeName(n.midi)} · ${fmtTime(n.start)} · ${dec(n.end - n.start)} s${doubt ? ` · dudosa: ${doubt}` : n.checked ? ' · revisada' : ''}`}
                      onMouseDown={(e) => {
                        e.stopPropagation();
                        focusRoot();
                        select(n.id);
                      }}
                      onDoubleClick={() => listen(n)}
                    >
                      {solfegeName(n.midi)}
                    </div>
                  );
                })}
                {isNow && span > 0 && bar && <span className="ne-playhead" style={{ left: `${Math.min(100, ((position - bar.start) / span) * 100)}%` }} />}
              </div>
            </div>
          );
        })}
      </div>
      <p className="muted ne-help">
        Con el corrector elegido (clic en él): flechas izquierda/derecha: nota anterior/siguiente · Arriba/Abajo: semitono (con Mayús, octava) · Mayús+Izquierda/Derecha: más
        corta/larga · Espacio: escuchar · T: solo el tono · Intro: revisada y siguiente · N: siguiente dudosa · S: siguiente compás sospechoso · D: dividir · U: unir · A:
        añadir · Supr: borrar · Ctrl+Z: deshacer. Doble clic en un hueco añade una nota; doble clic en una nota la escucha.
        {saveState ? <span className="ne-save"> {saveState}</span> : null}
      </p>
    </div>
  );
}
