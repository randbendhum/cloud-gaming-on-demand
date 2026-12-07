'use strict';

const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const { spawn, execFileSync } = require('node:child_process');
const { LAUNCHER_ROOT, loadConfig, resolveExecutablePaths } = require('./config-store');
const { listInstalledSteamGames } = require('./game-packer');
const { runRemoteSshCommand } = require('./ssh-service');

const STEAMLINK_ZIP_URL = 'https://media.steampowered.com/steamlink/windows/SteamLink-1.4.5.zip';
const PORTABLE_STEAMLINK_DIR = path.join(LAUNCHER_ROOT, '.tools', 'SteamLink');
const PORTABLE_STEAMLINK_EXE = path.join(PORTABLE_STEAMLINK_DIR, 'app', 'SteamLink.exe');

function closeExistingSteamLinkIfAny() {
  try {
    execFileSync('taskkill.exe', ['/F', '/IM', 'SteamLink.exe'], {
      stdio: 'ignore',
      windowsHide: true,
    });
  } catch {
    // SteamLink nao estava aberto
  }
}

function downloadFileHttps(url, destPath) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(destPath);
    https.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        file.close();
        fs.unlinkSync(destPath);
        downloadFileHttps(res.headers.location, destPath).then(resolve).catch(reject);
        return;
      }
      if (res.statusCode !== 200) {
        file.close();
        reject(new Error(`Falha ao baixar Steam Link (HTTP ${res.statusCode}).`));
        return;
      }
      res.pipe(file);
      file.on('finish', () => file.close(resolve));
    }).on('error', (err) => {
      file.close();
      if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
      reject(err);
    });
  });
}

/**
 * Garante que o cliente oficial Steam Link para Windows (SteamLink.exe) esteja disponivel localmente.
 * Se nao estiver instalado no sistema, baixa o pacote oficial da Valve e extrai de forma portatil
 * em .tools/SteamLink/app/SteamLink.exe sem exigir permissao de Administrador (zero UAC).
 */
