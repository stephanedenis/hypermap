#!/usr/bin/env node
// Lance un script Python du pipeline avec le Python du projet (.venv) s'il existe.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const venv = path.join(root, '.venv/bin/python');
const python = fs.existsSync(venv) ? venv : 'python3';
const result = spawnSync(python, process.argv.slice(2), { cwd: root, stdio: 'inherit' });
process.exit(result.status ?? 1);
