#!/usr/bin/env node
// Test de fumée e2e : lance le serveur de production, pilote Chrome et vérifie le parcours complet.
// Prérequis : « npm run build » et « npm run data:build » (données locales présentes). Chrome/Chromium installé.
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
      plugins: hm.host.infos.map((p) => `${p.id}:${p.status}`), overlays: hm.renderer.overlay.ids(), networks: hm.renderer.networkStatus?.() ?? null,
      groups: [...document.querySelectorAll('.ctrl-group')].map((g) => g.dataset.plugin),
      controls: hm.host.controls.length, dem: [hm.manifest.dem.width, hm.manifest.dem.height], water: !!hm.manifest.water, basins: !!hm.manifest.basins,
      exag: hm.store.get('exaggeration'), exagLabel: document.getElementById('exag-value').textContent,
      streets: hm.manifest.streets?.count ?? 0, streetLabels: hm.renderer.streetLabels.length,
      topo: hm.manifest.toponyms?.counts ?? null, topoPlaces: hm.renderer.builtinOverlay.getToponymPlaces()?.length ?? 0,
      topoPeaks: hm.renderer.builtinOverlay.getToponymPeaks()?.length ?? 0, topoHills: (hm.renderer.builtinOverlay.getToponymPeaks() ?? []).filter((p) => p.cls === 'hill').length,
      topoWater: hm.renderer.builtinOverlay.getWaterLabels()?.length ?? 0,
      lakeAltCount: (hm.renderer.builtinOverlay.getWaterLabels() ?? []).filter((w) => Number.isFinite(w.altM)).length,
      lakeAltSample: (hm.renderer.builtinOverlay.getWaterLabels() ?? []).find((w) => w.name === 'Lac Saint-Jean' && w.kind !== 'river')?.altM ?? null,
      labelStats: { cities: hm.renderer.builtinOverlay.cityLabelsPlaced, peaks: hm.renderer.builtinOverlay.peakLabelsPlaced, water: hm.renderer.builtinOverlay.waterLabelsPlaced },
      imagerySources: hm.manifest.imagery?.sources.map((s) => s.id) ?? [], imageryActive: hm.renderer.terrain.currentImageryId,
      overlaySources: hm.renderer.overlayLayer.sources.map((s) => s.id),
      hud: document.getElementById('hud-left').textContent.replace(/\s+/g, ' ').trim(),
      patches: hm.renderer.terrain.patchCount, zoom: hm.renderer.activeVectorZoom,
    };
  });
  check('WebGL2 matériel actif', boot.glOk && boot.glError === 0 && /NVIDIA|AMD|Intel|Apple|Mesa|ANGLE/i.test(boot.gpu), boot.gpu);
  check('MNT 8192×4096 + eau + bassins + rues chargés', boot.dem[0] === 8192 && boot.dem[1] === 4096 && boot.water && boot.basins && boot.streets > 1000 && boot.streetLabels === boot.streets, `${boot.streets} noms de rues`);
  check('Exagération par défaut = 3×', boot.exag === 3 && boot.exagLabel.includes('3'), `valeur ${boot.exag}, affichage ${boot.exagLabel}`);
  check('13 plugins chargés (8 intégrés + 5 externes, dont God’s Eye View et RealtyAPI)', boot.plugins.length === 13 && boot.plugins.every((p) => p.endsWith(':loaded')) && boot.plugins.some((p) => p.startsWith('gods-eye-view:loaded')) && boot.plugins.some((p) => p.startsWith('realtyapi:loaded')) && boot.plugins.some((p) => p.startsWith('networks:loaded')), boot.plugins.join(', '));
  check('Contrôles générés par les plugins', boot.groups.length === 12 && boot.controls >= 67, `${boot.groups.length} groupes, ${boot.controls} contrôles`);
  check('Toponymie complète : villes/villages, montagnes/collines, lacs/rivières', Boolean(boot.topo && boot.topo.places > 10000 && boot.topo.peaks > 5000 && boot.topo.hills > 50 && boot.topo.lakes > 10000 && boot.topo.rivers > 1000 && boot.topo.water > 50000 && boot.topoPlaces === boot.topo.places && boot.topoPeaks === boot.topo.peaks && boot.topoHills > 0 && boot.topoWater === boot.topo.water && boot.labelStats.cities > 0 && boot.labelStats.peaks > 0 && boot.labelStats.water > 0), boot.topo ? `${boot.topo.places} lieux, ${boot.topo.peaks} sommets/collines (${boot.topo.hills} collines), ${boot.topo.lakes} lacs, ${boot.topo.rivers} rivières — affichés : ${boot.labelStats.cities} villes, ${boot.labelStats.peaks} montagnes, ${boot.labelStats.water} eaux` : 'toponymie absente');
  const fusionInfo = await (await fetch(`${BASE}/api/fusion-tiles/info`)).json().catch(() => ({}));
  check('Imagerie multi-sources (5 + Google en opt-in + fusion locale) + dépôt tuiles privé/quadtree dynamique', ['esri', 's2cloudless-2025', 's2cloudless-2020', 'gibs', 'usgs', 'fusion'].every((id) => boot.imagerySources.includes(id)) && boot.imagerySources.every((id) => ['esri', 's2cloudless-2025', 's2cloudless-2020', 'gibs', 'usgs', 'google', 'fusion', 'hypermap', 'hypermap-autumn', 'hypermap-winter', 'hypermap-spring'].includes(id)) && boot.imageryActive === 'esri' && boot.overlaySources.join(',') === 'cadastre,grhq,lidar' && fusionInfo.dynamicQuadtree === true, `${boot.imagerySources.join(', ')} · overlays ${boot.overlaySources.join(', ')} · tuiles privées ${fusionInfo.available ? 'disponibles' : 'absentes'} (${Object.keys(fusionInfo.seasons || {}).join(',') || '—'})`);
  check('Overlays intégrés et externes enregistrés', boot.overlays.includes('builtin-labels') && boot.overlays.includes('graticule-lines') && boot.overlays.includes('minimap') && boot.overlays.includes('gods-eye-view-overlay'), boot.overlays.join(', '));
  check('Scène rendue (patches + triangles)', boot.patches > 50 && /M triangles/.test(boot.hud), boot.hud);

  // Calques & transparence : configuration par défaut, réordonnancement dans le même stade et opacité par calque.
  const layerInit = await page.evaluate(() => ({
    order: window.hypermap.store.get('layerOrder'),
    rows: document.querySelectorAll('.layer-row').length,
    fixed: document.querySelectorAll('.layer-row.fixed').length,
    reorderable: document.querySelectorAll('.layer-row[draggable="true"]').length,
    distributedRows: document.querySelectorAll('.ctrl-group[data-layer-module] .module-layers .layer-row').length,
    moduleSwitches: [...document.querySelectorAll('[data-module-master]')].map((i) => i.dataset.moduleMaster),
    groupSwitches: [...document.querySelectorAll('[data-group-master]')].map((i) => i.dataset.groupMaster),
    moduleGroups: [...document.querySelectorAll('.module-group')].map((g) => g.dataset.layerGroup),
    oldPanel: Boolean(document.getElementById('layer-panel')),
    detailOpacity: window.hypermap.store.get('detailOpacity'),
    defaultOrder: 'basins,vectors,detail,vegetation,networks,boundaries,territory,graticule,labels,godseye,realty,minimap',
  }));
  const defaultOrder = layerInit.defaultOrder;
  const expectedModules = ['altimetry', 'quebec-data', 'hydrography', 'roads', 'networks', 'territory', 'places', 'graticule', 'minimap', 'gods-eye-view', 'realtyapi'];
  let layerPanelOk = layerInit.rows === 16 && layerInit.fixed === 4 && layerInit.reorderable === 12 && layerInit.distributedRows === 16 && JSON.stringify(layerInit.moduleSwitches) === JSON.stringify(expectedModules) && JSON.stringify(layerInit.groupSwitches) === JSON.stringify(['socle', 'scene', 'territoire', 'habillage']) && JSON.stringify(layerInit.moduleGroups) === JSON.stringify(['socle', 'scene', 'territoire', 'habillage']) && layerInit.oldPanel === false && layerInit.order === defaultOrder && layerInit.detailOpacity === 1;
  let layerDetail = `ordre=${layerInit.order}`;
  if (layerPanelOk) {
    await page.locator('[data-layer="networks"] .layer-move[data-move="1"]').click();
    await page.waitForTimeout(180);
    const upOrder = await page.evaluate(() => window.hypermap.store.get('layerOrder'));
    await page.locator('[data-layer="networks"] .layer-move[data-move="-1"]').click();
    await page.waitForTimeout(180);
    const backOrder = await page.evaluate(() => window.hypermap.store.get('layerOrder'));
    await page.locator('[data-layer="detail"] .layer-opacity').evaluate((el) => { el.value = '0.5'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.waitForTimeout(200);
    const op = await page.evaluate(() => ({ value: window.hypermap.store.get('detailOpacity'), text: document.querySelector('[data-layer="detail"] .layer-opacity-value')?.textContent, gl: window.hypermap.renderer.gl.getError() }));
    await page.locator('#layer-reset').click();
    await page.waitForTimeout(220);
    const reset = await page.evaluate(() => ({ order: window.hypermap.store.get('layerOrder'), detailOpacity: window.hypermap.store.get('detailOpacity'), gl: window.hypermap.renderer.gl.getError() }));
    layerPanelOk = layerPanelOk && upOrder === 'basins,vectors,detail,vegetation,boundaries,networks,territory,graticule,labels,godseye,realty,minimap' && backOrder === defaultOrder && op.value === 0.5 && /50\s*%/.test(op.text || '') && op.gl === 0 && reset.order === defaultOrder && reset.detailOpacity === 1 && reset.gl === 0;
    layerDetail = `défaut=${defaultOrder} ; réseaux↑=${upOrder.includes('boundaries,networks')} ; opacité=${op.text} ; reset=${reset.order === defaultOrder && reset.detailOpacity === 1}`;
  }
  check('Calques & transparence : ordre par défaut, réordonnancement et opacité', layerPanelOk, layerDetail);

  // Interrupteurs maîtres : par module et par groupe, sans effacer les opacités individuelles.
  const toggleMaster = (sel) => page.evaluate((s) => { const i = document.querySelector(s); i.checked = !i.checked; i.dispatchEvent(new Event('change', { bubbles: true })); }, sel);
  await toggleMaster('[data-module-master="hydrography"]');
  await page.waitForTimeout(220);
  const masterModOff = await page.evaluate(() => { const hm = window.hypermap; return { mutedModules: hm.store.get('mutedModules'), mutedGroups: hm.store.get('mutedGroups'), basinsOpacity: hm.store.get('basinsOpacity'), moduleMuted: document.querySelector('[data-layer-module="hydrography"]').classList.contains('muted'), switchChecked: document.querySelector('[data-module-master="hydrography"]').checked, gl: hm.renderer.gl.getError() }; });
  await toggleMaster('[data-group-master="scene"]');
  await page.waitForTimeout(220);
  const masterGroupOff = await page.evaluate(() => { const hm = window.hypermap; return { mutedGroups: hm.store.get('mutedGroups'), groupMuted: document.querySelector('[data-layer-group="scene"]').classList.contains('muted'), networksMuted: document.querySelector('[data-layer-module="networks"]').classList.contains('muted'), sceneSwitch: document.querySelector('[data-group-master="scene"]').checked, gl: hm.renderer.gl.getError() }; });
  await page.locator('#layer-reset').click();
  await page.waitForTimeout(240);
  const masterReset = await page.evaluate(() => ({ mutedModules: window.hypermap.store.get('mutedModules'), mutedGroups: window.hypermap.store.get('mutedGroups'), hydroChecked: document.querySelector('[data-module-master="hydrography"]').checked, sceneChecked: document.querySelector('[data-group-master="scene"]').checked, gl: window.hypermap.renderer.gl.getError() }));
  check('Interrupteurs maîtres par module et par groupe (calques distribués)', Boolean(masterModOff.mutedModules === 'hydrography' && masterModOff.mutedGroups === '' && masterModOff.basinsOpacity === 1 && masterModOff.moduleMuted && masterModOff.switchChecked === false && masterModOff.gl === 0 && masterGroupOff.mutedGroups === 'scene' && masterGroupOff.groupMuted && masterGroupOff.networksMuted && masterGroupOff.sceneSwitch === false && masterGroupOff.gl === 0 && masterReset.mutedModules === '' && masterReset.mutedGroups === '' && masterReset.hydroChecked && masterReset.sceneChecked && masterReset.gl === 0), `module=${masterModOff.mutedModules} (opacité conservée ${masterModOff.basinsOpacity}) ; groupe=${masterGroupOff.mutedGroups} ; reset=${masterReset.mutedModules || '—'}/${masterReset.mutedGroups || '—'}`);

  // Module Territoire (hôpitaux, découpages, socio-éco, écoles) : contrôles, overlay, données locales et bascules.
  const territoryState = await page.evaluate(async () => {
    const hm = window.hypermap;
    const controls = [...document.querySelectorAll('.ctrl-group[data-plugin="territory"] .ctrl')].map((e) => e.dataset.control);
    const hasData = Boolean(await fetch('/data/territory/hospitals.json').then((r) => r.ok).catch(() => false));
    return { controls, hasData, overlays: hm.renderer.overlay.ids(), gl: hm.renderer.gl.getError() };
  });
  await page.locator('[data-control="territory/schools"] .ctrl-toggle').click();
  await page.locator('[data-control="territory/socioChoropleth"] .ctrl-toggle').click();
  await page.waitForTimeout(350);
  const territoryToggles = await page.evaluate(() => ({ schools: window.hypermap.store.get('schools'), choropleth: window.hypermap.store.get('socioChoropleth'), gl: window.hypermap.renderer.gl.getError() }));
  await page.locator('[data-control="territory/schools"] .ctrl-toggle').click();
  await page.locator('[data-control="territory/socioChoropleth"] .ctrl-toggle').click();
  const territoryOk = territoryState.controls.length === 6 && territoryState.controls.includes('territory/hospitals') && territoryState.controls.includes('territory/adminBoundaries') && territoryState.controls.includes('territory/socioChoropleth') && territoryState.overlays.includes('territory-overlay') && territoryState.overlays.includes('territory-card') && territoryState.gl === 0 && territoryToggles.schools === true && territoryToggles.choropleth === true && territoryToggles.gl === 0;
  check('Module Territoire : hôpitaux, découpages administratifs, socio-économique et écoles', Boolean(territoryOk), `6 contrôles, overlay territoire, données locales ${territoryState.hasData ? 'chargées' : 'absentes (npm run territory:build)'}`);

  // Relief LiDAR HRDEM 1 m local : bascule des normales haute résolution et hauteurs 3D raffinées.
  const hasHrdem = await page.evaluate(async () => Boolean(await fetch('/data/hrdem/meta.json').then((r) => r.ok).catch(() => false)));
  const hrdemToggle = page.locator('[data-control="altimetry/hrdemRelief"] .ctrl-toggle');
  let hrdemOk = true;
  if (hasHrdem) {
    await hrdemToggle.click();
    await page.waitForTimeout(200);
    const off = await page.evaluate(() => ({ v: window.hypermap.store.get('hrdemRelief'), gl: window.hypermap.renderer.gl.getError() }));
    await hrdemToggle.click();
    await page.waitForTimeout(200);
    const on = await page.evaluate(() => ({ v: window.hypermap.store.get('hrdemRelief'), gl: window.hypermap.renderer.gl.getError() }));
    hrdemOk = off.v === false && off.gl === 0 && on.v === true && on.gl === 0;
  }
  check('Relief LiDAR HRDEM 1 m local : normales haute résolution et hauteurs 3D raffinées', Boolean(hrdemOk), hasHrdem ? 'HRDEM chargé (normales 1 m, DTM/DSM/nDSM locaux)' : 'HRDEM absent localement (npm run hrdem:fetch && npm run hrdem:refine)');

  // Changement de source d'imagerie à chaud (contrôle select du plugin Altimétrie).
  // Les noms de lacs et rivières peuvent être désactivés séparément.
  const waterToggle = page.locator('[data-control="hydrography/waterNames"] .ctrl-toggle');
  await waterToggle.click();
  await page.waitForTimeout(450);
  const waterOff = await page.evaluate(() => ({ state: window.hypermap.store.get('waterNames'), placed: window.hypermap.renderer.builtinOverlay.waterLabelsPlaced }));
  await waterToggle.click();
  await page.waitForTimeout(450);
  const waterOn = await page.evaluate(() => ({ state: window.hypermap.store.get('waterNames'), placed: window.hypermap.renderer.builtinOverlay.waterLabelsPlaced }));
  check('Noms de lacs et rivières désactivables et réactivables', waterOff.state === false && waterOff.placed === 0 && waterOn.state === true && waterOn.placed > 0, `désactivé : ${waterOff.placed} nom(s) ; réactivé : ${waterOn.placed} nom(s) d’eau`);

  // Option « Altitudes des lacs » : sous le nom des lacs (données OSM ele / MNT).
  const lakeAltToggle = page.locator('[data-control="hydrography/lakeAltitudes"] .ctrl-toggle');
  await lakeAltToggle.click();
  await page.waitForTimeout(550);
  const lakeAltOn = await page.evaluate(() => ({ state: window.hypermap.store.get('lakeAltitudes'), placed: window.hypermap.renderer.builtinOverlay.waterAltitudesPlaced }));
  await lakeAltToggle.click();
  await page.waitForTimeout(400);
  const lakeAltOff = await page.evaluate(() => ({ state: window.hypermap.store.get('lakeAltitudes'), placed: window.hypermap.renderer.builtinOverlay.waterAltitudesPlaced }));
  check('Altitudes des lacs optionnelles sous le nom des lacs', Boolean(boot.lakeAltCount > 50000 && boot.lakeAltSample >= 80 && boot.lakeAltSample <= 130 && lakeAltOn.state === true && lakeAltOn.placed > 0 && lakeAltOff.state === false && lakeAltOff.placed === 0), `${boot.lakeAltCount} lacs avec altitude (Lac Saint-Jean ≈ ${boot.lakeAltSample} m) ; affichées ${lakeAltOn.placed}, coupées ${lakeAltOff.placed}`);

  // Cache local dédié (cache/) : API de statistiques + panneau 💾.
  const cacheApi = await (await fetch(`${BASE}/api/cache/stats`)).json();
  const cacheApiOk = typeof cacheApi.root === 'string' && /cache/.test(cacheApi.root) && cacheApi.totalFiles > 0 && cacheApi.categories && typeof cacheApi.categories.overlays === 'object' && typeof cacheApi.note === 'string';
  await page.locator('#btn-cache').click();
  await page.waitForFunction(() => { const c = document.getElementById('cache-content'); return c && /fichier\(s\)/.test(c.textContent || ''); }, null, { timeout: 10000 }).catch(() => {});
  const cachePanel = await page.evaluate(() => { const p = document.getElementById('cache-panel'); const c = document.getElementById('cache-content'); return { open: p && !p.classList.contains('hidden'), text: c?.textContent || '', path: c?.querySelector('.cache-path')?.textContent || '' }; });
  await page.locator('#cache-close').click();
  check('Cache local dédié (cache/) : statistiques et panneau', cacheApiOk && cachePanel.open && /fichier\(s\)/.test(cachePanel.text) && cachePanel.path.includes('cache'), cacheApiOk ? `${cacheApi.totalFiles} fichiers · ${(cacheApi.totalBytes / 1048576).toFixed(0)} Mo · ${cacheApi.root}` : 'API cache indisponible');
  check('Panneau de cache et bouton 💾 fonctionnels', cachePanel.open && /fichier\(s\)/.test(cachePanel.text) && cachePanel.text.includes('cache:preload'), cachePanel.open ? cachePanel.path : 'panneau non ouvert');

  const imagerySelect = page.locator('[data-control="altimetry/imagerySource"] select');
  await imagerySelect.selectOption('s2cloudless-2025');
  await page.waitForFunction(() => window.hypermap.renderer.terrain.currentImageryId === 's2cloudless-2025', null, { timeout: 15000 }).catch(() => {});
  const imgSwap = await page.evaluate(() => ({ state: window.hypermap.store.get('imagerySource'), active: window.hypermap.renderer.terrain.currentImageryId, gl: window.hypermap.renderer.gl.getError(), cached: window.hypermap.renderer.terrain.hasImagery('s2cloudless-2025') }));
  check('Changement de source d’imagerie à chaud (Sentinel-2 cloudless 2025)', imgSwap.state === 's2cloudless-2025' && imgSwap.active === 's2cloudless-2025' && imgSwap.cached && imgSwap.gl === 0, `source active : ${imgSwap.active}`);
  const hasGoogle = await page.locator('[data-control="altimetry/imagerySource"] select option[value="google"]').count() > 0;
  if (hasGoogle) {
    await imagerySelect.selectOption('google');
    await page.waitForFunction(() => window.hypermap.renderer.terrain.currentImageryId === 'google', null, { timeout: 15000 }).catch(() => {});
    const gSwap = await page.evaluate(() => ({ active: window.hypermap.renderer.terrain.currentImageryId, cached: window.hypermap.renderer.terrain.hasImagery('google'), gl: window.hypermap.renderer.gl.getError() }));
    check('Source Google Satellite disponible (opt-in local, HD z20)', gSwap.active === 'google' && gSwap.cached && gSwap.gl === 0, `source active : ${gSwap.active}`);
  } else {
    check('Source Google Satellite disponible (opt-in local, HD z20)', true, 'opt-in absent : construire avec « npm run data:imagery -- google »');
  }
  await imagerySelect.selectOption('esri');
  await page.waitForFunction(() => window.hypermap.renderer.terrain.currentImageryId === 'esri', null, { timeout: 8000 }).catch(() => {});

  // Source HyperMap Master : combinaison locale + profils de rehaussement paramétrables.
  await imagerySelect.selectOption('hypermap');
  await page.waitForFunction(() => window.hypermap.renderer.terrain.currentImageryId === 'hypermap', null, { timeout: 15000 }).catch(() => {});
  await page.locator('[data-control="altimetry/masterProfile"] select').selectOption('analytic');
  await page.waitForFunction(() => window.hypermap.store.get('masterSaturation') < 0.8, null, { timeout: 8000 }).catch(() => {});
  const master = await page.evaluate(() => { const hm = window.hypermap; return { active: hm.renderer.terrain.currentImageryId, cached: hm.renderer.terrain.hasImagery('hypermap'), profile: hm.store.get('masterProfile'), sat: hm.store.get('masterSaturation'), contrast: hm.store.get('masterContrast'), gl: hm.renderer.gl.getError() }; });
  check('Source HyperMap Master : changement à chaud et profil de rehaussement', Boolean(master.active === 'hypermap' && master.cached && master.profile === 'analytic' && Math.abs(master.sat - 0.75) < 0.02 && Math.abs(master.contrast - 0.25) < 0.02 && master.gl === 0), `source ${master.active}, profil ${master.profile}, saturation ${master.sat}, contraste ${master.contrast}`);
  const prov = await (await fetch(`${BASE}/api/hypermap/master/info`)).json().catch(() => ({}));
  const provTotals = prov.provenance?.totals || {};
  const provSum = Object.values(provTotals).reduce((a, b) => a + Number(b || 0), 0);
  check('Provenance HyperMap Master : origines des tuiles composites suivies', Boolean(prov.source === 'hypermap' && prov.maxZoom === 20 && Array.isArray(prov.policy) && prov.policy.length === 4 && provSum > 0 && Array.isArray(prov.provenance?.recent)), `origines ${JSON.stringify(provTotals)}`);
  // Sources saisonnières IA simulées (si présentes dans le manifeste) : libellé explicite et bascule à chaud.
  const hasSeasonSrc = await page.locator('[data-control="altimetry/imagerySource"] select option[value="hypermap-autumn"]').count() > 0;
  if (hasSeasonSrc) {
    const label = await page.locator('[data-control="altimetry/imagerySource"] select option[value="hypermap-autumn"]').textContent();
    await imagerySelect.selectOption('hypermap-autumn');
    await page.waitForFunction(() => window.hypermap.renderer.terrain.currentImageryId === 'hypermap-autumn', null, { timeout: 12000 }).catch(() => {});
    const seasonState = await page.evaluate(() => ({ active: window.hypermap.renderer.terrain.currentImageryId, gl: window.hypermap.renderer.gl.getError() }));
    check('Sources saisonnières IA simulées disponibles (libellé explicite, bascule à chaud)', Boolean(/IA simulée/i.test(label || '') && seasonState.active === 'hypermap-autumn' && seasonState.gl === 0), `option « ${label} », active ${seasonState.active}`);
  } else {
    check('Sources saisonnières IA simulées disponibles (libellé explicite, bascule à chaud)', true, 'sources non incluses dans le manifeste courant (relancer build-imagery)');
  }
  await imagerySelect.selectOption('esri');
  await page.waitForFunction(() => window.hypermap.renderer.terrain.currentImageryId === 'esri', null, { timeout: 8000 }).catch(() => {});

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

  // Contrôles souris façon Google Maps : clic gauche = déplacer, clic droit = pivoter/incliner, molette = zoom vers le curseur.
  const camState = () => page.evaluate(() => { const s = window.hypermap.renderer.camera.getState(); return { lon: s.lon, lat: s.lat, dist: s.distance, yaw: s.yaw, pitch: s.pitch }; });
  const cam0 = await camState();
  await page.mouse.move(950, 500); await page.mouse.down(); await page.mouse.move(1100, 560, { steps: 8 }); await page.mouse.up();
  await page.waitForTimeout(700);
  const cam1 = await camState();
  check('Clic gauche + glisser : déplacement de la carte', Math.hypot(cam1.lon - cam0.lon, cam1.lat - cam0.lat) > 0.03 && Math.abs(cam1.yaw - cam0.yaw) < 0.01 && Math.abs(cam1.pitch - cam0.pitch) < 0.01, `Δ ${Math.hypot(cam1.lon - cam0.lon, cam1.lat - cam0.lat).toFixed(3)}°, orientation inchangée`);
  await page.mouse.move(950, 500); await page.mouse.down({ button: 'right' }); await page.mouse.move(1080, 440, { steps: 8 }); await page.mouse.up({ button: 'right' });
  await page.waitForTimeout(700);
  const cam2 = await camState();
  check('Clic droit + glisser : orbite / inclinaison', Math.abs(cam2.yaw - cam1.yaw) > 5 && Math.abs(cam2.pitch - cam1.pitch) > 2 && Math.hypot(cam2.lon - cam1.lon, cam2.lat - cam1.lat) < 0.01, `yaw ${cam1.yaw.toFixed(1)}→${cam2.yaw.toFixed(1)}, pitch ${cam1.pitch.toFixed(1)}→${cam2.pitch.toFixed(1)}`);
  await page.mouse.move(1000, 500);
  for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, -280); await page.waitForTimeout(110); }
  await page.waitForFunction(() => window.hypermap.renderer.activeVectorZoom === 11, null, { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(1400);
  const zoomInfo = await page.evaluate(() => { const hm = window.hypermap; const s = hm.renderer.camera.getState(); const o = hm.renderer.builtinOverlay; return { dist: s.distance, zoom: hm.renderer.activeVectorZoom, cities: o.cityLabelsPlaced, roads: o.roadLabelsPlaced, sample: o.roadLabelsSample }; });
  check('Molette : zoom vers le curseur + pack vectoriel z11', zoomInfo.dist < cam2.dist * 0.3 && zoomInfo.zoom === 11, `distance ${cam2.dist.toFixed(0)}→${zoomInfo.dist.toFixed(0)} km, pack z${zoomInfo.zoom}`);
  check('Noms de villes et de rues ajoutés au zoom, sans chevauchement', zoomInfo.cities > 0 && zoomInfo.roads > 0, `${zoomInfo.cities} villes, ${zoomInfo.roads} rues : ${zoomInfo.sample.slice(0, 5).join(', ')}`);
  // Option désactivable : « Noms de rues » dans le groupe Repères.
  const roadToggle = page.locator('[data-control="places/roadNames"] .ctrl-toggle');
  await roadToggle.click(); await page.waitForTimeout(450);
  const roadsOff = await page.evaluate(() => ({ state: window.hypermap.store.get('roadNames'), placed: window.hypermap.renderer.builtinOverlay.roadLabelsPlaced, cities: window.hypermap.renderer.builtinOverlay.cityLabelsPlaced }));
  await roadToggle.click(); await page.waitForTimeout(450);
  const roadsOn = await page.evaluate(() => ({ state: window.hypermap.store.get('roadNames'), placed: window.hypermap.renderer.builtinOverlay.roadLabelsPlaced }));
  check('Option « Noms de rues » désactivable et réactivable', roadsOff.state === false && roadsOff.placed === 0 && roadsOff.cities > 0 && roadsOn.state === true && roadsOn.placed > 0, `désactivé : ${roadsOff.placed} rue(s), ${roadsOff.cities} ville(s) ; réactivé : ${roadsOn.placed} rue(s)`);

  // Préréglage Gaspésie.
  await page.locator('.preset-btn', { hasText: 'Gaspésie' }).click();
  await page.waitForTimeout(1700);
  const gasp = await page.evaluate(() => ({ cam: window.hypermap.renderer.camera.getState(), zoom: window.hypermap.renderer.activeVectorZoom, fps: document.getElementById('stat-fps').textContent, glError: window.hypermap.renderer.gl.getError(), zoomVisible: !!document.querySelector('.preset-btn.active')?.textContent.includes('Gaspésie') }));
  check('Préréglage Gaspésie appliqué', Math.abs(gasp.cam.lon + 66.5) < 0.2 && gasp.cam.distance < 300 && gasp.zoom === 11 && gasp.zoomVisible, `lon ${gasp.cam.lon.toFixed(2)}, zoom ${gasp.zoom}, ${gasp.fps}`);
  check('Aucune erreur GL', gasp.glError === 0);

  // Contrôles de carte façon Google Maps 3D : boussole, zoom +/−, bascule 2D/3D.
  await page.locator('#mc-north').click();
  await page.waitForTimeout(1300);
  const north = await page.evaluate(() => { const s = window.hypermap.renderer.camera.getState(); return { yaw: Math.abs(((s.yaw + 180) % 360 + 360) % 360 - 180), bearing: document.getElementById('mc-north-arrow').style.getPropertyValue('--bearing') }; });
  check('Boussole : retour au nord', north.yaw < 1.5 && Math.abs(parseFloat(north.bearing)) < 2, `yaw ${north.yaw.toFixed(2)}°, repère ${north.bearing}`);
  const distBeforeButtons = await page.evaluate(() => window.hypermap.renderer.camera.desired.distance);
  await page.locator('#mc-zoom-in').click(); await page.waitForTimeout(150);
  const distIn = await page.evaluate(() => window.hypermap.renderer.camera.desired.distance);
  await page.locator('#mc-zoom-out').click(); await page.waitForTimeout(150);
  const distOut = await page.evaluate(() => window.hypermap.renderer.camera.desired.distance);
  check('Boutons + / − : zoom avant et arrière', distIn < distBeforeButtons * 0.8 && Math.abs(distOut - distBeforeButtons) < 1, `${distBeforeButtons.toFixed(0)} → ${distIn.toFixed(0)} → ${distOut.toFixed(0)} km`);
  const tiltBefore = await page.locator('#mc-tilt').textContent();
  await page.locator('#mc-tilt').click(); await page.waitForTimeout(1800);
  const tilt2D = await page.evaluate(() => ({ pitch: window.hypermap.renderer.camera.current.pitch, text: document.getElementById('mc-tilt').textContent }));
  await page.locator('#mc-tilt').click(); await page.waitForTimeout(1900);
  const tilt3D = await page.evaluate(() => ({ pitch: window.hypermap.renderer.camera.current.pitch, text: document.getElementById('mc-tilt').textContent }));
  check('Bascule 2D / 3D', tiltBefore.trim() === '2D' && tilt2D.pitch > 88 && tilt2D.text === '3D' && tilt3D.pitch < 45 && tilt3D.pitch > 20 && tilt3D.text === '2D', `3D → 2D (pitch ${tilt2D.pitch.toFixed(1)}°) → 3D (pitch ${tilt3D.pitch.toFixed(1)}°)`);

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

  // Échelle non linéaire : centre (500/1000) = 5×, extrémités 1× et 80×.
  const exagScale = await page.evaluate(() => {
    const r = document.getElementById('exag-range');
    const read = () => window.hypermap.store.get('exaggeration');
    const setSlider = (v) => { r.value = String(v); r.dispatchEvent(new Event('input', { bubbles: true })); };
    setSlider(500); const center = read();
    setSlider(0); const min = read();
    setSlider(1000); const max = read();
    setSlider(750); const rightQuarter = read();
    return { min: r.min, max: r.max, center, minVal: min, maxVal: max, rightQuarter, labels: [...document.querySelectorAll('.exag-scale span')].map((s) => s.textContent) };
  });
  const exagNonLinear = await page.evaluate(() => {
    const r = document.getElementById('exag-range');
    r.value = '500'; r.dispatchEvent(new Event('input', { bubbles: true }));
    return window.hypermap.store.get('exaggeration');
  });
  check('Échelle d’exagération non linéaire avec 5× au centre', Boolean(exagScale.min === '0' && exagScale.max === '1000' && exagScale.center === 5 && exagNonLinear === 5 && exagScale.minVal === 1 && exagScale.maxVal === 80 && Math.abs(exagScale.rightQuarter - 20) < 0.2 && exagScale.labels.includes('5×')), `curseur 0/500/1000 → ${exagScale.minVal}× / ${exagScale.center}× / ${exagScale.maxVal}× ; repères ${exagScale.labels.join(', ')}`);

  // Exagération extrême : slider DOM (948/1000 ≈ 60×) → store → rendu.
  await page.evaluate(() => { const r = document.getElementById('exag-range'); r.value = '948'; r.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.waitForTimeout(2200);
  const exag = await page.evaluate(() => ({ value: window.hypermap.store.get('exaggeration'), label: document.getElementById('exag-value').textContent, glError: window.hypermap.renderer.gl.getError(), fps: parseInt(document.getElementById('stat-fps').textContent, 10), tris: document.getElementById('stat-tris').textContent }));
  check('Exagération poussée à 60× sans erreur', Math.abs(exag.value - 60) < 0.2 && exag.label.includes('60') && exag.glError === 0, `valeur ${exag.value}×, FPS ${exag.fps}, ${exag.tris}`);
  await page.evaluate(() => window.hypermap.store.set('exaggeration', 3));

  // Capture téléchargée.
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.locator('#btn-shot').click()]);
  const shotPath = path.join(os.tmpdir(), `hypermap-e2e-${Date.now()}.png`);
  await download.saveAs(shotPath);
  const shotSize = fs.statSync(shotPath).size;
  check('Export PNG par le bouton capture', shotSize > 300000 && download.suggestedFilename().startsWith('hypermap-'), `${Math.round(shotSize / 1024)} Ko`);
  fs.unlinkSync(shotPath);

  // Couches optionnelles Données Québec via le proxy local (Cadastre, LiDAR, GRHQ).
  const ovApi = await (await fetch(`${BASE}/api/overlays/sources`)).json();
  check('API des couches optionnelles (3 sources)', Array.isArray(ovApi.sources) && ovApi.sources.map((s) => s.id).join(',') === 'cadastre,grhq,lidar', ovApi.sources.map((s) => s.id).join(', '));
  const waitOverlay = async (id, timeout = 60000) => {
    await page.waitForFunction((layerId) => { const st = window.hypermap?.renderer?.overlayStatus?.()[layerId]; return Boolean(st && (st.active || st.error)); }, id, { timeout }).catch(() => {});
    return page.evaluate((layerId) => { const hm = window.hypermap; return { st: hm.renderer.overlayStatus()[layerId], state: hm.store.get(layerId), gl: hm.renderer.gl.getError(), camera: hm.renderer.camera.current.distance }; }, id);
  };
  // Cadastre : zoom maximal sur le centre-ville de Montréal
  await page.goto(`${BASE}/?lon=-73.575&lat=45.507&dist=4.4&yaw=0&pitch=62&exag=3&immediate=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.hypermap && document.getElementById('boot').classList.contains('done'), null, { timeout: 90000 });
  await page.waitForTimeout(900);
  await page.locator('[data-control="quebec-data/cadastre"] .ctrl-toggle').click();
  const cad = await waitOverlay('cadastre', 45000);
  check('Cadastre du Québec actif à zoom maximal', cad.state === true && cad.st.active && cad.gl === 0, cad.st.error ? `erreur : ${cad.st.error}` : `distance ${cad.camera.toFixed(1)} km, texture ${cad.st.rect ? 'chargée' : 'absente'}`);
  // Imagerie haute résolution + détail vectoriel z14 (même vue rapprochée)
  await page.waitForFunction(() => { const h = window.hypermap.renderer.hdStatus(); return h.active || h.error; }, null, { timeout: 60000 }).catch(() => {});
  const hd = await page.evaluate(() => { const hm = window.hypermap; return { ...hm.renderer.hdStatus(), gl: hm.renderer.gl.getError() }; });
  check('Imagerie haute résolution native active (tuiles Esri, zoom max)', hd.active && hd.sourceId === 'esri' && hd.zoom >= 15 && hd.tileCount > 0 && hd.width > 2048 && hd.gl === 0, hd.error ? `erreur : ${hd.error}` : `z${hd.zoom}, ${hd.tileCount} tuiles, mosaïque ${hd.width}×${hd.height}`);
  // Non-régression : le cadastre doit réellement se dessiner AU-DESSUS de l'imagerie HD (bug de shader corrigé).
  // Comparaison d'une grille de luminance 32×20 avec/sans le cadastre (le tracé clair modifie les cellules).
  const sampleGrid = () => page.evaluate(() => {
    const c = document.getElementById('gl'); const o = document.createElement('canvas'); o.width = 320; o.height = 200;
    const ctx = o.getContext('2d'); ctx.drawImage(c, 0, 0, 320, 200); const d = ctx.getImageData(0, 0, 320, 200).data; const grid = [];
    for (let by = 0; by < 20; by++) for (let bx = 0; bx < 32; bx++) {
      let sum = 0, n = 0;
      for (let y = by * 10; y < by * 10 + 10; y++) for (let x = bx * 10; x < bx * 10 + 10; x++) { const i = (y * 320 + x) * 4; sum += d[i] + d[i + 1] + d[i + 2]; n++; }
      grid.push(sum / (n * 3));
    }
    return grid;
  });
  const cadGridOn = await sampleGrid();
  const cadOpacitySaved = await page.evaluate(() => window.hypermap.store.get('cadastreOpacity'));
  await page.evaluate(() => { window.hypermap.store.set('cadastreOpacity', 0); });
  await page.waitForTimeout(450);
  const cadGridOff = await sampleGrid();
  await page.evaluate((v) => { window.hypermap.store.set('cadastreOpacity', v); }, cadOpacitySaved);
  await page.waitForTimeout(450);
  let cadChanged = 0, cadAbs = 0;
  for (let i = 0; i < cadGridOn.length; i++) { const diff = Math.abs(cadGridOn[i] - cadGridOff[i]); cadAbs += diff; if (diff > 2) cadChanged++; }
  const cadMeanAbs = cadAbs / cadGridOn.length;
  check('Cadastre visible au-dessus de l’imagerie HD (contrôle pixels)', cadChanged >= 100 && cadMeanAbs > 1.5, `${cadChanged}/${cadGridOn.length} cellules modifiées, écart moyen ${cadMeanAbs.toFixed(2)}`);
  // Découplage : désactiver l'imagerie HD ne touche pas au cadastre actif.
  await page.locator('[data-control="altimetry/hdImagery"] .ctrl-toggle').click();
  await page.waitForFunction(() => window.hypermap.renderer.hdStatus().active === false, null, { timeout: 6000 }).catch(() => {});
  const hdOffCheck = await page.evaluate(() => { const hm = window.hypermap; return { hd: hm.renderer.hdStatus().active, cad: hm.renderer.overlayStatus().cadastre.active, state: hm.store.get('hdImagery') }; });
  await page.locator('[data-control="altimetry/hdImagery"] .ctrl-toggle').click();
  await page.waitForFunction(() => window.hypermap.renderer.hdStatus().active === true, null, { timeout: 20000 }).catch(() => {});
  const hdBack = await page.evaluate(() => window.hypermap.renderer.hdStatus().active);
  check('Imagerie HD découplée (désactivable sans perdre le cadastre)', hdOffCheck.state === false && hdOffCheck.hd === false && hdOffCheck.cad === true && hdBack === true, `HD hors : ${hdOffCheck.hd}, cadastre actif : ${hdOffCheck.cad}, HD rétablie : ${hdBack}`);
  await page.waitForFunction(() => { const d = window.hypermap.renderer.detailStatus(); return (d.active && d.zoom === 14) || d.error; }, null, { timeout: 60000 }).catch(() => {});
  const det = await page.evaluate(() => { const hm = window.hypermap; return { ...hm.renderer.detailStatus(), gl: hm.renderer.gl.getError() }; });
  check('Rues locales, ruisseaux, plans d’eau et libellés détaillés actifs (z14)', det.active && det.zoom === 14 && det.roadLines > 500 && det.waterPolygons > 20 && det.labels > 50 && det.gl === 0 && det.maxBuildingEdgeKm > 0 && det.maxBuildingEdgeKm <= 0.6, det.error ? `erreur : ${det.error}` : `${det.roadLines} rues, ${det.waterwayLines} cours d’eau, ${det.waterPolygons} plans d’eau, ${det.labels} libellés, toiture max ${Math.round((det.maxBuildingEdgeKm || 0) * 1000)} m`);
  // Nouveaux éléments de carte : rails (régionaux + locaux), lignes électriques, sentiers et bâtiments 3D.
  const net = await page.evaluate(() => { const hm = window.hypermap; return { net: hm.renderer.networkStatus(), det: hm.renderer.detailStatus(), gl: hm.renderer.gl.getError(), state: { railways: hm.store.get('railways'), powerLines: hm.store.get('powerLines'), paths: hm.store.get('paths'), buildings3d: hm.store.get('buildings3d') } }; });
  check('Chemins de fer, lignes électriques, sentiers et bâtiments 3D', Boolean(net.net?.loaded && net.net.railLines > 1000 && net.net.powerLines > 1000 && net.net.powerMinorLines > 1000 && net.det.railLines > 0 && net.det.pathLines > 0 && net.det.buildings > 0 && net.gl === 0 && net.state.railways === true && net.state.powerLines === true && net.state.buildings3d === true), net.net?.error ? `erreur réseaux : ${net.net.error}` : `rails ${net.net?.railLines} lignes (${net.det.railLines} détaillées), transport ${net.net?.powerLines} + distribution ${net.net?.powerMinorLines}, ${net.det.pathLines} sentiers, ${net.det.buildings} bâtiments 3D`);
  // Ponts : inventaire régional + tabliers surélevés (et vérification des lifts au sol).
  const bridgeState = await page.evaluate(() => { const hm = window.hypermap; return { net: hm.renderer.networkStatus(), det: hm.renderer.detailStatus(), manifest: hm.manifest.bridges ?? null, gl: hm.renderer.gl.getError() }; });
  check('Ponts : inventaire régional et tabliers surélevés', Boolean(bridgeState.manifest && bridgeState.manifest.lines > 1000 && bridgeState.net.bridgeLines > 1000 && bridgeState.det.bridgeLines > 0 && bridgeState.gl === 0), bridgeState.manifest ? `${bridgeState.manifest.lines} ponts (${bridgeState.manifest.roadLines} routiers, ${bridgeState.manifest.railLines} ferroviaires, ${bridgeState.manifest.totalKm} km) ; ${bridgeState.det.bridgeLines} tabliers dans la vue` : 'inventaire absent');
  // Panneau « Licences, sources de données et fonctionnalités » (registre God's Eye View transcrit).
  await page.locator('#btn-licenses').click();
  await page.waitForFunction(() => { const el = document.getElementById('licenses-content'); return el && /TeleGeography/.test(el.textContent || '') && /God’s Eye View|God's Eye View/.test(el.textContent || ''); }, null, { timeout: 10000 }).catch(() => {});
  const licPanel = await page.evaluate(() => { const p = document.getElementById('licenses-panel'); const c = document.getElementById('licenses-content'); return { open: p && !p.classList.contains('hidden'), text: c?.textContent || '', rows: document.querySelectorAll('#licenses-content .license-row').length }; });
  check('Registre des licences et fonctionnalités God’s Eye View accessible', Boolean(licPanel.open && licPanel.rows >= 40 && /TeleGeography/.test(licPanel.text) && /CC BY-NC-SA 3\.0/.test(licPanel.text) && /OpenStreetMap/.test(licPanel.text) && /NASA FIRMS/.test(licPanel.text)), `${licPanel.rows} entrées (licences + fonctionnalités) dans le panneau`);
  await page.locator('#licenses-close').click();
  // Fiche de lot cadastral : clic simple sur la carte en mode cadastre.
  await page.mouse.click(820, 520);
  await page.waitForFunction(() => { const c = document.getElementById('lot-card'); return c && !c.classList.contains('hidden') && c.dataset.found && c.dataset.found !== 'pending'; }, null, { timeout: 30000 }).catch(() => {});
  const lotCard = await page.evaluate(() => { const c = document.getElementById('lot-card'); return { found: c?.dataset.found, number: document.getElementById('lot-number')?.textContent || '', text: document.getElementById('lot-content')?.textContent || '' }; });
  check('Fiche de lot cadastral au clic (numéro et aire)', lotCard.found === 'true' && /Lot\s+\d/.test(lotCard.number) && /m²/.test(lotCard.text) && /ha/.test(lotCard.text), lotCard.found === 'true' ? lotCard.text.replace(/\s+/g, ' ').trim().slice(0, 140) : `état : ${lotCard.found}`);
  await page.locator('#lot-close').click();
  // LiDAR : secteur couvert du Lac-Saint-Jean, zoom rapproché
  await page.goto(`${BASE}/?lon=-71.65&lat=48.42&dist=20&yaw=15&pitch=48&exag=8&immediate=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.hypermap && document.getElementById('boot').classList.contains('done'), null, { timeout: 90000 });
  await page.waitForTimeout(900);
  await page.locator('[data-control="quebec-data/lidar"] .ctrl-toggle').click();
  const lid = await waitOverlay('lidar', 60000);
  check('Lits d’écoulement potentiels LiDAR actifs (secteur couvert)', lid.state === true && lid.st.active && lid.gl === 0, lid.st.error ? `erreur : ${lid.st.error}` : `distance ${lid.camera.toFixed(1)} km, texture ${lid.st.rect ? 'chargée' : 'absente'}`);
  // Détail z12 + priorité des villes/villages sur les noms de rues (Québec, 16 km)
  await page.goto(`${BASE}/?lon=-71.26&lat=46.82&dist=16&yaw=0&pitch=50&exag=8&immediate=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.hypermap && document.getElementById('boot').classList.contains('done'), null, { timeout: 90000 });
  await page.waitForFunction(() => { const d = window.hypermap.renderer.detailStatus(); return (d.active && d.zoom === 12 && d.labels > 0) || d.error; }, null, { timeout: 60000 }).catch(() => {});
  await page.waitForFunction(() => { const h = window.hypermap.renderer.hdStatus(); return h.active || h.error; }, null, { timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(800);
  const labOn = await page.evaluate(() => { const hm = window.hypermap; const o = hm.renderer.builtinOverlay; return { cities: o.cityLabelsPlaced, roads: o.roadLabelsPlaced, detail: hm.renderer.detailStatus(), gl: hm.renderer.gl.getError() }; });
  await page.locator('[data-control="places/roadNames"] .ctrl-toggle').click();
  await page.waitForTimeout(450);
  const labOff = await page.evaluate(() => { const o = window.hypermap.renderer.builtinOverlay; return { cities: o.cityLabelsPlaced, roads: o.roadLabelsPlaced }; });
  await page.locator('[data-control="places/roadNames"] .ctrl-toggle').click();
  await page.waitForTimeout(450);
  check('Priorité des villes/villages sur les rues (détail z12 actif)', labOn.detail.active && labOn.detail.zoom === 12 && labOn.cities > 0 && labOn.roads > 0 && labOff.cities === labOn.cities && labOff.roads === 0 && labOn.gl === 0, `${labOn.cities} ville(s) avec rues actives : ${labOn.roads} rue(s) ; rues coupées : ${labOff.roads} rue(s), ${labOff.cities} ville(s) — détail z${labOn.detail.zoom}, ${labOn.detail.roadLines} rues, ${labOn.detail.waterwayLines} cours d’eau`);
  // GRHQ : Gaspésie, échelle régionale
  await page.goto(`${BASE}/?view=gaspesie&exag=20`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.hypermap && document.getElementById('boot').classList.contains('done'), null, { timeout: 90000 });
  await page.waitForTimeout(900);
  await page.locator('[data-control="quebec-data/grhq"] .ctrl-toggle').click();
  const gh = await waitOverlay('grhq', 60000);
  check('GRHQ — hydrographie détaillée active à l’échelle régionale', gh.state === true && gh.st.active && gh.gl === 0, gh.st.error ? `erreur : ${gh.st.error}` : `distance ${gh.camera.toFixed(0)} km, texture ${gh.st.rect ? 'chargée' : 'absente'}`);
  // Permalien : l'URL suit la vue/les couches et rouvre directement la même vue.
  await page.waitForTimeout(900);
  const permalinkInfo = await page.evaluate(() => { const hm = window.hypermap; const cam = hm.renderer.camera.getState(); return { href: location.href, cam, grhq: hm.store.get('grhq'), grhqActive: hm.renderer.overlayStatus().grhq?.active === true }; });
  const permalinkParams = new URL(permalinkInfo.href).searchParams;
  const urlLon = Number(permalinkParams.get('lon')), urlLat = Number(permalinkParams.get('lat')), urlDist = Number(permalinkParams.get('dist'));
  check('Permalien : l’URL suit la vue et les couches', Math.abs(urlLon - permalinkInfo.cam.lon) < 0.01 && Math.abs(urlLat - permalinkInfo.cam.lat) < 0.01 && Math.abs(urlDist - permalinkInfo.cam.distance) < 1.5 && permalinkParams.get('grhq') === '1' && permalinkParams.get('immediate') === '1', `lon ${permalinkParams.get('lon')}, lat ${permalinkParams.get('lat')}, dist ${permalinkParams.get('dist')}, grhq=${permalinkParams.get('grhq')}`);
  await page.goto(permalinkInfo.href, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.hypermap && document.getElementById('boot').classList.contains('done'), null, { timeout: 90000 });
  await page.waitForTimeout(900);
  await page.waitForFunction(() => { const g = window.hypermap.renderer.overlayStatus().grhq; return g.active || g.error; }, null, { timeout: 45000 }).catch(() => {});
  const restored = await page.evaluate(() => { const hm = window.hypermap; const cam = hm.renderer.camera.getState(); return { cam, grhq: hm.store.get('grhq'), grhqActive: hm.renderer.overlayStatus().grhq?.active === true, gl: hm.renderer.gl.getError() }; });
  check('Permalien : réouverture directe de la même vue et des mêmes couches', Math.abs(restored.cam.lon - permalinkInfo.cam.lon) < 0.01 && Math.abs(restored.cam.lat - permalinkInfo.cam.lat) < 0.01 && Math.abs(restored.cam.distance - permalinkInfo.cam.distance) < 1.5 && restored.grhq === true && restored.grhqActive && restored.gl === 0, `lon ${restored.cam.lon.toFixed(4)}, lat ${restored.cam.lat.toFixed(4)}, dist ${restored.cam.distance.toFixed(0)} km, grhq=${restored.grhq}`);
  await page.waitForTimeout(600);

  // Résolution adaptative en 4K.
  await page.setViewportSize({ width: 3840, height: 2160 });
  await page.waitForTimeout(3500);
  const uhd = await page.evaluate(() => { const c = document.getElementById('gl'); const ov = document.getElementById('overlay'); return { w: c.width, h: c.height, ovW: ov.width, scale: window.hypermap.renderer.renderScale, fps: parseInt(document.getElementById('stat-fps').textContent, 10), tris: document.getElementById('stat-tris').textContent.replace(/\s+/g, ' ').trim() }; });
  check('4K : résolution interne adaptative, overlays natifs', uhd.w < 3840 && uhd.w > 2200 && uhd.ovW === 3840 && uhd.scale < 0.9, `${uhd.w}×${uhd.h} (×${uhd.scale.toFixed(2)}), overlay ${uhd.ovW}px, ${uhd.fps} FPS, ${uhd.tris}`);
  check('4K : rendu fluide (headless)', uhd.fps >= 28, `${uhd.fps} FPS`);

  // Zoom extrême : au-delà de l'ancienne limite de 4 km, jusqu'à 0,12 km, avec mosaïque HD native et rendu stable.
  await page.goto(`${BASE}/?lon=-73.56777&lat=45.49193&dist=0.12&yaw=0&pitch=85&exag=1&immediate=1&imagerySource=google&contours=0&boundaries=0&basins=0&water=0&roads=0`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.hypermap && document.getElementById('boot').classList.contains('done'), null, { timeout: 90000 });
  await page.waitForFunction(() => { const h = window.hypermap.renderer.hdStatus(); return (h.active && !h.loading) || h.error; }, null, { timeout: 60000 }).catch(() => {});
  await page.waitForFunction(() => { const d = window.hypermap.renderer.detailStatus(); return d.active || d.error; }, null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(900);
  const zoomX = await page.evaluate(() => { const hm = window.hypermap; return { cam: hm.renderer.camera.getState(), hd: hm.renderer.hdStatus(), det: hm.renderer.detailStatus(), gl: hm.renderer.gl.getError(), minDist: hm.manifest.camera.minDistanceKm }; });
  check('Zoom extrême (0,12 km) : imagerie HD native z≥18 et détail z14', Boolean(zoomX.minDist <= 0.15 && zoomX.cam.distance <= 0.13 && zoomX.hd.active && zoomX.hd.zoom >= 18 && zoomX.hd.width > 1000 && zoomX.det.active && zoomX.det.zoom === 14 && zoomX.gl === 0), `distance ${zoomX.cam.distance.toFixed(2)} km (min ${zoomX.minDist} km), HD z${zoomX.hd.zoom} ${zoomX.hd.width}×${zoomX.hd.height}, détail z${zoomX.det.zoom}`);

  // Recherche intelligente : suggestions locales (accents/abréviations), sélection avec repère et caméra.
  await page.locator('#search-input').fill('st-jean');
  await page.waitForSelector('.search-result', { timeout: 10000 }).catch(() => {});
  const searchState = await page.evaluate(() => ({ rows: [...document.querySelectorAll('.search-result .sr-name')].map((e) => e.textContent || ''), visible: !document.getElementById('search-results').classList.contains('hidden') }));
  check('Recherche intelligente : suggestions locales (accents/abréviations)', searchState.visible && searchState.rows.length > 0 && searchState.rows.some((n) => /saint[- ]jean/i.test(n)), `${searchState.rows.length} suggestion(s) : ${searchState.rows.slice(0, 4).join(', ')}`);
  const chosen = await page.evaluate(() => { const ui = window.hypermap.ui; const r = ui.searchResults[0]; return r ? { name: r.name, lon: r.lon, lat: r.lat, zoomKm: r.zoomKm } : null; });
  await page.locator('.search-result').first().click();
  await page.waitForTimeout(1400);
  const searchSelected = await page.evaluate(() => { const hm = window.hypermap; const pin = hm.renderer.builtinOverlay.searchPin; const cam = hm.renderer.camera.getState(); return { pin, cam, value: document.getElementById('search-input').value, resultsHidden: document.getElementById('search-results').classList.contains('hidden') }; });
  check('Sélection d’un résultat de recherche : caméra et repère', Boolean(chosen && searchSelected.pin && Math.abs(searchSelected.pin.lon - chosen.lon) < 1e-5 && Math.abs(searchSelected.pin.lat - chosen.lat) < 1e-5 && Math.abs(searchSelected.cam.lat - chosen.lat) < 0.25 && Math.abs(searchSelected.cam.lon - chosen.lon) < 0.35 && searchSelected.resultsHidden && searchSelected.value === chosen.name), chosen ? `${chosen.name} → repère ${searchSelected.pin?.lat?.toFixed(3)}° N, ${Math.abs(searchSelected.pin?.lon || 0).toFixed(3)}° O, caméra ${searchSelected.cam.lat.toFixed(3)}, ${searchSelected.cam.lon.toFixed(3)}` : 'aucun résultat sélectionnable');

  // Occlusion terrain : à vue rasante (pitch 8°, montagne au premier plan), les libellés 2D des lieux
  // situés derrière la crête ne doivent pas être dessinés par-dessus le relief.
  await page.goto(`${BASE}/?lon=-73.1482&lat=45.52961&dist=0.1&yaw=-24.6&pitch=8&immediate=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.hypermap && document.getElementById('boot').classList.contains('done'), null, { timeout: 90000 });
  await page.waitForFunction(() => { const d = window.hypermap.renderer.detailStatus(); return d.active || d.error; }, null, { timeout: 45000 }).catch(() => {});
  await page.waitForTimeout(1200);
  const occlusion = await page.evaluate(() => { const hm = window.hypermap; const b = hm.renderer.builtinOverlay; return { cities: b.cityLabelsPlaced, water: b.waterLabelsPlaced, peaks: b.peakLabelsPlaced, gl: hm.renderer.gl.getError() }; });
  check('Occlusion terrain : libellés 2D masqués derrière la montagne', Boolean(occlusion.cities === 0 && occlusion.water === 0 && occlusion.peaks === 0 && occlusion.gl === 0), `villes=${occlusion.cities}, eau=${occlusion.water}, sommets=${occlusion.peaks}, gl=${occlusion.gl}`);

  // Végétation 3D reconstituée multi-sources : modèle chargé, calque réordonnable, contrôles densité/hauteur.
  await page.goto(`${BASE}/?lon=-73.568&lat=45.4933&dist=0.7&yaw=25&pitch=35&immediate=1&imagerySource=hypermap`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.hypermap && document.getElementById('boot').classList.contains('done'), null, { timeout: 90000 });
  await page.waitForFunction(() => window.hypermap.renderer.vegetationStatus().loaded || window.hypermap.renderer.vegetationStatus().error, null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(1000);
  const vegBefore = await page.evaluate(() => { const hm = window.hypermap; const st = hm.renderer.vegetationStatus(); return { loaded: st.loaded, count: st.count, layer: hm.store.get('layerOrder').split(',').includes('vegetation'), toggle: hm.store.get('vegetation3d'), density: hm.store.get('treeDensity'), height: hm.store.get('treeHeightScale'), gl: hm.renderer.gl.getError() }; });
  await page.locator('[data-control="networks/treeDensity"] input').evaluate((el) => { el.value = '0.5'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.waitForTimeout(450);
  const vegAfter = await page.evaluate(() => { const hm = window.hypermap; return { density: hm.store.get('treeDensity'), gl: hm.renderer.gl.getError(), fps: document.getElementById('stat-fps')?.textContent }; });
  check('Végétation 3D reconstituée multi-sources : modèle, calque et paramètres', Boolean(vegBefore.loaded && vegBefore.count > 500 && vegBefore.layer && vegBefore.toggle === true && Math.abs(vegBefore.density - 0.85) < 1e-6 && Math.abs(vegBefore.height - 1) < 1e-6 && vegBefore.gl === 0 && Math.abs(vegAfter.density - 0.5) < 1e-6 && vegAfter.gl === 0), `${vegBefore.count} arbres, densité ${vegAfter.density}, ${vegAfter.fps}`);

  // Menu de configuration des clés API (🔑) : statuts uniquement, aucun secret prérempli.
  await page.locator('#btn-keys').click();
  await page.waitForFunction(() => { const el = document.getElementById('keys-content'); return el && /REALTYAPI_KEY/.test(el.textContent || '') && /FIRMS_MAP_KEY/.test(el.textContent || ''); }, null, { timeout: 10000 }).catch(() => {});
  const keysPanel = await page.evaluate(() => { const p = document.getElementById('keys-panel'); const c = document.getElementById('keys-content'); return { open: p && !p.classList.contains('hidden'), rows: document.querySelectorAll('#keys-content .keys-row').length, inputsEmpty: [...document.querySelectorAll('#keys-content input')].every((i) => i.value === ''), text: c?.textContent || '' }; });
  check('Menu de configuration des clés API (🔑)', Boolean(keysPanel.open && keysPanel.rows === 2 && keysPanel.inputsEmpty && /\.env/.test(keysPanel.text) && /RealtyAPI/.test(keysPanel.text) && /FIRMS/.test(keysPanel.text)), `${keysPanel.rows} clé(s) configurables, champs vides, stockage .env côté serveur`);
  await page.locator('#keys-close').click();

  // Signets : ajout de la vue, édition, import Google Takeout KML, repères carte, export et nettoyage.
  const stamp = Date.now();
  const bmName = `E2E Signet ${stamp}`;
  const bmEdited = `${bmName} édité`;
  const kmlName = `E2E Café ${stamp}`;
  await page.locator('#btn-bookmarks').click();
  await page.waitForSelector('#bm-add-form', { timeout: 10000 });
  await page.fill('#bm-name', bmName);
  await page.fill('#bm-list', 'E2E');
  await page.fill('#bm-note', 'note e2e');
  await page.locator('#bm-add-form button[type="submit"]').click();
  await page.waitForFunction((n) => [...document.querySelectorAll('.bm-name')].some((el) => (el.textContent || '').includes(n)), bmName, { timeout: 10000 });
  const bmRow = page.locator('.bm-row', { hasText: bmName }).first();
  await bmRow.locator('[data-bm-action="edit"]').click();
  await page.fill('.bm-edit-form input[name="name"]', bmEdited);
  await page.locator('.bm-edit-form button[type="submit"]').click();
  await page.waitForFunction((n) => [...document.querySelectorAll('.bm-name')].some((el) => (el.textContent || '').includes(n)), bmEdited, { timeout: 10000 });
  const kmlSample = `<?xml version="1.0"?><kml><Document><Folder><name>E2E Liste</name><Placemark><name>${kmlName}</name><description>Bon café</description><Point><coordinates>-73.6,45.51,0</coordinates></Point></Placemark></Folder></Document></kml>`;
  await page.setInputFiles('#bm-import-file', { name: 'Saved Places.kml', mimeType: 'application/vnd.google-earth.kml+xml', buffer: Buffer.from(kmlSample) });
  await page.waitForFunction((n) => [...document.querySelectorAll('.bm-name')].some((el) => (el.textContent || '').includes(n)), kmlName, { timeout: 10000 });
  const bmExport = await (await fetch(`${BASE}/api/bookmarks/export?format=kml`)).text();
  const bmGeo = await (await fetch(`${BASE}/api/bookmarks/export?format=geojson`)).json();
  const bmState = await page.evaluate(() => ({ pins: window.hypermap.renderer.builtinOverlay.bookmarks.length, open: !document.getElementById('bookmarks-panel').classList.contains('hidden') }));
  const bmStore = await (await fetch(`${BASE}/api/bookmarks`)).json();
  for (const b of bmStore.bookmarks || []) if (String(b.name).startsWith('E2E ')) await fetch(`${BASE}/api/bookmarks/${encodeURIComponent(b.id)}`, { method: 'DELETE' });
  for (const list of bmStore.lists || []) if (String(list).startsWith('E2E')) await fetch(`${BASE}/api/bookmarks/lists?name=${encodeURIComponent(list)}`, { method: 'DELETE' });
  const bmAfter = await (await fetch(`${BASE}/api/bookmarks`)).json();
  const bmLeft = (bmAfter.bookmarks || []).filter((b) => String(b.name).startsWith('E2E ')).length;
  await page.locator('#bookmarks-close').click();
  check('Signets : ajout/édition de vue, import Google Takeout, repères et export KML/GeoJSON', Boolean(bmExport.includes(kmlName) && bmExport.includes('<name>E2E Liste</name>') && bmGeo.features.some((f) => f.properties.name === bmEdited) && bmState.pins >= 2 && bmState.open && bmLeft === 0), `export KML=${bmExport.includes(kmlName)}, GeoJSON=${bmGeo.features.length} entrées, repères=${bmState.pins}, nettoyage=${bmLeft === 0}`);

  // Plugin RealtyAPI : chargé, clé côté serveur uniquement, proxy protégé (requêtes hors navigateur pour ne pas polluer la console).
  const realtyDom = await page.evaluate(() => ({ group: Boolean(document.querySelector('.ctrl-group[data-plugin="realtyapi"]')), overlay: window.hypermap.renderer.overlay.ids().includes('realtyapi-overlay'), radiusControl: Boolean(document.querySelector('[data-control="realtyapi/realty-radius"]')), controls: document.querySelectorAll('.ctrl-group[data-plugin="realtyapi"] .ctrl').length }));
  const realtyStatus = await (await fetch(`${BASE}/api/realty/status`)).json();
  const realtyRes = await fetch(`${BASE}/api/realty/search?lat=45.5`);
  const realtyBody = await realtyRes.json().catch(() => ({}));
  const realtyOffRes = await fetch(`${BASE}/api/realty/search?provider=realtorca&lat=10&lon=10&radiusKm=1&offline=1`);
  const realtyOffBody = await realtyOffRes.json().catch(() => ({}));
  const realty = { configured: realtyStatus.configured, hasKeyField: 'key' in realtyStatus || JSON.stringify(realtyStatus).includes('x-realtyapi-key'), status: realtyRes.status, noKey: realtyBody.noKey === true, err: realtyBody.error || '', group: realtyDom.group, overlay: realtyDom.overlay, radiusControl: realtyDom.radiusControl, controls: realtyDom.controls, offlineOk: realtyOffRes.status === 503 || (realtyOffRes.status === 200 && realtyOffBody.cached === true), offlineLeak: JSON.stringify(realtyOffBody).includes('x-realtyapi-key') };
  check('Plugin RealtyAPI chargé, rayon auto (sans curseur), clé serveur non exposée, proxy protégé', Boolean(realty.group && realty.overlay && realty.radiusControl === false && realty.controls === 8 && typeof realty.configured === 'boolean' && !realty.hasKeyField && !realty.offlineLeak && realty.offlineOk && ((realty.configured === false && realty.status === 503 && realty.noKey) || (realty.configured === true && realty.status === 400))), `configurée=${realty.configured}, réponse=${realty.status}${realty.noKey ? ' (noKey)' : ''}${realty.err ? ` — ${realty.err}` : ''}`);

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
