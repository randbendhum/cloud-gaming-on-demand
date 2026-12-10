'use strict';

const VAST_API_HOST = 'https://console.vast.ai';
const VAST_API_BASE = `${VAST_API_HOST}/api/v0`;

// Ranking interno de desempenho real em jogos 1080p/1440p para placas NVIDIA com NVENC (RTX, GTX e Quadro)
const GPU_GAMING_SCORE_RULES = [
  { pattern: /\bRTX\s*5090\b/i, score: 100, series: 50, family: 'rtx' },
  { pattern: /\bRTX\s*4090\b/i, score: 96, series: 40, family: 'rtx' },
  { pattern: /\bRTX\s*5080\b/i, score: 90, series: 50, family: 'rtx' },
  { pattern: /\bRTX\s*4080\s*SUPER\b/i, score: 86, series: 40, family: 'rtx' },
  { pattern: /\bRTX\s*4080\b/i, score: 84, series: 40, family: 'rtx' },
  { pattern: /\bRTX\s*5070\s*TI\b/i, score: 82, series: 50, family: 'rtx' },
  { pattern: /\bRTX\s*4070\s*TI\s*SUPER\b/i, score: 80, series: 40, family: 'rtx' },
  { pattern: /\bRTX\s*4070\s*TI\b/i, score: 77, series: 40, family: 'rtx' },
  { pattern: /\bRTX\s*5070\b/i, score: 76, series: 50, family: 'rtx' },
  { pattern: /\bRTX\s*4070\s*(?:SUPER|S)\b/i, score: 75, series: 40, family: 'rtx' },
  { pattern: /\bRTX\s*3090\s*TI\b/i, score: 74, series: 30, family: 'rtx' },
  { pattern: /\bRTX\s*3090\b/i, score: 73, series: 30, family: 'rtx' },
  { pattern: /\bRTX\s*4070\b/i, score: 71, series: 40, family: 'rtx' },
  { pattern: /\bRTX\s*3080\s*TI\b/i, score: 70, series: 30, family: 'rtx' },
  { pattern: /\bRTX\s*3080\b/i, score: 68, series: 30, family: 'rtx' },
  { pattern: /\bRTX\s*5060\s*TI\b/i, score: 64, series: 50, family: 'rtx' },
  { pattern: /\bRTX\s*4060\s*TI\b/i, score: 60, series: 40, family: 'rtx' },
  { pattern: /\bRTX\s*3070\s*TI\b/i, score: 59, series: 30, family: 'rtx' },
  { pattern: /\bRTX\s*5060\b/i, score: 58, series: 50, family: 'rtx' },
  { pattern: /\bRTX\s*3070\b/i, score: 57, series: 30, family: 'rtx' },
  { pattern: /\bRTX\s*4060\b/i, score: 53, series: 40, family: 'rtx' },
  { pattern: /\bRTX\s*3060\s*TI\b/i, score: 52, series: 30, family: 'rtx' },
  { pattern: /\bRTX\s*2080\s*TI\b/i, score: 56, series: 20, family: 'rtx' },
  { pattern: /\bRTX\s*2080\s*(?:SUPER|S)\b/i, score: 51, series: 20, family: 'rtx' },
  { pattern: /\bRTX\s*2080\b/i, score: 49, series: 20, family: 'rtx' },
  { pattern: /\bRTX\s*3060\b/i, score: 45, series: 30, family: 'rtx' },
  { pattern: /\bRTX\s*2070\s*(?:SUPER|S)\b/i, score: 46, series: 20, family: 'rtx' },
  { pattern: /\bRTX\s*2070\b/i, score: 42, series: 20, family: 'rtx' },
  { pattern: /\bRTX\s*2060\s*(?:SUPER|S)\b/i, score: 41, series: 20, family: 'rtx' },
  { pattern: /\bRTX\s*2060\b/i, score: 38, series: 20, family: 'rtx' },
  // Placas profissionais Ada/Ampere/Turing com NVENC completo
  { pattern: /\bRTX\s*6000\s*ADA\b/i, score: 92, series: 40, family: 'rtx' },
  { pattern: /\bRTX\s*5000\s*ADA\b/i, score: 82, series: 40, family: 'rtx' },
  { pattern: /\bRTX\s*4000\s*ADA\b/i, score: 66, series: 40, family: 'rtx' },
  { pattern: /\bRTX\s*A6000\b/i, score: 73, series: 30, family: 'rtx' },
  { pattern: /\bRTX\s*A5000\b/i, score: 66, series: 30, family: 'rtx' },
  { pattern: /\bRTX\s*A4000\b/i, score: 52, series: 30, family: 'rtx' },
  { pattern: /\bRTX\s*A2000\b/i, score: 40, series: 30, family: 'rtx' },
  { pattern: /\bQ(?:uadro)?\s*RTX\s*5000\b/i, score: 48, series: 20, family: 'rtx' },
  { pattern: /\bQ(?:uadro)?\s*RTX\s*4000\b/i, score: 42, series: 20, family: 'rtx' },
  { pattern: /\bL4\b/i, score: 50, series: 40, family: 'rtx' },
  // Linha GTX (Turing 16xx + Pascal 10xx) com NVENC — ideal para jogos focados em CPU (Victoria 3, Songs of Syx, KSP) e modo Economico
  { pattern: /\bGTX\s*1080\s*TI\b/i, score: 46, series: 10, family: 'gtx' },
  { pattern: /\bGTX\s*TITAN\s*X[p]?\b/i, score: 44, series: 10, family: 'gtx' },
  { pattern: /\bGTX\s*1080\b/i, score: 40, series: 10, family: 'gtx' },
  { pattern: /\bGTX\s*1660\s*TI\b/i, score: 39, series: 16, family: 'gtx' },
  { pattern: /\bGTX\s*1660\s*(?:SUPER|S)\b/i, score: 38, series: 16, family: 'gtx' },
  { pattern: /\bGTX\s*1070\s*TI\b/i, score: 37, series: 10, family: 'gtx' },
  { pattern: /\bGTX\s*1660\b/i, score: 35, series: 16, family: 'gtx' },
  { pattern: /\bGTX\s*1070\b/i, score: 34, series: 10, family: 'gtx' },
  { pattern: /\bGTX\s*1650\s*(?:SUPER|S)\b/i, score: 31, series: 16, family: 'gtx' },
  { pattern: /\bGTX\s*1060\b/i, score: 28, series: 10, family: 'gtx' },
  { pattern: /\bGTX\s*1650\b/i, score: 26, series: 16, family: 'gtx' },
  // Linha Quadro Pascal/Turing com NVENC (muito baratas na Vast.ai para jogos 2D/simulacao leve)
  { pattern: /\bQuadro\s*P4000\b/i, score: 33, series: 10, family: 'quadro' },
  { pattern: /\bQuadro\s*T1000\b/i, score: 27, series: 16, family: 'quadro' },
  { pattern: /\bQuadro\s*T600\b/i, score: 24, series: 16, family: 'quadro' },
  { pattern: /\bQuadro\s*P2[02]00\b/i, score: 24, series: 10, family: 'quadro' },
];

