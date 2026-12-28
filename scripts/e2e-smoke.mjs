#!/usr/bin/env node
// Test de fumée e2e : lance le serveur de production, pilote Chrome et vérifie le parcours complet.
// Prérequis : « npm run build » et « npm run data:build ». Chrome/Chromium doit être installé.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.HYPERMAP_E2E_PORT || 4199);
const BASE = process.env.HYPERMAP_URL || `http://127.0.0.1:${PORT}`;
const CHROME = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));
if (!CHROME) { console.error('Chrome introuvable (CHROME_PATH pour le préciser)'); process.exit(1); }
if (!fs.existsSync(path.join(ROOT, 'dist/index.html'))) { console.error('dist/ absent : lancez « npm run build »'); process.exit(1); }

let server = null;
let browser = null;
const results = [];
let failed = 0;
function check(name, condition, detail = '') {
  const ok = Boolean(condition);
  if (!ok) failed++;
  results.push(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  console.log(results[results.length - 1]);
}
async function waitForServer(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { const r = await fetch(`${url}/api/health`); if (r.ok) return; } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Serveur e2e injoignable');
}
const text = (s) => (s || '').replace(/\s+/g, ' ').trim();

try {
  if (!process.env.HYPERMAP_URL) {
    server = spawn(process.execPath, ['server/index.mjs', '--port', String(PORT)], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    server.stderr.on('data', (d) => process.stderr.write(`[serveur] ${d}`));
    await waitForServer(BASE);
  }
  const health = await (await fetch(`${BASE}/api/health`)).json();
  check('API santé + plugins exposés', health.ok && health.plugins >= 3, `${health.plugins} plugins`);

  browser = await chromium.launch({
    executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--enable-gpu', '--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=gl', '--disable-dev-shm-usage', '--hide-scrollbars', '--autoplay-policy=no-user-gesture-required'],
  });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));

  await page.goto(`${BASE}/?view=sud-quebec`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.hypermap && document.getElementById('boot').classList.contains('done'), null, { timeout: 90000 });
  await page.waitForTimeout(2200);

  const boot = await page.evaluate(() => {
    const hm = window.hypermap; const c = document.getElementById('gl');
    return {
      gpu: hm.renderer.gpuName, glOk: hm.renderer.gl instanceof WebGL2RenderingContext, glError: hm.renderer.gl.getError(),
      canvas: [c.width, c.height], css: [hm.renderer.cssWidth, hm.renderer.cssHeight],
      plugins: hm.host.infos.map((p) => `${p.id}:${p.status}`), overlays: hm.host.overlay?.ids?.() ?? hm.renderer.overlay.ids(),
      groups: [...document.querySelectorAll('.ctrl-group')].map((g) => g.dataset.plugin),
      controls: hm.host.controls.length, dem: [hm.manifest.dem.width, hm.manifest.dem.height], water: !!hm.manifest.water, basins: !!hm.manifest.basins,
      hud: document.getElementById('hud-left').textContent.replace(/\s+/g, ' ').trim(),
      patches: hm.renderer.terrain.patchCount, zoom: hm.renderer.activeVectorZoom,
    };
  });
  check('WebGL2 matériel actif', boot.glOk && boot.glError === 0 && /NVIDIA|AMD|Intel|Apple|Mesa|ANGLE/i.test(boot.gpu), boot.gpu);
  check('MNT 8192×4096 + eau + bassins chargés', boot.dem[0] === 8192 && boot.dem[1] === 4096 && boot.water && boot.basins);
  check('8 plugins chargés (5 intégrés + 3 externes)', boot.plugins.length === 8 && boot.plugins.every((p) => p.endsWith(':loaded')), boot.plugins.join(', '));
  check('Contrôles générés par les plugins', boot.groups.length === 7 && boot.controls >= 18, `${boot.groups.length} groupes, ${boot.controls} contrôles`);
  check('Overlays intégrés et externes enregistrés', boot.overlays.includes('builtin-labels') && boot.overlays.includes('graticule-lines') && boot.overlays.includes('minimap'), boot.overlays.join(', '));
  check('Scène rendue (patches + triangles)', boot.patches > 50 && /M triangles/.test(boot.hud), boot.hud);

  // Rendu non vide : capture PNG et analyse de pixels via canvas 2D.
  const pixels = await page.evaluate(async () => {
    const blob = await window.hypermap.renderer.screenshot();
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas'); c.width = 160; c.height = 100;
    const ctx = c.getContext('2d'); ctx.drawImage(bmp, 0, 0, 160, 100);
    const d = ctx.getImageData(0, 0, 160, 100).data;
    let sum = 0, colors = new Set();
    for (let i = 0; i < d.length; i += 4) { sum += d[i] + d[i + 1] + d[i + 2]; colors.add(`${d[i] >> 4},${d[i + 1] >> 4},${d[i + 2] >> 4}`); }
    return { blobSize: blob.size, mean: sum / (160 * 100 * 3), colors: colors.size };
  });
  check('Image 3D non vide et colorée', pixels.blobSize > 200000 && pixels.mean > 20 && pixels.colors > 30, `${Math.round(pixels.blobSize / 1024)} Ko, ${pixels.colors} teintes`);

  // Survol : sonde d'altitude + bassin versant.
  await page.mouse.move(1050, 600);
  await page.waitForTimeout(450);
  const probe = await page.evaluate(() => ({ p: window.hypermap.renderer.probe, hud: document.getElementById('hud-right').textContent.replace(/\s+/g, ' ').trim() }));
  check('Sonde d’altitude au survol', probe.p && Number.isFinite(probe.p.heightMeters) && probe.p.heightMeters > -100 && probe.hud.includes('Bassin'), probe.hud);
  check('Bassin versant identifié sous le curseur', probe.p && probe.p.basinId != null, `HYBAS ${probe.p?.basinId} — ${probe.p?.basinName ?? 'sans nom'}`);

  // Orbite, zoom, pan.
  const camState = () => page.evaluate(() => { const s = window.hypermap.renderer.camera.getState(); return { lon: s.lon, lat: s.lat, dist: s.distance, yaw: s.yaw, pitch: s.pitch }; });
  const cam0 = await camState();
  await page.mouse.move(950, 500); await page.mouse.down(); await page.mouse.move(1100, 430, { steps: 8 }); await page.mouse.up();
  await page.waitForTimeout(700);
  const cam1 = await camState();
  check('Rotation au glisser (orbite)', Math.abs(cam1.yaw - cam0.yaw) > 5 && Math.abs(cam1.pitch - cam0.pitch) > 2, `yaw ${cam0.yaw.toFixed(1)}→${cam1.yaw.toFixed(1)}, pitch ${cam0.pitch.toFixed(1)}→${cam1.pitch.toFixed(1)}`);
  for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, -280); await page.waitForTimeout(110); }
  await page.waitForTimeout(3200);
  const cam2 = await camState();
  check('Zoom molette + bascule vers le pack vectoriel z11', cam2.dist < cam1.dist * 0.3, `distance ${cam1.dist.toFixed(0)}→${cam2.dist.toFixed(0)} km`);
  await page.mouse.move(1000, 500); await page.mouse.down({ button: 'right' }); await page.mouse.move(860, 560, { steps: 8 }); await page.mouse.up({ button: 'right' });
  await page.waitForTimeout(600);
  const cam3 = await camState();
  check('Déplacement au clic droit', Math.hypot(cam3.lon - cam2.lon, cam3.lat - cam2.lat) > 0.02, `Δ ${(Math.hypot(cam3.lon - cam2.lon, cam3.lat - cam2.lat)).toFixed(3)}°`);

  // Préréglage Gaspésie.
  await page.locator('.preset-btn', { hasText: 'Gaspésie' }).click();
  await page.waitForFunction(() => window.hypermap.renderer.activeVectorZoom === 11, null, { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(1600);
  const gasp = await page.evaluate(() => ({ cam: window.hypermap.renderer.camera.getState(), zoom: window.hypermap.renderer.activeVectorZoom, fps: document.getElementById('stat-fps').textContent, glError: window.hypermap.renderer.gl.getError(), zoomVisible: !!document.querySelector('.preset-btn.active')?.textContent.includes('Gaspésie') }));
  check('Préréglage Gaspésie appliqué', Math.abs(gasp.cam.lon + 66.5) < 0.2 && gasp.cam.distance < 300 && gasp.zoom === 11, `lon ${gasp.cam.lon.toFixed(2)}, zoom ${gasp.zoom}, ${gasp.fps}`);
  check('Aucune erreur GL', gasp.glError === 0);

  // Clavier : vue de dessus, aide, rotation auto.
  await page.locator('#gl').focus();
  await page.keyboard.press('t'); await page.waitForTimeout(1700);
  const topPitch = await page.evaluate(() => window.hypermap.renderer.camera.current.pitch);
  check('Touche T : vue de dessus', topPitch > 88, `pitch ${topPitch.toFixed(1)}°`);
  await page.keyboard.press('h'); await page.waitForTimeout(250);
  const helpOpen = await page.evaluate(() => !document.getElementById('help').classList.contains('hidden'));
  await page.keyboard.press('Escape'); await page.waitForTimeout(200);
  const helpClosed = await page.evaluate(() => document.getElementById('help').classList.contains('hidden'));
  check('Aide (H) ouvrable et refermable (Échap)', helpOpen && helpClosed);
  await page.keyboard.press(' '); await page.waitForTimeout(150);
  check('Espace : rotation automatique', await page.evaluate(() => window.hypermap.store.get('autoRotate') === true));
  await page.keyboard.press(' ');

  // Contrôles des plugins : bassins, graticule, soleil, mini-carte.
  await page.locator('[data-control="hydrography/basins"] .ctrl-toggle').click();
  const basinsOff = await page.evaluate(() => window.hypermap.store.get('basins') === false);
  await page.locator('[data-control="graticule/graticule-enabled"] .ctrl-toggle').click();
  const gratOn = await page.evaluate(() => window.hypermap.store.get('graticule') === true);
  await page.locator('[data-control="sunlight/sun-presets"] .mini-btn', { hasText: 'Matin' }).click();
  const sun = await page.evaluate(() => [window.hypermap.store.get('sunAzimuth'), window.hypermap.store.get('sunElevation')]);
  await page.locator('[data-control="minimap/minimap-enabled"] .ctrl-toggle').click();
  const miniOff = await page.evaluate(() => window.hypermap.store.get('minimap') === false);
  check('Contrôles de plugins fonctionnels', basinsOff && gratOn && sun[0] === 100 && sun[1] === 20 && miniOff, `bassins=${!basinsOff}, graticule=${gratOn}, soleil=${sun.join('/')}, mini=${!miniOff}`);

  // Exagération extrême : slider DOM → store → rendu.
  await page.evaluate(() => { const r = document.getElementById('exag-range'); r.value = '60'; r.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.waitForTimeout(2200);
  const exag = await page.evaluate(() => ({ value: window.hypermap.store.get('exaggeration'), label: document.getElementById('exag-value').textContent, glError: window.hypermap.renderer.gl.getError(), fps: parseInt(document.getElementById('stat-fps').textContent, 10), tris: document.getElementById('stat-tris').textContent }));
  check('Exagération poussée à 60× sans erreur', exag.value === 60 && exag.label.includes('60') && exag.glError === 0, `FPS ${exag.fps}, ${exag.tris}`);

  // Capture téléchargée.
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.locator('#btn-shot').click()]);
  const shotPath = path.join(os.tmpdir(), `hypermap-e2e-${Date.now()}.png`);
  await download.saveAs(shotPath);
  const shotSize = fs.statSync(shotPath).size;
  check('Export PNG par le bouton capture', shotSize > 300000 && download.suggestedFilename().startsWith('hypermap-'), `${Math.round(shotSize / 1024)} Ko`);
  fs.unlinkSync(shotPath);

  // Résolution adaptative en 4K.
  await page.setViewportSize({ width: 3840, height: 2160 });
  await page.waitForTimeout(3500);
  const uhd = await page.evaluate(() => { const c = document.getElementById('gl'); const ov = document.getElementById('overlay'); return { w: c.width, h: c.height, ovW: ov.width, scale: window.hypermap.renderer.renderScale, fps: parseInt(document.getElementById('stat-fps').textContent, 10), tris: document.getElementById('stat-tris').textContent.replace(/\s+/g, ' ').trim() }; });
  check('4K : résolution interne adaptative, overlays natifs', uhd.w < 3840 && uhd.w > 2200 && uhd.ovW === 3840 && uhd.scale < 0.9, `${uhd.w}×${uhd.h} (×${uhd.scale.toFixed(2)}), overlay ${uhd.ovW}px, ${uhd.fps} FPS, ${uhd.tris}`);
  check('4K : rendu fluide (headless)', uhd.fps >= 28, `${uhd.fps} FPS`);

  check('Aucune erreur console', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
} catch (err) {
  failed++;
  console.error('ERREUR e2e :', err);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server) { server.kill('SIGTERM'); await new Promise((r) => setTimeout(r, 200)); }
}
console.log(`\n${failed === 0 ? 'E2E OK' : `E2E ÉCHEC (${failed})`} — ${results.length} vérifications`);
process.exit(failed === 0 ? 0 : 1);
