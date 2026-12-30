@echo off
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo ERROR: .venv not found. Run setup.bat first.
  pause
  exit /b 1
)
.venv\Scripts\python.exe train.py --epochs 30 --batch-size 64 --device auto
if errorlevel 1 (
  echo.
  echo Training failed. Copy the full error output.
  pause
  exit /b 1
)
echo.
echo Training finished. Check the models folder.
pause
