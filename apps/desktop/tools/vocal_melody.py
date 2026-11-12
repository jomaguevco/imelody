"""Melodía de la voz para el karaoke: la altura de la voz separada con CREPE (red neuronal para la altura de
la voz; torchcrepe, modelo «full», decodificación de Viterbi) y, de ahí, las notas que se cantan.

Basic Pitch (lo de antes) está hecho para instrumentos: en la voz parte notas por el vibrato, inventa notas
con las consonantes y a veces da la octava equivocada. CREPE sigue la altura de la voz cada 10 ms y dice cuánto
de «voz afinada» hay (periodicidad); con eso se cortan las notas solo cuando la altura cambia de verdad.

Uso: python vocal_melody.py <vocals.mp3> <salida.json>
Escribe {"model", "version", "notes": [[ini, fin, midi, vel], ...], "f0": {"hop": 0.02, "midi": [...|null]}}.
"""
import json
import sys

import numpy as np

VERSION = "crepe-1"
SR = 16000
HOP = 160  # 10 ms


def melody(src: str) -> dict:
    import librosa
    import torch
    import torchcrepe

    audio, _ = librosa.load(src, sr=SR, mono=True)
    device = "cuda" if torch.cuda.is_available() else "cpu"
    x = torch.tensor(audio, dtype=torch.float32)[None]
    pitch, per = torchcrepe.predict(
        x, SR, HOP, fmin=65.0, fmax=1100.0, model="full", decoder=torchcrepe.decode.viterbi,
        return_periodicity=True, batch_size=1024, device=device, pad=True,
    )
    per = torchcrepe.filter.median(per, 3)
    # Silencio (y lo que queda de la mezcla en la pista de voz a muy bajo volumen): sin altura.
    loud = torchcrepe.loudness.a_weighted(x, SR, HOP).to(per.device)
    n = min(per.shape[-1], loud.shape[-1], pitch.shape[-1])
    per, loud, pitch = per[..., :n], loud[..., :n], pitch[..., :n]
    pitch = torchcrepe.filter.mean(pitch, 3)
    f0 = pitch[0].cpu().numpy()
    pv = per[0].cpu().numpy()
    ld = loud[0].cpu().numpy()
    peak = np.percentile(ld, 98)
    voiced = (pv > 0.4) & (ld > peak - 38)
    midi = 69 + 12 * np.log2(np.maximum(f0, 1e-3) / 440.0)
    t = np.arange(n) * HOP / SR

    # Notas: un tramo con voz se parte cuando la altura se aleja más de 0,8 semitonos de la mediana de la nota
    # durante 50 ms seguidos (un salto real); el vibrato y los deslizamientos cortos no la parten.
    notes = []
    i = 0
    while i < n:
        if not voiced[i]:
            i += 1
            continue
        start = i
        vals = [midi[i]]
        away = 0
        j = i + 1
        gap = 0
        while j < n:
            if not voiced[j]:
                gap += 1
                if gap > 5:  # 50 ms sin voz: se acaba la nota
                    break
                j += 1
                continue
            gap = 0
            med = float(np.median(vals[-40:]))
            if abs(midi[j] - med) > 0.8:
                away += 1
                if away >= 5:
                    j -= away - 1
                    break
            else:
                away = 0
                vals.append(midi[j])
            j += 1
        end = min(j, n - 1)
        if (end - start) * HOP / SR >= 0.08 and len(vals) >= 4:
            m = float(np.median(vals))
            notes.append([round(float(t[start]), 3), round(float(t[end]), 3), int(round(m)), round(float(np.clip(np.mean(pv[start:end]), 0, 1)), 2)])
        i = max(end, start + 1)

    # Curva de altura cada 20 ms (para dibujar o comprobar), null sin voz.
    step = 2
    curve = [round(float(midi[k]), 2) if voiced[k] else None for k in range(0, n, step)]
    return {"model": "crepe-full", "version": VERSION, "notes": notes, "f0": {"hop": HOP * step / SR, "midi": curve}}


def main() -> None:
    src, out = sys.argv[1], sys.argv[2]
    result = melody(src)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(result, f)
    print(f"{len(result['notes'])} notas de la voz (CREPE)")


if __name__ == "__main__":
    main()
