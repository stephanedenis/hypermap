#!/usr/bin/env node
// Télécharge les tuiles vectorielles OpenFreeMap (OpenMapTiles) et les compacte
// en packs HMPK par zoom : eau (triangles), rivières, routes, frontières, lieux, sommets.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { writeHmpk } from './lib/hmpk.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const region = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/region.json'), 'utf8'));
const CACHE = path.join(ROOT, 'data/cache/vector');
const OUT = path.join(ROOT, 'data/vectors');
const UA = 'hypermap-data-builder/0.1 (relief map; contact: +https://github.com/stephanedenis/hypermap)';

const WORLD = new URL('https://tiles.openfreemap.org/planet');
const { west: WEST, south: SOUTH, east: EAST, north: NORTH } = region.bbox;
const K_LON = 111.32 * Math.cos((region.anchor.lat * Math.PI) / 180);
const K_LAT = 110.57;
const WIDTH_KM = (EAST - WEST) * K_LON;
const HEIGHT_KM = (NORTH - SOUTH) * K_LAT;

const ROAD_STYLES = {
  motorway: { order: 0, widthKm: 0.115, casingKm: 0.034, fill: '#ff9d3c', casing: '#2a1a0c' },
  trunk: { order: 1, widthKm: 0.1, casingKm: 0.03, fill: '#ffb75e', casing: '#2c1f10' },
  primary: { order: 2, widthKm: 0.082, casingKm: 0.026, fill: '#ffd078', casing: '#332715' },
  secondary: { order: 3, widthKm: 0.064, casingKm: 0.023, fill: '#ffe0a3', casing: '#3a301e' },
  tertiary: { order: 4, widthKm: 0.048, casingKm: 0.02, fill: '#f9e9c4', casing: '#3d3526' },
  minor: { order: 5, widthKm: 0.032, casingKm: 0.017, fill: '#f3eee2', casing: '#3f3a31' },
};
const RIVER_STYLES = {
  river: { order: 0, widthKm: 0.05, color: '#3f8fd0' },
  canal: { order: 0, widthKm: 0.038, color: '#3f8fd0' },
  stream: { order: 1, widthKm: 0.022, color: '#5ea4dc' },
};
const BOUNDARY_STYLES = {
  '2': { order: 0, widthKm: 0.03, color: '#1f1c1a', alpha: 0.92, dash: [0.42, 0.2] },
  '4': { order: 1, widthKm: 0.023, color: '#3b3632', alpha: 0.82, dash: [0.2, 0.16] },
};
const MINOR_ROADS_FROM = region.vectors.includeMinorRoadsFromZoom ?? 11;
const ROAD_CLASSES = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor']);
// MNT chargé pour contrôler les altitudes OSM (certaines valeurs sont en pieds ou erronées).
let DEM = null;
try {
  const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/dem/meta.json'), 'utf8'));
  const raw = fs.readFileSync(path.join(ROOT, 'data/dem/height.f16'));
  const values = new Float16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2);
  DEM = { meta, values };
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
function correctedPeakElevation(ele, lon, lat) {
  const dem = demNear(lon, lat);
  if (dem == null || ele <= dem + 300) return Math.round(ele);
  // Valeur probablement exprimée en pieds : on la convertit si le résultat colle au relief.
  const feet = ele * 0.3048;
  if (feet >= dem - 300 && feet <= dem + 300) return Math.round(feet);
  // Sinon, valeur aberrante : on plafonne autour du relief local.
  return Math.round(Math.max(ele > dem + 600 ? dem : ele, Math.min(ele, dem + 300)));
}

