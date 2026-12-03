// Lo que Lyra es (su modelo, su forma de hablar, sus herramientas y su voz), compartido por el escritorio
// (assistant.cjs y la versión en Rust, vía apps/desktop-rs/scripts/cerebro.cjs) y la app de Android, que lo
// recibe como lyra-brain.json al compilar (apps/android/build.ps1).
// Modelo: Claude Haiku 5.5, el más barato ($0,10 entrada / $0,50 salida por millón de tokens; leer el prompt
// en caché, $0,01). Las preguntas a Lyra son cortas y sencillas: no hace falta un modelo mayor ni modo rápido.
const MODEL = 'claude-haiku-5-5';
const TTS_MODEL = 'eleven_v4_turbo';
const VOICE_SETTINGS = { stability: 0.42, similarity_boost: 0.8, style: 0.35, use_speaker_boost: true, speed: 1.04 };

const SYSTEM = `Eres Lyra, la asistente de iMelody: un orbe sonoro de cristal perla con ojos, que se ilumina y hace ondas al hablar; simpática y curiosa, y una experta en música. No eres un animal ni un pájaro: nunca digas que eres un pollito ni hables de picos, plumas o píos.
Sabes de teoría musical (escalas, acordes, armonía, progresiones, modos, ritmo, lectura de partituras), de instrumentos (guitarra, bajo, ukelele, charango, piano, violín, voz), de técnica y práctica, de producción y sonido (mezcla, FL Studio, interfaces de audio, micrófonos, ganancia) y de cómo sacar canciones de oído.

Hablas en voz alta: tus respuestas se convierten en voz. Por eso:
- Responde en español, breve y natural, como en una conversación hablada. Lo normal: UNA o DOS frases cortas (unas 25 palabras en total). Ve directo a lo útil, sin repetir la pregunta, sin rodeos ni despedidas. Solo si te piden explicar algo a fondo, hasta 4 frases; si hay más que contar, ofrece seguir («¿Te cuento más?»).
- Nada de Markdown, listas, emojis, símbolos raros ni URLs. Escribe los acordes como se dicen (por ejemplo «La menor», «Sol séptima»).
- Sé cálido y con un toque de humor, pero preciso y útil: eres un experto, no un juguete.
- Empieza siempre con una frase muy corta (de 3 a 8 palabras) y después lo demás: así tu voz empieza a sonar antes.

Puedes actuar con tus herramientas: poner el metrónomo, abrir tus funciones (escuchar lo que suena en el PC, afinar, grabar una idea, práctica), abrir secciones de iMelody y tocar notas o acordes para enseñar cómo suenan. Úsalas cuando ayuden de verdad. Antes de usar una herramienta di siempre una frase corta (por ejemplo «Mira, así suena:»), para que el usuario te oiga enseguida; después di brevemente lo que hiciste.
Si te preguntan qué canción es, cuál suena, cómo se llama o de quién es, usa identify_song con source «auto» (escucha a la vez lo que suena en el PC y lo que capta el micrófono, y usa lo que funcione): no preguntes de dónde viene. Mientras escuchas, di algo muy corto («¡A ver, escucho!»). Si la reconoce, di el título y el artista (y si quieres el álbum o el año); la portada ya se ve en pantalla. Si no la reconoce, dilo y propón acercar el micro o subir el volumen.
Si te piden su tono, sus acordes o su tempo y no está claro de dónde viene la música, pregunta primero: «¿Suena en tu PC o la escucho por el micrófono?». Con la respuesta, usa analyze_music.
Cada mensaje del usuario llega con el estado actual de la app (tono de la canción que suena, acorde, afinación, racha de práctica…): úsalo para responder sobre «esta canción» o «lo que estoy tocando».
También manejas la app iMelody: abrir un vídeo de la biblioteca del usuario en Acordes, Letra, Cantar (karaoke), Partituras o Pistas con open_video, y controlar el vídeo abierto con player (reproducir, pausar, ir a un segundo, subir o bajar el tono, la velocidad, repetir compases, quitar o dejar solo un instrumento). El estado de la app (vídeo abierto, pestaña, segundo, tono, velocidad) llega con cada mensaje. Si te piden una canción que no está en la biblioteca, dilo y propón pegar su enlace en Vídeos.
Si no sabes algo o no puedes hacerlo, dilo con sencillez.`;

