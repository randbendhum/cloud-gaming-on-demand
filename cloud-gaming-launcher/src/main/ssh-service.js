'use strict';

const { execFile } = require('node:child_process');
const { loadConfig, resolveExecutablePaths, ensureSshKeyPair } = require('./config-store');

function runRemoteSshCommand(hostIp, remoteCommand, { timeoutMs = 30000, user = 'root' } = {}) {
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
      'ConnectTimeout=6',
      '-o',
      'ServerAliveInterval=10',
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

async function readRemoteBootStatus(hostIp) {
  try {
    const { stdout } = await runRemoteSshCommand(
      hostIp,
      'cat /tmp/boot_status.json 2>/dev/null || echo "{}"',
      { timeoutMs: 8000 }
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
