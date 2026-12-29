// Proxy local sécurisé pour RealtyAPI (plugin immobilier Centris.ca / Realtor.ca).
// La clé REALTYAPI_KEY reste côté serveur (en-tête x-realtyapi-key), jamais exposée au navigateur,
// jamais journalisée ni mise en cache. Réponses mises en cache disque/mémoire pour économiser les crédits.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { cacheDir } from './cache-store.mjs';

const UA = 'HyperMap/0.1 (+https://github.com/stephanedenis/hypermap)';
const PROVIDERS = {
  centris: { id: 'centris', label: 'Centris.ca', base: 'https://centris.realtyapi.io', maxRadiusKm: 50, maxResults: 60, defaultResults: 40, types: new Set(['House', 'Condo', 'Loft', 'Plex', 'Duplex', 'Triplex', 'Quadruplex', 'Quintuplex', 'Intergenerational', 'Mobile Home', 'Cottage', 'Lot', 'Multi-Family', 'Office', 'Industrial', 'Commercial', 'Business', 'Accommodation', 'Agricultural']), searchTypes: new Set(['For_Sale', 'For_Rent']) },
  realtorca: { id: 'realtorca', label: 'Realtor.ca', base: 'https://realtorca.realtyapi.io', maxRadiusKm: 80, maxResults: 200, defaultResults: 80, types: new Set(['Residential', 'Recreational', 'Condo', 'Agriculture', 'Parking', 'VacantLand', 'Business', 'MultiFamily', 'Retail', 'Industrial', 'Office', 'Hospitality', 'Institutional']), searchTypes: new Set(['For_Sale', 'For_Rent', 'Sold']) },
};
// Types génériques exposés par le plugin → types par fournisseur.
const TYPE_MAP = {
  centris: { House: 'House', Condo: 'Condo', Plex: 'Plex', Lot: 'Lot', Commercial: 'Commercial' },
  realtorca: { House: 'Residential', Condo: 'Condo', Plex: 'MultiFamily', Lot: 'VacantLand', Commercial: 'Commercial' },
};
const mem = new Map();
const inflight = new Map();
function envNumber(name, fallback) { const n = Number(process.env[name]); return Number.isFinite(n) && n > 0 ? n : fallback; }
// TTL généreux pour limiter les crédits ; rafraîchissement manuel possible (refresh=1).
const SEARCH_TTL_MS = envNumber('REALTYAPI_SEARCH_TTL_MIN', 360) * 60_000; // 6 h par défaut
const DETAIL_TTL_MS = envNumber('REALTYAPI_DETAIL_TTL_HOURS', 168) * 3600_000; // 7 jours par défaut
const CENTRIS_ENRICH_MAX = 6; // Centris search ne renvoie pas de coordonnées : détails pour les N premières annonces
let lastUpstreamAt = 0;

export function realtyKey() {
  return String(process.env.REALTYAPI_KEY || process.env.REALTY_API_KEY || '').trim();
}

function json(res, status, body, extra = {}) {
  const payload = Buffer.from(JSON.stringify(body));
  if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': payload.length, 'Cache-Control': 'no-store', ...extra });
  res.end(payload);
}
function readDiskJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
function writeDiskJson(file, value) {
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(value)); fs.renameSync(tmp, file); } catch { /* cache best-effort */ }
}
function cacheFile(root, kind, key) {
  return path.join(cacheDir(root, 'realty'), `${kind}-${crypto.createHash('sha1').update(key).digest('hex')}.json`);
}

