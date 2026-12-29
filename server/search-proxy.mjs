// Recherche intelligente : index local (villes/villages, rues, lacs/rivières, montagnes/collines) + adresses
// géocodées via Nominatim (OpenStreetMap), avec cache disque dans cache/search pour un usage hors-ligne.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { cacheDir } from './cache-store.mjs';

const UA = 'HyperMap/0.1 (+https://github.com/stephanedenis/hypermap)';
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
const ABBREV = {
  st: 'saint', ste: 'sainte', boul: 'boulevard', bd: 'boulevard', blvd: 'boulevard', av: 'avenue', ave: 'avenue',
  ch: 'chemin', rte: 'route', aut: 'autoroute', mt: 'mont', mtl: 'montreal', qc: 'quebec', jct: 'jonction',
  n: 'nord', s: 'sud', e: 'est', o: 'ouest',
};
const PLACE_FR = { city: 'Ville', town: 'Municipalité', village: 'Village', hamlet: 'Hameau', locality: 'Lieu-dit', isolated_dwelling: 'Lieu-dit isolé' };
const PLACE_BOOST = { city: 55, town: 40, village: 26, hamlet: 14, locality: 6, isolated_dwelling: 4 };
const PLACE_ZOOM = { city: 28, town: 14, village: 8, hamlet: 5, locality: 4, isolated_dwelling: 3 };
const indexCache = new Map();
let lastNominatimAt = 0;

