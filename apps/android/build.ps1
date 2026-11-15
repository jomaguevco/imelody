# Compila iMelody para Android (APK) sin Gradle: vite (la app web) -> javac -> d8 -> aapt2 -> zipalign -> apksigner.
# Usa el SDK de Android de %LOCALAPPDATA%\Android\Sdk y el JDK instalado. Resultado: build\iMelody.apk
# La app web (apps/studio) va dentro del APK en assets/web, con web\mobile-bridge.js al lado.
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$sdk = Join-Path $env:LOCALAPPDATA 'Android\Sdk'
$bt = Join-Path $sdk 'build-tools\36.0.0'
$jar = Join-Path $sdk 'platforms\android-36\android.jar'
$jdk = 'C:\Program Files\Java\jdk-23\bin'
$out = Join-Path $here 'build'
if (Test-Path $out) { Remove-Item -Recurse -Force $out }
New-Item -ItemType Directory -Force "$out\classes", "$out\dex", "$out\assets" | Out-Null

# 0. La app web: el mismo codigo que el escritorio, compilado sin pasar por tsc (la comprobacion de tipos es de npm run build)
Push-Location (Join-Path $here '..\studio')
$ErrorActionPreference = 'Continue' # vite escribe avisos por stderr; PowerShell 5 los tomaria por errores
& npx.cmd vite build --outDir "$out\assets\web" --emptyOutDir --logLevel error 2>&1 | Out-Host
$viteFailed = $LASTEXITCODE
$ErrorActionPreference = 'Stop'
Pop-Location
if ($viteFailed) { throw 'vite build' }
Copy-Item "$here\web\mobile-bridge.js" "$out\assets\web\mobile-bridge.js"
Copy-Item "$here\web\mobile-touch.js" "$out\assets\web\mobile-touch.js"
# Lo que Dyli es (modelo, texto de sistema, herramientas, voz): el mismo modulo que usa el escritorio
$brain = (Resolve-Path (Join-Path $here '..\desktop\dyliBrain.cjs')).Path.Replace('\', '/')
$dest = "$out\assets\web\dyli-brain.json".Replace('\', '/')
& node -e "require('fs').writeFileSync('$dest', JSON.stringify(require('$brain')), 'utf8')"
if ($LASTEXITCODE) { throw 'dyli-brain.json' }

# 1. Recursos (+ assets)
& "$bt\aapt2.exe" compile --dir "$here\res" -o "$out\res.zip"
if ($LASTEXITCODE) { throw 'aapt2 compile' }
& "$bt\aapt2.exe" link -o "$out\base.apk" -I $jar --manifest "$here\AndroidManifest.xml" "$out\res.zip" --min-sdk-version 26 --target-sdk-version 36
if ($LASTEXITCODE) { throw 'aapt2 link' }

# 2. Codigo (la lista de opciones va en un archivo: PowerShell 5 rompe algunos argumentos con ':')
$src = Get-ChildItem -Recurse "$here\src" -Filter *.java | ForEach-Object { '"' + ($_.FullName -replace '\\', '/') + '"' }
$opts = @('-encoding UTF-8', '-source 17', '-target 17', '-nowarn', '-XDsuppressNotes', ('-classpath "' + ($jar -replace '\\', '/') + '"'), ('-d "' + ("$out\classes" -replace '\\', '/') + '"')) + $src
[System.IO.File]::WriteAllLines("$out\javac.txt", $opts)
& "$jdk\javac.exe" "@$out\javac.txt"
if ($LASTEXITCODE) { throw 'javac' }
$classes = Get-ChildItem -Recurse "$out\classes" -Filter *.class | ForEach-Object { $_.FullName }
& "$bt\d8.bat" --min-api 26 --lib $jar --output "$out\dex" @classes
if ($LASTEXITCODE) { throw 'd8' }

# 3. APK = recursos + classes.dex
Copy-Item "$out\base.apk" "$out\unsigned.apk"
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open("$out\unsigned.apk", 'Update')
[System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, "$out\dex\classes.dex", 'classes.dex') | Out-Null
# assets a mano: aapt2 -A en Windows los mete con '\' en la ruta y Android no los encuentra
$root = (Resolve-Path "$out\assets").Path
foreach ($f in Get-ChildItem -Recurse -File $root) {
  $name = 'assets/' + $f.FullName.Substring($root.Length + 1).Replace('\', '/')
  [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $f.FullName, $name) | Out-Null
}
$zip.Dispose()
& "$bt\zipalign.exe" -f -p 4 "$out\unsigned.apk" "$out\aligned.apk"
if ($LASTEXITCODE) { throw 'zipalign' }

# 4. Firma (llave propia de este PC, se crea la primera vez y se guarda fuera del repositorio)
$ks = Join-Path $env:LOCALAPPDATA 'iMelody\dylimic.keystore'
if (-not (Test-Path $ks)) {
  New-Item -ItemType Directory -Force (Split-Path $ks) | Out-Null
  & "$jdk\keytool.exe" -genkeypair -keystore $ks -storepass dylimic -keypass dylimic -alias dyli -keyalg RSA -keysize 2048 -validity 10000 -dname 'CN=Dyli Mic'
  if ($LASTEXITCODE) { throw 'keytool' }
}
& "$bt\apksigner.bat" sign --ks $ks --ks-pass pass:dylimic --key-pass pass:dylimic --ks-key-alias dyli --out "$out\iMelody.apk" "$out\aligned.apk"
if ($LASTEXITCODE) { throw 'apksigner' }
& "$bt\apksigner.bat" verify "$out\iMelody.apk"
if ($LASTEXITCODE) { throw 'verify' }
Write-Output "APK: $out\iMelody.apk"

