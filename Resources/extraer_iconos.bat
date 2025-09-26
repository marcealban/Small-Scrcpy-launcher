setlocal EnableExtensions EnableDelayedExpansion

rem Directorio base del lanzador
set "SCRIPT_DIR=%~dp0"
if "%SCRIPT_DIR:~-1%"=="\" set "SCRIPT_DIR=%SCRIPT_DIR:~0,-1%"
pushd "%SCRIPT_DIR%" || goto :fatal

rem Herramientas requeridas
set "ADB=%SCRIPT_DIR%\adb.exe"
if not exist "%ADB%" set "ADB=adb"
set "AAPT2=%SCRIPT_DIR%\aapt2.exe"
if not exist "%AAPT2%" (
  echo ❌ No se encontro aapt2.exe en "%SCRIPT_DIR%".
  goto :fatal
)

set "ICON_CACHE=%SCRIPT_DIR%\cache_iconos"
if not exist "%ICON_CACHE%" md "%ICON_CACHE%"

rem Obtener la ruta del archivo de preferencias desde diferentes ubicaciones posibles
for /f "usebackq tokens=* delims=" %%P in (`powershell -NoProfile -Command "^$
  $ErrorActionPreference='SilentlyContinue';
  $scriptDir = Resolve-Path '%SCRIPT_DIR%' -ErrorAction SilentlyContinue;
  $portableDir = $env:PORTABLE_EXECUTABLE_DIR;
  if (-not $portableDir -and $scriptDir) { $portableDir = $scriptDir.ProviderPath }
  $candidates = New-Object System.Collections.Generic.List[string];
  $appData=[Environment]::GetFolderPath('ApplicationData');
  if ($appData) { $candidates.Add((Join-Path $appData 'ScrcpyLauncher\\preferences.json')) }
  $localAppData=[Environment]::GetFolderPath('LocalApplicationData');
  if ($localAppData) { $candidates.Add((Join-Path $localAppData 'ScrcpyLauncher\\preferences.json')) }
  if ($scriptDir) {
    $candidates.Add((Join-Path $scriptDir 'preferences.json'))
    $candidates.Add((Join-Path $scriptDir 'ScrcpyLauncher\\preferences.json'))
    $candidates.Add((Join-Path $scriptDir 'data\\preferences.json'))
    $candidates.Add((Join-Path $scriptDir 'data\\ScrcpyLauncher\\preferences.json'))
  }
  if ($portableDir) {
    try { $portableResolved = (Resolve-Path $portableDir -ErrorAction Stop).ProviderPath }
    catch { $portableResolved = $portableDir }
    $candidates.Add((Join-Path $portableResolved 'preferences.json'))
    $candidates.Add((Join-Path $portableResolved 'ScrcpyLauncher\\preferences.json'))
    $candidates.Add((Join-Path $portableResolved 'data\\preferences.json'))
    $candidates.Add((Join-Path $portableResolved 'data\\ScrcpyLauncher\\preferences.json'))
  }
  foreach ($candidate in $candidates) {
    if ($candidate -and (Test-Path $candidate)) {
      Write-Output $candidate
      break
    }
  }
"`) do set "PREF_PATH=%%P"

if not defined PREF_PATH (
  echo ❌ No se encontro preferences.json en las rutas conocidas.
  goto :fatal
)

echo 📄 Usando preferencias: %PREF_PATH%

set "PACKAGES_FILE=%TEMP%\ss_pkg_%RANDOM%%RANDOM%.txt"
powershell -NoProfile -Command "^$
  $ErrorActionPreference='Stop';
  $path = '%PREF_PATH%';
  if (-not (Test-Path $path)) { exit 1 }
  $raw = Get-Content -Raw -Path $path;
  if (-not $raw) { exit 2 }
  $json = $raw | ConvertFrom-Json;
  $set = New-Object System.Collections.Generic.HashSet[string];
  if ($json.__appLabels) {
    foreach ($prop in $json.__appLabels.PSObject.Properties) {
      if ($prop.Name -like '*.*') { $null = $set.Add($prop.Name) }
    }
  }
  foreach ($prop in $json.PSObject.Properties) {
    if ($prop.Name -like '*.*' -and -not $prop.Name.StartsWith('__')) {
      $null = $set.Add($prop.Name)
    }
  }
  if ($set.Count -eq 0) { exit 3 }
  $set | Sort-Object | Out-File -FilePath '%PACKAGES_FILE%' -Encoding UTF8
" >nul

if errorlevel 1 (
  echo ❌ No se pudieron obtener paquetes desde las preferencias.
  goto :fatal
)

if not exist "%PACKAGES_FILE%" (
  echo ❌ No se genero la lista de paquetes.
  goto :fatal
)

echo 📦 Procesando paquetes...
set /a PACKAGE_COUNT=0
for /f "usebackq tokens=* delims=" %%G in ("%PACKAGES_FILE%") do (
  set "CURRENT_PACKAGE=%%~G"
  if defined CURRENT_PACKAGE (
    set /a PACKAGE_COUNT+=1
    call :ProcessPackage "%%~G"
  )
)

del "%PACKAGES_FILE%" >nul 2>&1

