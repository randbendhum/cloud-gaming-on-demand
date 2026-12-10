'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  calculateRequiredDiskGb,
  isBlockedGeolocation,
  getGeoLatencyBonus,
  classifyGamingGpu,
  classifyGamingCpu,
  isDriverCompatible,
  calculateEffectiveDph,
  filterAndRankOffers,
} = require('../src/main/vast-api');
const { recommendProfileFromMetadata } = require('../src/main/game-profile-advisor');

test('calculateRequiredDiskGb aplica formula size_gb * 1.4 + 25 com piso de 30 GB', () => {
  assert.equal(calculateRequiredDiskGb(0), 30);
  assert.equal(calculateRequiredDiskGb(10), 39);   // 10 * 1.4 + 25 = 39
  assert.equal(calculateRequiredDiskGb(25), 60);   // 25 * 1.4 + 25 = 60
  assert.equal(calculateRequiredDiskGb(100), 165); // 100 * 1.4 + 25 = 165
});

test('isDriverCompatible exige >= 570 para RTX 50 e >= 535 para RTX 30/40', () => {
  assert.equal(isDriverCompatible('RTX 5060 Ti', '565.90'), false);
  assert.equal(isDriverCompatible('RTX 5060 Ti', '570.86.15'), true);
  assert.equal(isDriverCompatible('RTX 5090', '575.12'), true);

  assert.equal(isDriverCompatible('RTX 4070 Super', '525.10'), false);
  assert.equal(isDriverCompatible('RTX 4070 Super', '535.183.01'), true);
  assert.equal(isDriverCompatible('RTX 3060', '550.54'), true);

  // Placas sem NVENC gamer / nao-RTX devem ser rejeitadas
  assert.equal(isDriverCompatible('Tesla V100', '570.86'), false);
  assert.equal(isDriverCompatible('A100 SXM4', '570.86'), false);
});

test('calculateEffectiveDph soma custo proporcional do disco NVMe ao dph_base', () => {
  const offer = {
    dph_base: 0.07,
    dph_total: 0.072,
    storage_cost: 0.15, // US$ 0.15 / GB / mes
  };
  // 100 GB * 0.15 / 730 = ~0.0205/h -> 0.07 + 0.0205 = 0.0905/h
  const dph = calculateEffectiveDph(offer, 100);
  assert.ok(dph >= 0.09 && dph <= 0.091);
});

test('filterAndRankOffers prioriza maior placa RTX dentro do teto US$ 0.10/h e descarta ofertas fora do padrao', () => {
  const mockOffers = [
    {
      id: 101,
      gpu_name: 'RTX 3060',
      driver_version: '550.90',
      dph_base: 0.055,
      dph_total: 0.06,
      storage_cost: 0.10,
      disk_space: 120,
      reliability2: 0.99,
      inet_down: 1200,
      inet_up: 500,
      disk_bw: 2800,
      inet_up_cost: 0.005,
      inet_down_cost: 0.0,
      rentable: true,
      rented: false,
      num_gpus: 1,
      vms_enabled: false,
    },
    {
      id: 102,
      gpu_name: 'RTX 4070 Super',
      driver_version: '560.35',
      dph_base: 0.082,
      dph_total: 0.085,
      storage_cost: 0.10,
      disk_space: 200,
      reliability2: 0.985,
      inet_down: 2000,
      inet_up: 800,
      disk_bw: 3500,
      inet_up_cost: 0.008,
      inet_down_cost: 0.0,
      rentable: true,
      rented: false,
      num_gpus: 1,
      vms_enabled: true,
    },
    {
      // RTX 5060 Ti com driver antigo (< 570) -> deve ser descartada!
      id: 103,
      gpu_name: 'RTX 5060 Ti',
      driver_version: '560.35',
      dph_base: 0.065,
      dph_total: 0.07,
      storage_cost: 0.10,
      disk_space: 200,
      reliability2: 0.99,
      inet_down: 2000,
      inet_up: 800,
      disk_bw: 3500,
      inet_up_cost: 0.005,
      inet_down_cost: 0.0,
      rentable: true,
      rented: false,
      num_gpus: 1,
    },
    {
      // RTX 4090 que ultrapassa US$ 0.10/h -> deve ser descartada quando maxDph = 0.10
      id: 104,
      gpu_name: 'RTX 4090',
      driver_version: '570.86',
      dph_base: 0.28,
      dph_total: 0.29,
      storage_cost: 0.15,
      disk_space: 500,
      reliability2: 0.99,
      inet_down: 3000,
      inet_up: 1000,
      disk_bw: 5000,
      inet_up_cost: 0.005,
      inet_down_cost: 0.0,
      rentable: true,
      rented: false,
      num_gpus: 1,
    },
    {
      // Oportunidade RTX 4090 dentro de US$ 0.10/h -> deve ficar em 1º lugar!
      id: 105,
      gpu_name: 'RTX 4090',
      driver_version: '570.86',
      dph_base: 0.088,
      dph_total: 0.095,
      storage_cost: 0.10,
      disk_space: 250,
      reliability2: 0.98,
      inet_down: 1800,
      inet_up: 600,
      disk_bw: 4200,
      inet_up_cost: 0.009,
      inet_down_cost: 0.0,
      rentable: true,
      rented: false,
      num_gpus: 1,
      vms_enabled: false,
    },
  ];

  const ranked = filterAndRankOffers(mockOffers, { requiredDiskGb: 60, maxDph: 0.10 });
  assert.deepEqual(
    ranked.map((o) => o.id),
    [105, 102, 101],
    'Deve ordenar RTX 4090 (#105) -> RTX 4070 Super (#102) -> RTX 3060 (#101)'
  );

  // Com requireKvm = true, apenas #102 possui vms_enabled: true
  const kvmRanked = filterAndRankOffers(mockOffers, {
    requiredDiskGb: 60,
    maxDph: 0.10,
    requireKvm: true,
  });
  assert.deepEqual(kvmRanked.map((o) => o.id), [102]);
});

