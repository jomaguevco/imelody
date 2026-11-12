/**
 * «Detector de doble habla»: ¿lo que entra por el micro es una voz, o es la canción que se cuela?
 *
 * La app sabe exactamente qué está sonando (la referencia) y mide su altura igual que la del micro.
 * La canción colada se reconoce porque el micro oye LA MISMA NOTA que suena en la canción y a un nivel
 * «pegado» al de la canción (la diferencia micro − canción, en dB, se queda en un valor fijo: el
 * acoplamiento de los altavoces al micro). Ese acoplamiento se aprende SOLO de los momentos en que
 * coinciden las notas (no de tu voz cantando otra cosa), con un percentil bajo para que tu voz,
 * más fuerte, no lo arrastre.
 *  - Nota distinta de la de la canción: es tu voz (si pasa el resto de filtros de ruido).
 *  - La misma nota: es tu voz solo si suena claramente más fuerte que lo que se cuela (`margin`).
 *
 * Medido en la app (micro falso con la canción colándose y nadie cantando): la bola «oía voz» el 63 %
 * del tiempo. Una primera versión solo por nivel falló al revés: con una voz continua aprendía la voz
 * como si fuera la canción y la bloqueaba.
 */
export class BleedGate {
  private readonly hist: number[] = [];
  private coupling: number | null = null;
  private n = 0;

  constructor(
    /** Cuánto por encima de lo colado tiene que estar una voz en la misma nota (dB). */
    private readonly margin = 10,
    /** Cuántas coincidencias se recuerdan. */
    private readonly maxLen = 400,
    /** Por debajo de esto la canción no suena (dBFS): no hay nada que se cuele. */
    private readonly quietRef = -50,
  ) {}

  /**
   * `levelDb` y `micMidi`: nivel y altura del micro; `refDb` y `refMidi`: los de la canción en ese
   * momento (null si no hay altura clara). ¿Es una voz de verdad?
   */
  pass(levelDb: number, refDb: number, micMidi: number | null = null, refMidi: number | null = null): boolean {
    if (!(refDb > this.quietRef)) return true;
    if (micMidi === null) return true;
    const sameNote = refMidi !== null && Math.abs((((micMidi - refMidi) % 12) + 18) % 12 - 6) < 0.6;
    if (!sameNote) return true;
    const diff = levelDb - refDb;
    const isVoice = this.coupling !== null && diff > this.coupling + this.margin;
    // Solo se aprende de lo que parece colado: si ya se sabe que esto es tu voz (bastante más fuerte que
    // lo colado), no cuenta para el acoplamiento (si contara, tu voz lo iría subiendo y acabaría
    // bloqueándose a sí misma).
    if (!isVoice) {
      this.hist.push(diff);
      if (this.hist.length > this.maxLen) this.hist.shift();
    }
    if (this.hist.length >= 15 && (this.coupling === null || ++this.n % 5 === 0)) {
      const s = this.hist.slice().sort((a, b) => a - b);
      this.coupling = s[Math.floor(s.length * 0.2)]!;
    }
    // Mientras aprende, una coincidencia exacta con la canción se trata como colada.
    if (this.coupling === null) return false;
    return isVoice || diff > this.coupling + this.margin;
  }

  /** El acoplamiento aprendido (dB), o null si aún no hay suficientes coincidencias. */
  get learned(): number | null {
    return this.coupling;
  }

  reset(): void {
    this.hist.length = 0;
    this.coupling = null;
    this.n = 0;
  }
}
