@echo off
setlocal
cd /d "%~dp0"

if exist "dist\Zen-Dock\Zen-Dock.exe" (
  set "ZEN_DOCK_DATA_DIR=%CD%"
  start "" "dist\Zen-Dock\Zen-Dock.exe" %*
  exit /b 0
)

if not exist ".venv\Scripts\pythonw.exe" (
  echo.
  echo   [Zen-Dock] .venv not found.
  echo   Run shell\setup.bat first to create it.
  echo.
  pause
  exit /b 1
)

start "" ".venv\Scripts\pythonw.exe" "shell\desktop.py" %*
exit /b 0