test('bloqueia hosts com firewall restritivo (CN/RU) e prioriza menor ping (Brasil/EUA sobre Asia)', () => {
  assert.equal(isBlockedGeolocation('China, CN'), true);
  assert.equal(isBlockedGeolocation('Moscow, RU'), true);
  assert.equal(isBlockedGeolocation('Texas, US'), false);
  assert.equal(isBlockedGeolocation('Sao Paulo, BR'), false);

  assert.ok(getGeoLatencyBonus('Sao Paulo, BR') > getGeoLatencyBonus('Florida, US'));
  assert.ok(getGeoLatencyBonus('Florida, US') > getGeoLatencyBonus('Texas, US'));
  assert.ok(getGeoLatencyBonus('Texas, US') > getGeoLatencyBonus('Illinois, US'));
  assert.ok(getGeoLatencyBonus('Illinois, US') > getGeoLatencyBonus('Sweden, SE'));
  assert.ok(getGeoLatencyBonus('Florida, US') > getGeoLatencyBonus('Oregon, US'));
  assert.ok(getGeoLatencyBonus('Oregon, US') < 0, 'Costa Oeste dos EUA deve sofrer penalidade de ping (>210ms)');
  assert.ok(getGeoLatencyBonus('British Columbia, CA') < 0, 'Costa Oeste do Canada deve sofrer penalidade de ping');
  assert.ok(getGeoLatencyBonus('Sweden, SE') > getGeoLatencyBonus('Vietnam, VN'));

  const geoOffers = [
    {
      id: 201,
      machine_id: 9001,
      gpu_name: 'RTX 5060 Ti',
      geolocation: 'China, CN',
      driver_version: '575.10',
      dph_base: 0.08,
      dph_total: 0.09,
      storage_cost: 0.1,
      disk_space: 100,
      reliability2: 0.99,
      inet_down: 2000,
      inet_up: 500,
      disk_bw: 3000,
      inet_up_cost: 0.005,
      inet_down_cost: 0,
    },
    {
      id: 202,
      machine_id: 9002,
      gpu_name: 'RTX 4060 Ti',
      geolocation: 'Vietnam, VN',
      driver_version: '560.35',
      dph_base: 0.08,
      dph_total: 0.085,
      storage_cost: 0.1,
      disk_space: 100,
      reliability2: 0.99,
      inet_down: 900,
      inet_up: 300,
      disk_bw: 2500,
      inet_up_cost: 0.005,
      inet_down_cost: 0,
    },
    {
      id: 203,
      machine_id: 9003,
      gpu_name: 'RTX 3070',
      geolocation: 'Texas, US',
      driver_version: '560.35',
      dph_base: 0.09,
      dph_total: 0.095,
      storage_cost: 0.1,
      disk_space: 100,
      reliability2: 0.99,
      inet_down: 900,
      inet_up: 300,
      disk_bw: 2500,
      inet_up_cost: 0.005,
      inet_down_cost: 0,
    },
  ];

  const ranked = filterAndRankOffers(geoOffers, { requiredDiskGb: 40, maxDph: 0.10 });
  // #201 (China) descartada; #203 (Texas, US) vence #202 (Vietnam, VN)
  assert.deepEqual(ranked.map((o) => o.id), [203, 202]);

  // Lista negra de failover descarta machine_id 9003
  const afterFailover = filterAndRankOffers(geoOffers, {
    requiredDiskGb: 40,
    maxDph: 0.10,
    excludedMachineIds: [9003],
  });
  assert.deepEqual(afterFailover.map((o) => o.id), [202]);
});

