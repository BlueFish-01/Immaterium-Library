@echo off
chcp 65001 >nul
cd /d "%~dp0"

rem ---------- sandbox-safe temp ----------
if not exist "data\tmp" mkdir "data\tmp"
set "TEMP=%~dp0data\tmp"
set "TMP=%~dp0data\tmp"
set "PYTHONIOENCODING=utf-8"

rem ---------- reader server (port 8899) ----------
powershell -NoProfile -Command "if (Test-NetConnection 127.0.0.1 -Port 8899 -InformationLevel Quiet) { exit 0 } else { exit 1 }" >nul 2>&1
if errorlevel 1 (
  echo Starting Immaterium-Library server ...
  start "" /min "D:\Tools\Python312\python.exe" -u "%~dp0server.py"
) else (
  echo Immaterium-Library server already running.
)

ping -n 3 127.0.0.1 >nul
start "" http://127.0.0.1:8899/

echo.
echo Immaterium-Library : http://127.0.0.1:8899/
ping -n 4 127.0.0.1 >nul
