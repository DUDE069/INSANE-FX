@echo off
setlocal
title INSANE-FX Launcher

set "EXE=%~dp0src-tauri\target\release\insane-fx.exe"

if not exist "%EXE%" (
  echo INSANE-FX executable not found at:
  echo   %EXE%
  echo.
  echo Please run the build first:
  echo   npm run tauri build
  echo.
  pause
  exit /b 1
)

echo Launching INSANE-FX...
start "" "%EXE%"
exit /b 0
