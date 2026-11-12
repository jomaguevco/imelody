"""Separa la pista de guitarra en dos capas por su sitio en el estéreo.

En casi todas las mezclas de rock y pop las guitarras no están en el mismo sitio: el acompañamiento
suele ir doblado a los lados (izquierda y derecha) y la solista al centro, o cada guitarra a un
lado. Para cada punto tiempo-frecuencia del espectrograma se mira de dónde viene (balance entre
canales y coherencia de fase) y se reparte su energía, con máscaras suaves, entre las zonas del
estéreo donde de verdad hay guitarra (se buscan como picos del histograma de panorama).

Uso: python guitar_layers.py <guitarra.wav> <salida_dir>
Escribe <salida_dir>/layers.json con lo que encontró y, si hay dos zonas claras, layer0.wav,
layer1.wav (de izquierda a derecha) y center.wav / sides.wav cuando la separación es centro-lados.
"""
import json
import os
import sys

import numpy as np
import soundfile as sf
import librosa

N_FFT = 4096
HOP = 1024


def main():
    split(sys.argv[1], sys.argv[2])


def _envelope(x, sr):
    """Envolvente cada 0,1 s, relativa a su media de 10 s (las subidas de sección no cuentan)."""
    z = np.abs(x.mean(1))
    k = int(sr * 0.1)
    n = len(z) // k
    e = z[: n * k].reshape(n, k).mean(1)
    return e / (np.convolve(e, np.ones(100) / 100, mode="same") + 1e-6)


def layer_stats(layers, sr):
    """Para cada capa, frente a la suma de las demás: energía relativa y correlación de envolventes.
    Una guitarra de verdad tiene su propio ritmo de notas (correlación < 0,2); el «fantasma» del centro
    de una guitarra doblada, o la reverb de una sola, sube y baja con la guitarra que lo produce."""
    stats = {}
    for name, x in layers.items():
        rest = sum(v for k, v in layers.items() if k != name)
        a, b = _envelope(x, sr), _envelope(rest, sr)
        n = min(len(a), len(b))
        corr = float(np.corrcoef(a[:n], b[:n])[0, 1]) if n > 10 else 0.0
        energy = float(np.sqrt(np.mean(x**2)) / (np.sqrt(np.mean(rest**2)) + 1e-9))
        stats[name] = {"corr": round(corr, 3), "energy": round(energy, 3), "windows": layer_windows(x, rest, sr)}
    return stats


