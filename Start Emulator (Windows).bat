@echo off
rem Double-click to run Church Control in Emulate mode on this PC. No Mac mini, Dante or devices needed.
rem On Windows the audio engine is not built, so audio blocks show as "not built"; everything else works.
cd /d "%~dp0"
title Church Control Emulator
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Opening the download page: install the LTS version, then run this again.
  start https://nodejs.org/en/download
  pause
  exit /b 1
)
if not exist node_modules (
  echo First run: setting up...
  call npm install --no-fund --no-audit --loglevel=error
)
start "" cmd /c "timeout /t 4 >nul & start http://localhost:8088/designer/"
echo Starting. The designer opens at http://localhost:8088/designer/  -  close this window to stop.
node server\index.js --emulate
pause
