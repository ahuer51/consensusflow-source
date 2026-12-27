@echo off
cd /d "%~dp0"
node server.mjs --mode=auto --port=0 --open
if errorlevel 1 pause