// Simplification Douglas-Peucker (km) et surface minimale des plans d'eau (km²) par zoom.
// Le z11 est simplifié à ~100 m, soit l'ordre de grandeur du pixel du MNT (170 m).
const WATER_TOLERANCE_KM = { 6: 0.6, 7: 0.45, 8: 0.35, 9: 0.25, 10: 0.16, 11: 0.1 };
const WATER_MIN_AREA_KM2 = { 6: 5, 7: 2, 8: 0.8, 9: 0.3, 10: 0.12, 11: 0.05 };
const RIVER_TOLERANCE_KM = { 6: 0.4, 7: 0.3, 8: 0.25, 9: 0.18, 10: 0.12, 11: 0.08 };
// Le masque d'eau est rasterisé hors ligne depuis le zoom le plus détaillé.
const WATER_MASK_ZOOM = region.vectors.waterMaskZoom ?? 11;

function tileToWorld(tx, ty, z, px, py, extent) {
  const n = 2 ** z;
  const lon = ((tx + px / extent) / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (ty + py / extent)) / n))) * 180) / Math.PI;
  return [(lon - WEST) * K_LON, (lat - SOUTH) * K_LAT];
}
function tileCenterWorld(tx, ty, z, extent = 4096) {
  return tileToWorld(tx, ty, z, extent / 2, extent / 2, extent);
}

function tileRange(z) {
  const n = 2 ** z;
  const x0 = Math.floor(((WEST + 180) / 360) * n);
  const x1 = Math.ceil(((EAST + 180) / 360) * n) - 1;
  const yFor = (lat) => {
    const r = (lat * Math.PI) / 180;
    return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
  };
  const y0 = Math.max(0, Math.floor(yFor(NORTH)));
  const y1 = Math.min(n - 1, Math.ceil(yFor(SOUTH)) - 1);
  return { x0, x1, y0, y1, count: (x1 - x0 + 1) * (y1 - y0 + 1) };
}

async function resolveTemplate() {
  const cached = path.join(CACHE, 'source.json');
  if (fs.existsSync(cached)) {
    const info = JSON.parse(fs.readFileSync(cached, 'utf8'));
    if (info.template) return info;
  }
  const res = await fetch(WORLD, { headers: { 'user-agent': UA } });
  if (!res.ok) throw new Error(`TileJSON OpenFreeMap: HTTP ${res.status}`);
  const json = await res.json();
  const info = { template: json.tiles[0], fetchedAt: new Date().toISOString(), attribution: '© OpenStreetMap contributors / OpenMapTiles / OpenFreeMap' };
  fs.mkdirSync(CACHE, { recursive: true });
  fs.writeFileSync(cached, JSON.stringify(info, null, 2));
  return info;
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function fetchTile(url, file) {
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return false;
  let last;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': UA } });
      if (res.status === 200) {
        const buf = Buffer.from(await res.arrayBuffer());
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, buf);
        return true;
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
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (index < items.length) {
      const i = index++;
      await worker(items[i], i);
    }
  });
  await Promise.all(runners);
}

// ---------- Géométrie ----------
function clipRing(ring, xmin, ymin, xmax, ymax) {
  const edges = [
    [(p) => p[0] >= xmin, (a, b) => [xmin, a[1] + ((b[1] - a[1]) * (xmin - a[0])) / (b[0] - a[0])]],
    [(p) => p[0] <= xmax, (a, b) => [xmax, a[1] + ((b[1] - a[1]) * (xmax - a[0])) / (b[0] - a[0])]],
    [(p) => p[1] >= ymin, (a, b) => [a[0] + ((b[0] - a[0]) * (ymin - a[1])) / (b[1] - a[1]), ymin]],
    [(p) => p[1] <= ymax, (a, b) => [a[0] + ((b[0] - a[0]) * (ymax - a[1])) / (b[1] - a[1]), ymax]],
  ];
  let output = ring;
  for (const [inside, intersect] of edges) {
    if (!output.length) return [];
    const input = output;
    output = [];
    let prev = input[input.length - 1];
    let prevIn = inside(prev);
    for (const cur of input) {
      const curIn = inside(cur);
      if (curIn) {
        if (!prevIn) output.push(intersect(prev, cur));
        output.push(cur);
      } else if (prevIn) {
        output.push(intersect(prev, cur));
      }
      prev = cur;
      prevIn = curIn;
    }
  }
  return output;
}

