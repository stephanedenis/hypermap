// Service de détail vectoriel à la demande : découpe les tuiles OpenFreeMap z12/z13/z14 visibles
// en polylignes (rues locales, ruisseaux) et libellés (noms de rues, noms d'eau), avec cache tuiles + décodage.
import fs from 'node:fs';
import path from 'node:path';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { parseBBox } from './overlay-proxy.mjs';
import { cacheDir } from './cache-store.mjs';

const UA = 'Mozilla/5.0 (X11; Linux x86_64) hypermap/0.1 (relief map; local app)';
const VALID_ZOOMS = new Set([12, 13, 14]);
const MAX_TILES = 81;
const ROAD_CLASSES = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'residential', 'unclassified', 'living_street']);
const WATERWAY_CLASSES = new Set(['river', 'canal', 'stream']);
const NAME_ROAD_CLASSES = new Set([...ROAD_CLASSES, 'service']);
const PATH_CLASSES = new Set(['cycleway', 'path', 'steps', 'pedestrian', 'track', 'bridleway']);
const RAIL_SUBCLASSES = new Set(['rail', 'highspeed', 'light_rail', 'narrow_gauge', 'tram', 'subway', 'funicular', 'monorail']);
const TILE_CACHE_MAX = 160;
const tileFeatureCache = new Map();
const resultCache = new Map();
const RESULT_CACHE_MAX = 24;
let templatePromise = null;

function round6(v) { return Math.round(v * 1e6) / 1e6; }

async function getTemplate(root) {
  if (templatePromise) return templatePromise;
  templatePromise = (async () => {
    const cached = path.join(root, 'data/cache/vector/source.json');
    if (fs.existsSync(cached)) {
      try { const info = JSON.parse(fs.readFileSync(cached, 'utf8')); if (info.template) return info.template; } catch { /* ignore */ }
    }
    const res = await fetch('https://tiles.openfreemap.org/planet', { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`TileJSON OpenFreeMap: HTTP ${res.status}`);
    const json = await res.json();
    return json.tiles[0];
  })().catch((err) => { templatePromise = null; throw err; });
  return templatePromise;
}

function tileRange(bbox, z) {
  const n = 2 ** z;
  const x0 = Math.max(0, Math.floor(((bbox.west + 180) / 360) * n));
  const x1 = Math.min(n - 1, Math.floor(((bbox.east + 180) / 360) * n - 1e-9));
  const yFor = (lat) => {
    const r = (lat * Math.PI) / 180;
    return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
  };
  const y0 = Math.max(0, Math.floor(yFor(bbox.north)));
  const y1 = Math.min(n - 1, Math.floor(yFor(bbox.south) - 1e-9));
  return { x0, x1, y0, y1, count: Math.max(0, x1 - x0 + 1) * Math.max(0, y1 - y0 + 1) };
}

async function ensureTile(root, z, x, y) {
  // Les tuiles z12–z14 sont des données à la demande → cache local hors-ligne (cache/detail) ; z6–z11 restent le cache de build.
  const file = z >= 12
    ? path.join(cacheDir(root, 'detail', `z${z}`), `${x}_${y}.pbf`)
    : path.join(root, 'data/cache/vector', `z${z}`, `${x}_${y}.pbf`);
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return { file, cached: true };
  const template = await getTemplate(root);
  const url = template.replace('{z}', z).replace('{x}', x).replace('{y}', y);
  let last;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
      if (res.status === 200) {
        const buf = Buffer.from(await res.arrayBuffer());
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, buf);
        fs.renameSync(tmp, file);
        return { file, cached: false };
      }
      if (res.status === 404) return { file: null, cached: false };
      last = `HTTP ${res.status}`;
    } catch (err) { last = err.message; }
    await new Promise((r) => setTimeout(r, 250 * (attempt + 1) ** 2));
  }
  throw new Error(`tuile détail z${z}/${x}/${y}: ${last}`);
}

function tileToLonLat(tx, ty, z, px, py, extent) {
  const n = 2 ** z;
  const lon = ((tx + px / extent) / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (ty + py / extent)) / n))) * 180) / Math.PI;
  return [lon, lat];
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

function ringCentroid(ring) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    const f = p.x * q.y - q.x * p.y; a += f; cx += (p.x + q.x) * f; cy += (p.y + q.y) * f;
  }
  if (Math.abs(a) < 1e-9) return ring[0] ?? null;
  return { x: cx / (3 * a), y: cy / (3 * a) };
}

