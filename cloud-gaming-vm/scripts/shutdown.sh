#!/usr/bin/env bash
set -uo pipefail

FROM_WATCHDOG=0
if [ "${1:-}" = "--from-watchdog" ]; then
    FROM_WATCHDOG=1
fi

# Lock exclusivo para evitar corrida entre desconexao manual (SSH) e watchdog
exec 9>/tmp/shutdown.lock
if ! flock -n 9; then
    echo "[Shutdown] Rotina de encerramento ja esta em andamento; aguardando conclusao..."
    flock 9
    exit 0
fi

if [ -f /run/cloud-gaming.env ]; then
    # shellcheck disable=SC1091
    source /run/cloud-gaming.env
fi

RCLONE_CFG="${RCLONE_CFG:-/run/rclone.conf}"
[ -f "${RCLONE_CFG}" ] || RCLONE_CFG="/dev/shm/rclone.conf"
RCLONE_REMOTE="${RCLONE_REMOTE:-gdrive:cloud-gaming}"
STEAMAPPS_DIR="/home/gamer/.local/share/Steam/steamapps"

echo "[Shutdown] Encerrando sessao de forma limpa ($(date -u +%Y-%m-%dT%H:%M:%SZ))..."

# 1. Fechar jogo e Steam de forma limpa para liberar flush de saves no disco
if pgrep -u gamer -x "steam" >/dev/null 2>&1; then
    echo "[Shutdown] Solicitando encerramento limpo da Steam..."
    su - gamer -c "export DISPLAY=:0; steam -shutdown" >/dev/null 2>&1 || true

    for _ in $(seq 1 15); do
        if ! pgrep -u gamer -x "steam" >/dev/null 2>&1 && ! pgrep -u gamer -f "wineserver" >/dev/null 2>&1; then
            break
        fi
        sleep 1
    done
fi

# Garantir encerramento de processos remanescentes do Wine/jogo
pkill -TERM -u gamer -f "reaper|wine|proton" 2>/dev/null || true
sleep 2
pkill -TERM -u gamer -x "steam" 2>/dev/null || true
sync

# 2. Compactar e enviar saves + shadercache (somente quando ha GAME_APPID em sessao real)
BACKUP_OK=1
if [ -f "${RCLONE_CFG}" ] && [ -n "${GAME_APPID:-}" ] && [ "${SETUP_MODE:-0}" != "1" ]; then
    SAVE_PATHS=()
    [ -d "${STEAMAPPS_DIR}/compatdata/${GAME_APPID}" ] && SAVE_PATHS+=("compatdata/${GAME_APPID}")
    [ -d "${STEAMAPPS_DIR}/shadercache/${GAME_APPID}" ] && SAVE_PATHS+=("shadercache/${GAME_APPID}")

    if [ "${#SAVE_PATHS[@]}" -gt 0 ]; then
        TMP_REMOTE="${RCLONE_REMOTE}/saves/saves_${GAME_APPID}.tar.zst.tmp"
        FINAL_REMOTE="${RCLONE_REMOTE}/saves/saves_${GAME_APPID}.tar.zst"
        echo "[Shutdown] Compactando e enviando ${SAVE_PATHS[*]} para ${FINAL_REMOTE} ..."

        if tar -C "${STEAMAPPS_DIR}" -cf - "${SAVE_PATHS[@]}" \
            | zstd -1 -T0 \
            | rclone rcat --config "${RCLONE_CFG}" --drive-chunk-size 64M "${TMP_REMOTE}"; then
            rclone moveto --config "${RCLONE_CFG}" "${TMP_REMOTE}" "${FINAL_REMOTE}" || BACKUP_OK=0
            echo "[Shutdown] Backup de saves concluido com sucesso!"
        else
            echo "[Erro] Falha ao enviar pacote de saves para o Google Drive!"
            BACKUP_OK=0
        fi
    else
        echo "[Shutdown] Nenhuma pasta compatdata/shadercache gerada para AppID ${GAME_APPID}."
    fi
fi

# 3. Atualizar tokens de autenticacao renovados da Steam (mantem Zero-Login sempre valido)
if [ -f "${RCLONE_CFG}" ] && [ -d "/home/gamer/.local/share/Steam/config" ]; then
    AUTH_PATHS=()
    [ -d "/home/gamer/.local/share/Steam/config" ] && AUTH_PATHS+=(".local/share/Steam/config")
    [ -d "/home/gamer/.local/share/Steam/userdata" ] && AUTH_PATHS+=(".local/share/Steam/userdata")
    [ -f "/home/gamer/.steam/registry.vdf" ] && AUTH_PATHS+=(".steam/registry.vdf")

    if [ "${#AUTH_PATHS[@]}" -gt 0 ]; then
        echo "[Shutdown] Sincronizando tokens atualizados da Steam..."
        if tar -C /home/gamer -cf - "${AUTH_PATHS[@]}" \
            | zstd -3 -T0 \
            | rclone rcat --config "${RCLONE_CFG}" "${RCLONE_REMOTE}/state/steam_auth.tar.zst.tmp"; then
            rclone moveto --config "${RCLONE_CFG}" \
                "${RCLONE_REMOTE}/state/steam_auth.tar.zst.tmp" \
                "${RCLONE_REMOTE}/state/steam_auth.tar.zst" || true
        fi
    fi
fi

# 4. Remover no efemero do Tailscale (evita sufixos cloud-rig-1 na proxima partida)
if [ "${FROM_WATCHDOG}" = "1" ]; then
    tailscale --socket=/var/run/tailscale/tailscaled.sock logout 2>/dev/null || true
else
    # Quando chamado via SSH pelo Electron, aguarda 1.5s em background para devolver exit code antes de derrubar o tunel
    nohup bash -c "sleep 1.5 && tailscale --socket=/var/run/tailscale/tailscaled.sock logout" >/dev/null 2>&1 &
fi

if [ "${BACKUP_OK}" -eq 0 ]; then
    exit 2
fi

echo "[Shutdown] Finalizado com sucesso."
exit 0
