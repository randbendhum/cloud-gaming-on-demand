#!/usr/bin/env bash
set -uo pipefail

touch /tmp/onstart_triggered
exec > >(tee -a /var/log/cloud-gaming-boot.log) 2>&1

STATUS_FILE="/tmp/boot_status.json"
RUNTIME_ENV="/run/cloud-gaming.env"
RCLONE_CFG="/run/rclone.conf"

write_status() {
    local stage="$1"
    local percent="$2"
    local message="$3"
    local ready="${4:-false}"
    local err="${5:-}"
    jq -n \
        --arg stage "$stage" \
        --argjson percent "$percent" \
        --arg message "$message" \
        --argjson ready "$ready" \
        --arg error "$err" \
        --arg ts "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
        '{stage: $stage, percent: $percent, message: $message, ready: $ready, error: $error, updated_at: $ts}' \
        > "${STATUS_FILE}.tmp" && mv "${STATUS_FILE}.tmp" "${STATUS_FILE}"
    chmod 644 "${STATUS_FILE}"
}

fail_boot() {
    local msg="$1"
    echo "[ERRO FATAL] ${msg}"
    write_status "error" 0 "${msg}" false "${msg}"
    # Inicia watchdog mesmo em falha para evitar cobranca infinita caso esquecido
    nohup /opt/cloud-gaming/scripts/watchdog.sh >/var/log/cloud-gaming-watchdog.log 2>&1 &
    exit 1
}

# Importar variaveis validas do PID 1 caso onstart rode em shell isolado
if [ -r /proc/1/environ ]; then
    while IFS='=' read -r -d '' k v; do
        if [[ "$k" =~ ^[a-zA-Z_][a-zA-Z0-9_]*$ ]] && [ -z "${!k:-}" ]; then
            export "$k=$v"
        fi
    done < /proc/1/environ
fi

_VAST_LBL="${VAST_CONTAINERLABEL:-}"
RESOLVED_CONTAINER_ID="${CONTAINER_ID:-${_VAST_LBL#C.}}"

# Persistir variaveis necessarias para shutdown.sh (SSH) e watchdog.sh
{
    printf 'export GAME_APPID=%q\n' "${GAME_APPID:-}"
    printf 'export SETUP_MODE=%q\n' "${SETUP_MODE:-0}"
    printf 'export BIG_PICTURE=%q\n' "${BIG_PICTURE:-0}"
    printf 'export RCLONE_REMOTE=%q\n' "${RCLONE_REMOTE:-gdrive:cloud-gaming}"
    printf 'export RCLONE_CFG=%q\n' "${RCLONE_CFG}"
    printf 'export TAILSCALE_HOSTNAME=%q\n' "${TAILSCALE_HOSTNAME:-cloud-rig}"
    printf 'export STREAM_RES=%q\n' "${STREAM_RES:-1920x1080}"
    printf 'export STREAM_FPS=%q\n' "${STREAM_FPS:-60}"
    printf 'export STREAM_ENGINE=%q\n' "${STREAM_ENGINE:-steam_link}"
    printf 'export IDLE_TIMEOUT_MINUTES=%q\n' "${IDLE_TIMEOUT_MINUTES:-15}"
    printf 'export BOOT_GRACE_MINUTES=%q\n' "${BOOT_GRACE_MINUTES:-25}"
    printf 'export CONTAINER_ID=%q\n' "${RESOLVED_CONTAINER_ID}"
    printf 'export CONTAINER_API_KEY=%q\n' "${CONTAINER_API_KEY:-}"
    printf 'export VAST_API_KEY=%q\n' "${VAST_API_KEY:-}"
    printf 'export SUNSHINE_USER=%q\n' "${SUNSHINE_USER:-admin}"
    printf 'export SUNSHINE_PASS=%q\n' "${SUNSHINE_PASS:-cloudgaming123}"
} > "${RUNTIME_ENV}"
chmod 600 "${RUNTIME_ENV}"
# Permite leitura pelo script launch-session-app.sh somente das vars nao sensiveis se necessario,
# mantendo chaves protegidas apenas para root:
# shellcheck disable=SC1090
source "${RUNTIME_ENV}"

