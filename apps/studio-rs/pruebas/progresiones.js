// «Progresiones»: pestañas, filtros, «Cómo tocarla» con cada instrumento, crear (grados y teclado MIDI simulado con
// el teclado en pantalla del gestor compartido), lo que llega de otras pestañas y «Practicar» → Explorar.
// Funciona igual con la versión React (isla) y la de Rust: sirve para compararlas.
const { tab, seccion, elegir, esperar, errores } = ayuda;
const o = {};
// Una progresión mandada por otra pestaña (pendiente: se abre sola en «Las mías»).
localStorage.setItem('imelody.progressions.shared', JSON.stringify({ title: 'De una partitura', pending: true, chords: [
  { root: { letter: 'C', accidental: 0 }, type: 'major', notes: [{ letter: 'C', accidental: 0 }, { letter: 'E', accidental: 0 }, { letter: 'G', accidental: 0 }] },
  { root: { letter: 'A', accidental: 0 }, type: 'minor', notes: [{ letter: 'A', accidental: 0 }, { letter: 'C', accidental: 0 }, { letter: 'E', accidental: 0 }] },
] }));
localStorage.removeItem('imelody.progressions.midi');
localStorage.removeItem('imelody.progressions.instrument');
await tab('Progresiones');
const s = () => document.querySelector('.workspace-main .prog-panel');
const txt = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const btn = (raiz, texto) => [...raiz.querySelectorAll('button')].find((b) => b.textContent.trim() === texto);
o.cabecera = txt(s().querySelector('.prog-top'));
o.pista = txt(s().querySelector('.prog-stylehint'));
o.pestanas = [...s().querySelectorAll('.prog-tabs button')].map((b) => b.textContent + (b.className ? '*' : ''));
o.compartida = { titulo: txt(s().querySelector('.prog-howto h3')), acordes: [...s().querySelectorAll('.prog-shape strong')].map((x) => x.textContent), pendiente: JSON.parse(localStorage.getItem('imelody.progressions.shared')).pending };
o.mias = [...s().querySelectorAll('.prog-row strong')].map((x) => x.textContent);

// Para practicar.
btn(s(), 'Para practicar').click();
await esperar(300);
const filas = () => [...s().querySelectorAll('.prog-row')];
o.practicar = filas().slice(0, 4).map((f) => txt(f.querySelector('.prog-body')).slice(0, 160));
o.n_practicar = filas().length;
o.canciones = txt(filas()[0].querySelector('.prog-songs')).slice(0, 200);
o.canciones_titulos = [...filas()[0].querySelectorAll('.prog-song')].slice(0, 3).map((b) => b.title);
// ▶ / ■
filas()[0].querySelector('.prog-play').click();
await esperar(200);
o.sonando = [filas()[0].className, filas()[0].querySelector('.prog-play').textContent];
filas()[0].querySelector('.prog-play').click();
await esperar(200);
o.parado = filas()[0].className;

// Cómo tocarla en cada instrumento.
btn(filas()[0], 'Cómo tocarla').click();
await esperar(400);
const tocar = s().querySelector('select');
o.diagramas = {};
for (const k of ['guitar', 'ukelele', 'bass', 'charango', 'violin', 'piano']) {
  await elegir(tocar, k);
  const h = s().querySelector('.prog-howto');
  o.diagramas[k] = {
    en: txt(h.querySelector('.row span.muted')),
    consejo: txt(h.querySelector('p.muted')).slice(0, 30),
    formas: [...h.querySelectorAll('.prog-shape')].map((p) => [txt(p.querySelector('strong')), p.querySelector('.chord-diagram') ? 'diagrama:' + txt(p.querySelector('.chord-diagram > div')) : p.querySelector('.inst-board') ? 'diapason:' + p.querySelectorAll('.fret-dot').length : p.querySelector('.piano-chord') ? 'piano:' + p.querySelector('.piano-chord').getAttribute('aria-label') + ':' + p.querySelectorAll('.piano-key.root,.piano-key.on').length : '?']),
    svg: h.querySelector('.prog-shape svg')?.outerHTML.length,
  };
}
o.instrumento_guardado = localStorage.getItem('imelody.progressions.instrument');
await elegir(tocar, 'guitar');
o.primer_svg = s().querySelector('.prog-shape svg').outerHTML.slice(0, 400);

