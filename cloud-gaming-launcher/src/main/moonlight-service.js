'use strict';

const http = require('node:http');
const https = require('node:https');
const { spawn, execFileSync } = require('node:child_process');
const { loadConfig, resolveExecutablePaths } = require('./config-store');

function closeExistingMoonlightIfAny() {
  try {
    execFileSync('taskkill.exe', ['/F', '/IM', 'Moonlight.exe'], {
      stdio: 'ignore',
      windowsHide: true,
    });
  } catch {
    // Moonlight nao estava aberto
  }
}

/**
 * Remove entradas antigas 'Cloud-Rig' do Registro do Moonlight no Windows antes de um novo pareamento,
 * evitando 'Certificate verification failed (Error 401)' causado por srvcert antigo em cache.
 * Preserva quaisquer outros PCs locais que o usuario tenha pareado no Moonlight.
 */
function clearCloudRigHostsFromRegistry() {
  if (process.platform !== 'win32') return;
  const psScript = [
    "$base = 'HKCU:\\Software\\Moonlight Game Streaming Project\\Moonlight\\hosts'",
    'if (-not (Test-Path -LiteralPath $base)) { exit 0 }',
    "$subkeys = @(Get-ChildItem -LiteralPath $base -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -match '^\\d+$' } | Sort-Object { [int]$_.PSChildName })",
    'if ($subkeys.Count -eq 0) { Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue; exit 0 }',
    "$keep = @($subkeys | Where-Object { (Get-ItemProperty -LiteralPath $_.PSPath -Name hostname -ErrorAction SilentlyContinue).hostname -ne 'Cloud-Rig' })",
    'if ($keep.Count -eq 0) { Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue; exit 0 }',
    'if ($keep.Count -eq $subkeys.Count) { exit 0 }',
    "$tmp = 'HKCU:\\Software\\Moonlight Game Streaming Project\\Moonlight\\hosts_tmp_clean'",
    'Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue',
    'New-Item -Path $tmp -Force | Out-Null',
    '$idx = 1',
    'foreach ($k in $keep) { Copy-Item -LiteralPath $k.PSPath -Destination "$tmp\\$idx" -Recurse -Force; $idx++ }',
    'New-ItemProperty -LiteralPath $tmp -Name size -PropertyType QWord -Value $keep.Count -Force | Out-Null',
    'Remove-Item -LiteralPath $base -Recurse -Force',
    "Rename-Item -LiteralPath $tmp -NewName 'hosts' -Force",
  ].join('; ');

  try {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 8000,
    });
  } catch {
    // Ignora falha nao-critica de limpeza de cache do Registro
  }
}

/**
 * Atualiza o endereco IP Tailscale efemero (100.x.y.z) na entrada 'Cloud-Rig' ja pareada no Moonlight,
 * garantindo conexao Zero-PIN instantanea em qualquer nova VM efemera sem conflito de IP antigo.
 */
function syncCloudRigHostIpInRegistry(hostIp) {
  if (process.platform !== 'win32' || !hostIp) return;
  const safeIp = String(hostIp).replace(/[^0-9a-fA-F.:]/g, '');
  if (!safeIp) return;

  const psScript = [
    "$base = 'HKCU:\\Software\\Moonlight Game Streaming Project\\Moonlight\\hosts'",
    'if (-not (Test-Path -LiteralPath $base)) { exit 0 }',
    'Get-ChildItem -LiteralPath $base -ErrorAction SilentlyContinue | ForEach-Object {',
    '  $p = Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue',
    "  if ($p -and $p.hostname -eq 'Cloud-Rig') {",
    `    Set-ItemProperty -LiteralPath $_.PSPath -Name manualaddress -Value '${safeIp}' -ErrorAction SilentlyContinue`,
    `    if ($p.localaddress) { Set-ItemProperty -LiteralPath $_.PSPath -Name localaddress -Value '${safeIp}' -ErrorAction SilentlyContinue }`,
    '  }',
    '}',
  ].join('; ');

  try {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 6000,
    });
  } catch {
    // Ignora caso chave ainda nao exista
  }
}

/**
 * Verifica se o Sunshine ja esta aceitando conexoes no tunel Tailscale
 * (47989 usa HTTP GameStream /serverinfo; 47990 e 47984 usam HTTPS).
 */
function checkSunshineReady(hostIp, port = 47989, timeoutMs = 3500) {
  return new Promise((resolve) => {
    const useHttps = Number(port) === 47990 || Number(port) === 47984;
    const client = useHttps ? https : http;
    const reqOpts = {
      hostname: hostIp,
      port,
      path: Number(port) === 47990 ? '/' : '/serverinfo',
      method: 'GET',
      timeout: timeoutMs,
    };
    if (useHttps) {
      reqOpts.rejectUnauthorized = false;
    }

    const req = client.request(reqOpts, (res) => {
      res.resume();
      resolve(res.statusCode >= 200 && res.statusCode < 500);
    });

    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
    req.end();
  });
}

