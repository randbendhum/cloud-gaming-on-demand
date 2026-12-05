'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const electronBinary = require('electron');

// Remove ELECTRON_RUN_AS_NODE herdado de terminais VS Code / Antigravity para garantir modo GUI real
const cleanEnv = { ...process.env };
delete cleanEnv.ELECTRON_RUN_AS_NODE;

const appRoot = path.resolve(__dirname, '..');
const extraArgs = process.argv.slice(2);

const child = spawn(electronBinary, [appRoot, ...extraArgs], {
  stdio: 'inherit',
  env: cleanEnv,
  windowsHide: false,
});

child.on('exit', (code) => {
  process.exit(code ?? 0);
});
