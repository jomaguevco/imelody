# Banco de pruebas de las guitarras

Mide cuántas notas de cada guitarra (solista y acompañamiento) saca la app de una canción.
Usa GuitarSet (guitarras reales grabadas con micrófono y anotadas nota a nota, Zenodo 3371780:
`annotation.zip` y `audio_mono-mic.zip`) mezclado con batería, bajo y voz de canciones de la
biblioteca, así se sabe la verdad exacta. Necesita `mir_eval` en el Python de herramientas.

1. `python make_mixes.py <guitarset> <Videos> <mezclas> 12`: guitarras al centro, abiertas y
   acompañamiento doblado con solista al centro. `make_neg.py`: casos sin solista.
2. `python run_bench.py <mezclas> x demucs_bp`: separa con Demucs y transcribe (F1 de notas).
3. `python run_layers.py <mezclas>`: separa la guitarra por el estéreo (como la app).
4. `node eval_split.mjs packages/core/dist/index.js <mezclas> demucs_bp` (reparto de core) o
   `demucs_bpL files` (reparto por el estéreo).

Resultados (noviembre 2026, 12 temas por caso):

| | reparto | F1 solista | F1 acomp. |
|---|---|---|---|
| antes (core, todas las mezclas) | 0,59-0,60 | 0,21-0,29 | 0,40-0,46 |
| estéreo, guitarras en sitios distintos | 0,94 | 0,69 | 0,58 |
| estéreo, acomp. doblado + solista al centro | 0,86 | 0,50 | 0,48 |
| sin solista (doblada o con reverb) | 0 solistas inventadas de 12 | | |

Techo de Basic Pitch con las guitarras limpias: F1 0,70 las dos juntas, 0,74 acompañamiento solo,
0,81 solista sola. El separador Mel-Band RoFormer de guitarra (becruily) no mejoró a Demucs aquí.

YourMT3+ (Chang et al. 2024, modelo YPTF.MoE+Multi noPS, probado en noviembre 2026; contando solo
lo que etiqueta como guitarra):

| | Basic Pitch | YourMT3+ |
|---|---|---|
| pista Demucs, F1 notas (centro / abiertas / doblada) | 0,61 / 0,63 / 0,51 | 0,64 / 0,66 / 0,54 |
| mezcla entera sin separar | | 0,60 / 0,59 / 0,48 |
| capas del estéreo, abiertas: F1 solista / acomp. | 0,69 / 0,58 | 0,72 / 0,64 |
| capas del estéreo, doblada: F1 solista / acomp. | 0,50 / 0,48 | 0,52 / 0,35 |

En las capas separadas «oye» violines, violas y chelos que no hay (45-65 % de lo que transcribe). La
mejora es pequeña y desigual frente a un entorno de 8 GB y un minuto más de GPU por canción: no se
integró. `ymt3_notes.py`, `score_ymt3.py` y `score_layers_ymt3.py` quedan para repetir la prueba.
