@echo off
title Halvor
start "" /min powershell -NoProfile -WindowStyle Hidden -Command "for($i=0;$i -lt 600;$i++){try{Invoke-WebRequest -UseBasicParsing http://localhost:8080/login -TimeoutSec 5 | Out-Null; Start-Process http://localhost:8080/login; break}catch{Start-Sleep 2}}"
wsl.exe -d Halvor -u root --cd / -- /usr/local/bin/halvor-up
pause
