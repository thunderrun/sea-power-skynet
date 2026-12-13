@echo off
setlocal
set "PWSH=pwsh.exe"
if exist "%ProgramFiles%\PowerShell\7\pwsh.exe" set "PWSH=%ProgramFiles%\PowerShell\7\pwsh.exe"
"%PWSH%" -NoProfile -NonInteractive -Command "if ($PSVersionTable.PSVersion -lt [version]'7.4') { exit 1 }" >nul 2>&1
if errorlevel 1 (
    echo Install PowerShell 7.4 or newer, then run Setup-Headless.bat again.
    echo https://aka.ms/powershell-release
    if "%~1"=="" pause
    exit /b 1
)
"%PWSH%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0launcher\Install-Headless.ps1" %*
set "RESULT=%ERRORLEVEL%"
if "%~1"=="" pause
exit /b %RESULT%
