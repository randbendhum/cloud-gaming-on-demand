'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const {
  loadConfig,
  saveConfig,
  resolveExecutablePaths,
  ensureSshKeyPair,
} = require('./config-store');
const { VastApiClient, calculateRequiredDiskGb } = require('./vast-api');
const { getCatalog, checkCloudAuthState, resolveRcloneConfigPath, deleteCloudGame, updateCloudGameProfile } = require('./rclone-service');
const { analyzeSteamGameRequirements } = require('./game-profile-advisor');
const { getTailscaleStatus } = require('./tailscale-service');
const { listInstalledSteamGames, packAndUploadSteamGame } = require('./game-packer');
const { SessionManager } = require('./session-manager');
const { ensurePortableSteamLink } = require('./steam-remote-service');
const {
  isPackerConfigured,
  deployPackerServer,
  checkPackerHealth,
  openSteamAuthTerminal,
  packGameOnRemoteServer,
} = require('./packer-remote-service');

const isSmokeTest = process.argv.includes('--smoke-test');
const screenshotFlagIdx = process.argv.indexOf('--screenshots-dir');
const screenshotsDir = screenshotFlagIdx >= 0 ? process.argv[screenshotFlagIdx + 1] : null;
const sessionManager = new SessionManager();
let mainWindow = null;
let isQuittingAfterCleanup = false;

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1260,
    height: 820,
    minWidth: 980,
    minHeight: 680,
    backgroundColor: '#0b0f19',
    title: 'Cloud Gaming Sob Demanda',
    autoHideMenuBar: true,
    show: !(isSmokeTest || screenshotsDir),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      paintWhenInitiallyHidden: true,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  sessionManager.on('update', (state) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('session:update', state);
    }
  });

  // Protecao contra fechamento acidental da janela com GPU alugada ativa!
  mainWindow.on('close', async (event) => {
    if (isQuittingAfterCleanup || !sessionManager.hasActiveInstance()) {
      return;
    }

    event.preventDefault();
    const choice = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      buttons: [
        'Salvar Progresso, Destruir VM e Sair',
        'Destruir VM Imediatamente (Sem Backup) e Sair',
        'Cancelar (Continuar Jogando)',
      ],
      defaultId: 0,
      cancelId: 2,
      title: 'Instância GPU Ativa na Vast.ai',
      message: 'Há uma máquina com GPU alugada em execução neste momento!',
      detail: 'Deseja salvar seus saves no Google Drive e destruir a VM antes de fechar o aplicativo?',
    });

    if (choice.response === 2) return;

    try {
      await sessionManager.stopSession({ saveProgress: choice.response === 0 });
    } catch (err) {
      await dialog.showMessageBox(mainWindow, {
        type: 'error',
        title: 'Erro ao destruir instância',
        message: `Não foi possível confirmar a destruição automática: ${err.message}\nVerifique o painel da Vast.ai (o watchdog interno também destruirá em 15 min).`,
      });
    }

    isQuittingAfterCleanup = true;
    app.quit();
  });

  if (isSmokeTest || screenshotsDir) {
    mainWindow.webContents.once('did-finish-load', async () => {
      try {
        await new Promise((r) => setTimeout(r, 1200));
        const title = await mainWindow.webContents.executeJavaScript('document.title');
        const hasApi = await mainWindow.webContents.executeJavaScript('typeof window.cloudGaming === "object"');

        if (screenshotsDir) {
          fs.mkdirSync(screenshotsDir, { recursive: true });
          const tabs = ['library', 'packer', 'diagnostics', 'settings'];
          for (const tab of tabs) {
            await mainWindow.webContents.executeJavaScript(`switchTab("${tab}")`);
            await new Promise((r) => setTimeout(r, 400));
            const img = await mainWindow.webContents.capturePage();
            fs.writeFileSync(path.join(screenshotsDir, `ui-${tab}.png`), img.toPNG());
          }
        }

        console.log(JSON.stringify({ smokeTest: 'ok', title, hasApi, screenshotsSaved: Boolean(screenshotsDir) }));
        app.exit(0);
      } catch (err) {
        console.error('Smoke test failed:', err);
        app.exit(1);
      }
    });
  }
}

