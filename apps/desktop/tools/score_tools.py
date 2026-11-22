"""Herramientas de partituras y tablaturas para las descargas de iMelody.

  score_tools.py midi2xml <entrada.mid> <salida.musicxml>
      MIDI -> MusicXML (music21). Para los MIDI de Mutopia, que salen de la partitura y son exactos.
  score_tools.py corpus-search <texto>
      Busca en el corpus de music21 (sin internet): JSON con título, compositor, ruta y número.
  score_tools.py corpus-export <ruta> <número|-> <salida.musicxml>
      Exporta una obra del corpus a MusicXML.
  score_tools.py gp <archivo.gp3|gp4|gp5>
      Lee una tablatura de Guitar Pro (pyguitarpro): JSON con las pistas, su afinación y cada nota
      con su cuerda y traste exactos.

La última línea de la salida es siempre el JSON del resultado.
"""
import json
import re
import sys


def out(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def midi2xml(src, dst, title=""):
    from music21 import converter, metadata

    s = converter.parse(src, quantizePost=True, quarterLengthDivisors=(4, 3))
    if title:
        s.metadata = s.metadata or metadata.Metadata()
        s.metadata.title = title
        s.metadata.movementName = title
        s.metadata.composer = ""
    s.write("musicxml", fp=dst)
    out({"ok": True, "parts": len(s.parts)})


def corpus_search(query):
    from music21 import corpus

    seen = set()
    results = []
    for field in ("composer", "title"):  # primero las obras del compositor buscado
        try:
            found = corpus.search(query, field)
        except Exception:
            continue
        for b in found:
            key = (str(b.sourcePath), b.number)
            if key in seen:
                continue
            seen.add(key)
            m = b.metadata
            title = (m.title or m.movementName or str(b.sourcePath).replace("\\", "/").split("/")[-1]).strip().rstrip(".")
            if re.search(r"\.(mxl|xml|musicxml|krn|abc|mid)$", title, re.I):  # sin título: el del archivo
                bwv = re.match(r"bwv(\d+(?:\.\d+)?)", title, re.I)
                title = f"Coral BWV {bwv.group(1)}" if bwv else re.sub(r"\.[a-z]+$", "", title, flags=re.I).replace("_", " ")
            results.append({
                "path": str(b.sourcePath).replace("\\", "/"),
                "number": b.number,
                "title": title,
                "composer": (m.composer or "").strip(),
            })
            if len(results) >= 60:
                break
    out({"results": results})


def corpus_export(path, number, dst):
    from music21 import corpus

    s = corpus.parse(path, number=None if number in ("-", "", "None") else int(number))
    if hasattr(s, "scores") and not hasattr(s, "parts"):  # un archivo con varias obras: la primera
        s = s.scores[0]
    s.write("musicxml", fp=dst)
    out({"ok": True})


def gp(src):
    try:
        import guitarpro
    except ImportError:
        out({"error": "missing-guitarpro"})
        return
    song = guitarpro.parse(src)
    tracks = []
    for t in song.tracks:
        if t.isPercussionTrack:
            continue
        # Cuerdas de la más grave a la más aguda (en Guitar Pro la 1 es la más aguda).
        strings = sorted(t.strings, key=lambda s: s.number, reverse=True)
        tuning = [s.value for s in strings]
        index_of = {s.number: i for i, s in enumerate(strings)}
        notes = []
        start = 0.0  # en negras desde el principio
        tempo = song.tempo
        for measure in t.measures:
            header = measure.header
            length = header.timeSignature.numerator * 4.0 / header.timeSignature.denominator.value
            voice = measure.voices[0] if measure.voices else None
            at = start
            for beat in (voice.beats if voice else []):
                dur = 4.0 / beat.duration.value
                if beat.duration.isDotted:
                    dur *= 1.5
                if beat.duration.tuplet and beat.duration.tuplet.enters:
                    dur *= beat.duration.tuplet.times / beat.duration.tuplet.enters
                for n in beat.notes:
                    if n.type == guitarpro.NoteType.rest or n.type == guitarpro.NoteType.dead:
                        continue
                    if n.type == guitarpro.NoteType.tie:
                        continue  # la nota ligada sigue sonando: no se vuelve a pulsar
                    i = index_of.get(n.string)
                    if i is None:
                        continue
                    notes.append([round(at, 4), round(dur, 4), i, n.value])  # traste sobre la cejilla
                at += dur
            start += length
        tracks.append({
            "name": t.name.strip() or f"Pista {t.number}",
            "tuning": tuning,
            "capo": t.offset,
            "notes": notes,
            "beats": song.tracks[0].measures[0].header.timeSignature.numerator if t.measures else 4,
        })
    out({"title": song.title or "", "artist": song.artist or "", "tempo": tempo, "tracks": tracks})


if __name__ == "__main__":
    cmd, *args = sys.argv[1:]
    try:
        {"midi2xml": midi2xml, "corpus-search": corpus_search, "corpus-export": corpus_export, "gp": gp}[cmd](*args)
    except Exception as e:  # el error en la última línea, para la app
        out({"error": str(e) or e.__class__.__name__})