echo ✅ Finalizado. Paquetes procesados: %PACKAGE_COUNT%

popd
exit /b 0

:ProcessPackage
set "PKG=%~1"
if not defined PKG goto :eof

echo.
echo ==============================
echo 📱 %PKG%
echo ==============================

set "TEMP_DIR=%TEMP%\ss_icon_%RANDOM%%RANDOM%"
md "%TEMP_DIR%" || goto :cleanup

set "REMOTE_FILE=%TEMP_DIR%\remote.txt"
"%ADB%" shell pm path "%PKG%" > "%REMOTE_FILE%" 2>&1
if errorlevel 1 (
  echo ❌ Error obteniendo APKs para %PKG%.
  goto :cleanup
)

set "REMOTE_LIST=%TEMP_DIR%\remote_clean.txt"
powershell -NoProfile -Command "^$
  $lines = Get-Content -Path '%REMOTE_FILE%' -ErrorAction SilentlyContinue;
  if (-not $lines) { exit 1 }
  $paths = $lines | ForEach-Object { $_.Trim() } | Where-Object { $_ -like 'package:*' } |
    ForEach-Object { $_.Substring(8) } | Where-Object { $_ }
  if (-not $paths) { exit 2 }
  $paths | Out-File -FilePath '%REMOTE_LIST%' -Encoding UTF8
" >nul
if errorlevel 1 (
  echo ❌ No se encontraron APKs para %PKG%.
  goto :cleanup
)

set "BASE_APK="
set /a IDX=0
for /f "usebackq tokens=* delims=" %%R in ("%REMOTE_LIST%") do (
  set "REMOTE_PATH=%%~R"
  if defined REMOTE_PATH (
    if !IDX! EQU 0 (
      set "LOCAL_NAME=base.apk"
    ) else (
      set "LOCAL_NAME=split_!IDX!.apk"
    )
    echo 🔄 Descargando !REMOTE_PATH!...
    "%ADB%" pull "!REMOTE_PATH!" "%TEMP_DIR%\!LOCAL_NAME!" >nul 2>&1
    if exist "%TEMP_DIR%\!LOCAL_NAME!" (
      if !IDX! EQU 0 set "BASE_APK=%TEMP_DIR%\!LOCAL_NAME!"
    )
    set /a IDX+=1
  )
)

if not defined BASE_APK (
  echo ❌ No se pudo descargar el APK base para %PKG%.
  goto :cleanup
)

echo 🔍 Analizando APK base...
set "BADGING_FILE=%TEMP_DIR%\badging.txt"
"%AAPT2%" dump badging "%BASE_APK%" > "%BADGING_FILE%" 2>&1
if errorlevel 1 (
  echo ❌ aapt2 no pudo analizar %PKG%.
  goto :cleanup
)

set "ICON_RESOURCE="
for /f "usebackq tokens=* delims=" %%I in (`powershell -NoProfile -Command "^$
  $dump = Get-Content -Raw -Path '%BADGING_FILE%' -ErrorAction SilentlyContinue;
  if (-not $dump) { return }
  $match = [regex]::Matches($dump, "application-icon-[\\w-]+:'([^']+)'",'IgnoreCase') | Select-Object -First 1;
  if ($match) { $match.Groups[1].Value }
  else {
    $fallback = [regex]::Match($dump, "application:\s+label='[^']*'\s+icon='([^']+)'", 'IgnoreCase');
    if ($fallback.Success) { $fallback.Groups[1].Value }
  }
"`) do set "ICON_RESOURCE=%%~I"

if not defined ICON_RESOURCE (
  echo ❌ No se encontro el icono en el badging.
  goto :cleanup
)

echo 🎯 Icono declarado: %ICON_RESOURCE%

set "ICON_EXT="
for /f "usebackq tokens=* delims=" %%E in (`powershell -NoProfile -Command "^$
  $ext = [System.IO.Path]::GetExtension('%ICON_RESOURCE%');
  if ($ext) { Write-Output $ext } else { Write-Output '' }
"`) do set "ICON_EXT=%%~E"

set "FINAL_ICON="
if /I "%ICON_EXT%"==".xml" (
  call :HandleXmlIcon "%PKG%" "%BASE_APK%" "%ICON_RESOURCE%" "%TEMP_DIR%" "FINAL_ICON"
) else (
  call :ExtractDirectIcon "%BASE_APK%" "%ICON_RESOURCE%" "%TEMP_DIR%" "FINAL_ICON"
)

if not defined FINAL_ICON (
  echo ❌ No se pudo extraer el icono para %PKG%.
  goto :cleanup
)

if not exist "%FINAL_ICON%" (
  echo ❌ La ruta del icono es invalida: %FINAL_ICON%
  goto :cleanup
)

set "DEST_ICON=%ICON_CACHE%\%PKG%.png"
copy /Y "%FINAL_ICON%" "%DEST_ICON%" >nul
if errorlevel 1 (
  echo ❌ No se pudo copiar el icono a la cache.
) else (
  echo ✅ Icono guardado en %DEST_ICON%
)

