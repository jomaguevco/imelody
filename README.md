<p align="center">
  <img src=".github/banner.svg" alt="Imelody: Estudio de composición musical: teoría, acordes, melodías y MIDI" width="100%">
</p>

# 🎵 iMelody

Suite musical completa para **composición de canciones**: teoría musical, escalas y
acordes, círculo de quintas, generación de progresiones y descubrimiento de melodías,
con reproducción de audio y exportación MIDI.

Local por ahora; preparado para crecer a **web** y **móvil** reutilizando el mismo núcleo.

## Arquitectura (monorepo)

```
imelody/
├── packages/
│   ├── core/        @imelody/core — motor de teoría musical (TypeScript puro, 0 deps de plataforma)
│   ├── audio/       @imelody/audio — sonido (Tone.js, instrumentos grabados), entrada MIDI y exportación .mid
│   └── notation/    @imelody/notation — render de partituras (VexFlow)
└── apps/
    ├── studio/      app web (Vite + React)
    └── desktop/     empaquetado de escritorio (Electron → instalador .exe)
```

El paquete **core** no depende de ninguna plataforma, así que funciona igual en
navegador, Electron/Tauri (escritorio) y React Native/Capacitor (móvil). Migrar a
web o móvil más adelante = reutilizar `core`, `audio` y `notation` y cambiar solo la capa de UI.

### Qué hace el `core`

- **Notas e intervalos** con ortografía enarmónica correcta (F♯ ≠ G♭).
- **Escalas y modos**: mayor, menor, los 7 modos griegos, menor armónica/melódica,
  pentatónicas, blues, simétricas (tonos enteros, disminuidas), y más.
- **Acordes**: tríadas, séptimas, novenas/oncenas/trecenas, suspendidos, inversiones,
  cifrado, parseo de símbolos y **reconocimiento de acordes** desde notas.
- **Tonalidad**: armaduras, relativas/paralelas, acordes diatónicos.
- **Círculo de quintas** con tonalidades vecinas y distancia armónica.
- **Análisis funcional**: números romanos, función tonal (T/S/D), armonización de
  melodías, acordes prestados (intercambio modal) y dominantes secundarias.
- **Progresiones**: catálogo por género/estado de ánimo, detección de cadencias y
  sugerencia del siguiente acorde.
- **Melodías**: generación reproducible (con semilla) sobre escala+progresión, con
  control de contorno y densidad, y desarrollo de motivos (transposición, inversión,
  retrogradación, aumentación).
- **Modelo de canción**: secciones, arreglo (con repeticiones), tempo, compás,
  derivación de progresión por sección y serialización a JSON.

## Cómo ejecutar

Requiere **Node ≥ 20**.

```bash
npm install            # instala todo el monorepo
npm run dev            # arranca la app studio en http://localhost:5173
```

Otros comandos útiles:

```bash
npm test                              # tests del core (vitest)
npm run build                         # compila todos los paquetes y la app web
npm run build --workspace packages/core
```

### App de escritorio e instalador .exe (Windows)

El paquete `apps/desktop` envuelve la app web en **Electron** y genera un
**instalador `.exe`** (NSIS) con accesos directos en escritorio y menú inicio.

```bash
npm run desktop        # compila la web y abre la app de escritorio (para probar)
npm run dist           # compila la web y genera el instalador en apps/desktop/release/
```

El instalador queda en `apps/desktop/release/` como `iMelody Setup <versión>.exe`.
La primera vez, `npm install` descarga Electron y las herramientas de empaquetado.

## Sonido: instrumentos grabados

La app suena con grabaciones de instrumentos reales, no con sintetizadores: piano de cola (Salamander), guitarra
acústica, clásica y eléctrica, bajo eléctrico, violín, chelo, flauta y armonio (`apps/studio/public/samples/`,
una muestra cada tercera menor; las notas de en medio se reafinan desde la más cercana). El piano es el sonido por
defecto; los sintetizadores siguen en el selector de instrumento, y la elección se recuerda. Todo suena con el
instrumento elegido arriba, también tablaturas, partituras y tomas de «Grabar con ritmo». El bajo toca como un
bajo: de un acorde, la raíz en el grave. Los volúmenes están igualados con el piano y un limitador evita que un
acorde sature. Licencias (CC-BY 3.0) y autores en `apps/studio/public/samples/CREDITS.txt`.

