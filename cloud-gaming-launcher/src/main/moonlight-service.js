'use strict';

const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { loadConfig, resolveExecutablePaths } = require('./config-store');
const { runRemoteSshCommand } = require('./ssh-service');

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

function unwrapQtByteArrayPem(rawStr) {
  const s = String(rawStr || '');
  const match = s.match(/(-----BEGIN [A-Z ]+-----[\s\S]+?-----END [A-Z ]+-----)/);
  if (!match) return '';
  return `${match[1].replace(/\r\n/g, '\n').trim()}\n`;
}

function derLen(len) {
  if (len < 0x80) return Buffer.from([len]);
  if (len < 0x100) return Buffer.from([0x81, len]);
  return Buffer.from([0x82, (len >> 8) & 0xff, len & 0xff]);
}

function derWrap(tag, contentBuf) {
  return Buffer.concat([Buffer.from([tag]), derLen(contentBuf.length), contentBuf]);
}

/**
 * Gera um certificado X.509 RSA-2048 autoassinado (CN=NVIDIA GameStream Client) em puro Node.js
 * com validade ampla (2020 a 2046) para evitar X509_V_ERR_CERT_NOT_YET_VALID caso o relogio local do Windows esteja adiantado.
 */
function generateGameStreamClientIdentity() {
  const { publicKey: spkiDer, privateKey: keyPem } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  // sha256WithRSAEncryption OID 1.2.840.113549.1.1.11 + NULL
  const sigAlgDer = Buffer.from('300d06092a864886f70d01010b0500', 'hex');
  // Positive 8-byte serial number
  const serialBytes = crypto.randomBytes(8);
  serialBytes[0] &= 0x7f;
  if (serialBytes[0] === 0) serialBytes[0] = 1;
  const serialDer = derWrap(0x02, serialBytes);

  // CN=NVIDIA GameStream Client (OID 2.5.4.3)
  const cnOid = Buffer.from('0603550403', 'hex');
  const cnVal = derWrap(0x0c, Buffer.from('NVIDIA GameStream Client', 'utf8'));
  const nameDer = derWrap(0x30, derWrap(0x31, derWrap(0x30, Buffer.concat([cnOid, cnVal]))));

  // Validity: 2020-01-01 00:00:00Z .. 2046-01-01 00:00:00Z
  const validityDer = derWrap(
    0x30,
    Buffer.concat([
      derWrap(0x17, Buffer.from('200101000000Z', 'ascii')),
      derWrap(0x17, Buffer.from('460101000000Z', 'ascii')),
    ])
  );

  const tbsDer = derWrap(
    0x30,
    Buffer.concat([serialDer, sigAlgDer, nameDer, validityDer, nameDer, spkiDer])
  );

  const signature = crypto.sign('sha256', tbsDer, keyPem);
  const sigBitString = derWrap(0x03, Buffer.concat([Buffer.from([0x00]), signature]));
  const certDer = derWrap(0x30, Buffer.concat([tbsDer, sigAlgDer, sigBitString]));

  const b64Lines = certDer.toString('base64').match(/.{1,64}/g).join('\n');
  const certPem = `-----BEGIN CERTIFICATE-----\n${b64Lines}\n-----END CERTIFICATE-----\n`;
  const normalizedKeyPem = `${keyPem.replace(/\r\n/g, '\n').trim()}\n`;

  return { certPem, keyPem: normalizedKeyPem };
}

/**
 * Le o par (certificate, key) do cliente Moonlight no Registro do Windows;
 * caso ausente, invalido ou com data NotBefore futura (>2023) frente aos servidores NTP da Vast.ai,
 * gera e grava um par X.509 RSA-2048 (2020-2046) compativel com o Moonlight Qt.
 */
