@echo off
cd /d "%~dp0"
chcp 65001 >nul
where py >nul 2>nul
if %errorlevel% equ 0 (
  py -3 server.py
) else (
  python server.py
)
echo.
echo Bridge stopped. If Python was not found, install Python 3.10 or newer from python.org.
pause
