@echo off
cd /d "%~dp0"
chcp 65001 >nul
where py >nul 2>nul
if %errorlevel% equ 0 (py -3 server.py --check) else (python server.py --check)
pause
