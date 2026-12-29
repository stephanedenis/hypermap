// Inventaire régional des ponts extrait des tuiles OpenMapTiles z11 déjà en cache
// (data/cache/vector/z11) : lignes de transport (routes et rails) portant brunnel=bridge.
// Sert à surélever les tabliers au-dessus des cours d'eau dans NetworksLayer (rendu régional).
import fs from 'node:fs';
import path from 'node:path';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';

const ROOT = process.cwd();
const region = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/region.json'), 'utf8'));
const Z = 11;
const dir = path.join(ROOT, `data/cache/vector/z${Z}`);
const outFile = path.join(ROOT, 'data/vectors/bridges.json');
const ROAD_STYLES = { motorway: 0, trunk: 1, primary: 2, secondary: 3, tertiary: 4, minor: 5, residential: 5, unclassified: 5, living_street: 5, service: 6 };
const RAIL_STYLES = new Set(['rail', 'highspeed', 'light_rail', 'tram', 'subway', 'narrow_gauge', 'funicular', 'monorail']);

function tileToLonLat(tx, ty, z, px, py, extent) {
  const n = 2 ** z;
  const lon = ((tx + px / extent) / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (ty + py / extent)) / n))) * 180) / Math.PI;
  return [Math.round(lon * 1e6) / 1e6, Math.round(lat * 1e6) / 1e6];
}
function simplifyOpen(points, tol) {
  if (points.length <= 2) return points;
  const keep = new Uint8Array(points.length); keep[0] = 1; keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]]; const t2 = tol * tol;
  while (stack.length) {
    const [a, b] = stack.pop();
    const ax = points[a][0], ay = points[a][1], bx = points[b][0], by = points[b][1];
    const dx = bx - ax, dy = by - ay, den = dx * dx + dy * dy;
    let maxD = -1, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const px = points[i][0] - ax, py = points[i][1] - ay;
      let d;
      if (den === 0) d = px * px + py * py;
      else { const t = Math.max(0, Math.min(1, (px * dx + py * dy) / den)); const qx = px - t * dx, qy = py - t * dy; d = qx * qx + qy * qy; }
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > t2 && idx > a && idx < b) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  return points.filter((_, i) => keep[i]);
}
function lengthKm(pts) {
  let total = 0;
  for (let i = 2; i < pts.length; i += 2) {
    const lat = ((pts[i - 1] + pts[i + 1]) / 2) * Math.PI / 180;
    total += Math.hypot((pts[i] - pts[i - 2]) * 111.32 * Math.cos(lat), (pts[i + 1] - pts[i - 1]) * 110.57);
  }
  return total;
}

if (!fs.existsSync(dir)) { console.error(`Dossier tuiles z${Z} absent : lancer d'abord fetch-vectors.mjs`); process.exit(1); }
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.pbf')).sort();
const bridges = [];
const stats = { lines: 0, roadLines: 0, railLines: 0, points: 0, classes: {}, totalKm: 0 };
const bbox = region.bbox;
for (const file of files) {
  const m = /^(\d+)_(\d+)\.pbf$/.exec(file); if (!m) continue;
  const tx = Number(m[1]), ty = Number(m[2]);
  let tile; try { tile = new VectorTile(new PbfReader(fs.readFileSync(path.join(dir, file)))); } catch { continue; }
  const tr = tile.layers.transportation; if (!tr) continue;
  for (let i = 0; i < tr.length; i++) {
    const f = tr.feature(i); if (f.type !== 2) continue;
    const p = f.properties;
    if (p.brunnel !== 'bridge') continue;
    if (p.class === 'ferry' || /construction/.test(String(p.class || ''))) continue;
    let net = null, style = null;
    if (ROAD_STYLES[p.class] != null) { net = 'road'; style = p.class === 'residential' || p.class === 'unclassified' || p.class === 'living_street' ? 'minor' : p.class === 'service' ? 'service' : p.class; }
    else if (p.class === 'rail' || (p.class === 'transit' && RAIL_STYLES.has(p.subclass))) { net = 'rail'; style = RAIL_STYLES.has(p.subclass) ? p.subclass : 'rail'; }
    else continue;
    for (const line of f.loadGeometry()) {
      if (line.length < 2) continue;
      let pts = line.map((pt) => tileToLonLat(tx, ty, Z, pt.x, pt.y, tr.extent));
      if (!pts.some(([lon, lat]) => lon >= bbox.west - 0.1 && lon <= bbox.east + 0.1 && lat >= bbox.south - 0.1 && lat <= bbox.north + 0.1)) continue;
      pts = simplifyOpen(pts, 0.00025);
      if (pts.length < 2) continue;
      const flat = pts.flat();
      const km = lengthKm(flat);
      bridges.push({ net, style, km: Math.round(km * 1000) / 1000, pts: flat });
      stats.lines++; stats.points += pts.length; stats.totalKm += km;
      if (net === 'road') stats.roadLines++; else stats.railLines++;
      stats.classes[`${net}:${style}`] = (stats.classes[`${net}:${style}`] || 0) + 1;
    }
  }
}
stats.totalKm = Math.round(stats.totalKm * 10) / 10;
const payload = { type: 'bridges', attribution: '© OpenStreetMap contributors / OpenMapTiles / OpenFreeMap (ODbL 1.0)', zoom: Z, stats, bridges };
fs.writeFileSync(outFile, JSON.stringify(payload));
console.log(`Ponts : ${stats.lines} tabliers (${stats.roadLines} routiers, ${stats.railLines} ferroviaires), ${stats.points} points, ${stats.totalKm} km, ${(fs.statSync(outFile).size / 1048576).toFixed(2)} Mo → data/vectors/bridges.json`, stats.classes);
