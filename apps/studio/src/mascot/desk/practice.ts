/**
 * Registro de práctica: cuántos minutos tocas cada día (con el micro o la interfaz abiertos en la app, o con
 * Dyli afinando, grabando o con el metrónomo). Sirve para la racha de días seguidos y para que Dyli te
 * recuerde tocar un rato si hoy aún no lo has hecho. Se guarda en este ordenador (localStorage, compartido
 * entre la app y Dyli).
 */
const KEY = 'imelody.practice.log';

type Log = Record<string, number>; // 'AAAA-MM-DD' → segundos

export const dayKey = (d = new Date()): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function read(): Log {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown;
    return v && typeof v === 'object' ? (v as Log) : {};
  } catch {
    return {};
  }
}

/** Suma segundos de práctica a hoy. */
export function logPractice(seconds: number): void {
  if (!(seconds > 0)) return;
  const log = read();
  const k = dayKey();
  log[k] = (log[k] ?? 0) + seconds;
  // Solo los últimos 400 días.
  const keys = Object.keys(log).sort();
  for (const old of keys.slice(0, Math.max(0, keys.length - 400))) delete log[old];
  try {
    localStorage.setItem(KEY, JSON.stringify(log));
  } catch {
    /* sin guardar */
  }
}

/** Cuenta práctica mientras `active()` sea cierto (cada 15 s). Devuelve cómo parar. */
export function trackPractice(active: () => boolean): () => void {
  const id = window.setInterval(() => {
    if (active()) logPractice(15);
  }, 15000);
  return () => window.clearInterval(id);
}

export interface PracticeStats {
  todayMin: number;
  /** Días seguidos tocando (hoy cuenta si ya tocaste; si no, la racha sigue viva desde ayer). */
  streak: number;
  /** Minutos de los últimos 7 días (el último es hoy). */
  week: { day: string; min: number }[];
}

/** Un día cuenta para la racha a partir de 2 minutos. */
const MIN_DAY = 120;

export function practiceStats(): PracticeStats {
  const log = read();
  const today = new Date();
  const week: { day: string; min: number }[] = [];
  const names = ['D', 'L', 'M', 'X', 'J', 'V', 'S'];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    week.push({ day: names[d.getDay()]!, min: Math.round((log[dayKey(d)] ?? 0) / 60) });
  }
  let streak = 0;
  const d = new Date(today);
  if ((log[dayKey(d)] ?? 0) < MIN_DAY) d.setDate(d.getDate() - 1);
  while ((log[dayKey(d)] ?? 0) >= MIN_DAY) {
    streak++;
    d.setDate(d.getDate() - 1);
  }
  return { todayMin: Math.round((log[dayKey(today)] ?? 0) / 60), streak, week };
}