function getOrInitMoonlightClientIdentity() {
  if (process.platform !== 'win32') {
    throw new Error('Sincronização de Registro do Moonlight disponível apenas no Windows.');
  }

  const psRead = [
    "$regPath = 'HKCU:\\Software\\Moonlight Game Streaming Project\\Moonlight'",
    'if (-not (Test-Path -LiteralPath $regPath)) { New-Item -Path $regPath -Force | Out-Null }',
    '$props = Get-ItemProperty -LiteralPath $regPath -ErrorAction SilentlyContinue',
    '$cert = if ($props) { [string]$props.certificate } else { "" }',
    '$key = if ($props) { [string]$props.key } else { "" }',
    '@{ cert = $cert; key = $key } | ConvertTo-Json -Compress',
  ].join('; ');

  const rawJson = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psRead], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 8000,
  });

  const parsed = JSON.parse(rawJson.trim());
  let certPem = unwrapQtByteArrayPem(parsed.cert);
  let keyPem = unwrapQtByteArrayPem(parsed.key);
  let needRegen = !certPem || !keyPem;

  if (!needRegen) {
    try {
      const x509 = new crypto.X509Certificate(certPem);
      const privKey = crypto.createPrivateKey(keyPem);
      const pubMatches =
        x509.publicKey.export({ type: 'spki', format: 'pem' }) ===
        crypto.createPublicKey(privKey).export({ type: 'spki', format: 'pem' });
      const validFromYear = new Date(x509.validFrom).getUTCFullYear();
      if (!pubMatches || !x509.verify(x509.publicKey) || validFromYear > 2023) {
        needRegen = true;
      }
    } catch {
      needRegen = true;
    }
  }

  if (needRegen) {
    closeExistingMoonlightIfAny();
    const generated = generateGameStreamClientIdentity();
    certPem = generated.certPem;
    keyPem = generated.keyPem;

    const certB64 = Buffer.from(certPem, 'utf8').toString('base64');
    const keyB64 = Buffer.from(keyPem, 'utf8').toString('base64');
    const psWrite = [
      "$regPath = 'HKCU:\\Software\\Moonlight Game Streaming Project\\Moonlight'",
      `$c = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${certB64}')).Replace("\`r\`n", "\`n")`,
      `$k = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${keyB64}')).Replace("\`r\`n", "\`n")`,
      'Set-ItemProperty -LiteralPath $regPath -Name certificate -Value "@ByteArray($c)"',
      'Set-ItemProperty -LiteralPath $regPath -Name key -Value "@ByteArray($k)"',
    ].join('; ');

    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psWrite], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 8000,
    });
  }

  return { certPem, keyPem };
}

/**
 * Grava ou atualiza a entrada 'Cloud-Rig' no Registro do Moonlight com o srvcert X.509 exato (1038+ bytes LF),
 * UUID e IP Tailscale da VM atual, eliminando 100% qualquer possibilidade de srvcert vazio (66 bytes) ou Error 401.
 */
function writeCloudRigHostToRegistry({ hostIp, uuid, srvCertPem }) {
  if (process.platform !== 'win32') return;
  const cleanIp = String(hostIp || '').trim();
  const cleanUuid = String(uuid || '').trim();
  const cleanCert = unwrapQtByteArrayPem(srvCertPem);
  if (!cleanIp || !cleanUuid || cleanCert.length < 300) {
    throw new Error('Dados de certificado do Sunshine incompletos para gravação no Registro.');
  }

  const certB64 = Buffer.from(cleanCert, 'utf8').toString('base64');
  const ipSafe = cleanIp.replace(/'/g, '');
  const uuidSafe = cleanUuid.replace(/'/g, '');

  const psWrite = [
    "$base = 'HKCU:\\Software\\Moonlight Game Streaming Project\\Moonlight\\hosts'",
    'if (-not (Test-Path -LiteralPath $base)) { New-Item -Path $base -Force | Out-Null }',
    "$subkeys = @(Get-ChildItem -LiteralPath $base -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -match '^\\d+$' } | Sort-Object { [int]$_.PSChildName })",
    "$keep = @($subkeys | Where-Object { $p = Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue; $p -and $p.hostname -ne 'Cloud-Rig' -and $p.uuid -ne '" + uuidSafe + "' })",
    "$tmp = 'HKCU:\\Software\\Moonlight Game Streaming Project\\Moonlight\\hosts_sync_tmp'",
    'Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue',
    'New-Item -Path $tmp -Force | Out-Null',
    '$idx = 1',
    'foreach ($k in $keep) { Copy-Item -LiteralPath $k.PSPath -Destination "$tmp\\$idx" -Recurse -Force; $idx++ }',
    '$target = "$tmp\\$idx"',
    'New-Item -Path $target -Force | Out-Null',
    `$pem = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${certB64}')).Replace("\`r\`n", "\`n")`,
    '$byteArrCert = "@ByteArray($pem)"',
    "Set-ItemProperty -LiteralPath $target -Name hostname -Value 'Cloud-Rig'",
    "Set-ItemProperty -LiteralPath $target -Name customname -Value 'false'",
    `Set-ItemProperty -LiteralPath $target -Name uuid -Value '${uuidSafe}'`,
    "Set-ItemProperty -LiteralPath $target -Name mac -Value '@ByteArray()'",
    "Set-ItemProperty -LiteralPath $target -Name localaddress -Value ''",
    'New-ItemProperty -LiteralPath $target -Name localport -PropertyType DWord -Value 0 -Force | Out-Null',
    "Set-ItemProperty -LiteralPath $target -Name remoteaddress -Value ''",
    'New-ItemProperty -LiteralPath $target -Name remoteport -PropertyType DWord -Value 0 -Force | Out-Null',
    "Set-ItemProperty -LiteralPath $target -Name ipv6address -Value ''",
    'New-ItemProperty -LiteralPath $target -Name ipv6port -PropertyType DWord -Value 0 -Force | Out-Null',
    `Set-ItemProperty -LiteralPath $target -Name manualaddress -Value '${ipSafe}'`,
    'New-ItemProperty -LiteralPath $target -Name manualport -PropertyType DWord -Value 47989 -Force | Out-Null',
    "Set-ItemProperty -LiteralPath $target -Name nvidiasw -Value 'false'",
    'Set-ItemProperty -LiteralPath $target -Name srvcert -Value $byteArrCert',
    'New-ItemProperty -LiteralPath $tmp -Name size -PropertyType QWord -Value $idx -Force | Out-Null',
    'Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue',
    "Rename-Item -LiteralPath $tmp -NewName 'hosts' -Force",
  ].join('; ');

  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psWrite], {
    stdio: 'ignore',
    windowsHide: true,
    timeout: 12000,
  });
}

