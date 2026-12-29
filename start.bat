@echo off
setlocal
rem INSANE-FX - space-safe launcher (delegates to Launch-InsaneFX.bat)
cd /d "%~dp0"
call "%~dp0Launch-InsaneFX.bat" %*
exit /b %ERRORLEVEL%
