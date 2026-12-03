// Casos de paridad de score/xml, score/musicxml y score/perform.
import fs from 'node:fs';

const fixture = (f) => fs.readFileSync(new URL(`../../../core/src/score/__fixtures__/${f}`, import.meta.url), 'utf8');

export const extra = {
  // serializeXml(parseXml(texto)): así el orden de los atributos es el del documento (el JSON de los
  // argumentos en Rust no conserva el orden de las claves).
  xmlRoundTrip: (C) => (src, decl) => C.serializeXml(C.parseXml(src), decl),
  // expressiveTempo devuelve una función: se evalúa en varias negras.
  expressiveTempoAt: (C) => (score, beats) => {
    const s = typeof score === 'string' ? C.parseMusicXml(score) : score;
    const f = C.expressiveTempo(s);
    return beats.map((b) => f(b));
  },
  // performScore con un reloj sencillo: negra a bpm fijo, o dividido por expressiveTempo.
  performScoreAt: (C) => (score, opts = {}) => {
    const s = typeof score === 'string' ? C.parseMusicXml(score) : score;
    const spb = 60 / (opts.bpm ?? 120);
    const f = C.expressiveTempo(s);
    const secAt = opts.clock === 'expressive' ? (b) => (b * spb) / f(b) : (b) => b * spb;
    return C.performScore(s, { ...opts, secAt });
  },
};

const HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n';
const doc = (inner, { list = '<part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>', pre = '' } = {}) =>
  `${HEAD}<score-partwise version="4.0">${pre}${list}${inner}</score-partwise>`;
const note = (step, oct, dur, { staff = 1, voice = staff, alter = 0, extra = '', after = '' } = {}) =>
  `<note>${extra}<pitch><step>${step}</step>${alter ? `<alter>${alter}</alter>` : ''}<octave>${oct}</octave></pitch><duration>${dur}</duration><voice>${voice}</voice><staff>${staff}</staff>${after}</note>`;
const chord = (step, oct, dur, o = {}) => note(step, oct, dur, { ...o, extra: '<chord/>' + (o.extra ?? '') });
const rest = (dur, staff = 1) => `<note><rest/><duration>${dur}</duration><voice>${staff}</voice><staff>${staff}</staff></note>`;
const attrs = (s) => `<attributes>${s}</attributes>`;
const dir = (types, { sound = '', staff = '', offset = '' } = {}) =>
  `<direction>${types.map((t) => `<direction-type>${t}</direction-type>`).join('')}${offset ? `<offset>${offset}</offset>` : ''}${staff ? `<staff>${staff}</staff>` : ''}${sound}</direction>`;

