/**
 * Para qué instrumento es cada partitura (18-nov). El título o la carpeta lo dicen a veces («(piano)», «Clásica -
 * guitarra»); si no, se mira DENTRO de la partitura: los nombres de sus partes y si tiene dos pentagramas unidos (piano).
 * Lo que no se sabe no se mete en un instrumento: al elegir uno, solo se ve lo que tiene un vínculo directo con él.
 * Se guarda (imelody.scoreTags) para no volver a leer cada partitura.
 */
import { useEffect, useState } from 'react';
import type { ScoreMeta } from './desktop';
import { desktop } from './desktop';
import { type MyInstrument, MY_INSTRUMENTS } from './myInstrument';

const KEY = 'imelody.scoreTags.v1';
type Tags = Record<string, MyInstrument[]>;

function loadTags(): Tags {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Tags;
  } catch {
    return {};
  }
}
function saveTags(t: Tags) {
  try {
    localStorage.setItem(KEY, JSON.stringify(t));
  } catch {
    /* solo esta sesión */
  }
}

/** Instrumentos que nombra un texto (título, carpeta o nombres de las partes). */
export function instrumentsIn(text: string): MyInstrument[] {
  return MY_INSTRUMENTS.filter((i) => i.match.test(text)).map((i) => i.id);
}

/** Lo que dice el MusicXML: nombres de las partes y pentagramas. */
function fromXml(xml: string): MyInstrument[] {
  const names = [...xml.matchAll(/<part-name[^>]*>([^<]*)<\/part-name>/g)].map((m) => m[1] ?? '').join(' | ');
  const found = new Set(instrumentsIn(names));
  // Dos pentagramas en una parte = piano (o teclado), aunque la parte se llame «P1».
  if (/<staves>\s*2\s*<\/staves>/.test(xml)) found.add('piano');
  // Letra en las notas: se canta.
  if (/<lyric[\s>]/.test(xml)) found.add('voice');
  return [...found];
}

let tagsCache: Tags | null = null;
const listeners = new Set<() => void>();

/** Etiquetas de las partituras listas: las del título al momento y las de dentro en segundo plano. */
export function useScoreTags(library: ScoreMeta[]): (m: ScoreMeta) => MyInstrument[] {
  const [, force] = useState(0);
  useEffect(() => {
    const on = () => force((n) => n + 1);
    listeners.add(on);
    return () => {
      listeners.delete(on);
    };
  }, []);
  useEffect(() => {
    tagsCache ??= loadTags();
    const bridge = desktop()?.scores;
    if (!bridge) return;
    const todo = library.filter((m) => m.status === 'ready' && !tagsCache![m.id]);
    if (!todo.length) return;
    let alive = true;
    void (async () => {
      for (let i = 0; i < todo.length && alive; i += 4) {
        await Promise.all(
          todo.slice(i, i + 4).map(async (m) => {
            try {
              const pages = await bridge.read(m.id);
              tagsCache![m.id] = pages.length ? fromXml(pages[0]!) : [];
            } catch {
              tagsCache![m.id] = [];
            }
          }),
        );
        saveTags(tagsCache!);
        listeners.forEach((l) => l());
      }
    })();
    return () => {
      alive = false;
    };
  }, [library]);
  return (m: ScoreMeta) => {
    const byName = instrumentsIn(`${m.title} ${m.source}`);
    const inside = (tagsCache ?? (tagsCache = loadTags()))[m.id] ?? [];
    return [...new Set([...byName, ...inside])];
  };
}

/* ---------------- Vídeos ---------------- */

type Plays = { piano: number; guitar: number; bass: number; vocals: number; violinSeconds: number; ukulele: boolean };
const playsCache = new Map<string, Plays | null>();
const playsListeners = new Set<() => void>();

/** Instrumentos que suenan de verdad en un vídeo (para filtrar por «Yo toco»). */
export function videoInstruments(title: string, p: Plays | null | undefined): MyInstrument[] {
  const out = new Set<MyInstrument>(instrumentsIn(title).filter((i) => i !== 'voice'));
  if (/ukul|우쿨렐레|ウクレレ/i.test(title)) out.add('ukulele');
  if (/viol[ií]n|バイオリン|ヴァイオリン|바이올린/i.test(title)) out.add('violin');
  if (/piano|ピアノ|피아노/i.test(title)) out.add('piano');
  if (p) {
    // Umbrales: menos notas que esto suele ser ruido de la transcripción, no el instrumento.
    if (p.piano >= 300) out.add('piano');
    if (p.guitar >= 300) out.add('guitar');
    if (p.bass >= 200) out.add('bass');
    if (p.vocals >= 150) out.add('voice');
    if (p.violinSeconds >= 15) out.add('violin');
    if (p.ukulele) out.add('ukulele');
  }
  return [...out];
}

/** Lo que suena en cada vídeo listo (se pide en segundo plano y se recuerda). */
export function useVideoPlays(ids: string[]): (id: string) => Plays | null | undefined {
  const [, force] = useState(0);
  useEffect(() => {
    const on = () => force((n) => n + 1);
    playsListeners.add(on);
    return () => {
      playsListeners.delete(on);
    };
  }, []);
  const key = ids.join('|');
  useEffect(() => {
    const media = desktop()?.media;
    if (!media?.plays) return;
    const todo = ids.filter((id) => !playsCache.has(id));
    if (!todo.length) return;
    let alive = true;
    void (async () => {
      for (let i = 0; i < todo.length && alive; i += 6) {
        await Promise.all(todo.slice(i, i + 6).map(async (id) => playsCache.set(id, await media.plays!(id).catch(() => null))));
        playsListeners.forEach((l) => l());
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return (id: string) => playsCache.get(id);
}