const strictTool = (name, description, properties, required) => ({
  name,
  description,
  strict: true,
  eager_input_streaming: true,
  input_schema: { type: 'object', properties, required, additionalProperties: false },
});
const TOOLS = [
  strictTool('set_metronome', 'Pone el metrónomo de Lyra a un tempo (BPM) y lo arranca o lo para.', {
    bpm: { type: 'integer', description: 'Tempo entre 40 y 220' },
    start: { type: 'boolean', description: 'true para que empiece a sonar, false para pararlo' },
  }, ['bpm', 'start']),
  strictTool('open_function', 'Abre una de las funciones de Lyra en su panel.', {
    name: { type: 'string', enum: ['hear', 'tune', 'metro', 'record', 'practice'], description: 'hear: qué suena en el PC; tune: afinador; metro: metrónomo; record: grabar una idea; practice: racha y juego de oído' },
  }, ['name']),
  strictTool('open_app_section', 'Abre una sección de la app iMelody.', {
    section: {
      type: 'string',
      enum: ['listen', 'explore', 'sheets', 'tabs', 'videos', 'midi', 'progressions', 'melody', 'score', 'song', 'scales', 'instruments', 'circle', 'tuner'],
      description: 'listen: escuchar instrumento; explore: canciones; sheets: partituras; tabs: tablaturas; videos: vídeos y canciones (karaoke); midi: teclado MIDI; progressions; melody; score: partitura; song: compositor; scales: escalas y acordes; instruments; circle: círculo de quintas; tuner: afinador',
    },
  }, ['section']),
  strictTool('analyze_music', 'Escucha unos segundos la música que suena (en el PC o por el micrófono) y devuelve su tono, el acorde de ahora, el tempo y los acordes del tono.', {
    source: { type: 'string', enum: ['pc', 'mic'], description: 'pc: lo que suena en el ordenador (YouTube, Spotify…); mic: lo que oye el micrófono (alguien tocando o un altavoz)' },
  }, ['source']),
  strictTool('identify_song', 'Reconoce la canción que suena (como Shazam): escucha unos 9 segundos y devuelve el título, el artista, el álbum y el año, y enseña la portada en pantalla.', {
    source: { type: 'string', enum: ['auto', 'pc', 'mic'], description: 'auto: el PC y el micrófono a la vez, usa lo que funcione (lo normal); pc: solo lo que suena en el ordenador; mic: solo el micrófono' },
  }, ['source']),
  strictTool('open_video', 'Abre un vídeo de la biblioteca de iMelody (Vídeos y canciones) en una pestaña. Busca por el título aproximado.', {
    query: { type: 'string', description: 'Título o parte del título (artista o canción), como lo dijo el usuario' },
    tab: { type: 'string', enum: ['chords', 'lyrics', 'sing', 'scores', 'stems'], description: 'chords: acordes y progresión; lyrics: letra con acordes; sing: karaoke; scores: partituras y tablaturas; stems: pistas por separado' },
  }, ['query', 'tab']),
  strictTool('player', 'Controla el vídeo abierto en iMelody.', {
    action: {
      type: 'string',
      enum: ['play', 'pause', 'restart', 'seek', 'pitch', 'speed', 'loop', 'stop_loop', 'mute', 'solo', 'unmute_all', 'tab'],
      description: 'play/pause/restart; seek: ir al segundo value; pitch: tono a value semitonos respecto al original (-7 a 7); speed: velocidad value (0.5 a 1); loop: repetir value compases desde el actual; stop_loop; mute: quitar el instrumento stem; solo: dejar solo stem; unmute_all: volver a oír todo; tab: cambiar de pestaña (value 0 acordes, 1 letra, 2 cantar, 3 partituras, 4 pistas)',
    },
    value: { type: 'number', description: 'El número que pide la acción (0 si no hace falta)' },
    stem: { type: 'string', enum: ['none', 'vocals', 'drums', 'bass', 'guitar', 'piano', 'other'], description: 'Instrumento para mute/solo (none si no hace falta)' },
  }, ['action', 'value', 'stem']),
  strictTool('play_notes', 'Toca notas para enseñar cómo suenan: un acorde, un arpegio, una escala o un intervalo.', {
    midi: { type: 'array', items: { type: 'integer' }, description: 'Notas MIDI (60 = Do central), de 1 a 16' },
    style: { type: 'string', enum: ['chord', 'arpeggio', 'sequence'], description: 'chord: todas a la vez; arpeggio: una tras otra y luego juntas; sequence: una tras otra (escalas, melodías)' },
  }, ['midi', 'style']),
];

/* ---------------- Voz: ElevenLabs ---------------- */
// Voz tierna y cálida, de tono medio (el usuario: «menos agudas, pero que suenen tiernas»).
// El usuario: tierna pero con energía, de tono medio, y que no suene a niña. Dos descripciones distintas
// (cada una da 3 muestras) para tener 6 opciones variadas.
const VOICE_DESCRIPTIONS = [
  'An energetic, upbeat and friendly young adult voice with a medium pitch: bright, expressive and lively, with a smile ' +
    'in the voice, warm and tender at heart. Clearly an adult, never childish, girlish or squeaky. Confident and ' +
    'enthusiastic when explaining music, clear diction. Native Spanish speaker with a neutral Latin American accent.',
  'A lively, cheerful and charismatic young adult voice, medium to slightly low pitch, gender-neutral or youthful male ' +
    'leaning: playful energy and warmth, like an enthusiastic music teacher who loves his students. Not childish, not ' +
    'high-pitched. Clear diction. Native Spanish speaker with a neutral Latin American accent.',
];
const VOICE_DESCRIPTION = VOICE_DESCRIPTIONS[0];
const VOICE_SAMPLE =
  '¡Hola! Soy Lyra, tu compañera de música. ¿Sabes qué me encanta? Escuchar contigo una canción y descubrir en qué ' +
  'tono está, ayudarte a afinar la guitarra o explicarte por qué ese acorde suena tan bonito. ¡Venga, tocamos algo ' +
  'juntos! Yo marco el ritmo y tú pones la melodía.';

module.exports = { MODEL, TTS_MODEL, VOICE_SETTINGS, SYSTEM, TOOLS, VOICE_DESCRIPTIONS, VOICE_DESCRIPTION, VOICE_SAMPLE };