export function normalizeSearchText(input) {
  return String(input ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[’']/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function expandSearchTerms(input) {
  const raw = normalizeSearchText(input);
  const tokens = raw.split(' ').filter(Boolean).map((t) => ABBREV[t] || t);
  return { raw, tokens, expanded: tokens.join(' ') };
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 2) return 9;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/** Score de correspondance (nom déjà normalisé) : exact, préfixe, tous les mots, puis petite faute de frappe. */
export function scoreName(nameNorm, query) {
  if (!nameNorm || !query.tokens.length) return 0;
  const q = query.raw, ex = query.expanded;
  if (nameNorm === q || nameNorm === ex) return 1000;
  if (nameNorm.startsWith(q) || nameNorm.startsWith(ex)) return 720;
  const words = nameNorm.split(' ');
  let wordScore = 0;
  for (const t of query.tokens) {
    if (words.some((w) => w === t)) wordScore += 80;
    else if (words.some((w) => w.startsWith(t))) wordScore += 52;
    else if (t.length >= 3 && nameNorm.includes(t)) wordScore += 22;
    else {
      // tolérance : faute de frappe sur un mot assez long
      if (t.length >= 5 && words.some((w) => w.length >= 4 && levenshtein(t, w) <= (t.length >= 8 ? 2 : 1))) wordScore += 30;
      else return 0;
    }
  }
  let score = 280 + wordScore;
  if (nameNorm.includes(q) || nameNorm.includes(ex)) score += 70;
  if (words[0] === query.tokens[0] || words[0].startsWith(query.tokens[0])) score += 45;
  return score;
}

function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function buildIndex(root) {
  const topoFile = path.join(root, 'data/labels/toponyms.json');
  const streetsFile = path.join(root, 'data/labels/streets.json');
  const key = `${topoFile}:${fs.existsSync(topoFile) ? fs.statSync(topoFile).mtimeMs : 0}|${streetsFile}:${fs.existsSync(streetsFile) ? fs.statSync(streetsFile).mtimeMs : 0}`;
  if (indexCache.has(key)) return indexCache.get(key);
  const topo = readJson(topoFile, { places: [], peaks: [], water: [] });
  const streets = readJson(streetsFile, { labels: [] });
  const entries = [];

  for (const p of topo.places || []) {
    const norm = normalizeSearchText(p.name);
    if (!norm) continue;
    const pop = Number(p.population) || 0;
    entries.push({
      name: p.name, norm, kind: 'place', sub: PLACE_FR[p.cls] || 'Lieu', cls: p.cls,
      detail: pop > 0 ? `${PLACE_FR[p.cls] || 'Lieu'} · ${Math.round(pop).toLocaleString('fr-CA')} hab.` : (PLACE_FR[p.cls] || 'Lieu'),
      points: [{ lon: p.lon, lat: p.lat, w: 0 }],
      boost: (PLACE_BOOST[p.cls] || 0) + Math.min(35, Math.log10(pop + 1) * 12),
      zoomKm: PLACE_ZOOM[p.cls] || 8,
    });
  }

  // Rues : regroupées par nom normalisé (on choisira le point le plus proche de la vue courante).
  const streetMap = new Map();
  for (const r of streets.labels || []) {
    const norm = normalizeSearchText(r.name);
    if (!norm) continue;
    let e = streetMap.get(norm);
    if (!e) {
      e = {
        name: r.name, norm, kind: 'street', sub: 'Rue', cls: r.cls,
        detail: 'Rue / route', points: [], boost: r.cls === 'motorway' || r.cls === 'trunk' ? 12 : r.cls === 'primary' ? 8 : 4, zoomKm: 4.5,
      };
      streetMap.set(norm, e);
    }
    e.points.push({ lon: r.lon, lat: r.lat, w: 0 });
  }
  for (const e of streetMap.values()) {
    // sous-échantillonne les positions pour limiter la mémoire
    if (e.points.length > 80) e.points = e.points.filter((_, i) => i % Math.ceil(e.points.length / 80) === 0);
    entries.push(e);
  }

  // Eau : un résultat par nom + type (lac/rivière), point de meilleure importance.
  const waterMap = new Map();
  for (const w of topo.water || []) {
    const norm = normalizeSearchText(w.name);
    if (!norm) continue;
    const groupKey = `${w.kind}|${norm}`;
    let e = waterMap.get(groupKey);
    if (!e) {
      e = {
        name: w.name, norm, kind: 'water', wkind: w.kind, sub: w.kind === 'river' ? 'Rivière' : 'Lac / plan d’eau',
        detail: w.kind === 'river' ? 'Rivière' : (w.cls === 'pond' ? 'Étang' : w.cls === 'reservoir' ? 'Réservoir' : 'Lac'),
        points: [], boost: w.kind === 'river' ? 8 : 4, zoomKm: w.kind === 'river' ? 12 : 10,
      };
      waterMap.set(groupKey, e);
    }
    if (e.points.length < 24) e.points.push({ lon: w.lon, lat: w.lat, w: Number(w.score) || 0 });
  }
  for (const e of waterMap.values()) entries.push(e);

  // Montagnes et collines : par nom, on garde les points les plus élevés.
  const peakMap = new Map();
  for (const p of topo.peaks || []) {
    const norm = normalizeSearchText(p.name);
    if (!norm) continue;
    let e = peakMap.get(norm);
    if (!e) {
      e = {
        name: p.name, norm, kind: 'peak', sub: p.cls === 'hill' ? 'Colline' : 'Montagne', cls: p.cls,
        detail: p.ele > 0 ? `${p.cls === 'hill' ? 'Colline' : 'Montagne'} · ${Math.round(p.ele).toLocaleString('fr-CA')} m` : 'Montagne / colline',
        points: [], boost: 6, zoomKm: 12,
      };
      peakMap.set(norm, e);
    }
    e.points.push({ lon: p.lon, lat: p.lat, w: Number(p.ele) || 0 });
  }
  for (const e of peakMap.values()) {
    e.points.sort((a, b) => b.w - a.w);
    if (e.points.length > 12) e.points = e.points.slice(0, 12);
    entries.push(e);
  }

  const index = { entries };
  indexCache.set(key, index);
  return index;
}

function choosePoint(entry, lat, lon) {
  const pts = entry.points;
  if (!pts.length) return null;
  if (pts.length === 1 || !Number.isFinite(lat) || !Number.isFinite(lon)) return pts[0];
  if (entry.kind === 'water' || entry.kind === 'peak') {
    // Plus grand lac / sommet le plus élevé (comportement prévisible pour « Lac Saint-Jean », « Mont Tremblant »…).
    return pts.reduce((best, p) => (p.w > best.w ? p : best), pts[0]);
  }
  // Rues (et autres) : occurrence la plus proche de la vue courante.
  let best = pts[0], bestD = Infinity;
  const kx = 111.32 * Math.cos((lat * Math.PI) / 180), ky = 110.57;
  for (const p of pts) {
    const d = Math.hypot((p.lon - lon) * kx, (p.lat - lat) * ky);
    if (d < bestD) { bestD = d; best = p; }
  }
  return best;
}

export function searchLocal(root, q, lat = NaN, lon = NaN, limit = 8) {
  const query = expandSearchTerms(q);
  if (!query.tokens.length) return [];
  const index = buildIndex(root);
  const out = [];
  for (const e of index.entries) {
    const base = scoreName(e.norm, query);
    if (base <= 0) continue;
    const pt = choosePoint(e, lat, lon);
    if (!pt) continue;
    let score = base + e.boost;
    if (Number.isFinite(lat) && Number.isFinite(lon) && e.kind === 'place') {
      const dKm = Math.hypot((pt.lon - lon) * 111.32 * Math.cos((lat * Math.PI) / 180), (pt.lat - lat) * 110.57);
      if (dKm < 120) score += Math.max(0, 20 - dKm / 6);
    }
    out.push({
      id: `${e.kind}:${e.norm}:${e.wkind || e.cls || ''}`,
      name: e.name, kind: e.kind, sub: e.sub, detail: e.detail,
      lon: Math.round(pt.lon * 1e6) / 1e6, lat: Math.round(pt.lat * 1e6) / 1e6,
      zoomKm: e.zoomKm, source: 'local', score,
    });
  }
  out.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'fr'));
  // dédoublonne par nom+type (par sécurité)
  const seen = new Set();
  const results = [];
  for (const r of out) {
    const key = `${r.kind}|${normalizeSearchText(r.name)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(r);
    if (results.length >= limit) break;
  }
  return results;
}

function nominatimKind(item) {
  const type = String(item.type || ''), cat = String(item.category || ''), addrType = String(item.addresstype || '');
  if (/^(house_number|building|address)$/.test(type) || /^(house_number|building|address)$/.test(addrType) || cat === 'building') return { kind: 'address', sub: 'Adresse', zoomKm: 3.5 };
  if (type === 'road' || type === 'street' || type === 'residential' || addrType === 'road' || cat === 'highway') return { kind: 'street', sub: 'Rue', zoomKm: 4.5 };
  if (cat === 'natural' && /^(peak|hill|volcano|ridge)$/.test(type)) return { kind: 'peak', sub: type === 'hill' || type === 'ridge' ? 'Colline' : 'Montagne', zoomKm: 12 };
  if ((cat === 'natural' && /water/.test(type)) || ['water', 'lake', 'river', 'reservoir', 'bay', 'stream'].includes(type)) return { kind: 'water', sub: 'Eau', zoomKm: 10 };
  if (['city', 'town', 'village', 'hamlet', 'municipality', 'suburb', 'locality', 'quarter', 'neighbourhood'].includes(type) || ['city', 'town', 'village', 'hamlet', 'municipality', 'suburb', 'locality', 'quarter', 'neighbourhood'].includes(addrType) || cat === 'place') {
    const t = addrType || type;
    return { kind: 'place', sub: 'Lieu', zoomKm: t === 'city' ? 20 : ['town', 'municipality'].includes(t) ? 12 : 7 };
  }
  return { kind: 'place', sub: 'Lieu', zoomKm: 8 };
}

async function queryNominatim(root, q) {
  const norm = normalizeSearchText(q);
  const file = path.join(cacheDir(root, 'search'), `${crypto.createHash('sha1').update(norm).digest('hex')}.json`);
  if (fs.existsSync(file)) {
    try {
      const cached = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(cached.results)) return { results: cached.results, cached: true };
    } catch { /* refetch */ }
  }
  const wait = lastNominatimAt + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastNominatimAt = Date.now();
  const params = new URLSearchParams({
    q, format: 'jsonv2', addressdetails: '1', limit: '6', countrycodes: 'ca,us', 'accept-language': 'fr',
    viewbox: '-80.5,51.0,-62.0,43.5', bounded: '0',
  });
  const res = await fetch(`${NOMINATIM}?${params.toString()}`, {
    headers: { 'User-Agent': UA, Accept: 'application/json', 'Accept-Language': 'fr-CA,fr;q=0.9,en;q=0.5' },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`);
  const raw = await res.json();
  const results = (Array.isArray(raw) ? raw : []).map((item, i) => {
    const addr = item.address || {};
    const display = String(item.display_name || item.name || '');
    let cls = nominatimKind(item);
    let name = String(item.name || '').trim();
    if (addr.house_number && addr.road) {
      // Adresse postale : Nominatim renvoie category=place, type=house avec `name` vide.
      cls = { kind: 'address', sub: 'Adresse', zoomKm: 3.5 };
      name = `${addr.house_number} ${addr.road}`;
    } else if (!name || /^\d+[a-zA-Z]?$/.test(name)) {
      const firstPart = display.split(',')[0]?.trim() || '';
      name = firstPart || name || q;
    }
    return {
      id: `nominatim:${item.place_id || i}`,
      name, kind: cls.kind, sub: cls.sub, detail: display || cls.sub,
      lon: Number(item.lon), lat: Number(item.lat), zoomKm: cls.zoomKm, source: 'nominatim', rank: i,
    };
  }).filter((r) => Number.isFinite(r.lon) && Number.isFinite(r.lat));
  fs.writeFileSync(file, JSON.stringify({ query: q, fetchedAt: new Date().toISOString(), results }));
  return { results, cached: false };
}