:cleanup
if exist "%TEMP_DIR%" rd /s /q "%TEMP_DIR%" >nul 2>&1
exit /b 0

:ExtractDirectIcon
set "__APK=%~1"
set "__RESOURCE=%~2"
set "__WORKDIR=%~3"
set "__OUTVAR=%~4"
set "__TARGET=%__WORKDIR%\icon"
set "__TARGET_FILE=%__TARGET%\raw_icon"

powershell -NoProfile -Command "^$
  $ErrorActionPreference='SilentlyContinue';
  Add-Type -AssemblyName System.IO.Compression.FileSystem;
  $apk = '%__APK%';
  $entryPath = '%__RESOURCE%'.Replace('\\','/');
  $entryPath = $entryPath.TrimStart('./');
  $entries = @($entryPath, 'res/' + $entryPath);
  $zip = [IO.Compression.ZipFile]::OpenRead($apk);
  $entry = $null;
  foreach ($candidate in $entries) {
    $entry = $zip.Entries | Where-Object { $_.FullName -eq $candidate } | Select-Object -First 1;
    if ($entry) { break }
  }
  if (-not $entry) {
    $zip.Dispose();
    exit 5
  }
  $dir = '%__TARGET%';
  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  $target = '%__TARGET_FILE%' + [System.IO.Path]::GetExtension($entry.FullName);
  $entry.ExtractToFile($target, $true);
  $zip.Dispose();
  Write-Output $target
" > "%__WORKDIR%\icon_path.txt"

set "__EXTRACTED="
for /f "usebackq tokens=* delims=" %%X in ("%__WORKDIR%\icon_path.txt") do set "__EXTRACTED=%%~X"
del "%__WORKDIR%\icon_path.txt" >nul 2>&1
if not defined __EXTRACTED (
  set "%__OUTVAR%="
  exit /b 0
)

set "__EXT=%__EXTRACTED:~-4%"
if /I "%__EXT%"==".png" (
  set "%__OUTVAR%=%__EXTRACTED%"
  exit /b 0
)

set "__PNG=%__WORKDIR%\icon_final.png"
powershell -NoProfile -Command "^$
  $ErrorActionPreference='Stop';
  Add-Type -AssemblyName System.Drawing;
  $image = [System.Drawing.Image]::FromFile('%__EXTRACTED%');
  $image.Save('%__PNG%', [System.Drawing.Imaging.ImageFormat]::Png);
  $image.Dispose();
" >nul
if exist "%__PNG%" (
  set "%__OUTVAR%=%__PNG%"
) else (
  set "%__OUTVAR%="
)
exit /b 0

:HandleXmlIcon
set "__PKG=%~1"
set "__APK=%~2"
set "__RESOURCE=%~3"
set "__WORKDIR=%~4"
set "__OUTVAR=%~5"
set "__PNG=%__WORKDIR%\adaptive_fallback.png"

powershell -NoProfile -Command "^$
  $ErrorActionPreference='SilentlyContinue';
  Add-Type -AssemblyName System.IO.Compression.FileSystem;
  $apk = '%__APK%';
  $xml = '%__RESOURCE%'.Replace('\\','/');
  $baseName = [System.IO.Path]::GetFileNameWithoutExtension($xml);
  if (-not $baseName) { exit 5 }
  $zip = [IO.Compression.ZipFile]::OpenRead($apk);
  $entries = $zip.Entries | Where-Object { $_.FullName -match '^res/(mipmap|drawable).+\.png$' };
  $candidates = @();
  foreach ($entry in $entries) {
    if ($entry.FullName -match [regex]::Escape($baseName)) { $candidates += $entry }
  }
  if (-not $candidates) {
    $zip.Dispose();
    exit 5
  }
  $densityOrder = @('xxxhdpi','xxhdpi','xhdpi','hdpi','mdpi');
  $scored = $candidates | ForEach-Object {
    $score = 0;
    $name = $_.FullName.ToLower();
    foreach ($density in $densityOrder) {
      if ($name -like "*${density}*") {
        $idx = [Array]::IndexOf($densityOrder, $density);
        if ($idx -ge 0) { $score += (100 - ($idx * 10)) }
        break
      }
    }
    if ($name -like '*foreground*') { $score += 30 }
    elseif ($name -like '*monochrome*') { $score += 20 }
    elseif ($name -like '*background*') { $score += 10 }
    if ($name -like '*adaptive*') { $score += 5 }
    [PSCustomObject]@{ Entry = $_; Score = $score }
  } | Sort-Object Score -Descending;
  $best = $scored | Select-Object -First 1;
  if (-not $best) {
    $zip.Dispose();
    exit 5
  }
  $dir = [System.IO.Path]::GetDirectoryName('%__PNG%');
  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  $best.Entry.ExtractToFile('%__PNG%', $true);
  $zip.Dispose();
" >nul

if exist "%__PNG%" (
  set "%__OUTVAR%=%__PNG%"
) else (
  set "%__OUTVAR%="
)
exit /b 0

:fatal
if defined PACKAGES_FILE if exist "%PACKAGES_FILE%" del "%PACKAGES_FILE%" >nul 2>&1
popd 2>nul
exit /b 1
