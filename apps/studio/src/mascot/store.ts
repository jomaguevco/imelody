import { type ChirpKind, chirp } from './sounds';

/**
 * Estado de la mascota (Dyli, el pollito perla): lo cambian las secciones y la dibuja <Mascot />.
 * Sin React a propósito: la animación lo lee en cada fotograma sin provocar renders.
 */
export type MascotMood =
  /** Respira y parpadea. */
  | 'idle'
  /** Contenta (ojos «^ ^», mejillas). */
  | 'happy'
  /** Pensando: se deforma despacio, mira arriba, puntos que orbitan. */
  | 'thinking'
  /** Escuchando: se mueve con el sonido. */
  | 'listening'
  /** Afinador: la nota está alta / baja / justa. */
  | 'sharp'
  | 'flat'
  | 'tuned'
  /** Dormida (nada que hacer durante un rato). */
  | 'sleep';

export interface MascotState {
  mood: MascotMood;
  /** Inclinación -1 … 1 (en el afinador, cuánto se pasa la nota). */
  lean: number;
  /** Nivel de sonido 0 … 1 (abre la boca y la hace vibrar). */
  level: number;
  /** Cuánto se ve el halo (0-1; por defecto 1). En el escritorio solo aparece al abrir su menú. */
  halo?: number;
}

/* Nuevas (12-nov): «wow» (asombro: ojos de estrella y destellos), «laugh» (risa: rebota y salen «ja»), «shy»
   (vergüenza: se encoge, mira a un lado, colorado), «proud» (orgullo: saca pecho y brilla), «grumpy» (enfado gracioso:
   se infla y echa humo) y «party» (fiesta: confeti de colores y tres saltos). */
export type MascotReaction = 'celebrate' | 'surprise' | 'question' | 'sad' | 'love' | 'dizzy' | 'excited' | 'laugh' | 'angry' | 'cry' | 'annoyed' | 'fear' | 'bored' | 'curious';

export interface MascotStatus {
  /** Lo que dice en su bocadillo. */
  text: string;
  /** Avance 0 … 1, si se sabe. */
  progress: number | null;
}


type Listener = () => void;

class MascotStore {
  private statuses = new Map<string, MascotStatus & { at: number }>();
  private listeners = new Set<Listener>();
  /** Último pulso del metrónomo (performance.now) y si era el primero del compás. */
  beatAt = 0;
  accent = false;
  /** Tiempo entre pulsos (ms, suavizado) y cuántos van: para bailar al ritmo (0 = no hay ritmo). */
  beatGap = 0;
  beatCount = 0;
  /** Un saludo o una reacción corta (al hacer clic, al acabar algo). */
  flash: { text: string; until: number } | null = null;
  /** Momento del último «¡hecho!» (da un salto). */
  cheerAt = 0;

  /** Lo que está haciendo la app ahora (clave = quién lo dice; null lo quita). */
  status(key: string, text: string | null, progress: number | null = null): void {
    const wasBusy = this.statuses.size > 0;
    const prev = this.statuses.get(key);
    if (text === null) {
      if (!prev) return;
      this.statuses.delete(key);
    } else {
      if (prev && prev.text === text && prev.progress === progress) return;
      this.statuses.set(key, { text, progress, at: prev?.at ?? performance.now() });
    }
    // Empieza a pensar: un gorjeo suave (el final lo celebra quien termina, con cheer).
    if (!wasBusy && this.statuses.size > 0) this.sound('think');
    this.emit();
  }

  /** El aviso más reciente (el que se enseña). */
  current(): MascotStatus | null {
    let best: (MascotStatus & { at: number }) | null = null;
    for (const s of this.statuses.values()) if (!best || s.at > best.at) best = s;
    return best;
  }

  get busy(): boolean {
    return this.statuses.size > 0;
  }

  private focusCount = 0;
  /** Karaoke o piano en marcha: Dyli casi se congela para no quitarles fotogramas. */
  get focused(): boolean {
    return this.focusCount > 0;
  }
  focus(on: boolean): void {
    this.focusCount = Math.max(0, this.focusCount + (on ? 1 : -1));
  }

