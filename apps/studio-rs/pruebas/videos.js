// «Vídeos» en Rust frente a la versión React (index.html en un iframe oculto), en la app de escritorio con la
// biblioteca real del usuario. NO añade, descarga, analiza, borra ni reproduce nada: solo abre un vídeo que ya está
// preparado del todo (análisis guardado, letra con el modelo preciso y letra oficial ya buscada), cambia de pestaña,
// pliega paneles y mueve mandos que no suenan (velocidad, repetir, M/S de las pistas, buscar en la línea de acordes).
// El almacenamiento local se copia al empezar y se deja EXACTAMENTE como estaba al terminar.
const { tab, esperar } = ayuda;
const copia = Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)]));
const restaurar = () => {
  for (const k of Object.keys(localStorage)) if (!(k in copia)) localStorage.removeItem(k);
  for (const [k, v] of Object.entries(copia)) if (localStorage.getItem(k) !== v) localStorage.setItem(k, v);
};
const o = { errores_prueba: [] };
let fr = null;
try {
  const media = window.imelodyDesktop?.media;
  if (!media) return { omitida: 'sin app de escritorio (window.imelodyDesktop.media)' };

  // DOM canónico: etiqueta, atributos ordenados (sin value/checked/selected, que React refleja como atributo y
  // Leptos pone como propiedad; sin el src del vídeo, que es un blob distinto), texto sin espacios. Las cajas
  // `div.isla` (donde Rust monta las piezas de React) son transparentes.
  const canon = (n) => {
    if (n.nodeType === 3) return n.textContent.replace(/\s+/g, '');
    if (n.nodeType !== 1) return '';
    if (n.tagName === 'DIV' && n.className === 'isla') return [...n.childNodes].map(canon).join('');
    const attrs = [...n.attributes]
      .filter((a) => !['value', 'checked', 'selected'].includes(a.name) || (n.tagName === 'OPTION' && a.name === 'value'))
      .filter((a) => !(n.tagName === 'VIDEO' && a.name === 'src'))
      .filter((a) => !(a.name === 'style' && /--video-head-h|transform/.test(a.value)))
      .map((a) => a.name + '=' + (a.name === 'style' ? a.value.replace(/;\s*$/, '') : a.value).trim())
      .sort();
    return '<' + n.tagName + attrs.join(' ') + '>' + [...n.childNodes].map(canon).join('') + '</>';
  };
  const dif = (a, b) => {
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    return i >= a.length && a.length === b.length ? null : [a.slice(Math.max(0, i - 120), i + 160), b.slice(Math.max(0, i - 120), i + 160)];
  };
  const texto = (el) => (el ? el.innerText.replace(/\s+/g, ' ').trim() : 'SIN PANEL');

  // Un vídeo que ya está preparado del todo: abrirlo no pide nada nuevo a la red ni a internet.
  const lista = await media.list();
  const preparados = JSON.parse(localStorage.getItem('imelody.video.prepared') ?? '{}');
  const FULL = { chords: true, lyrics: true, karaoke: true, parts: ['guitar', 'bass', 'piano', 'drums', 'ukulele', 'violin', 'vocals', 'other'], videoTab: true };
  const clave = (m) => `${m.id}|${JSON.stringify(m.plan ?? FULL)}|v10`;
  const listos = lista.filter((m) => m.status === 'ready' && !m.extending);
  o.videos = { total: lista.length, listos: listos.length, preparados: listos.filter((m) => preparados[m.id] === clave(m)).length };
  let elegido = null;
  for (const m of listos) {
    if (preparados[m.id] !== clave(m)) continue;
    const a = await media.analysis?.(m.id).catch(() => null);
    if (!(a?.version === 10 && a.result?.bars?.length)) continue;
    const plan = m.plan ?? FULL;
    if (plan.lyrics || plan.karaoke) {
      const l = await media.lyrics?.(m.id).catch(() => null);
      if (!l || (l.segments.length && l.model !== 'whisper-large-v3' && !l.edited)) continue;
      const of = await media.officialLyrics?.(m.id, { cachedOnly: true }).catch(() => null);
      if (!of) continue;
    }
    elegido = m;
    break;
  }
  o.elegido = elegido ? elegido.title : null;
  // Si alguno no está preparado, la versión React del iframe se pondría a prepararlo: entonces no se carga.
  const todoPreparado = listos.every((m) => preparados[m.id] === clave(m));

  /* ---------------- Rust ---------------- */
  await tab('Vídeos');
  await esperar(1500);
  const rs = () => document.querySelector('.panel.video-panel');
  o.rust_lista = texto(rs()).slice(0, 400);
  const boton = (raiz, txt, sel = 'button') => [...raiz.querySelectorAll(sel)].find((b) => b.textContent.trim().startsWith(txt));
  boton(rs(), 'Todos')?.click();
  await esperar(500);
  o.rust_items = rs().querySelectorAll('.video-item').length;
  // Buscar: escribe y borra (no guarda nada).
  const buscar = rs().querySelector('.video-lib-search');
  if (buscar && elegido) {
    buscar.value = elegido.title.slice(0, 6);
    buscar.dispatchEvent(new Event('input', { bubbles: true }));
    await esperar(400);
    o.rust_busqueda = rs().querySelectorAll('.video-item').length;
    buscar.value = '';
    buscar.dispatchEvent(new Event('input', { bubbles: true }));
    await esperar(300);
  }
  const canonLista = (p) => [p.querySelector('h2'), p.querySelector('.hint'), p.querySelector('.row'), p.querySelector('.video-lib-bar')].map((x) => (x ? canon(x) : '')).join('');
  const rLista = canonLista(rs());
  const rItems = [...rs().querySelectorAll('.video-item')].slice(0, 25).map(canon).join('');

  const pestañas = ['chords', 'lyrics', 'stems', 'scores'];
  const ETIQ = { chords: 'Acordes', lyrics: 'Letra', stems: 'Pistas' };
  const recorrer = async (raiz, doc) => {
    const r = {};
    const item = [...raiz().querySelectorAll('.video-item')].find((x) => x.querySelector('strong')?.textContent === elegido.title);
    item.querySelector('.sheet-item-main').click();
    for (let i = 0; i < 40 && !raiz().querySelector('.video-transport'); i++) await esperar(250);
    await esperar(2500);
    r.cabecera = canon(raiz().querySelector('.video-head'));
    for (const t of pestañas) {
      const b = [...raiz().querySelectorAll('.video-tab')].find((x) => (ETIQ[t] ? x.textContent === ETIQ[t] : x.title.startsWith('Partitura')));
      if (!b) continue;
      b.click();
      await esperar(t === 'scores' ? 2500 : 1200);
      const work = raiz().querySelector('.video-work');
      r[t] = [...work.children].filter((c) => !c.classList.contains('video-status-line')).map(canon).join('');
      r[t + '_texto'] = texto(work).slice(0, 300);
    }
    // Acordes: el diagrama para cada instrumento, la guía de bajo y plegar/desplegar el panel.
    [...raiz().querySelectorAll('.video-tab')].find((x) => x.textContent === 'Acordes')?.click();
    await esperar(600);
    // Ir al cuarto acorde de la línea (busca, no suena).
    const segs = raiz().querySelectorAll('.video-seg');
    segs[Math.min(3, segs.length - 1)]?.click();
    await esperar(400);
    r.suena = raiz().querySelector('.listen-chord')?.textContent;
    for (const k of ['Ukelele', 'Piano', 'Bajo', 'Guitarra']) {
      boton(raiz().querySelector('.video-diagram-kind'), k)?.click();
      await esperar(300);
      r['diagrama_' + k] = canon(raiz().querySelector('.video-now'));
    }
    raiz().querySelector('.video-now .icon-btn')?.click();
    await esperar(300);
    r.plegado = canon(raiz().querySelector('.video-stage-wrap'));
    raiz().querySelector('.video-side-reopen')?.click();
    await esperar(300);
    // Velocidad y repetir (sin sonar).
    const selV = raiz().querySelectorAll('.video-mini-select');
    const elegirEn = async (sel, valor) => {
      const set = Object.getOwnPropertyDescriptor(doc.defaultView.HTMLSelectElement.prototype, 'value').set;
      set.call(sel, valor);
      sel.dispatchEvent(new doc.defaultView.Event('change', { bubbles: true }));
      await esperar(300);
    };
    await elegirEn(selV[0], '0.75');
    await elegirEn(selV[1], '2');
    r.transporte = canon(raiz().querySelector('.video-transport'));
    await elegirEn(raiz().querySelectorAll('.video-mini-select')[1], '');
    await elegirEn(raiz().querySelectorAll('.video-mini-select')[0], '1');
    // Pistas: M y S de la primera (no se guarda).
    [...raiz().querySelectorAll('.video-tab')].find((x) => x.textContent === 'Pistas')?.click();
    await esperar(500);
    const st = raiz().querySelector('.video-stem');
    if (st) {
      boton(st, 'M')?.click();
      await esperar(200);
      boton(st, 'S')?.click();
      await esperar(200);
      r.pistas_ms = canon(raiz().querySelector('.video-stems'));
      boton(st, 'M')?.click();
      boton(st, 'S')?.click();
      await esperar(200);
    }
    // Volver a la lista.
    boton(raiz(), '← Mis vídeos')?.click();
    await esperar(800);
    r.vuelta = !!raiz().querySelector('.video-library');
    return r;
  };

  if (!elegido) {
    o.aviso = 'Ningún vídeo preparado del todo: solo se compara la lista.';
  } else {
    o.rust = await recorrer(rs, document);
  }

  /* ---------------- React (iframe oculto) ---------------- */
  if (!todoPreparado) {
    o.react_omitido = 'Hay vídeos sin preparar: la versión React se pondría a prepararlos.';
  } else {
    fr = document.createElement('iframe');
    fr.style.cssText = 'position:fixed;left:-5000px;width:1400px;height:1000px';
    fr.src = 'index.html';
    document.body.appendChild(fr);
    for (let i = 0; i < 80 && !fr.contentDocument?.querySelector('nav.tabs'); i++) await esperar(250);
    await esperar(1500);
    const rd = fr.contentDocument;
    [...rd.querySelectorAll('.tab')].find((b) => b.textContent.includes('Vídeos')).click();
    await esperar(1500);
    const rp = () => rd.querySelector('.panel.video-panel');
    o.react_lista = texto(rp()).slice(0, 400);
    boton(rp(), 'Todos')?.click();
    await esperar(500);
    o.react_items = rp().querySelectorAll('.video-item').length;
    o.lista_igual = canonLista(rp()) === rLista;
    o.lista_dif = dif(rLista, canonLista(rp()));
    const items = [...rp().querySelectorAll('.video-item')].slice(0, 25).map(canon).join('');
    o.items_iguales = items === rItems;
    o.items_dif = dif(rItems, items);
    // El iframe de React no ve window.imelodyDesktop en la app de escritorio: sin vídeos en su lista no hay con qué comparar.
    o.react_sin_biblioteca = !rp().querySelector('.video-item');
    if (elegido && !o.react_sin_biblioteca) {
      const re = await recorrer(rp, rd);
      o.comparacion = Object.keys(o.rust).map((k) => [k, o.rust[k] === re[k]]);
      o.diferencias = Object.fromEntries(Object.keys(o.rust).filter((k) => o.rust[k] !== re[k] && typeof o.rust[k] === 'string').map((k) => [k, dif(o.rust[k], re[k] ?? '')]));
      o.react_textos = Object.fromEntries(Object.keys(re).filter((k) => k.endsWith('_texto')).map((k) => [k, re[k]]));
    }
  }
  if (o.rust) {
    o.rust_textos = Object.fromEntries(Object.keys(o.rust).filter((k) => k.endsWith('_texto')).map((k) => [k, o.rust[k]]));
    for (const k of Object.keys(o.rust)) if (typeof o.rust[k] === 'string' && o.rust[k].length > 300 && !k.endsWith('_texto')) o.rust[k] = o.rust[k].length;
  }
} catch (e) {
  o.errores_prueba.push(String(e?.stack ?? e));
} finally {
  fr?.remove();
  await esperar(300);
  restaurar();
  o.almacenamiento_restaurado = Object.keys(localStorage).length === Object.keys(copia).length && Object.entries(copia).every(([k, v]) => localStorage.getItem(k) === v);
}
return o;
