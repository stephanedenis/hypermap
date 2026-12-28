#!/usr/bin/env node
// Régénère les captures de documentation (docs/screenshots/*.jpg) depuis le build de production.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.HYPERMAP_SHOT_PORT || 4197);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = path.join(ROOT, 'docs/screenshots');
const CHROME = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium'].find((p) => fs.existsSync(p));
const shots = [
  { file: 'sud-quebec.jpg', view: 'sud-quebec', exag: 6, state: {} },
  { file: 'quebec-charlevoix-30x.jpg', view: 'quebec-charlevoix', exag: 30, state: {} },
  { file: 'gaspesie-28x.jpg', view: 'gaspesie', exag: 28, state: {} },
  { file: 'montreal.jpg', view: 'montreal', exag: 10, state: {} },
  { file: 'montreal-rues.jpg', query: 'lon=-73.62&lat=45.51&dist=52&yaw=8&pitch=42&exag=3&immediate=1', state: {} },
  { file: 'sud-quebec-45x.jpg', view: 'sud-quebec', exag: 45, state: { basins: false, contours: true } },
];
fs.mkdirSync(OUT, { recursive: true });
const server = spawn(process.execPath, ['server/index.mjs', '--port', String(PORT)], { cwd: ROOT, stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/api/health`)).ok) break; } catch { /* retry */ } await sleep(150); }
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--enable-gpu', '--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=gl', '--disable-dev-shm-usage', '--hide-scrollbars'] });
  for (const shot of shots) {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
    const query = shot.query ?? `view=${shot.view}&exag=${shot.exag}`;
    await page.goto(`${BASE}/?${query}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => window.hypermap && document.getElementById('boot').classList.contains('done'), null, { timeout: 90000 });
    if (Object.keys(shot.state).length) await page.evaluate((st) => { for (const [k, v] of Object.entries(st)) window.hypermap.store.set(k, v); }, shot.state);
    await page.waitForTimeout(2500);
    // Attend deux relevés consécutifs à 60 FPS (le temps que le pack vectoriel z11 et les shaders se stabilisent).
    let stable = 0;
    for (let i = 0; i < 20 && stable < 2; i++) {
      await page.waitForTimeout(400);
      const fps = await page.evaluate(() => parseInt(document.getElementById('stat-fps').textContent, 10));
      stable = fps >= 55 ? stable + 1 : 0;
    }
    const png = path.join('/tmp', `hypermap-doc-${shot.file}.png`);
    await page.screenshot({ path: png });
    await page.close();
    const jpg = path.join(OUT, shot.file);
    execFileSync(path.join(ROOT, '.venv/bin/python'), ['-c', `from PIL import Image; im=Image.open(${JSON.stringify(png)}).convert('RGB'); im.save(${JSON.stringify(jpg)}, quality=86, optimize=True, progressive=True)`]);
    console.log(`✓ ${shot.file} (${Math.round(fs.statSync(jpg).size / 1024)} Ko)`);
  }
  await browser.close();
} finally {
  server.kill('SIGTERM');
}
