@echo off
cd /d "%~dp0"

rem ---- Local VOD server (folder -> Apple CMS API), auto-start alongside ----
set "VOD_DIR=E:\002_file\video"
set "VOD_PORT=9005"
if exist "vod-server\server.js" (
  for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":9005" ^| findstr "LISTENING"') do taskkill /PID %%a /F >nul 2>&1
  start "" /min node vod-server\server.js
)

npm start
