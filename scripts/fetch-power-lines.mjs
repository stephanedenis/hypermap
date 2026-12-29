// Récupère les lignes électriques OSM (power=line/minor_line) de l'emprise via Overpass (cache brut
// data/cache/power/overpass.json) et produit un pack régional simplifié data/vectors/power-lines.json.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = process.cwd();
const region = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/region.json'), 'utf8'));
const rawDir = path.join(ROOT, 'data/cache/power');
const rawFile = path.join(rawDir, 'overpass.json');
const outFile = path.join(ROOT, 'data/vectors/power-lines.json');
const UA = 'HyperMap/0.1 (+https://github.com/stephanedenis/hypermap)';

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

async function fetchRaw() {
  fs.mkdirSync(rawDir, { recursive: true });
  const bbox = `${region.bbox.south},${region.bbox.west},${region.bbox.north},${region.bbox.east}`;
  const query = `[out:json][timeout:180];(way["power"~"^(line|minor_line)$"](${bbox}););out geom;`;
  const endpoints = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
  let lastErr;
  for (const ep of endpoints) {
    try {
      console.log(`Overpass (lignes électriques) : ${ep} …`);
      const res = await fetch(ep, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA }, body: new URLSearchParams({ data: query }), signal: AbortSignal.timeout(240000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      JSON.parse(text);
      fs.writeFileSync(rawFile, text);
      console.log(`Réponse Overpass : ${(text.length / 1048576).toFixed(1)} Mo`);
      return;
    } catch (err) { lastErr = err; console.warn(`Échec ${ep} : ${err.message}`); }
  }
  throw lastErr || new Error('Overpass indisponible');
}

if (!fs.existsSync(rawFile) || fs.statSync(rawFile).size < 1000) await fetchRaw();
const data = JSON.parse(fs.readFileSync(rawFile, 'utf8'));
const lines = [];
const stats = { line: 0, minor_line: 0, points: 0 };
for (const el of data.elements || []) {
  if (el.type !== 'way' || !Array.isArray(el.geometry)) continue;
  const cls = el.tags?.power;
  if (cls !== 'line' && cls !== 'minor_line') continue;
  let pts = el.geometry.filter((g) => Number.isFinite(g.lon) && Number.isFinite(g.lat)).map((g) => [Math.round(g.lon * 1e6) / 1e6, Math.round(g.lat * 1e6) / 1e6]);
  if (pts.length < 2) continue;
  pts = simplifyOpen(pts, cls === 'line' ? 0.0012 : 0.0009);
  if (pts.length < 2) continue;
  const entry = { cls, pts: pts.flat() };
  if (el.tags?.voltage) entry.v = String(el.tags.voltage).slice(0, 40);
  if (el.tags?.name) entry.n = String(el.tags.name).slice(0, 80);
  lines.push(entry);
  stats[cls]++; stats.points += pts.length;
}
const payload = { type: 'power-lines', attribution: '© OpenStreetMap contributors (ODbL 1.0) — via Overpass API / OpenInfraMap', stats: { ...stats, lines: lines.length }, lines };
fs.writeFileSync(outFile, JSON.stringify(payload));
console.log(`Lignes électriques : ${lines.length} lignes (${stats.line} transport, ${stats.minor_line} distribution), ${stats.points} points, ${(fs.statSync(outFile).size / 1048576).toFixed(2)} Mo → data/vectors/power-lines.json`);
