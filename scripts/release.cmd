@echo off
setlocal
REM ---- Cut a GitHub release: build zip + tag + gh release create ----
REM Version + tag come from plugins/<name>/widget.json. Body from
REM RELEASE_NOTES.md. Pass --dry-run first to preview.
REM
REM Multiple plugins? Pass a folder name, e.g.:  release.cmd trading-sessions
REM
REM This wrapper also bootstraps the GitHub CLI:
REM   * if gh is missing (not on PATH and not at tools\gh\bin\gh.exe) it
REM     downloads a portable copy into tools\gh\bin\ (that dir is gitignored)
REM   * if gh is not authenticated it launches the browser login flow

cd /d "%~dp0\.."

set "GH_VERSION=2.93.0"
set "GH_LOCAL=tools\gh\bin\gh.exe"
set "GHBIN="

REM ---- 1. Locate or download gh -------------------------------------
where gh >nul 2>&1
if %errorlevel%==0 (
  set "GHBIN=gh"
  goto :gh_ready
)

if exist "%GH_LOCAL%" (
  set "GHBIN=%GH_LOCAL%"
  goto :gh_ready
)

echo.
echo GitHub CLI not found - downloading portable gh %GH_VERSION% into tools\gh\bin ...
call :download_gh
if errorlevel 1 (
  echo.
  echo Failed to download gh. Install it manually from https://cli.github.com/
  pause
  exit /b 1
)
set "GHBIN=%GH_LOCAL%"

:gh_ready

REM ---- 2. Ensure authenticated -------------------------------------
"%GHBIN%" auth status >nul 2>&1
if errorlevel 1 (
  echo.
  echo gh is not authenticated - launching browser login ...
  "%GHBIN%" auth login --hostname github.com --git-protocol https --web
  if errorlevel 1 (
    echo.
    echo gh authentication failed.
    pause
    exit /b 1
  )
)

REM ---- 3. Release --------------------------------------------------
node scripts/release.js %*
if errorlevel 1 (
  echo.
  echo Release failed. See messages above.
  pause
  exit /b 1
)
pause
exit /b 0

REM ===================================================================
REM Download the Windows portable gh build into tools\gh\bin\gh.exe
:download_gh
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference='Stop';" ^
  "$v='%GH_VERSION%';" ^
  "$url='https://github.com/cli/cli/releases/download/v'+$v+'/gh_'+$v+'_windows_amd64.zip';" ^
  "$zip=Join-Path $env:TEMP 'gh_dl.zip';" ^
  "$ex=Join-Path $env:TEMP 'gh_dl';" ^
  "Write-Host ('  '+$url);" ^
  "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12;" ^
  "Invoke-WebRequest -Uri $url -OutFile $zip;" ^
  "if (Test-Path $ex) { Remove-Item -Recurse -Force $ex };" ^
  "Expand-Archive -Path $zip -DestinationPath $ex -Force;" ^
  "$exe=Get-ChildItem -Path $ex -Recurse -Filter gh.exe | Select-Object -First 1;" ^
  "if (-not $exe) { throw 'gh.exe not found in archive' };" ^
  "New-Item -ItemType Directory -Force -Path 'tools\gh\bin' | Out-Null;" ^
  "Copy-Item $exe.FullName 'tools\gh\bin\gh.exe' -Force;" ^
  "Remove-Item -Recurse -Force $ex,$zip"
exit /b %errorlevel%
