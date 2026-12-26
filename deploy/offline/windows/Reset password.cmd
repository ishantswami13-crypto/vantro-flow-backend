@echo off
title Reset a Halvor password
echo Halvor must be open. Nothing shows while you type the new password.
set /p EMAIL=Your email: 
wsl.exe -d Halvor -u postgres --cd / -- env PG_MAJOR=17 /usr/local/bin/halvor reset-password --email "%EMAIL%"
pause
