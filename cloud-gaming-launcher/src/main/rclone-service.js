'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFile, spawn } = require('node:child_process');
const { loadConfig, resolveExecutablePaths, MONOREPO_ROOT } = require('./config-store');

function execFileAsync(bin, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      {
        encoding: 'utf8',
        maxBuffer: 20 * 1024 * 1024,
        windowsHide: true,
        ...options,
      },
      (err, stdout, stderr) => {
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
          return;
        }
        resolve({ stdout, stderr });
      }
    );
  });
}

async function resolveRcloneConfigPath(cfg = loadConfig()) {
  if (cfg.RCLONE_CONFIG_PATH && fs.existsSync(cfg.RCLONE_CONFIG_PATH)) {
    return cfg.RCLONE_CONFIG_PATH;
  }

  const { rcloneBin } = resolveExecutablePaths(cfg);
  if (rcloneBin) {
    try {
      const { stdout } = await execFileAsync(rcloneBin, ['config', 'file']);
      const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const candidate = lines[lines.length - 1];
      if (candidate && fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // Fallback para caminhos padrao do Windows
    }
  }

  const defaultWinPath = path.join(os.homedir(), 'AppData', 'Roaming', 'rclone', 'rclone.conf');
  if (fs.existsSync(defaultWinPath)) return defaultWinPath;
  return null;
}

async function getRcloneConfigBase64(cfg = loadConfig()) {
  const confPath = await resolveRcloneConfigPath(cfg);
  if (!confPath || !fs.existsSync(confPath)) {
    throw new Error(
      'Arquivo rclone.conf não encontrado. Execute "rclone config" no terminal para autenticar seu Google Drive.'
    );
  }
  const buf = fs.readFileSync(confPath);
  if (buf.length === 0) {
    throw new Error(`O arquivo ${confPath} está vazio. Configure o remote no rclone primeiro.`);
  }
  return buf.toString('base64');
}

function buildConfigArgs(confPath) {
  return confPath ? ['--config', confPath] : [];
}

async function getCatalog(cfg = loadConfig()) {
  const { rcloneBin } = resolveExecutablePaths(cfg);
  if (!rcloneBin) {
    throw new Error('rclone.exe não encontrado. Instale via aba Diagnóstico (winget install Rclone.Rclone).');
  }

  const confPath = await resolveRcloneConfigPath(cfg);
  const remote = cfg.RCLONE_REMOTE || 'gdrive:cloud-gaming';

  try {
    const { stdout } = await execFileAsync(rcloneBin, [
      ...buildConfigArgs(confPath),
      'cat',
      `${remote}/catalog.json`,
    ]);
    const trimmed = stdout.trim();
    if (!trimmed) return [];
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : parsed.games || [];
  } catch (err) {
    const stderr = String(err.stderr || err.message || '');
    if (/directory not found|file not found|not found/i.test(stderr)) {
      return [];
    }
    throw new Error(`Falha ao ler ${remote}/catalog.json via rclone: ${stderr}`);
  }
}

async function saveCatalog(catalogArray, cfg = loadConfig()) {
  const { rcloneBin } = resolveExecutablePaths(cfg);
  if (!rcloneBin) throw new Error('rclone.exe não encontrado.');

  const confPath = await resolveRcloneConfigPath(cfg);
  const remote = cfg.RCLONE_REMOTE || 'gdrive:cloud-gaming';

  const tempFile = path.join(os.tmpdir(), `cloud-gaming-catalog-${Date.now()}.json`);
  fs.writeFileSync(tempFile, `${JSON.stringify(catalogArray, null, 2)}\n`, 'utf8');

  try {
    await execFileAsync(rcloneBin, [
      ...buildConfigArgs(confPath),
      'copyto',
      tempFile,
      `${remote}/catalog.json`,
    ]);
  } finally {
    if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
  }
}

/**
 * Remove um jogo empacotado (.tar.zst) do Google Drive e o retira do catalog.json.
 * Por padrao preserva os saves (saves_<AppID>.tar.zst) a menos que deleteSaves=true.
 */
async function deleteCloudGame(appId, { deleteSaves = false, cfg = loadConfig() } = {}) {
  const { rcloneBin } = resolveExecutablePaths(cfg);
  if (!rcloneBin) throw new Error('rclone.exe não encontrado.');

  const confPath = await resolveRcloneConfigPath(cfg);
  const remote = cfg.RCLONE_REMOTE || 'gdrive:cloud-gaming';
  const cleanId = String(appId || '').trim();
  if (!cleanId) throw new Error('AppID inválido para exclusão.');

  try {
    await execFileAsync(rcloneBin, [
      ...buildConfigArgs(confPath),
      'deletefile',
      `${remote}/games/${cleanId}.tar.zst`,
    ]);
  } catch (err) {
    const stderr = String(err.stderr || err.message || '');
    if (!/not found|object not found/i.test(stderr)) {
      throw new Error(`Falha ao apagar ${cleanId}.tar.zst no Drive: ${stderr}`);
    }
  }

  if (deleteSaves) {
    try {
      await execFileAsync(rcloneBin, [
        ...buildConfigArgs(confPath),
        'deletefile',
        `${remote}/saves/saves_${cleanId}.tar.zst`,
      ]);
    } catch {
      // Ignora caso nao exista arquivo de save para este jogo
    }
  }

  const catalog = await getCatalog(cfg);
  const updated = catalog.filter((g) => String(g.appid) !== cleanId);
  await saveCatalog(updated, cfg);

  return { ok: true, appid: cleanId, remaining: updated.length };
}

/**
 * Salva o perfil de hardware escolhido (ou auto-detectado) de um jogo no catalog.json do Google Drive.
 */
async function updateCloudGameProfile(appId, hardwareProfile, { autoReason = null, cfg = loadConfig() } = {}) {
  const cleanId = String(appId || '').trim();
  const catalog = await getCatalog(cfg);
  let found = false;
  const updated = catalog.map((g) => {
    if (String(g.appid) !== cleanId) return g;
    found = true;
    return {
      ...g,
      hardware_profile: hardwareProfile || 'auto',
      ...(autoReason != null ? { profile_reason: autoReason } : {}),
    };
  });
  if (!found) {
    throw new Error(`Jogo AppID ${cleanId} não encontrado no catálogo na nuvem.`);
  }
  await saveCatalog(updated, cfg);
  return updated.find((g) => String(g.appid) === cleanId);
}

async function checkCloudAuthState(cfg = loadConfig()) {
  const { rcloneBin } = resolveExecutablePaths(cfg);
  if (!rcloneBin) {
    return { rcloneReady: false, sunshinePaired: false, steamLogged: false };
  }

  const confPath = await resolveRcloneConfigPath(cfg);
  if (!confPath) {
    return { rcloneReady: false, sunshinePaired: false, steamLogged: false };
  }

  const remote = cfg.RCLONE_REMOTE || 'gdrive:cloud-gaming';
  try {
    const { stdout } = await execFileAsync(rcloneBin, [
      ...buildConfigArgs(confPath),
      'lsf',
      `${remote}/state/`,
    ]);
    const files = stdout.split(/\r?\n/).map((s) => s.trim());
    return {
      rcloneReady: true,
      sunshinePaired: files.includes('sunshine_auth.tar.zst'),
      steamLogged: files.includes('steam_auth.tar.zst'),
    };
  } catch {
    // Se a pasta state ainda nao existe mas o remote responde
    try {
      await execFileAsync(rcloneBin, [...buildConfigArgs(confPath), 'lsd', remote]);
      return { rcloneReady: true, sunshinePaired: false, steamLogged: false };
    } catch {
      return { rcloneReady: true, sunshinePaired: false, steamLogged: false };
    }
  }
}

async function syncVmScriptsToDrive(cfg = loadConfig()) {
  const { rcloneBin } = resolveExecutablePaths(cfg);
  if (!rcloneBin) return false;
  const confPath = await resolveRcloneConfigPath(cfg);
  const scriptsDir = path.join(MONOREPO_ROOT, 'cloud-gaming-vm', 'scripts');
  if (!fs.existsSync(scriptsDir)) return false;

  const remote = cfg.RCLONE_REMOTE || 'gdrive:cloud-gaming';
  await execFileAsync(rcloneBin, [
    ...buildConfigArgs(confPath),
    'copy',
    scriptsDir,
    `${remote}/scripts/`,
  ]);
  return true;
}

function uploadArchiveWithProgress(localArchivePath, remoteDestPath, cfg = loadConfig(), onProgress = () => {}) {
  return new Promise((resolve, reject) => {
    const { rcloneBin } = resolveExecutablePaths(cfg);
    if (!rcloneBin) {
      reject(new Error('rclone.exe não encontrado.'));
      return;
    }

    resolveRcloneConfigPath(cfg)
      .then((confPath) => {
        const args = [
          ...buildConfigArgs(confPath),
          'copyto',
          localArchivePath,
          remoteDestPath,
          '--transfers',
          '8',
          '--drive-chunk-size',
          '128M',
          '--stats',
          '1s',
          '--stats-one-line',
          '-v',
        ];

        const child = spawn(rcloneBin, args, { windowsHide: true });
        let stderrBuf = '';

        const handleLine = (chunk) => {
          const text = chunk.toString('utf8');
          stderrBuf += text;
          const pctMatch = text.match(/(\d+)%/);
          const speedMatch = text.match(/([\d.]+\s*[kMG]i?B\/s)/i);
          const etaMatch = text.match(/ETA\s+([0-9hms]+)/i);
          if (pctMatch) {
            onProgress({
              percent: Number(pctMatch[1]),
              speed: speedMatch ? speedMatch[1] : '',
              eta: etaMatch ? etaMatch[1] : '',
              raw: text.trim(),
            });
          }
        };

        child.stdout.on('data', handleLine);
        child.stderr.on('data', handleLine);

        child.on('error', reject);
        child.on('close', (code) => {
          if (code === 0) {
            resolve(true);
          } else {
            reject(new Error(`rclone copyto falhou (código ${code}): ${stderrBuf.slice(-600)}`));
          }
        });
      })
      .catch(reject);
  });
}

module.exports = {
  resolveRcloneConfigPath,
  getRcloneConfigBase64,
  getCatalog,
  saveCatalog,
  deleteCloudGame,
  updateCloudGameProfile,
  checkCloudAuthState,
  syncVmScriptsToDrive,
  uploadArchiveWithProgress,
};