async function ensurePortableSteamLink(cfg = loadConfig()) {
  const { steamLinkBin, tarBin } = resolveExecutablePaths(cfg);
  if (steamLinkBin && fs.existsSync(steamLinkBin)) {
    return steamLinkBin;
  }

  fs.mkdirSync(PORTABLE_STEAMLINK_DIR, { recursive: true });
  const zipPath = path.join(PORTABLE_STEAMLINK_DIR, 'SteamLink.zip');
  const msiPath = path.join(PORTABLE_STEAMLINK_DIR, 'SteamLink.msi');
  const cabPath = path.join(PORTABLE_STEAMLINK_DIR, 'payload.cab');
  const appDir = path.join(PORTABLE_STEAMLINK_DIR, 'app');

  await downloadFileHttps(STEAMLINK_ZIP_URL, zipPath);
  execFileSync(tarBin || 'C:\\Windows\\System32\\tar.exe', ['-xf', zipPath, '-C', PORTABLE_STEAMLINK_DIR], {
    windowsHide: true,
  });
  if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);

  const msiBuf = fs.readFileSync(msiPath);
  const cabOffset = msiBuf.indexOf(Buffer.from('MSCF\x00\x00\x00\x00'));
  if (cabOffset < 0) {
    throw new Error('Pacote SteamLink.msi inválido (CAB interno não localizado).');
  }
  const cabLen = msiBuf.readUInt32LE(cabOffset + 8);
  fs.writeFileSync(cabPath, msiBuf.subarray(cabOffset, cabOffset + cabLen));

  fs.mkdirSync(appDir, { recursive: true });
  execFileSync('C:\\Windows\\System32\\expand.exe', [cabPath, '-F:*', appDir], {
    stdio: 'ignore',
    windowsHide: true,
  });
  if (fs.existsSync(cabPath)) fs.unlinkSync(cabPath);

  // Reconstroi nomes reais e subpastas Qt5/SDL3 lendo as tabelas do MSI em modo somente-leitura
  const psMapScript = [
    `$msi = '${msiPath.replace(/'/g, "''")}'`,
    `$appDir = '${appDir.replace(/'/g, "''")}'`,
    '$wi = New-Object -ComObject WindowsInstaller.Installer',
    '$db = $wi.GetType().InvokeMember("OpenDatabase", "InvokeMethod", $null, $wi, @($msi, 0))',
    '$dirs = @{}',
    '$vDir = $db.GetType().InvokeMember("OpenView", "InvokeMethod", $null, $db, @("SELECT Directory, Directory_Parent, DefaultDir FROM Directory"))',
    '$vDir.GetType().InvokeMember("Execute", "InvokeMethod", $null, $vDir, $null)',
    'while ($rec = $vDir.GetType().InvokeMember("Fetch", "InvokeMethod", $null, $vDir, $null)) {',
    '  $id = $rec.GetType().InvokeMember("StringData", "GetProperty", $null, $rec, @(1))',
    '  $parent = $rec.GetType().InvokeMember("StringData", "GetProperty", $null, $rec, @(2))',
    '  $def = ($rec.GetType().InvokeMember("StringData", "GetProperty", $null, $rec, @(3)) -split ":")[0].Split("|")[-1]',
    '  $dirs[$id] = @{ parent = $parent; name = $def }',
    '}',
    'function Resolve-MsiDir($id) {',
    '  if (-not $id -or $id -in @("TARGETDIR","ProgramFilesFolder","ApplicationProgramsFolder","DesktopFolder","SourceDir")) { return "" }',
    '  $d = $dirs[$id]; if (-not $d) { return "" }',
    '  $p = Resolve-MsiDir $d.parent',
    '  if ($d.name -eq "." -or $d.name -eq "SteamLink") { return $p }',
    '  if ($p) { return Join-Path $p $d.name } else { return $d.name }',
    '}',
    '$compDir = @{}',
    '$vComp = $db.GetType().InvokeMember("OpenView", "InvokeMethod", $null, $db, @("SELECT Component, Directory_ FROM Component"))',
    '$vComp.GetType().InvokeMember("Execute", "InvokeMethod", $null, $vComp, $null)',
    'while ($rec = $vComp.GetType().InvokeMember("Fetch", "InvokeMethod", $null, $vComp, $null)) {',
    '  $cid = $rec.GetType().InvokeMember("StringData", "GetProperty", $null, $rec, @(1))',
    '  $did = $rec.GetType().InvokeMember("StringData", "GetProperty", $null, $rec, @(2))',
    '  $compDir[$cid] = Resolve-MsiDir $did',
    '}',
    '$vFile = $db.GetType().InvokeMember("OpenView", "InvokeMethod", $null, $db, @("SELECT File, Component_, FileName FROM File"))',
    '$vFile.GetType().InvokeMember("Execute", "InvokeMethod", $null, $vFile, $null)',
    'while ($rec = $vFile.GetType().InvokeMember("Fetch", "InvokeMethod", $null, $vFile, $null)) {',
    '  $fid = $rec.GetType().InvokeMember("StringData", "GetProperty", $null, $rec, @(1))',
    '  $cid = $rec.GetType().InvokeMember("StringData", "GetProperty", $null, $rec, @(2))',
    '  $fname = ($rec.GetType().InvokeMember("StringData", "GetProperty", $null, $rec, @(3))).Split("|")[-1]',
    '  $sub = $compDir[$cid]',
    '  $src = Join-Path $appDir $fid',
    '  $dstDir = if ($sub) { Join-Path $appDir $sub } else { $appDir }',
    '  New-Item -ItemType Directory -Force -Path $dstDir | Out-Null',
    '  if (Test-Path $src) { Move-Item -LiteralPath $src -Destination (Join-Path $dstDir $fname) -Force }',
    '}',
  ].join('; ');

  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psMapScript], {
    stdio: 'ignore',
    windowsHide: true,
    timeout: 30000,
  });

  for (const tempName of ['SteamLink.msi', 'setup.exe']) {
    const p = path.join(PORTABLE_STEAMLINK_DIR, tempName);
    if (fs.existsSync(p)) {
      try { fs.unlinkSync(p); } catch { /* ignore */ }
    }
  }

  if (!fs.existsSync(PORTABLE_STEAMLINK_EXE)) {
    throw new Error('Falha ao preparar SteamLink.exe portátil.');
  }
  return PORTABLE_STEAMLINK_EXE;
}

