#!/usr/bin/env node
// Vérifie l'intégrité des données locales et les hypothèses clés (altitudes, tailles, packs).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readHmpk } from './lib/hmpk.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/manifest.json'), 'utf8'));
const errors = [];
const ok = (cond, msg) => { if (!cond) errors.push(msg); };

function fileFor(url) { return path.join(ROOT, 'data', url.replace(/^\/data\//, '')); }
ok(manifest.version === 1, 'version de manifeste');
ok(manifest.dem.width === 8192 && manifest.dem.height === 4096, 'dimensions MNT inattendues');
ok(manifest.dem.heightBytes === manifest.dem.width * manifest.dem.height * 2, 'height.f16 doit être en float16 (W*H*2 octets)');
ok(manifest.dem.normalBytes === manifest.dem.width * manifest.dem.height * 2, 'normal.bin doit être en RG8 (W*H*2 octets)');
ok(manifest.dem.maxMeters > 1800 && manifest.dem.maxMeters < 2500, `altitude max plausible (${manifest.dem.maxMeters})`);

const raw = fs.readFileSync(fileFor(manifest.dem.heightUrl));
const heights = new Float16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2);
ok(heights.length === manifest.dem.width * manifest.dem.height, 'nombre de hauteurs');
function sample(lon, lat) {
  const b = manifest.region.bbox, W = manifest.dem.width, H = manifest.dem.height;
  const i = Math.min(W - 1, Math.max(0, Math.floor(((lon - b.west) / (b.east - b.west)) * W)));
  const j = Math.min(H - 1, Math.max(0, Math.floor(((lat - b.south) / (b.north - b.south)) * H)));
  let best = -Infinity;
  for (let dj = -6; dj <= 6; dj++) for (let di = -6; di <= 6; di++) {
    const jj = Math.min(H - 1, Math.max(0, j + dj)), ii = Math.min(W - 1, Math.max(0, i + di));
    const v = heights[jj * W + ii]; if (v > best) best = v;
  }
  return best;
}
const checks = [
  ['Mont Jacques-Cartier', -66.0, 48.99, 1050, 1350],
  ['Mont Tremblant', -74.56, 46.249, 800, 1000],
  ['Mont Washington', -71.303, 44.27, 1750, 2000],
  ['Québec', -71.21, 46.81, 0, 200],
];
for (const [name, lon, lat, lo, hi] of checks) {
  const v = sample(lon, lat);
  ok(v >= lo && v <= hi, `${name}: altitude ${v.toFixed(0)} m hors de [${lo}, ${hi}]`);
  console.log(`  altitude ${name}: ${v.toFixed(0)} m`);
}

ok(manifest.vectors.zooms.length >= 6, 'packs vectoriels manquants');
for (const z of manifest.vectors.zooms) {
  const file = fileFor(z.url);
  ok(fs.existsSync(file), `absent: ${z.url}`);
  if (!fs.existsSync(file)) continue;
  const pack = readHmpk(fs.readFileSync(file));
  ok(pack.meta.zoom === z.zoom, `zoom incohérent dans ${z.url}`);
  ok(pack.meta.lines.ranges.length > 4, `packs de lignes incomplets dans ${z.url}`);
  ok(pack.sections.lineVertices.length === pack.meta.lines.vertexCount * 5, `sommets de lignes incohérents dans ${z.url}`);
  if (z.zoom >= 10) ok(Array.isArray(pack.meta.roadLabels) && pack.meta.roadLabels.length > 0, `noms de routes absents dans ${z.url}`);
}

for (const key of ['railways', 'powerLines', 'bridges']) {
  if (!manifest[key]) continue;
  const f = fileFor(manifest[key].url);
  ok(fs.existsSync(f) && fs.statSync(f).size > 10000, `${key}: fichier absent ou trop petit`);
  ok((manifest[key].lines || 0) > 100, `${key}: nombre de lignes inattendu (${manifest[key].lines})`);
}

if (manifest.water) {
  const f = fileFor(manifest.water.maskUrl);
  ok(fs.existsSync(f) && fs.statSync(f).size > 10000, 'masque d\'eau absent ou vide');
  ok(manifest.water.width === 8192 && manifest.water.height === 4096, 'dimensions du masque d\'eau inattendues');
}

if (manifest.streets) {
  const f = fileFor(manifest.streets.url);
  ok(fs.existsSync(f), 'fichier de noms de rues absent');
  if (fs.existsSync(f)) {
    const streets = JSON.parse(fs.readFileSync(f, 'utf8'));
    ok(Array.isArray(streets.labels) && streets.labels.length > 1000, 'trop peu de noms de rues');
    ok(streets.labels.every((l) => typeof l.name === 'string' && typeof l.lon === 'number' && typeof l.lat === 'number' && typeof l.cls === 'string'), 'libellé de rue mal formé');
    const bad = streets.labels.filter((l) => l.lon < manifest.region.bbox.west || l.lon > manifest.region.bbox.east || l.lat < manifest.region.bbox.south || l.lat > manifest.region.bbox.north);
    ok(bad.length === 0, `${bad.length} noms de rues hors emprise`);
    console.log(`  rues: ${streets.labels.length} libellés (${Object.entries(streets.counts).map(([k, v]) => `${k} ${v}`).join(', ')})`);
  }
}

if (manifest.toponyms) {
  const f = fileFor(manifest.toponyms.url);
  ok(fs.existsSync(f), 'fichier de toponymie absent');
  if (fs.existsSync(f)) {
    const topo = JSON.parse(fs.readFileSync(f, 'utf8'));
    ok(Array.isArray(topo.places) && topo.places.length > 5000, 'trop peu de villes/villages');
    ok(Array.isArray(topo.peaks) && topo.peaks.length > 2000, 'trop peu de montagnes/collines');
    ok(Array.isArray(topo.water) && topo.water.length > 5000, 'trop peu de noms de lacs/rivières');
    ok(topo.counts && topo.counts.hills > 0 && topo.counts.lakes > 0 && topo.counts.rivers > 0, 'décompte toponymique incomplet');
    const inBbox = (o) => o.lon >= manifest.region.bbox.west && o.lon <= manifest.region.bbox.east && o.lat >= manifest.region.bbox.south && o.lat <= manifest.region.bbox.north;
    ok(topo.places.every((p) => typeof p.name === 'string' && inBbox(p) && typeof p.cls === 'string'), 'lieu mal formé ou hors emprise');
    ok(topo.peaks.every((p) => typeof p.name === 'string' && inBbox(p) && typeof p.cls === 'string' && typeof p.ele === 'number'), 'montagne/colline mal formée');
    ok(topo.water.every((w) => typeof w.name === 'string' && inBbox(w) && typeof w.kind === 'string'), 'libellé d’eau mal formé');
    console.log(`  toponymie: ${topo.counts.places} lieux (${Object.entries(topo.counts.placeClasses || {}).map(([k, v]) => `${k} ${v}`).join(', ')}), ${topo.counts.peaks} montagnes/collines (${topo.counts.peakSummits} sommets, ${topo.counts.hills} collines), ${topo.counts.lakes} lacs, ${topo.counts.rivers} rivières (${topo.counts.water} libellés d’eau)`);
  }
}

if (manifest.imagery) {
  const sources = manifest.imagery.sources || [];
  ok(sources.length >= 3, 'il faut au moins 3 sources d’imagerie');
  ok(sources.some((s) => s.id === manifest.imagery.defaultSource), 'source d’imagerie par défaut absente');
  for (const src of sources) {
    const f = fileFor(src.url);
    ok(fs.existsSync(f) && fs.statSync(f).size > 500000, `imagerie absente ou trop petite : ${src.id}`);
    ok(src.attribution && src.name && src.width === manifest.imagery.width && src.height === manifest.imagery.height, `métadonnées d’imagerie incomplètes : ${src.id}`);
  }
  console.log(`  imageries: ${sources.map((s) => `${s.id} (${(s.bytes / 1048576).toFixed(1)} Mo)`).join(', ')} ; défaut ${manifest.imagery.defaultSource}`);
}
if (manifest.basins) {
  const f = fileFor(manifest.basins.url);
  ok(fs.existsSync(f), 'pack de bassins absent');
  if (fs.existsSync(f)) {
    const pack = readHmpk(fs.readFileSync(f));
    ok(pack.meta.basinCount >= 100, 'nombre de bassins inattendu');
    ok(pack.meta.outline.vertexCount > 100000, 'contours de bassins insuffisants');
    ok(pack.meta.labelCount >= 10, 'libellés de bassins insuffisants');
    ok(fs.existsSync(fileFor('/data/basins/basin-colors.png')), 'texture de couleurs des bassins absente');
  }
}

const total = [manifest.dem.heightUrl, manifest.dem.normalUrl, ...(manifest.imagery?.sources || []).map((s) => s.url), manifest.water?.maskUrl, manifest.streets?.url, manifest.toponyms?.url, ...manifest.vectors.zooms.map((z) => z.url), manifest.basins?.url, manifest.basins?.textureUrl]
  .filter(Boolean).reduce((sum, url) => sum + (fs.existsSync(fileFor(url)) ? fs.statSync(fileFor(url)).size : 0), 0);
console.log(`  données: ${(total / 1048576).toFixed(1)} Mo, ${manifest.vectors.zooms.length} zooms vectoriels, ${manifest.basins?.basinCount ?? 0} bassins`);
if (errors.length) {
  console.error('ÉCHEC de la vérification des données :');
  for (const e of errors) console.error(' -', e);
  process.exit(1);
}
console.log('Vérification des données : OK');
