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
  if (appName === 'Desktop') {
    args.push('--absolute-mouse');
    args.push('--no-quit-after');
  } else {
    args.push('--quit-after');
  }
  args.push('stream', hostIp, appName);

  closeExistingMoonlightIfAny();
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
};
