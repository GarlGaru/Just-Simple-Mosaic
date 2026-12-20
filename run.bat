@echo off
cd /d "%~dp0"
if exist dist\index.html goto open
if not exist node_modules\vite call npm install
if errorlevel 1 goto failed
call npm run build
if errorlevel 1 goto failed
:open
start "" "dist\index.html"
exit /b
:failed
pause
