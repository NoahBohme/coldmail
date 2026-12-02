@echo off
rem Double-click this file to start Coldmail (Windows).
rem Coldmail needs Node.js 22.13 or newer. If this computer doesn't have it,
rem a private copy is downloaded into the ".node" folder next to this file.
cd /d "%~dp0"
title Coldmail
set "CHECK=const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)"

rem Use this computer's Node.js if it is new enough.
where node >nul 2>nul
if not errorlevel 1 (
  node -e "%CHECK%" >nul 2>nul
  if not errorlevel 1 goto install
)

rem Otherwise use (and if needed download) our own copy.
if exist ".node\node.exe" (
  ".node\node.exe" -e "%CHECK%" >nul 2>nul
  if not errorlevel 1 goto private
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\get-node.ps1"
if errorlevel 1 goto failed

:private
set "PATH=%~dp0.node;%PATH%"

:install
if not exist node_modules (
  echo   Setting up, only the first time. Takes a minute...
  call npm install --omit=dev --no-audit --no-fund
  if errorlevel 1 goto failed
)

call npm start --silent
pause
exit /b 0

:failed
echo.
echo   Setup failed. Check your internet connection and try again.
echo.
pause
exit /b 1
