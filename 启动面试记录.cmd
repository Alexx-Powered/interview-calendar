@echo off
python -B "%~dp0serve_preview.py" --open --page interviews
if errorlevel 1 pause
