#!/usr/bin/env bash
set -uo pipefail

export HOME=/home/gamer
export USER=gamer
export DISPLAY="${DISPLAY:-:0}"
export XDG_RUNTIME_DIR="/run/user/1000"
export PULSE_SERVER="unix:/run/user/1000/pulse/native"
export STEAM_DISABLE_BROWSER_SANDBOX=1
export TMPDIR="/tmp"
export __NV_PRIME_RENDER_OFFLOAD=1
export __GLX_VENDOR_LIBRARY_NAME=nvidia

STEAM_DIR=/home/gamer/.local/share/Steam
mkdir -p "$STEAM_DIR/logs" /tmp/steam-shm
chmod 1777 /tmp/steam-shm 2>/dev/null || true

# Sentinela oficial da Valve (steam.sh): roda o cliente principal fora do pressure-vessel (bwrap)
touch "$STEAM_DIR/.steam-disable-steamrt64-client"

# GE-Proton direto no conteiner (sem pressure-vessel/bwrap aninhado)
for tm in /home/gamer/.steam/root/compatibilitytools.d/*/toolmanifest.vdf; do
    [ -f "$tm" ] && sed -i '/require_tool_appid/d; /use_sessions/d' "$tm" 2>/dev/null || true
done

patch_check_requirements() {
    touch "$STEAM_DIR/.steam-disable-steamrt64-client" 2>/dev/null || true
    for f in "$STEAM_DIR"/ubuntu12_32/steam-runtime/amd64/usr/bin/steam-runtime-check-requirements \
             "$STEAM_DIR"/ubuntu12_32/steam-runtime/i386/usr/bin/steam-runtime-check-requirements; do
        if [ -f "$f" ] && [ "$(wc -c < "$f" 2>/dev/null || echo 0)" -gt 60 ]; then
            printf '#!/bin/sh\nexit 0\n' > "$f"
            chmod 755 "$f"
        fi
    done
}

# Substitui _v2-entry-point apos descompactacao do steamrt64 para rodar o steamwebhelper sem bwrap e sem estourar /dev/shm (64MB)
patch_v2_entrypoint() {
    for v2 in "$STEAM_DIR"/steamrt64/pv-runtime/*/_v2-entry-point; do
        [ -f "$v2" ] || continue
        grep -q "CLOUDRIG_DIRECT_SHIM_V2" "$v2" 2>/dev/null && continue
        [ -f "${v2}.orig" ] || cp -f "$v2" "${v2}.orig" 2>/dev/null || true
        cat > "$v2" << 'SHIM_EOF'
#!/usr/bin/env bash
# CLOUDRIG_DIRECT_SHIM_V2: executa steamwebhelper/jogos direto no conteiner (sem user namespaces e sem limite de 64MB do /dev/shm)
RT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -d "${RT_DIR}/files/usr/lib/x86_64-linux-gnu" ]; then
    export LD_LIBRARY_PATH="${LD_LIBRARY_PATH:+$LD_LIBRARY_PATH:}/usr/lib/x86_64-linux-gnu:/lib/x86_64-linux-gnu:${RT_DIR}/files/usr/lib/x86_64-linux-gnu:${RT_DIR}/files/lib/x86_64-linux-gnu"
fi
echo "$(date '+%F %T') $*" >> /tmp/v2-entry-args.log
args=("$@")
for i in "${!args[@]}"; do
    if [ "${args[$i]}" = "--" ]; then
        cmd=("${args[@]:$((i + 1))}")
        if [[ "${cmd[0]:-}" == *"steamwebhelper"* ]]; then
            exec "${cmd[@]}" \
                --no-sandbox \
                --disable-gpu-sandbox \
                --disable-seccomp-filter-sandbox \
                --disable-dev-shm-usage
        fi
        exec "${cmd[@]}"
    fi
done
exec "$@"
SHIM_EOF
        chmod 755 "$v2"
        echo "[SteamSafe] _v2-entry-point atualizado (V2): $v2" >> /tmp/steam.log
    done
}

# Rotaciona console-linux.txt antigo para nao acionar gatilho prematuro durante nova atualizacao
if [ -f "$STEAM_DIR/logs/console-linux.txt" ]; then
    mv -f "$STEAM_DIR/logs/console-linux.txt" "$STEAM_DIR/logs/console-linux.prev.txt" 2>/dev/null || true
fi

# Se o cliente Steam ja veio pre-atualizado do cache no Google Drive, aplica o shim imediatamente
if ls "$STEAM_DIR"/package/*.installed >/dev/null 2>&1; then
    patch_v2_entrypoint
fi

(
    for _ in $(seq 1 4500); do
        patch_check_requirements
        if grep -q "Starting steamwebhelper" "$STEAM_DIR/logs/console-linux.txt" 2>/dev/null; then
            patch_v2_entrypoint
        fi
        sleep 0.2
    done
) &

patch_check_requirements
echo "[SteamSafe] Iniciando Steam (-cef-disable-sandbox $*)..." >> /tmp/steam.log
exec steam -cef-disable-sandbox "$@" >> /tmp/steam.log 2>&1
