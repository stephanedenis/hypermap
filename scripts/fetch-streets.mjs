#!/usr/bin/env node
// Extrait les noms de rues en zone habitée depuis les tuiles OpenFreeMap z12.
// Seules les tuiles z12 dont le parent z11 contient une localité (city/town/village/hamlet) sont téléchargées,
// ce qui couvre les rues des villes et villages sans télécharger tout le territoire au niveau z12.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const region = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/region.json'), 'utf8'));
const CACHE11 = path.join(ROOT, 'data/cache/vector/z11');
const CACHE12 = path.join(ROOT, 'data/cache/vector/z12');
const OUT_DIR = path.join(ROOT, 'data/labels');
const UA = 'hypermap-data-builder/0.1 (relief map; contact: +https://github.com/stephanedenis/hypermap)';
const { west: WEST, south: SOUTH, east: EAST, north: NORTH } = region.bbox;
const K_LON = 111.32 * Math.cos((region.anchor.lat * Math.PI) / 180);
const K_LAT = 110.57;
const WIDTH_KM = (EAST - WEST) * K_LON;
const HEIGHT_KM = (NORTH - SOUTH) * K_LAT;
const SOURCE_ZOOM = region.vectors.streetLabelSourceZoom ?? 12;
const CLASSES = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']);
const CLASS_ORDER = { motorway: 0, trunk: 1, primary: 2, secondary: 3, tertiary: 4 };
const NAME_CLASSES = new Set(['city', 'town', 'village', 'hamlet']);
const LABEL_ZOOM = 11; // zoom du pack vectoriel auquel ces libellés s'appliquent

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function tileToWorld(tx, ty, z, px, py, extent) {
  const n = 2 ** z;
  const lon = ((tx + px / extent) / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (ty + py / extent)) / n))) * 180) / Math.PI;
  return [(lon - WEST) * K_LON, (lat - SOUTH) * K_LAT];
}
function lineMidpoint(line) {
  let total = 0; const segs = [];
  for (let i = 0; i + 1 < line.length; i++) { const len = Math.hypot(line[i + 1].x - line[i].x, line[i + 1].y - line[i].y); segs.push(len); total += len; }
  if (!segs.length || total <= 0) return line[0] ?? null;
  let remaining = total / 2;
  for (let i = 0; i < segs.length; i++) {
    if (remaining <= segs[i] || i === segs.length - 1) {
      const t = segs[i] > 0 ? Math.min(1, remaining / segs[i]) : 0; const a = line[i], b = line[i + 1];
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    remaining -= segs[i];
  }
  return line[0];
}
async function resolveTemplate() {
  const cached = path.join(ROOT, 'data/cache/vector/source.json');
  if (fs.existsSync(cached)) { const info = JSON.parse(fs.readFileSync(cached, 'utf8')); if (info.template) return info; }
  const res = await fetch('https://tiles.openfreemap.org/planet', { headers: { 'user-agent': UA } });
  if (!res.ok) throw new Error(`TileJSON OpenFreeMap: HTTP ${res.status}`);
  const json = await res.json();
  const info = { template: json.tiles[0], fetchedAt: new Date().toISOString(), attribution: '© OpenStreetMap contributors / OpenMapTiles / OpenFreeMap' };
  fs.mkdirSync(path.dirname(cached), { recursive: true });
  fs.writeFileSync(cached, JSON.stringify(info, null, 2));
  return info;
}
async function fetchTile(url, file) {
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return 'cached';
  let last;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': UA } });
      if (res.status === 200) {
        const buf = Buffer.from(await res.arrayBuffer());
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, buf); fs.renameSync(tmp, file);
        return 'downloaded';
      }
      if (res.status === 404) return 'missing';
      last = `HTTP ${res.status}`;
    } catch (err) { last = err.message; }
    await sleep(250 * (attempt + 1) * (attempt + 1));
  }
  throw new Error(`Tuile ${url}: ${last}`);
}
async function pool(items, concurrency, worker) {
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (index < items.length) { const i = index++; await worker(items[i], i); }
  }));
}