test('classifyGamingCpu e Modo CPU Forte bloqueiam i7-7700 / risers PCIe x1 e priorizam Ryzen 5000+ / Intel 12a+ Gen', () => {
  assert.equal(classifyGamingCpu({ cpu_name: 'Intel(R) Core(TM) i7-7700 CPU @ 3.60GHz' }).isBlocked, true);
  assert.equal(classifyGamingCpu({ cpu_name: 'Intel(R) Celeron(R) G3930' }).isBlocked, true);
  assert.equal(classifyGamingCpu({ cpu_name: 'AMD Ryzen 5 5600X 6-Core Processor' }).tier, 'S');
  assert.equal(classifyGamingCpu({ cpu_name: 'AMD Ryzen 9 7950X 16-Core Processor' }).tier, 'S+');
  assert.equal(classifyGamingCpu({ cpu_name: 'Intel(R) Core(TM) i7-13700K' }).tier, 'S+');
  assert.equal(classifyGamingCpu({ cpu_name: 'Xeon® E5-2680 v4' }).isStrong, false);

  const baseOffer = {
    gpu_name: 'RTX 3070',
    geolocation: 'New York, US',
    driver_version: '560.35',
    dph_base: 0.10,
    dph_total: 0.11,
    storage_cost: 0.1,
    disk_space: 120,
    reliability2: 0.99,
    inet_down: 1000,
    inet_up: 500,
    disk_bw: 2000,
    inet_up_cost: 0.005,
    inet_down_cost: 0,
    direct_port_count: 20,
  };

  const cpuOffers = [
    // #301: i7-7700 antigo -> sempre bloqueado!
    { ...baseOffer, id: 301, cpu_name: 'Intel(R) Core(TM) i7-7700 CPU @ 3.60GHz', cpu_cores_effective: 8, cpu_ram: 32000, pcie_bw: 12 },
    // #302: Riser de mineracao PCIe x1 (2.5 GB/s) -> sempre bloqueado!
    { ...baseOffer, id: 302, cpu_name: 'AMD Ryzen 5 5600X', cpu_cores_effective: 12, cpu_ram: 32000, pcie_bw: 2.5 },
    // #303: Xeon E5-2680 v4 antigo -> permitido apenas no modo comum (com penalidade), bloqueado no Modo CPU Forte
    { ...baseOffer, id: 303, cpu_name: 'Xeon® E5-2680 v4', cpu_cores_effective: 14, cpu_ram: 32000, pcie_bw: 10 },
    // #304: Ryzen 5 5600X moderno -> 1º lugar e aprovado no Modo CPU Forte!
    { ...baseOffer, id: 304, cpu_name: 'AMD Ryzen 5 5600X 6-Core Processor', cpu_cores_effective: 12, cpu_ram: 32000, pcie_bw: 23 },
  ];

  const normalRanked = filterAndRankOffers(cpuOffers, { requiredDiskGb: 50, maxDph: 0.13, requireStrongCpu: false });
  assert.deepEqual(normalRanked.map((o) => o.id), [304, 303]);

  const strongRanked = filterAndRankOffers(cpuOffers, { requiredDiskGb: 50, maxDph: 0.13, requireStrongCpu: true });
  assert.deepEqual(strongRanked.map((o) => o.id), [304]);
});

