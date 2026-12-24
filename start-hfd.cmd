@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo HFD could not start because Node.js is not installed or not on PATH.
  echo Install Node.js 20 or newer, then run this file again.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo Installing project dependencies...
  call npm install
  if errorlevel 1 (
    echo.
    echo npm install failed. Fix the error above, then run this file again.
    pause
    exit /b 1
  )
)

echo Starting HFD from "%~dp0"...
call npm start
if errorlevel 1 (
  echo.
  echo HFD could not start. Run "npm run doctor" for diagnostics.
  pause
)
