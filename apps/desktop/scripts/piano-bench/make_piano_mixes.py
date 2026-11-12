"""Banco del piano: obras de la parte de prueba de MAESTRO (pianistas reales, MIDI exacto de un
Disklavier) tocadas con el piano de cola grabado de la app (Salamander), solas y en dúo con el violín
real de Bach10, como «OMORI – Final Duet».

Uso: python -I make_piano_mixes.py <maestro.csv> <maestro-midi.zip> <samples/piano> <bach10> <salida>
Escribe <salida>/<pieza>/piano.wav, duet.wav y truth.json ({"piano": [[ini, fin, midi, vel]]}).
"""
import csv
import io
import json
import os
import random
import sys
import zipfile

import librosa
import mido
import numpy as np
import soundfile as sf

SR = 44100
EXCERPT = (20.0, 50.0)  # 30 s de cada obra
PIECES = 8
NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]


def midi_notes(data):
    """Notas del MIDI con el pedal derecho aplicado (como suenan): [ini, fin, midi, vel]."""
    mid = mido.MidiFile(file=io.BytesIO(data))
    t = 0.0
    on, notes, pedal, held = {}, [], False, []
    for msg in mid:
        t += msg.time
        if msg.type == "control_change" and msg.control == 64:
            down = msg.value >= 64
            if pedal and not down:
                for n in held:
                    n[1] = t
                held = []
            pedal = down
        elif msg.type == "note_on" and msg.velocity > 0:
            if msg.note in on:  # nota repetida sin soltar
                n = on.pop(msg.note)
                n[1] = t
            n = [t, None, msg.note, msg.velocity]
            on[msg.note] = n
            notes.append(n)
        elif msg.type in ("note_off", "note_on"):
            n = on.pop(msg.note, None)
            if n:
                n[1] = t
                if pedal:
                    held.append(n)
    for n in notes:
        if n[1] is None:
            n[1] = t
    return notes


def load_samples(folder):
    s = {}
    for f in os.listdir(folder):
        name = f[:-4]
        letter = name[:-1]
        octave = int(name[-1])
        if letter not in NAMES:
            continue
        midi = (octave + 1) * 12 + NAMES.index(letter)
        y, _ = librosa.load(os.path.join(folder, f), sr=SR, mono=True)
        s[midi] = y
    return s


def render(notes, samples, length):
    out = np.zeros(int(length * SR) + SR * 4, dtype=np.float32)
    keys = sorted(samples)
    for s, e, m, v in notes:
        base = min(keys, key=lambda k: abs(k - m))
        y = samples[base]
        if m != base:  # reafinar desde la muestra más cercana (como hace la app)
            y = librosa.resample(y, orig_sr=SR * 2 ** ((m - base) / 12), target_sr=SR)
        dur = max(0.05, e - s)
        n = min(len(y), int((dur + 0.25) * SR))
        seg = y[:n].copy()
        rel = int(0.25 * SR)
        k = int(dur * SR)
        if k < n:  # al soltar, se apaga en 0,25 s
            fade = np.zeros(n - k, dtype=np.float32)
            m2 = min(rel, n - k)
            fade[:m2] = np.linspace(1, 0, m2)
            seg[k:] *= fade
        gain = (v / 127) ** 1.6
        i = int(s * SR)
        out[i : i + n] += seg[: len(out) - i] * gain
    return out[: int(length * SR)]


def rms(x):
    return float(np.sqrt(np.mean(np.square(x)) + 1e-12))


def main():
    meta, zpath, sfolder, bach, out = sys.argv[1:6]
    rows = [r for r in csv.DictReader(open(meta, encoding="utf-8")) if r["split"] == "test"]
    rng = random.Random(7)
    rows = rng.sample(rows, PIECES)
    samples = load_samples(sfolder)
    violins = sorted(
        os.path.join(bach, d, f)
        for d in os.listdir(bach)
        if os.path.isdir(os.path.join(bach, d))
        for f in os.listdir(os.path.join(bach, d))
        if f.endswith("-violin.wav")
    )
    z = zipfile.ZipFile(zpath)
    names = {n.split("/", 1)[-1]: n for n in z.namelist()}
    a, b = EXCERPT
    for k, r in enumerate(rows):
        piece = f"{k:02d}-{r['canonical_composer'].split()[-1]}"
        d = os.path.join(out, piece)
        os.makedirs(d, exist_ok=True)
        notes = [n for n in midi_notes(z.read(names[r["midi_filename"]])) if a <= n[0] < b]
        notes = [[round(n[0] - a, 4), round(min(n[1], b + 3) - a, 4), n[2], n[3]] for n in notes]
        piano = render(notes, samples, b - a)
        piano *= 0.25 / (np.max(np.abs(piano)) + 1e-9)
        vio, _ = librosa.load(violins[k % len(violins)], sr=SR, mono=True)
        vio = np.tile(vio, int(np.ceil(len(piano) / len(vio))))[: len(piano)]
        vio *= 0.8 * rms(piano) / rms(vio)  # el violín casi tan fuerte como el piano, como en un dúo
        duet = piano + vio
        duet *= 0.9 / max(1e-9, float(np.max(np.abs(duet))))
        sf.write(os.path.join(d, "piano.wav"), piano, SR)
        sf.write(os.path.join(d, "duet.wav"), duet, SR)
        json.dump({"piano": notes, "title": f"{r['canonical_composer']} – {r['canonical_title']}"}, open(os.path.join(d, "truth.json"), "w", encoding="utf-8"))
        print(piece, len(notes), "notas")


if __name__ == "__main__":
    main()
