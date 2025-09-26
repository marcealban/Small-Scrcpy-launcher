@echo off
setlocal
set "APP_DIR=%~dp0"
cd /d "%APP_DIR%" || goto :error
if exist "Small-Scrcpy-launcher.exe" (
  echo Iniciando extracción de iconos...
  "Small-Scrcpy-launcher.exe" --extract-icons
  set "CODE=%ERRORLEVEL%"
  if %CODE% NEQ 0 goto :failed
  echo Extracción finalizada correctamente.
  goto :end
) else (
  echo No se encontró Small-Scrcpy-launcher.exe en "%APP_DIR%".
  goto :error
)

:failed
echo Hubo errores durante la extracción de iconos.
goto :end

:error
set "CODE=1"

:end
endlocal & exit /b %CODE%
