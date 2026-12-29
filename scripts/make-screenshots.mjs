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
  { file: 'sud-quebec.jpg', view: 'sud-quebec', exag: 6, state: { imagerySource: 'fusion' } },
  { file: 'quebec-charlevoix-30x.jpg', view: 'quebec-charlevoix', exag: 30, state: { imagerySource: 'fusion' } },
  { file: 'gaspesie-28x.jpg', view: 'gaspesie', exag: 28, state: { imagerySource: 'fusion' } },
  { file: 'montreal.jpg', view: 'montreal', exag: 10, state: { imagerySource: 'fusion' } },
  { file: 'montreal-rues.jpg', query: 'lon=-73.568&lat=45.493&dist=1.6&yaw=5&pitch=52&exag=1.5&immediate=1', state: { imagerySource: 'fusion', basins: false } },
  { file: 'fusion-ortho.jpg', query: 'lon=-73.568&lat=45.493&dist=0.8&yaw=0&pitch=66&exag=1&immediate=1', state: { imagerySource: 'fusion', basins: false, contours: false, water: false } },
  { file: 'sud-quebec-45x.jpg', view: 'sud-quebec', exag: 45, state: { imagerySource: 'fusion', basins: false, contours: true } },
  { file: 'imagerie-sentinel2.jpg', query: 'view=quebec-charlevoix&exag=12', state: { imagerySource: 's2cloudless-2025', hypsometric: false, basins: false } },
  { file: 'cadastre.jpg', query: 'lon=-73.575&lat=45.507&dist=3.2&yaw=0&pitch=62&exag=3&immediate=1', state: { imagerySource: 'fusion', cadastre: true, basins: false, roads: false, contours: false } },
  { file: 'lidar.jpg', query: 'lon=-71.65&lat=48.42&dist=20&yaw=15&pitch=48&exag=8&immediate=1', state: { imagerySource: 'fusion', lidar: true } },
  { file: 'grhq.jpg', query: 'view=gaspesie&exag=20', state: { imagerySource: 'fusion', grhq: true, grhqOpacity: 0.62 } },
  { file: 'automne-charlevoix.jpg', query: 'view=quebec-charlevoix&exag=30', state: { imagerySource: 'fusion', season: 'autumn' } },
  { file: 'hiver-charlevoix.jpg', query: 'view=quebec-charlevoix&exag=30', state: { imagerySource: 'fusion', season: 'winter', sunElevation: 22, sunAzimuth: 230 } },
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
    // Attend le chargement de la source d'imagerie ou de la couche optionnelle demandée.
    if (shot.state.imagerySource) {
      await page.waitForFunction((id) => window.hypermap.renderer.terrain.currentImageryId === id, shot.state.imagerySource, { timeout: 30000 }).catch(() => {});
    }
    const overlayKey = ['cadastre', 'lidar', 'grhq'].find((k) => shot.state[k]);
    if (overlayKey) {
      await page.waitForFunction((id) => window.hypermap.renderer.overlayStatus()[id]?.active === true, overlayKey, { timeout: 90000 }).catch(() => console.warn(`  (couche ${overlayKey} non active pour ${shot.file})`));
    }
    // Attend l'imagerie HD et le détail vectoriel lorsqu'ils sont pertinents à cette distance.
    const dist = await page.evaluate(() => window.hypermap.renderer.camera.current.distance);
    if (dist <= 140) {
      await page.waitForFunction(() => { const h = window.hypermap.renderer.hdStatus(); return h.active || h.error || !window.hypermap.store.get('hdImagery'); }, null, { timeout: 60000 }).catch(() => console.warn(`  (imagerie HD non active pour ${shot.file})`));
    }
    if (dist <= 30) {
      await page.waitForFunction(() => { const d = window.hypermap.renderer.detailStatus(); return (d.active && d.labels !== undefined) || d.error; }, null, { timeout: 60000 }).catch(() => console.warn(`  (détail vectoriel non actif pour ${shot.file})`));
    }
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