/**
 * Abre a tela 'Remote Play -> Pair Steam Link' automaticamente na Steam da VM
 * e inicia o SteamLink.exe no Windows para o usuario digitar o PIN de 4 digitos uma unica vez.
 */
async function openSteamLinkForPairing({ tailscaleIp, cfg = loadConfig() }) {
  const steamLinkBin = await ensurePortableSteamLink(cfg);

  if (tailscaleIp) {
    await runRemoteSshCommand(
      tailscaleIp,
      'sudo -u gamer env DISPLAY=:0 XDG_RUNTIME_DIR=/run/user/1000 bash -c "nohup steam steam://settings/remoteplay >/tmp/steam-rp-settings.log 2>&1 &"',
      { timeoutMs: 15000, retries: 1 }
    ).catch(() => {});
  }

  closeExistingSteamLinkIfAny();
  const child = spawn(steamLinkBin, ['--windowed', '--skip-update'], {
    cwd: path.dirname(steamLinkBin),
    windowsHide: false,
    stdio: 'ignore',
  });
  return child;
}

/**
 * Inicia a transmissao automatica via Steam Remote Play (Valve SDR UDP / UDP Direto).
 * - Modo 'steam_link' (recomendado): usa SteamLink.exe --autoconnect --skip-update (monitora fechamento da janela!).
 * - Modo 'steam_native': usa steam.exe steam://run/<AppID> caso o jogo nao esteja instalado localmente;
 *   se estiver instalado localmente no SSD do Windows, usa SteamLink.exe automaticamente para nao abrir local por engano.
 */
async function launchSteamRemotePlay({ appId, cfg = loadConfig() }) {
  const engine = String(cfg.STREAM_ENGINE || 'steam_link').toLowerCase();
  const res = String(cfg.STREAM_RESOLUTION || '1920x1080');
  const fullscreen = String(cfg.STREAM_FULLSCREEN || 'true').toLowerCase() === 'true';

  if (engine === 'steam_native' && appId) {
    const { steamBin } = resolveExecutablePaths(cfg);
    let isInstalledLocally = false;
    try {
      const localGames = listInstalledSteamGames(cfg);
      isInstalledLocally = localGames.some((g) => String(g.appid) === String(appId));
    } catch {
      isInstalledLocally = false;
    }

    if (steamBin && !isInstalledLocally) {
      const child = spawn(steamBin, [`steam://run/${appId}`], {
        windowsHide: false,
        stdio: 'ignore',
      });
      // steam.exe encaminha a URI para o processo residente da Steam e encerra imediatamente,
      // portanto autoDestroyOnExit deve ser false neste submodo.
      return {
        child,
        mode: 'steam_native',
        autoDestroyOnExit: false,
      };
    }
  }

  const steamLinkBin = await ensurePortableSteamLink(cfg);
  closeExistingSteamLinkIfAny();

  const args = [
    '--autoconnect',
    '--skip-update',
    fullscreen ? '--fullscreen' : '--windowed',
    '--size',
    res,
  ];

  const child = spawn(steamLinkBin, args, {
    cwd: path.dirname(steamLinkBin),
    windowsHide: false,
    stdio: 'ignore',
  });

  return {
    child,
    mode: 'steam_link',
    autoDestroyOnExit: true,
  };
}

module.exports = {
  ensurePortableSteamLink,
  closeExistingSteamLinkIfAny,
  openSteamLinkForPairing,
  launchSteamRemotePlay,
};
