@echo off
title Restore Halvor
rem Drop a backup file on this one, or start it and type the name of the file.
set "FILE=%~1"
echo This puts a backup back. Everything in Halvor now is replaced by it.
echo A copy of what is there now is kept first.
echo.
echo 1. Open Halvor from the Desktop and leave it open.
if "%FILE%"=="" set /p "FILE=2. The backup file, such as halvor-2027-01-06-0930.dump: "
if not exist "%FILE%" if exist "%~dp0%FILE%" set "FILE=%~dp0%FILE%"
if not exist "%FILE%" (echo There is no such file. Nothing was changed. & pause & exit /b 1)
set "SURE="
set /p "SURE=Type RESTORE to go on: "
if /i not "%SURE%"=="RESTORE" (echo Nothing was changed. & pause & exit /b 1)
wsl.exe -d Halvor -u postgres --cd / -- env PG_MAJOR=17 /usr/local/bin/halvor restore < "%FILE%"
if errorlevel 1 (echo It did not work, and nothing was changed. Halvor must be open, and the file must be a Halvor backup.) else (echo Now close the Halvor window, wait a minute, and open it again. The backup is put back while it starts.)
pause
