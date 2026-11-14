"""Notas de una pista separada (guitarra, bajo, piano o voz) con Basic Pitch (red neuronal, modelo ONNX).

Uso: python stem_notes.py <pista.mp3> <salida.json> <guitar|bass|piano|vocals|other>
Escribe {"model": ..., "notes": [[inicio_s, fin_s, midi, intensidad], ...]} ordenadas por inicio.

La guitarra se separa antes por el estéreo (guitar_layers.py): si la solista y el acompañamiento
están en sitios distintos de la mezcla, cada capa se transcribe aparte y se guarda también
"lead": las notas de la solista ("layers": cómo se separó). En un banco de pruebas con guitarras
reales (GuitarSet) mezcladas con canciones, el reparto pasa de un 60 % a un 85-95 % de acierto.
"""
import os
import shutil
import tempfile
import json
import logging
import sys
import warnings

warnings.filterwarnings("ignore")
logging.disable(logging.WARNING)

from basic_pitch import FilenameSuffix, build_icassp_2022_model_path  # noqa: E402
from basic_pitch.inference import predict  # noqa: E402

# Registro de cada instrumento (Hz) y lo más corta que puede ser una nota (ms).
RANGES = {
    "guitar": dict(minimum_frequency=75, maximum_frequency=1400, minimum_note_length=80),
    "bass": dict(minimum_frequency=28, maximum_frequency=420, minimum_note_length=90),
    "piano": dict(minimum_frequency=27, maximum_frequency=4200, minimum_note_length=60),
    # La voz: de un bajo profundo (E2) a una soprano (C6); una sílaba cantada dura al menos 100 ms.
    "vocals": dict(minimum_frequency=80, maximum_frequency=1100, minimum_note_length=100),
    # Lo demás (cuerdas, vientos, metales, sintes): del chelo a la flauta.
    "other": dict(minimum_frequency=60, maximum_frequency=2400, minimum_note_length=90),
    # Ukelele (sobre la MEZCLA: Demucs no tiene pista de ukelele y lo reparte entre guitarra, piano, voz y
    # otros). Del Do4 (Sol4 agudo; Sol3 con Sol grave) al traste 15 de la 1.ª.
    "ukulele": dict(minimum_frequency=180, maximum_frequency=1500, minimum_note_length=100),
}
# Umbrales de la red por instrumento (medidos). Ukelele: con la TAB que se ve en un vídeo real como respuesta
# correcta (Talesweaver «Reminiscence»), 0,5/0,3 daba F1 0,18 (1225 notas para 285); 0,8/0,5 + limpieza, 0,77.
THRESHOLDS = {"ukulele": (0.8, 0.5)}


def transcribe(src, instrument):
    # Guitarra: la red de Kong adaptada a guitarra (guitar_kong.py) si está; mide bastante mejor que Basic Pitch.
    if instrument == "guitar":
        try:
            sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
            import guitar_kong

            if guitar_kong.available():
                return guitar_kong.transcribe(src)
        except Exception as e:  # sin la red (o sin gráfica que la aguante): Basic Pitch, como antes
            print(f"Red de guitarra no disponible ({e}); se usa Basic Pitch.", file=sys.stderr)
    _, _, events = predict(
        src,
        build_icassp_2022_model_path(FilenameSuffix.onnx),
        onset_threshold=THRESHOLDS.get(instrument, (0.5, 0.3))[0],
        frame_threshold=THRESHOLDS.get(instrument, (0.5, 0.3))[1],
        melodia_trick=True,
        **RANGES.get(instrument, RANGES["guitar"]),
    )
    return sorted(
        ([round(float(s), 3), round(float(e), 3), int(p), round(float(a), 3)] for s, e, p, a, *_ in events),
        key=lambda n: (n[0], n[2]),
    )


def melody_clean(notes, lowest=60):
    """Ukelele: fuera los armónicos (12, 19 o 24 semitonos sobre una nota que empieza a la vez y suena igual o
    más) y lo que empieza a la vez que una nota más aguda y no suena más fuerte (el acompañamiento: la TAB
    lleva la melodía arriba)."""
    keep = []
    for n in sorted(n for n in notes if n[2] >= lowest):
        if any(abs(k[0] - n[0]) < 0.06 and n[2] - k[2] in (12, 19, 24) and k[3] >= n[3] * 0.8 for k in keep[-8:]):
            continue
        keep.append(n)
    return [n for n in keep if not any(k is not n and abs(k[0] - n[0]) < 0.05 and k[2] > n[2] and k[3] >= n[3] for k in keep)]


