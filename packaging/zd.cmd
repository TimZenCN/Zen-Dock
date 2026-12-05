@echo off
setlocal
if not defined ZEN_DOCK_DATA_DIR set "ZEN_DOCK_DATA_DIR=%LOCALAPPDATA%\Zen-Dock"
set "ZEN_DOCK_DESKTOP_EXE=%~dp0Zen-Dock.exe"
"%~dp0node.exe" "%~dp0bin\zd.mjs" %*
exit /b %ERRORLEVEL%
