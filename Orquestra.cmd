@echo off
rem Abre o Orquestra a partir da pasta do projeto (sem instalar).
cd /d "%~dp0"
rem Node instalado fora do PATH (opcional)
if exist "D:\Tools\nodejs\node.exe" set "PATH=D:\Tools\nodejs;%PATH%"
if not exist "out\main\index.js" call npm run build
start "" "node_modules\electron\dist\electron.exe" .