const VALID_HARDWARE_PROFILES = new Set(['cpu_focus', 'balanced', 'gpu_focus', 'economy']);

/**
 * Calcula espaco em disco NVMe necessario (formula da especificacao: size_gb * 1.4 + 25 GB).
 */
function calculateRequiredDiskGb(sizeGb) {
  const numeric = Math.max(0, Number(sizeGb) || 0);
  return Math.max(30, Math.ceil(numeric * 1.4 + 25));
}

function parseDriverMajorVersion(driverVersion) {
  if (driverVersion == null) return 0;
  const match = String(driverVersion).trim().match(/^(\d+)/);
  return match ? Number(match[1]) : 0;
}

// Paises onde o firewall nacional bloqueia ou degrada severamente ghcr.io (GitHub) e Google Drive (rclone)
const BLOCKED_COUNTRIES = new Set(['CN', 'RU', 'IR', 'BY', 'KP']);

const SOUTH_AMERICA_COUNTRIES = new Set(['AR', 'CL', 'UY', 'PY', 'CO', 'PE', 'EC', 'BO']);
const CENTRAL_CARIBBEAN_COUNTRIES = new Set(['PA', 'CR', 'PR', 'DO', 'MX', 'GT', 'SV', 'HN', 'NI', 'JM', 'TT', 'BS']);
const HIGH_PING_ASIA_OCEANIA = new Set([
  'VN', 'TW', 'JP', 'KR', 'SG', 'IN', 'AU', 'NZ', 'TH', 'ID', 'MY', 'PH', 'HK', 'PK', 'KZ', 'BD', 'LK', 'NP', 'UZ',
]);

