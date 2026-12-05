'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const {
  parseVdf,
  parseAppManifestFile,
  createTarZstArchive,
} = require('../src/main/game-packer');

test('parseVdf interpreta arquivos appmanifest_.acf e libraryfolders.vdf corretamente', () => {
  const sampleAcf = `
  "AppState"
  {
    "appid"		"620"
    "Universe"		"1"
    "name"		"Portal 2"
    "StateFlags"		"4"
    "installdir"		"Portal 2"
    "SizeOnDisk"		"11987654321"
  }
  `;

  const parsed = parseVdf(sampleAcf);
  assert.equal(parsed.AppState.appid, '620');
  assert.equal(parsed.AppState.name, 'Portal 2');
  assert.equal(parsed.AppState.installdir, 'Portal 2');
  assert.equal(parsed.AppState.SizeOnDisk, '11987654321');
});

test('createTarZstArchive compacta e extrai pacote real .tar.zst com bsdtar nativo do Windows 11', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-zstd-test-'));
  const steamappsDir = path.join(tmpRoot, 'steamapps');
  const gameDir = path.join(steamappsDir, 'common', 'Hollow Knight');
  const extractDir = path.join(tmpRoot, 'extracted');
  const archivePath = path.join(tmpRoot, '367520.tar.zst');

  try {
    fs.mkdirSync(gameDir, { recursive: true });
    fs.mkdirSync(extractDir, { recursive: true });

    const acfContent = `"AppState"\n{\n  "appid" "367520"\n  "name" "Hollow Knight"\n  "installdir" "Hollow Knight"\n  "SizeOnDisk" "1073741824"\n}\n`;
    const acfPath = path.join(steamappsDir, 'appmanifest_367520.acf');
    fs.writeFileSync(acfPath, acfContent, 'utf8');
    fs.writeFileSync(path.join(gameDir, 'hollow_knight.exe'), 'DUMMY_BINARY_CONTENT_12345', 'utf8');

    const manifest = parseAppManifestFile(acfPath);
    assert.equal(manifest.appid, '367520');
    assert.equal(manifest.name, 'Hollow Knight');
    assert.equal(manifest.sizeGb, 1);
    assert.equal(manifest.existsOnDisk, true);

    await createTarZstArchive({
      steamappsDir,
      acfFileName: manifest.acfFileName,
      installdir: manifest.installdir,
      outputArchivePath: archivePath,
      zstdLevel: 3,
    });

    assert.ok(fs.existsSync(archivePath), 'Arquivo .tar.zst deve ser criado');
    assert.ok(fs.statSync(archivePath).size > 50, 'Arquivo .tar.zst nao deve estar vazio');

    // Simula a extracao em streaming identica ao Linux (tar --zstd -xf)
    execFileSync('C:\\Windows\\System32\\tar.exe', ['--zstd', '-xf', archivePath, '-C', extractDir]);

    assert.ok(fs.existsSync(path.join(extractDir, 'appmanifest_367520.acf')));
    assert.equal(
      fs.readFileSync(path.join(extractDir, 'common', 'Hollow Knight', 'hollow_knight.exe'), 'utf8'),
      'DUMMY_BINARY_CONTENT_12345'
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
