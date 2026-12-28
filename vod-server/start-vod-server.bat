@echo off
setlocal EnableExtensions
rem ---- Local VOD Server (Apple CMS V10 API over a video folder) ----
set "VOD_DIR=E:\002_file\video"
set "VOD_PORT=9005"
set "HERE=%~dp0"

set "NODEEXE="
if exist "%HERE%..\runtime\node\node.exe" set "NODEEXE=%HERE%..\runtime\node\node.exe"
if not defined NODEEXE for /f "delims=" %%v in ('where node 2^>nul') do if not defined NODEEXE set "NODEEXE=%%v"
if not defined NODEEXE (
  echo [ERROR] node.exe not found.
  pause
  exit /b 1
)

rem ---- stop old instance on the port ----
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":%VOD_PORT%" ^| findstr "LISTENING"') do taskkill /PID %%a /F >nul 2>&1

echo Starting Local VOD Server...
echo   Video dir: %VOD_DIR%
echo   API:       http://localhost:%VOD_PORT%/api.php/provide/vod
"%NODEEXE%" "%HERE%server.js"
pause