const US_FLORIDA_MIAMI_RE = /\b(florida|miami|boca raton|tampa|orlando|jacksonville|fort lauderdale)\b/i;
const US_EAST_SOUTH_RE = /\b(new york|new jersey|virginia|ashburn|georgia|atlanta|north carolina|south carolina|maryland|pennsylvania|delaware|connecticut|massachusetts|district of columbia|texas|dallas|houston|austin|louisiana|alabama|tennessee)\b/i;
const US_CA_WEST_MOUNTAIN_RE = /\b(california|oregon|washington|nevada|utah|arizona|idaho|montana|wyoming|colorado|new mexico|alaska|hawaii|british columbia|alberta|saskatchewan|manitoba)\b/i;

function extractCountryCode(geolocation) {
  if (!geolocation) return '';
  const parts = String(geolocation).split(',').map((s) => s.trim()).filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i--) {
    if (/^[A-Z]{2}$/i.test(parts[i])) {
      return parts[i].toUpperCase();
    }
  }
  return '';
}

function isBlockedGeolocation(geolocation) {
  const cc = extractCountryCode(geolocation);
  return BLOCKED_COUNTRIES.has(cc);
}

/**
 * Bonus de latencia geografica calibrado por rotas de cabos submarinos a partir do Brasil (Monet/Seabras-1/EllaLink).
 * Evita alocar GPUs na Costa Oeste dos EUA/Canada (>210ms) quando ha placas no Brasil, Miami (~105ms) ou Costa Leste (~120ms).
 */
function getGeoLatencyBonus(geolocation) {
  const raw = String(geolocation || '');
  const cc = extractCountryCode(raw);
  if (!cc) return 0;

  if (cc === 'BR') return 52;
  if (SOUTH_AMERICA_COUNTRIES.has(cc)) return 44;

  if (cc === 'US' || cc === 'CA') {
    if (US_CA_WEST_MOUNTAIN_RE.test(raw)) return -14;
    if (US_FLORIDA_MIAMI_RE.test(raw)) return 34;
    if (US_EAST_SOUTH_RE.test(raw)) return 25;
    return 12; // Meio-Oeste EUA / Quebec & Ontario (Leste do Canada)
  }

  if (CENTRAL_CARIBBEAN_COUNTRIES.has(cc)) return 24;
  if (HIGH_PING_ASIA_OCEANIA.has(cc)) return -28;
  // Qualquer outro pais fora das Americas (toda a Europa, ex. BG/PL/ES/UA, Oriente Medio e Africa) tem >230ms via rota transatlantica
  return -18;
}

function classifyGamingGpu(gpuName) {
  const name = String(gpuName || '').trim();
  if (!name) return { isSupported: false, score: 0, series: 0, family: 'none', isLaptop: false };
  const isLaptop = /\b(laptop|mobile|max-q)\b/i.test(name);

  for (const rule of GPU_GAMING_SCORE_RULES) {
    if (rule.pattern.test(name)) {
      const adjustedScore = isLaptop ? Math.max(20, rule.score - 8) : rule.score;
      return {
        isSupported: true,
        score: adjustedScore,
        series: rule.series,
        family: rule.family,
        isLaptop,
      };
    }
  }
  return { isSupported: false, score: 0, series: 0, family: 'none', isLaptop: false };
}

function classifyRtxGpu(gpuName) {
  return classifyGamingGpu(gpuName);
}

function isDriverCompatible(gpuName, driverVersion) {
  const gpu = classifyGamingGpu(gpuName);
  if (!gpu.isSupported) return false;
  const major = parseDriverMajorVersion(driverVersion);
  if (gpu.series >= 50) return major >= 570;
  return major >= 535;
}

/**
 * Classifica o processador (CPU) da oferta para jogos pesados de estrategia/simulacao (ex.: Victoria 3, Songs of Syx).
 * Bloqueia CPUs antigas de 4 nucleos / baixo IPC (i7-7700, Celeron, Pentium, Ryzen 1000, Xeon v1/v2)
 * e pontua arquiteturas modernas (Zen 2/3/4/5 e Intel 9a K / 10a-14a Gen) + bonus de clock GHz.
 */
