"""Banco del violín: Bach10 (violín, clarinete, saxo y fagot reales, anotados nota a nota) mezclado
con batería, bajo y voz de canciones de la biblioteca, como en un vídeo musical.

Uso: python -I make_violin_mixes.py <bach10> <Videos> <salida>
Escribe <salida>/<pieza>/mix.wav, violin.wav (limpio, para el techo) y truth.json
({"violin": [[ini, fin, midi]], "others": [...]}).
"""
import json
import os
import random
import sys

import numpy as np
import scipy.io as sio
import soundfile as sf
import librosa

SR = 44100
HOP, OFF = 0.01, 0.023  # Bach10: cuadros cada 10 ms, ventana de 46 ms


def notes_of(mat, inst):
    g = sio.loadmat(mat)["GTNotes"]
    out = []
    for n in g.flat[inst].flat:
        frames, pitch = n[0], n[1]
        if not len(frames):
            continue
        out.append([round((frames[0] - 1) * HOP + OFF, 3), round((frames[-1] - 1) * HOP + OFF, 3), int(round(float(np.median(pitch))))])
    return sorted(out)


def rms(x):
    return float(np.sqrt(np.mean(np.square(x)) + 1e-12))


def main():
    root, videos, out = sys.argv[1:4]
    rng = random.Random(3)
    songs = [d for d in sorted(os.listdir(videos)) if all(os.path.exists(os.path.join(videos, d, f"{s}.mp3")) for s in ("drums", "bass", "vocals"))]
    rng.shuffle(songs)
    for k, piece in enumerate(sorted(p for p in os.listdir(root) if p[:2].isdigit())):
        d = os.path.join(root, piece)
        tracks = {i: librosa.load(os.path.join(d, f"{piece}-{i}.wav"), sr=SR)[0] for i in ("violin", "clarinet", "saxphone", "bassoon")}
        L = min(len(v) for v in tracks.values())
        mat = os.path.join(d, f"{piece}-GTNotes.mat")
        violin = notes_of(mat, 0)
        others = sorted(notes_of(mat, 1) + notes_of(mat, 2) + notes_of(mat, 3))
        song = songs[k % len(songs)]
        st = [librosa.load(os.path.join(videos, song, f"{s}.mp3"), sr=SR, mono=False)[0] for s in ("drums", "bass", "vocals")]
        tot = min(v.shape[1] for v in st)
        off = int(min(max(0, tot - L - SR), tot * 0.3))
        back = sum(v[:, off : off + L] for v in st)
        if back.shape[1] < L:
            back = np.pad(back, ((0, 0), (0, L - back.shape[1])))
        g = rms(back) / 2.5
        ens = sum(tracks[i][:L] / rms(tracks[i][:L]) * g * (1.2 if i == "violin" else 0.8) for i in tracks)
        mix = back + np.stack([ens, ens])
        mix = mix / max(1.0, float(np.max(np.abs(mix))) / 0.98)
        o = os.path.join(out, piece)
        os.makedirs(o, exist_ok=True)
        sf.write(os.path.join(o, "mix.wav"), mix.T, SR)
        v = tracks["violin"][:L]
        sf.write(os.path.join(o, "violin.wav"), v / max(1e-6, float(np.max(np.abs(v)))) * 0.9, SR)
        json.dump({"violin": violin, "others": others, "backing": song}, open(os.path.join(o, "truth.json"), "w", encoding="utf-8"))
        print(piece, "+", song, len(violin), "notas de violín", flush=True)


if __name__ == "__main__":
    main()
