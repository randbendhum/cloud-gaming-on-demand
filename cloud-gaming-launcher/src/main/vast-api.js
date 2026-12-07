'use strict';

const VAST_API_HOST = 'https://console.vast.ai';
const VAST_API_BASE = `${VAST_API_HOST}/api/v0`;

// Ranking interno de desempenho real em jogos 1080p/1440p para placas NVIDIA RTX (NVENC obrigatorio)
const RTX_GAMING_SCORE_RULES = [
  { pattern: /\bRTX\s*5090\b/i, score: 100, series: 50 },
  { pattern: /\bRTX\s*4090\b/i, score: 96, series: 40 },
  { pattern: /\bRTX\s*5080\b/i, score: 90, series: 50 },
  { pattern: /\bRTX\s*4080\s*SUPER\b/i, score: 86, series: 40 },
  { pattern: /\bRTX\s*4080\b/i, score: 84, series: 40 },
  { pattern: /\bRTX\s*5070\s*TI\b/i, score: 82, series: 50 },
  { pattern: /\bRTX\s*4070\s*TI\s*SUPER\b/i, score: 80, series: 40 },
  { pattern: /\bRTX\s*4070\s*TI\b/i, score: 77, series: 40 },
  { pattern: /\bRTX\s*5070\b/i, score: 76, series: 50 },
  { pattern: /\bRTX\s*4070\s*SUPER\b/i, score: 75, series: 40 },
  { pattern: /\bRTX\s*3090\s*TI\b/i, score: 74, series: 30 },
  { pattern: /\bRTX\s*3090\b/i, score: 73, series: 30 },
  { pattern: /\bRTX\s*4070\b/i, score: 71, series: 40 },
  { pattern: /\bRTX\s*3080\s*TI\b/i, score: 70, series: 30 },
  { pattern: /\bRTX\s*3080\b/i, score: 68, series: 30 },
  { pattern: /\bRTX\s*5060\s*TI\b/i, score: 64, series: 50 },
  { pattern: /\bRTX\s*4060\s*TI\b/i, score: 60, series: 40 },
  { pattern: /\bRTX\s*3070\s*TI\b/i, score: 59, series: 30 },
  { pattern: /\bRTX\s*5060\b/i, score: 58, series: 50 },
  { pattern: /\bRTX\s*3070\b/i, score: 57, series: 30 },
  { pattern: /\bRTX\s*4060\b/i, score: 53, series: 40 },
  { pattern: /\bRTX\s*3060\s*TI\b/i, score: 52, series: 30 },
  { pattern: /\bRTX\s*2080\s*TI\b/i, score: 56, series: 20 },
  { pattern: /\bRTX\s*2080\s*SUPER\b/i, score: 51, series: 20 },
  { pattern: /\bRTX\s*2080\b/i, score: 49, series: 20 },
  { pattern: /\bRTX\s*3060\b/i, score: 45, series: 30 },
  { pattern: /\bRTX\s*2070\s*(?:SUPER|S)\b/i, score: 46, series: 20 },
  { pattern: /\bRTX\s*2070\b/i, score: 42, series: 20 },
  { pattern: /\bRTX\s*2060\s*(?:SUPER|S)\b/i, score: 41, series: 20 },
  { pattern: /\bRTX\s*2060\b/i, score: 38, series: 20 },
  // Placas profissionais Ada/Ampere com NVENC completo (ótimos achados baratos na Vast.ai!)
  { pattern: /\bRTX\s*6000\s*ADA\b/i, score: 92, series: 40 },
  { pattern: /\bRTX\s*5000\s*ADA\b/i, score: 82, series: 40 },
  { pattern: /\bRTX\s*4000\s*ADA\b/i, score: 66, series: 40 },
  { pattern: /\bRTX\s*A6000\b/i, score: 73, series: 30 },
  { pattern: /\bRTX\s*A5000\b/i, score: 66, series: 30 },
  { pattern: /\bRTX\s*A4000\b/i, score: 52, series: 30 },
];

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

