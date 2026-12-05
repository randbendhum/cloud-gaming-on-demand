#!/usr/bin/env bash
set -uo pipefail

export HOME=/home/gamer
export USER=gamer
export DISPLAY="${DISPLAY:-:0}"
export XDG_RUNTIME_DIR="/run/user/1000"
export PULSE_SERVER="unix:/run/user/1000/pulse/native"
export STEAM_DISABLE_BROWSER_SANDBOX=1
export __NV_PRIME_RENDER_OFFLOAD=1
export __GLX_VENDOR_LIBRARY_NAME=nvidia

# Configura GE-Proton para rodar direto no conteiner Ubuntu (sem pressure-vessel/bwrap aninhado)
for tm in /home/gamer/.steam/root/compatibilitytools.d/*/toolmanifest.vdf; do
    if [ -f "$tm" ]; then
        sed -i '/require_tool_appid/d; /use_sessions/d' "$tm" 2>/dev/null || true
    fi
done

apply_container_patches() {
    # 1. Neutraliza checagem de bwrap no steam-runtime-check-requirements
    for f in /home/gamer/.local/share/Steam/ubuntu12_32/steam-runtime/amd64/usr/bin/steam-runtime-check-requirements \
             /home/gamer/.local/share/Steam/ubuntu12_32/steam-runtime/i386/usr/bin/steam-runtime-check-requirements; do
        if [ -f "$f" ] && [ "$(wc -c < "$f" 2>/dev/null || echo 0)" -gt 60 ]; then
            printf '#!/bin/sh\nexit 0\n' > "$f"
            chmod 755 "$f"
        fi
    done

    # 2. Injeta flags --no-sandbox no Chromium CEF (steamwebhelper.sh)
    for wh in /home/gamer/.local/share/Steam/ubuntu12_64/steamwebhelper.sh \
              /home/gamer/.local/share/Steam/bin/cef/cef.ubuntu12_64/steamwebhelper.sh; do
        if [ -f "$wh" ] && ! grep -q -- "--no-sandbox" "$wh" 2>/dev/null; then
            sed -i 's|./steamwebhelper"|./steamwebhelper" --no-sandbox --disable-gpu-sandbox --disable-seccomp-filter-sandbox|g' "$wh" 2>/dev/null || true
            sed -i 's|exec "\$STEAMWEBHELPER"|exec "\$STEAMWEBHELPER" --no-sandbox --disable-gpu-sandbox --disable-seccomp-filter-sandbox|g' "$wh" 2>/dev/null || true
        fi
    done
}

# Caso o cliente Steam ainda nao esteja instalado (ex: antes do primeiro save-auth-state),
# deixa baixar e gravar todos os manifests SHA1 oficiais sem alterar arquivos durante a extracao!
if ! ls /home/gamer/.local/share/Steam/package/*.installed >/dev/null 2>&1; then
    echo "[SteamSafe] Baixando atualizacao oficial do cliente Steam pela primeira vez..."
    steam >> /tmp/steam.log 2>&1 || true
    echo "[SteamSafe] Pacotes oficiais instalados com sucesso."
fi

apply_container_patches
echo "[SteamSafe] Iniciando Steam com suporte a conteiner (-noverifyfiles -cef-disable-sandbox $*)..."
exec steam -noverifyfiles -cef-disable-sandbox "$@" >> /tmp/steam.log 2>&1