/** Gère /api/search?q=…&lat=…&lon=…&online=0|1 */
export async function handleSearchApi(req, res, urlObj, root) {
  if (urlObj.pathname !== '/api/search') return false;
  const json = (status, body) => {
    if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : JSON.stringify(body));
  };
  if (req.method !== 'GET' && req.method !== 'HEAD') { json(405, { error: 'méthode non autorisée' }); return true; }
  const q = String(urlObj.searchParams.get('q') || '').trim().slice(0, 120);
  if (!q) { json(400, { error: 'requête vide' }); return true; }
  const lat = Number(urlObj.searchParams.get('lat')), lon = Number(urlObj.searchParams.get('lon'));
  const wantOnline = urlObj.searchParams.get('online') !== '0' && normalizeSearchText(q).length >= 3;
  const local = searchLocal(root, q, Number.isFinite(lat) ? lat : NaN, Number.isFinite(lon) ? lon : NaN, 8);
  let onlineResults = [];
  let online = null, cached = false, onlineError = null;
  if (wantOnline) {
    try {
      const r = await queryNominatim(root, q);
      onlineResults = r.results;
      online = true; cached = r.cached;
    } catch (err) {
      online = false; onlineError = err.message;
    }
  }
  // Fusion : les adresses en ligne passent devant pour une requête contenant des chiffres,
  // sinon les meilleurs résultats locaux restent prioritaires.
  const addressLike = /\d/.test(q);
  const mappedOnline = onlineResults.map((r) => ({ ...r, score: addressLike ? 900 - r.rank * 8 : 430 - r.rank * 6 }));
  const merged = [...local, ...mappedOnline];
  merged.sort((a, b) => b.score - a.score);
  const seen = new Set();
  const results = [];
  for (const r of merged) {
    const key = `${r.kind}|${normalizeSearchText(r.name)}|${Math.round(r.lat * 50)}|${Math.round(r.lon * 50)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const { score, rank, ...rest } = r;
    results.push(rest);
    if (results.length >= 10) break;
  }
  json(200, { query: q, results, localCount: local.length, online, cached, ...(onlineError ? { onlineError } : {}) });
  return true;
}
