@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 goto missing
node -e "require('node:sqlite')" >nul 2>nul
if errorlevel 1 goto missing
node server.cjs --open
pause
exit /b
:missing
echo Install Node.js 24 LTS from https://nodejs.org and run Start.cmd again.
pause
