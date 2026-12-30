// Proxy local pour les couches optionnelles Données Québec (Cadastre, GRHQ, lits d'écoulement LiDAR).
// Le navigateur demande /api/overlay/<id>?bbox=ouest,sud,est,nord ; le serveur construit la requête WMS/ArcGIS,
// met la réponse en cache disque dans data/cache/overlays et renvoie l'image PNG.
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { cacheDir, cacheStats } from './cache-store.mjs';
import { getFusionTile, fusionRepoInfo } from './fusion-tiles.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const execFileAsync = promisify(execFile);
const UA = 'Mozilla/5.0 (X11; Linux x86_64) hypermap/0.1 (relief map; local app)';
const GRHQ_LAYERS = '1,2,3,4,5,6,7,9,10,11,12,13,14,17,18,19,20,21,22,23';

export const OVERLAY_SOURCES = {
  cadastre: {
    id: 'cadastre', name: 'Cadastre du Québec (lots)', kind: 'arcgis-export',
    endpoint: 'https://geo.environnement.gouv.qc.ca/donnees/rest/services/Reference/Cadastre_allege/MapServer/export',
    layers: 'show:0', maxDim: 2048, maxDistanceKm: 7.5, defaultOpacity: 0.7, order: 1,
    attribution: '© Gouvernement du Québec — Cadastre du Québec (lots rénovés)',
    note: 'Limites des lots rénovés. Nécessite le zoom maximal (≤ 7,5 km).',
  },
  grhq: {
    id: 'grhq', name: 'GRHQ — hydrographie détaillée', kind: 'wms',
    endpoint: 'https://servicescarto.mrnf.gouv.qc.ca/pes/services/Territoire/GRHQ_WMS/MapServer/WMSServer',
    layers: GRHQ_LAYERS, version: '1.1.1', maxDim: 2048, maxDistanceKm: 450, defaultOpacity: 0.82, order: 2,
    attribution: '© Gouvernement du Québec — Géobase du réseau hydrographique du Québec (GRHQ)',
    note: 'Surfaces, cours d’eau permanents/intermittents, rives et sens d’écoulement (WMS détaillé).',
  },
  lidar: {
    id: 'lidar', name: 'Lits d’écoulement potentiels LiDAR', kind: 'wms',
    endpoint: 'https://geoegl.msp.gouv.qc.ca/ws/mffpecofor.fcgi',
    layers: 'hydrolidar_lits', version: '1.1.1', maxDim: 2048, maxDistanceKm: 32, defaultOpacity: 0.9, order: 3,
    attribution: '© Gouvernement du Québec — MRNF, lits d’écoulement potentiels issus du LiDAR',
    note: 'Réseau fin des lits d’écoulement potentiels dérivés du LiDAR ; couverture partielle (secteurs acquis) ; zoom rapproché (≤ 32 km).',
  },
};

