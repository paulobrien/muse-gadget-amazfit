@echo off
setlocal
cd /d "%~dp0"
where git >nul 2>&1 || goto missing
where pwsh >nul 2>&1 || goto missing
if not exist ".local\pair-venv\Scripts\python.exe" (
  py -3.13 -m venv .local\pair-venv || goto missing
)
set "PY=.local\pair-venv\Scripts\python.exe"
if not exist .local\dependencies-ok (
  "%PY%" -m pip install -r requirements-win.txt || goto failed
  echo OK>.local\dependencies-ok
)
if not exist ".sdk\linux\src\musegadget\ble_setup.py" (
  pwsh -NoProfile -File Stage.ps1 || goto failed
)
if /i "%~1"=="--wsl" (
  "%PY%" -B setup_relay.py --wsl
) else (
  "%PY%" -B setup_relay.py
)
if errorlevel 1 goto failed
exit /b 0
:missing
echo Install Git, Python 3.13 with Tk and the py launcher, and PowerShell 7.
:failed
echo Check the setup guide in README.md. Never share your keys or SDK token.
pause
exit /b 1
