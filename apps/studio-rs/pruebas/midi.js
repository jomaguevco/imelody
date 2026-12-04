// «Teclado MIDI» en Rust frente a la versión React (index.html en un iframe del mismo origen): mismo HTML, grabación
// con el teclado en pantalla (eventos de puntero sintéticos en los dos a la vez), ajustes guardados e importar un .mid.
// Corre dentro de la app real: guarda todo localStorage al empezar y lo deja igual al acabar; no exporta nada (las
// descargas abrirían diálogos) y apaga el sonido del teclado mientras prueba.
const { tab, seccion, esperar, errores } = ayuda;
const o = {};
const foto = { ...localStorage };
const restaurar = () => {
  for (const k of Object.keys(localStorage)) if (!(k in foto)) localStorage.removeItem(k);
  for (const [k, v] of Object.entries(foto)) if (localStorage.getItem(k) !== v) localStorage.setItem(k, v);
};
const kb = await window.imelodyIslands.midiKeyboard();
const sonido0 = kb.getState().sound;
let instrumento0 = null;
let ifr = null;
let tempo0 = null;
const ponerTempo = async (inp, valor, win) => {
  Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value').set.call(inp, valor);
  inp.dispatchEvent(new win.Event('input', { bubbles: true }));
  inp.dispatchEvent(new win.Event('change', { bubbles: true }));
  await esperar(200);
};
try {
  // La pestaña solo existe si tocas el piano.
  if (![...document.querySelectorAll('.tab')].some((b) => b.textContent.includes('Teclado MIDI'))) {
    instrumento0 = document.querySelector('.inst-pick button[aria-checked=true]');
    document.querySelector('.inst-pick button[title=Piano]').click();
    await esperar(600);
  }
  await tab('Teclado MIDI');
  const rs = seccion();
  o.titulo = rs.querySelector('h2')?.textContent;

  // Sonido al tocar: se apaga (y así el iframe, que lee la misma clave, tampoco suena).
  const sonidoR = rs.querySelector('label[title^="Si lo desactivas"] input');
  if (sonidoR.checked) sonidoR.click();
  await esperar(200);
  o.sonido = [kb.getState().sound, localStorage.getItem('imelody.midi.sound')];
  // Sin metrónomo (no hay que esperar la cuenta atrás) y rejilla 1/8.
  const metroR = rs.querySelector('label[title^="Clic de metrónomo"] input');
  if (metroR.checked) metroR.click();
  [...rs.querySelectorAll('.seg button')].find((b) => b.textContent === '1/8').click();
  await esperar(200);
  o.ajustes = localStorage.getItem('imelody.midi.record');

  // React en un iframe.
  ifr = document.createElement('iframe');
  ifr.style.cssText = 'width:1400px;height:1000px;position:absolute;left:-3000px';
  ifr.src = '/index.html';
  document.body.appendChild(ifr);
  let rd;
  for (let i = 0; i < 120 && !rd; i++) {
    await esperar(250);
    rd = ifr.contentDocument;
    if (!rd || !rd.querySelector('.tab')) rd = null;
  }
  [...rd.querySelectorAll('.tab')].find((b) => b.textContent.includes('Teclado MIDI')).click();
  await esperar(1200);
  const rp = () => [...rd.querySelectorAll('.panel')].find((p) => p.querySelector('h2')?.textContent === 'Teclado y grabación MIDI');
  o.react_titulo = rp()?.querySelector('h2').textContent;
  // El mismo tempo en las dos barras (110, el de arranque).
  const tempoRs = document.querySelector('input.tb-tempo');
  tempo0 = tempoRs.value;
  await ponerTempo(tempoRs, '110', window);
  await ponerTempo(rd.querySelector('input.tb-tempo'), '110', ifr.contentWindow);

  // DOM canónico (ver melodias.js): sin value/checked/selected, estilos sin «;» final, texto sin espacios.
  const canon = (n) => n.nodeType === 3 ? n.textContent.replace(/\s+/g, '') : n.nodeType !== 1 ? '' : '<' + n.tagName + [...n.attributes].filter((a) => !['value', 'checked', 'selected'].includes(a.name) || n.tagName === 'OPTION' && a.name === 'value').map((a) => a.name + '=' + (a.name === 'style' ? a.value.replace(/;\s*$/, '') : a.value).trim()).sort().join(' ') + '>' + [...n.childNodes].map(canon).join('') + '</>';
  const dif = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return i >= a.length && a.length === b.length ? null : [a.slice(Math.max(0, i - 80), i + 120), b.slice(Math.max(0, i - 80), i + 120)]; };
  const svg = (p) => (p.querySelector('.notation svg')?.innerHTML ?? '').replace(/vf-auto\d+/g, 'vf');
  const comparar = (nombre) => {
    const a = canon(rs), b = canon(rp());
    return { caso: nombre, igual: a === b, dif: dif(a, b) };
  };
  const casos = [];
  casos.push(comparar('inicial'));
  o.ajustes_react = [...rp().querySelectorAll('.seg button')].map((b) => b.textContent + (b.className ? '*' : '')).join(' ');

  // Grabar en los dos a la vez con el teclado en pantalla (pointerenter/leave con el botón pulsado).
  const grabar = (p) => [...p.querySelectorAll('button')].find((b) => b.textContent.includes('Grabar') || b.textContent.includes('Detener'));
  grabar(rs).click();
  grabar(rp()).click();
  await esperar(300);
  const tecla = (p, i) => p.querySelectorAll('.kbd button')[i];
  // React saca onPointerEnter/Leave de pointerover/out; Leptos escucha pointerenter/leave: se mandan los dos.
  const puntero = (el, tipo, win) => {
    const [burbuja, directo] = tipo === 'pointerenter' ? ['pointerover', 'pointerenter'] : ['pointerout', 'pointerleave'];
    el.dispatchEvent(new win.PointerEvent(burbuja, { bubbles: true, buttons: 1, pointerId: 1 }));
    el.dispatchEvent(new win.PointerEvent(directo, { bubbles: false, buttons: 1, pointerId: 1 }));
  };
  for (const i of [0, 2, 4, 5, 7]) {
    puntero(tecla(rs, i), 'pointerenter', window);
    puntero(tecla(rp(), i), 'pointerenter', ifr.contentWindow);
    await esperar(120);
    if (i === 4) {
      o.sonando = rs.querySelectorAll('p.muted')[0]?.textContent;
      o.sonando_react = rp().querySelectorAll('p.muted')[0]?.textContent;
      o.held = tecla(rs, i).className;
      o.held_react = tecla(rp(), i).className;
    }
    await esperar(180);
    puntero(tecla(rs, i), 'pointerleave', window);
    puntero(tecla(rp(), i), 'pointerleave', ifr.contentWindow);
    await esperar(40);
  }
  o.grabando = rs.querySelector('.row[style*="gap: 10px"] > span.muted:last-child')?.textContent;
  casos.push(comparar('grabando'));
  grabar(rs).click();
  grabar(rp()).click();
  await esperar(600);
  const estado = (p) => [...p.querySelectorAll('.row span.muted')].at(-1)?.textContent;
  o.grabada = [estado(rs), estado(rp())];
  o.svg_igual = svg(rs) === svg(rp()) && svg(rs).length > 0;
  casos.push(comparar('grabada'));

  // Importar un .mid (hecho con melodyToMidi) en los dos.
  const ex = await window.imelodyIslands.melodyExport();
  const P = (letter, octave) => ({ letter, accidental: 0, octave });
  const mel = { notes: [[P('E', 4), 0, 1], [P('G', 4), 1, 0.5], [P('A', 4), 1.5, 0.5], [P('C', 5), 2, 2]].map(([pitch, start, duration]) => ({ pitch, start, duration })), beatsPerBar: 4, bars: 1, seed: 0 };
  const bytes = ex.melodyToMidi(mel, 96);
  const importar = async (p, win) => {
    const dt = new win.DataTransfer();
    dt.items.add(new win.File([bytes], 'prueba.mid', { type: 'audio/midi' }));
    const inp = p.querySelector('input[type=file]');
    inp.files = dt.files;
    inp.dispatchEvent(new win.Event('change', { bubbles: true }));
  };
  await importar(rs, window);
  await importar(rp(), ifr.contentWindow);
  await esperar(800);
  o.importado = [estado(rs), estado(rp())];
  o.svg_importado_igual = svg(rs) === svg(rp()) && svg(rs).length > 0;
  casos.push(comparar('importado'));

  // Limpiar.
  for (const p of [rs, rp()]) [...p.querySelectorAll('button')].find((b) => b.textContent === 'Limpiar').click();
  await esperar(300);
  o.limpio = [estado(rs), !rs.querySelector('.notation')];
  casos.push(comparar('limpio'));
  o.casos = casos;
  o.solo_con_hardware = 'Conectar/desconectar un teclado real, pads, pedal, encoders/faders y pitch bend (tarjeta «Controles del teclado»).';
  o.ok = casos.every((c) => c.igual) && o.svg_igual && o.svg_importado_igual && o.grabada[0] === o.grabada[1] && o.grabada[0] === '5 notas grabadas'
    && o.importado[0] === 'importado de prueba.mid · 4 notas · 96 BPM detectado' && o.ajustes === '{"metronome":false,"grid":0.5}'
    && o.sonido[0] === false && o.limpio[0] === 'Sin grabación' && o.limpio[1] && errores.length === 0;
} finally {
  ifr?.remove();
  kb.setSound(sonido0);
  if (tempo0 !== null) await ponerTempo(document.querySelector('input.tb-tempo'), tempo0, window);
  if (instrumento0) {
    await tab('Obras');
    instrumento0.click();
    await esperar(400);
  }
  restaurar();
}
return o;
