@echo off
setlocal DisableDelayedExpansion
title StageTrellis
cd /d "%~dp0" || exit /b 1

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Node.js is not installed yet.
  echo  Opening the download page. Install the version marked LTS,
  echo  then double-click this file again.
  echo.
  start "" https://nodejs.org
  pause
  exit /b 1
)

where npm.cmd >nul 2>nul
if errorlevel 1 (
  echo  npm was not found. Reinstall the LTS version of Node.js with npm.
  pause
  exit /b 1
)

node build\check-runtime.js
if "%errorlevel%"=="0" goto launch
if not "%errorlevel%"=="2" goto setupFailed
echo  Installing missing or updated StageTrellis packages...
call npm.cmd install --omit=dev --no-audit --no-fund
if not "%errorlevel%"=="0" goto setupFailed
node build\check-runtime.js
if not "%errorlevel%"=="0" goto setupFailed

:launch
call npm.cmd start
if "%errorlevel%"=="0" exit /b 0
echo  StageTrellis stopped unexpectedly. The message above says why.
pause
exit /b 1

:setupFailed
echo  Setup did not finish. Check the message above and your internet connection.
echo  If this folder is in OneDrive, move it to a local folder before trying again.
pause
exit /b 1
