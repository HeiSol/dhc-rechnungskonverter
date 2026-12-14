@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title Rechnungskonverter
if not exist ".venv\Scripts\python.exe" (
  echo Die Anwendung ist noch nicht installiert. Bitte zuerst install.bat ausfuehren.
  pause
  exit /b 1
)
call ".venv\Scripts\activate.bat"
echo Rechnungskonverter startet ...
echo Die Anwendung oeffnet sich gleich im Browser: http://127.0.0.1:8501
echo Zum Beenden dieses Fenster schliessen.
echo.
start "" /min cmd /c "timeout /t 5 /nobreak >nul & start "" http://127.0.0.1:8501"
python -m streamlit run app.py --server.address 127.0.0.1 --server.port 8501 --server.headless true --browser.gatherUsageStats false
pause
