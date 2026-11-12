# Compila «Dyli Mic» (APK) sin Gradle: javac -> d8 -> aapt2 -> zipalign -> apksigner.
# Usa el SDK de Android de %LOCALAPPDATA%\Android\Sdk y el JDK instalado. Resultado: build\DyliMic.apk
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$sdk = Join-Path $env:LOCALAPPDATA 'Android\Sdk'
$bt = Join-Path $sdk 'build-tools\36.0.0'
$jar = Join-Path $sdk 'platforms\android-36\android.jar'
$jdk = 'C:\Program Files\Java\jdk-23\bin'
$out = Join-Path $here 'build'
if (Test-Path $out) { Remove-Item -Recurse -Force $out }
New-Item -ItemType Directory -Force "$out\classes", "$out\dex" | Out-Null

# 1. Recursos
& "$bt\aapt2.exe" compile --dir "$here\res" -o "$out\res.zip"
if ($LASTEXITCODE) { throw 'aapt2 compile' }
& "$bt\aapt2.exe" link -o "$out\base.apk" -I $jar --manifest "$here\AndroidManifest.xml" "$out\res.zip" --min-sdk-version 26 --target-sdk-version 36
if ($LASTEXITCODE) { throw 'aapt2 link' }

# 2. Código (la lista de opciones va en un archivo: PowerShell 5 rompe algunos argumentos con «:»)
$src = Get-ChildItem -Recurse "$here\src" -Filter *.java | ForEach-Object { '"' + ($_.FullName -replace '\\', '/') + '"' }
$opts = @('-encoding UTF-8', '-source 17', '-target 17', '-nowarn', ('-classpath "' + ($jar -replace '\\', '/') + '"'), ('-d "' + ("$out\classes" -replace '\\', '/') + '"')) + $src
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
& "$bt\apksigner.bat" sign --ks $ks --ks-pass pass:dylimic --key-pass pass:dylimic --ks-key-alias dyli --out "$out\DyliMic.apk" "$out\aligned.apk"
if ($LASTEXITCODE) { throw 'apksigner' }
& "$bt\apksigner.bat" verify "$out\DyliMic.apk"
if ($LASTEXITCODE) { throw 'verify' }
Write-Output "APK: $out\DyliMic.apk"
