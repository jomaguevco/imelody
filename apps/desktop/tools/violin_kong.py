"""Notas de violín con la red de Kong et al. (la de piano de ByteDance) afinada para violín en casa (14-11-2026):
8000 pasos con MusicNet (violín, etiquetas EM) + URMP (pistas aisladas ×4 y mezclas), con acompañamiento por encima.
Pesos en .safetensors (solo números, no ejecuta código al cargarse) en tools/models/violin/violin-ft.safetensors.

Si el archivo no está, violin_notes.py sigue con pYIN.
"""
import os

import numpy as np

SR = 16000
VIOLIN_MIDI = (55, 103)  # Sol3 (cuerda al aire) .. Sol7


def model_file():
    base = os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), "iMelody", "tools", "models", "violin")
    p = os.path.join(base, "violin-ft.safetensors")
    return p if os.path.exists(p) else None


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
    return pt


def model_name():
    return "kong-violin-ft"


def transcribe(src):
    """[[inicio_s, fin_s, midi, fuerza 0-1]] ordenadas."""
    import librosa
    import torch

    y, _ = librosa.load(src, sr=SR, mono=True)
    with torch.no_grad():
        res = _transcriber().transcribe(y.astype(np.float32), None)
    lo, hi = VIOLIN_MIDI
    return sorted(
        (
            [round(float(e["onset_time"]), 3), round(float(e["offset_time"]), 3), int(e["midi_note"]), round(float(e["velocity"]) / 127, 3)]
            for e in res["est_note_events"]
            if lo <= int(e["midi_note"]) <= hi
        ),
        key=lambda n: (n[0], n[2]),
    )
