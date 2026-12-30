#!/usr/bin/env node
// Modélisation 3D fine des bâtiments : empreintes/hauteurs OSM z14 (via le proxy de détail local, cache PBF)
// + couleurs de toiture/façade échantillonnées dans l'orthomosaïque fusionnée du même lieu.
// Sortie locale data/3d-model/buildings.json (data/ ignoré par Git) : { buildings: [{ lon, lat, h, roof:[r,g,b], wall:[r,g,b] }] }.
// Le client (DetailLayer) applique ces couleurs aux bâtiments 3D correspondants ; repli procédural ailleurs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleDetailApi } from '../../server/detail-proxy.mjs';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORTHO = path.join(ROOT, 'data/ortho/montreal-centre');
const OUT = path.join(ROOT, 'data/3d-model/buildings.json');
const RAW = path.join(ROOT, 'cache/buildings-raw.json');

function ringArea(flat) {
  let a = 0; const n = Math.floor(flat.length / 2);
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; a += flat[i * 2] * flat[j * 2 + 1] - flat[j * 2] * flat[i * 2 + 1]; }
  return a / 2;
}

async function main() {
  const t0 = Date.now();
  if (!fs.existsSync(`${ORTHO}.json`) || !fs.existsSync(`${ORTHO}.jpg`)) throw new Error('Orthomosaïque montreal-centre absente');
  const meta = JSON.parse(fs.readFileSync(`${ORTHO}.json`, 'utf8'));
  const bb = meta.bboxWgs84;
  // Récupère le détail z14 via le handler local (utilise le cache PBF, télécharge si absent).
  const urlObj = new URL(`http://local/api/detail?z=14&bbox=${bb.west},${bb.south},${bb.east},${bb.north}`);
  let payload = null;
  const res = {
    headersSent: false,
    writeHead() { this.headersSent = true; },
    end(body) { if (body) payload = Buffer.isBuffer(body) ? body : Buffer.from(String(body)); },
  };
  await handleDetailApi({ method: 'GET', url: urlObj.pathname + urlObj.search }, res, urlObj, path.join(ROOT, 'cache'));
  if (!payload) throw new Error('Réponse /api/detail vide');
  const data = JSON.parse(payload.toString('utf8'));
  const buildings = Array.isArray(data.buildings) ? data.buildings : [];
  // Échantillonnage des couleurs délégué à Python/PIL (pas de dépendance image Node).
  const raw = [];
  let skipped = 0;
  for (const b of buildings) {
    if (!b || !Array.isArray(b.rings) || !b.rings.length) continue;
    let ring = b.rings[0];
    let best = Math.abs(ringArea(ring));
    for (const r of b.rings.slice(1)) { const a = Math.abs(ringArea(r)); if (a > best) { best = a; ring = r; } }
    if (!ring || ring.length < 6) { skipped++; continue; }
    let cx = 0, cy = 0; const n = Math.floor(ring.length / 2);
    let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
    for (let i = 0; i < n; i++) {
      const lon = ring[i * 2], lat = ring[i * 2 + 1];
      cx += lon; cy += lat;
      if (lon < minLon) minLon = lon; if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat; if (lat > maxLat) maxLat = lat;
    }
    cx /= n; cy /= n;
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) { skipped++; continue; }
    raw.push({ lon: Number(cx.toFixed(5)), lat: Number(cy.toFixed(5)), h: b.h, bbox: [minLon, minLat, maxLon, maxLat] });
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(RAW, JSON.stringify({ bboxWgs84: bb, buildings: raw }));
  const py = fs.existsSync(path.join(ROOT, '.venv/bin/python')) ? path.join(ROOT, '.venv/bin/python') : 'python3';
  const info = execFileSync(py, [path.join(ROOT, 'scripts/data/sample_building_colors.py'), RAW, ORTHO, OUT], { encoding: 'utf8' });
  process.stdout.write(info);
  try { fs.unlinkSync(RAW); } catch { /* ignore */ }
}
main().catch((err) => { console.error('[3d-buildings]', err.message); process.exit(1); });
