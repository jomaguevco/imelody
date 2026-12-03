// Copia el cerebro de Lyra (apps/desktop/lyraBrain.cjs: modelo, prompt y herramientas) a JSON para la
// versión en Rust. Una sola fuente: si cambias lyraBrain.cjs, vuelve a correr `npm run cerebro`.
const fs = require('fs');
const path = require('path');
const B = require('../../desktop/lyraBrain.cjs');
const out = path.join(__dirname, '..', 'src-tauri', 'src', 'cerebro.json');
fs.writeFileSync(out, JSON.stringify(
    {
      model: B.MODEL,
      system: B.SYSTEM,
      tools: B.TOOLS,
      tts_model: B.TTS_MODEL,
      voice_settings: B.VOICE_SETTINGS,
      voice_descriptions: B.VOICE_DESCRIPTIONS,
      voice_description: B.VOICE_DESCRIPTION,
      voice_sample: B.VOICE_SAMPLE,
    },
    null,
    1,
  ) + '\n');
console.log('cerebro.json:', B.TOOLS.length, 'herramientas,', B.SYSTEM.length, 'caracteres de prompt');