function featureAnchor(f) {
  if (f.type === 1) return f.loadGeometry()[0]?.[0] ?? null;
  if (f.type === 2) {
    let longest = null;
    for (const line of f.loadGeometry()) if (!longest || line.length > longest.length) longest = line;
    return longest ? lineMidpoint(longest) : null;
  }
  let largest = null, area = -1;
  for (const ring of f.loadGeometry()) {
    let a = 0; for (let i = 0; i < ring.length; i++) { const p = ring[i], q = ring[(i + 1) % ring.length]; a += p.x * q.y - q.x * p.y; }
    if (Math.abs(a) > area) { area = Math.abs(a); largest = ring; }
  }
  return largest ? ringCentroid(largest) : null;
}

function featureName(p) {
  const name = p['name:fr'] || p.name || p.name_en || p.name_int;
  return typeof name === 'string' ? name.trim() : '';
}

/** Décode une tuile en polylignes/labels (coordonnées lon/lat). */
function decodeTile(file, z, tx, ty) {
  const key = `${z}/${tx}/${ty}`;
  const hit = tileFeatureCache.get(key);
  if (hit) { tileFeatureCache.delete(key); tileFeatureCache.set(key, hit); return hit; }
  const result = { roads: {}, railways: {}, paths: {}, bridges: {}, waterways: {}, water: [], buildings: [], labels: [] };
  let tile;
  try { tile = new VectorTile(new PbfReader(fs.readFileSync(file))); } catch { tile = null; }
  if (!tile) { tileFeatureCache.set(key, result); return result; }

  const addLine = (bucket, cls, line, extent) => {
    const flat = [];
    let lastLon = null, lastLat = null;
    for (const p of line) {
      const [lon, lat] = tileToLonLat(tx, ty, z, p.x, p.y, extent);
      const rlon = round6(lon), rlat = round6(lat);
      if (rlon === lastLon && rlat === lastLat) continue;
      flat.push(rlon, rlat); lastLon = rlon; lastLat = rlat;
    }
    if (flat.length < 4) return;
    (bucket[cls] ??= []).push(flat);
  };

  const roads = tile.layers.transportation;
  if (roads) {
    for (let i = 0; i < roads.length; i++) {
      const f = roads.feature(i);
      if (f.type !== 2) continue;
      const p = f.properties;
      if (p.brunnel === 'tunnel') continue;
      const isBridge = p.brunnel === 'bridge';
      if (ROAD_CLASSES.has(p.class)) {
        for (const line of f.loadGeometry()) addLine(isBridge ? result.bridges : result.roads, isBridge ? `road:${p.class}` : p.class, line, roads.extent);
      } else if (p.class === 'rail' || (p.class === 'transit' && RAIL_SUBCLASSES.has(p.subclass))) {
        const cls = RAIL_SUBCLASSES.has(p.subclass) ? p.subclass : 'rail';
        for (const line of f.loadGeometry()) addLine(isBridge ? result.bridges : result.railways, isBridge ? `rail:${cls}` : cls, line, roads.extent);
      } else if (p.class === 'path' && PATH_CLASSES.has(p.subclass)) {
        for (const line of f.loadGeometry()) addLine(result.paths, p.subclass, line, roads.extent);
      } else if (p.class === 'ferry') {
        for (const line of f.loadGeometry()) addLine(result.paths, 'ferry', line, roads.extent);
      } else if (p.class === 'pier') {
        for (const line of f.loadGeometry()) addLine(result.paths, 'pier', line, roads.extent);
      }
    }
  }
  const ww = tile.layers.waterway;
  if (ww) {
    for (let i = 0; i < ww.length; i++) {
      const f = ww.feature(i);
      if (f.type !== 2) continue;
      const cls = f.properties.class;
      if (!WATERWAY_CLASSES.has(cls)) continue;
      for (const line of f.loadGeometry()) addLine(result.waterways, cls, line, ww.extent);
    }
  }
  const wl = tile.layers.water;
  if (wl) {
    for (let i = 0; i < wl.length; i++) {
      const f = wl.feature(i);
      if (f.type !== 3) continue;
      if (f.properties.brunnel === 'tunnel') continue;
      const rings = [];
      for (const ring of f.loadGeometry()) {
        const flat = [];
        let lastLon = null, lastLat = null;
        for (const p of ring) {
          const [lon, lat] = tileToLonLat(tx, ty, z, p.x, p.y, wl.extent);
          const rlon = round6(lon), rlat = round6(lat);
          if (rlon === lastLon && rlat === lastLat) continue;
          flat.push(rlon, rlat); lastLon = rlon; lastLat = rlat;
        }
        if (flat.length >= 6) rings.push(flat);
      }
      if (rings.length) result.water.push(rings);
    }
  }
  const bl = tile.layers.building;
  if (bl) {
    let added = 0;
    for (let i = 0; i < bl.length && added < 4000; i++) {
      const f = bl.feature(i);
      if (f.type !== 3) continue;
      const p = f.properties;
      if (p.hide_3d) continue;
      const rings = [];
      for (const ring of f.loadGeometry()) {
        const flat = [];
        let lastLon = null, lastLat = null;
        for (const pt of ring) {
          const [lon, lat] = tileToLonLat(tx, ty, z, pt.x, pt.y, bl.extent);
          const rlon = round6(lon), rlat = round6(lat);
          if (rlon === lastLon && rlat === lastLat) continue;
          flat.push(rlon, rlat); lastLon = rlon; lastLat = rlat;
        }
        if (flat.length >= 6) {
          // Les grands bâtiments complexes peuvent avoir des dizaines de milliers de points :
          // on échantillonne le contour (≤ 100 points) pour garder un rendu 3D fluide et un JSON léger.
          const nPts = flat.length / 2;
          if (nPts > 100) {
            const step = Math.ceil(nPts / 100);
            const slim = [];
            for (let k = 0; k < nPts; k += step) slim.push(flat[k * 2], flat[k * 2 + 1]);
            if (slim.length >= 6) rings.push(slim);
          } else rings.push(flat);
        }
      }
      if (!rings.length) continue;
      // Ignore les multipolygones géants/aberrants (ex. « bâtiment » de 5 790 anneaux) : on garde les bâtiments normaux.
      let totalRingPts = 0;
      for (const r of rings) totalRingPts += r.length / 2;
      if (rings.length > 24 || totalRingPts > 600) continue;
      const hRaw = Number(p.render_height);
      const mhRaw = Number(p.render_min_height);
      const h = Number.isFinite(hRaw) && hRaw > 0 ? Math.min(220, Math.max(3, hRaw)) : 5;
      const mh = Number.isFinite(mhRaw) && mhRaw > 0 ? Math.min(h - 1, mhRaw) : 0;
      result.buildings.push({ h: Math.round(h * 10) / 10, mh: Math.round(mh * 10) / 10, rings });
      added++;
    }
  }
  const addLabel = (p, anchor, extent, kind, cls) => {
    const name = featureName(p);
    if (!name || name.length < 2 || name.length > 80 || !anchor) return;
    const [lon, lat] = tileToLonLat(tx, ty, z, anchor.x, anchor.y, extent);
    result.labels.push({ name, lon: round6(lon), lat: round6(lat), cls, kind });
  };
  const tn = tile.layers.transportation_name;
  if (tn) {
    for (let i = 0; i < tn.length; i++) {
      const f = tn.feature(i); const p = f.properties;
      if (p.subclass === 'junction' || p.brunnel === 'tunnel' || !NAME_ROAD_CLASSES.has(p.class)) continue;
      addLabel(p, featureAnchor(f), tn.extent, 'road', p.class);
    }
  }
  const wn = tile.layers.water_name;
  if (wn) {
    for (let i = 0; i < wn.length; i++) {
      const f = wn.feature(i); const p = f.properties;
      addLabel(p, featureAnchor(f), wn.extent, 'water', p.class || 'water');
    }
  }
  tileFeatureCache.set(key, result);
  if (tileFeatureCache.size > TILE_CACHE_MAX) tileFeatureCache.delete(tileFeatureCache.keys().next().value);
  return result;
}

