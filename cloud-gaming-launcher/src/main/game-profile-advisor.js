'use strict';

// Jogos sabidamente limitados por CPU single-core / simulacao (Paradox, city-builders, sandbox fisicos)
const KNOWN_CPU_HEAVY_APPIDS = new Set([
  '529340',  // Victoria 3
  '1162750', // Songs of Syx
  '220200',  // Kerbal Space Program
  '394360',  // Hearts of Iron IV
  '1158310', // Crusader Kings III
  '236850',  // Europa Universalis IV
  '281990',  // Stellaris
  '427520',  // Factorio
  '294100',  // RimWorld
  '255710',  // Cities: Skylines
  '949230',  // Cities: Skylines II
  '975370',  // Dwarf Fortress
  '457140',  // Oxygen Not Included
  '289070',  // Civilization VI
  '1295660', // Civilization VII
  '1066780', // Transport Fever 2
  '1369630', // Manor Lords
  '1142710', // Total War: WARHAMMER III
  '779340',  // Total War: THREE KINGDOMS
  '108600',  // Project Zomboid
  '244850',  // Space Engineers
]);

const PROFILE_META = {
  cpu_focus: {
    id: 'cpu_focus',
    label: '🧠 Foco CPU',
    shortDesc: 'CPU moderna (Ryzen/Intel 10ª+) + aceita GTX/Quadro/RTX',
  },
  balanced: {
    id: 'balanced',
    label: '⚖️ Equilibrado',
    shortDesc: 'Equilibra GPU + CPU + Ping',
  },
  gpu_focus: {
    id: 'gpu_focus',
    label: '🎨 Foco GPU',
    shortDesc: 'Exige RTX potente para AAA / 1440p',
  },
  economy: {
    id: 'economy',
    label: '💰 Econômico',
    shortDesc: 'Menor preço/hora nas Américas (GTX/Quadro/RTX)',
  },
};

const adviceCache = new Map();

