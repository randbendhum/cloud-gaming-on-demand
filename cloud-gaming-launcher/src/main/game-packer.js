'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn, execFileSync } = require('node:child_process');
const { loadConfig, resolveExecutablePaths } = require('./config-store');
const { getCatalog, saveCatalog, uploadArchiveWithProgress } = require('./rclone-service');

/**
 * Parser completo para arquivos KeyValues (VDF / ACF) da Valve/Steam.
 */
function parseVdf(text) {
  const tokens = [];
  let i = 0;
  const len = text.length;

  while (i < len) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      while (i < len && text[i] !== '\n') i++;
      continue;
    }
    if (ch === '{' || ch === '}') {
      tokens.push(ch);
      i++;
      continue;
    }
    if (ch === '"') {
      i++;
      let str = '';
      while (i < len && text[i] !== '"') {
        if (text[i] === '\\' && i + 1 < len) {
          const next = text[i + 1];
          if (next === '"' || next === '\\') {
            str += next;
            i += 2;
            continue;
          }
          if (next === 'n') {
            str += '\n';
            i += 2;
            continue;
          }
          if (next === 't') {
            str += '\t';
            i += 2;
            continue;
          }
        }
        str += text[i++];
      }
      i++; // consome '"'
      tokens.push(str);
      continue;
    }
    // Token sem aspas
    let bare = '';
    while (i < len && !/[\s{}"]/.test(text[i])) {
      bare += text[i++];
    }
    if (bare) tokens.push(bare);
  }

  let pos = 0;
  function readObject() {
    const obj = {};
    while (pos < tokens.length) {
      const key = tokens[pos++];
      if (key === '}') break;
      if (pos >= tokens.length) break;
      const next = tokens[pos];
      if (next === '{') {
        pos++; // consome '{'
        obj[key] = readObject();
      } else {
        obj[key] = tokens[pos++];
      }
    }
    return obj;
  }

  return readObject();
}

function detectSteamRoot(cfg = loadConfig()) {
  const candidates = [
    cfg.STEAM_INSTALL_PATH,
    'C:\\Program Files (x86)\\Steam',
    'C:\\Steam',
    'D:\\Steam',
  ].filter(Boolean);

  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'steamapps'))) return c;
  }

  try {
    const out = execFileSync(
      'reg.exe',
      ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'],
      { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    const match = out.match(/SteamPath\s+REG_SZ\s+(.+)/i);
    if (match) {
      const regPath = path.normalize(match[1].trim());
      if (fs.existsSync(path.join(regPath, 'steamapps'))) return regPath;
    }
  } catch {
    // Registro ausente caso Steam nao esteja instalada
  }

  return null;
}

function listSteamLibraryDirs(cfg = loadConfig()) {
  const steamRoot = detectSteamRoot(cfg);
  if (!steamRoot) return [];

  const dirs = new Set([path.join(steamRoot, 'steamapps')]);
  const vdfPath = path.join(steamRoot, 'steamapps', 'libraryfolders.vdf');

  if (fs.existsSync(vdfPath)) {
    try {
      const parsed = parseVdf(fs.readFileSync(vdfPath, 'utf8'));
      const rootNode = parsed.libraryfolders || parsed.LibraryFolders || {};
      for (const entry of Object.values(rootNode)) {
        if (entry && typeof entry === 'object' && entry.path) {
          const libSteamapps = path.join(entry.path.replace(/\\\\/g, '\\'), 'steamapps');
          if (fs.existsSync(libSteamapps)) dirs.add(libSteamapps);
        } else if (typeof entry === 'string' && fs.existsSync(path.join(entry, 'steamapps'))) {
          dirs.add(path.join(entry, 'steamapps'));
        }
      }
    } catch {
      // Mantem pasta principal caso libraryfolders.vdf esteja malformado
    }
  }

  return [...dirs];
}

function parseAppManifestFile(acfPath) {
  const raw = fs.readFileSync(acfPath, 'utf8');
  const parsed = parseVdf(raw);
  const state = parsed.AppState || parsed.appstate;
  if (!state || !state.appid) return null;

  const appid = String(state.appid).trim();
  // Ignora redistribuiveis internos da Steam (Steamworks Common Redistributables, Proton, Runtime)
  if (['228980', '1391110', '1628350'].includes(appid) || /Proton|Steam Linux Runtime/i.test(state.name || '')) {
    return null;
  }

  const steamappsDir = path.dirname(acfPath);
  const installdir = state.installdir;
  const gameCommonDir = path.join(steamappsDir, 'common', installdir || '');
  const sizeBytes = Number(state.SizeOnDisk || 0);
  const sizeGb = Number((sizeBytes / (1024 ** 3)).toFixed(2));

  return {
    appid,
    name: state.name || `AppID ${appid}`,
    installdir,
    acfFileName: path.basename(acfPath),
    acfPath,
    steamappsDir,
    gameCommonDir,
    existsOnDisk: Boolean(installdir && fs.existsSync(gameCommonDir)),
    sizeBytes,
    sizeGb,
    cover_url: `https://cdn.akamai.steamstatic.com/steam/apps/${appid}/library_600x900.jpg`,
  };
}

function listInstalledSteamGames(cfg = loadConfig()) {
  const libDirs = listSteamLibraryDirs(cfg);
  const games = [];

  for (const steamappsDir of libDirs) {
    let entries = [];
    try {
      entries = fs.readdirSync(steamappsDir);
    } catch {
      continue;
    }

    for (const file of entries) {
      if (/^appmanifest_\d+\.acf$/i.test(file)) {
        try {
          const info = parseAppManifestFile(path.join(steamappsDir, file));
          if (info && info.existsOnDisk) {
            games.push(info);
          }
        } catch {
          // Ignora manifestos corrompidos
        }
      }
    }
  }

  games.sort((a, b) => a.name.localeCompare(b.name));
  return games;
}

function createTarZstArchive({ steamappsDir, acfFileName, installdir, outputArchivePath, zstdLevel = 3, cfg = loadConfig() }) {
  return new Promise((resolve, reject) => {
    const { tarBin } = resolveExecutablePaths(cfg);
    if (!tarBin) {
      reject(new Error('tar.exe nativo do Windows 11 não encontrado.'));
      return;
    }

    fs.mkdirSync(path.dirname(outputArchivePath), { recursive: true });
    if (fs.existsSync(outputArchivePath)) fs.unlinkSync(outputArchivePath);

    const args = [
      '--zstd',
      '--options',
      `zstd:compression-level=${zstdLevel}`,
      '-cf',
      outputArchivePath,
      '-C',
      steamappsDir,
      acfFileName,
      `common/${installdir}`,
    ];

    const child = spawn(tarBin, args, { windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve(outputArchivePath);
      } else {
        reject(new Error(`Falha ao compactar com tar --zstd (código ${code}): ${stderr}`));
      }
    });
  });
}

