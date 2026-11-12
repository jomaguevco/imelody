"""
Pulso y compás coherentes para toda la canción a partir de las probabilidades de la red «Beat This!».

La red da, cada 20 ms, cuánto parece aquello un pulso y un comienzo de compás. Tomadas una a una, esas
probabilidades se saltan pulsos en los pasajes suaves o cuentan el doble de rápido a ratos (medido en la
biblioteca del usuario: en 8 de 23 canciones el intervalo entre pulsos variaba más de un 50 %). Aquí se
elige el recorrido más probable de un «puntero de compás» (Whiteley 2006; Krebs, Böck y Widmer 2015):
un estado es (compás de M tiempos, tempo, posición dentro del compás). La posición avanza un fotograma
cada vez; el tempo solo cambia un poco al empezar cada pulso. Se prueban a la vez compases de 3 y de 4
(el 6/8 se cuenta como 2 pulsos de negra con puntillo… o como 3+3; la red casi siempre marca 2 o 6).

Todo con numpy (sin madmom, que no se compila en Windows con Python 3.11).
"""
from __future__ import annotations

import numpy as np

FPS = 50.0


def _sigmoid(x: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(-x))


def track(beat_logits: np.ndarray, downbeat_logits: np.ndarray, meters=(3, 4), min_bpm=55.0, max_bpm=215.0,
          tempo_lambda=100.0, obs_lambda=16, max_tempo_step=2):
    """Devuelve (pulsos en s, comienzos de compás en s, tiempos por compás)."""
    pb = np.clip(_sigmoid(np.asarray(beat_logits, dtype=np.float64)), 1e-6, 1 - 1e-6)
    pd = np.clip(_sigmoid(np.asarray(downbeat_logits, dtype=np.float64)), 1e-6, 1 - 1e-6)
    # La red marca el comienzo de compás también como pulso; lo que es pulso pero no comienzo:
    p_beat = np.clip(pb - pd, 1e-6, 1.0)
    p_down = pd
    p_none = np.clip(1.0 - pb, 1e-6, 1.0)
    n_frames = len(pb)

    taus = np.arange(int(round(60.0 * FPS / max_bpm)), int(round(60.0 * FPS / min_bpm)) + 1)
    # Bloques de estados: (compás, tempo) → posiciones 0..M*tau-1.
    blocks = []  # (meter, tau, offset)
    offset = 0
    for m in meters:
        for tau in taus:
            blocks.append((m, int(tau), offset))
            offset += m * int(tau)
    n_states = offset
    region = np.full(n_states, 2, dtype=np.int8)  # 0 comienzo de compás, 1 pulso, 2 nada
    meter_of = np.zeros(n_states, dtype=np.int8)
    is_down = np.zeros(n_states, dtype=bool)
    beat_start = np.zeros(n_states, dtype=bool)
    # Inicio de cada pulso: de dónde puede venir (final del pulso anterior en un tempo vecino).
    bs_states, bs_preds, bs_costs = [], [], []
    block_index = {(m, tau): (off) for m, tau, off in blocks}
    for m, tau, off in blocks:
        meter_of[off:off + m * tau] = m
        width = max(1, int(round(tau / obs_lambda)))
        for k in range(m):
            s = off + k * tau
            region[s:s + width] = 0 if k == 0 else 1
            beat_start[s] = True
            if k == 0:
                is_down[s] = True
            preds, costs = [], []
            for d in range(-max_tempo_step, max_tempo_step + 1):
                t2 = tau + d
                if (m, t2) not in block_index:
                    continue
                off2 = block_index[(m, t2)]
                # Final del pulso anterior en el tempo t2: el último fotograma del pulso k-1 (o del compás).
                prev_end = off2 + (k * t2 - 1 if k > 0 else m * t2 - 1)
                preds.append(prev_end)
                costs.append(-tempo_lambda * abs(t2 / tau - 1.0))
            while len(preds) < 2 * max_tempo_step + 1:
                preds.append(0)
                costs.append(-np.inf)
            bs_states.append(s)
            bs_preds.append(preds)
            bs_costs.append(costs)
    bs_states = np.array(bs_states)
    bs_preds = np.array(bs_preds)
    bs_costs = np.array(bs_costs)

    log_obs = np.stack([np.log(p_down), np.log(p_beat), np.log(p_none / (obs_lambda - 1))], axis=1)
    back = np.zeros((n_frames, len(bs_states)), dtype=np.int8)
    # Empezar en cualquier sitio, igual de probable.
    score = log_obs[0][region].copy()
    for f in range(1, n_frames):
        new = np.empty_like(score)
        new[1:] = score[:-1]  # avanzar un fotograma (los inicios de pulso se rehacen abajo)
        cand = score[bs_preds] + bs_costs
        arg = np.argmax(cand, axis=1)
        new[bs_states] = cand[np.arange(len(bs_states)), arg]
        back[f] = arg
        new += log_obs[f][region]
        score = new
    # Hacia atrás.
    bs_pos = np.full(n_states, -1, dtype=np.int64)
    bs_pos[bs_states] = np.arange(len(bs_states))
    s = int(np.argmax(score))
    path = np.empty(n_frames, dtype=np.int64)
    for f in range(n_frames - 1, -1, -1):
        path[f] = s
        if f == 0:
            break
        j = bs_pos[s]
        s = int(bs_preds[j, back[f, j]]) if j >= 0 else s - 1
    # El recorrido da la estructura (cuántos pulsos, el compás); el momento exacto de cada pulso, el pico de
    # la red más cercano (±3 fotogramas = ±60 ms), si lo hay.
    def snap(frames: np.ndarray) -> np.ndarray:
        out = []
        for fr in frames:
            lo, hi = max(0, fr - 3), min(n_frames, fr + 4)
            k = lo + int(np.argmax(pb[lo:hi]))
            out.append(k if pb[k] > 0.3 else fr)
        return np.array(out, dtype=np.float64)

    beats = snap(np.flatnonzero(beat_start[path])) / FPS
    downs = snap(np.flatnonzero(is_down[path])) / FPS
    return beats, downs, int(meter_of[path[-1]])


def meter_from(beats: np.ndarray, downbeats: np.ndarray) -> int:
    """Tiempos por compás según la red: lo más habitual entre sus comienzos de compás (3 o 4; 6 y 2 → 3 y 4)."""
    counts = {}
    for a, b in zip(downbeats[:-1], downbeats[1:]):
        n = int(((beats >= a - 0.03) & (beats < b - 0.03)).sum())
        n = {6: 3, 2: 4, 8: 4}.get(n, n)
        if n in (3, 4):
            counts[n] = counts.get(n, 0) + 1
    if not counts:
        return 4
    # 3/4 solo con mayoría clara (en la duda, 4/4, lo más común).
    three, four = counts.get(3, 0), counts.get(4, 0)
    return 3 if three > 1.5 * four and three >= 3 else 4