function clearCloudRigHostsFromRegistry() {
  if (process.platform !== 'win32') return;
  const psScript = [
    "$base = 'HKCU:\\Software\\Moonlight Game Streaming Project\\Moonlight\\hosts'",
    'if (-not (Test-Path -LiteralPath $base)) { exit 0 }',
    "$subkeys = @(Get-ChildItem -LiteralPath $base -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -match '^\\d+$' } | Sort-Object { [int]$_.PSChildName })",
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
    // Ignora falha nao-critica
  }
}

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
    // Ignora
  }
}

/**
 * Valida via TLS mutuo real (porta 47984 /applist) que o Sunshine aceita o certificado do Moonlight com status_code="200".
 */
function verifyMutualTlsPairing({ hostIp, clientCertPem, clientKeyPem, srvCertPem, timeoutMs = 8000 }) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: hostIp,
        port: 47984,
        path: '/applist',
        method: 'GET',
        cert: clientCertPem,
        key: clientKeyPem,
        ca: srvCertPem,
        rejectUnauthorized: true,
        checkServerIdentity: () => undefined,
        timeout: timeoutMs,
      },
      (res) => {
        let body = '';
        res.on('data', (c) => { body += c.toString('utf8'); });
        res.on('end', () => {
          if (res.statusCode === 200 && /status_code="200"/i.test(body)) {
            resolve({ ok: true, statusCode: res.statusCode, body });
          } else {
            reject(new Error(`Verificação mTLS 47984 retornou HTTP ${res.statusCode}: ${body.slice(0, 240)}`));
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Timeout verificando mTLS 47984 do Sunshine.')));
    req.on('error', reject);
    req.end();
  });
}

/**
 * Sincroniza criptograficamente os certificados X.509 entre Moonlight (Windows) e Sunshine (VM) via SSH,
 * sem depender do fluxo interativo 'Moonlight.exe pair' (eliminando srvcert vazio e Error 401).
 */
async function syncSunshineZeroPin(hostIp) {
  const { certPem: clientCertPem, keyPem: clientKeyPem } = getOrInitMoonlightClientIdentity();
  const clientCertB64 = Buffer.from(clientCertPem, 'utf8').toString('base64');

  const { stdout } = await runRemoteSshCommand(
    hostIp,
    `/opt/cloud-gaming/scripts/sync-sunshine-cert.sh '${clientCertB64}'`,
    { timeoutMs: 45000, retries: 2 }
  );

  const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const jsonLine = lines[lines.length - 1] || '{}';
  const remote = JSON.parse(jsonLine);
  if (!remote.ok || !remote.uuid || !remote.srvcert) {
    throw new Error(`Falha ao sincronizar certificado com Sunshine: ${remote.error || stdout}`);
  }

  const srvCertPem = unwrapQtByteArrayPem(remote.srvcert);
  closeExistingMoonlightIfAny();
  writeCloudRigHostToRegistry({
    hostIp,
    uuid: remote.uuid,
    srvCertPem,
  });

  // Confirma handshake TLS mutuo real na porta 47984 antes de liberar o Moonlight
  await verifyMutualTlsPairing({
    hostIp,
    clientCertPem,
    clientKeyPem,
    srvCertPem,
  });

  return {
    ok: true,
    uuid: remote.uuid,
  };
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

async function autoPairMoonlight(hostIp) {
  return syncSunshineZeroPin(hostIp);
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
  const bitrate = String(cfg.STREAM_BITRATE_KBPS || '15000');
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
  getOrInitMoonlightClientIdentity,
  syncSunshineZeroPin,
  verifyMutualTlsPairing,
  autoPairMoonlight,
  launchMoonlightStream,
  clearCloudRigHostsFromRegistry,
  syncCloudRigHostIpInRegistry,
  writeCloudRigHostToRegistry,
};
