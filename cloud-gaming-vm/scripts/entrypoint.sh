#!/usr/bin/env bash
set -euo pipefail

# Exporta variaveis do processo PID 1 para arquivo protegido acessivel via SSH e Watchdog
mkdir -p /run/sshd /var/run/sshd /run/user/1000
chown gamer:gamer /run/user/1000
chmod 0700 /run/user/1000

# Caso a instancia tenha sido criada com runtype="args" sem disparar onstart separado,
# executa automaticamente o onstart.sh uma unica vez.
if [ "${AUTO_RUN_ONSTART:-1}" = "1" ] && [ ! -f /tmp/onstart_triggered ]; then
    touch /tmp/onstart_triggered
    /opt/cloud-gaming/scripts/onstart.sh >> /var/log/cloud-gaming-boot.log 2>&1 &
fi

# Se argumentos extras foram passados, executa-os; caso contrario mantem o conteiner ativo
if [ "$#" -gt 0 ]; then
    exec "$@"
else
    tail -f /dev/null
fi