// Todas: filtros.
btn(s(), 'Para practicar').click();
await esperar(200);
[...s().querySelectorAll('.prog-tabs button')].find((b) => b.textContent.startsWith('Todas')).click();
await esperar(400);
o.todas = txt([...s().querySelectorAll('.prog-tabs button')].find((b) => b.textContent.startsWith('Todas')));
o.grupos = [...s().querySelectorAll('.prog-group')].map((h) => h.textContent);
const filtros = s().querySelectorAll('.prog-filters select');
o.estilos = [...filtros[0].options].map((x) => x.value).join(',');
await elegir(filtros[1], 'sad');
o.tristes = { todas: txt([...s().querySelectorAll('.prog-tabs button')].find((b) => b.textContent.startsWith('Todas'))), grupos: [...s().querySelectorAll('.prog-group')].map((h) => h.textContent), primera: txt(s().querySelector('.prog-row .prog-body')).slice(0, 120), tip: s().querySelector('.prog-row strong').title };
await elegir(filtros[0], filtros[0].options[filtros[0].options.length - 1].value);
o.vacio = txt(s().querySelector('p.muted:last-child'));
await elegir(s().querySelectorAll('.prog-filters select')[1], 'all');
o.genero = { grupos: [...s().querySelectorAll('.prog-group')].map((h) => h.textContent), filas: s().querySelectorAll('.prog-row').length };

// Cambiar de tonalidad: las de practicar se rehacen en la nueva.
await elegir(document.querySelector('select[aria-label=Tónica]'), 'A');
await elegir(document.querySelector('select[aria-label=Modo]'), 'minor');
btn(s(), 'Para practicar').click();
await esperar(300);
o.la_menor = filas().slice(0, 3).map((f) => txt(f.querySelector('.prog-body')).slice(0, 100));
await elegir(document.querySelector('select[aria-label=Tónica]'), 'C');
await elegir(document.querySelector('select[aria-label=Modo]'), 'major');

// Crear con grados.
btn(s(), 'Crear').click();
await esperar(400);
const input = s().querySelector('input[type=text]');
// Con el setter nativo: así también lo ve el input controlado de React.
Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'ii7 V7 Imaj7');
input.dispatchEvent(new Event('input', { bubbles: true }));
await esperar(200);
o.grados = txt(s().querySelector('p.romans'));
btn(s(), 'Cómo tocarla').click();
await esperar(300);
o.grados_como = [txt(s().querySelector('.prog-howto h3')), [...s().querySelectorAll('.prog-shape strong')].map((x) => x.textContent)];

// Teclado MIDI: se abre y se tocan acordes con el teclado en pantalla del gestor compartido.
o.midi_cerrado = txt([...s().querySelectorAll('strong')].find((x) => x.textContent === 'Desde el teclado MIDI')?.parentElement);
btn(s(), 'Abrir').click();
await esperar(300);
// (En la app React entera no hay puente: allí se salta esta parte.)
const t = window.imelodyIslands?.midiTeclado?.({});
if (t) {
await esperar(300);
const acorde = async (notas) => {
  for (const n of notas) t.pulsar(n);
  await esperar(150);
  o.midi_vivo = (o.midi_vivo ?? []).concat(txt(s().querySelector('.midi-live')));
  for (const n of notas) t.soltar(n);
  await esperar(150);
};
await acorde([60, 64, 67]);
await acorde([57, 60, 64]);
await acorde([64, 67, 72]);
o.midi_acordes = [...s().querySelectorAll('.midi-prog-chord')].map((x) => txt(x));
o.midi_guardado = JSON.parse(localStorage.getItem('imelody.progressions.midi') ?? '[]').length;
s().querySelector('.midi-prog-chord button').click();
await esperar(200);
btn(s(), 'Pad o pedal').click();
await esperar(200);
t.pulsar(62); t.pulsar(65); t.pulsar(69);
await esperar(200);
o.manual = txt(s().querySelector('.midi-live'));
btn(s().querySelector('.midi-live'), 'Añadir Dm').click();
t.soltar(62); t.soltar(65); t.soltar(69);
await esperar(200);
o.midi_acordes2 = [...s().querySelectorAll('.midi-prog-chord')].map((x) => txt(x));
o.estado_midi = txt(s().querySelector('.midi-status'));
o.pads = txt(s().querySelector('.midi-pads')).slice(0, 80);
btn(s(), 'Pad o pedal').parentElement.querySelector('button').click(); // vuelve a «Soltar»
btn(s(), 'Vaciar').click();
await esperar(200);
o.vaciado = txt(s().querySelector('.midi-prog'));
t.cerrar();
}

// Practicar → Explorar.
btn(s(), 'Para practicar').click();
await esperar(300);
btn(filas()[0], 'Practicar').click();
await esperar(1500);
o.explorar = document.querySelector('.tab.active')?.textContent.trim();
return o;