test('perfis inteligentes (cpu_focus, gpu_focus, economy) aceitam GTX/Quadro e priorizam CPU ou GPU conforme perfil', () => {
  assert.equal(classifyGamingGpu('GTX 1660 S').family, 'gtx');
  assert.equal(classifyGamingGpu('GTX 1080 Ti').family, 'gtx');
  assert.equal(classifyGamingGpu('Quadro P4000').family, 'quadro');
  assert.equal(isDriverCompatible('GTX 1660 S', '580.76.05'), true);

  const common = {
    geolocation: 'New York, US',
    driver_version: '580.95.05',
    storage_cost: 0.1,
    disk_space: 120,
    reliability2: 0.99,
    inet_down: 1000,
    inet_up: 500,
    disk_bw: 2000,
    inet_up_cost: 0.005,
    inet_down_cost: 0,
    direct_port_count: 20,
    pcie_bw: 12,
  };

  const mixed = [
    // #401: GTX 1660 Super + Ryzen 7 7700X (CPU monstro + placa barata!)
    { ...common, id: 401, gpu_name: 'GTX 1660 S', cpu_name: 'AMD Ryzen 7 7700X 8-Core', cpu_cores_effective: 12, cpu_ghz: 4.5, cpu_ram: 32000, dph_base: 0.06, dph_total: 0.065 },
    // #402: RTX 4070 + Ryzen 5 3600 (GPU forte + CPU media)
    { ...common, id: 402, gpu_name: 'RTX 4070', cpu_name: 'AMD Ryzen 5 3600 6-Core', cpu_cores_effective: 12, cpu_ghz: 3.9, cpu_ram: 32000, dph_base: 0.11, dph_total: 0.115 },
    // #403: Quadro P2000 + Core i5-12400 super barata ($0.04/h)
    { ...common, id: 403, gpu_name: 'Quadro P2000', cpu_name: 'Intel(R) Core(TM) i5-12400', cpu_cores_effective: 6, cpu_ghz: 4.0, cpu_ram: 16000, dph_base: 0.038, dph_total: 0.042 },
  ];

  // cpu_focus: GTX 1660 S + Ryzen 7 7700X vence RTX 4070 + Ryzen 5 3600!
  const cpuTop = filterAndRankOffers(mixed, { requiredDiskGb: 40, maxDph: 0.13, hardwareProfile: 'cpu_focus' });
  assert.equal(cpuTop[0].id, 401);

  // gpu_focus: somente RTX >= 45 (descarta GTX 1660 S e Quadro P2000!)
  const gpuTop = filterAndRankOffers(mixed, { requiredDiskGb: 40, maxDph: 0.13, hardwareProfile: 'gpu_focus' });
  assert.deepEqual(gpuTop.map((o) => o.id), [402]);

  // economy: Quadro P2000 / GTX barata vence RTX cara
  const ecoTop = filterAndRankOffers(mixed, { requiredDiskGb: 40, maxDph: 0.13, hardwareProfile: 'economy' });
  assert.ok([403, 401].includes(ecoTop[0].id));
});

test('recommendProfileFromMetadata classifica requisitos oficiais da Steam automaticamente', () => {
  // Victoria 3: Simulation/Strategy + GTX 1660 + 16 GB RAM -> cpu_focus
  const vic3 = recommendProfileFromMetadata({
    appId: '529340',
    genres: ['Simulation', 'Strategy'],
    recText: 'Memory: 16 GB RAM Graphics: Nvidia GeForce GTX 1660 (6GB)',
  });
  assert.equal(vic3.profile, 'cpu_focus');

  // Songs of Syx: Strategy/Simulation + 512 MB OpenGL -> cpu_focus
  const syx = recommendProfileFromMetadata({
    appId: '1162750',
    genres: ['Indie', 'Simulation', 'Strategy'],
    recText: 'Memory: 512 MB RAM Graphics: 512MB with opengl 3.3 support',
  });
  assert.equal(syx.profile, 'cpu_focus');

  // Cyberpunk 2077: RPG + RTX 2060 SUPER -> gpu_focus
  const cp = recommendProfileFromMetadata({
    appId: '1091500',
    genres: ['RPG'],
    recText: 'Memory: 16 GB RAM Graphics: GeForce RTX 2060 SUPER or Radeon RX 5700 XT',
  });
  assert.equal(cp.profile, 'gpu_focus');

  // Jogo 2D leve (nao-simulacao): Terraria / Indie leve -> economy
  const indie2d = recommendProfileFromMetadata({
    appId: '105600',
    genres: ['Action', 'Adventure', 'Indie'],
    recText: 'Memory: 4 GB RAM Graphics: 256MB DirectX 9.0c',
  });
  assert.equal(indie2d.profile, 'economy');
});
