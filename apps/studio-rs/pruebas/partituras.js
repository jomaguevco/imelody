// En la app de escritorio (biblioteca real): «Partituras» en Rust contra la de React (index.html en un iframe oculto).
// Solo lee: no añade, importa, reintenta, quita ni abre originales; no pulsa ▶ ni «Empezar a practicar» (micrófono,
// MIDI); no manda nada a Tablaturas ni a Progresiones. Guarda y deja como estaban las claves de localStorage que
// pueden cambiar (instrumento que tocas y lo que escribe con él, etiquetas de partituras).
const { tab, esperar, elegir } = ayuda;
const CLAVES = [
  'imelody.myInstrument', 'imelody.listen.instrument', 'imelody.explore.instrument', 'imelody.progressions.instrument',
  'imelody.tuner.tuning', 'imelody.tabs.tuning', 'imelody.scoreTags.v1', 'imelody.midi.sound',
];
const guardadas = Object.fromEntries(CLAVES.map((k) => [k, localStorage.getItem(k)]));
const restaurar = () => {
  for (const [k, v] of Object.entries(guardadas)) {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  }
};
const o = { iguales: {}, diferencias: {} };
const texto = (el) => (el ? el.innerText.replace(/\s+/g, ' ').trim() : 'SIN PANEL');
// DOM canónico: etiqueta, atributos ordenados (sin value/checked/selected, que React refleja como atributo y Leptos
// como propiedad; el estilo, como lo normaliza el navegador: React lo pone por CSSOM y Leptos como atributo), texto
// sin espacios; sin comentarios.
const canon = (n) =>
  !n ? 'NADA' : n.nodeType === 3 ? n.textContent.replace(/\s+/g, '') : n.nodeType !== 1 ? '' :
    '<' + n.tagName.toLowerCase() + [...n.attributes]
      .filter((a) => !['value', 'checked', 'selected'].includes(a.name) || (n.tagName === 'OPTION' && a.name === 'value'))
      .filter((a) => !(a.name === 'style' && a.value.trim() === ''))
      .map((a) => ' ' + a.name + '=' + (a.name === 'style' ? (n.style?.cssText ?? a.value).replace(/;\s*$/, '') : a.value).trim())
      .sort().join('') + '>' + [...n.childNodes].map(canon).join('') + '</>';
const dif = (a, b) => {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return i >= a.length && a.length === b.length ? null : [a.slice(Math.max(0, i - 80), i + 160), b.slice(Math.max(0, i - 80), i + 160)];
};
const comparar = (nombre, a, b) => {
  o.iguales[nombre] = a === b;
  if (a !== b) o.diferencias[nombre] = dif(a, b);
};

// --- Rust ---
const instOriginal = document.querySelector('.inst-pick-row button[aria-checked="true"]')?.title;
await tab('Partituras');
await esperar(1500);
const rsDoc = document;
const panelRs = () => [...rsDoc.querySelectorAll('.panel.sheet-panel')].find((p) => p.offsetParent);

// --- React en un iframe oculto ---
const fr = document.createElement('iframe');
fr.style.cssText = 'position:fixed;left:-5000px;top:0;width:1400px;height:1000px';
fr.src = 'index.html';
document.body.appendChild(fr);
for (let i = 0; i < 120 && !fr.contentDocument?.querySelector('nav.tabs'); i++) await esperar(250);
await esperar(2500);
const w = fr.contentWindow;
const rd = () => fr.contentDocument;
const tabR = async (t) => {
  [...rd().querySelectorAll('.tab')].find((b) => b.textContent.includes(t))?.click();
  await esperar(800);
};
const panelR = () => [...rd().querySelectorAll('.panel.sheet-panel')].find((p) => p.offsetParent);
const faltan = [];
const elegirR = async (sel, valor) => {
  if (!sel) return void faltan.push(`React sin selector para «${valor}»`);
  const setter = Object.getOwnPropertyDescriptor(w.HTMLSelectElement.prototype, 'value').set;
  setter.call(sel, valor);
  sel.dispatchEvent(new w.Event('change', { bubbles: true }));
  await esperar(500);
};
const escribirR = async (inp, valor) => {
  const setter = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set;
  setter.call(inp, valor);
  inp.dispatchEvent(new w.Event('input', { bubbles: true }));
  await esperar(400);
};
const escribir = async (inp, valor) => {
  inp.value = valor;
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  await esperar(400);
};
await tabR('Partituras');
await esperar(1500);