Al volver atrás o cambiar de pestaña se para lo que esté sonando (`stopAllPlayback` en `usePlayer.ts`).

**Banco de pruebas con canciones reales:** `node packages/core/scripts/eval-videos.mjs packages/core/dist/index.js`
analiza las canciones ya procesadas en Vídeos y compara acordes y tonalidad con los conocidos;
`guitars-videos.mjs` muestra compás a compás qué hacen las guitarras. Necesitan ffmpeg.

## Escuchar la guitarra y llevarla a FL Studio

La pestaña **Escuchar guitarra** es el punto de partida para componer (`npm run desktop`):

1. **Acordes:** toca el mismo acorde durante 3 segundos y se guarda en tu progresión. Las notas sueltas y lo que suena de paso no se guardan. El color indica lo fiable que es: verde, muy fiable; ámbar, dudoso; rojo, no se guarda.
2. **Práctica:** haz clic en un acorde guardado para ver cómo tocarlo y recibir correcciones en vivo.
3. **Melodía:** toca notas sueltas sobre la progresión: se marca cada nota en verde si está en algún acorde de la progresión y en rojo si no.
4. **Práctica guiada:** te marca cada acorde, avanza cuando suena bien y mide cuánto tardas en cada cambio.
5. **Grabar con ritmo:** con metrónomo y cuenta previa, graba los acordes y luego la melodía encima, en su
   tiempo real y ajustados a la rejilla que elijas. Se oye la toma, y FL la recibe con esos tiempos.
6. **FL Studio:** en el Piano Roll, llave inglesa › Scripts › iMelody. El script
   (`apps/studio/src/flScript.ts`) se reescribe en la carpeta de FL con lo último que tengas.
   También puedes abrir FL con el MIDI o arrastrar el archivo desde `Documentos\iMelody`.

Requisitos de la interfaz:

- Con varias entradas (como la UMC22, que Windows llama "USB Audio CODEC"), debe estar en **2 canales**
  en Sonido › Grabar › Propiedades › Opciones avanzadas. En mono, Windows mezcla el micro con la guitarra.
- ASIO4ALL acapara la interfaz: quien la abre primero se la queda. Para usar las dos apps a la vez, empieza
  a escuchar antes de abrir FL, o prueba `FL Studio ASIO` como dispositivo en FL.

Cómo se detecta la nota exacta: una nota sola se mide por el periodo de la onda (`packages/core/src/analysis/pitch.ts`),
con su octava real y unos 100 ms de respuesta, de C2 a E6. Si otras notas siguen sonando, se compara el espectro con
el de hace 85 ms para aislar la que acaba de entrar.

Cómo se detectan los acordes: se busca la serie armónica completa de cada nota y se resta antes de buscar la siguiente, porque una guitarra por entrada directa tiene armónicos casi tan fuertes como las notas. `__fixtures__/guitarra-directa-g-am-d-em.wav` es una grabación real que los tests usan de referencia.

Limitaciones conocidas: tarda 3 s en guardar un acorde en la progresión (a propósito, para no guardar lo que no tocaste),
no sirve para tocar un sintetizador en directo, ante la duda prefiere la tríada en `maj7` y `m7` (`Cmaj7` como `C`,
corregible con un clic) y deduce la posición del mástil de forma aproximada. De un rasgueo sabe el bajo, pero no la
nota más aguda: suele coincidir con armónicos de las graves. Para distinguirla, tócala aparte. Los arpegios rápidos
con todas las cuerdas sonando (menos de 300 ms por nota) pierden notas. El modo melodía libre guarda qué notas
tocaste, no su ritmo: para conservarlo usa Grabar con ritmo. Las cifras de exactitud proceden de guitarras
sintetizadas: **Grabar muestra** guarda audio real en `Documentos\iMelody\Muestras` para ajustar el detector.

**Progresiones** enseña cómo tocar cada acorde de una progresión en guitarra, ukelele, bajo, charango, violín (notas
del acorde en el diapasón) o piano (teclado). Recoge también la progresión guardada en Escuchar y la que mandes desde
una partitura o un vídeo.

