@echo off
title Back up Halvor
rem Halvor must be running. The backup goes next to this file.
for /f %%d in ('powershell -NoProfile -Command "Get-Date -Format yyyy-MM-dd-HHmm"') do set STAMP=%%d
wsl.exe -d Halvor -u postgres --cd / -- env PG_MAJOR=17 /usr/local/bin/halvor backup > "%~dp0halvor-%STAMP%.dump"
if errorlevel 1 (echo The backup did not work. Start Halvor first, then try again.) else (echo Saved halvor-%STAMP%.dump)
echo On another computer, codes from a phone app do not work after a restore. Keep your recovery codes to sign in there.
pause