/**
 * Pipeline completo da Secao 4: Localiza manifesto -> Compacta .tar.zst -> Upload rclone -> Atualiza catalog.json.
 */
async function packAndUploadSteamGame(appId, { onProgress = () => {}, cfg = loadConfig() } = {}) {
  const targetAppId = String(appId).trim();
  const installed = listInstalledSteamGames(cfg);
  const game = installed.find((g) => g.appid === targetAppId);

  if (!game) {
    throw new Error(
      `Jogo com AppID ${targetAppId} não foi encontrado instalado na sua biblioteca Steam local.`
    );
  }

  const archiveFileName = `${game.appid}.tar.zst`;
  const tempDir = path.join(os.tmpdir(), 'cloud-gaming-pack');
  const localArchivePath = path.join(tempDir, archiveFileName);
  const remote = cfg.RCLONE_REMOTE || 'gdrive:cloud-gaming';

  try {
    onProgress({
      stage: 'compressing',
      percent: 10,
      message: `Compactando "${game.name}" (${game.sizeGb} GB) em ${archiveFileName} (zstd nível 3)...`,
    });

    await createTarZstArchive({
      steamappsDir: game.steamappsDir,
      acfFileName: game.acfFileName,
      installdir: game.installdir,
      outputArchivePath: localArchivePath,
      zstdLevel: 3,
      cfg,
    });

    const packedStat = fs.statSync(localArchivePath);
    const packedGb = Number((packedStat.size / (1024 ** 3)).toFixed(2));

    onProgress({
      stage: 'uploading',
      percent: 40,
      message: `Enviando ${archiveFileName} (${packedGb} GB compactado) para ${remote}/games/ ...`,
    });

    await uploadArchiveWithProgress(
      localArchivePath,
      `${remote}/games/${archiveFileName}`,
      cfg,
      (up) => {
        const mappedPct = 40 + Math.round((up.percent / 100) * 50);
        onProgress({
          stage: 'uploading',
          percent: mappedPct,
          message: `Upload Google Drive: ${up.percent}% ${up.speed ? `(${up.speed})` : ''} ${up.eta ? `ETA ${up.eta}` : ''}`,
        });
      }
    );

    onProgress({
      stage: 'updating_catalog',
      percent: 95,
      message: 'Atualizando índice catalog.json no Google Drive...',
    });

    const catalog = await getCatalog(cfg);
    const record = {
      appid: game.appid,
      name: game.name,
      archive: archiveFileName,
      size_gb: Math.max(0.1, game.sizeGb),
      packed_size_gb: packedGb,
      cover_url: game.cover_url,
      updated_at: new Date().toISOString(),
    };

    const existingIdx = catalog.findIndex((item) => String(item.appid) === game.appid);
    if (existingIdx >= 0) {
      catalog[existingIdx] = record;
    } else {
      catalog.push(record);
    }
    catalog.sort((a, b) => String(a.name).localeCompare(String(b.name)));

    await saveCatalog(catalog, cfg);

    onProgress({
      stage: 'done',
      percent: 100,
      message: `"${game.name}" empacotado e publicado na nuvem com sucesso!`,
    });

    return record;
  } finally {
    if (fs.existsSync(localArchivePath)) {
      try { fs.unlinkSync(localArchivePath); } catch { /* ignore */ }
    }
  }
}

module.exports = {
  parseVdf,
  detectSteamRoot,
  listSteamLibraryDirs,
  parseAppManifestFile,
  listInstalledSteamGames,
  createTarZstArchive,
  packAndUploadSteamGame,
};