write_status "network" 10 "Configurando SSH e conectando rede privada Tailscale..." false

# 1. Configurar chaves SSH para o Launcher Windows
mkdir -p /root/.ssh /home/gamer/.ssh /run/sshd
chmod 700 /root/.ssh /home/gamer/.ssh
if [ -n "${LAUNCHER_SSH_PUBKEY:-}" ]; then
    echo "${LAUNCHER_SSH_PUBKEY}" >> /root/.ssh/authorized_keys
    echo "${LAUNCHER_SSH_PUBKEY}" >> /home/gamer/.ssh/authorized_keys
    sort -u /root/.ssh/authorized_keys -o /root/.ssh/authorized_keys
    sort -u /home/gamer/.ssh/authorized_keys -o /home/gamer/.ssh/authorized_keys
    chmod 600 /root/.ssh/authorized_keys /home/gamer/.ssh/authorized_keys
    chown -R gamer:gamer /home/gamer/.ssh
fi
/usr/sbin/sshd || service ssh start || true

# 2. Subir Tailscale (Kernel TUN se disponivel; fallback transparente para userspace-networking)
if [ -z "${TAILSCALE_AUTH_KEY:-}" ]; then
    fail_boot "TAILSCALE_AUTH_KEY ausente nas variaveis de ambiente."
fi

mkdir -p /var/lib/tailscale /var/run/tailscale
rm -f /var/run/tailscale/tailscaled.sock

# Testa se o conteiner realmente possui CAP_NET_ADMIN para criar interface TUN;
# em conteineres Docker padrao da Vast.ai (/dev/net/tun existe mas sem CAP_NET_ADMIN), usa userspace-networking!
if [ -c /dev/net/tun ] && ip tuntap add mode tun dev tsprobe0 2>/dev/null; then
    ip link del tsprobe0 2>/dev/null || true
    echo "[Tailscale] Kernel TUN + CAP_NET_ADMIN confirmados -> modo kernel WireGuard (porta UDP 41641)."
    nohup tailscaled --port=41641 --state=/var/lib/tailscale/tailscaled.state --socket=/var/run/tailscale/tailscaled.sock >/var/log/tailscaled.log 2>&1 &
else
    echo "[Tailscale] Sem CAP_NET_ADMIN para TUN -> usando --tun=userspace-networking --port=41641 (UDP P2P direto via porta mapeada Vast.ai)."
    nohup tailscaled --tun=userspace-networking --port=41641 --state=/var/lib/tailscale/tailscaled.state --socket=/var/run/tailscale/tailscaled.sock >/var/log/tailscaled.log 2>&1 &
fi

for _ in $(seq 1 25); do
    if [ -S /var/run/tailscale/tailscaled.sock ] && pgrep -x tailscaled >/dev/null 2>&1; then
        break
    fi
    sleep 0.5
done

# Fallback extra caso tailscaled tenha morrido por qualquer restricao de kernel
if ! pgrep -x tailscaled >/dev/null 2>&1; then
    echo "[Tailscale] Reiniciando tailscaled forcadamente em --tun=userspace-networking..."
    rm -f /var/run/tailscale/tailscaled.sock
    nohup tailscaled --tun=userspace-networking --port=41641 --state=/var/lib/tailscale/tailscaled.state --socket=/var/run/tailscale/tailscaled.sock >/var/log/tailscaled.log 2>&1 &
    sleep 3
fi

if ! tailscale --socket=/var/run/tailscale/tailscaled.sock up \
    --authkey="${TAILSCALE_AUTH_KEY}" \
    --hostname="${TAILSCALE_HOSTNAME}" \
    --accept-routes=false \
    --reset; then
    fail_boot "Falha ao autenticar no Tailscale. Verifique se a Auth Key eh valida/reutilizavel."
fi

TS_IP=$(tailscale --socket=/var/run/tailscale/tailscaled.sock ip -4 | head -n 1 || true)
echo "[Tailscale] Conectado com sucesso! Host=${TAILSCALE_HOSTNAME} IP=${TS_IP}"

# 3. Configurar rclone em RAM (/run tmpfs) mantendo /dev/shm 100% livre para Chromium/Jogos
write_status "auth" 25 "Restaurando certificados Zero-PIN do Sunshine e sessao da Steam..." false