function classifyGamingCpu(offer = {}) {
  const rawName = offer.cpu_name != null ? String(offer.cpu_name).trim() : '';
  const ghz = Number(offer.cpu_ghz || 0);
  const ghzBonus = ghz >= 4.4 ? 8 : (ghz >= 3.8 ? 5 : (ghz >= 3.4 ? 2 : 0));

  if (!rawName) {
    return { isBlocked: false, isStrong: true, tier: 'unknown', cpuScore: 0, ghzBonus };
  }

  // 1. Bloqueio permanente de processadores obsoletos que causam gargalo severo
  if (
    /\b(Celeron|Pentium|Atom|Athlon)\b/i.test(rawName) ||
    /\bFX-\d{4}/i.test(rawName) ||
    /\bi[3579]-[2-7]\d{3}[A-Z]*\b/i.test(rawName) || // Intel 2a a 7a Gen (ex.: i7-7700, i7-6700, i5-7400)
    /\bi3-[89]\d{3}/i.test(rawName) ||
    /\bRyzen\s+[357]\s+1\d{3}/i.test(rawName) ||      // Zen 1 (2017)
    /\bEPYC\s+7\d{2}1\b/i.test(rawName) ||            // EPYC Naples Zen 1
    (/\bXeon.*\bE[357]-?\d{4}\b/i.test(rawName) && !/\bv[3456]\b/i.test(rawName)) // Xeon v1/v2 (2011-2013)
  ) {
    return { isBlocked: true, isStrong: false, tier: 'blocked', cpuScore: -100, ghzBonus: 0 };
  }

  // 2. Tier S+ (Zen 4 / Zen 5 / Intel 13a-14a Gen / Core Ultra)
  if (
    /\bRyzen\s+[579]\s+[789]\d{3}/i.test(rawName) ||
    /\bThreadripper\s+(PRO\s+)?[79]\d{3}/i.test(rawName) ||
    /\bEPYC\s+[94]\d{3}/i.test(rawName) ||
    /\bi[579]-1[34]\d{3}/i.test(rawName) ||
    /\bCore.*Ultra\s+[579]/i.test(rawName)
  ) {
    return { isBlocked: false, isStrong: true, tier: 'S+', cpuScore: 28, ghzBonus };
  }

  // 3. Tier S (Zen 3 Ryzen 5000 / EPYC Milan 7xx3 / Intel 12a Gen Alder Lake)
  if (
    /\bRyzen\s+[579]\s+5\d{3}/i.test(rawName) ||
    /\bThreadripper\s+(PRO\s+)?5\d{3}/i.test(rawName) ||
    /\bEPYC\s+7[0-9A-Z]{2}3[A-Z]*\b/i.test(rawName) ||
    /\bi[579]-12\d{3}/i.test(rawName)
  ) {
    return { isBlocked: false, isStrong: true, tier: 'S', cpuScore: 22, ghzBonus };
  }

  // 4. Tier A (Zen 2 Ryzen 3000 / EPYC Rome 7xx2 / 7K62 / Intel 9900K/9700K/10a-11a Gen / Xeon Ice Lake+)
  if (
    /\bRyzen\s+[579]\s+3\d{3}/i.test(rawName) ||
    /\bThreadripper\s+(PRO\s+)?3\d{3}/i.test(rawName) ||
    /\bEPYC\s+7[0-9A-Z]{2}2[A-Z]*\b/i.test(rawName) ||
    /\bi[579]-1[01]\d{3}/i.test(rawName) ||
    /\bi[79]-9[79]00[A-Z]*\b/i.test(rawName) ||
    /\bXeon.*(Platinum|Gold)\s+[865][345]\d{2}/i.test(rawName) ||
    /\bXeon\s+w[3579]-/i.test(rawName)
  ) {
    return { isBlocked: false, isStrong: true, tier: 'A', cpuScore: 12, ghzBonus };
  }

  // 5. Tier C Legacy Server (Xeon E5 v3/v4 Haswell/Broadwell 2014-2016 de baixo clock single-core)
  if (/\bXeon.*\bE[57]-\d{4}\s*v[34]\b/i.test(rawName) || /\bXeon.*\b(Bronze|Silver)\b/i.test(rawName)) {
    return { isBlocked: false, isStrong: false, tier: 'C', cpuScore: -15, ghzBonus: 0 };
  }

  // 6. Tier B Intermediario (Intel 8a/9a Gen comuns, Ryzen 2000, Xeon W-21xx/Gold Skylake)
  return { isBlocked: false, isStrong: false, tier: 'B', cpuScore: 2, ghzBonus };
}

