'use strict';

/* global window, document, confirm */

const api = window.cloudGaming;

let currentConfig = {};
let cloudCatalog = [];
let sessionState = { phase: 'idle' };

function showToast(msg, type = 'info') {
  const container = document.getElementById('toastContainer');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => el.remove(), 5500);
}

function formatDuration(totalSec) {
  const s = Math.max(0, Number(totalSec) || 0);
  const hh = String(Math.floor(s / 3600)).padStart(2, '0');
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function switchTab(tabId) {
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabId);
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tab-${tabId}`);
  });
}

function setPill(id, text, level) {
  const el = document.getElementById(id);
  el.textContent = text;
  el.className = `pill ${level || ''}`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* =========================================================================
   1. CONFIGURACOES
   ========================================================================= */
const TEXT_CFG_KEYS = [
  'VAST_API_KEY',
  'TAILSCALE_AUTH_KEY',
  'DOCKER_IMAGE',
  'RCLONE_REMOTE',
  'MAX_DPH_USD',
  'DEFAULT_HARDWARE_PROFILE',
  'STREAM_ENGINE',
  'STREAM_RESOLUTION',
  'STREAM_FPS',
  'STREAM_BITRATE_KBPS',
  'IDLE_TIMEOUT_MINUTES',
  'USD_TO_BRL',
  'STEAM_INSTALL_PATH',
  'PACKER_SSH_HOST',
  'PACKER_SSH_USER',
  'PACKER_SSH_KEY_PATH',
  'PACKER_STEAM_USER',
];

const BOOL_CFG_KEYS = [
  'STREAM_FULLSCREEN',
  'BIG_PICTURE_MODE',
  'REQUIRE_KVM_MODE',
];

async function loadSettingsIntoForm() {
  currentConfig = await api.getConfig();
  for (const key of TEXT_CFG_KEYS) {
    const el = document.getElementById(`cfg_${key}`);
    if (el) el.value = currentConfig[key] ?? '';
  }
  for (const key of BOOL_CFG_KEYS) {
    const el = document.getElementById(`cfg_${key}`);
    if (el) el.checked = String(currentConfig[key] || 'false').toLowerCase() === 'true';
  }

  document.getElementById('quickKvmToggle').checked =
    String(currentConfig.REQUIRE_KVM_MODE || 'false').toLowerCase() === 'true';

  const quickProfile = document.getElementById('quickProfileSelect');
  if (quickProfile) {
    quickProfile.value = currentConfig.DEFAULT_HARDWARE_PROFILE || 'auto';
  }

  const quickEngine = document.getElementById('quickEngineSelect');
  if (quickEngine) {
    quickEngine.value = currentConfig.STREAM_ENGINE || 'steam_link';
  }

  const maxDph = Number(currentConfig.MAX_DPH_USD || 0.10).toFixed(2).replace('.', ',');
  document.getElementById('budgetPill').textContent = `Teto: US$ ${maxDph}/h`;
}

/* =========================================================================
   2. DIAGNOSTICO & INSTANCIAS ORFAS
   ========================================================================= */
async function refreshDiagnostics() {
  try {
    const diag = await api.runDiagnostics();

    // Topbar pills
    if (diag.vastAccount && typeof diag.vastAccount.credit === 'number') {
      const credit = diag.vastAccount.credit;
      setPill('pillVastBalance', `Saldo Vast.ai: US$ ${credit.toFixed(2)}`, credit > 0.25 ? 'ok' : 'warn');
    } else if (diag.vastAccount?.error) {
      setPill('pillVastBalance', 'Vast.ai: chave inválida', 'bad');
    } else {
      setPill('pillVastBalance', 'Vast.ai: sem chave', 'warn');
    }

    if (diag.tailscaleRunning) {
      setPill('pillTailscale', `Tailscale: ${diag.tailscaleSelfIp || 'ativo'}`, 'ok');
    } else {
      setPill('pillTailscale', 'Tailscale: desconectado', 'bad');
    }

    setPill(
      'pillZeroPin',
      diag.cloudAuth?.sunshinePaired ? 'Zero-PIN: ativo' : 'Zero-PIN: pendente',
      diag.cloudAuth?.sunshinePaired ? 'ok' : 'warn'
    );

    setPill(
      'pillZeroLogin',
      diag.cloudAuth?.steamLogged ? 'Steam: Zero-Login ativo' : 'Steam: login pendente',
      diag.cloudAuth?.steamLogged ? 'ok' : 'warn'
    );

    // Verificar instancias orfas na Vast.ai (que nao pertencem a sessao ativa atual)
    const orphans = (diag.activeVastInstances || []).filter(
      (inst) => Number(inst.id) !== Number(sessionState.instanceId || -1)
    );
    const orphanBanner = document.getElementById('orphanBanner');
    if (orphans.length > 0) {
      orphanBanner.classList.remove('hidden');
      document.getElementById('orphanDetails').textContent = orphans
        .map((o) => `#${o.id} (${o.gpu_name || 'GPU'} - US$ ${Number(o.dph_total || 0).toFixed(3)}/h [${o.actual_status}])`)
        .join(' | ');

      const actionsEl = document.getElementById('orphanActions');
      actionsEl.innerHTML = '';
      for (const o of orphans) {
        const btn = document.createElement('button');
        btn.className = 'btn btn-danger btn-sm';
        btn.textContent = `Destruir #${o.id} Agora`;
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            await api.destroyOrphanInstance(o.id);
            showToast(`Instância #${o.id} destruída com sucesso!`, 'success');
            await refreshDiagnostics();
          } catch (err) {
            showToast(err.message, 'error');
            btn.disabled = false;
          }
        });
        actionsEl.appendChild(btn);
      }
    } else {
      orphanBanner.classList.add('hidden');
    }

    // Checklist da aba Diagnostico
    const items = [
      {
        title: 'Tailscale (Rede Mesh P2P)',
        ok: diag.tailscaleRunning,
        detail: diag.tailscaleRunning
          ? `Conectado (${diag.tailscaleSelfIp})`
          : (diag.executables.tailscaleBin ? 'Instalado, porém desconectado. Abra o Tailscale.' : 'Não encontrado'),
      },
      {
        title: 'rclone (Google Drive 5 TB)',
        ok: Boolean(diag.executables.rcloneBin && diag.rcloneConfPath),
        warn: Boolean(diag.executables.rcloneBin && !diag.rcloneConfPath),
        detail: !diag.executables.rcloneBin
          ? 'Pendente: winget install Rclone.Rclone'
          : (diag.rcloneConfPath ? `Config: ${diag.rcloneConfPath}` : 'Falta executar: rclone config'),
      },
      {
        title: 'Steam Link (UDP Valve SDR)',
        ok: Boolean(diag.executables.steamLinkBin),
        warn: !diag.executables.steamLinkBin,
        detail: diag.executables.steamLinkBin || 'Baixado automaticamente na 1ª conexão (portátil sem UAC)',
      },
      {
        title: 'Moonlight Client (UDP Direto)',
        ok: Boolean(diag.executables.moonlightBin),
        detail: diag.executables.moonlightBin || 'Pendente: winget install MoonlightGameStreamingProject.Moonlight',
      },
      {
        title: 'Compactador tar + zstd Nativo',
        ok: Boolean(diag.executables.tarBin),
        detail: diag.executables.tarBin || 'tar.exe não encontrado',
      },
      {
        title: 'Túnel OpenSSH + Chave Ed25519',
        ok: diag.sshReady,
        detail: diag.sshReady ? 'Par de chaves automático pronto' : 'ssh.exe / ssh-keygen.exe indisponível',
      },
      {
        title: 'Credenciais (.env)',
        ok: diag.keysConfigured.vastApiKey && diag.keysConfigured.tailscaleAuthKey && diag.keysConfigured.dockerImageConfigured,
        detail: `VastKey: ${diag.keysConfigured.vastApiKey ? 'OK' : 'Falta'} | TailscaleKey: ${diag.keysConfigured.tailscaleAuthKey ? 'OK' : 'Falta'} | Imagem GHCR: ${diag.keysConfigured.dockerImageConfigured ? 'OK' : 'Padrão'}`,
      },
      {
        title: 'Certificado Zero-PIN (Sunshine)',
        ok: diag.cloudAuth?.sunshinePaired,
        warn: !diag.cloudAuth?.sunshinePaired,
        detail: diag.cloudAuth?.sunshinePaired
          ? 'sunshine_state.json presente no Google Drive'
          : 'Execute o Pareamento Inicial abaixo uma única vez',
      },
      {
        title: 'Sessão Zero-Login (Steam)',
        ok: diag.cloudAuth?.steamLogged,
        warn: !diag.cloudAuth?.steamLogged,
        detail: diag.cloudAuth?.steamLogged
          ? 'steam_auth.tar.zst presente no Google Drive'
          : 'Será salvo junto no Pareamento Inicial',
      },
    ];

    const grid = document.getElementById('diagChecklist');
    grid.innerHTML = items
      .map((it) => {
        const cls = it.ok ? 'ok' : (it.warn ? 'warn' : 'bad');
        const icon = it.ok ? '✅' : (it.warn ? '⚠️' : '❌');
        return `
          <div class="diag-item ${cls}">
            <strong>${icon} ${escapeHtml(it.title)}</strong>
            <small>${escapeHtml(it.detail)}</small>
          </div>
        `;
      })
      .join('');
  } catch (err) {
    showToast(`Erro no diagnóstico: ${err.message}`, 'error');
  }
}

