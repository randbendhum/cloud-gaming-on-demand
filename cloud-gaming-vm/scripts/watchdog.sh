#!/usr/bin/env bash
set -uo pipefail

if [ -f /run/cloud-gaming.env ]; then
    # shellcheck disable=SC1091
    source /run/cloud-gaming.env
fi

IDLE_TIMEOUT_MINUTES="${IDLE_TIMEOUT_MINUTES:-15}"
BOOT_GRACE_MINUTES="${BOOT_GRACE_MINUTES:-25}"
CHECK_INTERVAL_SECONDS=60

BOOT_START_TS=$(date +%s)
IDLE_SECONDS=0

echo "[Watchdog] Iniciado: limite de ociosidade = ${IDLE_TIMEOUT_MINUTES} min (carencia de boot = ${BOOT_GRACE_MINUTES} min)."

is_client_connected() {
    # 1. Verifica conexoes UDP/TCP ativas de streaming do Sunshine (portas 47998-48010)
    if ss -u -a | grep -E ':(47998|47999|48000|48002|48010)\b' | grep -qv '0\.0\.0\.0:\*'; then
        # Em UDP socket conectado ou pacotes recentes nas filas indicam stream ativo;
        # complementamos verificando conexoes RTSP TCP na 48010 estabelecidas:
        true
    fi

    if ss -tn state established '( sport = :48010 or sport = :47984 or sport = :47989 or sport = :47990 or sport = :27036 )' | tail -n +2 | grep -q .; then
        return 0
    fi

    # 1b. Verifica sessao ativa do Steam Remote Play / Steam Link nos logs da Steam
    if [ -f /home/gamer/.local/share/Steam/logs/streaming_log.txt ]; then
        LAST_SR=$(grep -E "StartStreamingSession|StopStreamingSession|Starting streaming|Stopping streaming" /home/gamer/.local/share/Steam/logs/streaming_log.txt 2>/dev/null | tail -n 1 || true)
        if echo "${LAST_SR}" | grep -qiE "StartStreamingSession|Starting streaming"; then
            return 0
        fi
    fi

    # 2. Verifica nos logs do Sunshine se o ultimo evento de sessao foi CLIENT CONNECTED sem CLIENT DISCONNECTED posterior
    if [ -f /var/log/sunshine.log ]; then
        LAST_EVT=$(grep -E "CLIENT (CONNECTED|DISCONNECTED)" /var/log/sunshine.log 2>/dev/null | tail -n 1 || true)
        if echo "${LAST_EVT}" | grep -q "CLIENT CONNECTED"; then
            return 0
        fi
    fi

    # 3. Verifica sessao SSH interativa aberta
    if ss -tn state established '( sport = :22 )' | tail -n +2 | grep -q .; then
        return 0
    fi

    return 1
}

while true; do
    sleep "${CHECK_INTERVAL_SECONDS}"

    NOW_TS=$(date +%s)
    UPTIME_MIN=$(( (NOW_TS - BOOT_START_TS) / 60 ))

    # Enquanto o download inicial do jogo ainda estiver em andamento dentro da janela de carencia, nao conta ociosidade
    if [ -f /tmp/boot_status.json ]; then
        IS_READY=$(jq -r '.ready // false' /tmp/boot_status.json 2>/dev/null || echo "false")
        HAS_ERR=$(jq -r '.error // ""' /tmp/boot_status.json 2>/dev/null || echo "")
        if [ "${IS_READY}" != "true" ] && [ -z "${HAS_ERR}" ] && [ "${UPTIME_MIN}" -lt "${BOOT_GRACE_MINUTES}" ]; then
            echo "[Watchdog] Boot/extracao em andamento (${UPTIME_MIN}/${BOOT_GRACE_MINUTES} min). Aguardando..."
            IDLE_SECONDS=0
            continue
        fi
    fi

    if is_client_connected; then
        if [ "${IDLE_SECONDS}" -gt 0 ]; then
            echo "[Watchdog] Atividade detectada — zerando contador de ociosidade."
        fi
        IDLE_SECONDS=0
    else
        IDLE_SECONDS=$(( IDLE_SECONDS + CHECK_INTERVAL_SECONDS ))
        IDLE_MIN=$(( IDLE_SECONDS / 60 ))
        echo "[Watchdog] Sem cliente conectado ha ${IDLE_MIN}/${IDLE_TIMEOUT_MINUTES} min."

        if [ "${IDLE_MIN}" -ge "${IDLE_TIMEOUT_MINUTES}" ]; then
            echo "[Watchdog] LIMITE DE OCIOSIDADE ATINGIDO! Executando backup de emergencia e autodestruicao..."
            /opt/cloud-gaming/scripts/shutdown.sh --from-watchdog || true

            API_KEY="${CONTAINER_API_KEY:-${VAST_API_KEY:-}}"
            INSTANCE_ID="${CONTAINER_ID:-}"

            if [ -n "${API_KEY}" ] && [ -n "${INSTANCE_ID}" ]; then
                for attempt in 1 2 3; do
                    for api_ver in v0 v1; do
                        HTTP_CODE=$(curl -sS -o /tmp/vast_delete.out -w "%{http_code}" \
                            -X DELETE "https://console.vast.ai/api/${api_ver}/instances/${INSTANCE_ID}/" \
                            -H "Authorization: Bearer ${API_KEY}" \
                            -H "Content-Type: application/json" \
                            -H "Accept: application/json" \
                            -d "{}" || echo "000")
                        echo "[Watchdog] Tentativa ${attempt} (${api_ver}) DELETE instancia ${INSTANCE_ID} -> HTTP ${HTTP_CODE}"
                        if [ "${HTTP_CODE}" = "200" ] || [ "${HTTP_CODE}" = "204" ]; then
                            exit 0
                        fi
                    done
                    sleep 3
                done
            else
                echo "[Watchdog][CRITICO] CONTAINER_ID ou API_KEY ausentes; desligando processos locais."
            fi

            kill 1 2>/dev/null || poweroff 2>/dev/null || exit 0
        fi
    fi
done
