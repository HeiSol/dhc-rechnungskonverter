@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title Rechnungskonverter - Installation
echo ============================================================
echo   Rechnungskonverter - Installation (einmalig)
echo ============================================================
echo.

rem --- Python suchen (py-Launcher bevorzugt) ---
set "PY="
where py >nul 2>nul && (py -3 -c "import sys; exit(0 if sys.version_info >= (3,10) else 1)" >nul 2>nul && set "PY=py -3")
if not defined PY (
  where python >nul 2>nul && (python -c "import sys; exit(0 if sys.version_info >= (3,10) else 1)" >nul 2>nul && set "PY=python")
)
if not defined PY (
  echo [FEHLER] Python 3.10 oder neuer wurde nicht gefunden.
  echo Bitte Python von https://www.python.org/downloads/windows/ installieren
  echo und dabei "Add python.exe to PATH" anhaken. Danach install.bat erneut starten.
  pause
  exit /b 1
)
echo [OK] Python gefunden:
%PY% --version

rem --- Virtuelle Umgebung ---
if not exist ".venv\Scripts\python.exe" (
  echo Lege lokale Python-Umgebung an ...
  %PY% -m venv .venv || (echo [FEHLER] venv konnte nicht erstellt werden & pause & exit /b 1)
)
call ".venv\Scripts\activate.bat"

echo Installiere benoetigte Pakete (einmalig, Internet noetig) ...
python -m pip install --upgrade pip >nul
python -m pip install -r requirements.txt || (echo [FEHLER] Paketinstallation fehlgeschlagen & pause & exit /b 1)
echo [OK] Python-Pakete installiert.

rem --- Ordner anlegen ---
for %%D in (uploads processed exports database logs config) do if not exist "%%D" mkdir "%%D"

rem --- Abhaengigkeiten pruefen ---
python tools\check_system.py

echo.
echo Installation abgeschlossen. Starten mit Doppelklick auf start.bat
pause
