// Proxy local pour les fonctionnalités « God's Eye View » (inspirées de gods-eye-view, MIT) :
// vols ADS-B (adsb.lol), séismes (USGS), satellites (CelesTrak), feux NASA FIRMS (clé optionnelle).
// Cache mémoire + disque (cache/gev), délais/quotas raisonnables, aucune donnée sensible.
import fs from 'node:fs';
import path from 'node:path';
import { cacheDir } from './cache-store.mjs';

const UA = 'HyperMap/0.1 (+https://github.com/stephanedenis/hypermap)';
const mem = new Map(); // key -> { at, data, ttl }
const inflight = new Map();
let lastFirmsAt = 0;

function json(res, status, body, extra = {}) {
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': payload.length, 'Cache-Control': 'no-store', ...extra });
  res.end(payload);
}
async function fetchJson(url, timeoutMs = 12000, headers = {}) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
function cached(key, ttl, loader) {
  const hit = mem.get(key);
  if (hit && Date.now() - hit.at < hit.ttl) return Promise.resolve({ data: hit.data, cached: true, at: hit.at });
  if (inflight.has(key)) return inflight.get(key).then((r) => ({ ...r, cached: true }));
  const p = (async () => {
    const data = await loader();
    const at = Date.now();
    mem.set(key, { at, data, ttl });
    if (mem.size > 80) mem.delete(mem.keys().next().value);
    return { data, cached: false, at };
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}
function readDiskJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}
function writeDiskJson(file, value) {
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(value)); fs.renameSync(tmp, file); } catch { /* cache best-effort */ }
}
function diskCached(root, name, ttl, loader, offline = false) {
  const file = path.join(cacheDir(root, 'gev'), name);
  const memHit = mem.get(`disk:${name}`);
  const disk = readDiskJson(file);
  if (offline) {
    // Hors-ligne : réponse immédiate depuis la mémoire ou le disque, même périmée, sans appel amont.
    if (memHit?.data) return Promise.resolve({ data: memHit.data, cached: true, stale: true, offline: true, at: memHit.at });
    if (disk && disk.data) return Promise.resolve({ data: disk.data, cached: true, stale: true, offline: true, at: disk.at });
    return Promise.reject(Object.assign(new Error('hors-ligne : aucune donnée en cache pour cette couche'), { status: 503 }));
  }
  if (memHit && Date.now() - memHit.at < ttl) return Promise.resolve({ data: memHit.data, cached: true, at: memHit.at });
  if (disk && Date.now() - Number(disk.at || 0) < ttl && disk.data) {
    mem.set(`disk:${name}`, { at: disk.at, data: disk.data, ttl });
    return Promise.resolve({ data: disk.data, cached: true, at: disk.at });
  }
  return loader().then((data) => {
    const at = Date.now();
    writeDiskJson(file, { at, data });
    mem.set(`disk:${name}`, { at, data, ttl });
    return { data, cached: false, at };
  }).catch((err) => {
    if (disk && disk.data) return { data: disk.data, cached: true, stale: true, at: disk.at };
    if (memHit?.data) return { data: memHit.data, cached: true, stale: true, at: memHit.at };
    throw err;
  });
}

