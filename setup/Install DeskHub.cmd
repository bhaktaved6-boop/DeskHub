@echo off
rem Double-click to install (or update) DeskHub for this Windows user.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup\setup.ps1" %*
if errorlevel 1 (
  echo.
  echo Setup did not finish. See the message above.
)
echo.
pause
