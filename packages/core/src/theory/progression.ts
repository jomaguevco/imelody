/**
 * Progresiones de acordes: catálogo por género/estado de ánimo, construcción
 * a partir de cifrado romano, detección de cadencias y sugerencias.
 */

import { type Chord } from './chord.js';
import { type Key, keyToString, relativeKey } from './key.js';
import { progressionFromRomans, chordFromRoman } from './roman-numeral.js';
import { chordFunction, type TonalFunction } from './harmony.js';

export type Mood =
  | 'happy'
  | 'sad'
  | 'epic'
  | 'tense'
  | 'dreamy'
  | 'nostalgic'
  | 'dark'
  | 'jazzy';

export interface ProgressionTemplate {
  id: string;
  name: string;
  /** Cifrado romano de la progresión. */
  romans: string[];
  genres: string[];
  moods: Mood[];
  /** Modo recomendado. */
  mode: 'major' | 'minor' | 'any';
  description?: string;
  /** Canciones conocidas que la usan (o la usan en una parte, p. ej. el estribillo). */
  songs?: string[];
}

/** Catálogo de progresiones populares y clásicas. */
export const PROGRESSION_TEMPLATES: ProgressionTemplate[] = [
  { id: 'pop-axis', name: 'Pop "Axis"', romans: ['I', 'V', 'vi', 'IV'], genres: ['pop', 'rock'], moods: ['happy', 'nostalgic'], mode: 'major', description: 'La progresión de incontables éxitos pop.' },
  { id: 'pop-axis-2', name: 'Optimista (vi-IV-I-V)', romans: ['vi', 'IV', 'I', 'V'], genres: ['pop'], moods: ['happy', 'epic'], mode: 'major' },
  { id: 'fifties', name: 'Doo-wop años 50', romans: ['I', 'vi', 'IV', 'V'], genres: ['pop', 'rock'], moods: ['nostalgic', 'happy'], mode: 'major' },
  { id: 'canon', name: 'Canon de Pachelbel', romans: ['I', 'V', 'vi', 'iii', 'IV', 'I', 'IV', 'V'], genres: ['clásica', 'pop'], moods: ['epic', 'nostalgic'], mode: 'major' },
  { id: 'jazz-251', name: 'Jazz ii-V-I', romans: ['ii7', 'V7', 'Imaj7'], genres: ['jazz'], moods: ['jazzy'], mode: 'major', description: 'La cadencia fundamental del jazz.' },
  { id: 'blues-12', name: 'Blues de 12 compases', romans: ['I7', 'I7', 'I7', 'I7', 'IV7', 'IV7', 'I7', 'I7', 'V7', 'IV7', 'I7', 'V7'], genres: ['blues', 'rock'], moods: ['nostalgic', 'tense'], mode: 'major' },
  { id: 'andalusian', name: 'Cadencia andaluza', romans: ['i', 'bVII', 'bVI', 'V'], genres: ['flamenco', 'rock'], moods: ['dark', 'tense'], mode: 'minor', description: 'Descenso característico del flamenco.' },
  { id: 'minor-pop', name: 'Pop menor', romans: ['i', 'bVI', 'bIII', 'bVII'], genres: ['pop', 'rock'], moods: ['sad', 'epic'], mode: 'minor' },
  { id: 'sad-ballad', name: 'Balada melancólica', romans: ['vi', 'IV', 'I', 'V'], genres: ['pop', 'balada'], moods: ['sad', 'nostalgic'], mode: 'major' },
  { id: 'epic-minor', name: 'Épica menor', romans: ['i', 'bVII', 'bVI', 'bVII'], genres: ['cine', 'rock'], moods: ['epic', 'dark'], mode: 'minor' },
  { id: 'dreamy', name: 'Soñadora (Imaj7)', romans: ['Imaj7', 'iii7', 'vi7', 'IV'], genres: ['pop', 'r&b'], moods: ['dreamy'], mode: 'major' },
  { id: 'tense-dim', name: 'Tensión dominante', romans: ['I', 'V/V', 'V', 'I'], genres: ['clásica'], moods: ['tense', 'epic'], mode: 'major' },
  { id: 'jazz-turnaround', name: 'Turnaround de jazz', romans: ['Imaj7', 'vi7', 'ii7', 'V7'], genres: ['jazz'], moods: ['jazzy', 'nostalgic'], mode: 'major' },

  /* ---- Pop y rock ---- */
  { id: 'pop-punk', name: 'Pop punk (I–V–vi–IV a tope)', romans: ['I', 'V', 'vi', 'IV'], genres: ['rock', 'pop'], moods: ['happy', 'epic'], mode: 'major', description: 'La misma de siempre, rasgueada en corcheas y con distorsión.' },
  { id: 'plagal-rock', name: 'Rock plagal (I–IV–I)', romans: ['I', 'IV', 'I', 'V'], genres: ['rock'], moods: ['happy'], mode: 'major', description: 'El vaivén del rock and roll y el country.' },
  { id: 'mixolydian-rock', name: 'Rock mixolidio (I–bVII–IV)', romans: ['I', 'bVII', 'IV', 'I'], genres: ['rock'], moods: ['happy', 'epic'], mode: 'major', description: 'El acorde «prestado» da el sonido del rock clásico.' },
  { id: 'epic-cadence', name: 'Cadencia épica (bVI–bVII–I)', romans: ['I', 'bVI', 'bVII', 'I'], genres: ['rock', 'cine', 'videojuegos'], moods: ['epic'], mode: 'major', description: 'El final triunfal de bandas sonoras y videojuegos.' },
  { id: 'creep', name: 'Mediante cromática (I–III–IV–iv)', romans: ['I', 'III', 'IV', 'iv'], genres: ['rock', 'indie'], moods: ['sad', 'dreamy'], mode: 'major', description: 'El III mayor y el iv menor prestado: melancolía de rock alternativo.' },
  { id: 'heart-and-soul', name: 'Heart and Soul (I–vi–ii–V)', romans: ['I', 'vi', 'ii', 'V'], genres: ['pop', 'jazz'], moods: ['happy', 'nostalgic'], mode: 'major', description: 'El «turnaround» que vuelve siempre al principio.' },
  { id: 'stand-by-me', name: 'Balada de los 60 (I–vi–IV–V)', romans: ['I', 'I', 'vi', 'vi', 'IV', 'V', 'I', 'I'], genres: ['pop', 'soul'], moods: ['nostalgic', 'happy'], mode: 'major' },
  { id: 'ascending-pop', name: 'Pop ascendente (IV–V–vi)', romans: ['IV', 'V', 'vi', 'vi'], genres: ['pop'], moods: ['epic', 'sad'], mode: 'major', description: 'Sube hasta el vi y se queda: el clímax de muchos estribillos.' },
  { id: 'grunge-minor', name: 'Rock menor (i–bVI–bVII)', romans: ['i', 'bVI', 'bVII', 'i'], genres: ['rock', 'metal'], moods: ['dark', 'epic'], mode: 'minor' },
  { id: 'aeolian-vamp', name: 'Vamp eólico (i–bVII–bVI–bVII)', romans: ['i', 'bVII', 'bVI', 'bVII'], genres: ['rock', 'pop'], moods: ['dark', 'nostalgic'], mode: 'minor', description: 'El descenso y la vuelta de «Stairway» y del rock de los 70.' },

  /* ---- Baladas y emotivas ---- */
  { id: 'emotional', name: 'Emotiva (vi–V–IV–V)', romans: ['vi', 'V', 'IV', 'V'], genres: ['pop', 'balada'], moods: ['sad', 'epic'], mode: 'major' },
  { id: 'lament', name: 'Bajo de lamento (i–v–iv–V)', romans: ['i', 'v', 'iv', 'V'], genres: ['clásica', 'balada'], moods: ['sad', 'dark'], mode: 'minor', description: 'El bajo baja por grados: el lamento barroco y del pop triste.' },
  { id: 'line-cliche', name: 'Cliché de línea (i–i(maj7)–i7–i6)', romans: ['i', 'i(maj7)', 'i7', 'i6'], genres: ['jazz', 'cine', 'bolero'], moods: ['sad', 'dreamy', 'tense'], mode: 'minor', description: 'Una sola voz baja medio tono cada vez: suspense de cine y bolero.' },
  { id: 'circle-down', name: 'Ciclo de quintas (vi–ii–V–I)', romans: ['vi', 'ii', 'V', 'I'], genres: ['pop', 'jazz', 'clásica'], moods: ['nostalgic', 'happy'], mode: 'major', description: 'Cada acorde empuja al siguiente por quintas: suena inevitable.' },
  { id: 'full-circle', name: 'Ciclo completo (I–IV–vii°–iii–vi–ii–V–I)', romans: ['I', 'IV', 'vii°', 'iii', 'vi', 'ii', 'V', 'I'], genres: ['clásica', 'jazz', 'pop'], moods: ['nostalgic', 'epic'], mode: 'major', description: 'Todo el círculo de quintas diatónico: «Autumn Leaves», «Fly me to the moon».' },
  { id: 'minor-circle', name: 'Ciclo menor (i–iv–bVII–bIII–bVI–iiø7–V7–i)', romans: ['i', 'iv', 'bVII', 'bIII', 'bVI', 'iiø7', 'V7', 'i'], genres: ['clásica', 'jazz', 'balada'], moods: ['sad', 'dark', 'epic'], mode: 'minor', description: 'El círculo de quintas en menor: la base de muchas baladas latinas.' },

  /* ---- Jazz, soul y neo-soul ---- */
  { id: 'jazz-251-minor', name: 'ii–V–i menor', romans: ['iiø7', 'V7', 'i7'], genres: ['jazz', 'bossa'], moods: ['jazzy', 'dark'], mode: 'minor', description: 'La cadencia del jazz en menor, con el ii semidisminuido.' },
  { id: 'rhythm-changes', name: 'Rhythm changes (sección A)', romans: ['Imaj7', 'vi7', 'ii7', 'V7', 'iii7', 'vi7', 'ii7', 'V7'], genres: ['jazz'], moods: ['jazzy', 'happy'], mode: 'major', description: 'La armonía del bebop: I–vi–ii–V a toda velocidad.' },
  { id: 'backdoor', name: 'Cadencia de la puerta trasera (iv7–bVII7–Imaj7)', romans: ['IVmaj7', 'iv7', 'bVII7', 'Imaj7'], genres: ['jazz', 'soul'], moods: ['jazzy', 'dreamy'], mode: 'major', description: 'Llega a la tónica «por detrás», desde el bVII7: muy de soul y Beatles.' },
  { id: 'neo-soul', name: 'Neo-soul (IVmaj7–iii7–ii7–Imaj7)', romans: ['IVmaj7', 'iii7', 'ii7', 'Imaj7'], genres: ['r&b', 'neo-soul', 'lo-fi'], moods: ['dreamy', 'jazzy'], mode: 'major' },
  { id: 'marunouchi', name: 'Marunouchi Sadistic / Just the two of us', romans: ['IVmaj7', 'III7', 'vi7', 'v7', 'I7'], genres: ['city pop', 'j-pop', 'r&b'], moods: ['jazzy', 'dreamy', 'nostalgic'], mode: 'major', description: 'IVmaj7–III7–vi7, y el v7–I7 que vuelve al IV: city pop y J-pop.' },
  { id: 'lofi', name: 'Lo-fi (ii7–V7–iii7–vi7)', romans: ['ii7', 'V7', 'iii7', 'vi7'], genres: ['lo-fi', 'jazz'], moods: ['dreamy', 'nostalgic'], mode: 'major' },
  { id: 'gospel', name: 'Gospel (I–I7–IV–iv–I)', romans: ['I', 'I7', 'IV', 'iv', 'I'], genres: ['gospel', 'soul'], moods: ['happy', 'nostalgic'], mode: 'major', description: 'El iv menor prestado antes de volver a casa: el «amén» del soul.' },
  { id: 'minor-blues', name: 'Blues menor de 12 compases', romans: ['i7', 'i7', 'i7', 'i7', 'iv7', 'iv7', 'i7', 'i7', 'bVI7', 'V7', 'i7', 'V7'], genres: ['blues', 'jazz'], moods: ['dark', 'jazzy'], mode: 'minor' },
  { id: 'gypsy-swing', name: 'Swing manouche menor (i–iv–V7–i)', romans: ['i6', 'iv6', 'V7', 'i6'], genres: ['jazz manouche'], moods: ['jazzy', 'tense'], mode: 'minor' },
  { id: 'quick-four', name: 'Blues con cambio rápido al IV', romans: ['I7', 'IV7', 'I7', 'I7', 'IV7', 'IV7', 'I7', 'I7', 'V7', 'IV7', 'I7', 'V7'], genres: ['blues'], moods: ['nostalgic'], mode: 'major' },

  /* ---- Latinas y españolas ---- */
  { id: 'reggaeton', name: 'Reggaetón / pop urbano (i–bVI–bIII–bVII)', romans: ['i', 'bVI', 'bIII', 'bVII'], genres: ['reggaetón', 'pop latino'], moods: ['epic', 'sad'], mode: 'minor' },
  { id: 'bolero', name: 'Bolero (i–iv–V7–i)', romans: ['i', 'iv', 'V7', 'i'], genres: ['bolero', 'balada latina'], moods: ['sad', 'nostalgic'], mode: 'minor' },
  { id: 'bolero-major', name: 'Bolero en mayor (Imaj7–vi7–ii7–V7)', romans: ['Imaj7', 'vi7', 'ii7', 'V7'], genres: ['bolero', 'bossa'], moods: ['nostalgic', 'dreamy'], mode: 'major' },
  { id: 'cumbia', name: 'Cumbia (I–V7)', romans: ['I', 'I', 'V7', 'V7', 'V7', 'V7', 'I', 'I'], genres: ['cumbia'], moods: ['happy'], mode: 'major', description: 'Dos acordes y mucho ritmo: tónica y dominante.' },
  { id: 'salsa', name: 'Montuno de salsa (I–IV–V–IV)', romans: ['I', 'IV', 'V', 'IV'], genres: ['salsa', 'son'], moods: ['happy'], mode: 'major' },
  { id: 'son-minor', name: 'Son / tango menor (i–V7–i–iv–V7)', romans: ['i', 'V7', 'V7', 'i', 'i', 'iv', 'V7', 'i'], genres: ['tango', 'son', 'ranchera'], moods: ['dark', 'tense'], mode: 'minor' },
  { id: 'phrygian', name: 'Flamenco frigio (i–bII)', romans: ['i', 'bII', 'i', 'bII'], genres: ['flamenco'], moods: ['dark', 'tense'], mode: 'minor', description: 'El semitono del modo frigio: el sabor del flamenco y del metal.' },
  { id: 'bossa', name: 'Bossa nova (Imaj7–II7–ii7–V7)', romans: ['Imaj7', 'II7', 'ii7', 'V7'], genres: ['bossa'], moods: ['dreamy', 'jazzy'], mode: 'major', description: 'El II7 (dominante de la dominante) de «Garota de Ipanema».' },

  /* ---- J-pop, anime y videojuegos ---- */
  { id: 'royal-road', name: 'Progresión real japonesa (王道進行)', romans: ['IVmaj7', 'V7', 'iii7', 'vi'], genres: ['j-pop', 'anime'], moods: ['epic', 'nostalgic'], mode: 'major', description: 'IV–V–iii–vi: la más usada en estribillos de J-pop y openings de anime.' },
  { id: 'komuro', name: 'Progresión Komuro (小室進行)', romans: ['vi', 'IV', 'V', 'I'], genres: ['j-pop', 'anime'], moods: ['epic', 'nostalgic'], mode: 'major', description: 'La firma de Tetsuya Komuro: épica y nostálgica a la vez.' },
  { id: 'anime-climb', name: 'Subida de anime (IV–V–vi–I/iii)', romans: ['IV', 'V', 'vi', 'iii', 'IV', 'V', 'I', 'I'], genres: ['anime', 'j-pop'], moods: ['epic', 'happy'], mode: 'major' },
  { id: 'vgm-minor', name: 'Videojuego heroico (i–bVII–bVI–V)', romans: ['i', 'bVII', 'bVI', 'V'], genres: ['videojuegos', 'cine'], moods: ['epic', 'tense'], mode: 'minor' },
  { id: 'mario-cadence', name: 'Cadencia «de nivel completado» (bVI–bVII–I)', romans: ['bVI', 'bVII', 'I', 'I'], genres: ['videojuegos'], moods: ['happy', 'epic'], mode: 'major' },

  /* ---- Modales y de cine ---- */
  { id: 'dorian-vamp', name: 'Vamp dórico (i–IV)', romans: ['i7', 'IV7', 'i7', 'IV7'], genres: ['funk', 'jazz', 'rock'], moods: ['jazzy', 'dreamy'], mode: 'minor', description: 'El IV mayor en una tonalidad menor: el modo dórico del funk y de Santana.' },
  { id: 'lydian', name: 'Lidio de película (I–II)', romans: ['I', 'II', 'I', 'II'], genres: ['cine'], moods: ['dreamy', 'epic'], mode: 'major', description: 'El II mayor (la 4.ª aumentada) suena a magia y a vuelo.' },
  { id: 'hero', name: 'Tema heroico (I–V–IV–I/bVII)', romans: ['I', 'V', 'IV', 'I', 'bVII', 'IV', 'I', 'I'], genres: ['cine'], moods: ['epic', 'happy'], mode: 'major' },
  { id: 'chromatic-mediant', name: 'Mediante cromática de cine (I–bVI–I–bIII)', romans: ['I', 'bVI', 'I', 'bIII'], genres: ['cine'], moods: ['epic', 'dreamy', 'tense'], mode: 'major', description: 'Saltos de tercera entre acordes mayores: asombro y grandeza.' },
  { id: 'horror', name: 'Suspense (i–bII–i–vii°)', romans: ['i', 'bII', 'i', 'vii°'], genres: ['cine'], moods: ['dark', 'tense'], mode: 'minor' },
  { id: 'picardy', name: 'Tercera de Picardía (i–iv–V7–I)', romans: ['i', 'iv', 'V7', 'I'], genres: ['clásica'], moods: ['epic', 'happy'], mode: 'minor', description: 'Toda en menor… y el último acorde en mayor: luz al final.' },
  { id: 'pachelbel-minor', name: 'Romanesca menor (i–v–bVI–bIII–iv–i–iv–V)', romans: ['i', 'v', 'bVI', 'bIII', 'iv', 'i', 'iv', 'V'], genres: ['clásica', 'balada'], moods: ['sad', 'epic'], mode: 'minor' },
];

