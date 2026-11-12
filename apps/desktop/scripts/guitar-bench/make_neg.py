"""Casos sin solista (para medir solistas inventadas): acompañamiento doblado L/R, y una sola
guitarra al centro con reverb estéreo. Uso: python make_neg.py <guitarset> <Videos> <salida> [n]"""
import json, os, random, sys
import numpy as np, soundfile as sf
from scipy.signal import fftconvolve
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from make_mixes import jams_notes, load, rms, pan, SR

def reverb(x, seed):
    r = np.random.default_rng(seed)
    t = np.arange(int(SR * 1.6)) / SR
    irs = [r.standard_normal(len(t)) * np.exp(-t / 0.35) * 0.03 for _ in range(2)]
    return np.stack([x * 0.8 + fftconvolve(x, irs[0])[: len(x)], x * 0.8 + fftconvolve(x, irs[1])[: len(x)]])

gs, videos, out = sys.argv[1:4]
n = int(sys.argv[4]) if len(sys.argv) > 4 else 6
mic, ann = os.path.join(gs, 'mic'), os.path.join(gs, 'annotation')
files = sorted(f for f in os.listdir(mic) if f.endswith('_comp_mic.wav'))
random.Random(11).shuffle(files)
songs = [d for d in sorted(os.listdir(videos)) if all(os.path.exists(os.path.join(videos, d, f'{s}.mp3')) for s in ('drums', 'bass', 'vocals'))]
made = 0
for f in files:
    if made >= n: break
    base = f[: -len('_comp_mic.wav')]
    twin = next((g for g in sorted(os.listdir(mic)) if g.endswith(base[2:] + '_comp_mic.wav') and g != f), None)
    if not twin: continue
    c = load(os.path.join(mic, f)); c2 = load(os.path.join(mic, twin))
    L = min(len(c), len(c2)); c, c2 = c[:L], c2[:L]
    cn, beats, chords = jams_notes(os.path.join(ann, base + '_comp.jams'))
    c2n, _, _ = jams_notes(os.path.join(ann, twin[: -len('_comp_mic.wav')] + '_comp.jams'))
    song = songs[made % len(songs)]
    st = [load(os.path.join(videos, song, s + '.mp3'), mono=False) for s in ('drums', 'bass', 'vocals')]
    tot = min(v.shape[1] for v in st); off = int(min(max(0, tot - L - SR), tot * 0.3))
    back = sum(v[:, off:off + L] for v in st)
    if back.shape[1] < L: back = np.pad(back, ((0, 0), (0, L - back.shape[1])))
    g = rms(back) / 2
    c = c / rms(c) * g; c2 = c2 / rms(c2) * g
    for name, mix, comp in (('negdouble', back + pan(c, -0.85) + pan(c2, 0.85), cn + c2n), ('negreverb', back + reverb(c, made), cn)):
        mix = mix / max(1, np.max(np.abs(mix)) / 0.98)
        d = os.path.join(out, f'{base}_{name}'); os.makedirs(d, exist_ok=True)
        sf.write(os.path.join(d, 'mix.wav'), mix.T, SR)
        json.dump({'comp': sorted(comp), 'solo': [], 'beats': beats, 'chords': chords, 'backing': song}, open(os.path.join(d, 'truth.json'), 'w', encoding='utf-8'))
    made += 1
    print(base, song)
