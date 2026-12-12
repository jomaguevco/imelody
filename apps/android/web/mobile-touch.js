// iMelody en la tablet: adapta al tacto la misma interfaz del escritorio sin tocar su código (apps/studio).
//  - Textos: lo que habla del PC, del escritorio, de atajos de teclado o de «hacer clic» se dice como en un móvil.
//  - Se esconde lo que solo sirve con ratón o en el PC (arrastrar a FL Studio, escuchar el sonido del PC…).
//  - Lo que en el PC aparece al pasar el ratón por encima, aquí se ve siempre.
// Se carga después de mobile-bridge.js (MainActivity / WebHost lo meten en index.html). Solo en Android.
(function () {
  if (!window.ImelodyAndroid) return;

  // [lo que dice el escritorio, lo que dice la tablet] (por orden: las frases largas antes que sus trozos)
  var TEXT = [
    ['Llevar a Lyra al escritorio', 'Sacar a Lyra de la app'],
    ['Estoy en tu escritorio. Toca el huevo para traerme aquí.', 'Estoy fuera de la app. Toca el huevo para traerme aquí.'],
    ['Lyra está en tu escritorio: toca el huevo para traerla aquí', 'Lyra está fuera de la app: toca el huevo para traerla aquí'],
    ['Di «Hola, Lyra», mantenlo pulsado o Ctrl+Alt+D', 'Di «Hola, Lyra» o mantenlo pulsado'],
    ['Desde cualquier programa: Ctrl+Alt+R.', ''],
    [' (Ctrl+Alt+D)', ''],
    [' (Ctrl+Alt+R)', ''],
    [' (Ctrl+Shift+Z)', ''],
    [' (Ctrl+Z)', ''],
    [' (Ctrl+Y)', ''],
    ['Se puede deshacer con Ctrl+Z', 'Se puede deshacer'],
    ['se guardan cifradas en este ordenador', 'se guardan cifradas en este dispositivo'],
    ['o elige un vídeo o audio de tu PC', 'o elige un vídeo o audio de este dispositivo'],
    ['Archivo de mi PC…', 'Archivo del dispositivo…'],
    ['y la manda a FL Studio.', 'y la guarda como MIDI.'],
    ['Descargar MIDI para FL Studio', 'Guardar MIDI'],
    ['Abrir en FL Studio', 'Guardar MIDI'],
    ['Esta función necesita la app de escritorio', 'Esta función necesita iMelody en el PC'],
    ['Micro del PC', 'Micro de este dispositivo'],
    ['micro del PC', 'micro de este dispositivo'],
    ['Con el micro del PC', 'Con el micro de este dispositivo'],
    ['Clic para añadir', 'Toca para añadir'],
    ['Prueba a hacer clic de nuevo', 'Prueba a tocar de nuevo'],
    ['Falta el lector de PDF (Audiveris): solo se pueden abrir archivos MusicXML.', 'En la tablet se abren partituras MusicXML (.musicxml, .xml, .mxl); los PDF y las fotos los lee iMelody en el PC.'],
    // «Las nuevas que dejes en tus carpetas… o en <em>Documentos\iMelody…</em>, se procesan solas.» (solo en el PC)
    ['Las nuevas que dejes en tus carpetas de partituras del escritorio, o en ', ''],
    ['Documentos\\iMelody\\Partituras\\Añadir aquí', ''],
    [', se procesan solas.', ''],
    ['Compón clicando sobre', 'Compón tocando sobre'],
    ['la marca dónde pinchas', 'la marca dónde tocas'],
    ['Pincha cualquier nota', 'Toca cualquier nota'],
    ['Se guarda solo en tu navegador', 'Se guarda solo en este dispositivo'],
    ['Haz clic en', 'Toca'],
    ['haz clic en', 'toca'],
    ['Haz clic', 'Toca'],
    ['haz clic', 'toca'],
  ];
  // Botones que en la tablet no hacen nada útil (se esconden enteros).
  var HIDE_BUTTONS = ['Importar del escritorio', 'Abrir carpeta para nuevas', 'Original', 'FL Studio', 'Preparar para arrastrar', 'Arrástrame a FL Studio', 'Escuchar el PC', '● Grabar para iMelody', 'Carpeta'];
  // Párrafos de instrucciones solo para el PC (por cómo empiezan).
  var HIDE_PARAGRAPHS = ['Con FL Studio abierto:'];

  var css = document.createElement('style');
  css.textContent = [
    // Los atajos de teclado («Espacio escuchar / parar · Intro…»)
    '.listen-keys{display:none!important}',
    // Lo que el escritorio enseña al pasar el ratón
    '.lyrics-fix,.mascot-min{opacity:1!important}',
    // Controles deslizantes más fáciles de agarrar con el dedo
    'input[type=range]{touch-action:none}',
    'input[type=range]::-webkit-slider-thumb{width:18px!important;height:26px!important;border-radius:4px!important}',
    // Desplegables y campos que no se salgan de su tarjeta con la tablet en vertical
    'select,input[type=text],input[type=search],input:not([type]){max-width:100%;box-sizing:border-box}',
  ].join('');
  (document.head || document.documentElement).appendChild(css);

  /* ---- Menú lateral plegable (botón ☰ junto al logo) ----
     En vertical está guardado y se abre por encima del contenido (al elegir una sección se cierra solo); en
     horizontal se ve fijo a la izquierda, pero también se puede esconder. */
  var navCss = document.createElement('style');
  navCss.textContent = [
    '.imelody-menu-btn{width:40px;height:40px;margin-right:6px;border-radius:12px;border:1px solid var(--border,#3a3530);background:rgba(255,255,255,0.04);color:var(--text,#ece9e3);font-size:20px;line-height:1;display:grid;place-items:center;padding:0;cursor:pointer}',
    'html.imelody-mobile .workspace{position:relative}',
    'html.imelody-nav-closed .workspace>.tabs{display:none}',
    '@media (orientation:portrait){html.imelody-mobile .workspace>.tabs{position:absolute;left:0;top:0;bottom:0;z-index:60;width:300px;max-width:85vw;box-shadow:12px 0 40px rgba(0,0,0,0.55)}' +
      'html.imelody-mobile:not(.imelody-nav-closed) .workspace>.workspace-main{pointer-events:none;filter:brightness(0.55)}}',
  ].join('');
  (document.head || document.documentElement).appendChild(navCss);
  var root = document.documentElement;
  var portrait = function () { return window.matchMedia('(orientation: portrait)').matches; };
  var setNav = function (open) { root.classList.toggle('imelody-nav-closed', !open); };
  setNav(!portrait());
  window.matchMedia('(orientation: portrait)').addEventListener('change', function (e) { setNav(!e.matches); });
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('.imelody-menu-btn')) { setNav(root.classList.contains('imelody-nav-closed')); return; }
    if (!portrait() || root.classList.contains('imelody-nav-closed')) return;
    // En vertical: elegir una sección o tocar fuera del menú lo cierra
    if (t.closest('.workspace>.tabs .tab') || !t.closest('.workspace>.tabs')) setNav(false);
  }, true);
  function addMenuButton(node) {
    var brand = node.classList && node.classList.contains('brand') ? node : node.querySelector && node.querySelector('.topbar .brand');
    if (!brand || brand.querySelector('.imelody-menu-btn')) return;
    var b = document.createElement('button');
    b.className = 'imelody-menu-btn';
    b.type = 'button';
    b.setAttribute('aria-label', 'Menú de secciones');
    b.textContent = '☰';
    brand.insertBefore(b, brand.firstChild);
  }
  /** «Micro para el PC» (la tablet como micrófono del karaoke del PC) dentro del menú, en Herramientas. */
  function addMicItem() {
    var nav = document.querySelector('.workspace>.tabs');
    if (!nav || nav.querySelector('.imelody-mic-item')) return;
    var groups = nav.querySelectorAll('.tab-group');
    var group = groups[groups.length - 1];
    if (!group) return;
    var b = document.createElement('button');
    b.className = 'tab imelody-mic-item';
    b.type = 'button';
    b.innerHTML = '<span style="display:inline-block;width:20px;margin-right:10px;text-align:center">🎤</span>Micro para el PC';
    b.title = 'Usa la tablet como micrófono del karaoke de iMelody en el PC';
    b.addEventListener('click', function () { A().openMic(); });
    group.appendChild(b);
  }
  var A = function () { return window.ImelodyAndroid; };

  var trigger = /escritorio|ordenador|Ctrl|clic|PC|FL Studio|Dyli|pinch|Pinch|navegador|Audiveris|Documentos|procesan solas/;
  function fixText(s) {
    if (!s || !trigger.test(s)) return s;
    for (var i = 0; i < TEXT.length; i++) if (s.indexOf(TEXT[i][0]) >= 0) s = s.split(TEXT[i][0]).join(TEXT[i][1]);
    return s;
  }
  function fixNode(n) {
    if (n.nodeType === 3) {
      var t = fixText(n.nodeValue);
      if (t !== n.nodeValue) n.nodeValue = t;
      return;
    }
    if (n.nodeType !== 1) return;
    ['title', 'placeholder', 'aria-label'].forEach(function (a) {
      var v = n.getAttribute && n.getAttribute(a);
      if (v) {
        var f = fixText(v);
        if (f !== v) n.setAttribute(a, f);
      }
    });
    if (n.tagName === 'BUTTON') {
      var label = (n.textContent || '').trim();
      if (HIDE_BUTTONS.indexOf(label) >= 0) n.style.display = 'none';
    } else if (n.tagName === 'P') {
      var head = (n.textContent || '').trim();
      for (var i = 0; i < HIDE_PARAGRAPHS.length; i++) if (head.indexOf(HIDE_PARAGRAPHS[i]) === 0) n.style.display = 'none';
    }
  }
  function walk(root) {
    fixNode(root);
    if (root.nodeType !== 1) return;
    addMenuButton(root);
    addMicItem();
    var it = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (var n = it.nextNode(); n; n = it.nextNode()) fixNode(n);
  }
  var obs = new MutationObserver(function (list) {
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (m.type === 'characterData') fixNode(m.target);
      else if (m.type === 'attributes') fixNode(m.target);
      else {
        for (var j = 0; j < m.addedNodes.length; j++) walk(m.addedNodes[j]);
        // Un botón que cambia de texto (React reutiliza el nodo): se vuelve a mirar el elemento
        if (m.target && m.target.nodeType === 1) fixNode(m.target.closest ? m.target.closest('button,p') || m.target : m.target);
      }
    }
  });
  function start() {
    walk(document.body);
    obs.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['title', 'placeholder', 'aria-label'] });
  }
  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start);
})();
