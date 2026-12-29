// Extrait les lignes ferroviaires des tuiles vectorielles OpenMapTiles z11 déjà en cache
// (data/cache/vector/z11) vers un pack régional léger data/vectors/railways.json.
import fs from 'node:fs';
import path from 'node:path';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';

const ROOT = process.cwd();
const region = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/region.json'), 'utf8'));
const Z = 11;
const dir = path.join(ROOT, `data/cache/vector/z${Z}`);
const outFile = path.join(ROOT, 'data/vectors/railways.json');

function tileToLonLat(tx, ty, z, px, py, extent) {
  const n = 2 ** z;
  const lon = ((tx + px / extent) / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (ty + py / extent)) / n))) * 180) / Math.PI;
  return [Math.round(lon * 1e6) / 1e6, Math.round(lat * 1e6) / 1e6];
}
function simplifyOpen(points, tol) {
  if (points.length <= 2) return points;
  const keep = new Uint8Array(points.length); keep[0] = 1; keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  const t2 = tol * tol;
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

if (!fs.existsSync(dir)) { console.error(`Dossier tuiles z${Z} absent : lancer d'abord fetch-vectors.mjs`); process.exit(1); }
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.pbf')).sort();
const lines = [];
const classes = {};
let points = 0;
const bbox = region.bbox;
for (const file of files) {
  const m = /^(\d+)_(\d+)\.pbf$/.exec(file); if (!m) continue;
  const tx = Number(m[1]), ty = Number(m[2]);
  let tile; try { tile = new VectorTile(new PbfReader(fs.readFileSync(path.join(dir, file)))); } catch { continue; }
  const tr = tile.layers.transportation; if (!tr) continue;
  for (let i = 0; i < tr.length; i++) {
    const f = tr.feature(i); if (f.type !== 2) continue;
    const p = f.properties;
    if (p.brunnel === 'tunnel') continue;
    const isRail = p.class === 'rail' || (p.class === 'transit' && ['rail', 'subway', 'light_rail'].includes(p.subclass));
    if (!isRail) continue;
    const cls = p.class === 'rail' ? (p.subclass || 'rail') : (p.subclass || 'transit');
    for (const line of f.loadGeometry()) {
      if (line.length < 2) continue;
      let pts = line.map((pt) => tileToLonLat(tx, ty, Z, pt.x, pt.y, tr.extent));
      // filtre grossier sur l'emprise régionale
      if (!pts.some(([lon, lat]) => lon >= bbox.west - 0.1 && lon <= bbox.east + 0.1 && lat >= bbox.south - 0.1 && lat <= bbox.north + 0.1)) continue;
      pts = simplifyOpen(pts, 0.0004);
      if (pts.length < 2) continue;
      lines.push({ cls: ['rail', 'highspeed', 'rail'].includes(cls) ? 'rail' : cls, pts: pts.flat() });
      classes[cls] = (classes[cls] || 0) + 1;
      points += pts.length;
    }
  }
}
const payload = { type: 'railways', attribution: '© OpenStreetMap contributors / OpenMapTiles / OpenFreeMap (ODbL 1.0)', zoom: Z, stats: { lines: lines.length, points, classes }, lines };
fs.writeFileSync(outFile, JSON.stringify(payload));
console.log(`Ferroviaire : ${lines.length} lignes, ${points} points, ${(fs.statSync(outFile).size / 1048576).toFixed(2)} Mo → data/vectors/railways.json`, classes);