def guitar_layers(src):
    """Solista y acompañamiento por el estéreo; None si la mezcla no los separa."""
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from guitar_layers import split
    from guitar_roles import pick_roles

    tmp = tempfile.mkdtemp(prefix="imelody-gtr-")
    try:
        info = split(src, tmp)
        files = sorted(f for f in os.listdir(tmp) if f.endswith(".wav"))
        if info.get("split") in (None, "none") or not files:
            return None, info
        layer_notes = {f: transcribe(os.path.join(tmp, f), "guitar") for f in files}
        lead, rhythm, why = pick_roles(layer_notes, info.get("hint"), info.get("stats"))
        info["roles"] = why
        return (lead, rhythm), info
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def silent(src):
    """¿La pista está prácticamente vacía? Basic Pitch normaliza el audio: con una pista vacía amplifica
    el ruido que deja el separador y lo convierte en cientos de notas inventadas (en «OMORI – Final
    Duet», piano y violín, la guitarra, el bajo y la voz estaban a −60 dB y salían 1500 notas)."""
    mix = os.path.join(os.path.dirname(src), "mix.mp3")
    if not os.path.exists(mix):
        return None
    import librosa
    import numpy as np

    r = lambda p: 20 * np.log10(np.sqrt(np.mean(np.square(librosa.load(p, sr=8000, mono=True)[0]))) + 1e-9)
    db = r(src) - r(mix)
    return round(float(db), 1) if db < SILENT_DB else None


# Una pista 35 dB por debajo de la mezcla no tiene ese instrumento: es lo que se cuela del separador.
SILENT_DB = -35.0
# Sube cuando cambia cómo se transcribe una pista (igual que NOTES_VERSION en media.cjs).
VERSION = {"guitar": "kong-2", "bass": "silent-1", "vocals": "silent-1", "other": "silent-1", "piano": "silent-1", "ukulele": "uke-1"}


def main() -> None:
    src, out = sys.argv[1], sys.argv[2]
    instrument = sys.argv[3] if len(sys.argv) > 3 else "guitar"
    # La misma versión que espera media.cjs (NOTES_VERSION): si no coincide, se vuelve a transcribir.
    result = {"model": "basic-pitch-0.4.0", "instrument": instrument, "version": VERSION.get(instrument)}
    if instrument == "guitar":
        try:
            sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
            import guitar_kong

            if guitar_kong.available():
                result["model"] = guitar_kong.model_name()
        except Exception:
            pass
    try:
        quiet = None if os.path.basename(src) == "mix.mp3" else silent(src)
    except Exception:
        quiet = None
    if quiet is not None:
        result.update({"notes": [], "silent": quiet})
        with open(out, "w", encoding="utf-8") as f:
            json.dump(result, f)
        print(f"Pista vacía ({quiet} dB respecto a la mezcla): sin notas")
        return
    layered = None
    if instrument == "guitar":
        try:
            layered, info = guitar_layers(src)
            result["layers"] = {k: v for k, v in info.items() if k in ("split", "peaks", "hint", "roles", "sideEnergy", "stats")}
        except Exception as e:  # sin capas, la guitarra entera como siempre
            result["layers"] = {"split": "error", "error": str(e)[:200]}
    if layered and layered[0]:
        lead, rhythm = layered
        notes = sorted(lead + rhythm, key=lambda n: (n[0], n[2]))
        result["lead"] = sorted(lead, key=lambda n: (n[0], n[2]))
    else:
        notes = layered[1] if layered else transcribe(src, instrument)
        if instrument == "ukulele":
            notes = melody_clean(notes)
        notes = sorted(notes, key=lambda n: (n[0], n[2]))
    result["notes"] = notes
    with open(out, "w", encoding="utf-8") as f:
        json.dump(result, f)
    print(f"{len(notes)} notas" + (f", {len(result['lead'])} de la solista" if result.get("lead") else ""))


if __name__ == "__main__":
    main()
