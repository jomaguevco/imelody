"""Letra de una pista de voz separada, con Whisper (en local; en la GPU si hay).

Uso: python lyrics.py <vocals.mp3> <salida.json> <carpeta de modelos> [idioma|auto] [título]
Escribe {"model", "language", "segments": [{"start", "end", "text", "words": [{"start", "end", "word", "prob"}]}]}
con el momento de cada palabra y lo seguro que está el modelo de ella (para marcar las dudosas).

Precisión, de más a menos importante:
 - la pista es solo la voz (Demucs), que se entiende mucho mejor que la mezcla;
 - modelo large-v3 (el más preciso) con faster-whisper, cuantizado a 8 bits: cabe en una GPU de 6 GB;
 - el idioma se decide por votación en varios tramos con voz, no en los primeros 30 s (que pueden
   ser la intro instrumental y dar un idioma equivocado a toda la canción);
 - búsqueda en haz (5 alternativas) y el título como contexto (nombres propios, palabras raras);
 - detector de voz (VAD) y descarte de repeticiones: en los silencios Whisper inventa frases.
Si faster-whisper no funciona, se usa openai-whisper (turbo).
"""
import json
import logging
import os
import re
import sys
import warnings

warnings.filterwarnings("ignore")
logging.disable(logging.WARNING)


def clean_title(title: str) -> str:
    """«Artista - Canción (Official Lyric Video) [HD]» → «Artista - Canción»."""
    t = re.sub(r"[\(\[][^\)\]]*[\)\]]", " ", title or "")
    t = re.sub(r"(?i)\b(official|music|lyric|lyrics|video|audio|hd|4k|revisitado|letra)\b", " ", t)
    return re.sub(r"\s+", " ", t).strip(" -·|")


def finish(out: str, model_name: str, language: str, raw_segments) -> None:
    segments = []
    previous = None
    repeats = 0
    for seg in raw_segments:
        words = [w for w in seg["words"] if w["word"].strip()]
        text = seg["text"].strip()
        if not words or not text:
            continue
        repeats = repeats + 1 if text == previous else 0
        previous = text
        if repeats >= 2:
            continue
        segments.append({"start": words[0]["start"], "end": words[-1]["end"], "text": text, "words": words})
    with open(out, "w", encoding="utf-8") as f:
        json.dump({"model": model_name, "language": language, "segments": segments}, f, ensure_ascii=False)
    words = [w for s in segments for w in s["words"]]
    doubtful = sum(1 for w in words if w.get("prob", 1) < 0.5)
    print(f"{len(segments)} frases, {len(words)} palabras, {doubtful} dudosas", flush=True)


def with_faster_whisper(src: str, out: str, models_dir: str, language, title: str) -> None:
    import torch

    # ctranslate2 usa las bibliotecas de CUDA que trae torch.
    if os.name == "nt":
        os.add_dll_directory(os.path.join(os.path.dirname(torch.__file__), "lib"))
    from faster_whisper import WhisperModel, decode_audio

    cuda = torch.cuda.is_available()
    print(f"Cargando Whisper large-v3 ({'GPU' if cuda else 'CPU'})…", flush=True)
    model = WhisperModel(
        "large-v3",
        device="cuda" if cuda else "cpu",
        compute_type="int8_float16" if cuda else "int8",
        download_root=models_dir,
    )
    audio = decode_audio(src, sampling_rate=16000)
    if not language:
        # Votación del idioma en los tramos de 30 s donde más se canta (no en la intro, ni en un
        # aplauso, ni en una parte hablada): cada tramo vota con la seguridad del modelo.
        win = 16000 * 30
        starts = list(range(0, max(1, len(audio) - win // 2), win // 2))
        energy = sorted(((float((audio[st : st + win] ** 2).mean()), st) for st in starts), reverse=True)
        votes = {}
        for e, st in energy[:5]:
            chunk = audio[st : st + win]
            if len(chunk) < 16000 * 5 or e <= 1e-6:
                continue
            lang, prob, _ = model.detect_language(chunk)
            votes[lang] = votes.get(lang, 0) + prob
        language = max(votes, key=votes.get) if votes else None
    print(f"Escuchando la voz ({language or 'idioma automático'})…", flush=True)
    prompt = clean_title(title)
    segments, info = model.transcribe(
        audio,
        language=language,
        beam_size=5,
        best_of=5,
        word_timestamps=True,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 700},
        condition_on_previous_text=False,
        initial_prompt=f"{prompt}." if prompt else None,
        no_speech_threshold=0.6,
        hallucination_silence_threshold=2.0,
    )
    raw = []
    for seg in segments:
        raw.append(
            {
                "text": seg.text,
                "words": [
                    {"start": round(w.start, 3), "end": round(w.end, 3), "word": w.word, "prob": round(w.probability, 3)}
                    for w in (seg.words or [])
                ],
            }
        )
    finish(out, "whisper-large-v3", language or info.language, raw)


def with_openai_whisper(src: str, out: str, models_dir: str, language, title: str) -> None:
    import torch
    import whisper

    device = "cuda" if torch.cuda.is_available() else "cpu"
    print(f"Cargando Whisper turbo ({device})…", flush=True)
    model = whisper.load_model("turbo", device=device, download_root=models_dir)
    prompt = clean_title(title)
    result = model.transcribe(
        src,
        word_timestamps=True,
        condition_on_previous_text=False,
        language=language,
        fp16=device == "cuda",
        initial_prompt=f"{prompt}." if prompt else None,
        no_speech_threshold=0.6,
        hallucination_silence_threshold=2.0,
        verbose=None,
    )
    raw = []
    for seg in result.get("segments", []):
        if seg.get("no_speech_prob", 0) > 0.8 and seg.get("avg_logprob", 0) < -1:
            continue
        raw.append(
            {
                "text": seg.get("text", ""),
                "words": [
                    {"start": round(float(w["start"]), 3), "end": round(float(w["end"]), 3), "word": w["word"], "prob": round(float(w.get("probability", 1)), 3)}
                    for w in seg.get("words", [])
                ],
            }
        )
    finish(out, "whisper-turbo", result.get("language"), raw)


def main() -> None:
    src, out, models_dir = sys.argv[1], sys.argv[2], sys.argv[3]
    language = sys.argv[4] if len(sys.argv) > 4 and sys.argv[4] != "auto" else None
    title = sys.argv[5] if len(sys.argv) > 5 else ""
    try:
        with_faster_whisper(src, out, models_dir, language, title)
    except Exception as err:  # sin faster-whisper o sin memoria en la GPU: el modelo de siempre
        print(f"large-v3 no disponible ({err}); uso turbo.", flush=True)
        with_openai_whisper(src, out, models_dir, language, title)


if __name__ == "__main__":
    main()