def layer_windows(x, rest, sr, win=6.0):
    """Tramos de ~6 s (con solape) en que esta capa suena como una guitarra propia: con cuerpo
    (energía ≥ 0,6 de la del resto) y su propio ritmo de notas (correlación de envolventes ≤ 0,3).
    Las solistas de las canciones reales aparecen y desaparecen: se decide por tramos.
    Devuelve [[inicio_s, fin_s], ...] ya unidos."""
    def frames(z):
        z = np.abs(z.mean(1))
        k = int(sr * 0.1)
        n = len(z) // k
        return z[: n * k].reshape(n, k).mean(1)

    a, b = frames(x), frames(rest)
    W = int(win / 0.1)
    out = []
    for s in range(0, max(1, min(len(a), len(b)) - W // 2), W // 2):
        xa, yb = a[s : s + W], b[s : s + W]
        if len(xa) < 20 or xa.std() == 0 or yb.std() == 0:
            continue
        e = np.sqrt(np.mean(xa**2)) / (np.sqrt(np.mean(yb**2)) + 1e-9)
        c = np.corrcoef(xa, yb)[0, 1]
        if e >= 0.6 and c <= 0.3:
            t0, t1 = s * 0.1, (s + len(xa)) * 0.1
            if out and t0 <= out[-1][1]:
                out[-1][1] = t1
            else:
                out.append([t0, t1])
    return [[round(p, 2), round(q, 2)] for p, q in out]


def split(src, out):
    """Separa y devuelve lo que encontró (también queda en <out>/layers.json)."""
    os.makedirs(out, exist_ok=True)
    y, sr = sf.read(src, always_2d=True, dtype="float32")
    if y.shape[1] < 2:
        info = {"stereo": False, "split": "none"}
        json.dump(info, open(os.path.join(out, "layers.json"), "w"))
        return info
    L = librosa.stft(y[:, 0], n_fft=N_FFT, hop_length=HOP)
    R = librosa.stft(y[:, 1], n_fft=N_FFT, hop_length=HOP)
    aL, aR = np.abs(L), np.abs(R)
    mag = aL + aR + 1e-9
    # Panorama de cada punto: −1 izquierda, 0 centro, +1 derecha.
    pan = (aR - aL) / mag
    # Coherencia: el centro de verdad está en fase en los dos canales; lo doblado (dos tomas), no.
    coh = np.real(L * np.conj(R)) / (aL * aR + 1e-9)
    # Solo cuentan los puntos con energía de guitarra (registro 80 Hz – 5 kHz, por encima del ruido).
    freqs = librosa.fft_frequencies(sr=sr, n_fft=N_FFT)
    band = (freqs > 80) & (freqs < 5000)
    loud = mag > np.percentile(mag[band], 70)
    sel = loud & band[:, None]
    w = mag[sel]
    hist, edges = np.histogram(pan[sel], bins=41, range=(-1, 1), weights=w)
    hist = np.convolve(hist, np.hanning(5) / np.hanning(5).sum(), mode="same")
    centers = (edges[:-1] + edges[1:]) / 2
    peaks = [i for i in range(1, len(hist) - 1) if hist[i] >= hist[i - 1] and hist[i] >= hist[i + 1] and hist[i] > 0.12 * hist.max()]
    peaks = sorted(peaks, key=lambda i: -hist[i])[:3]
    # Una guitarra doblada suena igual a izquierda y derecha: si hay un pico a un lado y su espejo
    # tiene energía parecida, también es un pico (a veces el suavizado lo deja sin máximo propio).
    for i in list(peaks):
        j = len(hist) - 1 - i
        if abs(centers[i]) > 0.3 and all(abs(j - p) > 2 for p in peaks) and hist[j] > 0.5 * hist[i] and len(peaks) < 3:
            peaks.append(j)
    pos = sorted(float(centers[i]) for i in peaks)
    side_energy = float(w[np.abs(pan[sel]) > 0.25].sum() / w.sum())
    center_coh = float(np.average(coh[sel], weights=w))
    info = {"stereo": True, "peaks": pos, "sideEnergy": side_energy, "coherence": center_coh}
    # Mono de verdad (todo al centro y en fase): no hay nada que separar por el estéreo.
    if side_energy < 0.12 and len(pos) < 2:
        info["split"] = "none"
        json.dump(info, open(os.path.join(out, "layers.json"), "w"), indent=1)
        return info

    def istft(spec):
        return librosa.istft(spec, hop_length=HOP, length=y.shape[0])

    def soft(x, mu, width):
        return np.exp(-0.5 * ((x - mu) / width) ** 2)

    if len(pos) >= 2 and pos[-1] - pos[0] > 0.3:
        # Dos (o tres) sitios distintos: cada punto va a la zona más cercana, con transición suave.
        ws = [soft(pan, p, 0.18) for p in pos]
        tot = sum(ws) + 1e-9
        written = {}
        for k, (p, wk) in enumerate(zip(pos, ws)):
            m = wk / tot
            written[f"layer{k}.wav"] = np.stack([istft(L * m), istft(R * m)], 1)
            sf.write(os.path.join(out, f"layer{k}.wav"), written[f"layer{k}.wav"], sr)
        info["stats"] = layer_stats(written, sr)
        info["split"] = "pan"
        info["layers"] = len(pos)
        # Dos lados simétricos y algo en medio: guitarra doblada a los lados y solista al centro.
        if len(pos) == 3 and abs(pos[0] + pos[2]) < 0.2 and abs(pos[1]) < 0.15:
            info["hint"] = "layer1.wav"
    else:
        # Un solo pico pero con lados: lo que está en el centro y en fase frente a lo de los lados
        # (típico: solista al centro, acompañamiento doblado a izquierda y derecha).
        centerness = soft(pan, 0.0, 0.2) * np.clip((coh + 0.2) / 1.2, 0, 1)
        m = np.clip(centerness, 0, 1) ** 1.5
        written = {"center.wav": np.stack([istft(L * m), istft(R * m)], 1), "sides.wav": np.stack([istft(L * (1 - m)), istft(R * (1 - m))], 1)}
        for k, v in written.items():
            sf.write(os.path.join(out, k), v, sr)
        info["stats"] = layer_stats(written, sr)
        info["split"] = "center-sides"
        info["hint"] = "center.wav"
    json.dump(info, open(os.path.join(out, "layers.json"), "w"), indent=1)
    return info


if __name__ == "__main__":
    main()