function clipSegment(p0, p1) {
  let t0 = 0, t1 = 1;
  const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
  const checks = [
    [-dx, p0[0] - 0], [dx, WIDTH_KM - p0[0]],
    [-dy, p0[1] - 0], [dy, HEIGHT_KM - p0[1]],
  ];
  for (const [p, q] of checks) {
    if (p === 0) { if (q < 0) return null; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; }
    else { if (r < t0) return null; if (r < t1) t1 = r; }
  }
  return [[p0[0] + t0 * dx, p0[1] + t0 * dy], [p0[0] + t1 * dx, p0[1] + t1 * dy]];
}

function clipPolyline(points) {
  const pieces = [];
  let current = null;
  for (let i = 0; i + 1 < points.length; i++) {
    const seg = clipSegment(points[i], points[i + 1]);
    if (!seg) { current = null; continue; }
    const [a, b] = seg;
    if (current && Math.hypot(current[current.length - 1][0] - a[0], current[current.length - 1][1] - a[1]) < 1e-7) {
      current.push(b);
    } else {
      current = [a, b];
      pieces.push(current);
    }
  }
  return pieces.filter((p) => p.length >= 2);
}

function ringArea(ring) {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

function worldArea(ring) {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(a) / 2;
}

// Douglas-Peucker sur une polyligne ouverte.
function simplifyOpen(points, tolerance) {
  if (points.length <= 2 || tolerance <= 0) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const tol2 = tolerance * tolerance;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const ax = points[a][0], ay = points[a][1];
    const dx = points[b][0] - ax, dy = points[b][1] - ay;
    const len2 = dx * dx + dy * dy;
    let bestD = 0, bestI = -1;
    for (let i = a + 1; i < b; i++) {
      const px = points[i][0] - ax, py = points[i][1] - ay;
      let t = len2 > 0 ? (px * dx + py * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const ex = px - t * dx, ey = py - t * dy;
      const d = ex * ex + ey * ey;
      if (d > bestD) { bestD = d; bestI = i; }
    }
    if (bestD > tol2 && bestI > 0) {
      keep[bestI] = 1;
      stack.push([a, bestI], [bestI, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

// Anneau fermé : on le coupe entre les deux points les plus éloignés, puis on simplifie les deux chaînes.
function simplifyClosed(ring, tolerance) {
  if (ring.length <= 5 || tolerance <= 0) return ring;
  const dist2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
  let far = 0, best = -1;
  for (let i = 1; i < ring.length; i++) { const d = dist2(ring[0], ring[i]); if (d > best) { best = d; far = i; } }
  let far2 = 0; best = -1;
  for (let i = 0; i < ring.length; i++) { const d = dist2(ring[far], ring[i]); if (d > best) { best = d; far2 = i; } }
  let a = Math.min(far, far2), b = Math.max(far, far2);
  const chain1 = ring.slice(a, b + 1);
  const chain2 = ring.slice(b).concat(ring.slice(0, a + 1));
  const s1 = simplifyOpen(chain1, tolerance);
  const s2 = simplifyOpen(chain2, tolerance);
  const out = s1.concat(s2.slice(1, -1));
  return out.length >= 3 ? out : ring;
}

// Groupe les anneaux MVT : anneaux positifs = extérieurs, négatifs = trous.
function groupedPolygons(rings) {
  const polys = [];
  let cur = null;
  for (const ring of rings) {
    if (ring.length < 3) continue;
    const area = ringArea(ring);
    if (area >= 0 || !cur) {
      cur = { outer: ring, holes: [] };
      polys.push(cur);
    } else {
      cur.holes.push(ring);
    }
  }
  return polys;
}

function worldRing(ring, tile) {
  return ring.map((p) => tileToWorld(tile.tx, tile.ty, tile.z, p.x, p.y, tile.extent));
}

const round6 = (v) => Math.round(v * 1e6) / 1e6;
// Collecte un polygone d'eau simplifié (coordonnées u,v) pour la texture de masque d'eau.
function collectWaterPolygon(poly, tile, toleranceKm, minAreaKm2, out) {
  const outer = clipRing(simplifyClosed(worldRing(poly.outer, tile), toleranceKm), 0, 0, WIDTH_KM, HEIGHT_KM);
  if (outer.length < 3) return 0;
  if (worldArea(outer) < minAreaKm2) return 0;
  const toUv = (ring) => ring.map(([x, y]) => [round6(x / WIDTH_KM), round6(y / HEIGHT_KM)]);
  const rings = [toUv(outer)];
  for (const h of poly.holes) {
    const hole = clipRing(simplifyClosed(worldRing(h, tile), toleranceKm), 0, 0, WIDTH_KM, HEIGHT_KM);
    if (hole.length >= 3) rings.push(toUv(hole));
  }
  out.push(rings);
  return 1;
}

function pushLineVertex(out, x, y, ox, oy, arc) {
  out.push(x / WIDTH_KM, y / HEIGHT_KM, ox, oy, arc);
}

// Ruban (ribbon) : chaque segment produit 2 triangles, avec léger recouvrement aux extrémités.
function addRibbon(out, pieces, widthKm) {
  const half = widthKm / 2;
  const cap = half * 0.65;
  for (const pts of pieces) {
    let arc = 0;
    for (let i = 0; i + 1 < pts.length; i++) {
      const [x0, y0] = pts[i], [x1, y1] = pts[i + 1];
      const dx = x1 - x0, dy = y1 - y0;
      const len = Math.hypot(dx, dy);
      if (len < 1e-7) continue;
      const ux = dx / len, uy = dy / len;
      const nx = -uy * half, ny = ux * half;
      const ex = ux * cap, ey = uy * cap;
      const ax = x0 - ex, ay = y0 - ey, bx = x1 + ex, by = y1 + ey;
      // Triangle 1 : A+n, A-n, B+n ; triangle 2 : A-n, B-n, B+n
      pushLineVertex(out, ax, ay, nx, ny, arc);
      pushLineVertex(out, ax, ay, -nx, -ny, arc);
      pushLineVertex(out, bx, by, nx, ny, arc + len);
      pushLineVertex(out, ax, ay, -nx, -ny, arc);
      pushLineVertex(out, bx, by, -nx, -ny, arc + len);
      pushLineVertex(out, bx, by, nx, ny, arc + len);
      arc += len;
    }
  }
}

function localizedName(props) {
  return props['name:fr'] || props.name || props.name_en || props.name_int || props['name:latin'] || null;
}

const ROAD_NAME_CLASSES = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']);
const ROAD_NAME_ORDER = { motorway: 0, trunk: 1, primary: 2, secondary: 3, tertiary: 4 };

// Point médian (en longueur) de la plus longue ligne d'une géométrie MVT.
function lineMidpoint(line) {
  let total = 0;
  const segs = [];
  for (let i = 0; i + 1 < line.length; i++) {
    const len = Math.hypot(line[i + 1].x - line[i].x, line[i + 1].y - line[i].y);
    segs.push(len); total += len;
  }
  if (!segs.length || total <= 0) return line[0] ?? null;
  let remaining = total / 2;
  for (let i = 0; i < segs.length; i++) {
    if (remaining <= segs[i] || i === segs.length - 1) {
      const t = segs[i] > 0 ? Math.min(1, remaining / segs[i]) : 0;
      const a = line[i], b = line[i + 1];
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    remaining -= segs[i];
  }
  return line[0];
}

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

async function buildZoom(z, template, sourceInfo) {
  const t0 = Date.now();
  const range = tileRange(z);
  const zoomCache = path.join(CACHE, `z${z}`);
  fs.mkdirSync(zoomCache, { recursive: true });
  const jobs = [];
  for (let ty = range.y0; ty <= range.y1; ty++) for (let tx = range.x0; tx <= range.x1; tx++) jobs.push({ tx, ty });

  let downloaded = 0, missing = 0, done = 0;
  await pool(jobs, 28, async ({ tx, ty }) => {
    const url = template.replace('{z}', z).replace('{x}', tx).replace('{y}', ty);
    const file = path.join(zoomCache, `${tx}_${ty}.pbf`);
    const res = await fetchTile(url, file);
    if (res === true) downloaded++;
    if (res === 'missing') missing++;
    done++;
    if (done % 300 === 0) process.stdout.write(`[vectors z=${z}] ${done}/${jobs.length} tuiles (${downloaded} téléchargées)\n`);
  });

  const waterPolys = z === WATER_MASK_ZOOM ? [] : null;
  const groups = new Map(); // id -> { meta, verts: [] }
  const places = new Map();
  const peaks = new Map();
  const roadNames = new Map();
  const stats = { tiles: jobs.length, waterPolygons: 0, roadSegments: 0, riverSegments: 0, boundarySegments: 0, roadLabels: 0 };

  function group(id, meta) {
    if (!groups.has(id)) groups.set(id, { meta, verts: [] });
    return groups.get(id);
  }
  for (const [cls, st] of Object.entries(ROAD_STYLES)) {
    if (cls === 'minor' && z < MINOR_ROADS_FROM) continue;
    for (const pass of ['casing', 'fill']) {
      group(`road:${cls}:${pass}`, {
        layer: 'road', style: cls, pass, order: st.order,
        color: pass === 'casing' ? st.casing : st.fill,
        alpha: 1,
        widthKm: pass === 'casing' ? st.widthKm + 2 * st.casingKm : st.widthKm,
      });
    }
  }
  for (const [cls, st] of Object.entries(RIVER_STYLES)) {
    if (cls === 'stream' && z < 10) continue;
    group(`river:${cls}`, { layer: 'river', style: cls, pass: 'fill', order: st.order, color: st.color, alpha: 0.88, widthKm: st.widthKm });
  }
  for (const [level, st] of Object.entries(BOUNDARY_STYLES)) {
    group(`boundary:${level}`, { layer: 'boundary', style: `admin_${level}`, pass: 'fill', order: st.order, color: st.color, alpha: st.alpha, widthKm: st.widthKm, dash: st.dash });
  }

  for (const { tx, ty } of jobs) {
    const file = path.join(zoomCache, `${tx}_${ty}.pbf`);
    if (!fs.existsSync(file)) continue;
    const buf = fs.readFileSync(file);
    if (!buf.length) continue;
    let tile;
    try { tile = new VectorTile(new PbfReader(buf)); } catch { continue; }

    // --- eau : polygones collectés uniquement pour le zoom du masque (pas de géométrie GPU d'eau).
    if (waterPolys) {
      const water = tile.layers.water;
      if (water) {
        for (let i = 0; i < water.length; i++) {
          const f = water.feature(i);
          if (f.type !== 3) continue;
          const ctx = { tx, ty, z, extent: water.extent };
          for (const poly of groupedPolygons(f.loadGeometry())) {
            stats.waterPolygons += collectWaterPolygon(poly, ctx, WATER_TOLERANCE_KM[z] ?? 0.15, WATER_MIN_AREA_KM2[z] ?? 0.1, waterPolys);
          }
        }
      }
    }

    // --- rivières
    const waterway = tile.layers.waterway;
    if (waterway) {
      for (let i = 0; i < waterway.length; i++) {
        const f = waterway.feature(i);
        if (f.type !== 2) continue;
        const cls = f.properties.class;
        if (!RIVER_STYLES[cls] || (cls === 'stream' && z < 10)) continue;
        const g = group(`river:${cls}`, {});
        for (const line of f.loadGeometry()) {
          let pts = worldRing(line, { tx, ty, z, extent: waterway.extent });
          if (pts.length > 2) pts = simplifyOpen(pts, RIVER_TOLERANCE_KM[z] ?? 0.12);
          const pieces = clipPolyline(pts);
          const before = g.verts.length;
          addRibbon(g.verts, pieces, RIVER_STYLES[cls].widthKm);
          stats.riverSegments += (g.verts.length - before) / 30;
        }
      }
    }

    // --- routes
    const transport = tile.layers.transportation;
    if (transport) {
      for (let i = 0; i < transport.length; i++) {
        const f = transport.feature(i);
        if (f.type !== 2) continue;
        const cls = f.properties.class;
        if (!ROAD_CLASSES.has(cls)) continue;
        if (cls === 'minor' && z < MINOR_ROADS_FROM) continue;
        if (f.properties.brunnel === 'tunnel') continue;
        if (f.properties.access === 'no' && cls !== 'minor') continue;
        for (const pass of ['casing', 'fill']) {
          const st = ROAD_STYLES[cls];
          const g = group(`road:${cls}:${pass}`, {});
          for (const line of f.loadGeometry()) {
            const pts = worldRing(line, { tx, ty, z, extent: transport.extent });
            const pieces = clipPolyline(pts);
            const before = g.verts.length;
            addRibbon(g.verts, pieces, pass === 'casing' ? st.widthKm + 2 * st.casingKm : st.widthKm);
            if (pass === 'fill') stats.roadSegments += (g.verts.length - before) / 30;
          }
        }
      }
    }

    // --- frontières administratives (pays, provinces/États)
    const boundary = tile.layers.boundary;
    if (boundary) {
      for (let i = 0; i < boundary.length; i++) {
        const f = boundary.feature(i);
        if (f.type !== 2) continue;
        const level = String(f.properties.admin_level);
        if (!BOUNDARY_STYLES[level]) continue;
        const g = group(`boundary:${level}`, {});
        for (const line of f.loadGeometry()) {
          const pts = worldRing(line, { tx, ty, z, extent: boundary.extent });
          const pieces = clipPolyline(pts);
          const before = g.verts.length;
          addRibbon(g.verts, pieces, BOUNDARY_STYLES[level].widthKm);
          stats.boundarySegments += (g.verts.length - before) / 6;
        }
      }
    }

    // --- lieux
    const place = tile.layers.place;
    if (place) {
      for (let i = 0; i < place.length; i++) {
        const f = place.feature(i);
        if (f.type !== 1) continue;
        const p = f.properties;
        const cls = p.class;
        if (!['city', 'town', 'village', 'hamlet'].includes(cls)) continue;
        const name = localizedName(p);
        if (!name) continue;
        const geom = f.loadGeometry()[0]?.[0];
        if (!geom) continue;
        const [x, y] = tileToWorld(tx, ty, z, geom.x, geom.y, place.extent);
        if (x < 0 || y < 0 || x > WIDTH_KM || y > HEIGHT_KM) continue;
        const lon = WEST + x / K_LON, lat = SOUTH + y / K_LAT;
        const key = `${name}|${lon.toFixed(2)}|${lat.toFixed(2)}`;
        const rank = Number.isFinite(Number(p.rank)) ? Number(p.rank) : 99;
        const prev = places.get(key);
        if (!prev || rank < prev.rank) {
          places.set(key, { name, lon: +lon.toFixed(5), lat: +lat.toFixed(5), u: +(x / WIDTH_KM).toFixed(7), v: +(y / HEIGHT_KM).toFixed(7), rank, cls, capital: Number(p.capital) || 0 });
        }
      }
    }

    // --- noms de routes et rues (z10+) : classes carrossables, hors jonctions et tunnels.
    if (z >= 10) {
      const namesLayer = tile.layers.transportation_name;
      if (namesLayer) {
        for (let i = 0; i < namesLayer.length; i++) {
          const f = namesLayer.feature(i);
          const p = f.properties;
          if (p.subclass === 'junction' || p.brunnel === 'tunnel' || !ROAD_NAME_CLASSES.has(p.class)) continue;
          const name = p['name:fr'] || p.name || p.name_en || p.name_int;
          if (!name || typeof name !== 'string') continue;
          let pt = null;
          if (f.type === 1) pt = f.loadGeometry()[0]?.[0] ?? null;
          else if (f.type === 2) {
            let longest = null;
            for (const line of f.loadGeometry()) if (!longest || line.length > longest.length) longest = line;
            pt = longest ? lineMidpoint(longest) : null;
          }
          if (!pt) continue;
          const [x, y] = tileToWorld(tx, ty, z, pt.x, pt.y, namesLayer.extent);
          if (x < 0 || y < 0 || x > WIDTH_KM || y > HEIGHT_KM) continue;
          const lon = WEST + x / K_LON, lat = SOUTH + y / K_LAT;
          const key = `${name}|${lon.toFixed(3)}|${lat.toFixed(3)}`;
          if (roadNames.has(key)) continue;
          roadNames.set(key, { name: name.trim(), lon: +lon.toFixed(5), lat: +lat.toFixed(5), u: +(x / WIDTH_KM).toFixed(7), v: +(y / HEIGHT_KM).toFixed(7), cls: p.class });
        }
      }
    }

    // --- sommets
    const peakLayer = tile.layers.mountain_peak;
    if (peakLayer) {
      for (let i = 0; i < peakLayer.length; i++) {
        const f = peakLayer.feature(i);
        if (f.type !== 1) continue;
        const p = f.properties;
        const name = localizedName(p);
        const ele = Number(p.ele ?? p.ele_ft * 0.3048);
        if (!name || !Number.isFinite(ele) || ele <= 0) continue;
        const geom = f.loadGeometry()[0]?.[0];
        if (!geom) continue;
        const [x, y] = tileToWorld(tx, ty, z, geom.x, geom.y, peakLayer.extent);
        if (x < 0 || y < 0 || x > WIDTH_KM || y > HEIGHT_KM) continue;
        const lon = WEST + x / K_LON, lat = SOUTH + y / K_LAT;
        const key = `${name}|${lon.toFixed(2)}|${lat.toFixed(2)}`;
        if (!peaks.has(key)) peaks.set(key, { name, ele: Math.round(ele), lon: +lon.toFixed(5), lat: +lat.toFixed(5), u: +(x / WIDTH_KM).toFixed(7), v: +(y / HEIGHT_KM).toFixed(7), rank: Number(p.rank) || 0, cls: p.class || 'peak' });
      }
    }
  }

  // Assemblage des lignes dans l'ordre de dessin : rivières, puis routes (tous les contours, puis tous les remplissages), puis frontières.
  const ordered = [...groups.values()].filter((g) => g.verts.length > 0).sort((a, b) => {
    const la = a.meta.layer === 'road' ? 1 : a.meta.layer === 'boundary' ? 2 : 0;
    const lb = b.meta.layer === 'road' ? 1 : b.meta.layer === 'boundary' ? 2 : 0;
    if (la !== lb) return la - lb;
    if (a.meta.layer === 'road') {
      const pa = a.meta.pass === 'casing' ? 0 : 1, pb = b.meta.pass === 'casing' ? 0 : 1;
      if (pa !== pb) return pa - pb;
    }
    return a.meta.order - b.meta.order;
  });
  const lineVerts = [];
  const ranges = [];
  let cursor = 0;
  for (const g of ordered) {
    const count = g.verts.length / 5;
    ranges.push({ id: [...groups.entries()].find(([, v]) => v === g)[0], ...g.meta, start: cursor, count });
    for (const v of g.verts) lineVerts.push(v);
    cursor += count;
  }

  const placeList = [...places.values()].sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name, 'fr')).slice(0, 900);
  for (const p of peaks.values()) p.ele = correctedPeakElevation(p.ele, p.lon, p.lat);
  const peakList = [...peaks.values()].sort((a, b) => b.ele - a.ele).slice(0, 600);
  const roadLabelList = [...roadNames.values()].sort((a, b) => ROAD_NAME_ORDER[a.cls] - ROAD_NAME_ORDER[b.cls] || a.name.localeCompare(b.name, 'fr')).slice(0, 1200);
  stats.roadLabels = roadLabelList.length;

  if (waterPolys) {
    const outFile = path.join(CACHE, 'water-polygons.json');
    fs.writeFileSync(outFile, JSON.stringify({ type: 'WaterPolygons', zoom: z, polygons: waterPolys }));
    console.log(`[eau] ${waterPolys.length} polygones z${z} -> ${outFile} (${(fs.statSync(outFile).size / 1048576).toFixed(1)} Mo)`);
  }
  const meta = {
    kind: 'vectors', zoom: z, attribution: sourceInfo.attribution,
    lines: { vertices: 'lineVertices', stride: 5, vertexCount: cursor, ranges },
    places: placeList,
    peaks: peakList,
    roadLabels: roadLabelList,
    stats,
  };
  const outFile = path.join(OUT, `z${z}.hmpk`);
  const result = writeHmpk(outFile, meta, [
    { name: 'lineVertices', type: 'f32', data: lineVerts, itemSize: 5 },
  ]);
  console.log(`[vectors z=${z}] ${stats.tiles} tuiles, routes ${Math.round(stats.roadSegments)} seg, rivières ${Math.round(stats.riverSegments)} seg, frontières ${Math.round(stats.boundarySegments)} seg, ${placeList.length} lieux, ${peakList.length} sommets, ${roadLabelList.length} noms de routes, ${(result.bytes / 1048576).toFixed(1)} Mo, ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  return { zoom: z, file: `vectors/z${z}.hmpk`, bytes: result.bytes, ...meta, attribution: undefined };
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const sourceInfo = await resolveTemplate();
  console.log('Source vectorielle :', sourceInfo.template);
  const zooms = (process.argv.slice(2).length ? process.argv.slice(2).map(Number) : region.vectors.zooms).filter(Number.isFinite);
  const index = [];
  for (const z of zooms) index.push(await buildZoom(z, sourceInfo.template, sourceInfo));
  // Fusionne avec un index existant si on n'a reconstruit qu'une partie des zooms.
  const indexPath = path.join(OUT, 'index.json');
  let merged = index;
  if (fs.existsSync(indexPath)) {
    const old = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    const byZoom = new Map((old.zooms || []).map((e) => [e.zoom, e]));
    for (const e of index) byZoom.set(e.zoom, e);
    merged = [...byZoom.values()].sort((a, b) => a.zoom - b.zoom);
  }
  let waterMask = null;
  const wmFile = path.join(CACHE, 'water-polygons.json');
  if (fs.existsSync(wmFile)) {
    try {
      const wm = JSON.parse(fs.readFileSync(wmFile, 'utf8'));
      waterMask = { zoom: wm.zoom, width: region.waterMask?.width ?? 8192, height: region.waterMask?.height ?? 4096, polygonCount: wm.polygons.length };
    } catch (err) { console.warn('[eau] lecture water-polygons.json:', err.message); }
  }
  fs.writeFileSync(indexPath, JSON.stringify({ kind: 'vector-index', attribution: sourceInfo.attribution, waterMask, zooms: merged }, null, 1));
  console.log('Index vectoriel écrit :', indexPath);
}

main().catch((err) => { console.error(err); process.exit(1); });
