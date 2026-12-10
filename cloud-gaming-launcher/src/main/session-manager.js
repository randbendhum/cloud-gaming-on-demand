'use strict';

const EventEmitter = require('node:events');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { LAUNCHER_ROOT, loadConfig, ensureSshKeyPair } = require('./config-store');
const { VastApiClient, calculateRequiredDiskGb } = require('./vast-api');
const { analyzeSteamGameRequirements, PROFILE_META } = require('./game-profile-advisor');
const { getRcloneConfigBase64, syncVmScriptsToDrive } = require('./rclone-service');
const { findPeerIpByHostname } = require('./tailscale-service');
const { runRemoteSshCommand, readRemoteBootStatus } = require('./ssh-service');
const { checkSunshineReady, syncSunshineZeroPin, autoPairMoonlight, launchMoonlightStream } = require('./moonlight-service');
const {
  launchSteamRemotePlay,
  openSteamLinkForPairing,
  closeExistingSteamLinkIfAny,
} = require('./steam-remote-service');

const FAILED_MACHINES_PATH = path.join(LAUNCHER_ROOT, '.keys', 'failed-machines.json');
const FAILED_MACHINE_TTL_MS = 12 * 60 * 60 * 1000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class SessionManager extends EventEmitter {
  constructor() {
    super();
    this._failedMachineIds = this._loadFailedMachines();
    this.resetState();
    this._costInterval = null;
    this._abortRequested = false;
  }

  _loadFailedMachines() {
    try {
      if (!fs.existsSync(FAILED_MACHINES_PATH)) return new Set();
      const entries = JSON.parse(fs.readFileSync(FAILED_MACHINES_PATH, 'utf8'));
      const now = Date.now();
      const active = entries.filter((e) => e && e.id != null && now - Number(e.ts || 0) < FAILED_MACHINE_TTL_MS);
      return new Set(active.map((e) => Number(e.id)));
    } catch {
      return new Set();
    }
  }

  _recordFailedMachine(machineId) {
    if (machineId == null) return;
    const numId = Number(machineId);
    this._failedMachineIds.add(numId);
    try {
      fs.mkdirSync(path.dirname(FAILED_MACHINES_PATH), { recursive: true });
      let entries = [];
      if (fs.existsSync(FAILED_MACHINES_PATH)) {
        entries = JSON.parse(fs.readFileSync(FAILED_MACHINES_PATH, 'utf8')) || [];
      }
      const now = Date.now();
      const filtered = entries.filter((e) => e && Number(e.id) !== numId && now - Number(e.ts || 0) < FAILED_MACHINE_TTL_MS);
      filtered.push({ id: numId, ts: now });
      fs.writeFileSync(FAILED_MACHINES_PATH, JSON.stringify(filtered, null, 2), 'utf8');
    } catch {
      // Ignora erro nao-critico de cache local
    }
  }

  resetState() {
    this.state = {
      phase: 'idle', // idle | searching | provisioning | tailscale | booting | setup_ready | streaming | stopping | error
      percent: 0,
      message: 'Pronto para iniciar uma sessão.',
      error: null,
      setupMode: false,
      streamEngine: 'steam_link',
      hardwareProfile: 'balanced',
      game: null,
      offer: null,
      instanceId: null,
      tailscaleHostname: null,
      tailscaleIp: null,
      startedAt: null,
      elapsedSeconds: 0,
      accruedUsd: 0,
      accruedBrl: 0,
      sunshineWebUrl: null,
    };
    this._moonlightProc = null;
    this._abortRequested = false;
  }

  getState() {
    return { ...this.state };
  }

  _emitUpdate(patch = {}) {
    Object.assign(this.state, patch);
    this.emit('update', this.getState());
  }

  _startCostTicker(usdToBrl = 5.85) {
    this._stopCostTicker();
    if (!this.state.startedAt) {
      this.state.startedAt = Date.now();
    }
    this._costInterval = setInterval(() => {
      if (!this.state.startedAt || !this.state.offer) return;
      const elapsedSec = Math.max(0, Math.floor((Date.now() - this.state.startedAt) / 1000));
      const dph = Number(this.state.offer.effectiveDph || this.state.offer.dph_total || 0);
      const usd = (elapsedSec / 3600) * dph;
      const brl = usd * Number(usdToBrl || 5.85);
      this._emitUpdate({
        elapsedSeconds: elapsedSec,
        accruedUsd: Number(usd.toFixed(4)),
        accruedBrl: Number(brl.toFixed(2)),
      });
    }, 1000);
  }

  _stopCostTicker() {
    if (this._costInterval) {
      clearInterval(this._costInterval);
      this._costInterval = null;
    }
  }

  hasActiveInstance() {
    return Boolean(this.state.instanceId && !['idle', 'error'].includes(this.state.phase));
  }

  /**
   * Inicia uma sessao completa de 1 clique para um jogo do catalogo,
   * ou sobe uma maquina limpa no Modo Pareamento Inicial (setupMode = true).
   */
  async startSession({ game = null, setupMode = false, overrideKvm = null, hardwareProfile = null } = {}) {
    if (this.hasActiveInstance() || ['searching', 'provisioning'].includes(this.state.phase)) {
      throw new Error('Já existe uma sessão em andamento.');
    }

    this.resetState();
    const cfg = loadConfig();

    if (!cfg.VAST_API_KEY) {
      throw new Error('Configure sua VAST_API_KEY na aba Configurações antes de iniciar.');
    }
    if (!cfg.TAILSCALE_AUTH_KEY) {
      throw new Error('Configure sua TAILSCALE_AUTH_KEY na aba Configurações antes de iniciar.');
    }
    if (!cfg.DOCKER_IMAGE || cfg.DOCKER_IMAGE.includes('seu-usuario')) {
      throw new Error('Configure o endereço real da sua imagem GHCR (DOCKER_IMAGE) na aba Configurações.');
    }
    if (!setupMode && (!game || !game.appid)) {
      throw new Error('Selecione um jogo válido para iniciar.');
    }

    const vast = new VastApiClient(cfg.VAST_API_KEY);
    const maxDph = Number(cfg.MAX_DPH_USD || 0.10);
    const usdToBrl = Number(cfg.USD_TO_BRL || 5.85);
    const streamEngine = String(cfg.STREAM_ENGINE || 'steam_link').toLowerCase();
    const requireKvm = overrideKvm !== null
      ? Boolean(overrideKvm)
      : String(cfg.REQUIRE_KVM_MODE || 'false').toLowerCase() === 'true';

    // Determina o perfil de hardware (nunca altera MAX_DPH_USD definido pelo usuario!)
    let requestedProfile = String(
      hardwareProfile ||
      game?.hardware_profile ||
      cfg.DEFAULT_HARDWARE_PROFILE ||
      'auto'
    ).toLowerCase();

    let resolvedProfile = requestedProfile;
    let autoReason = '';
    if (setupMode) {
      resolvedProfile = 'economy';
    } else if (requestedProfile === 'auto' || !PROFILE_META[requestedProfile]) {
      this._emitUpdate({
        phase: 'searching',
        percent: 4,
        setupMode,
        streamEngine,
        game,
        message: `Lendo requisitos oficiais de "${game?.name || game?.appid}" na Steam para escolher o perfil ideal...`,
      });
      const advice = await analyzeSteamGameRequirements(game.appid);
      resolvedProfile = advice.profile || 'balanced';
      autoReason = advice.reason || '';
    }

    const requireStrongCpu = resolvedProfile === 'cpu_focus';
    const profileLabel = PROFILE_META[resolvedProfile]?.label || resolvedProfile;

    const requiredDiskGb = setupMode ? 32 : calculateRequiredDiskGb(game.size_gb || 10);
    const shortId = crypto.randomBytes(2).toString('hex');
    const tailscaleHostname = `cloud-rig-${shortId}`;

    try {
      this._emitUpdate({
        phase: 'searching',
        percent: 8,
        setupMode,
        streamEngine,
        hardwareProfile: resolvedProfile,
        game,
        tailscaleHostname,
        message:
          `[${profileLabel}] Buscando melhor máquina até US$ ${maxDph.toFixed(2)}/h (${requiredDiskGb} GB NVMe)` +
          `${autoReason ? ` • ${autoReason}` : ''}...`,
      });

      // Prepara credenciais SSH e rclone antes de alugar a maquina (evita gastar segundos cobrados)
      const { publicKey } = ensureSshKeyPair();
      const rcloneB64 = await getRcloneConfigBase64(cfg);

      // Sincroniza scripts locais de orquestracao com o Google Drive (hot-reload sem rebuild Docker)
      await syncVmScriptsToDrive(cfg).catch(() => {});

      const offers = await vast.searchApprovedOffers({
        requiredDiskGb,
        maxDph,
        requireKvm,
        requireStrongCpu,
        hardwareProfile: resolvedProfile,
        excludedMachineIds: this._failedMachineIds,
      });

      if (offers.length === 0) {
        throw new Error(
          `Nenhuma oferta encontrada no perfil ${profileLabel} dentro do teto de US$ ${maxDph.toFixed(2)}/h ` +
          `(${requiredDiskGb} GB livres${requireKvm ? ', Modo KVM ativo' : ''}). ` +
          'Tente subir levemente o teto ou alternar o perfil do jogo (ex.: Equilibrado ou Econômico).'
        );
      }

      const hotReloadBootstrap = [
        'if [ -n "$RCLONE_CONFIG_B64" ]; then',
        '  echo "$RCLONE_CONFIG_B64" | base64 -d > /run/rclone.conf && chmod 600 /run/rclone.conf;',
        '  rclone copy --config /run/rclone.conf "${RCLONE_REMOTE}/scripts/" /opt/cloud-gaming/scripts/ 2>/dev/null || true;',
        '  chmod +x /opt/cloud-gaming/scripts/*.sh;',
        'fi;',
        '/opt/cloud-gaming/scripts/onstart.sh >> /var/log/cloud-gaming-boot.log 2>&1 &',
        'exec tail -f /dev/null',
      ].join(' ');

      const maxHostAttempts = Math.min(4, offers.length);
      let bestOffer = null;
      let instanceId = null;
      let tailscaleIp = null;
      let lastHostError = null;

      // Failover automatico em ate 3 servidores diferentes caso algum host tenha falha de rede/Docker
      for (let attemptIdx = 0; attemptIdx < maxHostAttempts; attemptIdx++) {
        if (this._abortRequested) throw new Error('Sessão cancelada pelo usuário.');

        const candidate = offers[attemptIdx];
        const shortAttemptId = crypto.randomBytes(2).toString('hex');
        const attemptHostname = attemptIdx === 0 ? tailscaleHostname : `cloud-rig-${shortAttemptId}`;
        const geoLabel = candidate.geolocation ? ` em ${candidate.geolocation}` : '';

        this._emitUpdate({
          phase: 'provisioning',
          percent: 18,
          offer: candidate,
          tailscaleHostname: attemptHostname,
          instanceId: null,
          tailscaleIp: null,
          message:
            `${attemptIdx > 0 ? `[Failover ${attemptIdx + 1}/${maxHostAttempts}] ` : ''}` +
            `Alocando ${candidate.gpu_name}${geoLabel} (US$ ${candidate.effectiveDph.toFixed(3)}/h | ${Math.round(candidate.inet_down)} Mbps)...`,
        });

        const envVars = {
          '-p 41641:41641/udp': '1',
          '-p 27031:27031/udp': '1',
          '-p 27036:27036/udp': '1',
          '-p 27036:27036/tcp': '1',
          AUTO_RUN_ONSTART: '0',
          NVIDIA_DRIVER_CAPABILITIES: 'all',
          GAME_APPID: setupMode ? '' : String(game.appid),
          SETUP_MODE: setupMode ? '1' : '0',
          STREAM_ENGINE: streamEngine,
          BIG_PICTURE: String(cfg.BIG_PICTURE_MODE || 'true').toLowerCase() === 'true' ? '1' : '0',
          TAILSCALE_AUTH_KEY: cfg.TAILSCALE_AUTH_KEY,
          TAILSCALE_HOSTNAME: attemptHostname,
          RCLONE_REMOTE: cfg.RCLONE_REMOTE || 'gdrive:cloud-gaming',
          RCLONE_CONFIG_B64: rcloneB64,
          LAUNCHER_SSH_PUBKEY: publicKey,
          STREAM_RES: cfg.STREAM_RESOLUTION || '1920x1080',
          STREAM_FPS: String(cfg.STREAM_FPS || '60'),
          IDLE_TIMEOUT_MINUTES: String(cfg.IDLE_TIMEOUT_MINUTES || '15'),
          VAST_API_KEY: cfg.VAST_API_KEY,
        };

        let createdId = null;
        try {
          createdId = await vast.createInstance(candidate.id, {
            image: cfg.DOCKER_IMAGE,
            diskGb: requiredDiskGb,
            env: envVars,
            args: ['bash', '-c', hotReloadBootstrap],
            label: setupMode ? 'cloud-gaming-setup' : `cloud-gaming-${game.appid}`,
          });

          this._emitUpdate({
            instanceId: createdId,
            startedAt: Date.now(),
            percent: 28,
            message: `Instância #${createdId} criada (${candidate.gpu_name}${geoLabel}). Baixando imagem e subindo Tailscale...`,
          });
          this._startCostTicker(usdToBrl);

          const maxProvisionWaitMs = 5 * 60 * 1000;
          const waitStart = Date.now();
          let connectedIp = null;

          this._emitUpdate({
            phase: 'tailscale',
            percent: 36,
          });

          while (Date.now() - waitStart < maxProvisionWaitMs) {
            if (this._abortRequested) throw new Error('Sessão cancelada pelo usuário.');

            const peerIp = await findPeerIpByHostname(attemptHostname, cfg).catch(() => null);
            if (peerIp) {
              connectedIp = peerIp;
              break;
            }

            const inst = await vast.getInstance(createdId).catch(() => null);
            if (inst?.status_msg && /error response from daemon|tls handshake timeout|pull access denied|failed|cannot|denied/i.test(inst.status_msg)) {
              throw new Error(`Erro no host (${candidate.geolocation || 'Vast.ai'}): ${inst.status_msg}`);
            }
            const statusHint = inst?.actual_status || inst?.cur_state || 'carregando imagem';
            this._emitUpdate({
              message: `Vast.ai [${statusHint}]${geoLabel} — aguardando túnel Tailscale (${attemptHostname})...`,
            });

            await sleep(3500);
          }

          if (!connectedIp) {
            throw new Error(`Tempo esgotado aguardando Tailscale no host ${candidate.geolocation || candidate.id}.`);
          }

          bestOffer = candidate;
          instanceId = createdId;
          tailscaleIp = connectedIp;
          break;
        } catch (hostErr) {
          if (this._abortRequested) throw hostErr;
          lastHostError = hostErr;
          if (candidate.machine_id != null) {
            this._recordFailedMachine(candidate.machine_id);
          }
          if (createdId) {
            this._stopCostTicker();
            this._emitUpdate({
              message: `Host em ${candidate.geolocation || 'Vast.ai'} falhou (${hostErr.message}). Destruindo #${createdId} e tentando próximo servidor...`,
            });
            await vast.destroyInstance(createdId).catch(() => {});
            this.state.instanceId = null;
          }
        }
      }

      if (!tailscaleIp || !instanceId || !bestOffer) {
        throw lastHostError || new Error('Não foi possível conectar nenhum dos servidores testados ao Tailscale.');
      }

      this._emitUpdate({
        phase: 'booting',
        tailscaleIp,
        sunshineWebUrl: `https://${tailscaleIp}:47990`,
        percent: 50,
        message: `Conectado via Tailscale (${tailscaleIp})! Preparando ambiente e extraindo arquivos...`,
      });

      // 2. Monitora /tmp/boot_status.json via SSH + porta HTTPS 47989 do Sunshine
      const maxBootWaitMs = 15 * 60 * 1000;
      const bootStart = Date.now();
      let vmReady = false;

      while (Date.now() - bootStart < maxBootWaitMs) {
        if (this._abortRequested) throw new Error('Sessão cancelada pelo usuário.');

        const bootStatus = await readRemoteBootStatus(tailscaleIp);
        if (bootStatus?.error) {
          throw new Error(`Falha interna na VM: ${bootStatus.error}`);
        }
        if (bootStatus?.message) {
          const mappedPct = Math.max(50, Math.min(96, Number(bootStatus.percent || 60)));
          this._emitUpdate({
            percent: mappedPct,
            message: bootStatus.message,
          });
        }

        if (bootStatus?.ready === true) {
          if (setupMode || streamEngine === 'moonlight') {
            const httpsOk = await checkSunshineReady(tailscaleIp, 47989);
            if (httpsOk) {
              vmReady = true;
              break;
            }
          } else {
            vmReady = true;
            break;
          }
        }

        await sleep(2500);
      }

      if (!vmReady) {
        throw new Error('Tempo esgotado aguardando extração do jogo e inicialização do Sunshine.');
      }

      // Sincroniza criptograficamente os certificados X.509 (Moonlight <-> Sunshine) via SSH, garantindo Zero-PIN real sem Error 401
      if (setupMode || streamEngine === 'moonlight') {
        this._emitUpdate({
          percent: 98,
          message: 'Sincronizando certificados X.509 Zero-PIN (Moonlight ↔ Sunshine)...',
        });
        await syncSunshineZeroPin(tailscaleIp);
      }

      // 3. Fluxo Modo Setup Inicial vs. Fluxo Normal 1 Clique
      if (setupMode) {
        this._emitUpdate({
          phase: 'setup_ready',
          percent: 100,
          message:
            `VM pronta e Moonlight JÁ PAREADO automaticamente (${tailscaleIp})! Clique direto em "2. Abrir Desktop (Login Steam QR)", ` +
            'depois em "2b. Parear Steam Link" e por fim em "3. Salvar Estado".',
        });
        return this.getState();
      }

      if (streamEngine === 'moonlight') {
        this._emitUpdate({
          phase: 'streaming',
          percent: 100,
          message: `Jogo pronto em ${bestOffer.gpu_name}! Transmitindo via Moonlight UDP Direto (${tailscaleIp})...`,
        });

        const moonlightChild = launchMoonlightStream({
          hostIp: tailscaleIp,
          appName: 'Steam',
          cfg,
        });
        this._moonlightProc = moonlightChild;

        moonlightChild.on('close', () => {
          this._moonlightProc = null;
          if (this.state.phase === 'streaming') {
            this.stopSession({ saveProgress: true }).catch((err) => {
              this._emitUpdate({
                phase: 'error',
                error: err.message,
                message: `Erro ao encerrar após fechar Moonlight: ${err.message}`,
              });
            });
          }
        });
      } else {
        const engineLabel = streamEngine === 'steam_native' ? 'Steam Remote Play Nativo' : 'Steam Link (UDP Valve SDR)';
        this._emitUpdate({
          phase: 'streaming',
          percent: 100,
          message: `Jogo pronto em ${bestOffer.gpu_name}! Iniciando automaticamente via ${engineLabel}...`,
        });

        const { child, autoDestroyOnExit, mode } = await launchSteamRemotePlay({
          appId: game.appid,
          cfg,
        });
        this._moonlightProc = child;

        if (!autoDestroyOnExit) {
          this._emitUpdate({
            message:
              `Transmissão iniciada na sua Steam local (${bestOffer.gpu_name})! Quando terminar de jogar, ` +
              'clique em "Desconectar (Salvar Saves & Destruir VM)".',
          });
        } else if (child) {
          child.on('close', () => {
            this._moonlightProc = null;
            if (this.state.phase === 'streaming') {
              this.stopSession({ saveProgress: true }).catch((err) => {
                this._emitUpdate({
                  phase: 'error',
                  error: err.message,
                  message: `Erro ao encerrar após fechar ${mode}: ${err.message}`,
                });
              });
            }
          });
        }
      }

      return this.getState();
    } catch (err) {
      // Se uma instancia ja havia sido alocada na Vast.ai antes da falha (ex.: erro de Xorg pos-Tailscale), registra machine_id e destroi!
      if (this.state.offer?.machine_id != null) {
        this._recordFailedMachine(this.state.offer.machine_id);
      }
      if (this.state.instanceId) {
        const orphanId = this.state.instanceId;
        this._emitUpdate({
          message: `Falha detectada (${err.message}). Destruindo instância #${orphanId} por segurança...`,
        });
        await vast.destroyInstance(orphanId).catch(() => {});
      }
      this._stopCostTicker();
      this._emitUpdate({
        phase: 'error',
        instanceId: null,
        error: err.message,
        message: err.message,
      });
      throw err;
    }
  }

  async runAutoPairInSetup() {
    if (!this.state.tailscaleIp) {
      throw new Error('Nenhuma VM ativa conectada via Tailscale para parear.');
    }
    this._emitUpdate({ message: `Pareando Moonlight automaticamente com ${this.state.tailscaleIp}...` });
    const res = await autoPairMoonlight(this.state.tailscaleIp);
    this._emitUpdate({
      message: 'Moonlight pareado com sucesso! Agora clique em "2. Abrir Desktop (Login Steam)" para logar na Steam.',
    });
    return res;
  }

  async openDesktopInSetup() {
    if (!this.state.tailscaleIp) {
      throw new Error('Nenhuma VM ativa conectada via Tailscale.');
    }
    await syncSunshineZeroPin(this.state.tailscaleIp);
    const cfg = loadConfig();
    const child = launchMoonlightStream({
      hostIp: this.state.tailscaleIp,
      appName: 'Desktop',
      cfg: { ...cfg, STREAM_FULLSCREEN: 'false' },
    });
    this._moonlightProc = child;
    return { ok: true };
  }

  async openSteamLinkInSetup() {
    if (!this.state.tailscaleIp) {
      throw new Error('Nenhuma VM ativa conectada via Tailscale.');
    }
    const cfg = loadConfig();
    await openSteamLinkForPairing({
      tailscaleIp: this.state.tailscaleIp,
      cfg,
    });
    this._emitUpdate({
      message:
        'Steam Link aberto! Na janela remota da Steam (Remote Play -> Pair Steam Link), digite o PIN de 4 dígitos exibido no Steam Link e depois clique em "3. Salvar Estado".',
    });
    return { ok: true };
  }

  async saveAuthStateAndDestroy() {
    if (!this.state.tailscaleIp || !this.state.instanceId) {
      throw new Error('Nenhuma VM de pareamento ativa.');
    }
    this._emitUpdate({
      phase: 'stopping',
      percent: 60,
      message: 'Salvando sessão Steam + autorização Steam Link e certificados Sunshine no Google Drive...',
    });

    closeExistingSteamLinkIfAny();
    closeExistingSteamLinkIfAny();
    if (this._moonlightProc) {
      try { this._moonlightProc.kill(); } catch { /* ignore */ }
      this._moonlightProc = null;
    }

    const { stdout } = await runRemoteSshCommand(
      this.state.tailscaleIp,
      '/opt/cloud-gaming/scripts/save-auth-state.sh',
      { timeoutMs: 240000 }
    );

    await this.stopSession({ saveProgress: false });
    return { ok: true, output: stdout };
  }

  /**
   * Etapa 5: Fecha Moonlight (se aberto), executa shutdown.sh via SSH para salvar saves/shaders
   * no Google Drive e destroi imediatamente a instancia na API da Vast.ai.
   */
  async stopSession({ saveProgress = true } = {}) {
    this._abortRequested = true;
    const instanceId = this.state.instanceId;
    const tailscaleIp = this.state.tailscaleIp;
    const cfg = loadConfig();

    closeExistingSteamLinkIfAny();
    if (this._moonlightProc) {
      try { this._moonlightProc.kill(); } catch { /* ignore */ }
      this._moonlightProc = null;
    }

    if (!instanceId) {
      this._stopCostTicker();
      this.resetState();
      this._emitUpdate();
      return { destroyed: false };
    }

    this._emitUpdate({
      phase: 'stopping',
      percent: 50,
      message: saveProgress
        ? 'Fechando Steam de forma limpa e salvando progresso (saves + shaders) no Google Drive...'
        : 'Destruindo instância imediatamente na Vast.ai...',
    });

    let backupWarning = null;
    if (saveProgress && tailscaleIp && !this.state.setupMode) {
      try {
        await runRemoteSshCommand(
          tailscaleIp,
          '/opt/cloud-gaming/scripts/shutdown.sh',
          { timeoutMs: 180000 }
        );
      } catch (err) {
        backupWarning = `Aviso no backup via SSH: ${err.stderr || err.message}`;
      }
    }

    this._emitUpdate({
      percent: 85,
      message: `Destruindo instância #${instanceId} na Vast.ai para encerrar a cobrança...`,
    });

    const vast = new VastApiClient(cfg.VAST_API_KEY);
    await vast.destroyInstance(instanceId);

    this._stopCostTicker();
    const finalSummary = backupWarning
      ? `Instância #${instanceId} destruída (cobrança encerrada). ${backupWarning}`
      : `Sessão encerrada com sucesso! Saves salvos no Google Drive e instância #${instanceId} destruída.`;

    this.resetState();
    this._emitUpdate({
      phase: 'idle',
      percent: 0,
      message: finalSummary,
    });

    return { destroyed: true, backupWarning };
  }
}

module.exports = { SessionManager };
