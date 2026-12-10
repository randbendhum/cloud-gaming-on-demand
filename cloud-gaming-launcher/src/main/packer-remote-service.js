'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { loadConfig, resolveExecutablePaths, MONOREPO_ROOT } = require('./config-store');
const { getRcloneConfigBase64, getCatalog } = require('./rclone-service');

const REMOTE_DIR = '/opt/cloudrig-packer';
const REMOTE_STATE_DIR = '/var/lib/cloudrig-packer';
const ORACLE_SCRIPTS = ['pack-job.sh', 'steam-auth.sh'];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getPackerConfig(cfg = loadConfig()) {
  const host = String(cfg.PACKER_SSH_HOST || '').trim();
  const user = String(cfg.PACKER_SSH_USER || 'ubuntu').trim() || 'ubuntu';
  const keyPath = String(cfg.PACKER_SSH_KEY_PATH || '').trim();
  const steamUser = String(cfg.PACKER_STEAM_USER || '').trim();
  const remote = String(cfg.RCLONE_REMOTE || 'gdrive:cloud-gaming').trim();

  if (!/^[A-Za-z0-9_.-]+$/.test(user)) throw new Error('PACKER_SSH_USER inválido.');
  if (host && !/^[A-Za-z0-9_.:-]+$/.test(host)) throw new Error('PACKER_SSH_HOST inválido.');
  if (steamUser && !/^[A-Za-z0-9_.-]+$/.test(steamUser)) throw new Error('PACKER_STEAM_USER inválido.');
  if (!/^[A-Za-z0-9_.:/ -]+$/.test(remote) || remote.includes("'")) throw new Error('RCLONE_REMOTE inválido.');

  return { host, user, keyPath, steamUser, remote };
}

function isPackerConfigured(cfg = loadConfig()) {
  try {
    const p = getPackerConfig(cfg);
    return Boolean(p.host && p.keyPath && fs.existsSync(p.keyPath));
  } catch {
    return false;
  }
}

function buildSshArgs(p, { tty = false } = {}) {
  return [
    ...(tty ? ['-t'] : []),
    '-i', p.keyPath,
    '-o', 'StrictHostKeyChecking=no',
    '-o', 'UserKnownHostsFile=NUL',
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=12',
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=4',
    '-o', 'LogLevel=ERROR',
    `${p.user}@${p.host}`,
  ];
}

function sshExec(cfg, remoteCommand, { input = null, timeoutMs = 30000, retries = 1 } = {}) {
  const p = getPackerConfig(cfg);
  const { sshBin } = resolveExecutablePaths(cfg);
  if (!sshBin) return Promise.reject(new Error('ssh.exe não encontrado no Windows.'));
  if (!p.host || !p.keyPath) {
    return Promise.reject(new Error('Servidor de empacotamento não configurado (Configurações → Servidor de Empacotamento).'));
  }
  if (!fs.existsSync(p.keyPath)) {
    return Promise.reject(new Error(`Chave SSH não encontrada: ${p.keyPath}`));
  }

  const runOnce = () => new Promise((resolve, reject) => {
    const child = spawn(sshBin, [...buildSshArgs(p), remoteCommand], { windowsHide: true });
    let stdout = '';
    let stderr = '';
    let finished = false;
    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      try { child.kill(); } catch { /* ignore */ }
      const err = new Error(`Tempo esgotado no SSH do servidor de empacotamento (${timeoutMs} ms).`);
      err.transport = true;
      reject(err);
    }, timeoutMs);

    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (code === 0) {
        resolve({ stdout: stdout.trim(), stderr: stderr.trim() });
      } else {
        const err = new Error(`SSH retornou código ${code}: ${(stderr || stdout).trim().slice(0, 400)}`);
        err.code = code;
        err.stdout = stdout;
        err.stderr = stderr;
        err.transport = code === 255;
        reject(err);
      }
    });

    if (input != null) child.stdin.write(input);
    child.stdin.end();
  });

  return (async () => {
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await runOnce();
      } catch (err) {
        lastErr = err;
        if (!err.transport || attempt >= retries) throw err;
        await sleep(1500);
      }
    }
    throw lastErr;
  })();
}

/**
 * Envia (ou atualiza) os scripts de empacotamento e o rclone.conf para o servidor Oracle.
 */
