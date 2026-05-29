@echo off
setlocal
REM ---- Build plugin .zip archives only (no app build) ----
REM Output: ..\dist\plugins\*.zip — ready to install via the
REM control-panel Plugins panel, or copy to build-resources/preinstalled-plugins/
REM to bake into the next bundled app build.

cd /d "%~dp0\.."

if not exist node_modules (
  echo Installing dependencies first...
  call npm install
  if errorlevel 1 goto :fail
)

call npm run build:plugins
if errorlevel 1 goto :fail

echo.
echo === Done ===
dir /b dist\plugins\*.zip
pause
exit /b 0

:fail
echo.
echo Build failed. See messages above.
pause
exit /b 1