function normalizeAdsb(payload) {
  const ac = Array.isArray(payload?.ac) ? payload.ac : (Array.isArray(payload) ? payload : []);
  const out = [];
  for (const a of ac) {
    if (!Number.isFinite(a?.lat) || !Number.isFinite(a?.lon)) continue;
    const altFt = Number(a.alt_baro ?? a.alt_geom);
    const altM = Number.isFinite(altFt) ? altFt * 0.3048 : null;
    const gs = Number(a.gs);
    out.push({
      hex: String(a.hex || ''), callsign: String(a.flight || '').trim(), type: String(a.t || a.type || ''),
      lat: a.lat, lon: a.lon, altM, kmh: Number.isFinite(gs) ? gs * 1.852 : null,
      track: Number.isFinite(Number(a.track)) ? Number(a.track) : null, military: Boolean(a.mil || a.dbFlags === 1),
    });
  }
  return out;
}
async function getFlights(root, lat, lon, distNm, offline = false) {
  // adsb.lol attend un rayon en milles nautiques (max 250), point arrondi à 2 décimales pour mutualiser le cache.
  const la = Math.round(lat * 100) / 100, lo = Math.round(lon * 100) / 100, d = Math.max(10, Math.min(250, Math.round(distNm || 150)));
  const url = `https://api.adsb.lol/v2/lat/${la}/lon/${lo}/dist/${d}`;
  return diskCached(root, `flights-${la}_${lo}_${d}.json`, 14000, async () => ({ fetchedAt: new Date().toISOString(), aircraft: normalizeAdsb(await fetchJson(url, 12000)) }), offline);
}
async function getMilitary(root, offline = false) {
  return diskCached(root, 'mil.json', 18000, async () => ({ fetchedAt: new Date().toISOString(), aircraft: (normalizeAdsb(await fetchJson('https://api.adsb.lol/v2/mil', 15000))).map((a) => ({ ...a, military: true })) }), offline);
}
async function getQuakes(root, offline = false) {
  return diskCached(root, 'quakes.json', 300000, async () => {
    const j = await fetchJson('https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson', 12000);
    const features = Array.isArray(j?.features) ? j.features : [];
    return {
      fetchedAt: new Date().toISOString(),
      quakes: features.map((f) => ({
        id: f.id, mag: Number(f.properties?.mag) || 0, place: String(f.properties?.place || ''),
        time: Number(f.properties?.time) || 0, lon: f.geometry?.coordinates?.[0], lat: f.geometry?.coordinates?.[1], depthKm: f.geometry?.coordinates?.[2],
      })).filter((q) => Number.isFinite(q.lon) && Number.isFinite(q.lat)),
    };
  }, offline);
}
async function getSatellites(root, offline = false) {
  return diskCached(root, 'celestrak-active.json', 2 * 3600_000, async () => {
    const url = 'https://celestrak.org/NORAD/elements/gp.php?GROUP=active&FORMAT=tle';
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`CelesTrak HTTP ${res.status}`);
    const text = await res.text();
    const lines = text.split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.length > 0);
    const satellites = [];
    for (let i = 0; i + 2 < lines.length; i += 3) {
      const name = lines[i].trim(); const l1 = lines[i + 1], l2 = lines[i + 2];
      if (!l1.startsWith('1 ') || !l2.startsWith('2 ')) continue;
      const norad = l1.slice(2, 7).trim();
      if (satellites.length >= 900) break;
      satellites.push({ name, norad, l1, l2 });
    }
    return { fetchedAt: new Date().toISOString(), source: 'CelesTrak (Dr. T.S. Kelso)', satellites };
  }, offline);
}
function parseCsvLine(line) { return line.split(',').map((s) => s.replace(/^"|"$/g, '').trim()); }
async function getFires(root, region, offline = false) {
  const file = path.join(cacheDir(root, 'gev'), 'firms.json');
  const disk = readDiskJson(file);
  if (disk && Array.isArray(disk.data?.fires)) {
    if (offline) return { data: disk.data, cached: true, stale: true, offline: true, at: disk.at };
    if (Date.now() - Number(disk.at || 0) < 30 * 60_000) return { data: disk.data, cached: true, at: disk.at };
  }
  if (offline) throw Object.assign(new Error('hors-ligne : aucune donnée de feux en cache'), { status: 503 });
  const key = String(process.env.FIRMS_MAP_KEY || '').trim();
  if (!key) { const err = new Error('FIRMS_MAP_KEY non configurée'); err.code = 'no_key'; throw err; }
  if (Date.now() - lastFirmsAt < 6000) { if (disk?.data) return { data: disk.data, cached: true, stale: true, at: disk.at }; throw new Error('FIRMS trop sollicité'); }
  lastFirmsAt = Date.now();
  const b = region?.bbox || { west: -80.5, south: 43.5, east: -62, north: 51 };
  const area = `${b.west},${b.south},${b.east},${b.north}`;
  const sources = ['VIIRS_NOAA20_NRT', 'VIIRS_NOAA21_NRT', 'VIIRS_SNPP_NRT'];
  const fires = [];
  for (const src of sources) {
    try {
      const url = `https://firms.modaps.eosdis.nasa.gov/api/area/csv/${encodeURIComponent(key)}/${src}/${area}/1`;
      const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
      if (!res.ok) continue;
      const text = await res.text();
      const rows = text.split(/\r?\n/).filter(Boolean);
      if (!rows.length || !/latitude/i.test(rows[0])) continue;
      const head = parseCsvLine(rows[0]);
      const idx = (n) => head.findIndex((h) => h.toLowerCase() === n.toLowerCase());
      const iLat = idx('latitude'), iLon = idx('longitude'), iDate = idx('acq_date'), iTime = idx('acq_time'), iConf = idx('confidence'), iBright = idx('bright_ti4');
      for (let i = 1; i < rows.length; i++) {
        const c = parseCsvLine(rows[i]);
        const lat = Number(c[iLat]), lon = Number(c[iLon]);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
        fires.push({ lat, lon, date: c[iDate] || '', time: c[iTime] || '', confidence: c[iConf] || '', brightness: Number(c[iBright]) || null, source: src });
      }
    } catch { /* source partielle ignorée */ }
  }
  if (!fires.length) { if (disk?.data) return { data: disk.data, cached: true, stale: true, at: disk.at }; throw new Error('FIRMS: aucune détection'); }
  const data = { fetchedAt: new Date().toISOString(), count: fires.length, fires };
  writeDiskJson(file, { at: Date.now(), data });
  return { data, cached: false, at: Date.now() };
}

export async function handleGevApi(req, res, urlObj, root) {
  if (!urlObj.pathname.startsWith('/api/gev/')) return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') { json(res, 405, { error: 'méthode non autorisée' }); return true; }
  const route = urlObj.pathname.slice('/api/gev/'.length);
  const offline = urlObj.searchParams.get('offline') === '1';
  try {
    let result;
    if (route === 'flights') {
      const lat = Number(urlObj.searchParams.get('lat')), lon = Number(urlObj.searchParams.get('lon'));
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) { json(res, 400, { error: 'lat/lon invalides' }); return true; }
      result = await getFlights(root, lat, lon, Number(urlObj.searchParams.get('dist')) || 150, offline);
    } else if (route === 'mil') {
      result = await getMilitary(root, offline);
    } else if (route === 'quakes') {
      result = await getQuakes(root, offline);
    } else if (route === 'satellites') {
      result = await getSatellites(root, offline);
    } else if (route === 'fires') {
      const region = readDiskJson(path.join(root, 'data/manifest.json'))?.region || null;
      result = await getFires(root, region, offline);
    } else { json(res, 404, { error: 'route inconnue' }); return true; }
    json(res, 200, { ...result.data, cached: result.cached, ...(result.stale ? { stale: true } : {}), ...(result.offline ? { offline: true } : {}), fetchedAt: result.data?.fetchedAt || new Date(result.at).toISOString() }, { 'X-HyperMap-Cache': result.cached ? (result.stale ? 'stale' : 'hit') : 'miss' });
  } catch (err) {
    const status = err?.code === 'no_key' ? 503 : 502;
    json(res, status, { error: err?.message || 'amont indisponible', ...(err?.code === 'no_key' ? { noKey: true } : {}) });
  }
  return true;
}
