"""¿Qué canción es esta? Reconoce un trozo de audio con Shazam (librería «shazamio») y devuelve el título,
el artista y la portada.

Uso: python song_id.py <audio.wav> [<otro.wav> ...]
Prueba cada archivo en orden (p. ej. primero lo que suena en el PC y luego el micrófono) hasta reconocer uno.
Escribe en la salida estándar una línea JSON:
  {"ok": true, "title": ..., "artist": ..., "cover": url|null, "album": ..., "year": ..., "url": ..., "source": i}
  {"ok": false, "error": "..."}   (no se reconoció o no hay conexión)
"""
import asyncio
import json
import sys


def pick(track, section_type, title):
    for s in track.get("sections") or []:
        if s.get("type") == section_type:
            for m in s.get("metadata") or []:
                if (m.get("title") or "").lower() == title:
                    return m.get("text")
    return None


async def main(paths):
    try:
        from shazamio import Shazam
    except Exception as e:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": f"falta shazamio: {e}"}), flush=True)
        return
    shazam = Shazam()
    last_error = "no se reconoció"
    for i, p in enumerate(paths):
        try:
            out = await shazam.recognize(p)
        except Exception as e:  # noqa: BLE001
            last_error = f"sin conexión con Shazam: {e}"
            continue
        track = (out or {}).get("track")
        if not track:
            continue
        images = track.get("images") or {}
        print(
            json.dumps(
                {
                    "ok": True,
                    "title": track.get("title"),
                    "artist": track.get("subtitle"),
                    "cover": images.get("coverarthq") or images.get("coverart") or images.get("background"),
                    "album": pick(track, "SONG", "album"),
                    "year": pick(track, "SONG", "released"),
                    "genre": (track.get("genres") or {}).get("primary"),
                    "url": track.get("url"),
                    "source": i,
                },
                ensure_ascii=False,
            ),
            flush=True,
        )
        return
    print(json.dumps({"ok": False, "error": last_error}, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1:]))