async function buildDetail(root, z, bbox) {
  const range = tileRange(bbox, z);
  if (range.count === 0) return { zoom: z, bbox, roads: {}, railways: {}, paths: {}, bridges: {}, waterways: {}, water: [], buildings: [], labels: [], stats: { tiles: 0, cached: 0, downloaded: 0, missing: 0 } };
  if (range.count > MAX_TILES) { const err = new Error(`emprise trop grande pour le détail z${z} (${range.count} tuiles, max ${MAX_TILES})`); err.status = 400; throw err; }
  const jobs = [];
  for (let y = range.y0; y <= range.y1; y++) for (let x = range.x0; x <= range.x1; x++) jobs.push({ x, y });
  const locs = new Array(jobs.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(8, jobs.length) }, async () => {
    while (cursor < jobs.length) {
      const i = cursor++; const { x, y } = jobs[i];
      locs[i] = await ensureTile(root, z, x, y).catch(() => ({ file: null, cached: false, failed: true }));
    }
  });
  await Promise.all(workers);
  let cached = 0, downloaded = 0, missing = 0;
  const roads = {}, railways = {}, paths = {}, bridges = {}, waterways = {}, labelMap = new Map();
  const water = [];
  const buildings = [];
  for (let i = 0; i < jobs.length; i++) {
    const loc = locs[i]; const { x, y } = jobs[i];
    if (!loc || !loc.file) { missing++; continue; }
    if (loc.cached) cached++; else downloaded++;
    const decoded = decodeTile(loc.file, z, x, y);
    for (const [cls, lines] of Object.entries(decoded.roads)) (roads[cls] ??= []).push(...lines);
    for (const [cls, lines] of Object.entries(decoded.railways)) (railways[cls] ??= []).push(...lines);
    for (const [cls, lines] of Object.entries(decoded.paths)) (paths[cls] ??= []).push(...lines);
    for (const [cls, lines] of Object.entries(decoded.bridges)) (bridges[cls] ??= []).push(...lines);
    for (const [cls, lines] of Object.entries(decoded.waterways)) (waterways[cls] ??= []).push(...lines);
    for (const poly of decoded.water) water.push(poly);
    for (const b of decoded.buildings) { if (buildings.length < 20000) buildings.push(b); }
    for (const l of decoded.labels) {
      const key = `${l.kind}|${l.name}|${l.lon.toFixed(4)}|${l.lat.toFixed(4)}`;
      if (!labelMap.has(key)) labelMap.set(key, l);
    }
  }
  const labels = [...labelMap.values()].slice(0, 2500);
  const countLines = (obj) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, v.length]));
  return { zoom: z, bbox, roads, railways, paths, bridges, waterways, water, buildings, labels, stats: { tiles: jobs.length, cached, downloaded, missing, roadLines: countLines(roads), railLines: countLines(railways), pathLines: countLines(paths), bridgeLines: countLines(bridges), waterwayLines: countLines(waterways), waterPolygons: water.length, buildings: buildings.length, labels: labels.length } };
}

