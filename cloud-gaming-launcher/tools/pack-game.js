#!/usr/bin/env node
'use strict';

/**
 * Utilitario CLI para empacotamento local de jogos da Steam no Windows 11.
 * Uso:
 *   npm run pack -- --list
 *   npm run pack -- <AppID>
 */

const { loadConfig } = require('../src/main/config-store');
const { listInstalledSteamGames, packAndUploadSteamGame } = require('../src/main/game-packer');

async function main() {
  const args = process.argv.slice(2);
  const cfg = loadConfig();

  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    console.log('Uso:');
    console.log('  npm run pack -- --list          Lista todos os jogos instalados na Steam local');
    console.log('  npm run pack -- <AppID>         Compacta em .tar.zst, envia ao Google Drive e atualiza catalog.json');
    process.exit(0);
  }

  if (args.includes('--list') || args.includes('-l')) {
    const games = listInstalledSteamGames(cfg);
    if (games.length === 0) {
      console.log('Nenhum jogo encontrado instalado na Steam local.');
      return;
    }
    console.log(`\nJogos instalados encontrados (${games.length}):\n`);
    for (const g of games) {
      console.log(`  [${g.appid.padEnd(8)}] ${g.name} (${g.sizeGb} GB) -> ${g.gameCommonDir}`);
    }
    console.log('\nPara empacotar e enviar para a nuvem: npm run pack -- <AppID>\n');
    return;
  }

  const appId = args[0];
  console.log(`\nIniciando preparação do AppID ${appId}...\n`);

  const record = await packAndUploadSteamGame(appId, {
    cfg,
    onProgress: ({ percent, message }) => {
      process.stdout.write(`\r[${String(percent).padStart(3)}%] ${message.padEnd(95)}`);
    },
  });

  console.log('\n\nConcluído com sucesso!');
  console.log(JSON.stringify(record, null, 2));
}

main().catch((err) => {
  console.error(`\n[ERRO] ${err.message}`);
  process.exit(1);
});