/**
 * Canciones de ejemplo de cada progresión (14-nov: «que las progresiones vengan con canciones de ejemplo que se
 * usen»), con el tono en que suenan grabadas tras « @» (15-nov: «cuando cambio de tonalidad también debería cambiar
 * la canción»): la app muestra primero las que suenan en TU tono. El tono va en el modo de la plantilla (las de
 * vi–IV–I–V, en su mayor; las de i–bVI–bIII–bVII, en su menor). Sin « @», ejemplos generales (sin tono).
 */
const EXAMPLE_SONGS: Record<string, string[]> = {
  'pop-axis': ['Let It Be – The Beatles @C', 'No Woman, No Cry – Bob Marley @C', 'With or Without You – U2 @D', 'Love Story – Taylor Swift @D', "Don't Stop Believin' – Journey @E", 'Hey, Soul Sister – Train @E', 'Someone Like You – Adele @A', "I'm Yours – Jason Mraz @B", "You're Beautiful – James Blunt @Eb", 'Demons – Imagine Dragons @Eb', 'Photograph – Ed Sheeran @E', 'When I Come Around – Green Day @F#'],
  'pop-axis-2': ['Save Tonight – Eagle-Eye Cherry @C', 'Despacito – Luis Fonsi @D', 'Wake Me Up – Avicii @D', 'Apologize – OneRepublic @Eb', 'Zombie – The Cranberries @G', 'Numb – Linkin Park @A', 'Poker Face – Lady Gaga @B', 'Otherside – Red Hot Chili Peppers @C', 'Cheap Thrills – Sia @A', 'Faded – Alan Walker @F#'],
  fifties: ['Unchained Melody – The Righteous Brothers @C', 'Last Kiss – Pearl Jam @G', 'Stand by Me – Ben E. King @A', 'Every Breath You Take – The Police @Ab', 'Perfect – Ed Sheeran @Ab', 'Octopus’s Garden – The Beatles @E', 'All I Have to Do Is Dream – The Everly Brothers @E', 'I Will Always Love You – Whitney Houston @A'],
  canon: ['Canon en Re – Pachelbel @D', 'Basket Case – Green Day @Eb', 'Memories – Maroon 5 @B'],
  'jazz-251': ['Satin Doll – Duke Ellington @C', 'All the Things You Are @Ab', 'Autumn Leaves (parte en mayor) @Bb'],
  'blues-12': ['Hound Dog – Elvis Presley @C', 'Rock Around the Clock – Bill Haley @A', 'Sweet Home Chicago – Robert Johnson @E', 'Johnny B. Goode – Chuck Berry @Bb', 'Pride and Joy – Stevie Ray Vaughan @Eb', 'Tush – ZZ Top @G', 'Crossroads – Cream @A'],
  andalusian: ['Hit the Road Jack – Ray Charles @Am', 'Smooth – Santana @Am', 'Walk, Don\'t Run – The Ventures @Am', 'Malagueña flamenca @Am', 'Sultans of Swing – Dire Straits @Dm', 'Runaway – Del Shannon @Bbm', 'Bamboleo – Gipsy Kings @Bm', 'Stray Cat Strut – Stray Cats @Cm'],
  'minor-pop': ['Save Tonight – Eagle-Eye Cherry @Am', 'Despacito – Luis Fonsi @Bm', 'Wake Me Up – Avicii @Bm', 'Apologize – OneRepublic @Cm', 'Zombie – The Cranberries @Em', 'Numb – Linkin Park @F#m', 'Otherside – Red Hot Chili Peppers @Am', 'Cheap Thrills – Sia @F#m', 'Faded – Alan Walker @D#m', 'Poker Face – Lady Gaga @G#m'],
  'sad-ballad': ['Save Tonight – Eagle-Eye Cherry @C', 'Despacito – Luis Fonsi @D', 'Apologize – OneRepublic @Eb', 'Zombie – The Cranberries @G', 'Numb – Linkin Park @A', 'Otherside – Red Hot Chili Peppers @C', 'Cheap Thrills – Sia @A', 'Faded – Alan Walker @F#', 'Poker Face – Lady Gaga @B'],
  'epic-minor': ['In the Air Tonight – Phil Collins @Dm', 'All Along the Watchtower – Jimi Hendrix @C#m'],
  dreamy: ['Just the Way You Are – Billy Joel @D', 'Baladas de R&B y lo-fi'],
  'tense-dim': ['Take the A Train – Duke Ellington @C', 'Eight Days a Week – The Beatles @D'],
  'jazz-turnaround': ['Heart and Soul – Hoagy Carmichael @C', 'I Got Rhythm – George Gershwin @Bb'],
  'pop-punk': ["Don't Stop Believin' – Journey @E", 'Hey, Soul Sister – Train @E', "I'm Yours – Jason Mraz @B", 'With or Without You – U2 @D'],
  'plagal-rock': ['La Bamba – Ritchie Valens @C', 'Twist and Shout – The Beatles @D', 'Bad Moon Rising – Creedence @D', 'Louie Louie – The Kingsmen @A', 'Wild Thing – The Troggs @A', 'Free Fallin’ – Tom Petty @F', 'Brown Eyed Girl – Van Morrison @G', 'You Shook Me All Night Long – AC/DC @G'],
  'mixolydian-rock': ["Sweet Child O' Mine – Guns N' Roses @D", 'Sweet Home Alabama – Lynyrd Skynyrd @D', 'Gloria – Them @E', 'Sympathy for the Devil – The Rolling Stones @E', 'Hey Jude (final) – The Beatles @F', 'Takin’ Care of Business – Bachman-Turner Overdrive @C', 'Fortunate Son – Creedence @G'],
  'epic-cadence': ['Super Mario Bros. (fin de nivel) @C', 'Bandas sonoras de videojuegos'],
  creep: ['Creep – Radiohead @G'],
  'heart-and-soul': ['Heart and Soul – Hoagy Carmichael @C'],
  'stand-by-me': ['Unchained Melody – The Righteous Brothers @C', 'Stand by Me – Ben E. King @A', 'Octopus’s Garden – The Beatles @E', 'Last Kiss – Pearl Jam @G', 'Every Breath You Take – The Police @Ab'],
  'ascending-pop': ['Estribillos de pop y K-pop que suben hasta el vi'],
  'grunge-minor': ['Eye of the Tiger – Survivor @Cm'],
  'aeolian-vamp': ['Stairway to Heaven (final) – Led Zeppelin @Am', 'In the Air Tonight – Phil Collins @Dm', 'All Along the Watchtower – Jimi Hendrix @C#m'],
  emotional: ['Baladas pop de los 2000', 'Estribillos de power ballad'],
  lament: ['Stairway to Heaven (intro) – Led Zeppelin @Am', "Dido's Lament – Purcell @Gm"],
  'line-cliche': ['Stairway to Heaven (intro) – Led Zeppelin @Am', 'My Funny Valentine @Cm', 'Michelle – The Beatles @Fm'],
  'circle-down': ['Fly Me to the Moon – Frank Sinatra @C'],
  'full-circle': ['Fly Me to the Moon – Frank Sinatra @C', 'Autumn Leaves @Bb'],
  'minor-circle': ['Fly Me to the Moon – Frank Sinatra @Am', 'I Will Survive – Gloria Gaynor @Am', 'Autumn Leaves @Gm'],
  'jazz-251-minor': ['Manhã de Carnaval (Black Orpheus) @Am', 'Blue Bossa – Kenny Dorham @Cm', 'Autumn Leaves @Gm'],
  'rhythm-changes': ['I Got Rhythm – George Gershwin @Bb', 'Oleo – Sonny Rollins @Bb', 'Anthropology – Charlie Parker @Bb'],
  backdoor: ['In My Life – The Beatles @A'],
  'neo-soul': ["Neo-soul de D'Angelo y Erykah Badu", 'Lo-fi hip hop'],
  marunouchi: ['Just the Two of Us – Bill Withers @Ab', 'City pop japonés'],
  lofi: ['Lo-fi hip hop para estudiar', 'Nujabes'],
  gospel: ['Let It Be (final) – The Beatles @C', 'Lean on Me – Bill Withers @C'],
  'minor-blues': ['The Thrill Is Gone – B.B. King @Bm', 'Mr. P.C. – John Coltrane @Cm', 'Equinox – John Coltrane @C#m'],
  'gypsy-swing': ['Minor Swing – Django Reinhardt @Am', 'Les yeux noirs (Dark Eyes) @Dm'],
  'quick-four': ['Sweet Home Chicago – Robert Johnson @E'],
  reggaeton: ['Despacito – Luis Fonsi @Bm', 'Zombie – The Cranberries @Em', 'Muchos éxitos del reggaetón', 'Cheap Thrills – Sia @F#m', 'Faded – Alan Walker @D#m', 'Save Tonight – Eagle-Eye Cherry @Am', 'Numb – Linkin Park @F#m'],
  bolero: ['Bésame mucho – Consuelo Velázquez @Dm'],
  'bolero-major': ['Contigo aprendí – Armando Manzanero'],
  cumbia: ['La pollera colorá', 'Cumbias clásicas de dos acordes'],
  salsa: ['La Bamba – Ritchie Valens @C', 'Montunos de salsa'],
  'son-minor': ['La cumparsita (tango)', 'El choclo (tango)'],
  phrygian: ['Misirlou – Dick Dale @Em'],
  bossa: ['Take the A Train – Duke Ellington @C', 'Garota de Ipanema – Tom Jobim @F'],
  'royal-road': ['Estribillos de openings de anime', 'J-pop y Vocaloid'],
  komuro: ['Openings de anime de los 90', 'J-pop de Tetsuya Komuro'],
  'anime-climb': ['Openings de anime', 'Estribillos de J-pop'],
  'vgm-minor': ['Hit the Road Jack – Ray Charles @Am', 'Temas de batalla de videojuegos'],
  'mario-cadence': ['Super Mario Bros. (fin de nivel) @C', 'Fanfarrias de videojuegos'],
  'dorian-vamp': ['Oye cómo va – Santana @Am', 'Moondance – Van Morrison @Am', 'Evil Ways – Santana @Gm'],
  lydian: ['Temas de vuelo y fantasía en el cine'],
  hero: ['Temas heroicos de cine', 'Bandas sonoras de aventuras'],
  'chromatic-mediant': ['Bandas sonoras de cine (Hans Zimmer, John Williams)'],
  horror: ['Música de suspense y terror'],
  picardy: ['Corales de Bach en menor'],
  'pachelbel-minor': ['Romanesca renacentista', 'Baladas en menor'],
};
for (const t of PROGRESSION_TEMPLATES) if (EXAMPLE_SONGS[t.id]) t.songs = EXAMPLE_SONGS[t.id];

