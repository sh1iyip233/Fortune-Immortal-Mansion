@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Starting 造化仙府 standalone server...
node index.js
pause