async function runEnvironmentDiagnostics() {
  const cfg = loadConfig();
  const bins = resolveExecutablePaths(cfg);
  const rcloneConf = await resolveRcloneConfigPath(cfg).catch(() => null);

  let tailscaleRunning = false;
  let tailscaleSelfIp = null;
  if (bins.tailscaleBin) {
    try {
      const ts = await getTailscaleStatus(cfg);
      tailscaleRunning = ts.BackendState === 'Running';
      tailscaleSelfIp = (ts.Self?.TailscaleIPs || [])[0] || null;
    } catch {
      tailscaleRunning = false;
    }
  }

  let sshReady = false;
  try {
    ensureSshKeyPair();
    sshReady = Boolean(bins.sshBin);
  } catch {
    sshReady = false;
  }

  const cloudAuth = await checkCloudAuthState(cfg).catch(() => ({
    rcloneReady: false,
    sunshinePaired: false,
    steamLogged: false,
  }));

  let vastAccount = null;
  let activeVastInstances = [];
  if (cfg.VAST_API_KEY) {
    const vast = new VastApiClient(cfg.VAST_API_KEY);
    try {
      const info = await vast.getAccountInfo();
      vastAccount = {
        credit: Number(info.credit ?? info.balance ?? 0),
        email: info.email || '',
      };
      activeVastInstances = await vast.listInstances();
    } catch (err) {
      vastAccount = { error: err.message };
    }
  }

  return {
    executables: bins,
    rcloneConfPath: rcloneConf,
    tailscaleRunning,
    tailscaleSelfIp,
    sshReady,
    cloudAuth,
    vastAccount,
    activeVastInstances: activeVastInstances.map((i) => ({
      id: i.id,
      gpu_name: i.gpu_name,
      dph_total: i.dph_total,
      actual_status: i.actual_status || i.cur_state,
      label: i.label,
    })),
    keysConfigured: {
      vastApiKey: Boolean(cfg.VAST_API_KEY),
      tailscaleAuthKey: Boolean(cfg.TAILSCALE_AUTH_KEY),
      dockerImageConfigured: Boolean(cfg.DOCKER_IMAGE && !cfg.DOCKER_IMAGE.includes('seu-usuario')),
    },
  };
}

