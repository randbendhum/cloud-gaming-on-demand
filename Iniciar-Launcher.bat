@echo off
chcp 65001 >nul
cd /d "%~dp0cloud-gaming-launcher"

if not exist "node_modules\electron" (
    echo Instalando dependencias do Cloud Gaming Launcher pela primeira vez...
    call npm.cmd install
    if errorlevel 1 (
        echo Falha ao instalar dependencias.
        pause
        exit /b 1
    )
)

if not exist "node_modules\electron\dist\electron.exe" (
    echo Baixando binario do Electron...
    node "node_modules\electron\install.js"
)

set ELECTRON_RUN_AS_NODE=
start "" ".\node_modules\electron\dist\electron.exe" .
