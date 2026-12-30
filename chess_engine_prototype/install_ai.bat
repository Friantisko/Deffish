@echo off
cd /d "%~dp0"
echo Installing free local AI dependencies into the existing virtual environment...
if not exist ".venv\Scripts\python.exe" (
  echo ERROR: .venv was not found. Run setup.bat first.
  pause
  exit /b 1
)
.venv\Scripts\python.exe -m pip install --upgrade pip
if errorlevel 1 goto failed
.venv\Scripts\python.exe -m pip install -r requirements-ai.txt
if errorlevel 1 goto failed
.venv\Scripts\python.exe check_ai.py
if errorlevel 1 goto failed
echo.
echo AI dependencies installed and checks passed.
pause
exit /b 0
:failed
echo.
echo Installation or checks failed. Copy the full error output before closing this window.
pause
exit /b 1