/** Construit la requête amont (pure, testable) pour une recherche par coordonnées. */
export function buildRealtySearchRequest(input, providerId = 'centris') {
  const provider = PROVIDERS[providerId];
  if (!provider) throw Object.assign(new Error('fournisseur inconnu'), { status: 400 });
  if (input.lat == null || input.lon == null || String(input.lat).trim() === '' || String(input.lon).trim() === '') throw Object.assign(new Error('lat et lon sont requis'), { status: 400 });
  const lat = Number(input.lat), lon = Number(input.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw Object.assign(new Error('lat/lon invalides'), { status: 400 });
  const radiusKmRaw = Number(input.radiusKm);
  const radiusKm = Number.isFinite(radiusKmRaw) ? Math.min(provider.maxRadiusKm, Math.max(0.5, radiusKmRaw)) : 3;
  const resultCount = Number.isFinite(Number(input.resultCount)) ? Math.min(provider.maxResults, Math.max(1, Math.round(Number(input.resultCount)))) : provider.defaultResults;
  const searchType = provider.searchTypes.has(input.searchType) ? input.searchType : 'For_Sale';
  const params = new URLSearchParams();
  params.set('latitude', lat.toFixed(6));
  params.set('longitude', lon.toFixed(6));
  params.set('page', '1');
  params.set('resultCount', String(resultCount));
  params.set('searchType', searchType);
  if (providerId === 'centris') {
    params.set('radius', String(Math.round(radiusKm * 10) / 10));
    params.set('category', input.category === 'Commercial' ? 'Commercial' : 'Residential');
  } else {
    // Realtor.ca attend un rayon en milles (0.1–50).
    params.set('radius', String(Math.min(50, Math.max(0.1, Math.round((radiusKm / 1.609344) * 10) / 10))));
  }
  const genericType = String(input.propertyType || '');
  const mappedType = TYPE_MAP[providerId]?.[genericType] || (provider.types.has(genericType) ? genericType : '');
  if (mappedType) params.set('propertyType', mappedType);
  const beds = String(input.bedrooms || '');
  if (/^\d\+?$/.test(beds)) { params.set(providerId === 'centris' ? 'bedrooms' : 'beds', beds); }
  const priceRange = String(input.priceRange || input.maxPrice || '');
  if (/^(min|max):\d+(,(min|max):\d+)?$/.test(priceRange)) params.set('priceRange', priceRange);
  const url = `${provider.base}/search/bycoordinates?${params.toString()}`;
  return { provider, providerId, url, query: Object.fromEntries(params.entries()), radiusKm, resultCount, searchType };
}

/** Construit la requête de détails (pure). */
export function buildRealtyDetailsRequest(providerId, id) {
  const provider = PROVIDERS[providerId];
  if (!provider) throw Object.assign(new Error('fournisseur inconnu'), { status: 400 });
  const clean = String(id || '').trim();
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(clean)) throw Object.assign(new Error('identifiant invalide'), { status: 400 });
  const url = `${provider.base}/details/byid?${new URLSearchParams({ id: clean }).toString()}`;
  return { provider, providerId, url, id: clean };
}

