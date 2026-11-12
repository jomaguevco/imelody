/** Un piano eléctrico suave para que Dyli toque notas cuando explica algo (acordes, escalas, intervalos). */
let ctx: AudioContext | null = null;

export function playNotes(midis: number[], style: 'chord' | 'arpeggio' | 'sequence'): number {
  ctx ??= new AudioContext();
  const c = ctx;
  void c.resume();
  const t0 = c.currentTime + 0.05;
  const tone = (midi: number, at: number, dur: number, vol = 0.14) => {
    const f = 440 * 2 ** ((midi - 69) / 12);
    const g = c.createGain();
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(vol, at + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0008, at + dur);
    g.connect(c.destination);
    for (const [mult, amp, type] of [[1, 1, 'triangle'], [2, 0.25, 'sine'], [3, 0.08, 'sine']] as [number, number, OscillatorType][]) {
      const o = c.createOscillator();
      o.type = type;
      o.frequency.value = f * mult;
      const og = c.createGain();
      og.gain.value = amp;
      o.connect(og).connect(g);
      o.start(at);
      o.stop(at + dur + 0.05);
    }
  };
  const notes = midis.slice(0, 16);
  if (style === 'chord') {
    notes.forEach((m) => tone(m, t0, 1.8, 0.14 / Math.sqrt(notes.length)));
    return 1.9;
  }
  const step = style === 'arpeggio' ? 0.22 : 0.34;
  notes.forEach((m, i) => tone(m, t0 + i * step, style === 'arpeggio' ? 1.4 : 0.6));
  if (style === 'arpeggio') {
    notes.forEach((m) => tone(m, t0 + notes.length * step + 0.3, 1.8, 0.14 / Math.sqrt(notes.length)));
    return notes.length * step + 2.2;
  }
  return notes.length * step + 0.7;
}