try {
  // Biblioteca: «Para tu instrumento» y «Todas», con la biblioteca real.
  for (const inst of ['Piano', 'Guitarra', 'Violín']) {
    document.querySelector(`.inst-pick-row button[title="${inst}"]`)?.click();
    rd().querySelector(`.inst-pick-row button[title="${inst}"]`)?.click();
    await esperar(800);
    await tab('Partituras');
    await tabR('Partituras');
    await esperar(1500);
    comparar(`biblioteca ${inst}`, texto(panelRs()), texto(panelR()));
    comparar(`biblioteca html ${inst}`, canon(panelRs()?.querySelector('.lib-filters')), canon(panelR()?.querySelector('.lib-filters')));
  }
  document.querySelector(`.inst-pick-row button[title="${instOriginal}"]`)?.click();
  rd().querySelector(`.inst-pick-row button[title="${instOriginal}"]`)?.click();
  await esperar(800);
  await tab('Partituras');
  await tabR('Partituras');
  await esperar(1000);
  panelRs()?.querySelectorAll('.lib-filters .seg button')[1]?.click();
  panelR()?.querySelectorAll('.lib-filters .seg button')[1]?.click();
  await esperar(800);
  comparar('biblioteca todas', texto(panelRs()), texto(panelR()));
  comparar('tarjetas html', canon(panelRs()?.querySelector('.lib-grid')), canon(panelR()?.querySelector('.lib-grid')));
  o.tarjetas = panelRs()?.querySelectorAll('.lib-card').length ?? 0;

  // Buscador: las tres primeras letras de la primera obra.
  const primera = panelRs()?.querySelector('.lib-card strong')?.textContent ?? '';
  const busca = primera.slice(0, 3);
  await escribir(panelRs().querySelector('.lib-filters input'), busca);
  await escribirR(panelR().querySelector('.lib-filters input'), busca);
  comparar(`buscar «${busca}»`, texto(panelRs()?.querySelector('.lib-grid')), texto(panelR()?.querySelector('.lib-grid')));
  await escribir(panelRs().querySelector('.lib-filters input'), 'zzzz-ninguna');
  await escribirR(panelR().querySelector('.lib-filters input'), 'zzzz-ninguna');
  comparar('buscar sin resultados', texto(panelRs()?.querySelector('.lib-grid')), texto(panelR()?.querySelector('.lib-grid')));
  await escribir(panelRs().querySelector('.lib-filters input'), '');
  await escribirR(panelR().querySelector('.lib-filters input'), '');

  // Abrir hasta dos obras listas (las mismas en las dos versiones) y recorrer sus vistas.
  const listas = [...panelRs().querySelectorAll('.lib-card-main:not([disabled])')].map((b) => b.querySelector('strong')?.textContent);
  o.obras = [];
  for (const nombre of listas.slice(0, 2)) {
    const abrir = (doc) => [...doc.querySelectorAll('.lib-card-main:not([disabled])')].find((b) => b.querySelector('strong')?.textContent === nombre)?.click();
    abrir(panelRs());
    abrir(panelR());
    // Leer y desglosar (y dibujar la partitura) lleva un rato.
    for (let i = 0; i < 60 && !(panelRs()?.querySelector('.work-chips') || panelRs()?.querySelector('.notice-warn')); i++) await esperar(250);
    for (let i = 0; i < 60 && !(panelR()?.querySelector('.work-chips') || panelR()?.querySelector('.notice-warn')); i++) await esperar(250);
    await esperar(1500);
    const obra = { nombre };
    comparar(`${nombre}: cabecera`, canon(panelRs()?.querySelector('.work-head')), canon(panelR()?.querySelector('.work-head')));
    comparar(`${nombre}: error`, texto(panelRs()?.querySelector(':scope > .notice-warn')), texto(panelR()?.querySelector(':scope > .notice-warn')));
    const vistas = [...(panelRs()?.querySelectorAll('.work-head .seg[role="tablist"] button') ?? [])].map((b) => b.textContent);
    obra.vistas = vistas;
    for (const v of vistas) {
      [...panelRs().querySelectorAll('.work-head .seg button')].find((b) => b.textContent === v)?.click();
      [...panelR().querySelectorAll('.work-head .seg button')].find((b) => b.textContent === v)?.click();
      await esperar(v === 'Partitura' ? 3000 : 1200);
      comparar(`${nombre}: ${v} texto`, texto(panelRs()), texto(panelR()));
      if (v === 'Partitura') {
        // OSMD dibuja en las dos: mismo número de SVG y mismos textos dibujados.
        const svgs = (p) => [...(p?.querySelectorAll('.sheet-view svg') ?? [])];
        const textos = (p) => svgs(p).map((s) => [...s.querySelectorAll('text')].map((t) => t.textContent).join('|')).join('#');
        comparar(`${nombre}: partitura svg`, `${svgs(panelRs()).length}:${textos(panelRs())}`, `${svgs(panelR()).length}:${textos(panelR())}`);
        obra.svgs = svgs(panelRs()).length;
        comparar(`${nombre}: práctica html`, canon(panelRs()?.querySelector('.work-practice')), canon(panelR()?.querySelector('.work-practice')));
        // Tamaño: −
        panelRs().querySelector('.work-sheet-bar button')?.click();
        panelR().querySelector('.work-sheet-bar button')?.click();
        await esperar(2000);
        comparar(`${nombre}: partitura tras −`, `${svgs(panelRs()).length}:${textos(panelRs())}`, `${svgs(panelR()).length}:${textos(panelR())}`);
        obra.cursor = !!panelRs()?.querySelector('.sheet-view img, .sheet-view [id^="cursorImg"]');
      }
      if (v === 'Tablatura') {
        const trastes = (p) => [...(p?.querySelectorAll('.ftab-fret') ?? [])].map((t) => `${t.textContent}@${t.getAttribute('x')},${t.getAttribute('y')}`).join(' ');
        const extra = (p) => [...(p?.querySelectorAll('.ftab-chord, .ftab-num, .ftab-name') ?? [])].map((t) => t.textContent).join('|');
        comparar(`${nombre}: tablatura trastes`, trastes(panelRs()), trastes(panelR()));
        comparar(`${nombre}: tablatura textos`, extra(panelRs()), extra(panelR()));
        comparar(`${nombre}: tablatura svg`, panelRs()?.querySelector('.ftab svg')?.getAttribute('width') ?? '', panelR()?.querySelector('.ftab svg')?.getAttribute('width') ?? '');
        obra.trastes = panelRs()?.querySelectorAll('.ftab-fret').length ?? 0;
      }
      if (v === 'Piano') {
        comparar(`${nombre}: piano html barra`, canon(panelRs()?.querySelector('.piano-fall-bar')), canon(panelR()?.querySelector('.piano-fall-bar')));
        // Cambiar de modo (sin empezar): mismos controles y textos.
        for (const modo of ['Practicar', 'Tocar a tempo', 'Ver con la canción']) {
          [...panelRs().querySelectorAll('.piano-fall-bar button')].find((b) => b.textContent === modo)?.click();
          [...panelR().querySelectorAll('.piano-fall-bar button')].find((b) => b.textContent === modo)?.click();
          await esperar(500);
          comparar(`${nombre}: piano ${modo}`, texto(panelRs()?.querySelector('.piano-fall')), texto(panelR()?.querySelector('.piano-fall')));
        }
        const lienzo = panelRs()?.querySelector('.piano-fall-canvas');
        obra.lienzo = lienzo ? `${lienzo.width}x${lienzo.height}` : null;
      }
      if (v === 'Acordes') comparar(`${nombre}: acordes html`, canon(panelRs()?.querySelector('.sheet-chords')), canon(panelR()?.querySelector('.sheet-chords')));
      if (v === 'Detalles') comparar(`${nombre}: detalles html`, canon(panelRs()?.querySelector('.sheet-facts')?.parentElement), canon(panelR()?.querySelector('.sheet-facts')?.parentElement));
    }
    // Otra parte y otra mano (si hay), en la primera vista.
    const selParte = (p) => p?.querySelector('select[aria-label="Parte que tocas"]');
    if (selParte(panelRs())) {
      await elegir(selParte(panelRs()), '1');
      await elegirR(selParte(panelR()), '1');
      await esperar(800);
      comparar(`${nombre}: parte 2`, texto(panelRs()), texto(panelR()));
    }
    const selMano = (p) => p?.querySelector('select[aria-label="Mano"]');
    if (selMano(panelRs())) {
      await elegir(selMano(panelRs()), 'left');
      await elegirR(selMano(panelR()), 'left');
      await esperar(800);
      comparar(`${nombre}: mano izquierda`, texto(panelRs()), texto(panelR()));
    }
    // Velocidad (sin sonar) y «Al principio».
    const selVel = (p) => p?.querySelector('select[aria-label="Velocidad"]');
    if (selVel(panelRs())) {
      await elegir(selVel(panelRs()), '0.75');
      await elegirR(selVel(panelR()), '0.75');
      panelRs().querySelector('.work-transport .tb-icon')?.click();
      panelR().querySelector('.work-transport .tb-icon')?.click();
      await esperar(400);
      comparar(`${nombre}: transporte`, texto(panelRs()?.querySelector('.work-transport')), texto(panelR()?.querySelector('.work-transport')));
    }
    // Volver con Esc en Rust y con el botón en React.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    panelR()?.querySelector('.work-head .btn.small')?.click();
    await esperar(1000);
    obra.vuelveRust = !!panelRs()?.querySelector('.lib-grid');
    comparar(`${nombre}: de vuelta`, texto(panelRs()), texto(panelR()));
    o.obras.push(obra);
  }

  // Abrir desde otra sección (como Obras): petición con vuelta a Obras.
  const primeraLista = panelRs()?.querySelector('.lib-card-main:not([disabled])');
  if (primeraLista) {
    await tab('Obras');
    await esperar(800);
    const carta = [...document.querySelectorAll('.works-card')].find((c) => !c.classList.contains('video'));
    if (carta) {
      carta.click();
      await esperar(2500);
      o.desdeObras = {
        pestaña: document.querySelector('.tab.active')?.textContent,
        volver: panelRs()?.querySelector('.work-head .btn.small')?.textContent,
      };
      panelRs()?.querySelector('.work-head .btn.small')?.click();
      await esperar(800);
      o.desdeObras.vuelveA = document.querySelector('.tab.active')?.textContent;
    }
  }
} finally {
  fr.remove();
  if (instOriginal) document.querySelector(`.inst-pick-row button[title="${instOriginal}"]`)?.click();
  await esperar(300);
  restaurar();
}
o.todoIgual = Object.values(o.iguales).every(Boolean);
o.react_faltan = faltan;
return o;