const SOUTH_AMERICA_COUNTRIES = new Set(['AR', 'CL', 'UY', 'PY', 'CO', 'PE', 'EC']);
const CENTRAL_CARIBBEAN_COUNTRIES = new Set(['PA', 'CR', 'PR', 'DO', 'MX']);
const IBERIA_ELLALINK_COUNTRIES = new Set(['PT', 'ES']);
const EUROPE_COUNTRIES = new Set([
  'GB', 'NL', 'DE', 'FR', 'IT', 'BE', 'CH', 'AT',
  'SE', 'NO', 'FI', 'DK', 'IE', 'PL', 'CZ', 'RO', 'HU',
]);
const HIGH_PING_ASIA_OCEANIA = new Set([
  'VN', 'TW', 'JP', 'KR', 'SG', 'IN', 'AU', 'NZ', 'TH', 'ID', 'MY', 'PH', 'HK', 'PK', 'KZ',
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
  // ISPs brasileiros roteiam Europa via EUA -> Transatlantico (~240-315ms), portanto penalizamos frente as Americas
  if (IBERIA_ELLALINK_COUNTRIES.has(cc)) return -15;
  if (EUROPE_COUNTRIES.has(cc)) return -16;
  if (HIGH_PING_ASIA_OCEANIA.has(cc)) return -28;
  return 0;
}

function classifyRtxGpu(gpuName) {
  const name = String(gpuName || '').trim();
  if (!name) return { isSupported: false, score: 0, series: 0 };
  const isLaptop = /\b(laptop|mobile|max-q)\b/i.test(name);

  for (const rule of RTX_GAMING_SCORE_RULES) {
    if (rule.pattern.test(name)) {
      const adjustedScore = isLaptop ? Math.max(35, rule.score - 8) : rule.score;
      return { isSupported: true, score: adjustedScore, series: rule.series, isLaptop };
    }
  }
  return { isSupported: false, score: 0, series: 0, isLaptop: false };
}

function isDriverCompatible(gpuName, driverVersion) {
  const gpu = classifyRtxGpu(gpuName);
  if (!gpu.isSupported) return false;
  const major = parseDriverMajorVersion(driverVersion);
  if (gpu.series >= 50) return major >= 570;
  return major >= 535;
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
    minReliability = 0.97,
    minInetDown = 500,
    minInetUp = 100,
    minDiskBw = 1000,
    maxInetCostPerGb = 0.01,
    minDirectPorts = 4,
    requireKvm = false,
    excludedMachineIds = null,
  } = options;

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

    // Custo de trafego de saida (streaming de video) ate US$ 0,01/GB
    const upCost = Number(offer.inet_up_cost ?? 0);
    const downCost = Number(offer.inet_down_cost ?? 0);
    if (upCost > maxInetCostPerGb || downCost > maxInetCostPerGb) continue;

    if (requireKvm && !offer.vms_enabled) continue;

    const gpuInfo = classifyRtxGpu(offer.gpu_name);
    if (!gpuInfo.isSupported) continue;
    if (!isDriverCompatible(offer.gpu_name, offer.driver_version)) continue;

    const effectiveDph = calculateEffectiveDph(offer, requiredDiskGb);
    if (effectiveDph > maxDph) continue;

    const latencyBonus = getGeoLatencyBonus(offer.geolocation);
    const rankScore = gpuInfo.score + latencyBonus;

    approved.push({
      ...offer,
      effectiveDph,
      gamingScore: gpuInfo.score,
      latencyBonus,
      rankScore,
      rtxSeries: gpuInfo.series,
    });
  }

  // Ordenacao: Melhor combinacao (GPU + Proximidade/Ping) -> Maior download -> Menor preco/hora
  approved.sort((a, b) => {
    if (b.rankScore !== a.rankScore) return b.rankScore - a.rankScore;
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

  async searchApprovedOffers({ requiredDiskGb, maxDph = 0.10, requireKvm = false, excludedMachineIds = null }) {
    const query = {
      verified: { eq: true },
      rentable: { eq: true },
      rented: { eq: false },
      type: 'on-demand',
      num_gpus: { eq: 1 },
      disk_space: { gte: requiredDiskGb },
      reliability2: { gte: 0.97 },
      inet_down: { gte: 500 },
      inet_up: { gte: 100 },
      disk_bw: { gte: 1000 },
      inet_up_cost: { lte: 0.01 },
      inet_down_cost: { lte: 0.01 },
      direct_port_count: { gte: 4 },
      dph_total: { lte: Number((maxDph * 1.15).toFixed(3)) }, // margem na busca inicial; filtro exato pos-calculo de disco
      order: [['dph_total', 'asc']],
      limit: 120,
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
  classifyRtxGpu,
  isDriverCompatible,
  calculateEffectiveDph,
  filterAndRankOffers,
};