async function deployPackerServer(cfg = loadConfig()) {
  const scriptsDir = path.join(MONOREPO_ROOT, 'cloud-gaming-vm', 'oracle-packer');
  await sshExec(cfg, `mkdir -p ${REMOTE_DIR} ${REMOTE_STATE_DIR} ~/.config/rclone`, { timeoutMs: 20000 });

  for (const name of ORACLE_SCRIPTS) {
    const local = path.join(scriptsDir, name);
    if (!fs.existsSync(local)) throw new Error(`Script local ausente: ${local}`);
    const content = fs.readFileSync(local, 'utf8').replace(/\r\n/g, '\n');
    await sshExec(cfg, `cat > ${REMOTE_DIR}/${name} && chmod +x ${REMOTE_DIR}/${name}`, {
      input: content,
      timeoutMs: 30000,
    });
  }

  const rcloneB64 = await getRcloneConfigBase64(cfg);
  await sshExec(
    cfg,
    'base64 -d > ~/.config/rclone/rclone.conf && chmod 600 ~/.config/rclone/rclone.conf',
    { input: rcloneB64, timeoutMs: 20000 }
  );
  return { ok: true };
}

async function checkPackerHealth(cfg = loadConfig()) {
  const p = getPackerConfig(cfg);
  if (!isPackerConfigured(cfg)) {
    return { configured: false, reachable: false, steamAuthorized: false };
  }

  const probe = [
    `printf 'steamcmd=%s\\n' "$([ -x /usr/games/steamcmd ] && echo 1 || echo 0)"`,
    `printf 'rclone=%s\\n' "$(command -v rclone >/dev/null 2>&1 && echo 1 || echo 0)"`,
    `printf 'rclone_conf=%s\\n' "$([ -s ~/.config/rclone/rclone.conf ] && echo 1 || echo 0)"`,
    `printf 'pack_script=%s\\n' "$([ -x ${REMOTE_DIR}/pack-job.sh ] && echo 1 || echo 0)"`,
    `printf 'connect_cache=%s\\n' "$(grep -q '"ConnectCache"' ~/.local/share/Steam/config/config.vdf 2>/dev/null && echo 1 || echo 0)"`,
    `printf 'steam_user=%s\\n' "$(cat ${REMOTE_STATE_DIR}/steam_authorized 2>/dev/null | head -n 1)"`,
    `printf 'disk_free_gb=%s\\n' "$(df -BG --output=avail / | tail -n 1 | tr -dc 0-9)"`,
  ].join('; ');

  try {
    const { stdout } = await sshExec(cfg, probe, { timeoutMs: 20000 });
    const map = {};
    for (const line of stdout.split(/\r?\n/)) {
      const idx = line.indexOf('=');
      if (idx > 0) map[line.slice(0, idx)] = line.slice(idx + 1).trim();
    }
    const hasConnectCache = map.connect_cache === '1';
    const authorizedUser = map.steam_user || (hasConnectCache ? p.steamUser : '');
    const steamAuthorized = hasConnectCache || (Boolean(map.steam_user) && (!p.steamUser || map.steam_user === p.steamUser));
    return {
      configured: true,
      reachable: true,
      host: p.host,
      steamcmd: map.steamcmd === '1',
      rclone: map.rclone === '1',
      rcloneConf: map.rclone_conf === '1',
      scriptsDeployed: map.pack_script === '1',
      diskFreeGb: Number(map.disk_free_gb || 0),
      steamUserAuthorized: authorizedUser,
      steamAuthorized,
    };
  } catch (err) {
    return { configured: true, reachable: false, host: p.host, error: err.message, steamAuthorized: false };
  }
}

/**
 * Abre uma janela de terminal no Windows com SSH interativo para a autorizacao unica da Steam (senha + Steam Guard).
 */
