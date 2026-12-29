#!/usr/bin/env node
// Toponymie complète depuis OpenStreetMap (Overpass API) : tous les noms de villes/villages,
// montagnes/collines (avec altitude MNT en complément), lacs/réservoirs/étangs et rivières.
// Les réponses Overpass sont mises en cache dans data/cache/toponyms/ ; sortie compacte :
// data/labels/toponyms.json (listes déjà triées par priorité d'affichage).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { enrichWaterAltitudes } from './lib/lake-altitudes.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const region = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/region.json'), 'utf8'));
const CACHE = path.join(ROOT, 'data/cache/toponyms');
const OUT_DIR = path.join(ROOT, 'data/labels');
const OUT_FILE = path.join(OUT_DIR, 'toponyms.json');
const UA = 'hypermap-data-builder/0.1 (relief map; contact: +https://github.com/stephanedenis/hypermap)';
const { west: WEST, south: SOUTH, east: EAST, north: NORTH } = region.bbox;
const BBOX = `${SOUTH},${WEST},${NORTH},${EAST}`;
const K_LON = 111.32 * Math.cos((region.anchor.lat * Math.PI) / 180);
const K_LAT = 110.57;
const K_LON_MID = 111.32 * Math.cos((((SOUTH + NORTH) / 2) * Math.PI) / 180);

const QUERIES = {
  places: `[out:json][timeout:180];
(node["place"~"^(city|town|village|hamlet|isolated_dwelling|locality)$"]["name"](${BBOX});
 way["place"~"^(city|town|village|hamlet|isolated_dwelling|locality)$"]["name"](${BBOX});
 relation["place"~"^(city|town|village|hamlet|isolated_dwelling|locality)$"]["name"](${BBOX}););
out tags center;`,
  peaks: `[out:json][timeout:180];
(node["natural"~"^(peak|hill|volcano|ridge)$"]["name"](${BBOX});
 way["natural"~"^(peak|hill|volcano|ridge)$"]["name"](${BBOX});
 relation["natural"~"^(peak|hill|volcano|ridge)$"]["name"](${BBOX}););
out tags center;`,
  lakes: `[out:json][timeout:240];
(way["natural"="water"]["name"](${BBOX});
 relation["natural"="water"]["name"](${BBOX}););
out tags center bb;`,
  rivers: `[out:json][timeout:240];
(way["waterway"="river"]["name"](${BBOX});
 relation["waterway"="river"]["name"](${BBOX});
 way["water"="river"]["name"](${BBOX});
 relation["water"="river"]["name"](${BBOX}););
out tags center bb;`,
};
const ENDPOINTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function overpass(name, query) {
  fs.mkdirSync(CACHE, { recursive: true });
  const file = path.join(CACHE, `${name}.json`);
  if (fs.existsSync(file) && fs.statSync(file).size > 100) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(parsed.elements) && parsed.elements.length > 0) return parsed.elements;
    } catch { /* refetch */ }
  }
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt++) {
    const endpoint = ENDPOINTS[attempt % ENDPOINTS.length];
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ data: query }).toString(),
        signal: AbortSignal.timeout(300000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed.elements)) throw new Error('réponse Overpass inattendue');
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, text);
      fs.renameSync(tmp, file);
      return parsed.elements;
    } catch (err) {
      lastErr = err;
      console.warn(`  [${name}] tentative ${attempt + 1} (${endpoint.split('/')[2]}) : ${err.message}`);
      await sleep(800 * (attempt + 1));
    }
  }
  throw new Error(`Overpass ${name} : ${lastErr?.message || lastErr}`);
}

// --- MNT pour compléter l'altitude des montagnes/collines sans balise ele ---
let DEM = null;
try {
  const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/dem/meta.json'), 'utf8'));
  const raw = fs.readFileSync(path.join(ROOT, 'data/dem/height.f16'));
  DEM = { meta, values: new Float16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2) };
} catch { DEM = null; }
function demNear(lon, lat) {
  if (!DEM) return null;
  const { width: W, height: H, bbox: b } = DEM.meta;
  const i = Math.round(((lon - b.west) / (b.east - b.west)) * W);
  const j = Math.round(((lat - b.south) / (b.north - b.south)) * H);
  let best = -Infinity;
  for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
    const jj = Math.min(H - 1, Math.max(0, j + dj)), ii = Math.min(W - 1, Math.max(0, i + di));
    const v = DEM.values[jj * W + ii];
    if (Number.isFinite(v) && v > best) best = v;
  }
  return Number.isFinite(best) ? best : null;
}
function correctedElevation(ele, lon, lat) {
  const dem = demNear(lon, lat);
  if (!Number.isFinite(ele) || ele <= 0) return dem != null ? Math.round(dem) : 0;
  if (dem == null || ele <= dem + 300) return Math.round(ele);
  const feet = ele * 0.3048;
  if (feet >= dem - 300 && feet <= dem + 300) return Math.round(feet);
  return Math.round(Math.max(ele > dem + 600 ? dem : ele, Math.min(ele, dem + 300)));
}