/** Piano a dos manos con matices, reguladores, pedal, rit., ligadura, articulaciones y calderón. */
const PIANO = doc(
  `<part id="P1">
  <measure number="1">${attrs('<divisions>2</divisions><key><fifths>-1</fifths><mode>minor</mode></key><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef>')}
    ${dir(['<metronome><beat-unit>quarter</beat-unit><per-minute>96</per-minute></metronome>'], { sound: '<sound tempo="96"/>' })}
    ${dir(['<dynamics><p/></dynamics>'], { staff: 1 })}
    ${dir(['<pedal type="start"/>'], { staff: 2 })}
    ${note('A', 4, 2, { after: '<notations><articulations><staccato/></articulations></notations>' })}${note('B', 4, 2, { alter: -1 })}${note('C', 5, 2, { after: '<notations><articulations><accent/></articulations></notations>' })}${note('D', 5, 2, { after: '<notations><articulations><tenuto/></articulations></notations>' })}
    <backup><duration>8</duration></backup>
    ${note('D', 3, 8, { staff: 2 })}${chord('F', 3, 8, { staff: 2 })}${chord('A', 3, 8, { staff: 2 })}
  </measure>
  <measure number="2">
    ${dir(['<wedge type="crescendo"/>'])}
    ${note('E', 5, 4, { extra: '<tie type="start"/>' })}
    ${note('E', 5, 2, { extra: '<tie type="stop"/>' })}${note('F', 5, 2)}
    <backup><duration>8</duration></backup>
    ${note('A', 2, 4, { staff: 2 })}${chord('E', 3, 4, { staff: 2 })}${chord('C', 4, 4, { staff: 2, alter: 1 })}${note('A', 2, 4, { staff: 2 })}
    ${dir(['<wedge type="stop"/>'], { offset: '-2' })}
    ${dir(['<pedal type="change"/>'], { staff: 2 })}
  </measure>
  <measure number="3">
    ${dir(['<dynamics><f/></dynamics>'])}
    ${dir(['<words>poco rit.</words>'])}
    ${note('G', 5, 2, { extra: '<grace slash="yes"/>' }).replace('<duration>2</duration>', '')}
    ${note('F', 5, 2)}${note('E', 5, 2, { after: '<notations><articulations><strong-accent/></articulations></notations>' })}${note('D', 5, 4)}
    <backup><duration>8</duration></backup>
    ${note('B', 2, 8, { staff: 2, alter: -1 })}${chord('F', 3, 8, { staff: 2 })}${chord('D', 4, 8, { staff: 2 })}${chord('B', 3, 8, { staff: 2, alter: -1 })}
    ${dir(['<pedal type="stop"/>'], { staff: 2 })}
  </measure>
  <measure number="4">
    ${dir(['<words>a tempo</words>'])}
    ${dir(['<dynamics><sfz/></dynamics>'])}
    ${dir(['<wedge type="diminuendo"/>'])}
    ${note('C', 5, 2, { alter: 1 })}${note('A', 4, 6, { after: '<notations><fermata/></notations>' })}
    <backup><duration>8</duration></backup>
    ${note('A', 2, 8, { staff: 2 })}${chord('A', 3, 8, { staff: 2 })}
  </measure>
  </part>`,
  { pre: '<work><work-title>Balada &amp; prueba</work-title></work><identification><creator type="composer">Anónimo &lt;y&gt; otros</creator><creator type="lyricist">Nadie</creator></identification>' },
);

/** Dos partes (violín y bajo), cambios de compás, armadura y divisiones, forward, voces, anacrusa. */
const DUO = doc(
  `<part id="V">
  <measure number="0" implicit="yes">${attrs('<divisions>4</divisions><key><fifths>2</fifths><mode>major</mode></key><time><beats>3</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef>')}
    ${note('A', 4, 4)}
  </measure>
  <measure number="1">${note('D', 5, 4)}${note('F', 5, 4, { alter: 1 })}${note('A', 5, 4)}</measure>
  <measure number="2">${attrs('<divisions>8</divisions><time><beats>2+3</beats><beat-type>8</beat-type></time>')}
    ${note('G', 5, 4)}${note('F', 5, 4, { alter: 1 })}${note('E', 5, 12)}
  </measure>
  <measure number="3">${attrs('<time symbol="common"><beats>4</beats><beat-type>4</beat-type></time><key><fifths>-3</fifths></key>')}
    ${dir(['<metronome><beat-unit>half</beat-unit><beat-unit-dot/><per-minute>40</per-minute></metronome>'])}
    ${note('E', 5, 8, { alter: -1, voice: 1 })}${note('D', 5, 8, { voice: 1 })}
    <backup><duration>16</duration></backup>
    <forward><duration>8</duration></forward>
    ${note('B', 4, 8, { voice: 2, alter: -1 })}
  </measure>
  <measure number="4">${note('C', 5, 32)}${rest(0)}</measure>
  </part>
  <part id="B">
  <measure number="0" implicit="yes">${attrs('<divisions>1</divisions><time><beats>3</beats><beat-type>4</beat-type></time><clef><sign>F</sign><line>4</line></clef>')}${rest(1)}</measure>
  <measure number="1">${note('D', 3, 3)}</measure>
  <measure number="2">${attrs('<time><beats>5</beats><beat-type>8</beat-type></time>')}${note('A', 2, 2)}${note('A', 2, 0.5)}</measure>
  <measure number="3">${note('G', 2, 4, { alter: '-0.6' })}</measure>
  <measure number="4">${note('C', 3, 2)}${note('C', 2, 2)}</measure>
  <measure number="5">${note('C', 3, 4)}</measure>
  </part>`,
  { list: '<part-list><score-part id="V"><part-name>Violín</part-name></score-part><score-part id="B"><part-name></part-name></score-part></part-list>', pre: '<movement-title>  Dúo  </movement-title>' },
);

