@echo off
cd /d "%~dp0"
call npm install
if errorlevel 1 goto fail
call npm test
if errorlevel 1 goto fail
start "" wscript.exe "%~dp0Start.vbs"
exit /b
:fail
pause
