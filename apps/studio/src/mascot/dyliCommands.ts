/**
 * Órdenes de Dyli para la app (abrir un vídeo, controlar el que está abierto) y lo que Dyli sabe de la app.
 *
 * - Dentro de la app, Vídeos registra quién las ejecuta (`registerVideoControl`) y la respuesta vuelve a Claude.
 * - Desde el escritorio (la app cerrada) no hay quien las ejecute en esa ventana: la orden se deja guardada (las dos
 *   ventanas comparten el almacenamiento), se abre la app y Vídeos la recoge al arrancar o al volver al frente.
 */
export type VideoTabId = 'chords' | 'lyrics' | 'sing' | 'scores' | 'stems';
export type DyliCommand =
  | { kind: 'open_video'; query: string; tab: VideoTabId }
  | { kind: 'player'; action: string; value: number; stem: string };

const PENDING_KEY = 'imelody.dyli.cmd';
type Control = (c: DyliCommand) => Promise<string>;
let control: Control | null = null;
let context: (() => string) | null = null;

export function registerVideoControl(run: Control, describe: () => string): () => void {
  control = run;
  context = describe;
  return () => {
    if (control === run) control = null;
    if (context === describe) context = null;
  };
}

/** Estado de la app para Claude (vídeo abierto, pestaña, segundo…), o '' si no hay app en esta ventana. */
export function appContext(): string {
  try {
    return context?.() ?? '';
  } catch {
    return '';
  }
}

export async function runDyliCommand(c: DyliCommand): Promise<string> {
  if (control) return control(c);
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify({ c, at: Date.now() }));
  } catch {
    /* sin almacenamiento */
  }
  window.imelodyDesktop?.buddy?.openApp('videos');
  return c.kind === 'open_video' ? `Abriendo iMelody para buscar «${c.query}».` : 'Abriendo iMelody: no hay ningún vídeo abierto aún.';
}

/** La orden que dejó Dyli del escritorio (de hace menos de 30 s), una sola vez. */
export function takePendingCommand(): DyliCommand | null {
  try {
    const raw = localStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    localStorage.removeItem(PENDING_KEY);
    const v = JSON.parse(raw) as { c: DyliCommand; at: number };
    return Date.now() - v.at < 30000 ? v.c : null;
  } catch {
    return null;
  }
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** El título que mejor encaja con lo que dijo el usuario (palabras en común), o null. */
export function bestTitleMatch<T extends { title: string }>(items: T[], query: string): T | null {
  const q = norm(query).split(' ').filter((w) => w.length > 1);
  if (!q.length) return null;
  let best: T | null = null;
  let bestScore = 0;
  for (const it of items) {
    const t = norm(it.title);
    const words = new Set(t.split(' '));
    let score = 0;
    for (const w of q) score += words.has(w) ? 1 : t.includes(w) ? 0.7 : 0;
    score /= q.length;
    if (score > bestScore) [best, bestScore] = [it, score];
  }
  return bestScore >= 0.5 ? best : null;
}
