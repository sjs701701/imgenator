@echo off
setlocal
chcp 65001 >nul
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\stop-tone-studio.ps1"
if errorlevel 1 (
    echo.
    pause
    exit /b 1
)
exit /b 0
