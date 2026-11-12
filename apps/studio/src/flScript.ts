/**
 * Genera un script del Piano Roll de FL Studio con la progresión, la melodía y la toma actuales.
 *
 * Es la conexión que funciona con las dos apps abiertas y sin instalar nada: iMelody
 * reescribe el archivo cada vez que cambias algo, y en FL lo lanzas desde el Piano Roll
 * sobre el canal que quieras, con vista previa y sin tocar el resto de tu proyecto.
 */
import {
  type Chord,
  chroma,
  guitarFretsToMidi,
  rankGuitarShapes,
  toMidi,
  voicing,
} from '@imelody/core';

/** Notas para enviar a FL: la digitación que tocaste, o una voz cómoda si no se sabe. */
export function guitarVoicing(c: Chord, played: number[]): number[] {
  const shape = rankGuitarShapes(chroma(c.root), c.type, played)[0];
  return shape ? guitarFretsToMidi(shape) : voicing(c, 3).map(toMidi);
}

export interface FlChord {
  name: string;
  /** Notas MIDI del acorde. */
  notes: number[];
}

export interface FlMelodyNote {
  midi: number;
  /** Inicio y duración en pulsos, desde el comienzo de la progresión. */
  start: number;
  length: number;
}

export interface FlTake {
  bpm: number;
  chords: (FlChord & { start: number; length: number })[];
  melody: FlMelodyNote[];
}

export interface FlScriptData {
  chords: FlChord[];
  melody: FlMelodyNote[];
  beatsPerChord: number;
  /** Toma grabada con ritmo, si la hay. */
  take?: FlTake | null;
}

/** JSON es Python válido para listas de números y textos ASCII escapados. */
const toPython = (value: unknown) =>
  JSON.stringify(value)
    .replace(/[\u0080-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
    .replace(/\bnull\b/g, 'None');

export function buildPianoRollScript(data: FlScriptData): string {
  const take = data.take ?? null;
  const summary = (take ? take.chords : data.chords).map((c) => c.name).join(' ') || 'sin acordes';
  return `# Generado por iMelody: se reescribe al cambiar tu progresion. No lo edites a mano.
import flpianoroll as flp

CHORDS = ${toPython(data.chords)}
MELODY = ${toPython(data.melody)}
BEATS_PER_CHORD = ${data.beatsPerChord}
TAKE = ${toPython(take)}
SUMMARY = ${toPython(summary)}

WHAT = ['Acordes', 'Melodia', 'Acordes y melodia', 'Solo el bajo', 'Arpegio']
TAKE_WHAT = ['Toma: acordes y melodia', 'Toma: acordes', 'Toma: melodia']
OPTIONS = (TAKE_WHAT if TAKE else []) + WHAT
WHERE = ['Despues de lo que ya hay', 'Al principio', 'En la seleccion de la linea de tiempo']


def createDialog():
    text = 'Inserta lo que tienes en iMelody en este canal.'
    if TAKE:
        text += ' La toma se grabo a ' + str(TAKE['bpm']) + ' BPM: pon FL a ese tempo para que coincida.'
    form = flp.ScriptDialog('iMelody: ' + SUMMARY, text)
    form.AddInputCombo('Insertar', OPTIONS, 0)
    form.AddInputCombo('Donde', WHERE, 0)
    form.AddInputKnobInt('Pulsos por acorde', BEATS_PER_CHORD, 1, 16, 'Solo para acordes y melodia sin ritmo: una toma usa sus propios tiempos.')
    form.AddInputKnobInt('Octavas', 0, -3, 3)
    form.AddInputCheckbox('Nombres de acordes', True)
    return form


def add_note(number, time, length, color=0, velocity=0.8):
    note = flp.Note()
    note.number = int(number)
    note.time = int(time)
    note.length = max(1, int(length))
    note.color = int(color)
    note.velocity = velocity
    flp.score.addNote(note)


def add_marker(time, name):
    marker = flp.Marker()
    marker.time = int(time)
    marker.name = name
    flp.score.addMarker(marker)


def start_position(where):
    if where == 2:
        selection = flp.score.getTimelineSelection()
        if selection and selection[0] >= 0 and selection[1] > selection[0]:
            return selection[0]
    if where == 0:
        end = 0
        for i in range(flp.score.noteCount):
            n = flp.score.getNote(i)
            end = max(end, n.time + n.length)
        if end > 0:
            bar = flp.score.PPQ * 4
            return ((end + bar - 1) // bar) * bar
    return 0


def insert_take(what, origin, shift, names):
    ppq = flp.score.PPQ
    if what in (0, 1):
        for chord in TAKE['chords']:
            at = origin + chord['start'] * ppq
            if names:
                add_marker(at, chord['name'])
            for number in chord['notes']:
                add_note(number + shift, at, chord['length'] * ppq)
    if what in (0, 2):
        for n in TAKE['melody']:
            add_note(n['midi'] + shift, origin + n['start'] * ppq, n['length'] * ppq, 1 if what == 0 else 0, 0.9)


def apply(form):
    what = int(form.GetInputValue('Insertar'))
    where = int(form.GetInputValue('Donde'))
    beats = int(form.GetInputValue('Pulsos por acorde'))
    shift = int(form.GetInputValue('Octavas')) * 12
    names = bool(form.GetInputValue('Nombres de acordes'))
    ppq = flp.score.PPQ
    origin = start_position(where)
    per_chord = beats * ppq

    if TAKE:
        if what < len(TAKE_WHAT):
            insert_take(what, origin, shift, names)
            return
        what -= len(TAKE_WHAT)

    if what in (0, 2, 3, 4):
        for index, chord in enumerate(CHORDS):
            at = origin + index * per_chord
            notes = sorted(chord['notes'])
            if not notes:
                continue
            if names:
                add_marker(at, chord['name'])
            if what == 3:
                add_note(notes[0] + shift, at, per_chord)
            elif what == 4:
                step = per_chord / len(notes)
                for k, number in enumerate(notes):
                    add_note(number + shift, at + k * step, step)
            else:
                for number in notes:
                    add_note(number + shift, at, per_chord)

    if what in (1, 2):
        scale = beats / BEATS_PER_CHORD if BEATS_PER_CHORD else 1
        for n in MELODY:
            add_note(n['midi'] + shift, origin + n['start'] * scale * ppq, n['length'] * scale * ppq, 1 if what == 2 else 0, 0.9)
`;
}