/** Compás mal leído (escrito 4/4, suena 3/4): se corrige. */
const WRONG_METER = doc(
  `<part id="P1">${Array.from({ length: 8 }, (_, i) => `<measure number="${i + 1}">${i === 0 ? attrs('<divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time>') : ''}${note('C', 4 + (i % 2), 1)}${note('E', 4, 1)}${note('G', 4, 1)}</measure>`).join('')}</part>`,
);
/** Igual pero con un 5/8 que no cabe en negras enteras. */
const WRONG_METER_8 = doc(
  `<part id="P1">${Array.from({ length: 6 }, (_, i) => `<measure>${i === 0 ? attrs('<divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time>') : ''}${note('D', 4, 2)}${note('F', 4, 3)}</measure>`).join('')}</part>`,
);
/** Compás que suena casi a 3/4 (2,95 negras): se redondea a octavos. */
const FUZZY_METER = doc(
  `<part id="P1">${Array.from({ length: 7 }, (_, i) => `<measure>${i === 0 ? attrs('<divisions>20</divisions><time><beats>4</beats><beat-type>4</beat-type></time>') : ''}${note('A', 4, 20)}${note('B', 4, 20)}${note('C', 5, i % 3 ? 19 : 18)}</measure>`).join('')}</part>`,
);
/** Tempos con sound suelto, sound dynamics, palabras varias, matices raros, offset y divisiones 0. */
const MARKS = doc(
  `<part id="P1">
  <measure>${attrs('<divisions>4</divisions><staves>1</staves>')}<sound tempo="72"/><sound tempo="0"/>
    ${dir(['<words>Rall. molto</words>', '<words>cresc.</words>'], { sound: '<sound dynamics="100"/>' })}
    ${dir(['<words>A TEMPO</words>'], { offset: '2' })}
    ${dir(['<words>accelerando</words>'])}${dir(['<words>decresc.</words>'])}${dir(['<words>dim.</words>'])}${dir(['<words>stringendo</words>'])}${dir(['<words>Tempo I</words>'])}${dir(['<words>morendo</words>'])}${dir(['<words>pirit</words>'])}${dir(['<words>expressivo</words>'])}
    ${dir(['<dynamics><mf/><fp/><other-dynamics>x</other-dynamics></dynamics>'], { sound: '<sound dynamics="200"/>' })}
    ${dir(['<dynamics><ffff/></dynamics>'], { sound: '<sound dynamics="0"/>', staff: '2' })}
    ${dir([], { sound: '<sound dynamics="70" tempo="abc"/>' })}
    ${dir(['<wedge type="continue"/>', '<pedal type="sostenuto"/>', '<pedal type="stop"/>'])}
    ${note('C', 4, 16)}
  </measure>
  <measure>${dir(['<metronome><beat-unit>eighth</beat-unit><per-minute>132</per-minute></metronome>'])}${note('D', 4, 16)}</measure>
  <measure>${dir(['<metronome><beat-unit>whole</beat-unit><per-minute>0</per-minute></metronome>'])}<sound tempo="1e2"/>${note('E', 4, 8)}</measure>
  <measure>${attrs('<divisions>0</divisions>')}${note('F', 4, 4)}</measure>
  </part>`,
);
/** Partitura sin notas, sin partes y con créditos como título. */
const CREDITS = doc('<part id="P1"><measure number="1"/><measure number="2"/></part>', {
  pre: '<credit page="1"><credit-words>Op</credit-words></credit><credit page="1"><credit-words> Sonata en Do </credit-words></credit>',
});
const NO_PARTS = doc('', { pre: '<credit><credit-words>ab</credit-words></credit>' });