/** Las progresiones de estudio del cancionero (id) y su plantilla (para sus canciones de ejemplo). */
export const PRACTICE_TEMPLATE: Record<string, string> = {
  odo: 'royal-road',
  komuro: 'komuro',
  marusa: 'marunouchi',
  'ii-v-i': 'jazz-251',
  'minor-blues': 'minor-blues',
  'rhythm-changes': 'rhythm-changes',
  'circle-1625': 'heart-and-soul',
  'mixolydian-rock': 'mixolydian-rock',
  'epic-cadence': 'epic-cadence',
  'gypsy-minor': 'gypsy-swing',
  'blues-a': 'blues-12',
  'pop-4': 'pop-axis',
  doowop: 'fifties',
  andaluza: 'andalusian',
};


export interface Progression {
  key: Key;
  chords: Chord[];
  romans: string[];
  template?: ProgressionTemplate;
}

/** Realiza una plantilla de progresión en una tonalidad concreta. */
export function realizeTemplate(k: Key, template: ProgressionTemplate): Progression {
  return {
    key: k,
    chords: progressionFromRomans(k, template.romans),
    romans: template.romans,
    template,
  };
}

/** Construye una progresión libre desde cifrado romano. */
export function progressionFrom(k: Key, romans: string[]): Progression {
  return { key: k, chords: progressionFromRomans(k, romans), romans };
}

