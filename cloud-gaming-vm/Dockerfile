FROM ubuntu:24.04

LABEL org.opencontainers.image.title="Cloud Gaming Ephemeral VM"
LABEL org.opencontainers.image.description="Ubuntu 24.04 + NVIDIA Vulkan/NVENC + Headless Xorg + Sunshine + Tailscale + rclone + Steam + GE-Proton"

ENV DEBIAN_FRONTEND=noninteractive \
    TZ=America/Sao_Paulo \
    NVIDIA_DRIVER_CAPABILITIES=all \
    DISPLAY=:0 \
    XDG_RUNTIME_DIR=/run/user/1000

# 1. Habilitar i386 (obrigatorio para Steam e Wine/Proton 32-bit) + pacotes base, Xorg, Audio e Vulkan
RUN dpkg --add-architecture i386 && \
    apt-get update && \
    apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        wget \
        jq \
        python3 \
        zstd \
        tar \
        unzip \
        xz-utils \
        gnupg \
        sudo \
        openssh-server \
        iproute2 \
        iputils-ping \
        net-tools \
        procps \
        psmisc \
        util-linux \
        kmod \
        pciutils \
        dbus \
        dbus-x11 \
        udev \
        xserver-xorg-core \
        xserver-xorg-input-all \
        xserver-xorg-video-dummy \
        x11-xserver-utils \
        x11-utils \
        xauth \
        xinit \
        xdotool \
        xterm \
        openbox \
        libxtst6 \
        libxtst6:i386 \
        pulseaudio \
        pulseaudio-utils \
        alsa-utils \
        libpulse0 \
        libpulse0:i386 \
        libvulkan1 \
        libvulkan1:i386 \
        vulkan-tools \
        mesa-vulkan-drivers \
        mesa-vulkan-drivers:i386 \
        libgl1 \
        libgl1:i386 \
        libglx-mesa0 \
        libglx-mesa0:i386 \
        libegl1 \
        libegl1:i386 \
        libgbm1 \
        libdrm2 \
        libdrm2:i386 \
        libc6:i386 \
        libstdc++6:i386 \
        libx11-6:i386 \
        libxcb1:i386 \
        libxinerama1:i386 \
        libxrandr2:i386 \
        libxss1:i386 \
        libfreetype6:i386 \
        fonts-liberation \
        fonts-noto-core \
        libibus-1.0-5 \
        libnss3 \
        libnspr4 \
        libatk1.0-0t64 \
        libatk-bridge2.0-0t64 \
        libcups2t64 \
        libxkbcommon0 \
        libxcomposite1 \
        libxdamage1 \
        libxfixes3 \
        libxshmfence1 \
        libpango-1.0-0 \
        libcairo2 \
        libasound2t64 \
        libgtk-3-0t64 \
        libxss1 \
        libatspi2.0-0t64 \
        zenity && \
    rm -rf /var/lib/apt/lists/*

# 2. Manifestos ICD/EGL da NVIDIA (garante deteccao Vulkan/EGL pelo NVIDIA Container Toolkit)
RUN mkdir -p /etc/vulkan/icd.d /etc/glvnd/egl_vendor.d && \
    printf '{\n  "file_format_version": "1.0.0",\n  "ICD": {\n    "library_path": "libGLX_nvidia.so.0",\n    "api_version": "1.3"\n  }\n}\n' > /etc/vulkan/icd.d/nvidia_icd.json && \
    printf '{\n  "file_format_version": "1.0.0",\n  "ICD": {\n    "library_path": "libEGL_nvidia.so.0"\n  }\n}\n' > /etc/glvnd/egl_vendor.d/10_nvidia.json

# 3. Instalar rclone oficial (amd64)
RUN curl -fsSL "https://downloads.rclone.org/rclone-current-linux-amd64.deb" -o /tmp/rclone.deb && \
    apt-get update && \
    apt-get install -y /tmp/rclone.deb && \
    rm -f /tmp/rclone.deb && \
    rm -rf /var/lib/apt/lists/*

# 4. Instalar Tailscale oficial (Ubuntu 24.04 Noble)
RUN curl -fsSL https://pkgs.tailscale.com/stable/ubuntu/noble.noarmor.gpg | tee /usr/share/keyrings/tailscale-archive-keyring.gpg >/dev/null && \
    curl -fsSL https://pkgs.tailscale.com/stable/ubuntu/noble.tailscale-keyring.list | tee /etc/apt/sources.list.d/tailscale.list >/dev/null && \
    apt-get update && \
    apt-get install -y tailscale && \
    rm -rf /var/lib/apt/lists/*

# 5. Instalar Sunshine oficial (LizardByte Ubuntu 24.04 amd64)
RUN SUNSHINE_URL=$(curl -fsSL https://api.github.com/repos/LizardByte/Sunshine/releases/latest | \
        jq -r '.assets[] | select(.name | test("ubuntu-?24\\.04.*amd64\\.deb$")) | .browser_download_url' | head -n 1) && \
    echo "Downloading Sunshine from: ${SUNSHINE_URL}" && \
    test -n "${SUNSHINE_URL}" && \
    curl -fsSL "${SUNSHINE_URL}" -o /tmp/sunshine.deb && \
    apt-get update && \
    apt-get install -y /tmp/sunshine.deb && \
    rm -f /tmp/sunshine.deb && \
    rm -rf /var/lib/apt/lists/*

# 6. Instalar cliente oficial Steam (com aceite automatico de licenca e neutralizando popup interativo steamdeps)
RUN echo steam steam/question select "I AGREE" | debconf-set-selections && \
    echo steam steam/license note '' | debconf-set-selections && \
    curl -fsSL "https://repo.steampowered.com/steam/archive/stable/steam_latest.deb" -o /tmp/steam.deb && \
    apt-get update && \
    apt-get install -y /tmp/steam.deb && \
    printf '#!/bin/sh\nexit 0\n' > /usr/bin/steamdeps && \
    chmod +x /usr/bin/steamdeps && \
    rm -f /tmp/steam.deb && \
    rm -rf /var/lib/apt/lists/*

# 7. Criar usuario dedicado 'gamer' (UID 1000) — evita bloqueio de root no Steam/CEF e PulseAudio
RUN userdel -r ubuntu 2>/dev/null || true && \
    groupadd -g 1000 gamer 2>/dev/null || true && \
    useradd -m -u 1000 -g 1000 -s /bin/bash -G sudo,video,audio,input gamer && \
    echo "gamer ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/gamer && \
    chmod 0440 /etc/sudoers.d/gamer && \
    mkdir -p /run/user/1000 /run/sshd /var/run/sshd \
             /home/gamer/.config/sunshine \
             /home/gamer/.config/pulse \
             /home/gamer/.local/share/Steam/steamapps/common \
             /home/gamer/.local/share/Steam/steamapps/compatdata \
             /home/gamer/.local/share/Steam/steamapps/shadercache \
             /home/gamer/.steam/root/compatibilitytools.d && \
    ln -sfn /home/gamer/.local/share/Steam /home/gamer/.steam/steam && \
    chown -R gamer:gamer /home/gamer /run/user/1000 && \
    chmod 0700 /run/user/1000

# 8. Pre-instalar GE-Proton (x86_64) para eliminar download de ~1.2 GB a cada boot efemero
RUN GE_URL=$(curl -fsSL https://api.github.com/repos/GloriousEggroll/proton-ge-custom/releases/latest | \
        jq -r '.assets[] | select(.name | test("(-x86_64)?\\.tar\\.gz$") and (test("aarch64|arm64") | not)) | .browser_download_url' | head -n 1) && \
    echo "Downloading GE-Proton from: ${GE_URL}" && \
    test -n "${GE_URL}" && \
    curl -fsSL "${GE_URL}" | tar -xzf - -C /home/gamer/.steam/root/compatibilitytools.d/ && \
    chown -R gamer:gamer /home/gamer/.steam

# 9. Configurar SSH Server (apenas chave publica, seguro sobre Tailscale)
RUN sed -i 's/#PermitRootLogin.*/PermitRootLogin prohibit-password/' /etc/ssh/sshd_config && \
    sed -i 's/#PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config && \
    sed -i 's/#PubkeyAuthentication.*/PubkeyAuthentication yes/' /etc/ssh/sshd_config

# 10. Copiar configuracoes e scripts de orquestracao
COPY config/xorg-dummy.conf /etc/X11/xorg-dummy.conf
COPY config/sunshine.conf /opt/cloud-gaming/config/sunshine.conf
COPY config/apps.json /opt/cloud-gaming/config/apps.json
COPY config/pulse-default.pa /opt/cloud-gaming/config/pulse-default.pa
COPY scripts/ /opt/cloud-gaming/scripts/

RUN chmod +x /opt/cloud-gaming/scripts/*.sh && \
    cp /opt/cloud-gaming/config/sunshine.conf /home/gamer/.config/sunshine/sunshine.conf && \
    cp /opt/cloud-gaming/config/apps.json /home/gamer/.config/sunshine/apps.json && \
    cp /opt/cloud-gaming/config/pulse-default.pa /home/gamer/.config/pulse/default.pa && \
    chown -R gamer:gamer /home/gamer/.config

EXPOSE 22 41641/udp 27031/udp 27036/udp 27036/tcp 47984 47989 47990 48010

ENTRYPOINT ["/opt/cloud-gaming/scripts/entrypoint.sh"]
