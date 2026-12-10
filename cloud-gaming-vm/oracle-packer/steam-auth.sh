#!/usr/bin/env bash
# Autorizacao unica do steamcmd no servidor de empacotamento (Oracle). Rodar com TTY: ssh -t ... steam-auth.sh <usuario_steam>
set -uo pipefail

STEAM_USER="${1:-}"
BASE_DIR="/var/lib/cloudrig-packer"
MARKER="${BASE_DIR}/steam_authorized"

mkdir -p "${BASE_DIR}"

if ! [[ "${STEAM_USER}" =~ ^[A-Za-z0-9_.-]+$ ]]; then
    echo "Usuario Steam invalido: '${STEAM_USER}'"
    read -r -p "Pressione ENTER para fechar..." _ || true
    exit 1
fi

# Remove restos de uma sessao do cliente Steam grafico (nao usada pelo steamcmd) apenas na 1a autorizacao
if [ ! -f "${MARKER}" ]; then
    rm -rf "${HOME}/.local/share/Steam/userdata" "${HOME}/.steam/registry.vdf" 2>/dev/null || true
fi

echo "=============================================================="
echo " Autorizando a conta Steam '${STEAM_USER}' neste servidor"
echo " 1) Digite a SENHA da Steam quando o steamcmd pedir"
echo " 2) Digite o codigo do Steam Guard (app do celular) se pedido"
echo " 3) Quando aparecer 'Waiting for user info...OK', digite: quit"
echo "=============================================================="

/usr/games/steamcmd +login "${STEAM_USER}"

echo
echo "Validando login em cache (sem senha)..."
OUT=$(timeout 90 /usr/games/steamcmd +login "${STEAM_USER}" +quit </dev/null 2>&1 || true)

if echo "${OUT}" | grep -qE "to Steam Public\.\.\.OK|Logging in using cached credentials|Logged in OK"; then
    echo "${STEAM_USER}" > "${MARKER}"
    echo "SUCESSO! Conta '${STEAM_USER}' autorizada. Pode fechar esta janela."
    rc=0
else
    rm -f "${MARKER}"
    echo "FALHA: login em cache nao funcionou. Detalhes:"
    echo "${OUT}" | tail -n 8
    rc=1
fi

read -r -p "Pressione ENTER para fechar..." _ || true
exit "${rc}"
