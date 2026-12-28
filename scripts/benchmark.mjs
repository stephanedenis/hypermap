#!/usr/bin/env node
// Benchmark reproductible : serveur de production + Chrome headless (GPU), plusieurs résolutions et vues.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.HYPERMAP_BENCH_PORT || 4198);
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium'].find((p) => fs.existsSync(p));
const scenarios = [
  { name: 'Vue Sud du Québec', view: 'sud-quebec', exag: 12, width: 1920, height: 1080 },
  { name: 'Vue Sud du Québec', view: 'sud-quebec', exag: 12, width: 2560, height: 1440 },
  { name: 'Vue Sud du Québec', view: 'sud-quebec', exag: 12, width: 3840, height: 2160 },
  { name: 'Québec–Charlevoix 45×', view: 'quebec-charlevoix', exag: 45, width: 3840, height: 2160 },
  { name: 'Gaspésie 30×', view: 'gaspesie', exag: 30, width: 3840, height: 2160 },
  { name: 'Gaspésie 60×', view: 'gaspesie', exag: 60, width: 2560, height: 1440 },
];
if (!CHROME) { console.error('Chrome introuvable'); process.exit(1); }
const server = spawn(process.execPath, ['server/index.mjs', '--port', String(PORT)], { cwd: ROOT, stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/api/health`)).ok) break; } catch { /* retry */ } await sleep(150); }
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--enable-gpu', '--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=gl', '--disable-dev-shm-usage', '--hide-scrollbars'] });
  console.log('GPU hôte :', (await import('node:child_process')).execSync('nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null | head -1 || true').toString().trim() || 'n/c');
  console.log('| Scénario | Viewport | Tampon interne | Échelle | FPS | Triangles | Patches |');
  console.log('|---|---|---|---:|---:|---:|---:|');
  for (const sc of scenarios) {
    const page = await browser.newPage({ viewport: { width: sc.width, height: sc.height }, deviceScaleFactor: 1 });
    await page.goto(`${BASE}/?view=${sc.view}&exag=${sc.exag}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => window.hypermap && document.getElementById('boot').classList.contains('done'), null, { timeout: 90000 });
    await page.waitForTimeout(sc.width >= 3000 ? 8000 : 5000);
    const m = await page.evaluate(() => { const hm = window.hypermap; const c = document.getElementById('gl'); return { fps: parseInt(document.getElementById('stat-fps').textContent, 10), tris: document.getElementById('stat-tris').textContent.trim(), w: c.width, h: c.height, scale: hm.renderer.renderScale, patches: hm.renderer.terrain.patchCount, gpu: hm.renderer.gpuName }; });
    console.log(`| ${sc.name} | ${sc.width}×${sc.height} | ${m.w}×${m.h} | ${m.scale.toFixed(2).replace('.', ',')} | ${m.fps} | ${m.tris} | ${m.patches} |`);
    await page.close();
  }
  await browser.close();
} finally {
  server.kill('SIGTERM');
}
