@echo off
cd /d "%~dp0"
set NEXT_TELEMETRY_DISABLED=1
if not exist node_modules call npm install
call npm run dev
pause