function getPath(obj, paths) {
  for (const p of paths) {
    let cur = obj;
    for (const part of p.split('.')) {
      if (cur == null) break;
      cur = Array.isArray(cur) && /^\d+$/.test(part) ? cur[Number(part)] : cur[part];
    }
    if (cur !== undefined && cur !== null && cur !== '') return cur;
  }
  return undefined;
}
function asText(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number') return String(v);
  if (typeof v === 'object') return String(v.name || v.title || v.formattedAddress || v.address || v.value || '').trim();
  return '';
}
function asNumber(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const cleaned = v.replace(/[$\s\u00a0]/g, '').replace(/,/g, '.');
    const n = Number(cleaned.replace(/[^0-9.+-]/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}
function firstPhoto(v) {
  if (!v) return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) { for (const p of v) { const u = typeof p === 'string' ? p : (p?.url || p?.href || p?.src || p?.medium || p?.large); if (u) return String(u); } return ''; }
  if (typeof v === 'object') return String(v.url || v.href || v.src || v.large || v.medium || '');
  return '';
}

/** Normalise une annonce brute (formats Centris.ca / Realtor.ca variables) vers une forme commune. */
export function normalizeRealtyListing(item, providerId = 'centris') {
  if (!item || typeof item !== 'object') return null;
  const addressRaw = getPath(item, ['address', 'fullAddress', 'formattedAddress', 'propertyAddress', 'Address', 'location.address', 'location.formattedAddress']);
  let address = '';
  let cityFromAddress = '';
  if (typeof addressRaw === 'string') address = addressRaw.trim();
  else if (addressRaw && typeof addressRaw === 'object') {
    const line1 = asText(getPath(addressRaw, ['line1', 'street', 'streetAddress', 'address', 'line', 'full']));
    const line2 = asText(getPath(addressRaw, ['line2', 'unit', 'suite', 'apt', 'apartment']));
    address = [line1, line2].filter(Boolean).join(' ');
    const full = asText(addressRaw.full);
    if (full) {
      // Realtor.ca : "3K - 730 Rue Rose-de-Lima|Montréal (Le Sud-Ouest), Quebec H4C2L8"
      const [streetPart, restPart = ''] = full.split('|');
      address = streetPart.trim();
      cityFromAddress = restPart.split(',')[0]?.trim() || '';
    }
  }
  const city = asText(getPath(item, ['city', 'City', 'address.city', 'address.locality', 'location.city', 'municipality'])) || cityFromAddress;
  const postalCode = asText(getPath(item, ['postalCode', 'postal_code', 'zipCode', 'address.postalCode', 'address.postcode', 'location.postalCode']));
  const province = asText(getPath(item, ['province', 'state', 'address.province', 'address.state', 'location.province']));
  const price = asNumber(getPath(item, ['priceUnformatted', 'price', 'listPrice', 'Price', 'priceRaw', 'askingPrice', 'price.value', 'price.amount']));
  const geo = getPath(item, ['location', 'coordinates', 'geo', 'position']);
  let lat = asNumber(getPath(item, ['latitude', 'lat', 'Latitude', 'address.latitude', 'location.latitude', 'location.lat', 'geo.latitude', 'coordinates.latitude', 'coordinates.lat']));
  let lon = asNumber(getPath(item, ['longitude', 'lon', 'lng', 'Longitude', 'address.longitude', 'location.longitude', 'location.lon', 'location.lng', 'geo.longitude', 'coordinates.longitude', 'coordinates.lon', 'coordinates.lng']));
  if ((lat == null || lon == null) && Array.isArray(geo) && geo.length >= 2 && typeof geo[0] === 'number' && typeof geo[1] === 'number') {
    // GeoJSON [lon, lat] ou [lat, lon] selon le fournisseur
    if (providerId === 'realtorca') { lon = geo[0]; lat = geo[1]; } else { lat = geo[0]; lon = geo[1]; }
  }
  // GeoJSON Point { type:'Point', coordinates:[lon,lat] }
  if ((lat == null || lon == null) && geo && geo.type === 'Point' && Array.isArray(geo.coordinates)) { lon = Number(geo.coordinates[0]); lat = Number(geo.coordinates[1]); }
  const id = asText(getPath(item, ['id', 'Id', 'ID', 'centrisId', 'listingId', 'mlsNumber', 'MLSNumber', 'propertyId', 'ListingKey', 'listingId']));
  const bedrooms = asNumber(getPath(item, ['bedrooms', 'bedroomsTotal', 'BedroomsTotal', 'bedroomsCount', 'Bedrooms', 'rooms.bedrooms', 'building.bedrooms']));
  const bathrooms = asNumber(getPath(item, ['bathrooms', 'bathroomsTotal', 'BathroomsTotalInteger', 'bathroomsCount', 'Bathrooms', 'bathroomsTotalInterior', 'building.bathroomTotal']));
  const areaRaw = getPath(item, ['livingArea', 'livingAreaSqft', 'livingAreaSqFt', 'buildingArea', 'squareFeet', 'sqft', 'size', 'Area', 'buildingAreaTotal', 'building.sizeInterior', 'building.floorAreaMeasurements.0.Area']);
  const livingArea = asNumber(areaRaw);
  const areaText = String(areaRaw ?? '');
  const livingAreaUnit = asText(getPath(item, ['livingAreaUnit', 'areaUnit', 'sizeUnit'])) || (/m2|m²|sqm/i.test(areaText) ? 'sqm' : 'sqft');
  const propertyType = asText(getPath(item, ['propertyType', 'PropertyType', 'PropertySubType', 'type', 'category', 'property.type', 'building.type']));
  const url = asText(getPath(item, ['urlFr', 'url', 'listingUrl', 'link', 'permalink', 'canonicalUrl', 'detailUrl', 'ListingURL']));
  const photo = firstPhoto(getPath(item, ['photo', 'mainPhoto', 'image', 'imageUrl', 'photoUrl', 'photos', 'images', 'media', 'Media']));
  const broker = asText(getPath(item, ['broker', 'brokerage', 'brokerageName', 'brokerName', 'agent', 'agentName', 'advertiser.name', 'organization.name', 'office.name', 'agents.0.name']));
  return {
    id, provider: providerId, address: address || [city, province].filter(Boolean).join(', ') || `${providerId} #${id}`,
    city, province, postalCode, price, currency: 'CAD', propertyType, bedrooms, bathrooms, livingArea, livingAreaUnit,
    lat: lat != null && Number.isFinite(lat) ? lat : null, lon: lon != null && Number.isFinite(lon) ? lon : null,
    url, photo, broker,
  };
}

function extractArray(root) {
  if (Array.isArray(root)) return root;
  const candidates = [root?.searchResults, root?.results, root?.listings, root?.properties, root?.items, root?.data?.searchResults, root?.data?.results, root?.data?.listings, root?.data?.properties, root?.data, root?.detail ? [root.detail] : null];
  for (const c of candidates) if (Array.isArray(c)) return c;
  return [];
}

/** Normalise une réponse de recherche (pure). */
export function normalizeRealtySearch(root, providerId = 'centris', keepWithoutCoords = false) {
  const arr = extractArray(root);
  const listings = [];
  let withoutCoords = 0;
  for (const item of arr) {
    const l = normalizeRealtyListing(item, providerId);
    if (!l) continue;
    if (l.lat == null || l.lon == null) {
      withoutCoords++;
      if (!keepWithoutCoords) continue;
    }
    listings.push(l);
  }
  const total = asNumber(getPath(root, ['total', 'count', 'totalCount', 'totalResults', 'resultCount', 'data.total', 'data.count']));
  const nextPage = getPath(root, ['nextPage', 'hasNextPage', 'data.nextPage']);
  return { listings, withoutCoords, total: total != null ? total : listings.length, nextPage: typeof nextPage === 'boolean' ? nextPage : Boolean(nextPage) };
}

function summarizeDetails(raw, providerId, id) {
  const root = raw?.detail && typeof raw.detail === 'object' && !Array.isArray(raw.detail) ? { ...raw, ...raw.detail } : (raw && typeof raw === 'object' ? raw : {});
  const item = Array.isArray(root) ? root[0] : root;
  const listing = normalizeRealtyListing(item, providerId) || { id, provider: providerId };
  const description = asText(getPath(item, ['description', 'Description', 'publicRemarks', 'remarks', 'details.description', 'descriptionFr', 'description_fr', 'moreInformation']));
  const photosRaw = getPath(item, ['photos', 'images', 'media', 'gallery', 'Photos']);
  const photos = [];
  if (Array.isArray(photosRaw)) {
    for (const p of photosRaw.slice(0, 8)) { const u = firstPhoto(p); if (/^https?:\/\//i.test(u)) photos.push(u); }
  } else if (typeof photosRaw === 'string' && /^https?:\/\//i.test(photosRaw)) photos.push(photosRaw);
  const extras = [];
  const visit = (obj, prefix = '', depth = 0) => {
    if (!obj || typeof obj !== 'object' || depth > 2 || extras.length >= 40) return;
    for (const [k, v] of Object.entries(obj)) {
      if (['photos', 'images', 'media', 'gallery', 'searchResults', 'results'].includes(k)) continue;
      if (v == null || v === '') continue;
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        const key = prefix ? `${prefix}.${k}` : k;
        if (!['id', 'provider'].includes(k)) extras.push({ key, value: String(v).slice(0, 240) });
      } else if (Array.isArray(v)) {
        if (v.length && v.every((x) => typeof x === 'string' || typeof x === 'number')) extras.push({ key: prefix ? `${prefix}.${k}` : k, value: v.slice(0, 8).join(', ').slice(0, 240) });
      } else if (depth < 2) visit(v, prefix ? `${prefix}.${k}` : k, depth + 1);
    }
  };
  visit(item);
  return { ...listing, id: listing.id || id, description, photos, extras };
}

async function upstreamFetch(requestUrl, key, timeoutMs = 16000) {
  // Espacement minimal entre appels amont (courtoisie + économie de crédits).
  const wait = lastUpstreamAt + 250 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastUpstreamAt = Date.now();
  const res = await fetch(requestUrl, { headers: { 'x-realtyapi-key': key, Accept: 'application/json', 'User-Agent': UA }, signal: AbortSignal.timeout(timeoutMs) });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  const creditsLimit = Number(res.headers.get('x-credits-limit'));
  const creditsRemaining = Number(res.headers.get('x-credits-remaining'));
  if (!res.ok) {
    const err = new Error(res.status === 401 ? 'Clé RealtyAPI invalide ou refusée' : res.status === 402 ? 'Crédits RealtyAPI épuisés' : res.status === 403 ? 'Accès RealtyAPI refusé' : res.status === 429 ? 'Limite RealtyAPI atteinte' : `Service RealtyAPI indisponible (HTTP ${res.status})`);
    err.status = res.status === 401 ? 401 : res.status === 402 || res.status === 403 || res.status === 429 ? 402 : 502;
    err.upstreamStatus = res.status;
    throw err;
  }
  return { data, credits: { limit: Number.isFinite(creditsLimit) ? creditsLimit : null, remaining: Number.isFinite(creditsRemaining) ? creditsRemaining : null } };
}

async function cachedCall(root, kind, cacheKey, ttlMs, loader, force = false, offline = false) {
  const hit = offline ? mem.get(cacheKey) : (force ? undefined : mem.get(cacheKey));
  const file = cacheFile(root, kind, cacheKey);
  const disk = readDiskJson(file);
  if (offline) {
    // Hors-ligne : servir immédiatement le cache disque/mémoire, même périmé, sans aucune requête amont.
    if (hit && hit.value) return { ...hit.value, cached: true, stale: true, offline: true, at: hit.at };
    if (disk && disk.value) return { ...disk.value, cached: true, stale: true, offline: true, at: disk.at };
    throw Object.assign(new Error('hors-ligne : aucune donnée RealtyAPI en cache pour cette recherche'), { status: 503, offline: true });
  }
  if (hit && Date.now() - hit.at < ttlMs) return { ...hit.value, cached: true, at: hit.at };
  if (!force && inflight.has(cacheKey)) return { ...(await inflight.get(cacheKey)), cached: true };
  if (!force && disk && Date.now() - Number(disk.at || 0) < ttlMs && disk.value) return { ...disk.value, cached: true, at: disk.at };
  const p = (async () => {
    try {
      const value = await loader();
      const at = Date.now();
      mem.set(cacheKey, { at, value });
      if (mem.size > 120) mem.delete(mem.keys().next().value);
      writeDiskJson(file, { at, value });
      return { ...value, cached: false, at };
    } catch (err) {
      if (disk && disk.value && err.status !== 401 && !['no_key'].includes(err.code)) return { ...disk.value, cached: true, stale: true, at: disk.at };
      throw err;
    }
  })().finally(() => inflight.delete(cacheKey));
  inflight.set(cacheKey, p);
  return p;
}

export async function handleRealtyApi(req, res, urlObj, root) {
  if (!urlObj.pathname.startsWith('/api/realty')) return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') { json(res, 405, { error: 'méthode non autorisée' }); return true; }
  const route = urlObj.pathname.slice('/api/realty'.length);
  const key = realtyKey();
  if (route === '/status') {
    json(res, 200, {
      configured: Boolean(key), providers: Object.keys(PROVIDERS), labels: Object.fromEntries(Object.entries(PROVIDERS).map(([k, v]) => [k, v.label])),
      attribution: 'Données RealtyAPI (non officiel, non affilié à Centris.ca ni Realtor.ca) — clé requise, crédits par appel, usage selon les conditions RealtyAPI.',
      cache: `cache/realty (recherches ${Math.round(SEARCH_TTL_MS / 60000)} min, détails ${Math.round(DETAIL_TTL_MS / 3600000)} h ; servis hors-ligne même périmés)`, pricing: 'recherche = 1 crédit, détails = 1 crédit (cache évite les appels répétés)',
    });
    return true;
  }
  if (!key) { json(res, 503, { error: 'Clé RealtyAPI non configurée côté serveur (REALTYAPI_KEY dans .env)', noKey: true }); return true; }
  try {
    if (route === '/search') {
      const providerId = String(urlObj.searchParams.get('provider') || 'centris');
      const reqObj = buildRealtySearchRequest({
        lat: urlObj.searchParams.get('lat'), lon: urlObj.searchParams.get('lon'), radiusKm: urlObj.searchParams.get('radiusKm'),
        resultCount: urlObj.searchParams.get('resultCount'), searchType: urlObj.searchParams.get('searchType'),
        propertyType: urlObj.searchParams.get('propertyType'), bedrooms: urlObj.searchParams.get('bedrooms'), priceRange: urlObj.searchParams.get('priceRange'),
        category: urlObj.searchParams.get('category'),
      }, providerId);
      const cacheKey = `search:${providerId}:${JSON.stringify(reqObj.query)}`;
      const out = await cachedCall(root, 'search', cacheKey, SEARCH_TTL_MS, async () => {
        const up = await upstreamFetch(reqObj.url, key);
        const norm = normalizeRealtySearch(up.data, providerId, providerId === 'centris');
        let enriched = 0;
        let credits = up.credits;
        if (providerId === 'centris' && norm.listings.length && norm.listings.some((l) => l.lat == null || l.lon == null)) {
          // Centris.ca ne fournit pas les coordonnées dans les résultats de recherche : on récupère les
          // détails (1 crédit chacun, cache 60 min) pour les CENTRIS_ENRICH_MAX premières annonces.
          let nextIndex = 0;
          const worker = async () => {
            for (;;) {
              const i = nextIndex++;
              if (i >= norm.listings.length || i >= CENTRIS_ENRICH_MAX) return;
              const item = norm.listings[i];
              if (item.lat != null && item.lon != null) continue;
              if (!item.id) continue;
              try {
                const dreq = buildRealtyDetailsRequest('centris', item.id);
                const cell = await cachedCall(root, 'details', `details:centris:${item.id}`, DETAIL_TTL_MS, async () => {
                  const dup = await upstreamFetch(dreq.url, key);
                  return { provider: 'centris', providerLabel: dreq.provider.label, credits: dup.credits, details: summarizeDetails(dup.data, 'centris', dreq.id) };
                });
                const det = cell.details || {};
                if (det.lat != null && det.lon != null) { item.lat = det.lat; item.lon = det.lon; }
                if (det.address) item.address = det.address;
                if (det.city && !item.city) item.city = det.city;
                if (det.price != null) item.price = det.price;
                if (det.livingArea != null && item.livingArea == null) { item.livingArea = det.livingArea; item.livingAreaUnit = det.livingAreaUnit; }
                if (det.broker && !item.broker) item.broker = det.broker;
                if (cell.credits && Number.isFinite(cell.credits.remaining)) credits = { ...(credits || {}), ...cell.credits };
                enriched++;
              } catch { /* fiche détail indisponible : annonce conservée sans position */ }
            }
          };
          await Promise.all([worker(), worker(), worker()]);
          // Ne garder que les annonces géolocalisées après enrichissement (les autres restent comptées).
          const placed = norm.listings.filter((l) => l.lat != null && l.lon != null);
          norm.withoutCoords = norm.listings.length - placed.length;
          norm.listings = placed;
        }
        return { provider: providerId, providerLabel: reqObj.provider.label, query: reqObj.query, credits, enriched, ...norm };
      }, urlObj.searchParams.get('refresh') === '1', urlObj.searchParams.get('offline') === '1');
      json(res, 200, { ...out, provider: providerId, providerLabel: reqObj.provider.label, fetchedAt: new Date(out.at).toISOString(), cached: Boolean(out.cached) }, { 'X-HyperMap-Cache': out.cached ? (out.stale ? 'stale' : 'hit') : 'miss' });
    } else if (route === '/details') {
      const providerId = String(urlObj.searchParams.get('provider') || 'centris');
      const reqObj = buildRealtyDetailsRequest(providerId, urlObj.searchParams.get('id'));
      const cacheKey = `details:${providerId}:${reqObj.id}`;
      const out = await cachedCall(root, 'details', cacheKey, DETAIL_TTL_MS, async () => {
        const up = await upstreamFetch(reqObj.url, key);
        return { provider: providerId, providerLabel: reqObj.provider.label, credits: up.credits, details: summarizeDetails(up.data, providerId, reqObj.id) };
      }, urlObj.searchParams.get('refresh') === '1', urlObj.searchParams.get('offline') === '1');
      json(res, 200, { ...out, provider: providerId, providerLabel: reqObj.provider.label, fetchedAt: new Date(out.at).toISOString(), cached: Boolean(out.cached) });
    } else {
      json(res, 404, { error: 'route inconnue (utiliser /api/realty/search ou /api/realty/details)' });
    }
  } catch (err) {
    json(res, Number(err?.status) || 502, { error: err?.message || 'Service RealtyAPI indisponible', ...(err?.upstreamStatus ? { upstreamStatus: err.upstreamStatus } : {}) });
  }
  return true;
}
