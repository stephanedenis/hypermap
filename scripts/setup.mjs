#!/usr/bin/env node
// Installation d'un clone neuf : environnement Python de données + construction des données locales.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const run = (cmd, args, label) => {
  console.log(`\n━━ ${label} ━━`);
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit' });
  if (r.status !== 0) { console.error(`Échec : ${label}`); process.exit(r.status ?? 1); }
};
const venv = path.join(ROOT, '.venv');
if (!fs.existsSync(path.join(venv, 'bin/python'))) {
  run('python3', ['-m', 'venv', '--system-site-packages', '.venv'], 'Création de l’environnement Python .venv');
}
run(path.join(venv, 'bin/pip'), ['install', '--quiet', '-r', 'requirements-data.txt'], 'Dépendances Python (pyshp)');
if (!fs.existsSync(path.join(ROOT, 'node_modules'))) run('npm', ['install', '--no-audit', '--no-fund'], 'Dépendances Node');
run(process.execPath, ['scripts/build-data.mjs'], 'Construction des données locales (MNT, imagerie, vecteurs, eau, bassins)');
console.log('\nTerminé. Lancez « npm run build && npm start », puis ouvrez http://127.0.0.1:4173/.');
