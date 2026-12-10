'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const dotenv = require('dotenv');

const LAUNCHER_ROOT = path.resolve(__dirname, '..', '..');
const MONOREPO_ROOT = path.resolve(LAUNCHER_ROOT, '..');
const ENV_PATH = path.join(LAUNCHER_ROOT, '.env');
const ENV_EXAMPLE_PATH = path.join(LAUNCHER_ROOT, '.env.example');
const KEYS_DIR = path.join(LAUNCHER_ROOT, '.keys');
const SSH_PRIVATE_KEY_PATH = path.join(KEYS_DIR, 'launcher_id_ed25519');
const SSH_PUBLIC_KEY_PATH = `${SSH_PRIVATE_KEY_PATH}.pub`;

const DEFAULT_CONFIG = {
  VAST_API_KEY: '',
  TAILSCALE_AUTH_KEY: '',
  DOCKER_IMAGE: 'ghcr.io/randbendhum/cloud-gaming-vm:latest',
  RCLONE_REMOTE: 'gdrive:cloud-gaming',
  RCLONE_CONFIG_PATH: '',
  MAX_DPH_USD: '0.10',
  USD_TO_BRL: '5.85',
  STREAM_ENGINE: 'steam_link',
  STREAM_RESOLUTION: '1920x1080',
  STREAM_FPS: '60',
  STREAM_BITRATE_KBPS: '15000',
  STREAM_FULLSCREEN: 'true',
  BIG_PICTURE_MODE: 'true',
  REQUIRE_KVM_MODE: 'false',
  REQUIRE_STRONG_CPU: 'true',
  DEFAULT_HARDWARE_PROFILE: 'auto',
  IDLE_TIMEOUT_MINUTES: '15',
  PACKER_SSH_HOST: '',
  PACKER_SSH_USER: 'ubuntu',
  PACKER_SSH_KEY_PATH: '',
  PACKER_STEAM_USER: '',
  RCLONE_BIN_PATH: '',
  MOONLIGHT_BIN_PATH: '',
  STEAMLINK_BIN_PATH: '',
  TAILSCALE_BIN_PATH: '',
  STEAM_INSTALL_PATH: '',
};

function ensureEnvFile() {
  if (!fs.existsSync(ENV_PATH)) {
    if (fs.existsSync(ENV_EXAMPLE_PATH)) {
      fs.copyFileSync(ENV_EXAMPLE_PATH, ENV_PATH);
    } else {
      saveConfig(DEFAULT_CONFIG);
    }
  }
}

function loadConfig() {
  ensureEnvFile();
  const raw = fs.readFileSync(ENV_PATH, 'utf8');
  const parsed = dotenv.parse(raw);
  return { ...DEFAULT_CONFIG, ...parsed };
}

function saveConfig(updates) {
  const current = fs.existsSync(ENV_PATH) ? dotenv.parse(fs.readFileSync(ENV_PATH, 'utf8')) : {};
  const merged = { ...DEFAULT_CONFIG, ...current, ...updates };

  const lines = [
    '# Configuracao Local — Cloud Gaming Sob Demanda (Gerenciado pelo Launcher)',
    '',
  ];
  for (const [key, val] of Object.entries(merged)) {
    const cleanVal = String(val ?? '').replace(/\r?\n/g, '');
    lines.push(`${key}=${cleanVal}`);
  }
  fs.writeFileSync(ENV_PATH, `${lines.join('\n')}\n`, 'utf8');
  return merged;
}

function findInWingetPackages(packagePrefix, exeName) {
  const wingetDir = path.join(os.homedir(), 'AppData', 'Local', 'Microsoft', 'WinGet', 'Packages');
  if (!fs.existsSync(wingetDir)) return null;

  try {
    const dirs = fs.readdirSync(wingetDir).filter((d) => d.toLowerCase().startsWith(packagePrefix.toLowerCase()));
    for (const dir of dirs) {
      const pkgPath = path.join(wingetDir, dir);
      const direct = path.join(pkgPath, exeName);
      if (fs.existsSync(direct)) return direct;

      const subEntries = fs.readdirSync(pkgPath, { withFileTypes: true });
      for (const sub of subEntries) {
        if (sub.isDirectory()) {
          const nested = path.join(pkgPath, sub.name, exeName);
          if (fs.existsSync(nested)) return nested;
        }
      }
    }
  } catch {
    // Ignora erros de permissao em pastas alheias
  }
  return null;
}