function normalizeCpuRamMb(rawCpuRam) {
  if (rawCpuRam == null) return null;
  const n = Number(rawCpuRam);
  if (!Number.isFinite(n) || n <= 0) return 0;
  // A API /bundles da Vast.ai reporta cpu_ram em MB (ex.: 32000 = ~31 GB); se vier < 512 assume GB
  return n < 512 ? n * 1024 : n;
}

/**
 * Calcula o custo real por hora somando GPU + armazenamento NVMe alocado.
 * Na Vast.ai, storage_cost eh expresso em US$/GB/mes (~730 horas/mes).
 */
function calculateEffectiveDph(offer, requiredDiskGb) {
  const diskGb = Number(requiredDiskGb) || 30;
  const dphBase = Number(offer.dph_base ?? offer.dph_total ?? Infinity);
  const storageCostPerGbMonth = Number(offer.storage_cost ?? 0);
  const storageHourly = (diskGb * storageCostPerGbMonth) / 730;
  const computedDph = dphBase + storageHourly;
  const reportedTotal = Number(offer.dph_total ?? 0);
  return Number(Math.max(computedDph, reportedTotal).toFixed(4));
}

/**
 * Filtra rigorosamente e ordena as ofertas da Vast.ai segundo os criterios da Etapa 2.
 */
