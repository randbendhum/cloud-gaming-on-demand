'use strict';

const { execFile } = require('node:child_process');
const { loadConfig, resolveExecutablePaths, ensureSshKeyPair } = require('./config-store');

function execSingleSsh(hostIp, remoteCommand, { timeoutMs = 30000, user = 'root', connectTimeoutSec = 12 } = {}) {
  return new Promise((resolve, reject) => {
    const cfg = loadConfig();
    const { sshBin } = resolveExecutablePaths(cfg);
    if (!sshBin) {
      reject(new Error('ssh.exe não encontrado no Windows 11.'));
      return;
    }

    const { privateKeyPath } = ensureSshKeyPair();

    const args = [
      '-i',
      privateKeyPath,
      '-o',
      'StrictHostKeyChecking=no',
      '-o',
      'UserKnownHostsFile=NUL',
      '-o',
      'BatchMode=yes',
      '-o',
      `ConnectTimeout=${connectTimeoutSec}`,
      '-o',
      'ConnectionAttempts=2',
      '-o',
      'ServerAliveInterval=10',
      '-o',
      'ServerAliveCountMax=3',
      '-o',
      'LogLevel=ERROR',
      `${user}@${hostIp}`,
      remoteCommand,
    ];

    execFile(
      sshBin,
      args,
      {
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
          return;
        }
        resolve({ stdout: stdout.trim(), stderr: stderr.trim() });
      }
    );
  });
}

async function runRemoteSshCommand(hostIp, remoteCommand, { timeoutMs = 45000, user = 'root', retries = 2 } = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await execSingleSsh(hostIp, remoteCommand, { timeoutMs, user });
    } catch (err) {
      lastErr = err;
      // Retenta apenas se foi falha de transporte SSH (codigo 255 ou timeout de conexao DERP/Tailscale)
      const isTransportErr = err.code === 255 || err.killed === true;
      if (!isTransportErr || attempt >= retries) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  throw lastErr;
}

async function readRemoteBootStatus(hostIp) {
  try {
    const { stdout } = await execSingleSsh(
      hostIp,
      'cat /tmp/boot_status.json 2>/dev/null || echo "{}"',
      { timeoutMs: 12000, connectTimeoutSec: 8 }
    );
    return JSON.parse(stdout || '{}');
  } catch {
    return null;
  }
}

module.exports = {
  runRemoteSshCommand,
  readRemoteBootStatus,
};
