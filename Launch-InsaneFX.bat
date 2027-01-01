@echo off
setlocal
title INSANE-EFFECTS Launcher

set "EXE=%~dp0release\INSANE-EFFECTS.exe"
if not exist "%EXE%" set "EXE=%~dp0src-tauri\target\release\INSANE-EFFECTS.exe"

if not exist "%EXE%" (
  echo INSANE-EFFECTS executable not found at:
  echo   %~dp0release\INSANE-EFFECTS.exe
  echo   %~dp0src-tauri\target\release\INSANE-EFFECTS.exe
  echo.
  echo Please run the build first:
  echo   npm run tauri build
  echo.
  pause
  exit /b 1
)

echo Launching INSANE-EFFECTS...
start "" "%EXE%"
exit /b 0