if [ -z "${RCLONE_CONFIG_B64:-}" ]; then
    fail_boot "RCLONE_CONFIG_B64 ausente nas variaveis de ambiente."
fi

rm -f /dev/shm/rclone.conf 2>/dev/null || true
echo "${RCLONE_CONFIG_B64}" | base64 -d > "${RCLONE_CFG}"
chmod 600 "${RCLONE_CFG}"

# Sincronizar eventuais scripts/configs atualizados do Google Drive (permite hotfix sem rebuild Docker)
if rclone lsf --config "${RCLONE_CFG}" "${RCLONE_REMOTE}/scripts/" >/dev/null 2>&1; then
    rclone copy --config "${RCLONE_CFG}" "${RCLONE_REMOTE}/scripts/" /opt/cloud-gaming/scripts-override/ || true
    if [ -d /opt/cloud-gaming/scripts-override ]; then
        cp -f /opt/cloud-gaming/scripts-override/*.sh /opt/cloud-gaming/scripts/ 2>/dev/null || true
        chmod +x /opt/cloud-gaming/scripts/*.sh
    fi
fi

# Restaurar identidade completa do Sunshine (sunshine_state.json + credentials TLS) e sessao Steam
mkdir -p /home/gamer/.config/sunshine
STATE_LIST=$(rclone lsf --config "${RCLONE_CFG}" "${RCLONE_REMOTE}/state/" 2>/dev/null || true)

if echo "${STATE_LIST}" | grep -qx "sunshine_auth.tar.zst"; then
    rclone cat --config "${RCLONE_CFG}" "${RCLONE_REMOTE}/state/sunshine_auth.tar.zst" \
        | tar --zstd -xf - -C /home/gamer/.config/sunshine/ && \
        echo "[Auth] Certificados TLS + sunshine_state.json restaurados com sucesso (Zero-PIN sem Error 401)."
else
    echo "[Auth] Nenhum pacote completo sunshine_auth.tar.zst na nuvem (pareamento inicial necessario)."
fi

if echo "${STATE_LIST}" | grep -qx "steam_client_ready.tar.zst"; then
    echo "[Auth] Restaurando cliente Steam pre-atualizado do Google Drive..."
    rclone cat --config "${RCLONE_CFG}" --drive-chunk-size 128M "${RCLONE_REMOTE}/state/steam_client_ready.tar.zst" \
        | tar --zstd -xf - -C /home/gamer/ || echo "[Aviso] Falha parcial ao extrair steam_client_ready.tar.zst"
fi

if echo "${STATE_LIST}" | grep -qx "steam_auth.tar.zst"; then
    echo "[Auth] Restaurando sessao de login da Steam..."
    rclone cat --config "${RCLONE_CFG}" "${RCLONE_REMOTE}/state/steam_auth.tar.zst" \
        | tar --zstd -xf - -C /home/gamer/ || echo "[Aviso] Falha parcial ao extrair steam_auth.tar.zst"
fi

# Preservar machine-id fixo entre VMs efemeras para que o Steam Link (--autoconnect) reconheca sempre o mesmo Host ClientID!
mkdir -p /home/gamer/.local/share/Steam/config /var/lib/dbus
if [ -s /home/gamer/.local/share/Steam/config/cloudrig_machine_id ]; then
    cp -f /home/gamer/.local/share/Steam/config/cloudrig_machine_id /etc/machine-id
    cp -f /home/gamer/.local/share/Steam/config/cloudrig_machine_id /var/lib/dbus/machine-id
    chmod 444 /etc/machine-id /var/lib/dbus/machine-id 2>/dev/null || true
    echo "[Auth] machine-id persistente restaurado (ClientID fixo para Steam Remote Play / Steam Link)."
else
    dbus-uuidgen --ensure=/etc/machine-id 2>/dev/null || true
    [ -s /etc/machine-id ] && cp -f /etc/machine-id /home/gamer/.local/share/Steam/config/cloudrig_machine_id || true
    [ -s /etc/machine-id ] && cp -f /etc/machine-id /var/lib/dbus/machine-id || true
fi

# Garantir Remote Play e Hardware Encoding NVIDIA (NVENC) habilitados nos perfis da Steam
for lcfg in /home/gamer/.local/share/Steam/userdata/*/config/localconfig.vdf; do
    [ -f "$lcfg" ] || continue
    sed -i 's/"EnableStreaming"\s*"0"/"EnableStreaming"\t\t"1"/g' "$lcfg" 2>/dev/null || true
    sed -i 's/"EnableHardwareEncodingNVIDIA"\s*"0"/"EnableHardwareEncodingNVIDIA"\t\t"1"/g' "$lcfg" 2>/dev/null || true
