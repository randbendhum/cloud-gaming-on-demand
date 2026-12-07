#!/usr/bin/env bash
set -euo pipefail

if [ -f /run/cloud-gaming.env ]; then
    # shellcheck disable=SC1091
    source /run/cloud-gaming.env
fi

RCLONE_CFG="${RCLONE_CFG:-/run/rclone.conf}"
[ -f "${RCLONE_CFG}" ] || RCLONE_CFG="/dev/shm/rclone.conf"
RCLONE_REMOTE="${RCLONE_REMOTE:-gdrive:cloud-gaming}"
SUNSHINE_DIR="/home/gamer/.config/sunshine"
SUNSHINE_STATE="${SUNSHINE_DIR}/sunshine_state.json"

if [ ! -f "${RCLONE_CFG}" ]; then
    echo "[Erro] Configuracao do rclone nao encontrada em ${RCLONE_CFG}."
    exit 1
fi

# 1. Salvar sunshine_state.json + certificados TLS do servidor (credentials/cacert.pem + cakey.pem)
if [ ! -f "${SUNSHINE_STATE}" ]; then
    echo "[Erro] ${SUNSHINE_STATE} ainda nao foi gerado. Clique em '1. Parear Moonlight' primeiro."
    exit 2
fi

echo "[SaveState] Compactando e enviando identidade completa do Sunshine (sunshine_auth.tar.zst) ..."
tar -C "${SUNSHINE_DIR}" \
    --exclude="sunshine.conf" \
    --exclude="apps.json" \
    --exclude="sunshine.log*" \
    -cf - . \
    | zstd -3 -T0 \
    | rclone rcat --config "${RCLONE_CFG}" "${RCLONE_REMOTE}/state/sunshine_auth.tar.zst.tmp"
rclone moveto --config "${RCLONE_CFG}" \
    "${RCLONE_REMOTE}/state/sunshine_auth.tar.zst.tmp" \
    "${RCLONE_REMOTE}/state/sunshine_auth.tar.zst"

rclone copyto --config "${RCLONE_CFG}" \
    "${SUNSHINE_STATE}" \
    "${RCLONE_REMOTE}/state/sunshine_state.json"

# 2. Fechar Steam de forma limpa para consolidar loginusers.vdf / tokens de sessao em disco
if pgrep -u gamer -x "steam" >/dev/null 2>&1; then
    echo "[SaveState] Encerrando Steam de forma limpa para gravar credenciais..."
    sudo -u gamer env DISPLAY=:0 steam -shutdown >/dev/null 2>&1 || true
    for _ in $(seq 1 15); do
        pgrep -u gamer -x "steam" >/dev/null 2>&1 || break
        sleep 1
    done
fi
pkill -TERM -u gamer -f "steamwebhelper|steam" 2>/dev/null || true
sleep 1

# 3. Configurar GE-Proton como camada padrao para jogos Windows no config.vdf se existir
GE_NAME=$(ls -1 /home/gamer/.steam/root/compatibilitytools.d/ 2>/dev/null | grep -i "^GE-Proton" | head -n 1 || true)
echo "[SaveState] Camada Proton detectada: ${GE_NAME:-padrao}"

# Salvar machine-id fixo dentro de config/ para manter o mesmo Host ClientID no Steam Link (--autoconnect)
if [ -s /etc/machine-id ] && [ -d "/home/gamer/.local/share/Steam/config" ]; then
    cp -f /etc/machine-id /home/gamer/.local/share/Steam/config/cloudrig_machine_id
    chown gamer:gamer /home/gamer/.local/share/Steam/config/cloudrig_machine_id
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

    # Salva tambem os binarios ja atualizados da Steam (exclui steamapps/logs/caches) para pular download de 500MB nos proximos boots!
    if ls /home/gamer/.local/share/Steam/package/*.installed >/dev/null 2>&1; then
        echo "[SaveState] Salvando cache do cliente Steam atualizado para boots instantaneos..."
        tar -C /home/gamer \
            --exclude=".local/share/Steam/steamapps" \
            --exclude=".local/share/Steam/logs" \
            --exclude=".local/share/Steam/dumps" \
            --exclude=".local/share/Steam/depotcache" \
            --exclude=".local/share/Steam/appcache/httpcache" \
            --exclude=".local/share/Steam/config/htmlcache" \
            -cf - ".local/share/Steam" \
            | zstd -1 -T0 \
            | rclone rcat --config "${RCLONE_CFG}" --drive-chunk-size 128M "${RCLONE_REMOTE}/state/steam_client_ready.tar.zst.tmp" \
            && rclone moveto --config "${RCLONE_CFG}" \
                "${RCLONE_REMOTE}/state/steam_client_ready.tar.zst.tmp" \
                "${RCLONE_REMOTE}/state/steam_client_ready.tar.zst" || true
    fi
else
    echo "[Aviso] loginusers.vdf nao encontrado; apenas o Zero-PIN do Sunshine foi salvo."
fi

echo "{\"ok\":true,\"sunshine_saved\":true,\"steam_saved\":${STEAM_SAVED}}"
