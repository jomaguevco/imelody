"""
Pulsos y comienzos de compás de una canción con la red neuronal «Beat This!» (Foscarin, Schlüter y
Widmer, ISMIR 2024; github.com/CPJKU/beat_this). Funciona con cualquier música, con o sin batería: el
detector anterior sacaba el tempo de la batería y, sin ella, la app ponía pulsos fijos a 100 BPM (en un
piano libre como «Final Duet» las notas caían todas fuera de la rejilla y la partitura salía llena de
semicorcheas a contratiempo).

Uso: python beats.py <mezcla.mp3> <salida.json>
Escribe {"version", "beats": [s...], "downbeats": [s...]}.
"""
import json
import os
import sys
import warnings

warnings.filterwarnings("ignore")

import librosa  # noqa: E402
import numpy as np  # noqa: E402

VERSION = "beat-this-final0-2"
SR = 22050


def checkpoint() -> str:
    base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
    local = os.path.join(base, "iMelody", "tools", "models", "beat_this", "final0.ckpt")
    # Si no está guardado junto a las herramientas, la librería lo busca (o descarga) por su nombre.
    return local if os.path.exists(local) else "final0"


def main() -> None:
    src, out = sys.argv[1], sys.argv[2]
    import torch
    from beat_this.inference import Audio2Beats

    y, _ = librosa.load(src, sr=SR, mono=True)
    device = "cuda" if torch.cuda.is_available() else "cpu"
    a2b = Audio2Beats(checkpoint_path=checkpoint(), device=device, dbn=False)
    beats, downbeats = a2b(y.astype(np.float32), SR)
    # Tiempos por compás (3 o 4) según los comienzos de compás de la red. Medido en GTZAN (999 fragmentos,
    # anotados a mano): 96,3 % de compases bien, frente al 95,0 % de suponer siempre 4/4.
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from beat_hmm import meter_from
    data = {
        "version": VERSION,
        "beats": [round(float(b), 3) for b in beats],
        "downbeats": [round(float(b), 3) for b in downbeats],
        "meter": meter_from(np.asarray(beats), np.asarray(downbeats)),
    }
    with open(out, "w", encoding="utf-8") as f:
        json.dump(data, f)


if __name__ == "__main__":
    main()