/** Páginas para unir y reparar (lectura de PDF). */
const page = (measures, { key = '<key><fifths>2</fifths></key>', clef = '<clef><sign>G</sign><line>2</line></clef>', implicit = false } = {}) =>
  doc(
    `<part id="P1">${measures
      .map((m, i) => `<measure number="${i + 1}"${implicit && i === 0 ? ' implicit="yes"' : ''}>${i === 0 ? attrs(`<divisions>1</divisions>${key}<time><beats>4</beats><beat-type>4</beat-type></time>${clef}`) : ''}${m}</measure>`)
      .join('')}</part>`,
  );
const P1 = page([note('F', 4, 4), note('C', 5, 2) + note('B', 4, 2)], { implicit: true });
const P2 = page([note('F', 4, 2) + note('G', 4, 2), note('C', 5, 4)], { key: '' });
const P3 = page([note('A', 3, 4) + `<note><pitch><step>F</step><octave>3</octave></pitch><duration>4</duration><accidental>natural</accidental></note>`, attrs('<clef><sign>F</sign><line>4</line><clef-octave-change>-1</clef-octave-change></clef>') + note('B', 2, 4)], { key: '', clef: '<clef><sign>F</sign><line>4</line></clef>' });
const P4 = page([note('C', 4, 4) + `<note><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><accidental>sharp</accidental></note><note><pitch><step>G</step><octave>4</octave></pitch><duration>4</duration><accidental>flat-flat</accidental></note><note><pitch><step>D</step><alter>1</alter><octave>4</octave></pitch><duration>4</duration><accidental>natural</accidental></note>`], {
  key: '<key><fifths>-4</fifths></key>',
  clef: '<clef><sign>C</sign><line>3</line></clef>',
});
const P5 = page([note('C', 4, 4)], { key: '<key><fifths>-2</fifths></key>', clef: '<clef><sign>percussion</sign></clef>' });
const P6 = page([note('C', 4, 4) + `<note><pitch><step>H</step><octave>4</octave></pitch><duration>4</duration><accidental>constructor</accidental></note>`], { key: '', clef: '<clef><sign>C</sign><line>4</line></clef>' });
const P7 = page([note('C', 4, 4)], { key: '', clef: '<clef><sign>C</sign><line>2.5</line></clef>' });
const P8 = page([note('C', 4, 4)], { key: '', clef: '<clef><sign>C</sign><line>2.25</line></clef>' });
const TWO_STAFF = page([note('C', 4, 4) + note('C', 3, 4, { staff: 2 })], { key: '', clef: '<staves>2</staves><clef number="2"><sign>F</sign><line>4</line></clef>' });
const NO_ATTRS = doc(`<part id="P1"><measure number="1">${note('F', 4, 4)}</measure><measure>${note('C', 4, 4)}</measure></part><part id="P2"><measure>${note('B', 4, 4)}</measure></part>`);

/** XML de prueba del analizador. */
const XMLS = [
  '<a/>',
  '<a></a>',
  '<a x="1" y=\'2\' z = "3 &amp; &lt;4&gt;"/>',
  '<?xml version="1.0"?><!-- c --><root a="&quot;q&quot;">  hola &amp; <b>x</b> adiós <![CDATA[<raw & stuff>]]> fin </root>',
  '<!DOCTYPE x [<!ENTITY e "v"> <!ELEMENT a (b)>]><r>&e; &#65;&#x42;&#X43; &#x1F3B5; &unknown; &amp;amp; & alone &#xZZ;</r>',
  '<r>&constructor; &toString; &__proto__; &hasOwnProperty; &valueOf; &Amp; &AMP;</r>',
  '<r __proto__="x" constructor="y" b="1" 2="dos" a="3" 10="diez" 01="cero"/>',
  '<r a="1" a="2" b=\'>\' c="a>b"/>',
  '<r><a><b/></a><a/>texto<c d="e"/></r>tras',
  '<r\n  a="1"\tb="2"\n/>',
  '<r>  espacios ﻿</r>',
  '<r>sin cerrar',
  '<r></s>',
  '<r><a></r>',
  '</r>',
  '<r></r></#document>',
  '',
  'solo texto',
  '<!-- solo comentario -->',
  '<r a="sin cerrar>',
  '<r><!-- comentario sin cerrar',
  '<r><![CDATA[sin cerrar',
  '<r><? pi sin cerrar',
  '<r>&#1114112;</r>',
  '<r>&#1114111;&#0;</r>',
  '<r>&#99999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999999;</r>',
  '<r>< a/></r>',
  '<><r/>',
  '<r/><s/>',
  '<r a=1 b="2"/>',
  '<r>ñandú 𝄞 &lt;</r>',
  '<r> </ r >',
  '<r a="&apos;&#39;">&apos;&quot;&gt;</r>',
  '<r> x\u0085</r>',
];

