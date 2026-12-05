'use strict';

const { execFile } = require('node:child_process');
const { loadConfig, resolveExecutablePaths } = require('./config-store');

function getTailscaleStatus(cfg = loadConfig()) {
  return new Promise((resolve, reject) => {
    const { tailscaleBin } = resolveExecutablePaths(cfg);
    if (!tailscaleBin) {
      reject(new Error('tailscale.exe não encontrado. Instale o Tailscale para Windows 11.'));
      return;
    }

    execFile(
      tailscaleBin,
      ['status', '--json'],
      { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(`Falha ao consultar status do Tailscale: ${stderr || err.message}`));
          return;
        }
        try {
          resolve(JSON.parse(stdout));
        } catch (parseErr) {
          reject(new Error(`Resposta JSON inválida do Tailscale: ${parseErr.message}`));
        }
      }
    );
  });
}

/**
 * Localiza o no efemero recem-conectado na rede privada e retorna seu IPv4 P2P (100.x.y.z),
 * evitando falhas caso o MagicDNS adicione sufixos como cloud-rig-1.
 */
async function findPeerIpByHostname(targetHostname, cfg = loadConfig()) {
  const status = await getTailscaleStatus(cfg);
  if (status.BackendState !== 'Running') {
    throw new Error(`Tailscale local não está conectado (estado atual: ${status.BackendState}).`);
  }

  const peers = Object.values(status.Peer || {});
  const targetLc = String(targetHostname || 'cloud-rig').toLowerCase();

  // Prioriza nos online cujo HostName ou DNSName case exatamente com o identificador da sessao
  const matching = peers.filter((peer) => {
    const hostLc = String(peer.HostName || '').toLowerCase();
    const dnsLc = String(peer.DNSName || '').toLowerCase().split('.')[0];
    return (
      peer.Online === true &&
      (hostLc === targetLc || dnsLc === targetLc || dnsLc.startsWith(`${targetLc}-`))
    );
  });

  if (matching.length === 0) return null;

  // Se houver mais de um, escolhe o criado/visto mais recentemente
  matching.sort((a, b) => {
    const tsA = Date.parse(a.Created || a.LastHandshake || 0) || 0;
    const tsB = Date.parse(b.Created || b.LastHandshake || 0) || 0;
    return tsB - tsA;
  });

  const chosen = matching[0];
  const ipv4 = (chosen.TailscaleIPs || []).find((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip));
  return ipv4 || null;
}

module.exports = {
  getTailscaleStatus,
  findPeerIpByHostname,
};
