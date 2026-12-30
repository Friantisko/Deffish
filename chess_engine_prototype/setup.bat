@echo off
setlocal
cd /d "%~dp0"

py -3 -m venv .venv
if errorlevel 1 (
    echo Could not create the virtual environment. Check that Python is installed.
    pause
    exit /b 1
)

call .venv\Scripts\activate.bat
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
if errorlevel 1 (
    echo Package installation failed. Check your internet connection and Python version.
    pause
    exit /b 1
)

python main.py test
pause