function openSteamAuthTerminal(cfg = loadConfig()) {
  const p = getPackerConfig(cfg);
  if (!p.steamUser) throw new Error('Informe o "Usuário Steam" em Configurações → Servidor de Empacotamento.');
  if (!isPackerConfigured(cfg)) throw new Error('Servidor de empacotamento não configurado.');
  const { sshBin } = resolveExecutablePaths(cfg);

  const args = [
    '-t',
    '-i', p.keyPath,
    '-o', 'StrictHostKeyChecking=no',
    '-o', 'UserKnownHostsFile=NUL',
    '-o', 'LogLevel=ERROR',
    `${p.user}@${p.host}`,
    `${REMOTE_DIR}/steam-auth.sh ${p.steamUser}`,
  ];

  const child = spawn('cmd.exe', ['/c', 'start', 'Autorizar Steam no Servidor Oracle', sshBin, ...args], {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();
  return { ok: true };
}

async function readRemotePackStatus(cfg = loadConfig()) {
  const { stdout } = await sshExec(
    cfg,
    `cat ${REMOTE_STATE_DIR}/status.json 2>/dev/null || echo '{}'`,
    { timeoutMs: 15000 }
  );
  try {
    return JSON.parse(stdout || '{}');
  } catch {
    return {};
  }
}

async function readRemotePackLogTail(cfg = loadConfig(), lines = 20) {
  const { stdout } = await sshExec(
    cfg,
    `tail -n ${Number(lines) || 20} ${REMOTE_STATE_DIR}/current-job.log 2>/dev/null || true`,
    { timeoutMs: 15000 }
  );
  return stdout;
}

/**
 * Dispara o empacotamento no servidor remoto (em background com nohup/setsid) e acompanha o progresso
 * ate concluir, emitindo onProgress({ percent, message }). Retorna o registro final do catalogo.
 */
async function packGameOnRemoteServer(appId, { platform = 'auto', cfg = loadConfig(), onProgress = () => {} } = {}) {
  const cleanId = String(appId || '').trim();
  if (!/^\d+$/.test(cleanId)) throw new Error('AppID inválido.');
  if (!['auto', 'linux', 'windows'].includes(platform)) throw new Error('Plataforma inválida.');

  const p = getPackerConfig(cfg);
  if (!p.steamUser) throw new Error('Informe o "Usuário Steam" em Configurações → Servidor de Empacotamento.');

  onProgress({ percent: 1, message: 'Verificando servidor de empacotamento Oracle...' });
  let health = await checkPackerHealth(cfg);
  if (!health.reachable) {
    throw new Error(`Servidor de empacotamento inacessível: ${health.error || 'sem resposta SSH'}`);
  }
  if (!health.scriptsDeployed || !health.rcloneConf) {
    onProgress({ percent: 2, message: 'Atualizando scripts e credenciais no servidor Oracle...' });
    await deployPackerServer(cfg);
    health = await checkPackerHealth(cfg);
  } else {
    // Mantem scripts sempre atualizados com a versao do repositorio
    await deployPackerServer(cfg).catch(() => {});
  }
  if (!health.steamAuthorized) {
    throw new Error(
      'A conta Steam ainda não foi autorizada no servidor. Na aba "Empacotar Jogo Local", clique em "Autorizar Steam no Servidor (1 vez)" e conclua o login.'
    );
  }

  const current = await readRemotePackStatus(cfg).catch(() => ({}));
  if (current?.state && !['done', 'error'].includes(current.state)) {
    const ageMs = Date.now() - Date.parse(current.updated_at || 0);
    if (Number.isFinite(ageMs) && ageMs < 10 * 60 * 1000) {
      throw new Error(`O servidor já está empacotando "${current.name || current.appid}" (${current.percent}%). Aguarde terminar.`);
    }
  }

  const cmd =
    `rm -f ${REMOTE_STATE_DIR}/status.json; ` +
    `nohup setsid ${REMOTE_DIR}/pack-job.sh '${cleanId}' '${platform}' '${p.steamUser}' '${p.remote}' '' ` +
    `>/dev/null 2>&1 < /dev/null & echo STARTED`;
  const { stdout } = await sshExec(cfg, cmd, { timeoutMs: 20000 });
  if (!stdout.includes('STARTED')) throw new Error('Falha ao iniciar o job no servidor remoto.');

  onProgress({ percent: 3, message: 'Job enviado ao servidor Oracle. Acompanhando progresso...' });

  const startedAt = Date.now();
  const maxMs = 8 * 60 * 60 * 1000;
  let consecutiveErrors = 0;

  while (Date.now() - startedAt < maxMs) {
    await sleep(4000);
    let st;
    try {
      st = await readRemotePackStatus(cfg);
      consecutiveErrors = 0;
    } catch (err) {
      consecutiveErrors += 1;
      if (consecutiveErrors >= 8) {
        throw new Error(`Perdi a conexão com o servidor de empacotamento: ${err.message}. O job continua no servidor; reabra para ver o status.`);
      }
      continue;
    }

    if (!st || !st.state || String(st.appid) !== cleanId) continue;

    onProgress({
      percent: Number(st.percent || 0),
      message: st.message || '',
      platform: st.platform || '',
      name: st.name || '',
    });

    if (st.state === 'error') {
      const tail = await readRemotePackLogTail(cfg, 6).catch(() => '');
      throw new Error(`${st.error || st.message || 'Falha no empacotamento remoto.'}${tail ? `\n${tail}` : ''}`);
    }
    if (st.state === 'done') {
      const catalog = await getCatalog(cfg).catch(() => []);
      return (
        catalog.find((g) => String(g.appid) === cleanId) ||
        { appid: cleanId, name: st.name || `AppID ${cleanId}`, platform: st.platform }
      );
    }
  }

  throw new Error('Tempo limite (8 h) excedido aguardando o empacotamento remoto.');
}

module.exports = {
  isPackerConfigured,
  getPackerConfig,
  deployPackerServer,
  checkPackerHealth,
  openSteamAuthTerminal,
  readRemotePackStatus,
  packGameOnRemoteServer,
};