/**
 * Sugiere plantillas de progresión filtrando por estado de ánimo y/o género,
 * compatibles con el modo de la tonalidad.
 */
export function suggestProgressions(
  k: Key,
  filter: { mood?: Mood; genre?: string } = {},
): Progression[] {
  // Las del otro modo no se esconden: se tocan en la relativa (en Do mayor, las menores en La menor),
  // que comparte las mismas notas. Primero las del modo de la tonalidad.
  const list = PROGRESSION_TEMPLATES.filter((t) => {
    if (filter.mood && !t.moods.includes(filter.mood)) return false;
    if (filter.genre && !t.genres.includes(filter.genre)) return false;
    return true;
  });
  const same = list.filter((t) => t.mode === 'any' || t.mode === k.mode);
  const other = list.filter((t) => t.mode !== 'any' && t.mode !== k.mode);
  return [...same.map((t) => realizeTemplate(k, t)), ...other.map((t) => realizeTemplate(relativeKey(k), t))];
}

/** Géneros del catálogo (para filtrar), los más usados primero. */
export function progressionGenres(): string[] {
  const count = new Map<string, number>();
  for (const t of PROGRESSION_TEMPLATES) for (const g of t.genres) count.set(g, (count.get(g) ?? 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([g]) => g);
}

export type Cadence = 'authentic' | 'plagal' | 'half' | 'deceptive' | 'none';

/** Identifica la cadencia entre los dos últimos acordes de una progresión. */
export function detectCadence(p: Progression): Cadence {
  const n = p.chords.length;
  if (n < 2) return 'none';
  const penult = p.chords[n - 2]!;
  const last = p.chords[n - 1]!;
  const fPenult = chordFunction(p.key, penult);
  const fLast = chordFunction(p.key, last);

  if (fPenult === 'dominant' && fLast === 'tonic') return 'authentic';
  if (fPenult === 'subdominant' && fLast === 'tonic') return 'plagal';
  if (fLast === 'dominant') return 'half';
  if (fPenult === 'dominant' && fLast !== 'tonic') return 'deceptive';
  return 'none';
}

/** Qué produce el paso al acorde sugerido. */
export type NextEffect = 'resolve' | 'tension' | 'surprise' | 'open' | 'return';

export interface NextChordSuggestion {
  chord: Chord;
  /** Cifrado romano en la tonalidad (I, V7, bVI…). */
  roman: string;
  effect: NextEffect;
  /** Por qué funciona, en una frase. */
  reason: string;
}

type Rule = [roman: string, effect: NextEffect, reason: string];
type FnOrEmpty = TonalFunction | 'empty';

/**
 * Qué puede seguir según la función del último acorde (tónica, subdominante,
 * dominante o fuera de la tonalidad). Mismo orden que antes: lo más habitual primero.
 */
const NEXT_RULES: Record<'major' | 'minor', Record<FnOrEmpty, Rule[]>> = {
  major: {
    empty: [['I', 'open', 'Empieza en la tónica: deja clara la tonalidad desde el primer acorde.']],
    dominant: [
      ['I', 'resolve', 'La dominante pide volver a la tónica: resuelve y suena a final (cadencia auténtica).'],
      ['vi', 'surprise', 'Cadencia rota: en lugar de la tónica va al vi, que comparte dos notas con ella. Sorprende y suena más melancólico.'],
      ['IV', 'open', 'Retrocede a la subdominante: alarga la tensión sin cerrar, muy usado en rock.'],
    ],
    subdominant: [
      ['V', 'tension', 'De la subdominante a la dominante: crea la tensión que pide volver a la tónica.'],
      ['V7', 'tension', 'Lo mismo con séptima: más tensión, y la vuelta a la tónica suena más fuerte.'],
      ['I', 'resolve', 'Cadencia plagal (el «amén»): cierra de forma suave, sin pasar por la dominante.'],
    ],
    tonic: [
      ['IV', 'open', 'Sale de la tónica hacia la subdominante: el movimiento más natural para empezar a moverse.'],
      ['V', 'tension', 'Va directo a la dominante: tensión inmediata que querrá volver.'],
      ['vi', 'open', 'El relativo menor: mismas notas casi, pero un color más triste.'],
      ['ii', 'open', 'Subdominante suave: abre el camino ii → V → I, típico del jazz y del pop.'],
    ],
    other: [
      ['V', 'return', 'Tu último acorde está fuera de la tonalidad: la dominante te devuelve a ella.'],
      ['I', 'return', 'Vuelve directo a la tónica para que el oído se ubique otra vez.'],
    ],
  },
  minor: {
    empty: [['i', 'open', 'Empieza en la tónica menor: deja clara la tonalidad desde el primer acorde.']],
    dominant: [
      ['i', 'resolve', 'La dominante pide volver a la tónica: resuelve y suena a final.'],
      ['bVI', 'surprise', 'Cadencia rota: en lugar de la tónica va al bVI. Sorprende y suena épico.'],
      ['iv', 'open', 'Retrocede a la subdominante: alarga la tensión sin cerrar.'],
    ],
    subdominant: [
      ['V', 'tension', 'De la subdominante a la dominante (mayor, con la sensible): tensión que pide la tónica.'],
      ['V7', 'tension', 'Lo mismo con séptima: más tensión, la vuelta a la tónica suena más fuerte.'],
      ['i', 'resolve', 'Cadencia plagal: cierra de forma suave, sin pasar por la dominante.'],
    ],
    tonic: [
      ['iv', 'open', 'Sale de la tónica hacia la subdominante menor: oscuro y natural.'],
      ['V', 'tension', 'Va directo a la dominante: tensión inmediata que querrá volver.'],
      ['bVI', 'open', 'Sube al bVI: abre el sonido, típico de baladas y música épica.'],
      ['bVII', 'open', 'Baja al bVII: suena modal y a rock, sin la tensión de la dominante.'],
    ],
    other: [
      ['V', 'return', 'Tu último acorde está fuera de la tonalidad: la dominante te devuelve a ella.'],
      ['i', 'return', 'Vuelve directo a la tónica para que el oído se ubique otra vez.'],
    ],
  },
};

/** Nombre en castellano de cada función, para explicar dónde estás. */
export const FUNCTION_LABEL: Record<TonalFunction, string> = {
  tonic: 'tónica (reposo)',
  subdominant: 'subdominante (se aleja del reposo)',
  dominant: 'dominante (tensión que pide resolver)',
  other: 'fuera de la tonalidad',
};

/**
 * Acordes que pueden seguir, con el porqué de cada uno. Reglas funcionales
 * simples (la dominante tiende a la tónica, etc.), sin azar: la misma
 * progresión da siempre las mismas sugerencias.
 */
export function explainNextChords(p: Progression): NextChordSuggestion[] {
  const last = p.chords[p.chords.length - 1];
  const fn: FnOrEmpty = last ? chordFunction(p.key, last) : 'empty';
  const out: NextChordSuggestion[] = [];
  for (const [roman, effect, reason] of NEXT_RULES[p.key.mode][fn]) {
    const chord = chordFromRoman(p.key, roman);
    if (chord) out.push({ chord, roman, effect, reason });
  }
  return out;
}

/**
 * Sugiere posibles acordes siguientes a partir del último acorde, usando reglas
 * funcionales simples (la dominante tiende a la tónica, etc.).
 */
export function suggestNextChords(p: Progression): Chord[] {
  return explainNextChords(p).map((s) => s.chord);
}

export function progressionToString(p: Progression): string {
  return `${keyToString(p.key)}: ${p.romans.join(' – ')}`;
}
