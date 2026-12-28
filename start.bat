@echo off
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js not found. Install Node.js 18 or newer, then run this file again.
  pause
  exit /b 1
)
node server.js
if errorlevel 1 (
  echo.
  echo Server stopped with an error. Check the message above.
  pause
)
