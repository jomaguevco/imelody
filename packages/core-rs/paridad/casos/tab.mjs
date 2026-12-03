// Casos de paridad de tab/tab.ts y tab/exercises.ts.
export default (C) => {
  const casos = [];
  const add = (...c) => casos.push(c);
  const T = C.TUNINGS;
  const g = C.tuningById('guitar');
  const rng = C.createRNG(20261203);

  add('TUNINGS');
  for (const t of T) add('tuningById', t.id);
  add('tuningById', 'nope');
  add('tuningById', '');
  add('tabExercises');

  // Sucesiones de prueba.
  const seq = (midis, step = 0.5) => midis.map((m, i) => ({ start: i * step, duration: step, midis: [m] }));
  const chordsAt = (roots, shape, beats = 2) => roots.map((r, i) => ({ start: i * beats, duration: beats, midis: shape.map((s) => r + s) }));
  const sucesiones = [
    [],
    seq([60]),
    seq([40, 45, 50, 55, 59, 64]),
    seq([48, 50, 52, 53, 55, 57, 59, 60, 62, 64, 65, 67, 69, 71, 72]),
    seq([72, 76, 79, 84, 88, 91, 96], 0.25),
    seq([20, 30, 100, 127, 0]),
    chordsAt([48, 50, 52, 53, 55, 57], [0, 4, 7]),
    chordsAt([45, 47, 52, 40], [0, 7, 12, 15, 19, 24]),
    chordsAt([60, 62, 64], [0, 3, 7, 10, 14]),
    chordsAt([40, 41, 42], [0, 1, 2, 3, 4, 5, 6]),
    [{ start: 0, duration: 1, midis: [60, 60, 64, 64, 67] }, { start: 1, duration: 1, midis: [] }, { start: 2, duration: 1, midis: [55, 59, 62] }],
    [{ start: 3, duration: 1, midis: [52] }, { start: 0, duration: 1, midis: [64] }, { start: 1, duration: 0.5, midis: [67] }, { start: 1, duration: 0.5, midis: [69] }],
    [{ start: 0, duration: 1, midis: [10] }, { start: 1, duration: 1, midis: [64, 67] }, { start: 2, duration: 1, midis: [200] }, { start: 3, duration: 1, midis: [60] }],
    // Arpegio con la forma de la mano.
    [0, 1, 2, 3, 4, 5].map((k) => ({ start: k * 0.5, duration: 0.5, midis: [[48, 52, 55, 60, 64, 67][k]], hint: [{ string: 1, midi: 48 }, { string: 2, midi: 52 }, { string: 3, midi: 55 }, { string: 4, midi: 60 }, { string: 5, midi: 64 }] })),
    // Notas con cuerda impuesta (TAB de un vídeo), algunas por encima del traste 15.
    [
      { start: 0, duration: 1, midis: [60], hint: [{ string: 0, midi: 60 }], exact: true },
      { start: 1, duration: 1, midis: [64, 57], hint: [{ string: 1, midi: 57 }, { string: 2, midi: 64 }], exact: true },
      { start: 2, duration: 1, midis: [81], hint: [{ string: 4, midi: 81 }], exact: true },
      { start: 3, duration: 1, midis: [70], hint: [{ string: 0, midi: 99 }], exact: true },
      { start: 4, duration: 1, midis: [62], hint: [{ string: 3, midi: 62 }], exact: false },
      { start: 5, duration: 1, midis: [83], hint: [{ string: 5, midi: 83 }], exact: true },
    ],
  ];
  // Aleatorias (semilla fija): melodías y acordes.
  for (let s = 0; s < 8; s++) {
    const n = 4 + rng.int(0, 12);
    const ev = [];
    let t = 0;
    for (let i = 0; i < n; i++) {
      const k = rng.int(1, 4);
      const base = rng.int(30, 84);
      const midis = Array.from({ length: k }, () => base + rng.int(0, 14));
      const d = [0.25, 0.5, 1, 1.5, 2][rng.int(0, 4)];
      ev.push({ start: t, duration: d, midis });
      t += rng.chance(0.2) ? 0 : d;
    }
    sucesiones.push(ev);
  }

  const opciones = [undefined, {}, { capo: 2 }, { capo: 5, maxFret: 7 }, { maxFret: 3 }, { maxSpan: 2 }, { maxSpan: 6, maxFret: 22 }, { capo: -1 }, { maxFret: 0 }];
  for (const [i, ev] of sucesiones.entries()) {
    for (const t of T) add('fingerTab', ev, t);
    for (const o of opciones) add('fingerTab', ev, i % 2 ? g : T[(i * 5) % T.length], o);
    add('bestOctaveShift', ev, g);
    add('bestOctaveShift', ev, C.tuningById('bass'), { capo: 1 });
    add('bestOctaveShift', ev, C.tuningById('ukulele'));
    add('bestOctaveShift', ev, C.tuningById('violin'), { maxFret: 5 });
  }
  add('fingerTab', seq([60, 62, 64]), { id: 'x', label: 'Tres cuerdas', instrument: 'bass', strings: [36, 48, 60], names: ['C', 'c', 'c'], frets: 24 });
  add('fingerTab', seq([60, 62, 64]), { id: 'x', label: 'Vacío', instrument: 'guitar', strings: [], names: [], frets: 12 });

  // Ejercicios: digitar en su afinación y en otras, octava y texto.
  for (const e of C.tabExercises()) {
    const tu = C.tuningById(e.tuningId);
    add('fingerTab', e.events, tu);
    add('fingerTab', e.events, tu, { capo: 3 });
    add('bestOctaveShift', e.events, C.tuningById(e.instrument === 'bass' ? 'guitar' : 'bass'));
    add('tabToText', e.fixed ?? C.fingerTab(e.events, tu), tu, { beatsPerMeasure: e.beats, title: e.title });
  }

  // Texto.
  const textos = [];
  for (const [i, ev] of sucesiones.entries()) {
    for (const t of [g, C.tuningById('bass'), C.tuningById('charango'), C.tuningById('guitar-half'), C.tuningById('violin')]) {
      const cols = C.fingerTab(ev, t);
      add('tabToText', cols, t);
      add('tabToText', cols, t, { beatsPerMeasure: 3, measuresPerLine: 2, capo: 2, title: `Prueba ${i}` });
      if (t === g) {
        add('tabToText', cols, t, { beatsPerMeasure: 2.5, measuresPerLine: 1, capo: 0, title: '' });
        add('tabToText', cols, t, { beatsPerMeasure: 6, measuresPerLine: 3 });
        add('tabToText', cols, t, { beatsPerMeasure: 1, measuresPerLine: 1.5 });
        if (cols.length) textos.push(C.tabToText(cols, t));
      }
    }
  }
  const col = (start, positions, duration = 1) => ({ start, duration, midis: positions.map((p) => p.midi), positions, missing: [] });
  const pos = (string, fret) => ({ string, fret, midi: g.strings[string] + fret });
  const raras = [
    [col(0, [pos(0, 12), pos(1, 10)]), col(0.25, [pos(0, 0)]), col(0.5, [pos(5, 22), pos(2, 1)])],
    [col(9, [pos(3, 3)]), col(0, [pos(2, 2)]), col(4.0000001, [pos(1, 1)])],
    [col(0, [pos(0, 3)]), col(17, [pos(5, 3)])],
    [col(-2, [pos(0, 1)]), col(1, [pos(0, 2)])],
    [col(0.1, [pos(4, 2.5)]), col(1.3, [pos(4, 1e-7)]), col(2, [pos(4, -0)]), col(3, [pos(4, 123456)]), col(3.5, [pos(3, 1e21), pos(2, 2.5e-8)])],
    [col(0, [])],
    [col(0, [{ string: 9, fret: 4, midi: 1 }])],
  ];
  for (const r of raras) {
    add('tabToText', r, g);
    add('tabToText', r, g, { beatsPerMeasure: 3, capo: 7 });
    add('tabToText', r, C.tuningById('bass'), { measuresPerLine: 2 });
  }
  add('tabToText', [], g);
  add('tabToText', [], g, { title: 'Nada', capo: 1 });
  add('tabToText', raras[0], { id: 'x', label: 'Sin nombres', instrument: 'guitar', strings: [40, 45], names: ['E'], frets: 12 });
  add('tabToText', raras[0], { id: 'x', label: 'Nombres largos', instrument: 'guitar', strings: [40, 45, 50], names: ['Mi', 'La♯', 'Ré😀'], frets: 12 });
  add('tabToText', raras[0], { id: 'x', label: 'Vacío', instrument: 'guitar', strings: [], names: [], frets: 12 });
  add('tabToText', raras[2], g, { beatsPerMeasure: -4 });
  add('tabToText', raras[3], g, { beatsPerMeasure: -4 });

  // Lectura de tablaturas.
  const e6 = [
    'e|-----0-----|-----3-----|',
    'B|---1---1---|---0---0---|',
    'G|-0-------0-|-0-------0-|',
    'D|-----------|-----------|',
    'A|-3---------|-----------|',
    'E|-----------|-3---------|',
  ].join('\n');
  const leer = [
    e6,
    e6.replace(/\n/g, '\r\n'),
    `Intro (x2)\n\n${e6}\n\nVerso:\n${e6.replace(/0/g, '12')}\nfin`,
    e6.replace(/^[eBGDAE]\|/gm, ''),
    e6.replace(/^([eBGDAE])\|/gm, '$1:'),
    e6.replace(/^([eBGDAE])\|/gm, '  $1 |'),
    e6.replace(/-1-/g, 'h1p').replace(/-3-/g, '/3\\').replace(/-0-/g, '~0~'),
    'G|--0--2--4--5--|\nD|--------------|\nA|--------------|\nE|--0--3--------|',
    'G|--0--2--4--5--|\nD|--------------|\nA|--------------|\nE|--0--3--------|\nB|---------7----|',
    '|--0--2--|\n|--1-----|\n|-----3--|',
    Array.from({ length: 7 }, (_, i) => `|--${i}--${i + 1}--|`).join('\n'),
    Array.from({ length: 8 }, (_, i) => `--${i}--10--`).join('\n'),
    e6 + '\n\n' + e6.split('\n').slice(0, 4).join('\n') + '\n\n' + e6,
    'e|--10--11--12--|--|---0---|\nB|--------------|--|-------|\nG|--------------|--|-------|\nD|--------------|--|-------|\nA|--------------|--|-------|\nE|--------------|--|--007--|',
    'e|-0-0-0-0-0-0-0-0-0-0-0-0-0-0-0-0-0-0-0-0-|\nB|----------------------------------------|\nG|----------------------------------------|\nD|----------------------------------------|\nA|----------------------------------------|\nE|----------------------------------------|',
    'e||----5----||\nB||---------||\nG||---------||\nD||---------||\nA||---------||\nE||---------||',
    'e|---😀---5---|\nB|---------6---|\nG|--7----------|\nD|-------------|\nA|-------------|\nE|-------------|',
    ' e|--3----|\n\u0085B|--3----|\n﻿G|--3----|\n D|--3----|\nA|---3---|\nE|---3---|',
    'e|-------|\nB|-------|\nG|-------|\nD|-------|\nA|-------|\nE|-------|',
    'hola, esto no es una tablatura\nni esto -- tampoco',
    '',
    '----\n----',
    'e|-1-|\nB|-2-|',
    'Bb|--1--2--|\nF#|--3----|\nC|---4---|\nAb|-5-----|',
    'x|---3---|\ny|---4---|\nz|---5---|\nw|---6---|',
    'e|-3--|-5-|--7-|\nB|-------|-----|\nG|-0---0---0|',
    '1|--1--|\n2|--2--|\n3|--3--|\n4|--4--|\n5|--5--|\n6|--6--|',
    'e|--12345678901234567890--|\nB|------------------------|\nG|------------------------|\nD|------------------------|\nA|------------------------|\nE|------------------------|',
    ...textos,
  ];
  for (const t of leer) {
    add('parseTabText', t);
    add('parseTabText', t, C.tuningById('ukulele'));
    add('parseTabText', t, C.tuningById('guitar-dropd'));
  }
  add('parseTabText', e6, { id: 'x', label: 'Seis', instrument: 'guitar', strings: [1, 2, 3, 4, 5, 6], names: ['a', 'b', 'c', 'd', 'e', 'f'], frets: 5 });
  return casos;
};