**Leer partituras** convierte PDF, fotos y MusicXML en notas (Documentos\iMelody\Partituras): cada página se pasa a
imagen de 300 ppp (como mínimo un A4) con PyMuPDF y se lee con Audiveris; después se reparan sus errores típicos
(armaduras perdidas, compás mal leído, claves de fa en partes de violín) y se unen páginas y movimientos. Importa las
carpetas «Partituras…» del escritorio y procesa sola cualquier partitura nueva que dejes en ellas o en
`Documentos\iMelody\Partituras\Añadir aquí`. Muestra el desglose (tonalidad, compás, tempo, dificultad, registro, con
qué instrumentos se puede tocar y acordes por compás, que se pueden mandar a Progresiones), la dibuja con
OpenSheetMusicDisplay y deja practicarla en modo «espera a que aciertes»: marca la nota o el acorde siguiente, dice en
qué cuerda o dedo va, no avanza hasta que suena bien (por mano en el piano) y dice qué compases cuestan más.

**Vídeos y canciones** descarga un enlace (yt-dlp) o usa un archivo, separa voz, batería, bajo, guitarra, piano y resto
con Demucs (gráfica NVIDIA) y deja escuchar cada pista con volumen, silencio y solo, con el vídeo sincronizado. Saca
los acordes en una línea de tiempo (con las pistas sin voz ni batería), la tonalidad, el tempo (con la batería), la
melodía de la voz y la progresión, que se puede mandar a Progresiones. Archivos en Documentos\iMelody\Videos.
Los acordes de un vídeo salen del motor de canciones grabadas (core `analysis/songChords.ts`), no del detector en
vivo: afinación medida una vez para toda la canción, pulsos seguidos sobre la batería, lo que suena sumado por pulso
(guitarra, piano y resto) con el bajo aparte como pista de la raíz, 24 tríadas con preferencia por las de la
tonalidad, y la secuencia más probable entera (Viterbi) con cambios baratos al principio del compás y caros en medio.
Si la tercera es dudosa en toda la canción, el acorde sale como quinta (D5). Así las notas de paso y la melodía no
inventan acordes. La tonalidad se decide al final con los acordes, como un músico: entre las tonalidades en que
encajan los acordes que suenan, la del acorde de «casa» (el que más suena, con el que empieza y acaba), y ante la
duda la mayor. Las notas solas confunden Si♭ con Re menor o Do con Sol. Las canciones de vídeos guardadas con el
análisis viejo se rehacen solas (salvo si las editaste).
«🎸 Sacar la progresión para tocarla» convierte la canción en algo tocable (core `songs/structure.ts`): las
progresiones de la canción (hasta tres ciclos de partes distintas, aunque alguna vuelta cambie un detalle), la estructura en partes A, B… con
repeticiones (clic para saltar a ese momento), diagramas de cada acorde para el instrumento elegido, acordes sencillos
(tríadas) o tal cual se detectaron, y para guitarra la cejilla que permite tocarla con formas abiertas. Se puede
practicar la progresión en Progresiones, tocar la canción entera en Explorar (que ya se guarda por partes) o copiarla.

**Red neuronal (Basic Pitch).** Antes de sacar los acordes de un vídeo, Basic Pitch (Spotify, modelo ONNX en el
entorno de herramientas, `tools/stem_notes.py`) transcribe nota a nota el bajo, la guitarra y el piano. Las notas
se guardan junto a las pistas (`<pista>-notes.json`). El bajo marca la raíz de cada acorde (peso 0,6), y las notas
de guitarra y piano forman el 60 % del cromagrama, mezcladas con el espectro, que recoge lo que la red no transcribe
(sintetizadores, cuerdas). Así un pedal o un arpegio no tapan los cambios de acorde.

**Partitura de la voz** (core `analysis/leadSheet.ts`, pestaña *Voz*): Basic Pitch transcribe también la voz;
`vocalLine` la deja en una sola línea (Viterbi cada 20 ms que castiga los saltos de octava, casi siempre
armónicos) y `leadSheet` la escribe en los compases del vídeo con los acordes encima solo donde cambian. Tres
niveles: *fácil* (negras y corcheas, notas repetidas juntas, sin adornos), *media* (corcheas) y *completa*
(semicorcheas, tal cual). En fácil y media, una nota fuera de la tonalidad que no es del acorde se corrige a la
escala (suele ser vibrato mal leído). Las sílabas seguidas se enlazan en vez de escribirse con silencios; los
silencios no llevan puntillo. Se dibuja con OpenSheetMusicDisplay y se descarga en MusicXML.

