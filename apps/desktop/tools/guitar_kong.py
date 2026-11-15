"""Notas de guitarra con la red de alta resolución de Kong et al. adaptada a guitarra (Riley et al. 2024,
pesos «guitar_kroma» de xavriley/midi-transcription-models, licencia MIT, en .safetensors: solo números,
no ejecuta código al cargarse).

Medido en noviembre de 2026 (F1 de notas, inicio ±50 ms, altura exacta):
  guitarra sola (GuitarSet, intérprete 05) ........ Basic Pitch 0,85 → esta red 0,917
  12 canciones de prueba (guitarras del 05 con batería, bajo y voz de otras canciones, pista «guitarra» de
  Demucs, como en la app) .......................... Basic Pitch 0,684 → esta red 0,782
En ukelele (vídeo con TAB) no mejoró a Basic Pitch: el ukelele sigue en stem_notes.py modo «ukulele».

guitar-ft.safetensors (13-11-2026) = «guitar-gaps-paper-version-12200_iterations» de Riley (mismo repo, MIT):
  GuitarSet-05 0,949 · pista Demucs 0,823 · eléctrica DI (EGDB test) 0,878 (kroma: 0,917 · 0,782 · 0,858).
guitar-ft.safetensors (14-11-2026) = esa red afinada 6000 pasos con GAPS + EGDB DI y acompañamiento (batería, bajo,
  voz) por encima: GuitarSet-05 0,941 · pista Demucs 0,825 · mezcla entera 0,760 · EGDB DI 0,880 · EGDB con ampli
  0,672 (la de Riley: 0,529) · grabaciones reales 0,901. La anterior queda en guitar-paper12200.safetensors.bak.

Si hay una versión afinada en casa (guitar-ft.safetensors, mismo formato), se usa esa.
"""
import os

import numpy as np

SR = 16000
GUITAR_MIDI = (40, 90)  # Mi2 (6.ª al aire) .. traste 24 de la 1.ª y un poco más


def model_file():
    base = os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), "iMelody", "tools", "models", "guitar")
    for name in ("guitar-ft.safetensors", "guitar_kroma.safetensors"):
        p = os.path.join(base, name)
        if os.path.exists(p):
            return p
    return None


def available():
    try:
        import piano_transcription_inference  # noqa: F401
        import safetensors  # noqa: F401
    except Exception:
        return False
    return model_file() is not None


_cache = {}


def _transcriber():
    if "pt" in _cache:
        return _cache["pt"]
    import torch
    from piano_transcription_inference import PianoTranscription
    from piano_transcription_inference.models import Regress_onset_offset_frame_velocity_CRNN
    from safetensors.torch import load_file

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model = Regress_onset_offset_frame_velocity_CRNN(frames_per_second=100, classes_num=88)
    sd = {k: (v.float() if v.is_floating_point() else v) for k, v in load_file(model_file()).items()}
    model.load_state_dict(sd)
    model.to(device).eval()
    # El envoltorio de inferencia del paquete (trozos de 10 s solapados y postproceso), sin cargar un .pth.
    pt = PianoTranscription.__new__(PianoTranscription)
    pt.segment_samples = SR * 10
    pt.frames_per_second = 100
    pt.classes_num = 88
    pt.onset_threshold = 0.3
    pt.offset_threshod = 0.3
    pt.frame_threshold = 0.1
    pt.pedal_offset_threshold = 0.2
    pt.model = model
    _cache["pt"] = pt
    _cache["name"] = os.path.basename(model_file()).replace(".safetensors", "")
    return pt


def model_name():
    return "kong-" + (os.path.basename(model_file() or "none").replace(".safetensors", ""))


def transcribe(src):
    """[[inicio_s, fin_s, midi, fuerza 0-1]] ordenadas."""
    import librosa
    import torch

    y, _ = librosa.load(src, sr=SR, mono=True)
    with torch.no_grad():
        res = _transcriber().transcribe(y.astype(np.float32), None)
    lo, hi = GUITAR_MIDI
    return sorted(
        (
            [round(float(e["onset_time"]), 3), round(float(e["offset_time"]), 3), int(e["midi_note"]), round(float(e["velocity"]) / 127, 3)]
            for e in res["est_note_events"]
            if lo <= int(e["midi_note"]) <= hi
        ),
        key=lambda n: (n[0], n[2]),
    )
