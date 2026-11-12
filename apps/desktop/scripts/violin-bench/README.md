# Banco del violín

Bach10 (10 corales de Bach: violín, clarinete, saxo y fagot reales, cada uno en su pista y anotados
nota a nota; https://github.com/flippy-fyp/Bach10_v1.1) mezclado con batería, bajo y voz de canciones
de la biblioteca. Ejecutar siempre fuera de la carpeta del dataset y con `python -I`.

1. `make_violin_mixes.py <bach10> <Videos> <mezclas>`
2. `run_violin.py <mezclas>` (techo de Basic Pitch y pista «otros» entera)

F1 de notas del violín (inicio ±50 ms, altura exacta), noviembre 2026:

| método | violín solo | en la mezcla |
|---|---|---|
| Basic Pitch | 0,64 | 0,21 (pista «otros» entera) |
| Basic Pitch, línea más aguda de «otros» | | 0,37 |
| YourMT3+, notas etiquetadas violín | 0,69 | 0,33 |
| **pYIN + mediana anti-vibrato (`tools/violin_notes.py`)** | **0,79** | 0,30 |

Con otros instrumentos melódicos a la vez en el mismo registro (aquí, clarinete y saxo), ningún
método abierto pasa de ~0,4: hace falta separar el violín por su timbre y no hay modelo abierto que
lo haga. El reconocedor de instrumentos (`tools/instruments.py`, AST de AudioSet) detectó el violín
en las 10 mezclas sin inventar instrumentos, pero no nombró clarinete ni saxo (es conservador).

AudioSep (Liu et al. 2023, separación por texto «violin», noviembre 2026): sobre la pista «otros» +
pYIN, F1 0,34 (frente a 0,30 sin él); sobre la mezcla entera, 0,20. Sigue dejando pasar clarinete y
saxo: no se integró.
