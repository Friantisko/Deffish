@echo off
setlocal
cd /d "%~dp0"
if not exist .venv\Scripts\python.exe (
    echo Run setup.bat and install_ai.bat first.
    pause
    exit /b 1
)
.venv\Scripts\python.exe main.py test --model models\value_net.pt
if errorlevel 1 (
    echo Neural model checks failed.
    pause
    exit /b 1
)
echo All neural integration checks passed.
pause