function requestSunshineApi({ hostIp, method, apiPath, username = 'admin', password = 'cloudgaming123', bodyObj = null }) {
  return new Promise((resolve, reject) => {
    const auth = Buffer.from(`${username}:${password}`).toString('base64');
    const body = bodyObj ? JSON.stringify(bodyObj) : null;
    const headers = { Authorization: `Basic ${auth}` };
    if (body) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(body);
    }

    const req = https.request(
      {
        hostname: hostIp,
        port: 47990,
        path: apiPath,
        method,
        rejectUnauthorized: false,
        timeout: 8000,
        headers,
      },
      (res) => {
        let data = '';
        res.on('data', (c) => { data += c.toString('utf8'); });
        res.on('end', () => resolve({ statusCode: res.statusCode, body: data }));
      }
    );

    req.on('timeout', () => req.destroy(new Error('Timeout na API HTTPS do Sunshine (47990).')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

/**
 * Aprova o PIN de pareamento consultando GET /api/pin (Sunshine 2026+ exige pairing_id)
 * e enviando POST /api/pin diretamente via HTTPS sobre o tunel Tailscale.
 */
async function submitPinToSunshineApi({
  hostIp,
  pin,
  username = 'admin',
  password = 'cloudgaming123',
  deviceName = 'Windows11-Launcher',
}) {
  let pairingId = '';

  for (let attempt = 1; attempt <= 8; attempt++) {
    const getRes = await requestSunshineApi({ hostIp, method: 'GET', apiPath: '/api/pin', username, password });
    try {
      const parsed = JSON.parse(getRes.body || '{}');
      const list = parsed.pairings || [];
      if (list.length > 0 && list[0].id) {
        pairingId = list[0].id;
        break;
      }
    } catch {
      // aguarda requisicao pendente aparecer
    }
    await new Promise((r) => setTimeout(r, 900));
  }

  const payloadObj = pairingId
    ? { pairing_id: pairingId, pin: String(pin), name: deviceName }
    : { pin: String(pin), name: deviceName };

  const postRes = await requestSunshineApi({
    hostIp,
    method: 'POST',
    apiPath: '/api/pin',
    username,
    password,
    bodyObj: payloadObj,
  });

  let resObj = {};
  try { resObj = JSON.parse(postRes.body || '{}'); } catch { /* ignore */ }
  if (postRes.statusCode >= 300 || resObj.status === false) {
    throw new Error(`Sunshine recusou o PIN (${postRes.statusCode}): ${postRes.body}`);
  }
  return postRes.body;
}

/**
 * Realiza pareamento automatico de 1 clique (Moonlight.exe pair --pin XXXX + POST /api/pin no Sunshine).
 */
function autoPairMoonlight(hostIp, cfg = loadConfig()) {
  return new Promise((resolve, reject) => {
    const { moonlightBin } = resolveExecutablePaths(cfg);
    if (!moonlightBin) {
      reject(new Error('Moonlight.exe não encontrado. Instale via aba Diagnóstico.'));
      return;
    }

    closeExistingMoonlightIfAny();
    clearCloudRigHostsFromRegistry();
    const randomPin = String(Math.floor(1000 + Math.random() * 9000));
    const child = spawn(moonlightBin, ['--pin', randomPin, 'pair', hostIp], {
      windowsHide: false,
    });

    let output = '';
    child.stdout?.on('data', (d) => { output += d.toString('utf8'); });
    child.stderr?.on('data', (d) => { output += d.toString('utf8'); });

    // Aguarda 2 segundos para o Moonlight abrir a requisicao TLS de pareamento e entao aprova via API REST do Sunshine
    const timer = setTimeout(async () => {
      try {
        await submitPinToSunshineApi({ hostIp, pin: randomPin });
      } catch (err) {
        // Nao aborta imediatamente pois o usuario tambem pode aprovar manualmente caso tenha mudado a senha
        output += `\n[Aviso API PIN] ${err.message}`;
      }
    }, 2000);

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 || /paired|already paired/i.test(output)) {
        resolve({ ok: true, pin: randomPin, output });
      } else {
        reject(new Error(`Pareamento do Moonlight encerrou com código ${code}. Detalhes: ${output || 'sem saída'}`));
      }
    });
  });
}

/**
 * Inicia a transmissao do jogo no Moonlight e retorna o ChildProcess monitorado.
 */
function launchMoonlightStream({ hostIp, appName = 'Steam', cfg = loadConfig() }) {
  const { moonlightBin } = resolveExecutablePaths(cfg);
  if (!moonlightBin) {
    throw new Error('Moonlight.exe não encontrado. Instale o Moonlight antes de conectar.');
  }

  const res = String(cfg.STREAM_RESOLUTION || '1920x1080');
  const fps = String(cfg.STREAM_FPS || '60');
  const bitrate = String(cfg.STREAM_BITRATE_KBPS || '20000');
  const fullscreen = String(cfg.STREAM_FULLSCREEN || 'true').toLowerCase() === 'true';

  const args = [];

  if (res === '2560x1440') {
    args.push('--1440');
  } else if (res === '1280x720') {
    args.push('--720');
  } else {
    args.push('--1080');
  }

  args.push('--fps', fps);
  args.push('--bitrate', bitrate);
  args.push('--display-mode', fullscreen ? 'fullscreen' : 'windowed');
  args.push('--no-vsync');
  args.push('--no-frame-pacing');
  args.push('--game-optimization');
  args.push('--no-absolute-mouse');
  if (appName === 'Desktop') {
    args.push('--no-quit-after');
  } else {
    args.push('--quit-after');
  }
  args.push('stream', hostIp, appName);

  closeExistingMoonlightIfAny();
  syncCloudRigHostIpInRegistry(hostIp);
  const child = spawn(moonlightBin, args, {
    windowsHide: false,
    stdio: 'ignore',
  });

  return child;
}

module.exports = {
  checkSunshineReady,
  submitPinToSunshineApi,
  autoPairMoonlight,
  launchMoonlightStream,
  clearCloudRigHostsFromRegistry,
  syncCloudRigHostIpInRegistry,
};
