#!/usr/bin/env node
// Gestion du cache local HyperMap (cache/) : statistiques, préchargement d'une vue pour le hors-ligne, purge.
// Le préchargement pilote le vrai client dans Chrome headless afin de télécharger exactement les tuiles,
// couches Données Québec, tuiles de détail et fiches nécessaires à la vue (mêmes emprises que l'application).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { cacheRoot, cacheStats } from '../server/cache-store.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium'].find((p) => fs.existsSync(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmtBytes = (b) => !Number.isFinite(b) || b < 1024 ? `${Math.round(b || 0)} o` : b < 1048576 ? `${(b / 1024).toFixed(1)} Ko` : b < 1073741824 ? `${(b / 1048576).toFixed(1)} Mo` : `${(b / 1073741824).toFixed(2)} Go`;

function printStats(stats) {
  console.log(`Dossier de cache : ${stats.root}`);
  for (const [id, cat] of Object.entries(stats.categories).sort((a, b) => b[1].bytes - a[1].bytes)) {
    console.log(`  ${(cat.label || id).padEnd(52)} ${String(cat.files).padStart(7)} fichier(s)  ${fmtBytes(cat.bytes)}`);
  }
  console.log(`  ${'TOTAL'.padEnd(52)} ${String(stats.totalFiles).padStart(7)} fichier(s)  ${fmtBytes(stats.totalBytes)}`);
  if (!stats.totalFiles) console.log('  (cache vide : les données de base restent disponibles dans data/)');
}

function usage() {
  console.log(`Usage :
  node scripts/cache.mjs stats
  node scripts/cache.mjs preload [--url "<permalink ou ?query>"] [--preset <id>[,<id>…]] [--dist <km>] [--cadastre] [--grhq] [--lidar] [--all] [--source <esri|google|s2cloudless-2025|…>] [--port <port>]
  node scripts/cache.mjs clear --yes

Le préchargement ouvre la vue dans Chrome headless et met en cache local (cache/) l'imagerie HD, le détail
rues/eau, les couches Données Québec activées et les fiches de lots. Le dossier est surchargeable par HYPERMAP_CACHE_DIR.`);
}

function parseArgs(argv) {
  const out = { presets: [], urls: [], flags: new Set(), options: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--preset') out.presets.push(...String(argv[++i] || '').split(',').filter(Boolean));
    else if (a === '--url') out.urls.push(String(argv[++i] || ''));
    else if (a === '--dist') out.options.dist = Number(argv[++i]);
    else if (a === '--source') out.options.source = String(argv[++i] || '');
    else if (a === '--port') out.options.port = Number(argv[++i]);
    else if (a === '--server') out.options.server = String(argv[++i] || '');
    else if (a === '--cadastre' || a === '--grhq' || a === '--lidar' || a === '--all' || a === '--yes') out.flags.add(a.slice(2));
    else if (a.startsWith('--')) out.options[a.slice(2)] = true;
  }
  return out;
}