/* =========================================================================
   3. CATALOGO NA NUVEM (ETAPA 1 & 2)
   ========================================================================= */
async function refreshCloudCatalog() {
  const grid = document.getElementById('catalogGrid');
  const empty = document.getElementById('catalogEmpty');

  try {
    cloudCatalog = await api.listCloudCatalog();
  } catch (err) {
    cloudCatalog = [];
    // Nao exibe erro intrusivo na primeira abertura se o rclone ainda nao estiver instalado
    console.warn('Catalogo indisponivel:', err.message);
  }

  if (!cloudCatalog || cloudCatalog.length === 0) {
    grid.innerHTML = '';
    empty.classList.remove('hidden');
    return;
  }

  empty.classList.add('hidden');
  const busy = !['idle', 'error'].includes(sessionState.phase);

  const profileNames = {
    cpu_focus: '🧠 Foco CPU',
    balanced: '⚖️ Equilibrado',
    gpu_focus: '🎨 Foco GPU',
    economy: '💰 Econômico',
  };

  grid.innerHTML = cloudCatalog
    .map((game) => {
      const sizeGb = Number(game.size_gb || 0).toFixed(1);
      const diskReq = Math.max(30, Math.ceil(Number(game.size_gb || 0) * 1.4 + 25));
      const platformLabel = game.platform === 'linux_native'
        ? '🐧 Linux nativo'
        : (game.platform === 'windows_proton' ? '🪟 Windows (Proton)' : '');
      const savedProf = game.hardware_profile || 'auto';
      const recProf = game.recommended_profile || 'balanced';
      const recLabel = profileNames[recProf] || recProf;
      const reasonText = game.profile_reason || '';
      return `
        <article class="game-card">
          <div class="game-cover-wrap">
            <img src="${escapeHtml(game.cover_url || '')}" alt="${escapeHtml(game.name)}" loading="lazy"
                 onerror="this.style.opacity='0.15'" />
            <span class="game-size-badge">${sizeGb} GB</span>
          </div>
          <div class="game-body">
            <div>
              <div class="game-title">${escapeHtml(game.name)}</div>
              <div class="game-meta">AppID ${escapeHtml(game.appid)} • Disco VM: ${diskReq} GB${platformLabel ? ` • ${platformLabel}` : ''}</div>
            </div>
            <div class="game-profile-picker">
              <select class="game-profile-select" data-appid="${escapeHtml(game.appid)}" ${busy ? 'disabled' : ''}>
                <option value="auto" ${savedProf === 'auto' ? 'selected' : ''}>🤖 Auto (${escapeHtml(recLabel)})</option>
                <option value="cpu_focus" ${savedProf === 'cpu_focus' ? 'selected' : ''}>🧠 Foco CPU (GTX + RTX)</option>
                <option value="balanced" ${savedProf === 'balanced' ? 'selected' : ''}>⚖️ Equilibrado</option>
                <option value="gpu_focus" ${savedProf === 'gpu_focus' ? 'selected' : ''}>🎨 Foco GPU (Só RTX)</option>
                <option value="economy" ${savedProf === 'economy' ? 'selected' : ''}>💰 Econômico (GTX/Quadro)</option>
              </select>
              ${reasonText ? `<div class="game-profile-reason" title="${escapeHtml(reasonText)}">${escapeHtml(reasonText)}</div>` : ''}
            </div>
            <button class="btn btn-primary btn-play" data-appid="${escapeHtml(game.appid)}" ${busy ? 'disabled' : ''}>
              ▶ Conectar (1 Clique)
            </button>
            <button class="btn btn-danger btn-sm btn-delete-game" data-appid="${escapeHtml(game.appid)}" data-name="${escapeHtml(game.name)}" ${busy ? 'disabled' : ''}>
              🗑️ Apagar do Drive
            </button>
          </div>
        </article>
      `;
    })
    .join('');

  grid.querySelectorAll('.game-profile-select').forEach((sel) => {
    sel.addEventListener('change', async () => {
      const appId = sel.dataset.appid;
      const profile = sel.value;
      const g = cloudCatalog.find((x) => String(x.appid) === String(appId));
      if (g) g.hardware_profile = profile;
      try {
        await api.setCloudGameProfile({ appId, hardwareProfile: profile });
        showToast(`Perfil de "${g?.name || appId}" salvo: ${profile === 'auto' ? 'Automático (Requisitos Steam)' : (profileNames[profile] || profile)}`, 'success');
      } catch (err) {
        showToast(`Erro ao salvar perfil: ${err.message}`, 'error');
      }
    });
  });

  grid.querySelectorAll('.btn-delete-game').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const name = btn.dataset.name || btn.dataset.appid;
      if (!confirm(`Apagar "${name}" do Google Drive? O pacote do jogo será removido (os saves são mantidos).`)) return;
      const alsoSaves = confirm('Deseja apagar TAMBÉM os saves deste jogo na nuvem?\n\nOK = apagar saves também\nCancelar = manter os saves');
      btn.disabled = true;
      try {
        await api.deleteCloudGame({ appId: btn.dataset.appid, deleteSaves: alsoSaves });
        showToast(`"${name}" apagado do Google Drive.`, 'success');
        await refreshCloudCatalog();
        await refreshLocalSteamGames();
      } catch (err) {
        showToast(err.message, 'error');
        btn.disabled = false;
      }
    });
  });

  grid.querySelectorAll('.btn-play').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const game = cloudCatalog.find((g) => String(g.appid) === String(btn.dataset.appid));
      if (!game) return;
      const overrideKvm = document.getElementById('quickKvmToggle').checked;
      const sel = grid.querySelector(`.game-profile-select[data-appid="${btn.dataset.appid}"]`);
      const hardwareProfile = sel ? sel.value : (game.hardware_profile || 'auto');
      try {
        await api.startSession({ game, setupMode: false, overrideKvm, hardwareProfile });
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

/* =========================================================================
   4. EMPACOTADOR DE JOGOS LOCAIS STEAM (SECAO 4)
   ========================================================================= */
async function refreshLocalSteamGames() {
  const listEl = document.getElementById('localSteamList');
  try {
    const games = await api.listLocalSteamGames();
    if (!games || games.length === 0) {
      listEl.innerHTML = `
        <div class="card">
          <p>Nenhum jogo instalado foi localizado automaticamente na Steam local deste computador.
          Verifique o caminho da Steam na aba <strong>Configurações</strong> ou informe o AppID manualmente acima.</p>
        </div>
      `;
      return;
    }

    listEl.innerHTML = games
      .map((g) => {
        const alreadyInCloud = cloudCatalog.some((c) => String(c.appid) === String(g.appid));
        return `
          <div class="local-game-row">
            <div class="local-game-info">
              <strong>${escapeHtml(g.name)} ${alreadyInCloud ? '☁️' : ''}</strong>
              <span>AppID: ${escapeHtml(g.appid)} • Tamanho: ${g.sizeGb} GB • Pasta: ${escapeHtml(g.gameCommonDir)}</span>
            </div>
            <button class="btn ${alreadyInCloud ? 'btn-secondary' : 'btn-primary'} btn-pack-game" data-appid="${escapeHtml(g.appid)}">
              ${alreadyInCloud ? '↻ Reempacotar & Atualizar' : '📦 Empacotar & Enviar'}
            </button>
          </div>
        `;
      })
      .join('');

    listEl.querySelectorAll('.btn-pack-game').forEach((btn) => {
      btn.addEventListener('click', () => triggerPackGame(btn.dataset.appid));
    });
  } catch (err) {
    listEl.innerHTML = `<div class="card"><p>Erro ao listar Steam local: ${escapeHtml(err.message)}</p></div>`;
  }
}

async function triggerPackGame(appId) {
  if (!appId) return;
  const card = document.getElementById('packProgressCard');
  card.classList.remove('hidden');
  document.getElementById('packProgressTitle').textContent = `Preparando pacote do AppID ${appId}...`;
  document.getElementById('packProgressPct').textContent = '0%';
  document.getElementById('packProgressFill').style.width = '0%';

  setPackButtonsDisabled(true);

  try {
    const rec = await api.packLocalGame(appId);
    showToast(`"${rec.name}" publicado no Google Drive com sucesso!`, 'success');
    await refreshCloudCatalog();
    await refreshLocalSteamGames();
  } catch (err) {
    showToast(err.message, 'error');
    document.getElementById('packProgressMsg').textContent = `Erro: ${err.message}`;
  } finally {
    setPackButtonsDisabled(false);
  }
}

function setPackButtonsDisabled(disabled) {
  document
    .querySelectorAll('.btn-pack-game, #btnPackManual, #btnCloudInstall')
    .forEach((b) => { b.disabled = disabled; });
}

async function triggerCloudInstall() {
  const appId = document.getElementById('inputCloudAppId').value.trim();
  if (!/^\d+$/.test(appId)) {
    showToast('Informe um AppID numérico válido da Steam (ex.: 529340).', 'error');
    return;
  }
  const platform = document.getElementById('selectCloudPlatform').value;
  const card = document.getElementById('packProgressCard');
  card.classList.remove('hidden');
  document.getElementById('packProgressTitle').textContent = `Servidor Oracle empacotando AppID ${appId}...`;
  document.getElementById('packProgressPct').textContent = '0%';
  document.getElementById('packProgressFill').style.width = '0%';
  document.getElementById('packProgressMsg').textContent = 'Enviando requisição ao servidor...';
  setPackButtonsDisabled(true);

  try {
    const rec = await api.cloudInstallGame({ appId, platform });
    showToast(`"${rec.name}" está pronto no Google Drive!`, 'success');
    await refreshCloudCatalog();
  } catch (err) {
    showToast(err.message, 'error');
    document.getElementById('packProgressMsg').textContent = `Erro: ${err.message}`;
  } finally {
    setPackButtonsDisabled(false);
  }
}

async function refreshPackerStatus() {
  const el = document.getElementById('packerStatusLine');
  if (!el) return;
  try {
    const h = await api.packerHealth();
    if (!h.configured) {
      el.textContent = '⚠️ Servidor de empacotamento não configurado (Configurações → Servidor de Empacotamento). O empacotamento usará o seu PC.';
      el.className = 'packer-status warn';
    } else if (!h.reachable) {
      el.textContent = `❌ Servidor ${h.host} inacessível: ${h.error || 'sem resposta SSH'}`;
      el.className = 'packer-status bad';
    } else if (!h.steamcmd || !h.rclone) {
      el.textContent = `⚠️ Servidor ${h.host} online, mas faltam componentes (steamcmd/rclone).`;
      el.className = 'packer-status warn';
    } else if (!h.steamAuthorized) {
      el.textContent = `⚠️ Servidor ${h.host} online (${h.diskFreeGb} GB livres). Falta autorizar a Steam: clique em "Autorizar Steam no Servidor".`;
      el.className = 'packer-status warn';
    } else {
      el.textContent = `✅ Servidor ${h.host} pronto • Steam: ${h.steamUserAuthorized} • ${h.diskFreeGb} GB livres`;
      el.className = 'packer-status ok';
    }
  } catch (err) {
    el.textContent = `Erro ao consultar servidor: ${err.message}`;
    el.className = 'packer-status bad';
  }
}

/* =========================================================================
   5. ATUALIZACAO EM TEMPO REAL DO DOCK DE SESSAO
   ========================================================================= */
function renderSessionDock(state) {
  sessionState = state || { phase: 'idle' };
  const dock = document.getElementById('sessionDock');
  const setupBar = document.getElementById('setupWizardBar');

  if (sessionState.phase === 'idle' && !sessionState.instanceId) {
    // Mantem visivel brevemente somente se houver mensagem de conclusao recente?
    // Melhor esconder o dock pesado e exibir notificacao limpa:
    dock.classList.add('hidden');
    document.querySelectorAll('.btn-play').forEach((b) => { b.disabled = false; });
    return;
  }

  dock.classList.remove('hidden');
  document.querySelectorAll('.btn-play').forEach((b) => {
    b.disabled = !['idle', 'error'].includes(sessionState.phase);
  });

  const streamingLabel = sessionState.streamEngine === 'moonlight'
    ? 'EM TRANSMISSÃO (MOONLIGHT UDP)'
    : 'EM TRANSMISSÃO (STEAM REMOTE PLAY)';

  const phaseLabels = {
    searching: 'BUSCANDO GPU MENOR PING',
    provisioning: 'ALOCANDO VAST.AI',
    tailscale: 'CONECTANDO REDE UDP',
    booting: 'PREPARANDO JOGO',
    setup_ready: 'MODO PAREAMENTO PRONTO',
    streaming: streamingLabel,
    stopping: 'ENCERRANDO & BACKUP',
    error: 'FALHA NA SESSÃO',
  };

  document.getElementById('sessionPhaseBadge').textContent =
    phaseLabels[sessionState.phase] || sessionState.phase.toUpperCase();

  document.getElementById('sessionTitle').textContent = sessionState.setupMode
    ? 'Pareamento Único (Zero-PIN Sunshine + Login Steam)'
    : (sessionState.game?.name || 'Sessão Cloud Gaming');

  document.getElementById('sessionMessage').textContent = sessionState.message || '';
  document.getElementById('sessionProgressFill').style.width = `${sessionState.percent || 0}%`;

  const geoSuffix = sessionState.offer?.geolocation ? ` • ${sessionState.offer.geolocation}` : '';
  const cpuShort = sessionState.offer?.cpu_name
    ? ` • ${String(sessionState.offer.cpu_name).replace(/Intel\(R\) Core\(TM\)\s*|AMD\s*|Processor|\d+-Core/gi, '').trim()}`
    : '';
  const ramShort = sessionState.offer?.cpuRamGb ? ` (${sessionState.offer.cpuRamGb} GB)` : '';
  document.getElementById('metricGpu').textContent =
    sessionState.offer?.gpu_name
      ? `${sessionState.offer.gpu_name}${cpuShort}${ramShort}${geoSuffix}${sessionState.instanceId ? ` (#${sessionState.instanceId})` : ''}`
      : '--';

  document.getElementById('metricRate').textContent = sessionState.offer?.effectiveDph
    ? `US$ ${Number(sessionState.offer.effectiveDph).toFixed(3)}/h`
    : 'US$ 0.000/h';

  document.getElementById('metricTimer').textContent = formatDuration(sessionState.elapsedSeconds || 0);

  const brl = Number(sessionState.accruedBrl || 0).toFixed(2).replace('.', ',');
  const usd = Number(sessionState.accruedUsd || 0).toFixed(4);
  document.getElementById('metricSpent').textContent = `R$ ${brl} (US$ ${usd})`;

  document.getElementById('sessionIpTag').textContent = sessionState.tailscaleIp
    ? `Tailscale P2P: ${sessionState.tailscaleIp} (${sessionState.tailscaleHostname})`
    : 'Rede P2P: aguardando túnel...';

  setupBar.classList.toggle('hidden', sessionState.phase !== 'setup_ready');

  const isStopping = sessionState.phase === 'stopping';
  const isDestroyedError = sessionState.phase === 'error' && !sessionState.instanceId;
  const stopBtn = document.getElementById('btnStopAndSave');
  const forceBtn = document.getElementById('btnForceDestroy');

  stopBtn.disabled = isStopping;
  stopBtn.textContent = isDestroyedError
    ? 'Fechar Aviso (VM já destruída)'
    : 'Desconectar (Salvar Saves & Destruir VM)';
  forceBtn.disabled = isStopping;
  forceBtn.classList.toggle('hidden', isDestroyedError);
}

/* =========================================================================
   6. INICIALIZACAO E EVENTOS DA INTERFACE
   ========================================================================= */
document.addEventListener('DOMContentLoaded', async () => {
  // Navegacao de abas
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  document.querySelectorAll('[data-goto-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.gotoTab));
  });

  // Seletor rapido de Motor de Transmissao na barra lateral
  document.getElementById('quickEngineSelect').addEventListener('change', async (e) => {
    const val = e.target.value;
    await api.saveConfig({ STREAM_ENGINE: val });
    const cfgEl = document.getElementById('cfg_STREAM_ENGINE');
    if (cfgEl) cfgEl.value = val;
    const names = {
      steam_link: 'Steam Remote Play (Steam Link — UDP Valve SDR)',
      moonlight: 'Moonlight (UDP Direto P1 Ultra-Low-Latency)',
      steam_native: 'Steam.exe Nativo (Mesma Conta)',
    };
    showToast(`Motor alterado para: ${names[val] || val}`);
  });

  // Seletor rapido de Perfil de Hardware na barra lateral + Previa ao vivo sem custo
  document.getElementById('quickProfileSelect').addEventListener('change', async (e) => {
    const val = e.target.value;
    await api.saveConfig({ DEFAULT_HARDWARE_PROFILE: val });
    const cfgEl = document.getElementById('cfg_DEFAULT_HARDWARE_PROFILE');
    if (cfgEl) cfgEl.value = val;
    showToast(`Perfil padrão alterado para: ${e.target.options[e.target.selectedIndex].text}`);
  });

  document.getElementById('btnPreviewBestRig').addEventListener('click', async () => {
    const btn = document.getElementById('btnPreviewBestRig');
    btn.disabled = true;
    btn.textContent = '🔎 Buscando...';
    try {
      const sel = document.getElementById('quickProfileSelect');
      const res = await api.previewBestOffer({ hardwareProfile: sel ? sel.value : 'auto', sizeGb: 18 });
      if (!res.top || res.top.length === 0) {
        showToast(`Nenhuma oferta no perfil "${res.profile}" dentro do seu teto de US$ ${res.maxDph.toFixed(2)}/h.`, 'error');
      } else {
        const b = res.top[0];
        const cpuClean = String(b.cpu_name || '').replace(/Intel\(R\) Core\(TM\)\s*|AMD\s*|Processor/gi, '').trim();
        showToast(
          `Melhor agora [${res.profile}]: ${b.gpu_name} + ${cpuClean} (${b.cpuCores}t, ${b.cpuRamGb} GB) • ${b.geolocation} • US$ ${Number(b.effectiveDph).toFixed(3)}/h (${res.totalFound} opções)`,
          'success'
        );
      }
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = '🔎 Ver Melhor Máquina Agora';
    }
  });

  // Servidor de empacotamento Oracle
  document.getElementById('btnCloudInstall').addEventListener('click', triggerCloudInstall);
  document.getElementById('btnPackerSteamAuth').addEventListener('click', async () => {
    try {
      await api.packerDeploy();
      await api.packerSteamAuth();
      showToast('Janela de autorização aberta: digite a senha da Steam e o código Steam Guard, depois "quit".', 'info');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
  document.getElementById('btnPackerDeploy').addEventListener('click', async () => {
    try {
      await api.packerDeploy();
      showToast('Scripts e credenciais atualizados no servidor Oracle.', 'success');
      await refreshPackerStatus();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Toggle rapido KVM na barra lateral salva imediatamente na config
  document.getElementById('quickKvmToggle').addEventListener('change', async (e) => {
    const val = e.target.checked ? 'true' : 'false';
    await api.saveConfig({ REQUIRE_KVM_MODE: val });
    document.getElementById('cfg_REQUIRE_KVM_MODE').checked = e.target.checked;
    showToast(
      e.target.checked
        ? 'Modo Controle Nativo (VM KVM) ativado.'
        : 'Modo Contêiner Docker Rápido ativado.'
    );
  });

  // Salvar formulario de configuracoes
  document.getElementById('settingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const updates = {};
    for (const key of TEXT_CFG_KEYS) {
      const el = document.getElementById(`cfg_${key}`);
      if (el) updates[key] = el.value.trim();
    }
    for (const key of BOOL_CFG_KEYS) {
      const el = document.getElementById(`cfg_${key}`);
      if (el) updates[key] = el.checked ? 'true' : 'false';
    }
    await api.saveConfig(updates);
    await loadSettingsIntoForm();
    document.getElementById('settingsSaveToast').textContent = '✓ Salvo com sucesso!';
    setTimeout(() => { document.getElementById('settingsSaveToast').textContent = ''; }, 3000);
    await refreshDiagnostics();
    await refreshCloudCatalog();
    await refreshLocalSteamGames();
  });

  // Botoes de atualizacao
  document.getElementById('btnRefreshAll').addEventListener('click', async () => {
    await refreshDiagnostics();
    await refreshCloudCatalog();
    await refreshLocalSteamGames();
    await refreshPackerStatus();
    showToast('Catálogo e status atualizados.');
  });
  document.getElementById('btnRunDiag').addEventListener('click', refreshDiagnostics);
  document.getElementById('btnRescanSteam').addEventListener('click', refreshLocalSteamGames);

  // Empacotamento manual por AppID
  document.getElementById('btnPackManual').addEventListener('click', () => {
    const appId = document.getElementById('inputManualAppId').value.trim();
    if (!/^\d+$/.test(appId)) {
      showToast('Informe um AppID numérico válido da Steam.', 'error');
      return;
    }
    triggerPackGame(appId);
  });

  // Controles de sessao e encerramento
  document.getElementById('btnStopAndSave').addEventListener('click', async () => {
    try {
      const res = await api.stopSession({ saveProgress: true });
      if (res?.destroyed) {
        showToast('Saves sincronizados e VM destruída na Vast.ai!', 'success');
      }
      await refreshDiagnostics();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btnForceDestroy').addEventListener('click', async () => {
    if (!confirm('Destruir a VM imediatamente SEM salvar os saves da partida atual?')) return;
    try {
      await api.stopSession({ saveProgress: false });
      showToast('VM destruída imediatamente (cobrança encerrada).', 'success');
      await refreshDiagnostics();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Assistente Fase 2 (Pareamento Inicial Zero-PIN + Login Steam)
  document.getElementById('btnStartSetupVm').addEventListener('click', async () => {
    try {
      await api.startSession({ setupMode: true });
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btnSetupAutoPair').addEventListener('click', async () => {
    try {
      await api.setupAutoPair();
      showToast('Pareamento Moonlight concluído com sucesso!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btnSetupOpenDesktop').addEventListener('click', async () => {
    try {
      await api.setupOpenDesktop();
      showToast('Abrindo área de trabalho remota. Escaneie o QR Code na janela da Steam!');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btnSetupPairSteamLink').addEventListener('click', async () => {
    try {
      await api.setupPairSteamLink();
      showToast('Steam Link aberto! Clique em "Pair Steam Link" na Steam remota e digite o PIN de 4 dígitos.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btnSetupSaveState').addEventListener('click', async () => {
    try {
      await api.setupSaveState();
      showToast('Zero-PIN e sessão Steam salvos no Google Drive e VM destruída!', 'success');
      await refreshDiagnostics();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Listeners IPC em tempo real
  api.onSessionUpdate((state) => renderSessionDock(state));
  api.onPackProgress((prog) => {
    document.getElementById('packProgressCard').classList.remove('hidden');
    document.getElementById('packProgressPct').textContent = `${prog.percent || 0}%`;
    document.getElementById('packProgressFill').style.width = `${prog.percent || 0}%`;
    document.getElementById('packProgressMsg').textContent = prog.message || '';
  });

  // Carregamento inicial
  await loadSettingsIntoForm();
  const initialSession = await api.getSessionState();
  renderSessionDock(initialSession);
  await refreshDiagnostics();
  await refreshCloudCatalog();
  await refreshLocalSteamGames();
  refreshPackerStatus();
});