function registerIpcHandlers() {
  ipcMain.handle('config:get', () => loadConfig());
  ipcMain.handle('config:save', (_e, updates) => saveConfig(updates));

  ipcMain.handle('diagnostics:run', () => runEnvironmentDiagnostics());

  ipcMain.handle('catalog:list', async () => {
    const cfg = loadConfig();
    const { rcloneBin } = resolveExecutablePaths(cfg);
    if (!rcloneBin) return [];
    const games = await getCatalog(cfg);
    // Enriquece cada jogo com a analise automatica de requisitos oficiais da Steam (em cache local)
    const enriched = await Promise.all(
      games.map(async (g) => {
        const advice = await analyzeSteamGameRequirements(g.appid).catch(() => null);
        return {
          ...g,
          hardware_profile: g.hardware_profile || 'auto',
          recommended_profile: advice?.profile || 'balanced',
          profile_reason: g.profile_reason || advice?.reason || '',
        };
      })
    );
    return enriched;
  });

  ipcMain.handle('catalog:set-profile', async (_e, { appId, hardwareProfile } = {}) => {
    const cfg = loadConfig();
    const advice = await analyzeSteamGameRequirements(appId).catch(() => null);
    return updateCloudGameProfile(appId, hardwareProfile || 'auto', {
      autoReason: advice?.reason || null,
      cfg,
    });
  });

  ipcMain.handle('vast:preview-offer', async (_e, { hardwareProfile = 'auto', sizeGb = 15, appId = null } = {}) => {
    const cfg = loadConfig();
    if (!cfg.VAST_API_KEY) throw new Error('Configure sua VAST_API_KEY nas Configurações primeiro.');
    let resolved = String(hardwareProfile || cfg.DEFAULT_HARDWARE_PROFILE || 'auto').toLowerCase();
    let reason = '';
    if (resolved === 'auto') {
      if (appId) {
        const advice = await analyzeSteamGameRequirements(appId).catch(() => null);
        resolved = advice?.profile || 'cpu_focus';
        reason = advice?.reason || '';
      } else {
        resolved = 'cpu_focus';
      }
    }
    const maxDph = Number(cfg.MAX_DPH_USD || 0.10);
    const requireKvm = String(cfg.REQUIRE_KVM_MODE || 'false').toLowerCase() === 'true';
    const requiredDiskGb = calculateRequiredDiskGb(sizeGb);
    const vast = new VastApiClient(cfg.VAST_API_KEY);
    const offers = await vast.searchApprovedOffers({
      requiredDiskGb,
      maxDph,
      requireKvm,
      hardwareProfile: resolved,
    });
    return {
      profile: resolved,
      reason,
      maxDph,
      totalFound: offers.length,
      top: offers.slice(0, 3).map((o) => ({
        id: o.id,
        gpu_name: o.gpu_name,
        gpuFamily: o.gpuFamily,
        cpu_name: o.cpu_name || 'CPU',
        cpuTier: o.cpuTier,
        cpuCores: Math.round(o.cpu_cores_effective || 0),
        cpuGhz: o.cpu_ghz ? Number(o.cpu_ghz).toFixed(1) : '',
        cpuRamGb: o.cpuRamGb,
        geolocation: o.geolocation || '',
        effectiveDph: o.effectiveDph,
        rankScore: o.rankScore,
      })),
    };
  });

  ipcMain.handle('local-steam:list', () => listInstalledSteamGames(loadConfig()));

  ipcMain.handle('local-steam:pack', async (_e, appId) => {
    const cfg = loadConfig();
    const sendProgress = (progress) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('pack:progress', { appId, ...progress });
      }
    };

    // Com servidor Oracle configurado, o empacotamento roda la (nao usa CPU/disco/upload do seu PC)
    if (isPackerConfigured(cfg)) {
      return packGameOnRemoteServer(appId, { platform: 'auto', cfg, onProgress: sendProgress });
    }
    return packAndUploadSteamGame(appId, { cfg, onProgress: sendProgress });
  });

  ipcMain.handle('packer:cloud-install', async (_e, { appId, platform } = {}) => {
    const cfg = loadConfig();
    if (!isPackerConfigured(cfg)) {
      throw new Error('Configure o Servidor de Empacotamento (Oracle) em Configurações primeiro.');
    }
    return packGameOnRemoteServer(appId, {
      platform: platform || 'auto',
      cfg,
      onProgress: (progress) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('pack:progress', { appId, ...progress });
        }
      },
    });
  });

  ipcMain.handle('packer:health', () => checkPackerHealth(loadConfig()));
  ipcMain.handle('packer:deploy', async () => {
    await deployPackerServer(loadConfig());
    return checkPackerHealth(loadConfig());
  });
  ipcMain.handle('packer:steam-auth', () => openSteamAuthTerminal(loadConfig()));

  ipcMain.handle('catalog:delete', async (_e, { appId, deleteSaves } = {}) => {
    if (sessionManager.hasActiveInstance() && String(sessionManager.getState().game?.appid) === String(appId)) {
      throw new Error('Este jogo está em uso na sessão atual. Encerre a sessão antes de apagá-lo.');
    }
    return deleteCloudGame(appId, { deleteSaves: Boolean(deleteSaves), cfg: loadConfig() });
  });

  ipcMain.handle('session:get-state', () => sessionManager.getState());

  ipcMain.handle('session:start', (_e, payload) => sessionManager.startSession(payload));

  ipcMain.handle('session:stop', (_e, payload) => sessionManager.stopSession(payload));

  ipcMain.handle('setup:auto-pair', () => sessionManager.runAutoPairInSetup());
  ipcMain.handle('setup:open-desktop', () => sessionManager.openDesktopInSetup());
  ipcMain.handle('setup:pair-steamlink', () => sessionManager.openSteamLinkInSetup());
  ipcMain.handle('setup:save-state', () => sessionManager.saveAuthStateAndDestroy());
  ipcMain.handle('steamlink:ensure', () => ensurePortableSteamLink(loadConfig()));

  ipcMain.handle('vast:destroy-orphan', async (_e, instanceId) => {
    const cfg = loadConfig();
    const vast = new VastApiClient(cfg.VAST_API_KEY);
    return vast.destroyInstance(instanceId);
  });

  ipcMain.handle('shell:open-external', (_e, url) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      return shell.openExternal(url);
    }
    return false;
  });
}

app.whenReady().then(() => {
  registerIpcHandlers();
  createMainWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
