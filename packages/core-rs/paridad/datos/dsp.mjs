// Datos del grupo dsp: la descomposición canónica (NFD) de cada carácter que la tiene, tal como la hace el
// motor de JS (lyrics.ts compara palabras con `normalize('NFD')`). Los silábicos coreanos se descomponen en
// Rust con su fórmula (no se vuelcan).
export default () => {
  const nfd = [];
  for (let cp = 0; cp < 0x110000; cp++) {
    if ((cp >= 0xd800 && cp < 0xe000) || (cp >= 0xac00 && cp <= 0xd7a3)) continue;
    const s = String.fromCodePoint(cp);
    const n = s.normalize('NFD');
    if (n !== s) nfd.push([cp, n]);
  }
  return { dsp_nfd: nfd };
};
