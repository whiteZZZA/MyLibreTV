@echo off
title LibreTV - Stop
echo Stopping LibreTV service...
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":8080" ^| findstr "LISTENING"') do taskkill /PID %%a /F >nul 2>&1
echo Done.
timeout /t 2 /nobreak >nul