function findCommandOnPath(cmdName) {
  try {
    const out = execFileSync('where.exe', [cmdName], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const first = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (first && fs.existsSync(first)) return first;
  } catch {
    // Nao encontrado no PATH
  }
  return null;
}

function resolveExecutablePaths(cfg = loadConfig()) {
  // 1. rclone
  const rcloneCandidates = [
    cfg.RCLONE_BIN_PATH,
    findCommandOnPath('rclone.exe'),
    path.join(os.homedir(), 'AppData', 'Local', 'Microsoft', 'WinGet', 'Links', 'rclone.exe'),
    findInWingetPackages('Rclone.Rclone', 'rclone.exe'),
    'C:\\rclone\\rclone.exe',
    'C:\\Program Files\\rclone\\rclone.exe',
  ].filter(Boolean);
  const rcloneBin = rcloneCandidates.find((p) => fs.existsSync(p)) || null;

  // 2. Moonlight
  const moonlightCandidates = [
    cfg.MOONLIGHT_BIN_PATH,
    findCommandOnPath('Moonlight.exe'),
    'C:\\Program Files\\Moonlight Game Streaming\\Moonlight.exe',
    path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Moonlight Game Streaming', 'Moonlight.exe'),
    findInWingetPackages('MoonlightGameStreamingProject.Moonlight', 'Moonlight.exe'),
  ].filter(Boolean);
  const moonlightBin = moonlightCandidates.find((p) => fs.existsSync(p)) || null;

  // 3. Tailscale
  const tailscaleCandidates = [
    cfg.TAILSCALE_BIN_PATH,
    'C:\\Program Files\\Tailscale\\tailscale.exe',
    findCommandOnPath('tailscale.exe'),
  ].filter(Boolean);
  const tailscaleBin = tailscaleCandidates.find((p) => fs.existsSync(p)) || null;

  // 4. tar nativo Windows 11 (bsdtar com libzstd)
  const tarCandidates = [
    'C:\\Windows\\System32\\tar.exe',
    findCommandOnPath('tar.exe'),
  ].filter(Boolean);
  const tarBin = tarCandidates.find((p) => fs.existsSync(p)) || null;

  // 5. OpenSSH
  const sshCandidates = [
    'C:\\Windows\\System32\\OpenSSH\\ssh.exe',
    findCommandOnPath('ssh.exe'),
  ].filter(Boolean);
  const sshBin = sshCandidates.find((p) => fs.existsSync(p)) || null;

  const sshKeygenCandidates = [
    'C:\\Windows\\System32\\OpenSSH\\ssh-keygen.exe',
    findCommandOnPath('ssh-keygen.exe'),
  ].filter(Boolean);
  const sshKeygenBin = sshKeygenCandidates.find((p) => fs.existsSync(p)) || null;

  // 6. Steam Link Desktop (portatil em .tools/SteamLink ou instalado no sistema)
  const steamLinkCandidates = [
    cfg.STEAMLINK_BIN_PATH,
    path.join(LAUNCHER_ROOT, '.tools', 'SteamLink', 'app', 'SteamLink.exe'),
    'C:\\Program Files\\SteamLink\\SteamLink.exe',
    'C:\\Program Files (x86)\\SteamLink\\SteamLink.exe',
    path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'SteamLink', 'SteamLink.exe'),
    findInWingetPackages('Valve.SteamLink', 'SteamLink.exe'),
    findCommandOnPath('SteamLink.exe'),
  ].filter(Boolean);
  const steamLinkBin = steamLinkCandidates.find((p) => fs.existsSync(p)) || null;

  // 7. Cliente Steam Nativo Windows
  const steamCandidates = [
    cfg.STEAM_INSTALL_PATH ? path.join(cfg.STEAM_INSTALL_PATH, 'steam.exe') : '',
    'C:\\Program Files (x86)\\Steam\\steam.exe',
    'C:\\Program Files\\Steam\\steam.exe',
    findCommandOnPath('steam.exe'),
  ].filter(Boolean);
  const steamBin = steamCandidates.find((p) => fs.existsSync(p)) || null;

  return {
    rcloneBin,
    moonlightBin,
    steamLinkBin,
    steamBin,
    tailscaleBin,
    tarBin,
    sshBin,
    sshKeygenBin,
  };
}

function ensureSshKeyPair() {
  fs.mkdirSync(KEYS_DIR, { recursive: true });
  if (!fs.existsSync(SSH_PRIVATE_KEY_PATH) || !fs.existsSync(SSH_PUBLIC_KEY_PATH)) {
    const { sshKeygenBin } = resolveExecutablePaths();
    if (!sshKeygenBin) {
      throw new Error('ssh-keygen.exe não encontrado. Ative o cliente OpenSSH do Windows 11.');
    }
    if (fs.existsSync(SSH_PRIVATE_KEY_PATH)) fs.unlinkSync(SSH_PRIVATE_KEY_PATH);
    if (fs.existsSync(SSH_PUBLIC_KEY_PATH)) fs.unlinkSync(SSH_PUBLIC_KEY_PATH);

    execFileSync(
      sshKeygenBin,
      ['-t', 'ed25519', '-N', '', '-C', 'cloud-gaming-launcher', '-f', SSH_PRIVATE_KEY_PATH],
      { stdio: 'ignore', windowsHide: true }
    );
  }

  const publicKey = fs.readFileSync(SSH_PUBLIC_KEY_PATH, 'utf8').trim();
  return {
    privateKeyPath: SSH_PRIVATE_KEY_PATH,
    publicKeyPath: SSH_PUBLIC_KEY_PATH,
    publicKey,
  };
}

module.exports = {
  LAUNCHER_ROOT,
  MONOREPO_ROOT,
  ENV_PATH,
  DEFAULT_CONFIG,
  loadConfig,
  saveConfig,
  resolveExecutablePaths,
  ensureSshKeyPair,
};