done

chown -R gamer:gamer /home/gamer/.config /home/gamer/.local /home/gamer/.steam

# 4. Iniciar Xorg Headless, Openbox, PulseAudio e Permissoes de Input
write_status "display" 40 "Iniciando servidor grafico Xorg (NVENC/Vulkan), audio virtual e Sunshine..." false

mkdir -p /var/run/dbus /run/user/1000
chown gamer:gamer /run/user/1000
chmod 0700 /run/user/1000
dbus-daemon --system --fork 2>/dev/null || true

# Permissoes de /dev/uinput (caso disponivel via KVM VM ou host permissivo) e GPUs /dev/dri
modprobe uinput 2>/dev/null || true
if [ -e /dev/uinput ]; then
    chmod 0666 /dev/uinput || true
    echo "[Input] /dev/uinput ativo — suporte completo a Gamepad XInput e Teclado/Mouse."
else
    echo "[Input] /dev/uinput indisponivel no conteiner — usando extensao X11 XTEST para Teclado/Mouse."
fi
chmod -R a+rw /dev/dri/* 2>/dev/null || true
chmod a+rw /dev/nvidia* 2>/dev/null || true

rm -f /tmp/.X0-lock /tmp/.X11-unix/X0

# Garante AutoAddGPU=false no xorg-dummy.conf mesmo em imagens antigas em cache
# (impede o Xorg de tentar abrir /dev/tty0 via udev em hosts com monitor/desktop ativo!)
if ! grep -q '"AutoAddGPU"' /etc/X11/xorg-dummy.conf 2>/dev/null; then
    sed -i '/Option "AutoAddDevices" "false"/a \    Option "AutoAddGPU" "false"' /etc/X11/xorg-dummy.conf 2>/dev/null || true
fi

nohup env __EGL_VENDOR_LIBRARY_FILENAMES=/usr/share/glvnd/egl_vendor.d/50_mesa.json \
    Xorg :0 -config /etc/X11/xorg-dummy.conf -noreset -nolisten tcp -logfile /var/log/Xorg.0.log >/dev/null 2>&1 &

for _ in $(seq 1 30); do
    if DISPLAY=:0 xdpyinfo >/dev/null 2>&1; then
        break
    fi
    sleep 0.5
done

if ! DISPLAY=:0 xdpyinfo >/dev/null 2>&1; then
    XORG_ERR=$(grep -E "\(EE\)|Fatal" /var/log/Xorg.0.log 2>/dev/null | head -n 8 | tr '\n' ' ' || true)
    fail_boot "Xorg nao iniciou em :0. Detalhes: ${XORG_ERR:-sem log}"
fi

DISPLAY=:0 xhost +SI:localuser:gamer >/dev/null 2>&1 || true

# Ajustar resolucao solicitada se diferente de 1920x1080
if [ "${STREAM_RES}" = "2560x1440" ]; then
    DISPLAY=:0 xrandr -s 2560x1440 >/dev/null 2>&1 || true
elif [ "${STREAM_RES}" = "1280x720" ]; then
    DISPLAY=:0 xrandr -s 1280x720 >/dev/null 2>&1 || true
fi

# Iniciar PulseAudio e Window Manager Openbox como usuario gamer
sudo -u gamer env DISPLAY=:0 XDG_RUNTIME_DIR=/run/user/1000 bash -c "pulseaudio --start --exit-idle-time=-1 && pactl set-default-sink sink-sunshine-stereo || true"
sudo -u gamer env DISPLAY=:0 XDG_RUNTIME_DIR=/run/user/1000 bash -c "nohup openbox >/tmp/openbox.log 2>&1 &"

# Limpar opcoes antigas e aplicar tuning Ultra-Low-Latency (P1 Single-Pass Zero-Delay) no sunshine.conf
sed -i '/^channels\s*=/d; /^encoder\s*=/d; /^nvenc_twopass\s*=/d; /^nvenc_spatial_aq\s*=/d; /^nvenc_realtime_hags\s*=/d; /^fec_percentage\s*=/d' /home/gamer/.config/sunshine/sunshine.conf 2>/dev/null || true
cat >> /home/gamer/.config/sunshine/sunshine.conf << 'SUN_EOF'
nvenc_twopass = disabled
nvenc_spatial_aq = disabled
nvenc_realtime_hags = enabled
fec_percentage = 10
SUN_EOF
chown gamer:gamer /home/gamer/.config/sunshine/sunshine.conf

# Garantir arquivo de log gravavel pelo usuario gamer e credenciais da Web UI do Sunshine
touch /var/log/sunshine.log
chown gamer:gamer /var/log/sunshine.log
chmod 664 /var/log/sunshine.log
if [ ! -f /home/gamer/.config/sunshine/sunshine_state.json ]; then
    sudo -u gamer env HOME=/home/gamer sunshine --creds "${SUNSHINE_USER}" "${SUNSHINE_PASS}" >/dev/null 2>&1 || true
fi

# Iniciar Sunshine com aceleracao NVIDIA NVENC e captura X11 (:0)
sudo -u gamer env \
    HOME=/home/gamer \
    USER=gamer \
    DISPLAY=:0 \
    XDG_RUNTIME_DIR=/run/user/1000 \
    PULSE_SERVER=unix:/run/user/1000/pulse/native \
    __NV_PRIME_RENDER_OFFLOAD=1 \
    __GLX_VENDOR_LIBRARY_NAME=nvidia \
    bash -c "nohup sunshine >/var/log/sunshine.log 2>&1 &"

# Neutralizar prompt interativo de apt do /usr/bin/steamdeps e garantir libs CEF/Chromium em imagens em cache
if [ -f /usr/bin/steamdeps ]; then
    printf '#!/bin/sh\nexit 0\n' > /usr/bin/steamdeps
    chmod +x /usr/bin/steamdeps
fi

if ! ldconfig -p 2>/dev/null | grep -q "libibus-1.0.so.5"; then
    echo "[Deps] Instalando bibliotecas CEF do steamwebhelper (libibus-1.0-5, libnss3, gtk3) em imagem antiga..."
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq >/dev/null 2>&1 || true
    apt-get install -y -qq --no-install-recommends \
        libibus-1.0-5 libnss3 libnspr4 libatk1.0-0t64 libatk-bridge2.0-0t64 \
        libcups2t64 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 \
        libxshmfence1 libpango-1.0-0 libcairo2 libasound2t64 libgtk-3-0t64 \
        libxss1 libatspi2.0-0t64 >/dev/null 2>&1 || true
fi

# 5. Extrair Jogo e Saves via Streaming Pipe (ou Modo Setup Inicial)
if [ "${SETUP_MODE}" = "1" ]; then
    write_status "setup" 85 "Modo Pareamento Inicial ativo: preparando janela de login da Steam..." false
    sudo -u gamer bash -c "nohup /opt/cloud-gaming/scripts/launch-steam-safe.sh >/tmp/steam-wrapper.log 2>&1 </dev/null &"
else
    if [ -z "${GAME_APPID:-}" ]; then
        fail_boot "GAME_APPID nao informado (e SETUP_MODE != 1)."
    fi

    STEAMAPPS_DIR="/home/gamer/.local/share/Steam/steamapps"
    mkdir -p "${STEAMAPPS_DIR}/common" "${STEAMAPPS_DIR}/compatdata" "${STEAMAPPS_DIR}/shadercache"
    chown -R gamer:gamer /home/gamer/.local/share/Steam

    GAME_ARCHIVE="${RCLONE_REMOTE}/games/${GAME_APPID}.tar.zst"
    SAVES_ARCHIVE="${RCLONE_REMOTE}/saves/saves_${GAME_APPID}.tar.zst"

    write_status "download_game" 55 "Baixando e extraindo pacote do jogo (${GAME_APPID}.tar.zst) via streaming NVMe..." false
    echo "[Jogo] Iniciando streaming pipe de ${GAME_ARCHIVE} ..."

    if ! rclone cat \
        --config "${RCLONE_CFG}" \
        --drive-chunk-size 128M \
        --buffer-size 128M \
        "${GAME_ARCHIVE}" \
        | su - gamer -c "tar --zstd -xf - -C '${STEAMAPPS_DIR}'"; then
        fail_boot "Falha ao baixar/extrair ${GAME_ARCHIVE} do Google Drive."
    fi

    write_status "download_saves" 82 "Restaurando saves e shaders compilados da nuvem..." false
    if rclone lsf --config "${RCLONE_CFG}" "${RCLONE_REMOTE}/saves/" 2>/dev/null | grep -qx "saves_${GAME_APPID}.tar.zst"; then
        echo "[Saves] Restaurando ${SAVES_ARCHIVE} ..."
        rclone cat --config "${RCLONE_CFG}" --drive-chunk-size 64M "${SAVES_ARCHIVE}" \
            | su - gamer -c "tar --zstd -xf - -C '${STEAMAPPS_DIR}'" \
            || echo "[Aviso] Falha nao-critica ao restaurar saves anteriores."
    else
        echo "[Saves] Primeira partida deste jogo na nuvem (nenhum pacote de save anterior)."
    fi

    chown -R gamer:gamer "${STEAMAPPS_DIR}"

    # Configura automaticamente Proton (platform_override=windows) ou Linux Nativo conforme os binarios extraidos
    if ! command -v python3 >/dev/null 2>&1; then
        DEBIAN_FRONTEND=noninteractive apt-get update -qq >/dev/null 2>&1 || true
        DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends python3-minimal >/dev/null 2>&1 || true
    fi
    /opt/cloud-gaming/scripts/configure-game-compat.sh "${GAME_APPID}" || true

    write_status "launch_steam" 92 "Iniciando Steam e preparando execucao do jogo..." false
    if [ "${BIG_PICTURE}" = "1" ]; then
        sudo -u gamer bash -c "nohup /opt/cloud-gaming/scripts/launch-steam-safe.sh -tenfoot -applaunch '${GAME_APPID}' >/tmp/steam-wrapper.log 2>&1 </dev/null &"
    else
        sudo -u gamer bash -c "nohup /opt/cloud-gaming/scripts/launch-steam-safe.sh -silent -applaunch '${GAME_APPID}' >/tmp/steam-wrapper.log 2>&1 </dev/null &"
    fi
fi

# Aguardar portas 47989 (HTTP GameStream) e 47990 (HTTPS Web UI) do Sunshine ficarem ativas
for _ in $(seq 1 30); do
    if curl -sk --max-time 2 https://127.0.0.1:47990 >/dev/null 2>&1 && curl -s --max-time 2 http://127.0.0.1:47989/serverinfo >/dev/null 2>&1; then
        break
    fi
    sleep 1
done

# Quando o motor selecionado for Steam Remote Play / Steam Link em partida real, aguarda o listener UDP 27036 da Steam subir (Zero-Login concluido!)
if [ "${SETUP_MODE}" != "1" ] && { [ "${STREAM_ENGINE:-}" = "steam_link" ] || [ "${STREAM_ENGINE:-}" = "steam_native" ]; }; then
    write_status "launch_steam" 96 "Aguardando servidor Steam Remote Play (UDP 27036 / Valve SDR) ficar online..." false
    for _ in $(seq 1 45); do
        if ss -uln 2>/dev/null | grep -q ':27036\b'; then
            echo "[SteamRemotePlay] Porta UDP 27036 ativa — host pronto para autoconnect!"
            break
        fi
        sleep 1
    done
fi

# 6. Ativar Watchdog Anti-Esquecimento em segundo plano e liberar conexao
nohup /opt/cloud-gaming/scripts/watchdog.sh >/var/log/cloud-gaming-watchdog.log 2>&1 &

write_status "ready" 100 "Servidor pronto! Iniciando transmissao automatica..." true
echo "[Boot] Inicializacao concluida com sucesso!"
