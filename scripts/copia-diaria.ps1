# Copia diaria del proyecto iMelody a su repositorio privado de GitHub (jomaguevco/imelody).
# La lanza cada día la tarea programada de Windows «iMelody - copia diaria»: si hay cambios, los guarda en un
# commit y los sube. Así, si el viernes 20 de noviembre se publica el repositorio, lo publicado es lo más reciente.
# Registro: %LOCALAPPDATA%\iMelody\copia-diaria.log
$ErrorActionPreference = 'Continue'
$log = Join-Path $env:LOCALAPPDATA 'iMelody\copia-diaria.log'
New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
Set-Location (Split-Path $PSScriptRoot -Parent)
function Log($m) { Add-Content -Encoding utf8 $log ("{0:yyyy-MM-dd HH:mm} {1}" -f (Get-Date), $m) }

git add -A 2>&1 | Out-Null
git diff --cached --quiet
if ($LASTEXITCODE -ne 0) {
  git commit -q -m ("Copia diaria automática {0:yyyy-MM-dd}" -f (Get-Date)) 2>&1 | Out-Null
  Log 'cambios guardados en un commit'
} else {
  Log 'sin cambios'
}
$out = git push -q origin main 2>&1
if ($LASTEXITCODE -eq 0) { Log 'subido a GitHub' } else { Log ("no se pudo subir: {0}" -f ($out -join ' ')) }
