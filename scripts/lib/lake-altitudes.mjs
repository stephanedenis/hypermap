#!/usr/bin/env node
// Altitudes des lacs : priorité aux tags OSM `ele` (lacs/relations), sinon échantillonnage du MNT local.
// Le MNT Terrarium z11 (~0,17 km/px) donne une altitude de surface approchée (±10–30 m) : l'interface l'affiche
// avec « ≈ ». Utilisé par fetch-toponyms.mjs et exécutable seul pour enrichir un toponyms.json existant.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function halfToFloat(h) {
  const s = (h & 0x8000) ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const f = h & 0x3ff;
  if (e === 0) return s * Math.pow(2, -14) * (f / 1024);
  if (e === 31) return f ? NaN : s * Infinity;
  return s * Math.pow(2, e - 15) * (1 + f / 1024);
}

export function loadDem(root = ROOT) {
  const meta = JSON.parse(fs.readFileSync(path.join(root, 'data/dem/meta.json'), 'utf8'));
  const buf = fs.readFileSync(path.join(root, 'data/dem/height.f16'));
  return { meta, u16: new Uint16Array(buf.buffer, buf.byteOffset, buf.byteLength / 2) };
}

/** Altitude MNT d'un point : sous-échantillonnage 5×5 et 25e percentile (surface d'eau plutôt que rive). */
export function sampleDemAltitude(dem, region, lon, lat, radius = 2) {
  const { meta, u16 } = dem;
  const W = meta.width, H = meta.height, b = region.bbox;
  const cx = (lon - b.west) / (b.east - b.west) * W - 0.5;
  const cy = (lat - b.south) / (b.north - b.south) * H - 0.5;
  const x0 = Math.round(cx), y0 = Math.round(cy);
  const vals = [];
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const x = Math.max(0, Math.min(W - 1, x0 + dx));
      const y = Math.max(0, Math.min(H - 1, y0 + dy));
      vals.push(halfToFloat(u16[y * W + x]));
    }
  }
  vals.sort((a, b2) => a - b2);
  return vals[Math.floor(vals.length * 0.25)];
}

/** Tags `ele` des lacs OSM en cache (les relations portent souvent l'altitude officielle). */
export function loadOsmLakeElevation(root = ROOT) {
  const file = path.join(root, 'data/cache/toponyms/lakes.json');
  const out = new Map();
  if (!fs.existsSync(file)) return out;
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const el of data.elements || []) {
      const tags = el.tags;
      if (!tags || tags.ele == null) continue;
      const ele = Number(String(tags.ele).replace(',', '.'));
      if (!Number.isFinite(ele) || ele < -50 || ele > 2500) continue;
      for (const key of [tags.name, tags['name:fr']]) if (key) out.set(key, Math.round(ele));
    }
  } catch { /* cache illisible : repli MNT */ }
  return out;
}

/**
 * Ajoute `altM` (entier, mètres) aux libellés de lacs/réservoirs/étangs (kind !== 'river').
 * Retourne { enriched, fromOsm, fromDem, totalLakes }.
 */
export function enrichWaterAltitudes(payload, region, { root = ROOT, dem = null, eleMap = null } = {}) {
  if (!payload || !Array.isArray(payload.water)) return { enriched: 0, fromOsm: 0, fromDem: 0, totalLakes: 0 };
  let ele = eleMap, d = dem;
  try {
    if (!ele) ele = loadOsmLakeElevation(root);
    if (!d) d = loadDem(root);
  } catch (err) {
    console.warn(`[lake-alt] MNT indisponible : ${err.message}`);
    return { enriched: 0, fromOsm: 0, fromDem: 0, totalLakes: payload.water.filter((w) => w.kind !== 'river').length };
  }
  let fromOsm = 0, fromDem = 0, totalLakes = 0;
  for (const w of payload.water) {
    if (w.kind === 'river' || w.kind === 'stream') continue;
    totalLakes++;
    let alt = ele.get(w.name);
    let src = 'osm';
    if (!Number.isFinite(alt)) {
      const demAlt = sampleDemAltitude(d, region, w.lon, w.lat);
      if (!Number.isFinite(demAlt) || demAlt < -80 || demAlt > 2200) continue;
      alt = Math.round(demAlt);
      src = 'dem';
    }
    w.altM = Math.round(alt);
    if (src === 'osm') fromOsm++; else fromDem++;
  }
  return { enriched: fromOsm + fromDem, fromOsm, fromDem, totalLakes };
}

async function main() {
  const region = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/region.json'), 'utf8'));
  const file = path.join(ROOT, 'data/labels/toponyms.json');
  const payload = JSON.parse(fs.readFileSync(file, 'utf8'));
  const stats = enrichWaterAltitudes(payload, region);
  fs.writeFileSync(file, JSON.stringify(payload));
  console.log(`[lake-alt] ${stats.enriched}/${stats.totalLakes} lacs enrichis (OSM ele ${stats.fromOsm}, MNT ${stats.fromDem}) -> ${path.relative(ROOT, file)} (${(fs.statSync(file).size / 1048576).toFixed(2)} Mo)`);
  for (const name of ['Lac Saint-Jean', 'Lac Champlain', 'Lac Jacques-Cartier', 'Lac Ontario', 'Lac Mistassini', 'Grand lac Saint-François']) {
    const w = payload.water.find((x) => x.name === name && x.kind !== 'river');
    if (w) console.log(`  ${name} : ${w.altM} m`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