**Letra y acordes** (`LyricsChords.tsx`, core `analysis/lyrics.ts`): la letra se saca de la pista de voz con
Whisper (`tools/lyrics.py`, en local y en la GPU): modelo *large-v3* con faster-whisper cuantizado a 8 bits
(cabe en 6 GB), idioma votado en varios tramos con voz, título como contexto, búsqueda en haz y detector de
voz; si no se puede, *turbo* con openai-whisper. Cada palabra guarda su seguridad: las dudosas (< 0,5) se
subrayan. «✎ Editar la letra» permite corregirla entera o pegar otra; `alignLyrics` la vuelve a poner en el
tiempo de la canción alineándola con lo que se oyó, así que el karaoke sigue sincronizado. La app lo instala la primera vez que se pide
(pip en el Python de herramientas; el modelo va a `tools\whisper-models`). Se guarda junto a las pistas
(`lyrics.json`) con el momento de cada palabra. Cada acorde va sobre la palabra en la que cambia; las intros y los
solos son líneas de solo acordes. La línea que suena se resalta y la vista la sigue. Cualquier línea se corrige a
mano (las palabras se reparten en su tiempo) y la corrección no se pisa.

*Letra oficial* (`apps/desktop/lyricsOnline.cjs`, core `fitOfficialLyrics`): todo es automático al terminar de
separar la voz (o al abrir una canción que aún no tiene letra). Primero se busca la letra oficial en
[LRCLIB](https://lrclib.net) (libre, sin clave; solo se envían artista, título y duración): el título del vídeo se
limpia («(Official Video)», «MV», «ft. …», «(1972)», 「」 japoneses…), se prueban «Artista - Canción» y «Canción -
Artista» y, si el título no lleva artista («Babydoll»), el canal de YouTube (oEmbed). Solo vale un resultado cuyo
título y artista estén en el del vídeo y que dure lo mismo (±8 s); mejor sin letra oficial que con la de otra
canción. Se guarda en `lyrics-official.json` (si no se encontró, se reintenta a las dos semanas). Después
Whisper escucha la voz como siempre (`lyrics.json`). Se ve el texto oficial exacto: cada línea empieza cuando dice
el LRC (corregido el desfase con el vídeo, medido con lo que oyó Whisper) y cada palabra toma el momento de la
que oyó Whisper; en japonés se alinea letra a letra. Sin Whisper, las palabras se reparten en su línea; si LRCLIB
solo tiene el texto, se alinea entero con lo oído. Arriba se ve de dónde sale («Letra oficial · LRCLIB»,
«Transcrita de la voz», «Corregida a mano»), «Ver la transcrita» / «Usar la oficial» y «Buscar otra» (artista y
canción a mano, si la encontrada no era). Sin conexión se queda la transcrita.

**Cantar (karaoke)** (`SingPractice.tsx`, core `analysis/singing.ts`): las notas de la voz (`vocalLine`) pasan
como barras y lo que cantas es una estela que se pone verde cuando vas afinado, con chispas, racha, nota por frase
(¡Perfecto!, ¡Genial!, Bien…) y resumen con estrellas. La octava no cuenta (cualquier voz vale). Margen: fácil
±100 cents, media ±60, difícil ±35. La canción suena sin la voz original, o con ella bajita de guía. El micrófono
tiene su propia elección de interfaz y entrada (por defecto la entrada 1), aparte de la de «Escuchar
instrumento», y la altura se mide con YIN cada ~40 ms (`useVoiceInput.ts`).

**Instrumentos de la canción** (`VideoInstruments.tsx`): una pestaña por pista separada.
- *Solista y acompañamiento por el estéreo* (`tools/guitar_layers.py`, `tools/guitar_roles.py`): antes de
  transcribir, la pista de guitarra se separa por el sitio de cada guitarra en la mezcla (acompañamiento doblado a
  los lados y solista al centro, o cada una a un lado) y cada capa se transcribe aparte. La solista solo se acepta en
  los tramos de ~6 s en que suena como una guitarra propia (con cuerpo y con su propio ritmo de notas): el centro de
  una guitarra doblada o la reverb de una sola no cuentan. En el banco de pruebas (`apps/desktop/scripts/guitar-bench`,
  GuitarSet mezclado con canciones reales) el reparto pasa de un 60 % a un 86-94 % de acierto y la solista de F1 0,27
  a 0,50-0,69, sin inventar solistas. Si la mezcla es mono, se reparte nota a nota como antes.
- Al terminar de separar, la app transcribe sola guitarra, bajo, piano y voz, busca la letra y deja la progresión a la
  vista: no hay que pulsar nada más. Las canciones analizadas antes se rehacen al abrirlas.
- *Guitarra* (core `analysis/guitarParts.ts`): golpes de las notas de la red. Un rasgueo barre 4 o más notas en
  ≤ 50 ms; un power chord son 2–3 notas en quinta a la vez; lo demás es arpegio o punteo. Demucs junta todas las
  guitarras en una pista: `separateGuitars` las reparte nota a nota en *acompañamiento* y *solista* (separación de
  voces con búsqueda en haz: la solista es una línea seguida, sin saltos enormes ni notas pisadas, por encima del
  acompañamiento y libre de salirse del acorde; el acompañamiento rasguea o arpegia el acorde). Funciona también
  cuando el acompañamiento arpegia, no solo cuando rasguea. Los tramos sin voz con la guitarra al frente y punteando
  son *intro*, *solo* o *final* de guitarra (como en Pati y Lerch, 2017) y se pueden saltar con un clic. La tablatura usa la forma del acorde
  en los rasgueos, el power chord tal cual y las notas con su duración real en punteos y solos.
- *Bajo*: sus notas y su tablatura (4 cuerdas).
- *Batería* (`analysis/drumParts.ts`): bombo, caja, toms y charles cerrado o abierto, detectados por bandas
  (graves, cuerpo de 200 Hz, chasquido de 1,5 kHz y aire) y cuadrados a semicorcheas por compás, con los ritmos
  que se repiten, en rejilla tipo Channel Rack.
- *Piano* y *Voz*.

Un **MIDI multipista** (`analysis/songExport.ts` + `multitrackToMidi`) lleva acordes, bajo, guitarras, piano,
voz y batería (canal 10), con el tempo, el compás y las barras de la canción, listo para FL Studio.
«⬇ Exportar para FL Studio» crea en la carpeta del vídeo una carpeta `FL Studio` con ese MIDI, cada pista separada en
WAV (mismo silencio inicial que el MIDI, para que todo quede alineado al soltarlo en el Playlist) y un `LEEME.txt`.
Para practicar, el vídeo se reproduce al 50-100 % sin cambiar el tono y puede repetir 1, 2, 4 u 8 compases (🔁 en
cada pasaje de la guitarra o el ritmo de batería). Las tablaturas sacadas de un vídeo se pueden corregir con
«✎ Editar» (traste, cuerda, mover ±½ tiempo, borrar o añadir notas) y guardar con los trastes exactos. Las tablaturas
que se abren desde un vídeo, una canción o una partitura muestran «← Volver al vídeo / a la canción / a la
partitura», y «Ver en Explorar» abre directamente esa canción.
**Explorar** tiene tres apartados según cómo se toca cada cosa (y qué se exportará a un DAW): Canciones (acordes
para acompañar; cancionero, tuyas y de vídeos, con filtro de estilo agrupado), Obras y partituras (nota a nota:
clásica y tu biblioteca; las partituras de una sola línea, con menos de 1,35 notas por ataque de media, no muestran
acordes) y Progresiones de práctica (ii–V–I, blues, andaluza, J-pop…). La búsqueda mira en los tres.

**Tablaturas** es una biblioteca por instrumento: ejercicios generados (escalas, pentatónicas, blues, la araña, arpegios y fingerstyle con las formas de acorde reales, líneas de bajo, escalas de ukelele, charango y violín), las melodías de dominio público del cancionero, tus partituras y tus tablaturas guardadas. Para guitarra (estándar, Drop D, medio tono abajo, DADGAD, Sol y Re abiertos), bajo de 4 y 5 cuerdas,
ukelele (Sol agudo o grave, barítono), charango, violín y mandolina: de una tablatura pegada o abierta (.txt), de una
partitura de la biblioteca, de la melodía de una canción de Explorar o de la voz de un vídeo. La digitación se elige sola
(programación dinámica: la secuencia que menos mueve la mano), también la octava más cómoda; hay cejilla, transporte,
exportar a texto, escuchar y practicar nota a nota escuchándote.

**Explorar canciones** reúne el cancionero (129: clásica, rock, pop, latina, progresiones japonesas 王道進行, 小室進行 y
丸サ進行, Sakura Sakura con melodía), tus canciones (editor con secciones `Estrofa: C G | Am F x2`, importar la
progresión de Escuchar, exportar e importar el cancionero en JSON), las canciones que analizas en Vídeos (entran solas,
con sus acordes pasados a compases según el tempo) y las partituras de tu biblioteca (acordes por compás y botón para
practicarlas). Al abrir una canción, partitura o vídeo se muestra solo eso, arriba, con «← Volver» (o Esc), «‹ Anterior / Siguiente ›» y la lista conserva su posición y sus filtros. Tiene entrenador de velocidad: el acompañamiento y el metrónomo empiezan al 50-90 % del tempo y suben un
2-10 % en cada vuelta hasta el original. La biblioteca trae además partituras de dominio público descargadas de
Mutopia (Beethoven, Joplin, Satie, Tárrega, Bach, Schubert, Gounod, Vivaldi, música japonesa tradicional para koto y
shamisen) y del corpus de music21 (Chopin, Mozart, Haydn, Aloha 'Oe, melodías tradicionales de violín).

Herramientas externas (en `%LOCALAPPDATA%\iMelody\tools`, fuera del instalador): Audiveris 5.11 (con su Java) y un
Python 3.11 con PyTorch 2.5.1 (CUDA 12.4), Demucs 4.0.1 y PyMuPDF; además ffmpeg y yt-dlp del sistema (winget).

**Escuchar instrumento** reconoce, según el instrumento elegido: guitarra eléctrica o acústica, bajo (desde Mi1, nota a
nota), ukelele y charango (afinación reentrante: no inventa inversiones por la cuerda aguda; órdenes dobles), piano
(acordes con las dos manos e inversiones) y batería (bombo, caja, toms y platos, con el tempo y el patrón de los últimos
segundos; "Usar este tempo en la app"). Con instrumentos sintetizados acierta: ukelele 100 %, charango 90 %, bajo 56/56
notas, piano 92 % de acordes y 13/14 notas, batería 48/48 golpes y el tempo exacto. Son síntesis: con grabaciones
reales puede variar.

En **Escuchar instrumento**: <kbd>Espacio</kbd> empieza o para, <kbd>Intro</kbd> añade el acorde que suena, <kbd>Supr</kbd> quita
el último y <kbd>Ctrl</kbd>+<kbd>Z</kbd> deshace cualquier cambio de la progresión (también los guardados automáticos). Al hacer
clic en un acorde guardado puedes cambiarlo por una variante (`Am7` → `Am`, `D/A` → `D`…) sin perder su sitio.

Con efectos (pedalera o amplificador simulado) el detector reconoce la distorsión por la forma de onda y pide más
pruebas antes de nombrar una 7.ª, y cambia de acorde aunque el compresor o la saturación aplasten el ataque. Con
efectos simulados sobre una grabación real acierta un 88-98 % con overdrive, crunch, fuzz, compresor y chorus, y un
75-87 % con distorsión muy alta, delay o reverb, que mantienen sonando el acorde anterior. Con mucha ganancia, una
cuerda al aire que vibra sola suena como música: activa la puerta de ruido de la pedalera.

## Estado y hoja de ruta

✅ Motor de teoría completo y testeado (53 tests) · audio + MIDI (export multipista) · notación ·
app con 5 paneles: escalas/acordes, círculo de quintas, progresiones, melodías y **Compositor**.

El **Compositor** ensambla la canción por secciones (intro/estrofa/estribillo/puente…), cada una
con sus acordes (cifrado romano o plantilla), su melodía generada y su letra; permite ordenar y
repetir secciones en el arreglo, reproducir la canción completa, exportarla a MIDI y guardar/abrir
el proyecto como `.json` (con autoguardado en el navegador).

Próximos pasos sugeridos:

- Editor de partituras interactivo (escribir notas con ratón/teclado MIDI).
- Importación de MIDI y detección de tonalidad/acordes desde audio.
- Pistas/instrumentos múltiples y mezcla por sección en el Compositor.
- Versión **móvil** (Capacitor/React Native) reutilizando el núcleo.
- Sincronización de proyectos en la nube.

✅ Empaquetado de escritorio para Windows (Electron, instalador `.exe`).

---

<p align="center">
  <sub>Hecho por <a href="https://github.com/jomaguevco">José Mariano Guevara</a> · Chiclayo, Perú</sub>
</p>