// Imagerie haute résolution à la demande (overlay drapé quand la caméra est proche).
export const HD_IMAGERY_SOURCES = {
  esri: { id: 'esri', kind: 'arcgis-export', endpoint: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export', maxDim: 2048 },
  's2cloudless-2025': { id: 's2cloudless-2025', kind: 'eox-wms', endpoint: 'https://tiles.maps.eox.at/wms', layers: 's2cloudless-2025', maxDim: 2048 },
  's2cloudless-2020': { id: 's2cloudless-2020', kind: 'eox-wms', endpoint: 'https://tiles.maps.eox.at/wms', layers: 's2cloudless-2020', maxDim: 2048 },
};
export const HD_IMAGERY_MAX_DISTANCE_KM = 140;

// Tuiles natives Web Mercator pour l'imagerie à résolution maximale (maxZoom = zoom natif de la source).
export const HD_TILE_SOURCES = {
  google: {
    maxZoom: 20, ext: 'jpg',
    url: (z, x, y) => `https://mt1.google.com/vt/lyrs=s&x=${x}&y=${y}&z=${z}`,
  },
  esri: {
    maxZoom: 19, ext: 'jpg',
    url: (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`,
  },
  's2cloudless-2025': {
    maxZoom: 14, ext: 'jpg',
    url: (z, x, y) => `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2025_3857/default/g/${z}/${y}/${x}.jpg`,
  },
  's2cloudless-2020': {
    maxZoom: 14, ext: 'jpg',
    url: (z, x, y) => `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/${z}/${y}/${x}.jpg`,
  },
  // Source fusion : tuiles orthomosaïques publiées localement dans cache/hd-tiles/fusion/z…,
  // avec repli sur Esri (cache/réseau) partout ailleurs. Aucun appel amont spécifique.
  fusion: {
    maxZoom: 19, ext: 'jpg', local: true, localSeason: 'real',
    url: () => null,
  },
  'fusion-summer': { maxZoom: 19, ext: 'jpg', local: true, localSeason: 'summer', url: () => null },
  'fusion-autumn': { maxZoom: 19, ext: 'jpg', local: true, localSeason: 'autumn', url: () => null },
  'fusion-winter': { maxZoom: 19, ext: 'jpg', local: true, localSeason: 'winter', url: () => null },
  'fusion-spring': { maxZoom: 19, ext: 'jpg', local: true, localSeason: 'spring', url: () => null },
  // Source maître HyperMap : meilleure tuile disponible par tuile/zoom (dépôt privé, cache Google local,
  // Esri, repli Esri z19 agrandi par quadrant à z20), rehaussée dans le shader du terrain.
  hypermap: { maxZoom: 20, ext: 'jpg', local: true, localSeason: 'master', url: () => null },
  // Variantes saisonnières simulées par IA locale (cache/ai/seasonal/<saison>/tiles/z16-z17), repli HyperMap réel.
  'hypermap-autumn': { maxZoom: 17, ext: 'jpg', local: true, localSeason: 'ai-autumn', url: () => null },
  'hypermap-winter': { maxZoom: 17, ext: 'jpg', local: true, localSeason: 'ai-winter', url: () => null },
  'hypermap-spring': { maxZoom: 17, ext: 'jpg', local: true, localSeason: 'ai-spring', url: () => null },
};

export function hdImageryPublic() {
  return {
    sources: Object.keys(HD_TILE_SOURCES),
    maxDistanceKm: HD_IMAGERY_MAX_DISTANCE_KM,
    tileSources: Object.fromEntries(Object.entries(HD_TILE_SOURCES).map(([id, t]) => [id, { maxZoom: t.maxZoom, tileSize: 256 }])),
  };
}

export function buildHdTileUrl(sourceId, z, x, y) {
  const source = HD_TILE_SOURCES[sourceId];
  if (!source || !Number.isInteger(z) || !Number.isInteger(x) || !Number.isInteger(y)) return null;
  if (z < 0 || z > source.maxZoom) return null;
  const n = 2 ** z;
  if (x < 0 || y < 0 || x >= n || y >= n) return null;
  return source.url(z, x, y);
}

function pythonBin() {
  const venv = path.join(ROOT, '.venv/bin/python');
  return fs.existsSync(venv) ? venv : 'python3';
}

// Source HyperMap Master : composition par tuile de la meilleure source disponible.
//  1) dépôt privé hypermap-tiles (saison real, quadtree dynamique) si z ≤ zoom stocké ;
//  2) cache local Google (jamais de nouvel appel Google ici : respect de l'opt-in/local-only) ;
//  3) Esri z≤19 (cache/réseau) ;
//  4) z20 : quadrant agrandi d'une tuile Esri z19 (cache local) pour rester à z20 partout.
async function getMasterHdTile(root, z, x, y) {
  const n = 2 ** z;
  if (x < 0 || y < 0 || x >= n || y >= n) return null;
  if (z <= 19) {
    const repo = await getFusionTile(root, 'real', z, x, y);
    if (repo) return { ...repo, master: true, origin: 'repo' };
  }
  const googleLocal = path.join(cacheDir(root, 'hd-tiles', 'google', String(z)), `${x}_${y}.jpg`);
  if (fs.existsSync(googleLocal) && fs.statSync(googleLocal).size > 0) {
    return { buffer: fs.readFileSync(googleLocal), mime: 'image/jpeg', cached: true, master: true, origin: 'google-local' };
  }
  if (z <= 19) {
    const esriTile = await getHdTile(root, 'esri', z, x, y);
    return esriTile ? { ...esriTile, master: true, origin: 'esri' } : null;
  }
  // z == 20 : cache dédié, sinon quadrant agrandi du parent Esri z19.
  const masterDir = cacheDir(root, 'hd-tiles', 'hypermap', String(z));
  const masterFile = path.join(masterDir, `${x}_${y}.jpg`);
  if (fs.existsSync(masterFile) && fs.statSync(masterFile).size > 0) {
    return { buffer: fs.readFileSync(masterFile), mime: 'image/jpeg', cached: true, master: true, origin: 'esri-upscaled' };
  }
  const parent = await getHdTile(root, 'esri', 19, x >> 1, y >> 1);
  if (!parent?.buffer) return null;
  fs.mkdirSync(masterDir, { recursive: true });
  const tmpParent = path.join(masterDir, `.parent_${x}_${y}.jpg`);
  const tmpOut = path.join(masterDir, `.out_${x}_${y}.jpg`);
  try {
    fs.writeFileSync(tmpParent, parent.buffer);
    await execFileAsync(pythonBin(), [path.join(ROOT, 'scripts/lib/upscale_tile_quadrant.py'), tmpParent, tmpOut, String(x & 1), String(y & 1)], { timeout: 30000 });
    const buf = fs.readFileSync(tmpOut);
    fs.writeFileSync(masterFile, buf);
    return { buffer: buf, mime: 'image/jpeg', cached: false, master: true, origin: 'esri-upscaled' };
  } finally {
    for (const f of [tmpParent, tmpOut]) { try { fs.unlinkSync(f); } catch { /* ignore */ } }
  }
}


// Provenance de la source HyperMap Master : comptage des tuiles servies par origine (dépôt privé, Google local,
// Esri, repli z20 agrandi), écrit dans cache/hd-tiles/hypermap/provenance.json (débounce 400 ms).
const masterProv = new Map();
function loadMasterProv(root) {
  let st = masterProv.get(root);
  if (st) return st;
  st = { version: 1, updatedAt: null, totals: { repo: 0, 'google-local': 0, esri: 0, 'esri-upscaled': 0 }, recent: [], dirty: false, timer: null };
  try {
    const file = path.join(cacheDir(root, 'hd-tiles', 'hypermap'), 'provenance.json');
    if (fs.existsSync(file)) {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const k of Object.keys(st.totals)) st.totals[k] = Number(d.totals?.[k] ?? 0);
      st.recent = Array.isArray(d.recent) ? d.recent.slice(0, 50) : [];
      st.updatedAt = d.updatedAt ?? null;
    }
  } catch { /* provenance illisible : repart de zéro */ }
  masterProv.set(root, st);
  return st;
}
function recordMasterOrigin(root, origin, z, x, y) {
  if (!origin) return;
  const st = loadMasterProv(root);
  st.totals[origin] = (st.totals[origin] ?? 0) + 1;
  st.recent.unshift({ z, x, y, origin, at: new Date().toISOString() });
  if (st.recent.length > 50) st.recent.length = 50;
  st.updatedAt = new Date().toISOString();
  st.dirty = true;
  if (!st.timer) {
    st.timer = setTimeout(() => { st.timer = null; flushMasterProv(root); }, 400);
    st.timer.unref?.();
  }
}
function flushMasterProv(root) {
  const st = loadMasterProv(root);
  if (!st.dirty) return;
  try {
    const dir = cacheDir(root, 'hd-tiles', 'hypermap');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'provenance.json'), JSON.stringify({ version: 1, updatedAt: st.updatedAt, totals: st.totals, recent: st.recent }, null, 2));
    st.dirty = false;
  } catch { /* écriture best-effort */ }
}
export function masterProvenance(root) {
  flushMasterProv(root);
  const st = loadMasterProv(root);
  return {
    source: 'hypermap',
    maxZoom: HD_TILE_SOURCES.hypermap.maxZoom,
    policy: ['dépôt privé hypermap-tiles (saison real, quadtree dynamique)', 'cache local Google (jamais de nouvel appel Google)', 'Esri (cache/réseau, z≤19)', 'repli z20 : quadrant Esri z19 agrandi (cache local)'],
    provenance: { updatedAt: st.updatedAt, totals: { ...st.totals }, recent: st.recent.slice(0, 20) },
    cache: 'cache/hd-tiles/hypermap/',
  };
}


// Tuiles saisonnières IA simulées : lues dans cache/ai/seasonal/<saison>/tiles/<z>/<x>_<y>.jpg (z16–z17).
// Hors zone/zoom, repli sur la source HyperMap Master réelle (jamais de mélange silencieux : la doc l'indique).
async function getAiSeasonHdTile(root, season, z, x, y) {
  if (!['autumn', 'winter', 'spring'].includes(season) || z > 17) return null;
  const file = path.join(cacheDir(root, 'ai', 'seasonal', season, 'tiles', String(z)), `${x}_${y}.jpg`);
  if (fs.existsSync(file) && fs.statSync(file).size > 0) {
    return { buffer: fs.readFileSync(file), mime: 'image/jpeg', cached: true, aiSeason: season, simulated: true, origin: `ai-${season}` };
  }
  return null;
}

async function getHdTile(root, sourceId, z, x, y) {
  const source = HD_TILE_SOURCES[sourceId];
  if (!source) return null;
  if (source.local) {
    const n = 2 ** z;
    if (x < 0 || y < 0 || x >= n || y >= n) return null;
    if (sourceId === 'hypermap') return getMasterHdTile(root, z, x, y);
    if (sourceId.startsWith('hypermap-')) {
      const season = sourceId.slice('hypermap-'.length);
      const ai = await getAiSeasonHdTile(root, season, z, x, y);
      if (ai) return ai;
      const real = await getMasterHdTile(root, z, x, y);
      return real ? { ...real, simulatedFallback: true } : null;
    }
    // 1) Dépôt privé distinct de tuiles fines multi-saisons (quadtree reconstruit dynamiquement).
    const season = source.localSeason || 'real';
    const repo = await getFusionTile(root, season, z, x, y);
    if (repo) return repo;
    // 2) Anciennes tuiles fusionnées publiées localement (cache/hd-tiles/fusion/z…) pour la saison réelle.
    if (season === 'real') {
      const localFile = path.join(cacheDir(root, 'hd-tiles', 'fusion', String(z)), `${x}_${y}.${source.ext}`);
      if (fs.existsSync(localFile) && fs.statSync(localFile).size > 0) return { buffer: fs.readFileSync(localFile), mime: 'image/jpeg', cached: true, fused: true };
    }
    // 3) Repli Esri (source non opt-in) partout ailleurs.
    return getHdTile(root, 'esri', z, x, y);
  }
  const url = buildHdTileUrl(sourceId, z, x, y);
  if (!url) return null;
  const dir = cacheDir(root, 'hd-tiles', sourceId, String(z));
  const file = path.join(dir, `${x}_${y}.${source.ext}`);
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return { buffer: fs.readFileSync(file), mime: 'image/jpeg', cached: true };
  const key = `tile:${sourceId}:${z}:${x}:${y}`;
  if (inFlight.has(key)) return inFlight.get(key).then((r) => ({ ...r, cached: false }));
  const task = (async () => {
    const buffer = await fetchUpstream(url);
    const info = sniffImageType(buffer);
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, `${x}_${y}.${info.ext}`);
    const tmp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, buffer);
    fs.renameSync(tmp, target);
    return { buffer, mime: info.mime, cached: false };
  })().finally(() => inFlight.delete(key));
  inFlight.set(key, task);
  return task;
}

/** URL amont d'une image haute résolution (Esri ArcGIS export ou WMS EOX Sentinel-2 cloudless), en EPSG:4326. */
export function buildHdImageryUrl(sourceId, bbox, width, height) {
  const source = HD_IMAGERY_SOURCES[sourceId];
  if (!source) return null;
  const bboxText = `${bbox.west.toFixed(6)},${bbox.south.toFixed(6)},${bbox.east.toFixed(6)},${bbox.north.toFixed(6)}`;
  if (source.kind === 'arcgis-export') {
    const params = new URLSearchParams({ bbox: bboxText, bboxSR: '4326', imageSR: '4326', size: `${width},${height}`, format: 'jpg', f: 'image', dpi: '96' });
    return `${source.endpoint}?${params.toString()}`;
  }
  const params = new URLSearchParams({
    service: 'WMS', version: '1.1.1', request: 'GetMap', layers: source.layers, styles: '', srs: 'EPSG:4326',
    bbox: bboxText, width: String(width), height: String(height), format: 'image/jpeg',
  });
  return `${source.endpoint}?${params.toString()}`;
}

export function overlaySourcesPublic() {
  return Object.values(OVERLAY_SOURCES)
    .sort((a, b) => a.order - b.order)
    .map((s) => ({ id: s.id, name: s.name, attribution: s.attribution, note: s.note, defaultOpacity: s.defaultOpacity, maxDistanceKm: s.maxDistanceKm, order: s.order }));
}

/** Valide et normalise une bbox « ouest,sud,est,nord » en degrés. */
export function parseBBox(raw) {
  if (typeof raw !== 'string') return null;
  const parts = raw.split(',').map(Number);
  if (parts.length !== 4 || parts.some((v) => !Number.isFinite(v))) return null;
  const [west, south, east, north] = parts;
  if (west < -180 || east > 180 || south < -90 || north > 90) return null;
  if (!(west < east && south < north)) return null;
  const spanX = east - west, spanY = north - south;
  if (spanX > 40 || spanY > 25 || spanX < 1e-5 || spanY < 1e-5) return null;
  return { west, south, east, north };
}

/** Dimensions d'image proportionnelles à l'emprise en km, plus grand côté = maxDim. */
export function imageSizeFor(bbox, maxDim = 2048) {
  // Les services ArcGIS `export` ajustent l'emprise pour conserver le rapport d'aspect de l'image
  // (adjustAspectRatio) ; en EPSG:4326 l'image doit donc avoir le rapport d'aspect en DEGRÉS de la bbox,
  // sinon son emprise réelle diffère de la bbox demandée et la couche est décalée/étirée dans le shader.
  const wDeg = Math.max(1e-7, bbox.east - bbox.west), hDeg = Math.max(1e-7, bbox.north - bbox.south);
  let w, h;
  if (wDeg >= hDeg) { w = maxDim; h = Math.round((maxDim * hDeg) / wDeg); }
  else { h = maxDim; w = Math.round((maxDim * wDeg) / hDeg); }
  return { width: Math.max(64, Math.min(maxDim, w)), height: Math.max(64, Math.min(maxDim, h)) };
}

/** Construit l'URL amont (WMS 1.1.1 EPSG:4326 ou ArcGIS REST export). Exportée pour les tests. */
export function buildUpstreamUrl(source, bbox, width, height) {
  const bboxText = `${bbox.west.toFixed(6)},${bbox.south.toFixed(6)},${bbox.east.toFixed(6)},${bbox.north.toFixed(6)}`;
  if (source.kind === 'arcgis-export') {
    const params = new URLSearchParams({
      bbox: bboxText, bboxSR: '4326', imageSR: '4326', size: `${width},${height}`,
      format: 'png32', transparent: 'true', layers: source.layers, f: 'image', dpi: '96',
    });
    return `${source.endpoint}?${params.toString()}`;
  }
  if (source.kind === 'wms') {
    const params = new URLSearchParams({
      service: 'WMS', version: source.version || '1.1.1', request: 'GetMap', layers: source.layers, styles: '',
      srs: 'EPSG:4326', bbox: bboxText, width: String(width), height: String(height), format: 'image/png', transparent: 'true',
    });
    return `${source.endpoint}?${params.toString()}`;
  }
  throw new Error(`Type de source d'overlay inconnu : ${source.kind}`);
}

function sniffImageType(buffer) {
  if (buffer.length > 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return { ext: 'png', mime: 'image/png' };
  if (buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8) return { ext: 'jpg', mime: 'image/jpeg' };
  return null;
}

async function fetchUpstream(url) {
  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'image/png,image/jpeg,*/*' }, signal: AbortSignal.timeout(90000) });
      const type = res.headers.get('content-type') || '';
      const buffer = Buffer.from(await res.arrayBuffer());
      if (!res.ok) throw new Error(`amont HTTP ${res.status}`);
      if (!/^image\//i.test(type)) throw new Error(`réponse non image (${type || 'inconnu'}) : ${buffer.subarray(0, 120).toString('utf8').replace(/\s+/g, ' ')}`);
      if (!sniffImageType(buffer)) throw new Error('image amont illisible');
      return buffer;
    } catch (err) {
      lastError = err;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw lastError;
}

const inFlight = new Map();

async function getCachedImage(root, cacheName, url) {
  const key = crypto.createHash('sha1').update(url).digest('hex');
  const dir = cacheDir(root, 'overlays', cacheName);
  for (const [ext, mime] of [['png', 'image/png'], ['jpg', 'image/jpeg']]) {
    const cached = path.join(dir, `${key}.${ext}`);
    if (fs.existsSync(cached)) return { buffer: fs.readFileSync(cached), mime, cached: true };
  }
  if (inFlight.has(key)) return inFlight.get(key).then((r) => ({ ...r, cached: false }));
  const task = (async () => {
    const buffer = await fetchUpstream(url);
    const info = sniffImageType(buffer);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${key}.${info.ext}`);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, buffer);
    fs.renameSync(tmp, file);
    return { buffer, mime: info.mime, cached: false };
  })().finally(() => inFlight.delete(key));
  inFlight.set(key, task);
  return task;
}

async function getOverlayImage(root, source, bbox) {
  const { width, height } = imageSizeFor(bbox, source.maxDim ?? 2048);
  const url = buildUpstreamUrl(source, bbox, width, height);
  const result = await getCachedImage(root, source.id, url);
  return { ...result, width, height };
}

async function getHdImagery(root, sourceId, bbox) {
  const source = HD_IMAGERY_SOURCES[sourceId];
  if (!source) return null;
  const { width, height } = imageSizeFor(bbox, source.maxDim ?? 2048);
  const url = buildHdImageryUrl(sourceId, bbox, width, height);
  const result = await getCachedImage(root, `hd-${sourceId}`, url);
  return { ...result, width, height };
}

/**
 * Gère /api/overlays/sources et /api/overlay/<id>. Retourne true si la requête a été traitée.
 * Utilisé par server/index.mjs (production) et le middleware Vite (développement).
 */
export async function handleOverlayApi(req, res, urlObj, root) {
  const pathname = urlObj.pathname;
  const json = (status, body) => {
    if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  if (pathname === '/api/overlays/sources') {
    json(200, { sources: overlaySourcesPublic(), hdImagery: hdImageryPublic() });
    return true;
  }
  if (pathname === '/api/cache/stats') {
    json(200, { ...cacheStats(root), online: true });
    return true;
  }
  if (pathname === '/api/cadastre/lot') {
    if (req.method !== 'GET' && req.method !== 'HEAD') { json(405, { error: 'méthode non autorisée' }); return true; }
    const lon = Number(urlObj.searchParams.get('lon')), lat = Number(urlObj.searchParams.get('lat'));
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || lon < -180 || lon > 180 || lat < -90 || lat > 90) { json(400, { error: 'coordonnées invalides (lon, lat)' }); return true; }
    const cacheKey = crypto.createHash('sha1').update(`lot:${lon.toFixed(5)},${lat.toFixed(5)}`).digest('hex');
    const lotDir = cacheDir(root, 'lots');
    const lotFile = path.join(lotDir, `${cacheKey}.json`);
    if (fs.existsSync(lotFile)) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, max-age=3600', 'X-HyperMap-Cache': 'hit' });
      res.end(fs.readFileSync(lotFile));
      return true;
    }
    const base = 'https://geo.environnement.gouv.qc.ca/donnees/rest/services/Reference/Cadastre_allege/MapServer/0/query';
    const params = new URLSearchParams({
      geometry: `${lon},${lat}`, geometryType: 'esriGeometryPoint', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
      outFields: 'NO_LOT,OBJECTID', returnGeometry: 'true', outSR: '4326', f: 'json', resultRecordCount: '3',
    });
    try {
      const upstream = await fetch(`${base}?${params.toString()}`, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
      if (!upstream.ok) throw new Error(`amont HTTP ${upstream.status}`);
      const data = await upstream.json();
      const feature = Array.isArray(data.features) && data.features.length ? data.features[0] : null;
      let lot = null;
      if (feature) {
        const attrs = feature.attributes || {};
        const rings = feature.geometry?.rings || [];
        const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 110570;
        let signed = 0;
        for (const ring of rings) {
          let a = 0;
          for (let i = 0; i < ring.length; i++) {
            const p = ring[i], q = ring[(i + 1) % ring.length];
            const px = (p[0] - lon) * kx, py = (p[1] - lat) * ky;
            const qx = (q[0] - lon) * kx, qy = (q[1] - lat) * ky;
            a += px * qy - qx * py;
          }
          signed += a / 2;
        }
        const areaM2 = rings.length ? Math.abs(signed) : null;
        lot = {
          noLot: attrs.NO_LOT != null ? String(attrs.NO_LOT) : null,
          objectId: attrs.OBJECTID ?? null,
          areaM2, areaHa: areaM2 != null ? areaM2 / 10000 : null,
          lon: Math.round(lon * 1e6) / 1e6, lat: Math.round(lat * 1e6) / 1e6,
          source: '© Gouvernement du Québec — Cadastre du Québec (lots rénovés)',
        };
      }
      const payload = Buffer.from(JSON.stringify({ found: Boolean(lot), lot }));
      fs.writeFileSync(lotFile, payload);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': payload.length, 'Cache-Control': 'private, max-age=3600', 'X-HyperMap-Cache': 'miss' });
      res.end(req.method === 'HEAD' ? undefined : payload);
    } catch (err) {
      console.warn(`[cadastre-lot] ${err.message}`);
      json(502, { error: `fiche de lot indisponible : ${err.message}` });
    }
    return true;
  }
  if (pathname === '/api/hypermap/master/info') {
    json(200, masterProvenance(root));
    return true;
  }
  if (pathname === '/api/fusion-tiles/info') {
    json(200, fusionRepoInfo());
    return true;
  }
  if (pathname.startsWith('/api/imagery-tile/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { json(405, { error: 'méthode non autorisée' }); return true; }
    const rest = pathname.slice('/api/imagery-tile/'.length).replace(/\.jpg$/i, '');
    const parts = rest.split('/').map((v) => decodeURIComponent(v));
    if (parts.length !== 4) { json(400, { error: 'attendu : /api/imagery-tile/<source>/<z>/<x>/<y>' }); return true; }
    const [sourceId, zRaw, xRaw, yRaw] = parts;
    const source = HD_TILE_SOURCES[sourceId];
    if (!source) { json(404, { error: `source de tuiles HD inconnue : ${sourceId}` }); return true; }
    const z = Number(zRaw), x = Number(xRaw), y = Number(yRaw);
    const n = 2 ** z;
    const inRange = Number.isInteger(z) && Number.isInteger(x) && Number.isInteger(y) && z >= 0 && z <= source.maxZoom && x >= 0 && y >= 0 && x < n && y < n;
    if (!inRange || (!source.local && !buildHdTileUrl(sourceId, z, x, y))) { json(400, { error: 'coordonnées de tuile invalides ou zoom hors limite' }); return true; }
    try {
      const result = await getHdTile(root, sourceId, z, x, y);
      if (sourceId === 'hypermap' && result) recordMasterOrigin(root, result.origin || 'esri', z, x, y);
      res.writeHead(200, {
        'Content-Type': result.mime, 'Content-Length': result.buffer.length, 'Cache-Control': 'private, max-age=86400',
        'X-HyperMap-Tile': `${sourceId}/${z}/${x}/${y}`, 'X-HyperMap-Cache': result.cached ? 'hit' : 'miss',
      });
      res.end(req.method === 'HEAD' ? undefined : result.buffer);
    } catch (err) {
      console.warn(`[imagery-tile:${sourceId}/${z}/${x}/${y}] ${err.message}`);
      json(502, { error: `tuile HD indisponible : ${err.message}` });
    }
    return true;
  }
  if (pathname.startsWith('/api/imagery-hd/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { json(405, { error: 'méthode non autorisée' }); return true; }
    const sourceId = decodeURIComponent(pathname.slice('/api/imagery-hd/'.length)).replace(/\/+$/, '');
    if (!HD_IMAGERY_SOURCES[sourceId]) { json(404, { error: `source d’imagerie HD inconnue : ${sourceId}` }); return true; }
    const bbox = parseBBox(urlObj.searchParams.get('bbox'));
    if (!bbox) { json(400, { error: 'bbox invalide (attendu : ouest,sud,est,nord en degrés)' }); return true; }
    try {
      const result = await getHdImagery(root, sourceId, bbox);
      res.writeHead(200, {
        'Content-Type': result.mime, 'Content-Length': result.buffer.length, 'Cache-Control': 'private, max-age=3600',
        'X-HyperMap-Hd': sourceId, 'X-HyperMap-Cache': result.cached ? 'hit' : 'miss',
      });
      res.end(req.method === 'HEAD' ? undefined : result.buffer);
    } catch (err) {
      console.warn(`[imagery-hd:${sourceId}] ${err.message}`);
      json(502, { error: `imagerie HD ${sourceId} indisponible : ${err.message}` });
    }
    return true;
  }
  if (!pathname.startsWith('/api/overlay/')) return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') { json(405, { error: 'méthode non autorisée' }); return true; }
  const id = decodeURIComponent(pathname.slice('/api/overlay/'.length)).replace(/\/+$/, '');
  const source = OVERLAY_SOURCES[id];
  if (!source) { json(404, { error: `couche inconnue : ${id}` }); return true; }
  const bbox = parseBBox(urlObj.searchParams.get('bbox'));
  if (!bbox) { json(400, { error: 'bbox invalide (attendu : ouest,sud,est,nord en degrés)' }); return true; }
  try {
    const result = await getOverlayImage(root, source, bbox);
    res.writeHead(200, {
      'Content-Type': result.mime, 'Content-Length': result.buffer.length, 'Cache-Control': 'private, max-age=3600',
      'X-HyperMap-Overlay': id, 'X-HyperMap-Cache': result.cached ? 'hit' : 'miss',
    });
    res.end(req.method === 'HEAD' ? undefined : result.buffer);
  } catch (err) {
    console.warn(`[overlay:${id}] ${err.message}`);
    json(502, { error: `source ${id} indisponible : ${err.message}` });
  }
  return true;
}