async function preload(args) {
  const parsed = parseArgs(args);
  const region = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/region.json'), 'utf8'));
  const targets = [];
  const flagParams = [];
  if (parsed.flags.has('all')) flagParams.push('cadastre=1', 'grhq=1', 'lidar=1');
  for (const f of ['cadastre', 'grhq', 'lidar']) if (parsed.flags.has(f)) flagParams.push(`${f}=1`);
  if (parsed.options.source) flagParams.push(`imagerySource=${encodeURIComponent(parsed.options.source)}`);
  for (const presetId of parsed.presets) {
    const preset = region.camera.presets.find((p) => p.id === presetId);
    if (!preset) { console.warn(`Préréglage inconnu : ${presetId}`); continue; }
    const dist = Number.isFinite(parsed.options.dist) ? parsed.options.dist : preset.distanceKm;
    const p = new URLSearchParams({ lon: String(preset.lon), lat: String(preset.lat), dist: String(dist), yaw: String(preset.yaw), pitch: String(preset.pitch), immediate: '1', ...Object.fromEntries(flagParams.map((kv) => kv.split('='))) });
    targets.push({ label: `preset ${presetId} (${dist} km)`, query: p.toString() });
  }
  for (const raw of parsed.urls) {
    let search = raw;
    try { if (/^https?:\/\//i.test(raw)) search = new URL(raw).search; } catch { /* garder brut */ }
    const p = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    p.set('immediate', '1');
    for (const kv of flagParams) { const [k, v] = kv.split('='); if (!p.has(k)) p.set(k, v); }
    if (parsed.options.dist && Number.isFinite(parsed.options.dist)) p.set('dist', String(parsed.options.dist));
    targets.push({ label: raw, query: p.toString() });
  }
  if (!targets.length) { usage(); process.exit(1); }
  if (!CHROME) throw new Error('Chrome introuvable (définir CHROME_PATH)');

  let server = null;
  let base = parsed.options.server;
  if (!base) {
    const port = Number.isFinite(parsed.options.port) ? parsed.options.port : 4230;
    base = `http://127.0.0.1:${port}`;
    server = spawn(process.execPath, ['server/index.mjs', '--port', String(port)], { cwd: ROOT, stdio: 'ignore' });
    let ready = false;
    for (let i = 0; i < 80; i++) {
      try { if ((await fetch(`${base}/api/health`)).ok) { ready = true; break; } } catch { /* retry */ }
      await sleep(150);
    }
    if (!ready) { server.kill('SIGTERM'); throw new Error('Le serveur local n’a pas démarré'); }
  }
  const before = cacheStats(ROOT);
  let browser;
  try {
    browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--enable-gpu', '--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=gl', '--disable-dev-shm-usage', '--hide-scrollbars'] });
    for (const target of targets) {
      const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      console.log(`\n▶ Préchargement : ${target.label}`);
      await page.goto(`${base}/?${target.query}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => window.hypermap && document.getElementById('boot').classList.contains('done'), null, { timeout: 90000 });
      await page.waitForTimeout(1000);
      const plan = await page.evaluate(() => {
        const hm = window.hypermap; const st = hm.renderer.camera.getState();
        return {
          dist: st.distance, hd: Boolean(hm.store.get('imagery') && hm.store.get('hdImagery') && st.distance <= 140),
          detail: st.distance <= 30,
          overlays: [['cadastre', 7.5], ['grhq', 450], ['lidar', 32]].filter(([id, max]) => hm.store.get(id) && st.distance <= max).map(([id]) => id),
          skippedOverlays: [['cadastre', 7.5], ['grhq', 450], ['lidar', 32]].filter(([id, max]) => hm.store.get(id) && st.distance > max).map(([id]) => id),
          gl: hm.renderer.gl.getError(),
        };
      });
      if (plan.hd) {
        await page.waitForFunction(() => { const h = window.hypermap.renderer.hdStatus(); return h.active || h.error; }, null, { timeout: 180000 }).catch(() => console.warn('  (imagerie HD non obtenue)'));
      }
      for (const id of plan.overlays) {
        await page.waitForFunction((layerId) => { const st = window.hypermap.renderer.overlayStatus()[layerId]; return Boolean(st && (st.active || st.error)); }, id, { timeout: 120000 }).catch(() => console.warn(`  (${id} non obtenu)`));
      }
      if (plan.skippedOverlays?.length) console.log(`  (couches hors de leur seuil de distance ignorées : ${plan.skippedOverlays.join(', ')})`);
      if (plan.detail) {
        await page.waitForFunction(() => { const d = window.hypermap.renderer.detailStatus(); return d.active || d.error; }, null, { timeout: 90000 }).catch(() => console.warn('  (détail non obtenu)'));
      }
      await page.waitForTimeout(500);
      const result = await page.evaluate(() => {
        const hm = window.hypermap; const r = hm.renderer;
        const hd = r.hdStatus(); const ov = r.overlayStatus(); const det = r.detailStatus();
        return {
          hd: { active: hd.active, source: hd.sourceId, zoom: hd.zoom, tiles: hd.tileCount, error: hd.error },
          overlays: Object.fromEntries(['cadastre', 'grhq', 'lidar'].filter((id) => hm.store.get(id) && ov[id]?.active).map((id) => [id, { active: ov[id]?.active, error: ov[id]?.error }])),
          detail: { active: det.active, zoom: det.zoom, error: det.error },
        };
      });
      console.log(`  résultat : ${JSON.stringify(result)}${errors.length ? ` — erreurs page : ${errors.slice(0, 2).join(' | ')}` : ''}`);
      await page.close();
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) server.kill('SIGTERM');
  }
  const after = cacheStats(ROOT);
  console.log(`\nCache local : +${after.totalFiles - before.totalFiles} fichier(s), +${fmtBytes(after.totalBytes - before.totalBytes)} → total ${fmtBytes(after.totalBytes)} dans ${after.root}`);
}

const cmd = process.argv[2] || 'stats';
const rest = process.argv.slice(3);
if (cmd === 'stats') {
  if (rest.includes('--json')) console.log(JSON.stringify(cacheStats(ROOT), null, 2)); else printStats(cacheStats(ROOT));
} else if (cmd === 'clear') {
  if (!rest.includes('--yes')) { console.error('Purge du cache : ajoutez --yes pour confirmer.'); process.exit(1); }
  const dir = cacheRoot(ROOT);
  if (path.parse(dir).root === dir) { console.error('Refus de purger la racine du système.'); process.exit(1); }
  fs.rmSync(dir, { recursive: true, force: true });
  const after = cacheStats(ROOT);
  console.log(`Cache local purgé : ${dir} (${fmtBytes(after.totalBytes)})`);
} else if (cmd === 'preload') {
  preload(rest).catch((err) => { console.error('Erreur de préchargement :', err.message); process.exit(1); });
} else { usage(); process.exit(1); }
