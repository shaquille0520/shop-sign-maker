@echo off
setlocal
cd /d "%~dp0"
title Appliance Crush UK - Shop Sign Maker

rem ---- find Python 3 ----
set "PY="
where py >nul 2>nul && set "PY=py -3"
if not defined PY (where python >nul 2>nul && set "PY=python")
if not defined PY goto :nopython

rem ---- first run: create a private Python environment in .venv ----
if not exist ".venv\Scripts\python.exe" (
  echo Setting up for the first time - this takes a minute or two...
  %PY% -m venv .venv || goto :nopython
)
call ".venv\Scripts\activate.bat"

rem ---- install / update packages whenever requirements.txt changes ----
fc /b requirements.txt ".venv\installed.txt" >nul 2>nul
if errorlevel 1 (
  python -m pip install --upgrade pip
  python -m pip install -r requirements.txt || goto :pipfail
  echo Installing the backup browser used when a shop blocks normal requests...
  python -m playwright install chromium
  copy /y requirements.txt ".venv\installed.txt" >nul
)

python app.py
echo.
echo The sign maker has stopped.
pause
exit /b

:nopython
echo.
echo Python 3 was not found.
echo Install it from https://www.python.org/downloads/ and tick "Add python.exe to PATH",
echo then double-click start.bat again.
pause
exit /b 1

:pipfail
echo.
echo Installing packages failed. Check your internet connection and run start.bat again.
pause
exit /b 1
