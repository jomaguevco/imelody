// Afinador: pinta sin micro (y avisa si no lo hay), cambia de afinación (localStorage) y, con una señal sintética
// metida por el puente (afinador.streamPrueba), detecta la nota en Rust.
const { tab, seccion, elegir, esperar } = ayuda;
// El afinador sale en el menú con guitarra.
document.querySelector('.inst-pick-row button[title=Guitarra]').click();
await esperar(500);
await tab('Afinador');
const s = () => seccion();
const leer = () => ({
  letra: s().querySelector('.tuner-letter').textContent,
  octava: s().querySelector('.tuner-octave')?.textContent ?? null,
  sub: s().querySelector('.tuner-sub').textContent,
  consejo: s().querySelector('.tuner-advice').textContent,
  display: s().querySelector('.tuner-display').className,
  escala: s().querySelector('.tuner-scale').getAttribute('aria-label'),
  aguja: !!s().querySelector('.tuner-needle'),
  cuerdaActual: [...s().querySelectorAll('.tuner-string')].findIndex((b) => /current|ok/.test(b.className)),
  boton: s().querySelector('.toolbar .btn').textContent,
  aviso: s().querySelector('.listen-warning')?.textContent ?? null,
});
const o = { inicial: leer() };
o.titulo = s().querySelector('h2').textContent;
o.afinaciones = s().querySelectorAll('.toolbar select')[0].options.length;
o.cuerdas = [...s().querySelectorAll('.tuner-string')].map((b) => b.innerText.replace(/\s+/g, ' '));
o.dyli = !!s().querySelector('.tuner-mascot canvas, .tuner-mascot svg, .tuner-mascot *');

// Otra afinación: se guarda con la misma clave.
const sel = s().querySelectorAll('.toolbar select')[0];
const otra = [...sel.options].find((x) => x.value === 'bass')?.value ?? sel.options[1].value;
await elegir(sel, otra);
o.guardada = localStorage.getItem('imelody.tuner.tuning');
o.cuerdasBajo = [...s().querySelectorAll('.tuner-string strong')].map((b) => b.textContent);
await elegir(s().querySelectorAll('.toolbar select')[0], 'guitar');

// Sin micro (headless): el botón muestra el aviso.
s().querySelector('.toolbar .btn').click();
await esperar(2500);
o.sinMicro = leer();

// Señal sintética: La2 (110 Hz, 5.ª cuerda) algo baja (108 Hz).
const tono = async (hz, ms) => {
  const ctx = new AudioContext();
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  g.gain.value = 0.3;
  osc.type = 'sawtooth';
  osc.frequency.value = hz;
  const dest = ctx.createMediaStreamDestination();
  osc.connect(g).connect(dest);
  osc.start();
  window.imelodyIslands.afinador.streamPrueba = dest.stream;
  if (s().querySelector('.toolbar .btn').textContent.includes('Parar')) s().querySelector('.toolbar .btn').click();
  await esperar(200);
  s().querySelector('.toolbar .btn').click();
  await esperar(ms);
  const r = leer();
  return { r, ctx, osc };
};
const a = await tono(108, 2500);
o.la108 = a.r;
a.osc.frequency.value = 110;
await esperar(2500);
o.la110 = leer();
a.osc.frequency.value = 196;
await esperar(2500);
o.sol196 = leer();
s().querySelector('.toolbar .btn').click();
await esperar(300);
o.parado = leer().boton;
a.ctx.close();
// Salir de la sección suelta la entrada.
s().querySelector('.toolbar .btn').click();
await esperar(800);
await tab('Escalas');
await tab('Afinador');
o.alVolver = leer().boton;
window.imelodyIslands.afinador.streamPrueba = null;
document.querySelector('.inst-pick-row button[title=Piano]').click();
return o;