  beat(accent: boolean): void {
    this.asleep = false;
    const now = performance.now();
    const gap = now - this.beatAt;
    // El tempo sale del tiempo entre pulsos (entre 40 y 220 BPM); un pulso suelto tras un silencio no cuenta.
    if (gap > 270 && gap < 1500) this.beatGap = this.beatGap ? this.beatGap * 0.7 + gap * 0.3 : gap;
    else if (gap >= 1500) this.beatGap = 0;
    this.beatCount++;
    this.beatAt = now;
    this.accent = accent;
  }

  say(text: string, ms = 2600): void {
    this.flash = { text, until: performance.now() + ms };
    this.emit();
    window.setTimeout(() => this.emit(), ms + 20);
  }

  /** Canta (pío de pájaro según el sentimiento; ver sounds.ts). */
  sound(kind: ChirpKind): void {
    const peeps = chirp(kind);
    if (peeps.length) this.talk = { at: performance.now(), peeps };
  }

  /** Los píos que está cantando (para abrir el pico a la vez): inicio (ms) y [desde, duración] en s. */
  talk: { at: number; peeps: [number, number][] } | null = null;

  /** Cuánto abre el pico ahora (0-1): una campana en cada pío. */
  /** Volumen de su voz hablada ahora (0-1): mientras habla, el pico se abre con cada sílaba. */
  speaking = 0;

  beakOpen(now: number): number {
    if (this.speaking > 0.02) return Math.min(1, this.speaking * 1.6);
    const t = this.talk;
    if (!t) return 0;
    const s = (now - t.at) / 1000;
    for (const [from, dur] of t.peeps) if (s >= from && s <= from + dur) return Math.sin(Math.PI * ((s - from) / dur));
    return 0;
  }

  private asleep = false;
  /** Despierta (vuelve a poder arrullarse la próxima vez que se duerma). */
  awake(): void {
    this.asleep = false;
  }
  /** Se quedó dormida: un arrullo, una sola vez hasta que despierte. */
  fellAsleep(): void {
    if (this.asleep) return;
    this.asleep = true;
    this.sound('sleep');
  }

  /** Última reacción expresiva (la dibuja <Mascot />: caras, gestos y efectos alrededor). */
  reaction: { kind: MascotReaction; at: number } | null = null;
  /**
   * Reacciona: celebrar (saltos, ojos de estrella, notas ♪ y destellos), sorpresa («!»), duda («?»), tristeza,
   * cariño (corazones), mareo (ojos «x x» y estrellas) o emoción (ojos grandes y saltito). Con su pío.
   */
  react(kind: MascotReaction, withSound = true): void {
    this.asleep = false;
    this.reaction = { kind, at: performance.now() };
    if (withSound) {
      const s: Partial<Record<MascotReaction, ChirpKind>> = { celebrate: 'tuned', surprise: 'pip', question: 'flat', sad: 'sleep', love: 'happy', dizzy: 'sharp', excited: 'pip', laugh: 'happy', angry: 'sharp', cry: 'sleep', annoyed: 'flat', fear: 'sharp', bored: 'sleep', curious: 'pip' };
      if (s[kind]) this.sound(s[kind]!);
    }
  }

  private pokes: number[] = [];
  /**
   * Le tocas (clic): es un asistente, así que solo atiende (19-nov: «no tiene sentido que con varios clics salgan ojos
   * de corazón»): 1 clic «¿sí?», varios seguidos «¿qué necesitas?» (curiosidad). Sin cariño, risa, mareo ni enfado.
   */
  poke(asleep = false): void {
    const now = performance.now();
    this.pokes = [...this.pokes.filter((t) => now - t < 2500), now];
    const n = this.pokes.length;
    void asleep;
    this.react(n === 1 ? 'surprise' : 'curious');
  }

  cheer(text?: string, kind: ChirpKind = 'happy'): void {
    this.asleep = false;
    this.sound(kind);
    this.cheerAt = performance.now();
    this.reaction = { kind: 'celebrate', at: this.cheerAt };
    if (text) this.say(text);
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }
}

export const mascot = new MascotStore();

// Diagnóstico (solo con localStorage «imelody.debug» = 1): para probar sus estados desde fuera.
try {
  if (localStorage.getItem('imelody.debug') === '1') (window as unknown as { __mascot?: MascotStore }).__mascot = mascot;
} catch {
  /* sin almacenamiento */
}
