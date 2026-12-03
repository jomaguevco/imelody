// Obras: sin escritorio pinta vacía; con un puente de escritorio falso (partituras y vídeos) filtra por instrumento,
// abre partituras y vídeos, y se compara el texto con la versión React (index.html en un iframe, mismo puente).
const { tab, seccion, esperar } = ayuda;
const falso = () => {
  const oyentes = [];
  const xml = {
    s2: '<score-partwise><part-list><score-part id="P1"><part-name>Guitarra clásica</part-name></score-part></part-list></score-partwise>',
    s4: '<score-partwise><part><measure><attributes><staves>2</staves></attributes><note><lyric>la</lyric></note></measure></part></score-partwise>',
  };
  return {
    oyentes,
    scores: {
      list: async () => [
        { id: 's1', title: 'Bach - Minueto en sol (piano)', source: 'Clásica', status: 'ready', added: '2026-01-01' },
        { id: 's2', title: 'Romanza', source: 'varios', status: 'ready', added: '2026-01-02' },
        { id: 's3', title: 'Pendiente', source: '', status: 'converting', added: '2026-01-03' },
        { id: 's4', title: 'Chopin - Nocturno', source: 'x', status: 'ready', added: '2026-01-04' },
      ],
      read: async (id) => (xml[id] ? [xml[id]] : []),
      onChanged: (fn) => {
        oyentes.push(fn);
        return () => oyentes.splice(oyentes.indexOf(fn), 1);
      },
    },
    media: {
      list: async () => [
        { id: 'v1', title: 'Piano cover de algo', status: 'ready', added: '2026-01-01' },
        { id: 'v2', title: 'Rock clásico', status: 'ready', added: '2026-02-01' },
        { id: 'v3', title: 'Bajando', status: 'working', added: '2026-02-02' },
      ],
      plays: async (id) => (id === 'v2' ? { piano: 0, guitar: 900, bass: 250, vocals: 400, violinSeconds: 0, ukulele: false } : { piano: 0, guitar: 0, bass: 0, vocals: 0, violinSeconds: 0, ukulele: false }),
      onChanged: () => () => {},
    },
  };
};
const texto = (el) => el.innerText.replace(/\s+/g, ' ').trim();
const o = {};
localStorage.removeItem('imelody.scoreTags.v1');
o.vacia = texto(seccion());

window.imelodyDesktop = falso();
const r = {};
for (const inst of ['Piano', 'Guitarra', 'Voz']) {
  document.querySelector(`.works-switch button[title="${inst}"]`)?.click();
  await esperar(300);
  await tab('Escalas');
  await tab('Obras');
  await esperar(500);
  r[inst] = texto(seccion());
}
o.rust = r;
o.etiquetas = localStorage.getItem('imelody.scoreTags.v1');
o.barra = document.querySelector('.inst-pick-name').textContent;
// Una partitura nueva por onChanged.
window.imelodyDesktop.oyentes.forEach((f) => f({ id: 's9', title: 'Voz - Ave María', source: '', status: 'ready', added: 'x' }));
await esperar(400);
o.trasCambio = [...seccion().querySelectorAll('.works-card strong')].map((x) => x.textContent);
// Abrir una partitura.
seccion().querySelector('.works-card').click();
await esperar(600);
o.abrePartitura = document.querySelector('.tab.active')?.textContent;
await tab('Obras');
seccion().querySelector('.works-card.video')?.click();
await esperar(600);
o.abreVideo = document.querySelector('.tab.active')?.textContent;

// La versión React con el mismo puente.
const fr = document.createElement('iframe');
fr.style.cssText = 'width:1400px;height:1000px;position:fixed;left:-3000px';
fr.src = '/index.html';
document.body.append(fr);
const w = () => fr.contentWindow;
for (let i = 0; i < 80 && !w().document?.querySelector('.works-switch'); i++) await esperar(250);
w().imelodyDesktop = falso();
const rr = {};
for (const inst of ['Piano', 'Guitarra', 'Voz']) {
  w().document.querySelector(`.works-switch button[title="${inst}"]`).click();
  await esperar(300);
  [...w().document.querySelectorAll('.tab')].find((b) => b.textContent.includes('Escalas')).click();
  await esperar(500);
  [...w().document.querySelectorAll('.tab')].find((b) => b.textContent.startsWith('Obras')).click();
  await esperar(1200);
  rr[inst] = texto(w().document.querySelector('.panel.works'));
}
o.react = rr;
o.iguales = Object.keys(r).map((k) => [k, r[k] === rr[k]]);
fr.remove();
document.querySelector('.inst-pick-row button[title=Piano]').click();
delete window.imelodyDesktop;
return o;
