#!/usr/bin/env bash
set -euo pipefail

CLIENT_CERT_B64="${1:-}"
SUN_DIR="/home/gamer/.config/sunshine"
STATE_FILE="${SUN_DIR}/sunshine_state.json"
CACERT_FILE="${SUN_DIR}/credentials/cacert.pem"

if [ -f /run/cloud-gaming.env ]; then
    # shellcheck disable=SC1091
    source /run/cloud-gaming.env
fi

mkdir -p "${SUN_DIR}/credentials"

# Aguarda o Sunshine gerar cacert.pem e abrir a porta HTTPS 47984 na inicializacao (ate 25s)
for _ in $(seq 1 50); do
    if [ -s "${CACERT_FILE}" ] && ss -tln 2>/dev/null | grep -q ':47984\b'; then
        break
    fi
    sleep 0.5
done

if [ ! -s "${CACERT_FILE}" ]; then
    echo '{"ok":false,"error":"cacert.pem nao foi gerado pelo Sunshine"}'
    exit 1
fi

if [ ! -s "${STATE_FILE}" ]; then
    sudo -u gamer env HOME=/home/gamer sunshine --creds "${SUNSHINE_USER:-admin}" "${SUNSHINE_PASS:-cloudgaming123}" >/dev/null 2>&1 || true
fi

if [ ! -s "${STATE_FILE}" ]; then
    NEW_UUID=$(cat /proc/sys/kernel/random/uuid | tr 'a-z' 'A-Z')
    jq -n --arg uid "${NEW_UUID}" '{root:{uniqueid:$uid, named_devices:[]}}' > "${STATE_FILE}"
    chown gamer:gamer "${STATE_FILE}"
fi

CURRENT_UUID=$(jq -r '.root.uniqueid // empty' "${STATE_FILE}" 2>/dev/null || true)
if [ -z "${CURRENT_UUID}" ]; then
    CURRENT_UUID=$(cat /proc/sys/kernel/random/uuid | tr 'a-z' 'A-Z')
fi

NEED_RESTART=0

if [ -n "${CLIENT_CERT_B64}" ]; then
    CLIENT_CERT_PEM=$(printf '%s' "${CLIENT_CERT_B64}" | base64 -d)
    # Se o certificado do cliente ja estiver autorizado com uuid valido, nao precisa reiniciar o Sunshine!
    ALREADY_OK=$(jq --arg cert "${CLIENT_CERT_PEM}" '[.root.named_devices[]? | select(.cert == $cert and (.uuid // "") != "")] | length' "${STATE_FILE}" 2>/dev/null || echo "0")
    if [ "${ALREADY_OK}" -lt 1 ]; then
        NEED_RESTART=1
    fi
fi

if [ "${NEED_RESTART}" = "1" ]; then
    DEV_UUID=$(cat /proc/sys/kernel/random/uuid | tr 'a-z' 'A-Z')
    pkill -TERM -x sunshine 2>/dev/null || true
    for _ in $(seq 1 20); do
        pgrep -x sunshine >/dev/null 2>&1 || break
        sleep 0.25
    done

    jq \
        --arg uid "${CURRENT_UUID}" \
        --arg cert "${CLIENT_CERT_PEM}" \
        --arg dev_uid "${DEV_UUID}" \
        '.root.uniqueid = $uid
         | .root.named_devices = (
             ([.root.named_devices[]? | select(.cert != $cert and (.uuid // "") != "")])
             + [{name: "Windows11-Launcher", cert: $cert, uuid: $dev_uid, enabled: "true"}]
           )' \
        "${STATE_FILE}" > "${STATE_FILE}.tmp" && mv "${STATE_FILE}.tmp" "${STATE_FILE}"
    chown gamer:gamer "${STATE_FILE}"

    sudo -u gamer env \
        HOME=/home/gamer \
        USER=gamer \
        DISPLAY=:0 \
        XDG_RUNTIME_DIR=/run/user/1000 \
        PULSE_SERVER=unix:/run/user/1000/pulse/native \
        __NV_PRIME_RENDER_OFFLOAD=1 \
        __GLX_VENDOR_LIBRARY_NAME=nvidia \
        bash -c "nohup sunshine >/var/log/sunshine.log 2>&1 &"

    for _ in $(seq 1 50); do
        if ss -tln 2>/dev/null | grep -q ':47984\b' && curl -s --max-time 2 http://127.0.0.1:47989/serverinfo >/dev/null 2>&1; then
            break
        fi
        sleep 0.5
    done

    # Persiste imediatamente o novo certificado autorizado no Google Drive em background
    RCLONE_CFG_FILE="${RCLONE_CFG:-/run/rclone.conf}"
    [ -f "${RCLONE_CFG_FILE}" ] || RCLONE_CFG_FILE="/dev/shm/rclone.conf"
    if [ -f "${RCLONE_CFG_FILE}" ] && [ -n "${RCLONE_REMOTE:-}" ]; then
        (
            tar -C "${SUN_DIR}" --exclude="sunshine.conf" --exclude="apps.json" --exclude="sunshine.log*" -cf - . \
                | zstd -3 -T0 \
                | rclone rcat --config "${RCLONE_CFG_FILE}" "${RCLONE_REMOTE}/state/sunshine_auth.tar.zst.tmp" \
            && rclone moveto --config "${RCLONE_CFG_FILE}" "${RCLONE_REMOTE}/state/sunshine_auth.tar.zst.tmp" "${RCLONE_REMOTE}/state/sunshine_auth.tar.zst" \
            && rclone copyto --config "${RCLONE_CFG_FILE}" "${STATE_FILE}" "${RCLONE_REMOTE}/state/sunshine_state.json"
        ) >/dev/null 2>&1 || true
    fi
fi

SRV_CERT_PEM=$(cat "${CACERT_FILE}")
jq -nc \
    --arg uuid "${CURRENT_UUID}" \
    --arg srvcert "${SRV_CERT_PEM}" \
    '{ok: true, uuid: $uuid, srvcert: $srvcert}'
