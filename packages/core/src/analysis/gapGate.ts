/**
 * ¿Voz o canción colada? Aprendiendo de los HUECOS de la canción.
 *
 * El karaoke sabe cuándo toca cantar (las notas de la voz). En la entrada y entre frases no se canta:
 * lo que entra entonces por el micro es la canción que se cuela, y su nivel va pegado al de la canción
 * (la diferencia micro − canción, en dB, es el acoplamiento altavoces → micro). Se aprende ahí (con un
 * percentil bajo: si alguien tararea o habla en un hueco no lo descoloca) y luego, en cualquier momento, solo cuenta
 * como voz lo que pasa claramente por encima (`margin`). Tu voz al lado del micro suena mucho más
 * fuerte que la música que llega desde los altavoces.
 *
 * Medido en la app con la canción colándose y nadie cantando: antes la bola «oía voz» el 63 % del tiempo.
 */
export class GapGate {
  private readonly hist: number[] = [];
  private coupling: number | null = null;
  private n = 0;

  constructor(
    private readonly margin = 8,
    private readonly maxLen = 500,
    private readonly quietRef = -50,
    /** Qué percentil de los huecos es «lo colado»: 0,5 para tu micro; más bajo si en los huecos se habla. */
    private readonly percentile = 0.5,
  ) {}

  /**
   * `levelDb`: nivel del micro; `refDb`: el de la canción ahora; `inGap`: ahora no toca cantar.
   * ¿Es voz de verdad?
   */
  pass(levelDb: number, refDb: number, inGap: boolean): boolean {
    if (!(refDb > this.quietRef)) return true;
    const diff = levelDb - refDb;
    if (inGap) {
      this.hist.push(diff);
      if (this.hist.length > this.maxLen) this.hist.shift();
      if (this.hist.length >= 20 && (this.coupling === null || ++this.n % 5 === 0)) {
        const s = this.hist.slice().sort((a, b) => a - b);
        // Lo bajo es lo colado; si alguien habla o tararea en los huecos (en Discord es normal charlar
        // entre frases), eso queda arriba y, con un percentil bajo, no mueve el acoplamiento.
        this.coupling = s[Math.floor(s.length * this.percentile)]!;
      }
    }
    if (this.coupling === null) return true;
    return diff > this.coupling + this.margin;
  }

  get learned(): number | null {
    return this.coupling;
  }

  reset(): void {
    this.hist.length = 0;
    this.coupling = null;
    this.n = 0;
  }
}
