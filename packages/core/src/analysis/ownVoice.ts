/**
 * ¿Es TU voz o la de un vídeo que suena en el PC? (Dyli). Lógica pura, sin audio del navegador: la app le pasa,
 * trozo a trozo, el volumen del micro y el de lo que suena en el PC («loopback»).
 *
 *  - Nivel (`OwnVoiceGate`, compartido): se aprende cuánto se cuela del PC en el micro (micro − PC, percentil 25) y
 *    tu voz tiene que estar 10 dB por encima. Con la ganancia automática del micro esto solo no basta (medido:
 *    micro − PC variaba de −21 a +18 dB con una voz por los altavoces).
 *  - Ritmo (`OwnVoiceTrack`, uno por micro abierto): lo que se cuela de los altavoces sube y baja a la vez que el
 *    PC; tu voz no. Correlación de los dos volúmenes (dB) en el último segundo, con retrasos de 0 a 3 trozos.
 *    Medido: 30 s de voz real por los altavoces del portátil → 0 trozos tomados por voz suficiente para Whisper.
 */

/** El PC suena si pasa de esto (dBFS RMS). */
export const PC_AUDIBLE_DB = -55;
/** Cuánto por encima de lo que explicaría el PC tiene que estar el micro para ser tu voz (solo por nivel). */
const MARGIN = 10;

export class OwnVoiceGate {
  private diffs: number[] = [];
  /** Las últimas decisiones [micro, PC, acoplamiento, ¿tu voz?], para medir. */
  log: [number, number, number | null, boolean][] = [];

  /** Un trozo de micro (`micDb`, RMS dBFS) con el PC sonando a `pcDb`: ¿es tu voz? (y aprende de paso). */
  judge(micDb: number, pcDb: number): boolean {
    if (pcDb < PC_AUDIBLE_DB) return this.note(micDb, pcDb, null, true);
    const diff = micDb - pcDb;
    this.diffs.push(diff);
    if (this.diffs.length > 900) this.diffs.shift();
    const cpl = this.coupling();
    // Sin historia aún: prudente (tu voz cerca del micro suele estar por encima de lo que suena en el PC).
    if (cpl === null) return this.note(micDb, pcDb, null, diff > 6);
    return this.note(micDb, pcDb, cpl, diff > cpl + MARGIN);
  }

  /** Lo normal que se cuela del PC (micro − PC, dB; percentil 25), o null si aún no se sabe. */
  coupling(): number | null {
    if (this.diffs.length < 25) return null;
    const sorted = this.diffs.slice().sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length * 0.25)]!;
  }

  private note(m: number, p: number, c: number | null, v: boolean): boolean {
    this.log.push([Math.round(m), Math.round(p), c === null ? null : Math.round(c), v]);
    if (this.log.length > 600) this.log.shift();
    return v;
  }
}

/** El aprendizaje compartido (el oído de su nombre escucha siempre: cuando le hablas, ya sabe cuánto se cuela). */
export const ownVoice = new OwnVoiceGate();

/** Por encima de esta correlación, el micro va al ritmo del PC: es el PC. */
const FOLLOWS = 0.55;
/** Por debajo, el micro claramente no sigue al PC. */
const INDEPENDENT = 0.25;

export class OwnVoiceTrack {
  private mic: number[] = [];
  private pc: number[] = [];
  /** Última correlación medida (para medir). */
  corr = 0;

  constructor(private readonly gate: OwnVoiceGate = ownVoice) {}

  judge(micDb: number, pcDb: number): boolean {
    this.mic.push(micDb);
    this.pc.push(pcDb);
    if (this.mic.length > 28) {
      this.mic.shift();
      this.pc.shift();
    }
    const byLevel = this.gate.judge(micDb, pcDb);
    if (pcDb < PC_AUDIBLE_DB) return byLevel;
    this.corr = this.follow();
    // Si el micro va al ritmo del PC, es el PC (aunque el nivel diga otra cosa). Si claramente no lo sigue, basta
    // con que no esté por debajo de lo que se cuela normalmente.
    if (this.corr > FOLLOWS) return false;
    const cpl = this.gate.coupling();
    return byLevel || (this.corr < INDEPENDENT && (cpl === null || micDb - pcDb > cpl));
  }

  /** Correlación máxima entre los volúmenes del micro y del PC en el último segundo (retrasos de 0 a 3 trozos). */
  private follow(): number {
    const n = this.mic.length;
    if (n < 12) return 0;
    let best = 0;
    for (let lag = 0; lag <= 3; lag++) {
      // El micro va detrás del PC: mic[i] con pc[i − lag].
      const k = n - lag;
      let mm = 0;
      let pm = 0;
      for (let i = 0; i < k; i++) {
        mm += this.mic[i + lag]!;
        pm += this.pc[i]!;
      }
      mm /= k;
      pm /= k;
      let sxy = 0;
      let sxx = 0;
      let syy = 0;
      for (let i = 0; i < k; i++) {
        const a = this.mic[i + lag]! - mm;
        const b = this.pc[i]! - pm;
        sxy += a * b;
        sxx += a * a;
        syy += b * b;
      }
      const r = sxx > 1e-6 && syy > 1e-6 ? sxy / Math.sqrt(sxx * syy) : 0;
      if (r > best) best = r;
    }
    return best;
  }
}

/** Volumen RMS de un trozo, en dBFS. */
export const rmsDb = (d: Float32Array): number => {
  let s = 0;
  for (let i = 0; i < d.length; i++) s += d[i]! * d[i]!;
  return 10 * Math.log10(s / Math.max(1, d.length) + 1e-12);
};

/**
 * Lo que Whisper «oye» en el ruido o en los silencios (frases de cierre de vídeos con las que lo entrenaron): no
 * es nadie hablando. Se ignoran.
 */
const HALLUCINATION =
  /^\s*[¡¿]?\s*(gracias( por (ver|mirar|su atenci[oó]n))?|muchas gracias|thank you( for watching)?|thanks( for watching)?|bye|subt[ií]tulos.*amara\.org.*|subt[ií]tulos (realizados|hechos) por.*|suscr[ií]bete.*|amara\.org|\.+|…|m+|e?h+m+|music|m[uú]sica)\s*[.!?…]*\s*$/i;
export const isHallucination = (text: string): boolean => !text.trim() || HALLUCINATION.test(text.trim());

/**
 * «Para», «basta», «cállate», «ya», «gracias», «cancela», «olvídalo»…: cortan la conversación al momento, sin
 * preguntarle a Claude (como con Siri). Solo frases cortas (hasta 4 palabras), para no cortar «para qué sirve…».
 */
const STOP =
  /^\s*[¡¿]?\s*((ok(ey)?|vale|bueno|no),?\s*)?(para|p[aá]rale|basta|ya basta|c[aá]llate|silencio|stop|cancela(r)?|olv[ií]dalo|d[eé]jalo|ya( est[aá])?|listo|nada|no,? gracias|gracias|eso es todo|ya no|det[eé]nte|shh+|adi[oó]s|chao|chau)(,?\s*(dyli|dili|daily))?\s*[.!?…]*\s*$/i;
export const isStopPhrase = (text: string): boolean => text.trim().split(/\s+/).length <= 4 && STOP.test(text);
