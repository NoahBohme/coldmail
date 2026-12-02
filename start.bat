@echo off
rem Double-click this file to start Coldmail (Windows).
cd /d "%~dp0"
title Coldmail

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Coldmail needs Node.js. Opening the download page...
  echo   Install the LTS version, then double-click start.bat again.
  echo.
  start https://nodejs.org
  pause
  exit /b 1
)

node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)"
if errorlevel 1 (
  echo.
  echo   Your Node.js is too old. Install the LTS version from https://nodejs.org
  echo.
  pause
  exit /b 1
)

if not exist node_modules (
  echo   Installing, only the first time. Takes a minute...
  call npm install --omit=dev --no-audit --no-fund
  if errorlevel 1 (
    echo   Install failed.
    pause
    exit /b 1
  )
)

call npm start --silent
pause