async function main() {
  if (!fs.existsSync(CACHE11)) throw new Error('Tuiles z11 absentes : lancez d\'abord « node scripts/fetch-vectors.mjs ».');
  // 1. Tuiles z12 candidates : enfants des tuiles z11 contenant une localité nommée.
  const candidates = new Set();
  for (const f of fs.readdirSync(CACHE11).filter((n) => n.endsWith('.pbf'))) {
    let tile; try { tile = new VectorTile(new PbfReader(fs.readFileSync(path.join(CACHE11, f)))); } catch { continue; }
    const place = tile.layers.place; if (!place) continue;
    let has = false;
    for (let i = 0; i < place.length && !has; i++) if (NAME_CLASSES.has(place.feature(i).properties.class)) has = true;
    if (!has) continue;
    const [px, py] = f.replace('.pbf', '').split('_').map(Number);
    for (let dx = 0; dx < 2; dx++) for (let dy = 0; dy < 2; dy++) candidates.add(`${px * 2 + dx}_${py * 2 + dy}`);
  }
  const jobs = [...candidates].map((key) => { const [x, y] = key.split('_').map(Number); return { x, y, key }; }).sort((a, b) => a.y - b.y || a.x - b.x);
  console.log(`[rues] ${jobs.length} tuiles z${SOURCE_ZOOM} candidates (parents z11 avec localités)`);
  const sourceInfo = await resolveTemplate();
  const t0 = Date.now();
  let downloaded = 0, cached = 0, missing = 0, done = 0;
  await pool(jobs, 32, async ({ x, y, key }) => {
    const url = sourceInfo.template.replace('{z}', SOURCE_ZOOM).replace('{x}', x).replace('{y}', y);
    const status = await fetchTile(url, path.join(CACHE12, `${key}.pbf`));
    if (status === 'downloaded') downloaded++; else if (status === 'cached') cached++; else missing++;
    done++;
    if (done % 2000 === 0) console.log(`[rues] ${done}/${jobs.length} tuiles (${downloaded} téléchargées, ${cached} en cache, ${(Date.now() - t0) / 1000}s)`);
  });
  console.log(`[rues] tuiles z${SOURCE_ZOOM}: ${downloaded} téléchargées, ${cached} en cache, ${missing} absentes, ${((Date.now() - t0) / 1000).toFixed(0)}s`);

  // 2. Extraction des noms de rues (carrossables principales, hors jonctions/tunnels).
  const labels = new Map();
  const counts = {}; let namedFeatures = 0;
  for (const { key } of jobs) {
    const file = path.join(CACHE12, `${key}.pbf`); if (!fs.existsSync(file)) continue;
    let tile; try { tile = new VectorTile(new PbfReader(fs.readFileSync(file))); } catch { continue; }
    const layer = tile.layers.transportation_name; if (!layer) continue;
    const [tx, ty] = key.split('_').map(Number);
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i); const p = f.properties;
      if (p.subclass === 'junction' || p.brunnel === 'tunnel' || !CLASSES.has(p.class)) continue;
      const name = p['name:fr'] || p.name || p.name_en || p.name_int;
      if (!name || typeof name !== 'string') continue;
      const clean = name.trim(); if (clean.length < 2 || clean.length > 70) continue;
      let pt = null;
      if (f.type === 1) pt = f.loadGeometry()[0]?.[0] ?? null;
      else if (f.type === 2) { let longest = null; for (const line of f.loadGeometry()) if (!longest || line.length > longest.length) longest = line; pt = longest ? lineMidpoint(longest) : null; }
      if (!pt) continue;
      const [x, y] = tileToWorld(tx, ty, SOURCE_ZOOM, pt.x, pt.y, layer.extent);
      if (x < 0 || y < 0 || x > WIDTH_KM || y > HEIGHT_KM) continue;
      const lon = WEST + x / K_LON, lat = SOUTH + y / K_LAT;
      const mapKey = `${clean}|${x.toFixed(2)}|${y.toFixed(2)}`;
      namedFeatures++;
      if (labels.has(mapKey)) continue;
      labels.set(mapKey, { name: clean, lon: +lon.toFixed(5), lat: +lat.toFixed(5), cls: p.class });
      counts[p.class] = (counts[p.class] || 0) + 1;
    }
  }
  const list = [...labels.values()].sort((a, b) => CLASS_ORDER[a.cls] - CLASS_ORDER[b.cls] || a.name.localeCompare(b.name, 'fr'));
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const outFile = path.join(OUT_DIR, 'streets.json');
  const out = { kind: 'street-labels', sourceZoom: SOURCE_ZOOM, labelZoom: LABEL_ZOOM, attribution: '© OpenStreetMap contributors / OpenMapTiles / OpenFreeMap', classes: [...CLASSES], counts, labels: list };
  fs.writeFileSync(outFile, JSON.stringify(out));
  console.log(`[rues] ${list.length} libellés uniques (${namedFeatures} features nommées)`, counts, `${(fs.statSync(outFile).size / 1048576).toFixed(2)} Mo -> ${outFile}`);
}
main().catch((err) => { console.error(err); process.exit(1); });
