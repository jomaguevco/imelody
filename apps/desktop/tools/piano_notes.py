"""Notas del piano con el modelo de piano de ByteDance (Kong et al., 2021: «High-resolution piano
transcription with pedals»), que saca cada nota con su fuerza y el pedal.

Uso: python piano_notes.py <carpeta>/mix.mp3 <salida.json>
Escribe {"model", "version", "source", "notes": [[inicio_s, fin_s, midi, fuerza 0-1]], "pedals": [[ini, fin]]}.

El piano se saca de la MEZCLA, no de la pista «piano» de Demucs: el separador reparte el piano entre
otras pistas (guitarra, bajo, voz) y la pista sola pierde notas. En el banco (obras de MAESTRO con el
piano de cola de la app y el violín real de Bach10, scripts/piano-bench) el acierto de notas fue:
  Basic Pitch sobre la pista «piano» (lo de antes) .......... F1 0,54
  este modelo sobre la pista «piano» ........................ F1 0,69
  este modelo sobre el dúo entero (piano + violín) .......... F1 0,93 (igual que con el piano solo)
El violín apenas le confunde; la batería y la voz sí podrían, así que si suenan se restan antes.
Sin el modelo (o sin su paquete), se usa Basic Pitch sobre la pista del piano, como antes.
"""
import json
import os
import sys
import warnings

warnings.filterwarnings("ignore")

import librosa  # noqa: E402
import numpy as np  # noqa: E402

SR = 16000
MODEL_FILE = "note_F1=0.9677_pedal_F1=0.9186.pth"
# Una pista que suena menos que esto respecto a la mezcla está vacía (lo que queda es ruido del separador).
REMOVE_IF_ABOVE_DB = -25.0


def model_path():
    base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
    return os.path.join(base, "iMelody", "tools", "models", "piano", MODEL_FILE)


def level_db(x, ref):
    r = lambda y: 20 * np.log10(np.sqrt(np.mean(np.square(y))) + 1e-9)
    return r(x) - r(ref)


def prepared_audio(mix_path):
    """La mezcla, sin la batería ni la voz si de verdad suenan. Devuelve (audio, de dónde sale)."""
    folder = os.path.dirname(mix_path)
    mix, _ = librosa.load(mix_path, sr=SR, mono=True)
    removed = []
    # La batería, la voz, la guitarra y el bajo confunden al modelo (en el pop, una guitarra rasgueada
    # acababa escrita como piano): si suenan de verdad, se restan. «Otros» se queda: el banco mostró que
    # el violín y las cuerdas apenas le confunden y restarlos le quita notas de piano (0,93 → 0,82).
    for stem in ("drums", "vocals", "guitar", "bass"):
        p = os.path.join(folder, f"{stem}.mp3")
        if not os.path.exists(p):
            continue
        y, _ = librosa.load(p, sr=SR, mono=True)
        n = min(len(y), len(mix))
        if level_db(y[:n], mix[:n]) > REMOVE_IF_ABOVE_DB:
            mix = mix[:n] - y[:n]
            removed.append(stem)
    return mix.astype(np.float32), ("mezcla" + (" sin " + ", ".join({"drums": "batería", "vocals": "voz", "guitar": "guitarra", "bass": "bajo"}[s] for s in removed) if removed else ""))


def transcribe_bytedance(mix_path):
    import torch
    from piano_transcription_inference import PianoTranscription

    audio, source = prepared_audio(mix_path)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    pt = PianoTranscription(checkpoint_path=model_path(), device=device)
    res = pt.transcribe(audio, None)
    notes = sorted(
        ([round(float(e["onset_time"]), 3), round(float(e["offset_time"]), 3), int(e["midi_note"]), round(float(e["velocity"]) / 127, 3)] for e in res["est_note_events"]),
        key=lambda n: (n[0], n[2]),
    )
    pedals = [[round(float(e["onset_time"]), 3), round(float(e["offset_time"]), 3)] for e in res.get("est_pedal_events", [])]
    return notes, pedals, source, "bytedance-piano-0.9677" + ("" if device.type == "cuda" else "-cpu")


def transcribe_fallback(mix_path):
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from stem_notes import transcribe

    stem = os.path.join(os.path.dirname(mix_path), "piano.mp3")
    return transcribe(stem, "piano"), [], "pista del piano", "basic-pitch-0.4.0"


def piano_absent(mix_path):
    """¿La canción no tiene piano? Si la pista «piano» de Demucs casi no suena, no se busca piano en
    la mezcla (el modelo convertiría una guitarra o un sintetizador en notas de piano)."""
    stem = os.path.join(os.path.dirname(mix_path), "piano.mp3")
    if not os.path.exists(stem):
        return None
    mix, _ = librosa.load(mix_path, sr=8000, mono=True)
    y, _ = librosa.load(stem, sr=8000, mono=True)
    n = min(len(y), len(mix))
    db = level_db(y[:n], mix[:n])
    return round(float(db), 1) if db < NO_PIANO_DB else None


NO_PIANO_DB = -30.0


def main() -> None:
    src, out = sys.argv[1], sys.argv[2]
    absent = piano_absent(src)
    if absent is not None:
        with open(out, "w", encoding="utf-8") as f:
            json.dump({"model": "none", "instrument": "piano", "version": "bytedance-2", "notes": [], "silent": absent}, f)
        print(f"Sin piano en la canción ({absent} dB): sin notas")
        return
    try:
        if not os.path.exists(model_path()):
            raise FileNotFoundError("falta el modelo de piano")
        notes, pedals, source, model = transcribe_bytedance(src)
    except Exception as e:  # sin modelo o sin su paquete: lo de antes
        print(f"Modelo de piano no disponible ({e}); se usa Basic Pitch.", file=sys.stderr)
        notes, pedals, source, model = transcribe_fallback(src)
    # Sin el modelo, otra versión: al instalarlo, la canción se vuelve a transcribir con él.
    version = "bytedance-2" if model.startswith("bytedance") else "fallback-1"
    result = {"model": model, "instrument": "piano", "version": version, "source": source, "notes": notes, "pedals": pedals}
    with open(out, "w", encoding="utf-8") as f:
        json.dump(result, f)
    print(f"{len(notes)} notas de piano ({model}, desde la {source})")


if __name__ == "__main__":
    main()
