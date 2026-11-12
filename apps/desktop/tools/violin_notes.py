"""Notas de un instrumento melódico de arco o viento (violín sobre todo) a partir de su altura
continua, no de un transcriptor de notas sueltas.

Basic Pitch parte cada nota de violín con vibrato en varias (en el banco Bach10, con el violín solo,
la precisión no pasa de 0,53). Aquí se sigue la altura cuadro a cuadro (pYIN, 10 ms), se quita el
vibrato con una mediana de ~120 ms y la nota se corta solo cuando la altura se queda en otro
semitono un rato o cuando el arco ataca de nuevo (subida de energía).

Uso: python violin_notes.py <audio> <salida.json> [fmin_hz=180] [fmax_hz=3500]
Escribe {"notes": [[inicio, fin, midi, confianza], ...]}.
"""
import json
import sys

import numpy as np
import librosa
import scipy.ndimage as ndi

SR = 22050
HOP = 220  # 10 ms


def track(y, fmin, fmax):
    f0, voiced, prob = librosa.pyin(y, fmin=fmin, fmax=fmax, sr=SR, frame_length=2048, hop_length=HOP, fill_na=np.nan)
    midi = 69 + 12 * np.log2(f0 / 440.0)
    return midi, voiced, prob


def segment(midi, voiced, prob, rms, min_len=0.09, med=13, hold=6, onset_db=6.0):
    """Notas a partir de la altura continua. `med` cuadros de mediana (vibrato fuera), `hold` cuadros
    seguidos en otro semitono para cambiar de nota, `onset_db` de subida para un ataque nuevo."""
    m = midi.copy()
    m[~voiced] = np.nan
    filled = np.where(np.isnan(m), 0, m)
    sm = ndi.median_filter(filled, size=med)
    sm[~voiced] = np.nan
    db = 20 * np.log10(rms + 1e-6)
    rise = np.r_[0, np.diff(ndi.uniform_filter1d(db, 3))]
    notes = []
    cur = None  # [inicio, semitono, confs]
    pending = None
    for i, v in enumerate(sm):
        if np.isnan(v):
            if cur is not None:
                notes.append((cur[0], i, cur[1], float(np.mean(cur[2]))))
                cur = None
            pending = None
            continue
        st = int(round(v))
        if cur is None:
            cur = [i, st, [prob[i]]]
            continue
        attack = rise[i] > onset_db / 3 and i - cur[0] > 8
        if st != cur[1]:
            pending = (pending[0], st) if pending and pending[1] == st else (i, st)
            if i - pending[0] + 1 >= hold:
                notes.append((cur[0], pending[0], cur[1], float(np.mean(cur[2]))))
                cur = [pending[0], st, [prob[i]]]
                pending = None
        else:
            pending = None
            if attack:
                notes.append((cur[0], i, cur[1], float(np.mean(cur[2]))))
                cur = [i, st, [prob[i]]]
            else:
                cur[2].append(prob[i])
    if cur is not None:
        notes.append((cur[0], len(sm), cur[1], float(np.mean(cur[2]))))
    t = HOP / SR
    return [[round(a * t, 3), round(b * t, 3), int(s), round(c, 3)] for a, b, s, c in notes if (b - a) * t >= min_len]


def transcribe(path, fmin=180.0, fmax=3500.0, **kw):
    y, _ = librosa.load(path, sr=SR, mono=True)
    midi, voiced, prob = track(y, fmin, fmax)
    rms = librosa.feature.rms(y=y, frame_length=2048, hop_length=HOP)[0][: len(midi)]
    if len(rms) < len(midi):
        rms = np.pad(rms, (0, len(midi) - len(rms)))
    return segment(midi, voiced, prob, rms, **kw)


def main():
    src, out = sys.argv[1], sys.argv[2]
    fmin = float(sys.argv[3]) if len(sys.argv) > 3 else 180.0
    fmax = float(sys.argv[4]) if len(sys.argv) > 4 else 3500.0
    notes = transcribe(src, fmin, fmax)
    json.dump({"model": "pyin-segment-1", "notes": notes}, open(out, "w", encoding="utf-8"))
    print(f"{len(notes)} notas")


if __name__ == "__main__":
    main()