function filterAndRankOffers(offers, options = {}) {
  const {
    requiredDiskGb = 40,
    maxDph = 0.10,
    minReliability = 0.96,
    minInetDown = 200,
    minInetUp = 60,
    minDiskBw = 350,
    maxInetCostPerGb = 0.03,
    minDirectPorts = 4,
    minPcieBw = 4.5,
    requireKvm = false,
    requireStrongCpu = false,
    hardwareProfile = null,
    excludedMachineIds = null,
  } = options;

  const profile = VALID_HARDWARE_PROFILES.has(String(hardwareProfile || '').toLowerCase())
    ? String(hardwareProfile).toLowerCase()
    : 'balanced';

  const mustBeStrongCpu = profile === 'cpu_focus' || Boolean(requireStrongCpu);
  const minCpuRamMb = profile === 'economy'
    ? 7500
    : (mustBeStrongCpu || profile === 'gpu_focus' ? 14000 : 11500);
  const minCpuCores = profile === 'economy' ? 4 : 6;

  if (!Array.isArray(offers)) return [];
  const excludedSet = excludedMachineIds instanceof Set
    ? excludedMachineIds
    : new Set(Array.isArray(excludedMachineIds) ? excludedMachineIds : []);

  const approved = [];

  for (const offer of offers) {
    if (offer.rentable === false || offer.rented === true) continue;
    if (offer.machine_id != null && excludedSet.has(Number(offer.machine_id))) continue;
    if (isBlockedGeolocation(offer.geolocation)) continue;
    if (Number(offer.num_gpus ?? 1) !== 1) continue;
    if (Number(offer.disk_space ?? 0) < requiredDiskGb) continue;
    if (Number(offer.reliability2 ?? offer.reliability ?? 0) < minReliability) continue;
    if (Number(offer.inet_down ?? 0) < minInetDown) continue;
    if (Number(offer.inet_up ?? 0) < minInetUp) continue;
    if (Number(offer.disk_bw ?? 0) < minDiskBw) continue;
    if (offer.direct_port_count != null && Number(offer.direct_port_count) < minDirectPorts) continue;
    if (offer.pcie_bw != null && Number(offer.pcie_bw) < minPcieBw) continue;
    if (offer.cpu_cores_effective != null && Number(offer.cpu_cores_effective) < minCpuCores) continue;

    const cpuRamMb = normalizeCpuRamMb(offer.cpu_ram);
    if (cpuRamMb !== null && cpuRamMb < minCpuRamMb) continue;

    const cpuInfo = classifyGamingCpu(offer);
    if (cpuInfo.isBlocked) continue;
    if (mustBeStrongCpu && !cpuInfo.isStrong) continue;

    // Custo de trafego de saida (streaming de video)
    const upCost = Number(offer.inet_up_cost ?? 0);
    const downCost = Number(offer.inet_down_cost ?? 0);
    if (upCost > maxInetCostPerGb || downCost > maxInetCostPerGb) continue;

    if (requireKvm && !offer.vms_enabled) continue;

    const gpuInfo = classifyGamingGpu(offer.gpu_name);
    if (!gpuInfo.isSupported) continue;
    if (!isDriverCompatible(offer.gpu_name, offer.driver_version)) continue;

    // Filtragem de familia de GPU conforme perfil de hardware
    if (profile === 'gpu_focus' && (gpuInfo.family !== 'rtx' || gpuInfo.score < 45)) continue;
    if (profile === 'balanced' && gpuInfo.family !== 'rtx' && gpuInfo.score < 34) continue;

    const effectiveDph = calculateEffectiveDph(offer, requiredDiskGb);
    if (effectiveDph > maxDph) continue;

    const latencyBonus = getGeoLatencyBonus(offer.geolocation);
    let rankScore;
    if (profile === 'cpu_focus') {
      // Jogos de estrategia/simulacao (Vic3, Songs of Syx, KSP): CPU Single-Core + Clock dominam, GTX/Quadro/RTX aceitas!
      rankScore = (cpuInfo.cpuScore * 3.0) + (cpuInfo.ghzBonus * 2.0) + (latencyBonus * 1.1) + (gpuInfo.score * 0.25);
    } else if (profile === 'gpu_focus') {
      // Jogos graficos AAA / 1440p: GPU RTX forte em primeiro lugar
      rankScore = (gpuInfo.score * 1.5) + latencyBonus + (cpuInfo.cpuScore * 0.8);
    } else if (profile === 'economy') {
      // Jogos 2D / leves: menor preco/hora + ping baixo + CPU decente (aceita GTX/Quadro baratas)
      rankScore = (latencyBonus * 1.2) + (cpuInfo.cpuScore * 1.2) + cpuInfo.ghzBonus + (gpuInfo.score * 0.2) - (effectiveDph * 350);
    } else {
      // Equilibrado
      rankScore = gpuInfo.score + latencyBonus + (cpuInfo.cpuScore * 1.2) + cpuInfo.ghzBonus;
    }

    approved.push({
      ...offer,
      effectiveDph,
      gamingScore: gpuInfo.score,
      gpuFamily: gpuInfo.family,
      cpuScore: cpuInfo.cpuScore,
      cpuTier: cpuInfo.tier,
      cpuRamGb: cpuRamMb !== null ? Math.round(cpuRamMb / 1024) : null,
      latencyBonus,
      rankScore: Number(rankScore.toFixed(2)),
      hardwareProfile: profile,
      rtxSeries: gpuInfo.series,
    });
  }

  // Ordenacao: Melhor pontuacao para o perfil -> Menor preco/hora (no modo cpu_focus/economy) ou maior GPU -> Maior banda
  approved.sort((a, b) => {
    if (b.rankScore !== a.rankScore) return b.rankScore - a.rankScore;
    if (profile === 'cpu_focus' || profile === 'economy') {
      if (a.effectiveDph !== b.effectiveDph) return a.effectiveDph - b.effectiveDph;
    }
    if (b.gamingScore !== a.gamingScore) return b.gamingScore - a.gamingScore;
    const downDiff = Number(b.inet_down || 0) - Number(a.inet_down || 0);
    if (Math.abs(downDiff) >= 250) return downDiff;
    return a.effectiveDph - b.effectiveDph;
  });

  return approved;
}

class VastApiClient {
  constructor(apiKey) {
    this.apiKey = String(apiKey || '').trim();
  }

  async _request(endpoint, { method = 'GET', body = null, fullApiPath = false } = {}) {
    if (!this.apiKey) {
      throw new Error('VAST_API_KEY não configurada. Preencha na aba Configurações.');
    }

    const headers = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: 'application/json',
    };
    if (body !== null) {
      headers['Content-Type'] = 'application/json';
    }

