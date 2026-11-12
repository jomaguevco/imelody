// Publicación automática de seguridad (repositorio jomaguevco/imelody): el viernes 20/11/2026 una tarea de
// GitHub lo hace público salvo que se cancele. Aquí, el botón de iMelody: ver el estado y cancelar o reactivar
// (pone la variable del repositorio CANCELAR_PUBLICACION = si / no con la sesión de GitHub CLI de este equipo).
const { ipcMain } = require('electron');
const T = require('./tools.cjs');

const REPO = 'jomaguevco/imelody';
const DATE = '2026-11-20';

function gh() {
  return T.findOnPath('gh.exe');
}

async function run(args) {
  const exe = gh();
  if (!exe) throw new Error('GitHub CLI (gh) no está instalado.');
  return T.runTool(exe, args, { timeoutMs: 60 * 1000 });
}

function registerPublishing() {
  ipcMain.handle('publish:status', async () => {
    if (!gh()) return { available: false };
    try {
      const vis = (await run(['repo', 'view', REPO, '--json', 'visibility', '--jq', '.visibility'])).trim();
      let cancelled = false;
      try {
        const vars = JSON.parse((await run(['variable', 'list', '--repo', REPO, '--json', 'name,value'])) || '[]');
        cancelled = vars.some((v) => v.name === 'CANCELAR_PUBLICACION' && String(v.value).toLowerCase() === 'si');
      } catch {
        /* sin variables aún */
      }
      return { available: true, repo: REPO, date: DATE, visibility: vis, cancelled };
    } catch (e) {
      return { available: false, error: String(e?.message ?? e).slice(0, 200) };
    }
  });
  ipcMain.handle('publish:set-cancelled', async (_e, cancelled) => {
    await run(['variable', 'set', 'CANCELAR_PUBLICACION', '--body', cancelled ? 'si' : 'no', '--repo', REPO]);
    return true;
  });
}

module.exports = { registerPublishing };
