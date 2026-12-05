#!/usr/bin/env bash
set -uo pipefail

if [ -f /run/cloud-gaming.env ]; then
    # shellcheck disable=SC1091
    source /run/cloud-gaming.env
fi

export DISPLAY="${DISPLAY:-:0}"
export XDG_RUNTIME_DIR="/run/user/1000"
export PULSE_SERVER="unix:/run/user/1000/pulse/native"
export __NV_PRIME_RENDER_OFFLOAD=1
export __GLX_VENDOR_LIBRARY_NAME=nvidia

# Se a Steam ja estiver aberta pelo onstart.sh, apenas dispara o jogo; caso contrario inicia via launch-steam-safe.sh
if pgrep -u gamer -x "steam" >/dev/null 2>&1; then
    if [ -n "${GAME_APPID:-}" ] && [ "${SETUP_MODE:-0}" != "1" ]; then
        nohup steam -noverifyfiles -cef-disable-sandbox "steam://rungameid/${GAME_APPID}" >/tmp/steam-launch.log 2>&1 &
    fi
else
    if [ "${SETUP_MODE:-0}" = "1" ]; then
        nohup /opt/cloud-gaming/scripts/launch-steam-safe.sh >/tmp/steam-wrapper.log 2>&1 &
    elif [ -n "${GAME_APPID:-}" ]; then
        if [ "${BIG_PICTURE:-0}" = "1" ]; then
            nohup /opt/cloud-gaming/scripts/launch-steam-safe.sh -tenfoot -applaunch "${GAME_APPID}" >/tmp/steam-wrapper.log 2>&1 &
        else
            nohup /opt/cloud-gaming/scripts/launch-steam-safe.sh -silent -applaunch "${GAME_APPID}" >/tmp/steam-wrapper.log 2>&1 &
        fi
    else
        nohup /opt/cloud-gaming/scripts/launch-steam-safe.sh -tenfoot >/tmp/steam-wrapper.log 2>&1 &
    fi
fi

exit 0