function localizedName(tags) {
  if (!tags) return '';
  const raw = tags['name:fr'] || tags.name || tags.name_en || tags.name_int || '';
  return typeof raw === 'string' ? raw.trim().slice(0, 100) : '';
}
function r5(v) { return Math.round(v * 1e5) / 1e5; }
function r2(v) { return Math.round(v * 100) / 100; }
function inRegion(lon, lat) {
  return Number.isFinite(lon) && Number.isFinite(lat) && lon >= WEST && lon <= EAST && lat >= SOUTH && lat <= NORTH;
}
function elementCenter(el) {
  if (el.type === 'node') return { lon: el.lon, lat: el.lat };
  if (el.center) return { lon: el.center.lon, lat: el.center.lat };
  if (el.bounds) return { lon: (el.bounds.minlon + el.bounds.maxlon) / 2, lat: (el.bounds.minlat + el.bounds.maxlat) / 2 };
  return null;
}
function gridKey(name, lon, lat, cell) {
  return `${name.toLowerCase()}|${Math.round(lon / cell)}|${Math.round(lat / cell)}`;
}

async function main() {
  const t0 = Date.now();
  console.log('━━ Toponymie complète (Overpass / OpenStreetMap) ━━');
  const [placeEls, peakEls, lakeEls, riverEls] = await Promise.all([
    overpass('places', QUERIES.places),
    overpass('peaks', QUERIES.peaks),
    overpass('lakes', QUERIES.lakes),
    overpass('rivers', QUERIES.rivers),
  ]);
  console.log(`  éléments bruts : ${placeEls.length} lieux, ${peakEls.length} sommets/collines, ${lakeEls.length} plans d'eau, ${riverEls.length} tronçons de rivière`);

  // ---- Lieux (villes, villages, hameaux, lieux-dits) ----
  const PLACE_ORDER = { city: 0, town: 1, village: 2, hamlet: 3, locality: 4, isolated_dwelling: 5 };
  const placeMap = new Map();
  for (const el of placeEls) {
    const tags = el.tags; if (!tags) continue;
    const cls = tags.place; if (!(cls in PLACE_ORDER)) continue;
    const name = localizedName(tags); if (!name) continue;
    const c = elementCenter(el); if (!c || !inRegion(c.lon, c.lat)) continue;
    const pop = Number(String(tags.population ?? '').replace(/[^0-9]/g, ''));
    const item = {
      name, lon: r5(c.lon), lat: r5(c.lat), cls, rank: PLACE_ORDER[cls],
      u: 0, v: 0, capital: tags.capital && tags.capital !== 'no' ? 1 : 0,
      population: Number.isFinite(pop) && pop > 0 ? Math.round(pop) : 0,
    };
    const key = gridKey(name, c.lon, c.lat, 0.03);
    const prev = placeMap.get(key);
    if (!prev || item.rank < prev.rank || (item.rank === prev.rank && item.population > prev.population)) placeMap.set(key, item);
  }
  const placeList = [...placeMap.values()].sort((a, b) => a.rank - b.rank || b.population - a.population || a.name.localeCompare(b.name, 'fr'));
  const placeCounts = {};
  for (const p of placeList) placeCounts[p.cls] = (placeCounts[p.cls] || 0) + 1;

  // ---- Montagnes et collines ----
  const PEAK_GRID = 0.02;
  const peakMap = new Map();
  for (const el of peakEls) {
    const tags = el.tags; if (!tags) continue;
    const nat = tags.natural;
    const cls = nat === 'peak' || nat === 'volcano' ? 'peak' : 'hill';
    const name = localizedName(tags); if (!name) continue;
    const c = elementCenter(el); if (!c || !inRegion(c.lon, c.lat)) continue;
    const eleRaw = Number(String(tags.ele ?? '').replace(',', '.'));
    const item = { name, lon: r5(c.lon), lat: r5(c.lat), ele: Number.isFinite(eleRaw) && eleRaw > 0 && eleRaw < 9000 ? correctedElevation(eleRaw, c.lon, c.lat) : correctedElevation(0, c.lon, c.lat), cls, u: 0, v: 0, rank: 0 };
    const key = gridKey(name, c.lon, c.lat, PEAK_GRID);
    const prev = peakMap.get(key);
    if (!prev || item.ele > prev.ele || (item.ele === prev.ele && item.cls === 'peak' && prev.cls !== 'peak')) peakMap.set(key, item);
  }
  const peakList = [...peakMap.values()].sort((a, b) => b.ele - a.ele || (a.cls === 'peak' ? -1 : 1) - (b.cls === 'peak' ? -1 : 1) || a.name.localeCompare(b.name, 'fr'));
  const peakCount = peakList.filter((p) => p.cls === 'peak').length;
  const hillCount = peakList.length - peakCount;

  // ---- Lacs, réservoirs, étangs ----
  const lakeMap = new Map();
  for (const el of lakeEls) {
    const tags = el.tags; if (!tags) continue;
    const water = (tags.water || (tags.landuse === 'reservoir' ? 'reservoir' : 'lake')).toLowerCase();
    if (['river', 'canal', 'stream', 'ditch', 'drain'].includes(water)) continue;
    const name = localizedName(tags); if (!name) continue;
    const c = elementCenter(el); if (!c || !inRegion(c.lon, c.lat)) continue;
    let size = 0.02;
    if (el.bounds) {
      const wKm = (el.bounds.maxlon - el.bounds.minlon) * K_LON_MID;
      const hKm = (el.bounds.maxlat - el.bounds.minlat) * K_LAT;
      size = Math.max(0.001, wKm * hKm);
    }
    const cls = water === 'reservoir' ? 'reservoir' : water === 'pond' ? 'pond' : 'lake';
    const item = { name, lon: r5(c.lon), lat: r5(c.lat), kind: 'lake', cls, size: r2(size), score: r2(Math.sqrt(size) * 4) };
    const key = gridKey(name, c.lon, c.lat, 0.015);
    const prev = lakeMap.get(key);
    if (!prev || item.size > prev.size) lakeMap.set(key, item);
  }
  const lakeList = [...lakeMap.values()];

  // ---- Rivières : points d'ancrage répartis le long des tronçons ----
  const riverGroups = new Map();
  for (const el of riverEls) {
    const tags = el.tags; if (!tags) continue;
    const name = localizedName(tags); if (!name) continue;
    const c = elementCenter(el); if (!c || !inRegion(c.lon, c.lat)) continue;
    let group = riverGroups.get(name);
    if (!group) { group = { name, points: [], minLon: Infinity, maxLon: -Infinity, minLat: Infinity, maxLat: -Infinity, rawCount: 0 }; riverGroups.set(name, group); }
    group.points.push([c.lon, c.lat]);
    group.rawCount++;
    if (el.bounds) {
      group.minLon = Math.min(group.minLon, el.bounds.minlon); group.maxLon = Math.max(group.maxLon, el.bounds.maxlon);
      group.minLat = Math.min(group.minLat, el.bounds.minlat); group.maxLat = Math.max(group.maxLat, el.bounds.maxlat);
    } else {
      group.minLon = Math.min(group.minLon, c.lon); group.maxLon = Math.max(group.maxLon, c.lon);
      group.minLat = Math.min(group.minLat, c.lat); group.maxLat = Math.max(group.maxLat, c.lat);
    }
  }
  const riverLabels = [];
  let riverAnchorCount = 0;
  for (const group of riverGroups.values()) {
    const span = Math.hypot((group.maxLon - group.minLon) * K_LON_MID, (group.maxLat - group.minLat) * K_LAT);
    // Un ancrage par cellule de ~8 km, plafonné à 24 par rivière, pour placer le nom près de la section visible.
    const anchors = new Map();
    for (const [lon, lat] of group.points) {
      const key = gridKey('', lon, lat, 0.08);
      if (!anchors.has(key)) anchors.set(key, [lon, lat]);
    }
    const chosen = [...anchors.values()].slice(0, 24);
    for (const [lon, lat] of chosen) {
      riverLabels.push({ name: group.name, lon: r5(lon), lat: r5(lat), kind: 'river', cls: 'river', span: r2(span), score: r2(span) });
      riverAnchorCount++;
    }
  }
  const riverUnique = riverGroups.size;

  // ---- Fusion eau : lacs + rivières, triés par importance/dimension ----
  const waterList = [...lakeList, ...riverLabels]
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'fr'))
    .map((w) => ({ name: w.name, lon: w.lon, lat: w.lat, kind: w.kind, cls: w.cls, score: w.score, size: w.size ?? 0, span: w.span ?? 0 }));

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const altStats = enrichWaterAltitudes({ water: waterList }, region);
  console.log(`  altitudes des lacs : ${altStats.enriched}/${altStats.totalLakes} (OSM ele ${altStats.fromOsm}, MNT ${altStats.fromDem})`);
  const payload = {
    source: '© OpenStreetMap contributors (Overpass API, ODbL) — noms des lieux, montagnes/collines, lacs et rivières',
    generatedAt: new Date().toISOString(),
    bbox: { west: WEST, south: SOUTH, east: EAST, north: NORTH },
    counts: {
      places: placeList.length, placeClasses: placeCounts,
      peaks: peakList.length, peakSummits: peakCount, hills: hillCount,
      lakes: lakeList.length, rivers: riverUnique, riverAnchors: riverAnchorCount, water: waterList.length,
    },
    places: placeList,
    peaks: peakList,
    water: waterList,
  };
  fs.writeFileSync(OUT_FILE, JSON.stringify(payload));
  const size = fs.statSync(OUT_FILE).size;
  console.log(`  lieux : ${placeList.length} (${Object.entries(placeCounts).map(([k, v]) => `${k} ${v}`).join(', ')})`);
  console.log(`  montagnes/collines : ${peakList.length} (${peakCount} sommets, ${hillCount} collines)`);
  console.log(`  eau : ${lakeList.length} lacs/plans d'eau, ${riverUnique} rivières (${riverAnchorCount} ancrages) → ${waterList.length} libellés`);
  console.log(`  → ${path.relative(ROOT, OUT_FILE)} (${(size / 1048576).toFixed(2)} Mo) en ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}

main().catch((err) => { console.error(err); process.exit(1); });