function stripHtml(html) {
  return String(html || '')
    .replace(/<(?:br\s*\/?|\/li|\/p|\/div)>/gi, ' | ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s*\|\s*/g, ' | ')
    .replace(/(?:\s*\|\s*){2,}/g, ' | ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractMaxRamGb(text) {
  let maxGb = 0;
  for (const m of String(text || '').matchAll(/(\d+(?:\.\d+)?)\s*GB\s*(?:RAM|of\s*RAM|memory)/gi)) {
    const val = Number(m[1]);
    if (val > maxGb && val <= 128) maxGb = val;
  }
  if (maxGb === 0) {
    for (const m of String(text || '').matchAll(/(\d+)\s*MB\s*(?:RAM|of\s*RAM|memory)/gi)) {
      const val = Number(m[1]) / 1024;
      if (val > maxGb) maxGb = Number(val.toFixed(2));
    }
  }
  return maxGb;
}

function extractGraphicsSection(text) {
  const s = String(text || '');
  const m = s.match(/(?:Graphics|Video Card)\s*:\s*([^|]+)/i);
  return m ? m[1].trim() : '';
}

function classifyGpuDemandFromReq(recText, minText) {
  const recGfx = extractGraphicsSection(recText);
  const minGfx = extractGraphicsSection(minText);
  const combined = `${recGfx} ${minGfx}`.trim();

  // Se o proprio recomendado aceita GTX (ex.: Victoria 3 pede GTX 1660 6GB), NAO exige GPU RTX dedicada!
  const recAcceptsMidOrLowGtx = /\bGTX\s*(?:6\d0|7\d0|9\d0|10[5678]0|16[56]0)\b/i.test(recGfx);

  // Alta exigencia grafica: pede RTX, RX 5700+/6700+/7700+, Arc A770 (sem aceitar GTX 1060-1660)
  if (
    !recAcceptsMidOrLowGtx && (
      /\bRTX\s*(?:20[6789]0|30[6789]0|40[6789]0|50[6789]0)\b/i.test(recGfx) ||
      /\bRX\s*(?:5700|67[05]0|6800|69[05]0|7700|7800|7900)\b/i.test(recGfx) ||
      /\bArc\s*A7[57]0\b/i.test(recGfx) ||
      /\b(?:8|10|11|12|16)\s*GB\s*(?:VRAM|video)\b/i.test(recGfx)
    )
  ) {
    return { level: 'high', summary: recGfx.slice(0, 55) || 'GPU RTX / >=8GB' };
  }

  // Muito leve: OpenGL basico, <= 512MB, Intel HD, DX9
  if (
    /\b(?:128|256|512)\s*MB\b/i.test(recGfx || minGfx) ||
    /\b(?:OpenGL|Intel\s*HD|DirectX\s*9|Integrated)\b/i.test(recGfx || minGfx)
  ) {
    return { level: 'very_low', summary: (recGfx || minGfx).slice(0, 55) || 'GPU básica' };
  }

  // Baixa exigencia: 1-2 GB VRAM, GTX 660/750/960/1050, DX10
  if (
    /\bGTX\s*(?:6\d0|7\d0|9[567]0|1050)\b/i.test(recGfx || minGfx) ||
    /\b[12]\s*GB\b/i.test(recGfx || minGfx) ||
    /\bDX10\b/i.test(recGfx || minGfx)
  ) {
    return { level: 'low', summary: (recGfx || minGfx).slice(0, 55) || 'GPU 1–2 GB' };
  }

  // Media exigencia: GTX 1060-1660 Ti / RX 580-6600 / 4-6 GB VRAM
  if (
    /\bGTX\s*(?:10[678]0|1660|980)\b/i.test(combined) ||
    /\bRX\s*(?:580|590|5500|5600|6600|6650)\b/i.test(combined) ||
    /\b(?:4|6)\s*GB\b/i.test(combined)
  ) {
    return { level: 'medium', summary: (recGfx || minGfx).slice(0, 55) || 'GTX 1060–1660' };
  }

  return { level: 'medium', summary: (recGfx || minGfx).slice(0, 55) || 'GPU padrão' };
}

/**
 * Analisa generos e requisitos oficiais (minimo/recomendado) da Steam para escolher o perfil ideal de hardware.
 * NUNCA altera o limite de gasto (MAX_DPH_USD) definido pelo usuario.
 */
function recommendProfileFromMetadata({ appId, genres = [], recText = '', minText = '' }) {
  const cleanId = String(appId || '').trim();
  const genreSet = new Set(genres.map((g) => String(g || '').toLowerCase()));
  const isCpuHeavyGenre =
    KNOWN_CPU_HEAVY_APPIDS.has(cleanId) ||
    genreSet.has('strategy') ||
    genreSet.has('simulation');

  const ramGb = extractMaxRamGb(recText) || extractMaxRamGb(minText);
  const gpuDemand = classifyGpuDemandFromReq(recText, minText);
  const shortRam = ramGb > 0 ? `${ramGb >= 1 ? Math.round(ramGb) + ' GB' : Math.round(ramGb * 1024) + ' MB'} RAM` : '';

  if (isCpuHeavyGenre && gpuDemand.level !== 'high') {
    const reasonParts = ['Estratégia/Simulação'];
    if (shortRam) reasonParts.push(shortRam);
    reasonParts.push(gpuDemand.level === 'very_low' || gpuDemand.level === 'low' ? 'GPU leve → aceita GTX/Quadro + CPU forte' : 'GPU moderada → prioriza CPU forte + GTX/RTX');
    return {
      profile: 'cpu_focus',
      reason: reasonParts.join(' • '),
      gpuDemand: gpuDemand.level,
      ramGb,
      genres,
    };
  }

  if (gpuDemand.level === 'high') {
    return {
      profile: 'gpu_focus',
      reason: `Requisitos pedem GPU dedicada forte (${gpuDemand.summary})${shortRam ? ` • ${shortRam}` : ''}`,
      gpuDemand: gpuDemand.level,
      ramGb,
      genres,
    };
  }

  if (gpuDemand.level === 'very_low' || (gpuDemand.level === 'low' && (ramGb === 0 || ramGb <= 8))) {
    return {
      profile: 'economy',
      reason: `Jogo leve (${gpuDemand.summary}${shortRam ? `, ${shortRam}` : ''}) → prioriza menor custo/h`,
      gpuDemand: gpuDemand.level,
      ramGb,
      genres,
    };
  }

  return {
    profile: 'balanced',
    reason: `Requisitos balanceados (${gpuDemand.summary}${shortRam ? `, ${shortRam}` : ''})`,
    gpuDemand: gpuDemand.level,
    ramGb,
    genres,
  };
}

async function analyzeSteamGameRequirements(appId) {
  const cleanId = String(appId || '').trim();
  if (!/^\d+$/.test(cleanId)) {
    return { profile: 'balanced', reason: 'AppID sem metadados na Steam', autoDetected: false };
  }

  if (adviceCache.has(cleanId)) {
    return adviceCache.get(cleanId);
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6500);
    const res = await fetch(`https://store.steampowered.com/api/appdetails?appids=${cleanId}&l=english`, {
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const data = json?.[cleanId]?.data;
    if (!data) throw new Error('App não encontrado na Steam Store API');

    const genres = (data.genres || []).map((g) => g.description).filter(Boolean);
    const recText = stripHtml(data.pc_requirements?.recommended || data.linux_requirements?.recommended || '');
    const minText = stripHtml(data.pc_requirements?.minimum || data.linux_requirements?.minimum || '');

    const result = {
      ...recommendProfileFromMetadata({ appId: cleanId, genres, recText, minText }),
      name: data.name || '',
      autoDetected: true,
    };
    adviceCache.set(cleanId, result);
    return result;
  } catch {
    const fallback = {
      ...recommendProfileFromMetadata({ appId: cleanId }),
      autoDetected: KNOWN_CPU_HEAVY_APPIDS.has(cleanId),
    };
    return fallback;
  }
}

module.exports = {
  PROFILE_META,
  KNOWN_CPU_HEAVY_APPIDS,
  recommendProfileFromMetadata,
  analyzeSteamGameRequirements,
};
