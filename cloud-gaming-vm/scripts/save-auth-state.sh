#!/usr/bin/env bash
set -euo pipefail

if [ -f /run/cloud-gaming.env ]; then
    # shellcheck disable=SC1091
    source /run/cloud-gaming.env
fi

RCLONE_CFG="${RCLONE_CFG:-/dev/shm/rclone.conf}"
RCLONE_REMOTE="${RCLONE_REMOTE:-gdrive:cloud-gaming}"
SUNSHINE_STATE="/home/gamer/.config/sunshine/sunshine_state.json"

if [ ! -f "${RCLONE_CFG}" ]; then
    echo "[Erro] Configuracao do rclone nao encontrada em ${RCLONE_CFG}."
    exit 1
fi

# 1. Salvar sunshine_state.json (certificados Zero-PIN do Moonlight)
if [ ! -f "${SUNSHINE_STATE}" ]; then
    echo "[Erro] ${SUNSHINE_STATE} ainda nao foi gerado. Realize o pareamento no Moonlight primeiro."
    exit 2
fi

echo "[SaveState] Enviando sunshine_state.json para ${RCLONE_REMOTE}/state/sunshine_state.json ..."
rclone copyto --config "${RCLONE_CFG}" \
    "${SUNSHINE_STATE}" \
    "${RCLONE_REMOTE}/state/sunshine_state.json"

# 2. Fechar Steam de forma limpa para gravar loginusers.vdf / tokens de sessao em disco
if pgrep -u gamer -x "steam" >/dev/null 2>&1; then
    echo "[SaveState] Encerrando Steam para consolidar credenciais de sessao..."
    su - gamer -c "export DISPLAY=:0; steam -shutdown" >/dev/null 2>&1 || true
    for _ in $(seq 1 12); do
        pgrep -u gamer -x "steam" >/dev/null 2>&1 || break
        sleep 1
    done
fi

AUTH_PATHS=()
[ -d "/home/gamer/.local/share/Steam/config" ] && AUTH_PATHS+=(".local/share/Steam/config")
[ -d "/home/gamer/.local/share/Steam/userdata" ] && AUTH_PATHS+=(".local/share/Steam/userdata")
[ -f "/home/gamer/.steam/registry.vdf" ] && AUTH_PATHS+=(".steam/registry.vdf")

STEAM_SAVED="false"
if [ "${#AUTH_PATHS[@]}" -gt 0 ] && [ -f "/home/gamer/.local/share/Steam/config/loginusers.vdf" ]; then
    echo "[SaveState] Compactando e enviando sessao da Steam (Zero-Login)..."
    tar -C /home/gamer -cf - "${AUTH_PATHS[@]}" \
        | zstd -3 -T0 \
        | rclone rcat --config "${RCLONE_CFG}" "${RCLONE_REMOTE}/state/steam_auth.tar.zst.tmp"
    rclone moveto --config "${RCLONE_CFG}" \
        "${RCLONE_REMOTE}/state/steam_auth.tar.zst.tmp" \
        "${RCLONE_REMOTE}/state/steam_auth.tar.zst"
    STEAM_SAVED="true"
else
    echo "[Aviso] loginusers.vdf nao encontrado; apenas o Zero-PIN do Sunshine foi salvo."
fi

echo "{\"ok\":true,\"sunshine_saved\":true,\"steam_saved\":${STEAM_SAVED}}"
