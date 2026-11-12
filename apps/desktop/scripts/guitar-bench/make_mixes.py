"""Banco de pruebas de guitarras: mezclas realistas con la verdad nota a nota.

Toma de GuitarSet (guitarras reales grabadas con micrófono y anotadas nota a nota) una toma de
acompañamiento (comp) y una de solo del mismo tema, y las mezcla con batería, bajo y voz de una
canción real ya separada en la biblioteca. Así se sabe exactamente qué tocó cada guitarra.

Uso: python make_mixes.py <guitarset> <carpeta Videos> <salida> [n]
Escribe en <salida>/<id>/: mix.wav, truth.json ({comp, solo: [[ini, fin, midi]], beats, chords}).
Cada mezcla sale en dos versiones: guitarras al centro (lo más difícil) y abiertas en estéreo.
"""
import json
import os
import random
import sys

import numpy as np
import soundfile as sf
import librosa

SR = 44100


def jams_notes(path):
    with open(path, encoding="utf-8") as f:
        j = json.load(f)
    notes, beats, chords = [], [], []
    for ann in j["annotations"]:
        ns = ann["namespace"]
        data = ann["data"]
        if isinstance(data, dict):  # formato antiguo: listas por campo
            data = [dict(time=t, duration=d, value=v) for t, d, v in zip(data["time"], data["duration"], data["value"])]
        if ns == "note_midi":
            for o in data:
                notes.append([float(o["time"]), float(o["time"]) + float(o["duration"]), int(round(float(o["value"])))])
        elif ns == "beat_position":
            for o in data:
                v = o["value"]
                beats.append([float(o["time"]), int(v.get("position", 1)) if isinstance(v, dict) else 1])
        elif ns == "chord" and not chords:
            # La primera anotación de acordes es la de la partitura (la «instructed»).
            for o in data:
                chords.append([float(o["time"]), float(o["time"]) + float(o["duration"]), str(o["value"])])
    notes.sort()
    return notes, sorted(beats), chords


def load(path, mono=True):
    y, _ = librosa.load(path, sr=SR, mono=mono)
    return y


def pan(x, p):
    return np.stack([x * np.sqrt((1 - p) / 2), x * np.sqrt((1 + p) / 2)])


def rms(x):
    return float(np.sqrt(np.mean(np.square(x)) + 1e-12))


def main():
    gs, videos, out = sys.argv[1], sys.argv[2], sys.argv[3]
    n = int(sys.argv[4]) if len(sys.argv) > 4 else 12
    rng = random.Random(7)
    mic = os.path.join(gs, "mic")
    ann = os.path.join(gs, "annotation")
    files = sorted(f for f in os.listdir(mic) if f.endswith("_comp_mic.wav"))
    rng.shuffle(files)
    # Canciones de fondo: las que tienen batería, bajo y voz separadas.
    songs = [d for d in sorted(os.listdir(videos)) if all(os.path.exists(os.path.join(videos, d, f"{s}.mp3")) for s in ("drums", "bass", "vocals"))]
    rng.shuffle(songs)
    os.makedirs(out, exist_ok=True)
    made = 0
    for i, comp_file in enumerate(files):
        if made >= n:
            break
        base = comp_file[: -len("_comp_mic.wav")]
        solo_file = base + "_solo_mic.wav"
        if not os.path.exists(os.path.join(mic, solo_file)):
            continue
        comp = load(os.path.join(mic, comp_file))
        solo = load(os.path.join(mic, solo_file))
        comp_notes, beats, chords = jams_notes(os.path.join(ann, base + "_comp.jams"))
        solo_notes, _, _ = jams_notes(os.path.join(ann, base + "_solo.jams"))
        L = min(len(comp), len(solo))
        comp, solo = comp[:L], solo[:L]
        dur = L / SR
        comp_notes = [x for x in comp_notes if x[0] < dur]
        solo_notes = [x for x in solo_notes if x[0] < dur]
        song = songs[made % len(songs)]
        stems = {}
        for s in ("drums", "bass", "vocals"):
            y = load(os.path.join(videos, song, f"{s}.mp3"), mono=False)
            stems[s] = y
        total = min(v.shape[1] for v in stems.values())
        off = int(min(max(0, total - L - SR), total * 0.3))
        back = sum(v[:, off : off + L] for v in stems.values())
        if back.shape[1] < L:
            back = np.pad(back, ((0, 0), (0, L - back.shape[1])))
        # Niveles de una mezcla de rock/pop: cada guitarra unos 6 dB por debajo del resto, el solo algo más alto.
        g = rms(back) / 2
        comp = comp / rms(comp) * g
        solo = solo / rms(solo) * g * 1.2
        for pan_name, (pc, ps) in {"center": (0.0, 0.0), "wide": (-0.6, 0.35)}.items():
            mix = back + pan(comp, pc) + pan(solo, ps)
            peak = np.max(np.abs(mix))
            if peak > 0.98:
                mix = mix / peak * 0.98
            d = os.path.join(out, f"{base}_{pan_name}")
            os.makedirs(d, exist_ok=True)
            sf.write(os.path.join(d, "mix.wav"), mix.T, SR)
            with open(os.path.join(d, "truth.json"), "w", encoding="utf-8") as f:
                json.dump({"comp": comp_notes, "solo": solo_notes, "beats": beats, "chords": chords, "backing": song, "duration": dur}, f)
        # Acompañamiento doblado (dos tomas de dos guitarristas, izquierda y derecha) y solista al
        # centro: lo más típico en rock. La segunda toma es del mismo tema por otro guitarrista.
        twin = next((f for f in sorted(os.listdir(mic)) if f.endswith(base[2:] + "_comp_mic.wav") and f != comp_file), None)
        if twin:
            comp2 = load(os.path.join(mic, twin))[:L]
            if len(comp2) < L:
                comp2 = np.pad(comp2, (0, L - len(comp2)))
            comp2 = comp2 / rms(comp2) * g
            comp2_notes, _, _ = jams_notes(os.path.join(ann, twin[: -len("_comp_mic.wav")] + "_comp.jams"))
            comp2_notes = [x for x in comp2_notes if x[0] < dur]
            mix = back + pan(comp * 0.8, -0.85) + pan(comp2 * 0.8, 0.85) + pan(solo, 0.0)
            peak = np.max(np.abs(mix))
            if peak > 0.98:
                mix = mix / peak * 0.98
            d = os.path.join(out, f"{base}_double")
            os.makedirs(d, exist_ok=True)
            sf.write(os.path.join(d, "mix.wav"), mix.T, SR)
            with open(os.path.join(d, "truth.json"), "w", encoding="utf-8") as f:
                json.dump({"comp": sorted(comp_notes + comp2_notes), "solo": solo_notes, "beats": beats, "chords": chords, "backing": song, "duration": dur}, f)
        made += 1
        print(base, "+", song, f"{dur:.1f}s", len(comp_notes), len(solo_notes))


if __name__ == "__main__":
    main()