export default (C) => {
  const casos = [];
  const add = (...c) => casos.push(c);

  /* --- xml --- */
  for (const x of XMLS) {
    add('parseXml', x);
    add('xmlRoundTrip', x);
    add('xmlRoundTrip', x, false);
  }
  const nodo = C.parseXml('<r><a k="v">uno</a><b/><a>  dos  </a><c><a/></c></r>');
  for (const name of ['a', 'b', 'c', 'z']) {
    add('child', nodo, name);
    add('childrenOf', nodo, name);
    add('textOf', nodo, name);
  }
  add('child', undefined, 'a');
  add('childrenOf', undefined, 'a');
  add('textOf', undefined, 'a');
  add('serializeXml', nodo);
  add('serializeXml', nodo, false);
  add('serializeXml', { name: 'x', attrs: { a: '"&<>\'' }, children: [{ name: 'y', attrs: {}, children: [], text: '  t<&>"  ' }], text: ' ' });
  add('serializeXml', { name: 'x', attrs: {}, children: [], text: ' 　' }, false);

  /* --- musicxml --- */
  add('DYNAMIC_LEVEL');
  const bach = fixture('bach-minuet-g-minor.musicxml');
  const violin = fixture('pz-violin-1.musicxml');
  const docs = [PIANO, DUO, WRONG_METER, WRONG_METER_8, FUZZY_METER, MARKS, CREDITS, NO_PARTS, P1, P2, P3, P4, P5, P6, P7, P8, TWO_STAFF, NO_ATTRS, bach, violin];
  for (const d of docs) add('parseMusicXml', d);
  add('parseMusicXml', C.parseXml(DUO));
  add('parseMusicXml', '<score-timewise/>');
  add('parseMusicXml', '<score/>');
  add('parseMusicXml', '<score-partwise');
  add('parseMusicXml', '<score-partwise><part><measure><note><pitch><step>X</step><alter>0.5</alter><octave>a</octave></pitch><duration> 0x10 </duration></note><note><pitch/><duration>.5e1</duration><staff>0b11</staff><voice></voice></note><note><unpitched/><duration>-Infinity</duration></note><note><pitch><step>B</step><alter>-0.5</alter><octave>+3</octave></pitch><duration>1_0</duration></note></measure></part></score-partwise>');
  add('parseMusicXml', '<score-partwise><part><measure><attributes><time><beats>3+2+</beats><beat-type>8</beat-type></time></attributes><note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration></note></measure><measure><attributes><time><beats>1.1+2.2</beats><beat-type>0o10</beat-type></time><divisions>1e1</divisions></attributes><note><pitch><step>C</step><octave>4</octave></pitch><duration>3</duration></note></measure></part></score-partwise>');

  add('mergeMusicXml', [P1, P2]);
  add('mergeMusicXml', [P1, P2, P3, DUO]);
  add('mergeMusicXml', [DUO, P1]);
  add('mergeMusicXml', [NO_PARTS, P1]);
  add('mergeMusicXml', [P1]);
  add('mergeMusicXml', []);
  add('mergeMusicXml', [P1, '<r>']);
  add('mergeMusicXml', [bach, violin]);

  const pages = [P1, P2, P3, P4, P5, P6, P7, P8, TWO_STAFF, NO_ATTRS, DUO];
  for (const treble of [undefined, false, true]) {
    const o = treble === undefined ? undefined : { treble };
    add('repairOmrPages', pages.slice(0, 5), o);
    add('repairOmrPages', [P2, P3], o);
    add('repairOmrPages', [P3, P2, P1], o);
    add('repairOmrPages', [P4], o);
    add('repairOmrPages', [P5, P4], o);
    add('repairOmrPages', [P6], o);
    add('repairOmrPages', [P7], o);
    add('repairOmrPages', [P8], o);
    add('repairOmrPages', [TWO_STAFF, P2], o);
    add('repairOmrPages', [NO_ATTRS], o);
    add('repairOmrPages', [P1, NO_ATTRS], o);
    add('repairOmrPages', [DUO, P2], o);
    add('repairOmrPages', [violin], o);
  }
  add('repairOmrPages', [], { treble: true });
  add('repairOmrPages', [P1, 'mal'], { treble: true });

  for (const d of [PIANO, DUO, CREDITS, WRONG_METER]) {
    add('prepareForDisplay', d, 'Título <nuevo>', null);
    add('prepareForDisplay', d, '', { beats: 3, beatType: 4 });
    add('prepareForDisplay', d, 'X', { beats: 2.5, beatType: 1e21 });
  }
  add('prepareForDisplay', doc('<part id="P1"/>', { pre: '<work><work-title> </work-title></work>' }), 'T', null);
  add('prepareForDisplay', '<a', 'T', null);

  /* --- perform --- */
  const scores = [PIANO, DUO, WRONG_METER, MARKS.replace('<divisions>0</divisions>', '<divisions>2</divisions>'), CREDITS, P1, TWO_STAFF, bach, violin];
  const beats = [-1, 0, 0.5, 1, 3.99, 4, 7.5, 8, 9, 11, 12, 13.5, 14, 15, 15.9, 16, 20, 50, 100];
  for (const s of scores) add('expressiveTempoAt', s, beats);
  add('expressiveTempoAt', { title: '', composer: '', parts: [], measures: [], meterCorrected: false }, [0, 1]);

  const optsList = [undefined, { bpm: 90 }, { clock: 'expressive', bpm: 72 }, { pedal: 'auto' }, { pedal: 'off', humanize: 0 }, { humanize: 0.5, parts: [0] }, { parts: [1] }, { parts: [] }, { pedal: 'score', humanize: 2, clock: 'expressive' }];
  for (const s of scores) for (const o of optsList) add('performScoreAt', s, o);
  // Piano sin pedal escrito: pedal automático por armonías del bajo.
  const sinPedal = PIANO.replace(/<direction><direction-type><pedal[^]*?<\/direction>/g, '');
  for (const o of optsList.slice(0, 5)) add('performScoreAt', sinPedal, o);
  // Partitura como objeto, con marcas en varios pentagramas y sin marcas en la parte.
  const sc = C.parseMusicXml(PIANO);
  const sinMarcas = { ...sc, parts: [{ ...sc.parts[0], name: 'Klavier', staves: 1, marks: [] }, { ...sc.parts[0], id: 'P2', name: 'Flauta', staves: 1 }] };
  add('performScoreAt', sinMarcas, {});
  add('performScoreAt', sinMarcas, { pedal: 'auto', clock: 'expressive' });
  const marcasPorPentagrama = {
    ...sc,
    parts: [
      {
        ...sc.parts[0],
        marks: [
          { start: 0, kind: 'dynamic', value: 0.3, staff: 2 },
          { start: 2, kind: 'cresc', staff: 2 },
          { start: 4.5, kind: 'dynamic', value: 0.9, staff: 2 },
          { start: 6, kind: 'dim' },
          { start: 6, kind: 'dynamic', value: 0.82, sudden: true },
          { start: 9, kind: 'cresc', staff: 1 },
          { start: 30, kind: 'wedge-stop' },
          { start: 8, kind: 'pedal-down' },
          { start: 10, kind: 'pedal-up' },
          { start: 10.5, kind: 'pedal-down' },
          { start: 11, kind: 'rit' },
          { start: 12, kind: 'rit' },
          { start: 14, kind: 'accel' },
        ],
      },
    ],
  };
  add('performScoreAt', marcasPorPentagrama, {});
  add('performScoreAt', marcasPorPentagrama, { clock: 'expressive', pedal: 'auto' });
  add('expressiveTempoAt', marcasPorPentagrama, beats);
  return casos;
};
