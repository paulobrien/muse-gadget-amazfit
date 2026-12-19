@echo off
setlocal
cd /d "%~dp0"
if not exist ".local\pair-venv\Scripts\pythonw.exe" (
  echo The local pairing environment is missing. See voice\README.md.
  pause
  exit /b 1
)
start "" ".local\pair-venv\Scripts\pythonw.exe" -B "voice\bip_setup.py"