/**
 * Gère /api/detail?z=13&bbox=... : renvoie les rues locales, ruisseaux et libellés pour la zone demandée.
 * Retourne true si la requête a été traitée.
 */
export async function handleDetailApi(req, res, urlObj, root) {
  if (urlObj.pathname !== '/api/detail') return false;
  const json = (status, body) => {
    if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  if (req.method !== 'GET' && req.method !== 'HEAD') { json(405, { error: 'méthode non autorisée' }); return true; }
  const z = Number(urlObj.searchParams.get('z'));
  if (!VALID_ZOOMS.has(z)) { json(400, { error: 'z doit valoir 12, 13 ou 14' }); return true; }
  const bbox = parseBBox(urlObj.searchParams.get('bbox'));
  if (!bbox) { json(400, { error: 'bbox invalide (attendu : ouest,sud,est,nord en degrés)' }); return true; }
  try {
    const bboxKey = `${bbox.west.toFixed(6)},${bbox.south.toFixed(6)},${bbox.east.toFixed(6)},${bbox.north.toFixed(6)}`;
    const key = `${z}|${bboxKey}`;
    let payload = resultCache.get(key);
    let hit = Boolean(payload);
    if (payload) {
      resultCache.delete(key);
      resultCache.set(key, payload);
    } else {
      const result = await buildDetail(root, z, bbox);
      payload = Buffer.from(JSON.stringify(result));
      resultCache.set(key, payload);
      if (resultCache.size > RESULT_CACHE_MAX) resultCache.delete(resultCache.keys().next().value);
      hit = false;
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': payload.length, 'Cache-Control': 'private, max-age=3600', 'X-HyperMap-Cache': hit ? 'hit' : 'miss' });
    res.end(req.method === 'HEAD' ? undefined : payload);
  } catch (err) {
    console.warn(`[detail] ${err.message}`);
    json(err.status || 502, { error: err.message });
  }
  return true;
}
