@echo off
setlocal
REM ---- Launch the plugin dev server in a browser ----
REM Serves the plugin like the Pinboard host: static files + service.js
REM mounted at /w/<name>/api/*, with a window.widgetAPI shim injected.
REM
REM Multiple plugins? Pass a folder name, e.g.:  serve-plugin.cmd trading-sessions

cd /d "%~dp0\.."

node scripts/serve-plugin.js %*
if errorlevel 1 (
  echo.
  echo Dev server failed. See messages above.
  pause
  exit /b 1
)