    const url = fullApiPath ? `${VAST_API_HOST}${endpoint}` : `${VAST_API_BASE}${endpoint}`;
    const res = await fetch(url, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
    });

    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { raw: text };
    }

    if (!res.ok) {
      const detail = json?.msg || json?.error || text || `HTTP ${res.status}`;
      throw new Error(`Vast.ai API (${method} ${endpoint}) falhou [${res.status}]: ${detail}`);
    }

    if (json && json.success === false) {
      throw new Error(`Vast.ai recusou a operação: ${json.msg || JSON.stringify(json)}`);
    }

    return json;
  }

  async getAccountInfo() {
    return this._request('/users/current/');
  }

  async searchApprovedOffers({
    requiredDiskGb,
    maxDph = 0.10,
    requireKvm = false,
    requireStrongCpu = false,
    hardwareProfile = null,
    excludedMachineIds = null,
  }) {
    const profile = VALID_HARDWARE_PROFILES.has(String(hardwareProfile || '').toLowerCase())
      ? String(hardwareProfile).toLowerCase()
      : 'balanced';
    const minCores = profile === 'economy' ? 4 : 6;
    const minRam = profile === 'economy'
      ? 7500
      : (profile === 'cpu_focus' || profile === 'gpu_focus' || requireStrongCpu ? 14000 : 11500);

    const query = {
      verified: { eq: true },
      rentable: { eq: true },
      rented: { eq: false },
      type: 'on-demand',
      num_gpus: { eq: 1 },
      disk_space: { gte: requiredDiskGb },
      reliability2: { gte: 0.96 },
      inet_down: { gte: 200 },
      inet_up: { gte: 60 },
      disk_bw: { gte: 350 },
      pcie_bw: { gte: 4.5 },
      cpu_cores_effective: { gte: minCores },
      cpu_ram: { gte: minRam },
      inet_up_cost: { lte: 0.03 },
      inet_down_cost: { lte: 0.03 },
      direct_port_count: { gte: 4 },
      dph_total: { lte: Number((maxDph * 1.15).toFixed(3)) }, // margem na busca inicial; filtro exato pos-calculo de disco
      order: [['dph_total', 'asc']],
      limit: 180,
      allocated_storage: requiredDiskGb,
    };

    if (requireKvm) {
      query.vms_enabled = { eq: true };
    }

    const data = await this._request('/bundles/', { method: 'POST', body: query });
    const rawOffers = data?.offers || [];

    return filterAndRankOffers(rawOffers, {
      requiredDiskGb,
      maxDph,
      requireKvm,
      requireStrongCpu,
      hardwareProfile: profile,
      excludedMachineIds,
    });
  }

  async createInstance(offerId, { image, diskGb, env = {}, args = null, onstartCmd = '', label = 'cloud-gaming-session' }) {
    const payload = {
      client_id: 'me',
      image,
      disk: diskGb,
      label,
      runtype: 'args',
      env,
    };
    if (Array.isArray(args) && args.length > 0) {
      payload.args = args;
    }
    if (onstartCmd) {
      payload.onstart = onstartCmd;
    }

    const res = await this._request(`/asks/${offerId}/`, { method: 'PUT', body: payload });
    const instanceId = res?.new_contract;
    if (!instanceId) {
      throw new Error(`Vast.ai não retornou new_contract ao alugar oferta ${offerId}: ${JSON.stringify(res)}`);
    }
    return instanceId;
  }

  async listInstances() {
    const data = await this._request('/api/v1/instances/', { fullApiPath: true });
    return data?.instances || [];
  }

  async getInstance(instanceId) {
    try {
      const data = await this._request(`/instances/${instanceId}/?owner=me`);
      if (data?.instances) return data.instances;
    } catch {
      // Fallback para listagem paginada v1
    }
    const instances = await this.listInstances();
    return instances.find((inst) => Number(inst.id) === Number(instanceId)) || null;
  }

  async destroyInstance(instanceId) {
    let lastErr = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await this._request(`/instances/${instanceId}/`, { method: 'DELETE', body: {} });
        return true;
      } catch (err) {
        if (/404|not found/i.test(err.message)) return true;
        lastErr = err;
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
    throw lastErr;
  }
}

module.exports = {
  VastApiClient,
  calculateRequiredDiskGb,
  parseDriverMajorVersion,
  extractCountryCode,
  isBlockedGeolocation,
  getGeoLatencyBonus,
  classifyGamingGpu,
  classifyRtxGpu,
  classifyGamingCpu,
  isDriverCompatible,
  calculateEffectiveDph,
  filterAndRankOffers,
};
