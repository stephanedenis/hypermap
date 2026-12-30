// Signets HyperMap : stockage local (cache/bookmarks/bookmarks.json, ignoré par Git), CRUD, listes,
// import Google Takeout (Saved Places JSON/GeoJSON, KML, CSV) et export KML/GeoJSON/CSV/JSON.
// Aucune connexion au compte Google n'est effectuée : Google n'expose pas d'API publique pour les lieux
// enregistrés d'un compte ; l'utilisateur importe son export Takeout, édite localement et réexporte.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { cacheDir } from './cache-store.mjs';

const DEFAULT_LIST = 'Mes signets';
const MAX_BODY = 8 * 1024 * 1024;

function storeFile(root) { return path.join(cacheDir(root, 'bookmarks'), 'bookmarks.json'); }

export function emptyBookmarks() {
  return { version: 1, updatedAt: null, lists: [DEFAULT_LIST], bookmarks: [] };
}

export function loadBookmarks(root) {
  const file = storeFile(root);
  if (!fs.existsSync(file)) return emptyBookmarks();
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    const lists = Array.isArray(d.lists) ? d.lists.map(String).filter(Boolean) : [];
    const bookmarks = Array.isArray(d.bookmarks) ? d.bookmarks.filter((b) => b && typeof b === 'object') : [];
    for (const b of bookmarks) if (b.list && !lists.includes(b.list)) lists.push(String(b.list));
    if (!lists.includes(DEFAULT_LIST)) lists.unshift(DEFAULT_LIST);
    return { version: 1, updatedAt: d.updatedAt || null, lists: [...new Set(lists)], bookmarks };
  } catch {
    return emptyBookmarks();
  }
}

export function saveBookmarks(root, store) {
  const dir = cacheDir(root, 'bookmarks');
  fs.mkdirSync(dir, { recursive: true });
  store.version = 1;
  store.lists = [...new Set((store.lists || []).map((x) => String(x).trim()).filter(Boolean))];
  if (!store.lists.includes(DEFAULT_LIST)) store.lists.unshift(DEFAULT_LIST);
  store.updatedAt = new Date().toISOString();
  const tmp = path.join(dir, `.bookmarks.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2));
  fs.renameSync(tmp, path.join(dir, 'bookmarks.json'));
}

function num(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }

export function parseGoogleMapsUrl(url) {
  const s = String(url || '');
  if (!s) return null;
  const pats = [
    /@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/,
    /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/,
    /[?&](?:q|ll|query|center|destination)=(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/i,
    /\/place\/(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/,
  ];
  for (const re of pats) {
    const m = re.exec(s);
    if (m) { const lat = num(m[1]), lon = num(m[2]); if (lat != null && lon != null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { lat, lon }; }
  }
  return null;
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&')
    .trim();
}

function tag(block, name) {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, 'i').exec(block);
  if (!m) return '';
  return decodeEntities(m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
}
function rawTag(block, name) {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, 'i').exec(block);
  return m ? decodeEntities(m[1]) : '';
}

function parseKml(text) {
  const out = [];
  const re = /<Folder>\s*<name>([\s\S]*?)<\/name>|<\/Folder>|<Placemark[\s\S]*?<\/Placemark>/gi;
  const stack = [];
  let m;
  while ((m = re.exec(text))) {
    const tok = m[0];
    if (/^<Folder/i.test(tok)) {
      stack.push(decodeEntities(m[1] || '').replace(/<[^>]+>/g, '').trim());
    } else if (/^<\/Folder/i.test(tok)) {
      stack.pop();
    } else {
      const inner = tok;
      const name = tag(inner, 'name');
      const desc = tag(inner, 'description');
      let coordsText = rawTag(inner, 'coordinates');
      // Certains KML Google encodent les coordonnées dans une description HTML ou ExtendedData.
      const ext = {};
      for (const dm of inner.matchAll(/<Data\s+name="([^"]+)"[^>]*>\s*<value>([\s\S]*?)<\/value>/gi)) ext[dm[1]] = decodeEntities(dm[2].replace(/<[^>]+>/g, ''));
      if (!coordsText && desc) {
        const cm = /(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/.exec(desc);
        if (cm && Math.abs(Number(cm[1])) <= 90 && Math.abs(Number(cm[2])) <= 180) coordsText = `${cm[2]},${cm[1]}`;
      }
      let lat = null, lon = null;
      if (coordsText) {
        const parts = coordsText.trim().split(/\s+/)[0].split(',');
        const first = num(parts[0]), second = num(parts[1]);
        if (first != null && second != null) { lon = first; lat = second; }
      }
      if ((lat == null || lon == null) && (ext.lat != null || ext.latitude != null)) { lat = num(ext.lat ?? ext.latitude); lon = num(ext.lon ?? ext.lng ?? ext.longitude); }
      if (lat == null || lon == null) {
        const u = ext.url || ext.google_maps_url || (/https?:\/\/[^\s"'<>]+/i.exec(desc) || [])[0];
        const c = parseGoogleMapsUrl(u);
        if (c) { lat = c.lat; lon = c.lon; }
      }
      if (lat == null || lon == null || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
      const folder = [...stack].reverse().find(Boolean) || '';
      out.push({
        name: name || ext.title || `Lieu ${out.length + 1}`,
        note: ext.note || ext.description || desc || '',
        lon, lat,
        list: ext.list || folder || DEFAULT_LIST,
        address: ext.address || '', url: ext.url || ext.google_maps_url || '',
        googlePlaceId: ext.place_id || ext.google_place_id || '',
      });
    }
  }
  return out;
}

function parseCsv(text) {
  const rows = [];
  let row = [], field = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') inQ = false;
      else field += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',' || ch === ';' || ch === '\t') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (ch !== '\r') field += ch;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  if (!rows.length) return [];
  const header = rows[0].map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_'));
  const idx = (...names) => header.findIndex((h) => names.includes(h));
  const iName = idx('title', 'name', 'nom', 'place', 'libelle');
  const iNote = idx('note', 'notes', 'comment', 'commentaire', 'description');
  const iList = idx('list', 'liste', 'folder', 'dossier', 'category', 'categorie');
  const iAddr = idx('address', 'adresse');
  const iUrl = idx('url', 'link', 'lien', 'google_maps_url', 'maps_url');
  const iLat = idx('lat', 'latitude', 'y');
  const iLon = idx('lon', 'lng', 'longitude', 'x');
  const iCoord = idx('coordinates', 'coordonnees', 'coords');
  const out = [];
  for (const r of rows.slice(1)) {
    if (!r.some((x) => x.trim())) continue;
    let lat = iLat >= 0 ? num(r[iLat]) : null, lon = iLon >= 0 ? num(r[iLon]) : null;
    if ((lat == null || lon == null) && iCoord >= 0) {
      const m = /(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)/.exec(r[iCoord] || '');
      if (m) { lon = num(m[1]); lat = num(m[2]); if (lat != null && Math.abs(lat) > 90) [lat, lon] = [lon, lat]; }
    }
    const url = iUrl >= 0 ? (r[iUrl] || '').trim() : '';
    if (lat == null || lon == null) { const c = parseGoogleMapsUrl(url); if (c) { lat = c.lat; lon = c.lon; } }
    if (lat == null || lon == null || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const name = iName >= 0 ? (r[iName] || '').trim() : '';
    out.push({
      name: name || `Lieu ${out.length + 1}`,
      note: iNote >= 0 ? (r[iNote] || '').trim() : '',
      lon, lat,
      list: iList >= 0 ? (r[iList] || '').trim() || DEFAULT_LIST : DEFAULT_LIST,
      address: iAddr >= 0 ? (r[iAddr] || '').trim() : '', url,
      googlePlaceId: '',
    });
  }
  return out;
}

function fromGenericObject(o, lists) {
  if (!o || typeof o !== 'object') return null;
  const props = o.properties && typeof o.properties === 'object' ? o.properties : o;
  let lat = num(props.lat ?? props.latitude ?? props.y ?? props.location?.lat ?? props.location?.latitude);
  let lon = num(props.lon ?? props.lng ?? props.longitude ?? props.x ?? props.location?.lng ?? props.location?.lon ?? props.location?.longitude);
  const coords = o.geometry?.coordinates ?? props.coordinates ?? props.coords;
  if ((lat == null || lon == null) && Array.isArray(coords) && coords.length >= 2) {
    if (typeof coords[0] === 'number') { lon = num(coords[0]); lat = num(coords[1]); }
    else if (Array.isArray(coords[0]) && Array.isArray(coords[0][0])) { lon = num(coords[0][0][0]); lat = num(coords[0][0][1]); }
  }
  const url = String(props.google_maps_url ?? props.url ?? props.link ?? o.google_maps_url ?? '');
  if (lat == null || lon == null) { const c = parseGoogleMapsUrl(url); if (c) { lat = c.lat; lon = c.lon; } }
  if (lat == null || lon == null || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const name = String(props.name ?? props.title ?? props.label ?? props.nom ?? '').trim();
  const list = String(props.list ?? props.list_name ?? props.folder ?? props.category ?? props.liste ?? '').trim() || (Array.isArray(lists) && lists.find((l) => String(l).toLowerCase() === 'saved') ? 'Saved' : DEFAULT_LIST);
  return {
    name: name || `Lieu ${Date.now() % 100000}`,
    note: String(props.note ?? props.notes ?? props.comment ?? props.commentaire ?? props.description ?? '').trim(),
    lon, lat,
    list,
    address: String(props.address ?? props.adresse ?? props.formatted_address ?? '').trim(),
    url,
    googlePlaceId: String(props.place_id ?? props.google_place_id ?? o.id ?? '').trim(),
  };
}

export function parseImport(text, filename = '') {
  const lower = String(filename || '').toLowerCase();
  const trimmed = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!trimmed) throw Object.assign(new Error('fichier vide'), { status: 400 });
  let places = [], format = 'unknown';
  if (trimmed.startsWith('{') || trimmed.startsWith('[') || lower.endsWith('.json') || lower.endsWith('.geojson')) {
    let j;
    try { j = JSON.parse(trimmed); } catch { throw Object.assign(new Error('JSON invalide'), { status: 400 }); }
    format = 'geojson';
    if (j && j.type === 'FeatureCollection' && Array.isArray(j.features)) {
      places = j.features.map((f) => fromGenericObject(f, j.lists || [])).filter(Boolean);
    } else if (j && j.type === 'Feature') {
      const p = fromGenericObject(j); places = p ? [p] : [];
    } else if (Array.isArray(j)) {
      format = 'saved-places-json';
      places = j.map((o) => fromGenericObject(o)).filter(Boolean);
    } else if (j && typeof j === 'object') {
      format = 'saved-places-json';
      const arr = Array.isArray(j.bookmarks) ? j.bookmarks : Array.isArray(j.places) ? j.places : Array.isArray(j.items) ? j.items : Array.isArray(j.features) ? j.features : null;
      if (arr) places = arr.map((o) => fromGenericObject(o, j.lists)).filter(Boolean);
      else { const p = fromGenericObject(j); if (p) places = [p]; }
    }
  } else if (trimmed.startsWith('<') || /<kml[\s>]/i.test(trimmed)) {
    format = 'kml';
    places = parseKml(trimmed);
  } else {
    format = 'csv';
    places = parseCsv(trimmed);
  }
  const skipped = Math.max(0, (format === 'kml' || format === 'csv' || format === 'geojson') ? 0 : 0);
  return { format, places, skipped };
}

function bookmarkFromPlace(p, source) {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    name: String(p.name || 'Lieu').slice(0, 200),
    note: String(p.note || '').slice(0, 2000),
    list: String(p.list || DEFAULT_LIST).slice(0, 120) || DEFAULT_LIST,
    lon: Number(p.lon), lat: Number(p.lat),
    address: String(p.address || '').slice(0, 300),
    url: String(p.url || '').slice(0, 800),
    googlePlaceId: String(p.googlePlaceId || ''),
    source: source || 'local',
    view: p.view && typeof p.view === 'object' ? p.view : undefined,
    createdAt: now,
    updatedAt: now,
  };
}

function cleanInput(body, existing = null) {
  const name = body.name != null ? String(body.name).trim().slice(0, 200) : existing?.name;
  if (!name) throw Object.assign(new Error('nom requis'), { status: 400 });
  const lon = body.lon != null ? Number(body.lon) : existing?.lon;
  const lat = body.lat != null ? Number(body.lat) : existing?.lat;
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90) throw Object.assign(new Error('coordonnées invalides (lon, lat)'), { status: 400 });
  const b = {
    ...(existing || {}),
    id: existing?.id || crypto.randomUUID(),
    name,
    note: body.note != null ? String(body.note).slice(0, 2000) : existing?.note || '',
    list: body.list != null ? String(body.list).trim().slice(0, 120) || DEFAULT_LIST : existing?.list || DEFAULT_LIST,
    lon, lat,
    address: body.address != null ? String(body.address).slice(0, 300) : existing?.address || '',
    url: body.url != null ? String(body.url).slice(0, 800) : existing?.url || '',
    googlePlaceId: body.googlePlaceId != null ? String(body.googlePlaceId).slice(0, 200) : existing?.googlePlaceId || '',
    source: body.source || existing?.source || 'local',
    view: body.view !== undefined ? body.view : existing?.view,
    createdAt: existing?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  return b;
}

export function exportKml(store) {
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const groups = new Map();
  for (const b of store.bookmarks) {
    const list = b.list || DEFAULT_LIST;
    if (!groups.has(list)) groups.set(list, []);
    groups.get(list).push(b);
  }
  const folders = [...groups.entries()].map(([list, items]) => {
    const pms = items.map((b) => {
      const desc = [b.note, b.address, b.url].filter(Boolean).join('\n');
      const data = [
        `<Data name="list"><value>${esc(b.list)}</value></Data>`,
        `<Data name="source"><value>${esc(b.source || 'local')}</value></Data>`,
        b.url ? `<Data name="url"><value>${esc(b.url)}</value></Data>` : '',
        b.googlePlaceId ? `<Data name="place_id"><value>${esc(b.googlePlaceId)}</value></Data>` : '',
        b.view ? `<Data name="view"><value>${esc(JSON.stringify(b.view))}</value></Data>` : '',
      ].filter(Boolean).join('');
      return `    <Placemark>\n      <name>${esc(b.name)}</name>\n      ${desc ? `<description>${esc(desc)}</description>` : ''}\n      <ExtendedData>${data}</ExtendedData>\n      <Point><coordinates>${b.lon},${b.lat},0</coordinates></Point>\n    </Placemark>`;
    }).join('\n');
    return `  <Folder>\n    <name>${esc(list)}</name>\n${pms}\n  </Folder>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n<Document>\n  <name>Signets HyperMap${store.updatedAt ? ` — ${esc(store.updatedAt)}` : ''}</name>\n${folders}\n</Document>\n</kml>\n`;
}

export function exportGeoJson(store) {
  return JSON.stringify({
    type: 'FeatureCollection',
    name: 'Signets HyperMap',
    updatedAt: store.updatedAt,
    lists: store.lists,
    features: store.bookmarks.map((b) => ({
      type: 'Feature',
      id: b.id,
      geometry: { type: 'Point', coordinates: [b.lon, b.lat] },
      properties: { name: b.name, note: b.note, list: b.list, address: b.address, url: b.url, source: b.source, googlePlaceId: b.googlePlaceId, view: b.view, createdAt: b.createdAt, updatedAt: b.updatedAt },
    })),
  }, null, 2);
}

export function exportCsv(store) {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const header = ['Title', 'List', 'Latitude', 'Longitude', 'Note', 'Address', 'URL', 'Source', 'GooglePlaceId', 'Dist', 'Yaw', 'Pitch', 'Exag'];
  const rows = store.bookmarks.map((b) => [b.name, b.list, b.lat, b.lon, b.note, b.address, b.url, b.source, b.googlePlaceId, b.view?.dist ?? '', b.view?.yaw ?? '', b.view?.pitch ?? '', b.view?.exag ?? ''].map(q).join(','));
  return [header.join(','), ...rows].join('\n') + '\n';
}

function send(res, status, body, extra = {}) {
  const payload = Buffer.from(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': payload.length, 'Cache-Control': 'no-store', ...extra });
  res.end(payload);
}
async function readBody(req) {
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('corps trop volumineux (8 Mo max)'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function handleBookmarksApi(req, res, urlObj, root) {
  if (!urlObj.pathname.startsWith('/api/bookmarks')) return false;
  const site = String(req.headers['sec-fetch-site'] || '');
  const origin = String(req.headers.origin || '');
  const host = String(req.headers.host || '');
  if (site === 'cross-site' || (origin && host && !origin.endsWith(`://${host}`))) { send(res, 403, { error: 'requêtes cross-origin refusées' }); return true; }
  const p = urlObj.pathname;
  try {
    if (p === '/api/bookmarks' && (req.method === 'GET' || req.method === 'HEAD')) {
      const store = loadBookmarks(root);
      send(res, 200, store);
      return true;
    }
    if (p === '/api/bookmarks/export' && (req.method === 'GET' || req.method === 'HEAD')) {
      const store = loadBookmarks(root);
      const fmt = (urlObj.searchParams.get('format') || 'kml').toLowerCase();
      if (fmt === 'kml') { send(res, 200, exportKml(store), { 'Content-Type': 'application/vnd.google-earth.kml+xml; charset=utf-8', 'Content-Disposition': 'attachment; filename="hypermap-signets.kml"' }); return true; }
      if (fmt === 'geojson' || fmt === 'json') { send(res, 200, exportGeoJson(store), { 'Content-Type': 'application/geo+json; charset=utf-8', 'Content-Disposition': 'attachment; filename="hypermap-signets.geojson"' }); return true; }
      if (fmt === 'csv') { send(res, 200, exportCsv(store), { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="hypermap-signets.csv"' }); return true; }
      send(res, 400, { error: 'format attendu : kml, geojson ou csv' }); return true;
    }
    if (p === '/api/bookmarks/import' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req) || '{}');
      const text = String(body.content ?? body.text ?? '');
      const parsed = parseImport(text, String(body.filename || ''));
      const store = loadBookmarks(root);
      const replace = body.mode === 'replace';
      if (replace) { store.bookmarks = []; store.lists = [DEFAULT_LIST]; }
      let imported = 0, updated = 0, skipped = 0;
      for (const place of parsed.places) {
        const existing = store.bookmarks.find((b) => (place.googlePlaceId && b.googlePlaceId && b.googlePlaceId === place.googlePlaceId)
          || (b.source === 'google-takeout' && b.name.trim().toLowerCase() === place.name.trim().toLowerCase() && Math.abs(b.lon - place.lon) < 1e-4 && Math.abs(b.lat - place.lat) < 1e-4));
        if (existing) {
          if (body.updateExisting !== false) {
            existing.note = place.note || existing.note;
            existing.address = place.address || existing.address;
            existing.url = place.url || existing.url;
            existing.list = place.list || existing.list;
            existing.updatedAt = new Date().toISOString();
            updated++;
          } else skipped++;
        } else {
          store.bookmarks.push(bookmarkFromPlace(place, 'google-takeout'));
          imported++;
        }
      }
      for (const place of parsed.places) if (place.list && !store.lists.includes(place.list)) store.lists.push(place.list);
      saveBookmarks(root, store);
      send(res, 200, { ok: true, format: parsed.format, imported, updated, skipped, total: store.bookmarks.length, lists: store.lists });
      return true;
    }
    if (p === '/api/bookmarks' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req) || '{}');
      const store = loadBookmarks(root);
      const b = cleanInput(body);
      store.bookmarks.push(b);
      if (!store.lists.includes(b.list)) store.lists.push(b.list);
      saveBookmarks(root, store);
      send(res, 201, { bookmark: b, lists: store.lists });
      return true;
    }
    if (p === '/api/bookmarks/lists') {
      const body = req.method === 'POST' || req.method === 'PUT' ? JSON.parse(await readBody(req) || '{}') : {};
      const store = loadBookmarks(root);
      if (req.method === 'POST') {
        const name = String(body.name || '').trim().slice(0, 120);
        if (!name) { send(res, 400, { error: 'nom de liste requis' }); return true; }
        if (!store.lists.includes(name)) store.lists.push(name);
        saveBookmarks(root, store); send(res, 201, { lists: store.lists }); return true;
      }
      if (req.method === 'PUT') {
        const oldName = String(body.oldName || '').trim(), newName = String(body.newName || '').trim().slice(0, 120);
        if (!oldName || !newName) { send(res, 400, { error: 'oldName et newName requis' }); return true; }
        store.lists = store.lists.map((l) => (l === oldName ? newName : l));
        for (const b of store.bookmarks) if (b.list === oldName) b.list = newName;
        store.lists = [...new Set(store.lists)]; saveBookmarks(root, store); send(res, 200, { lists: store.lists }); return true;
      }
      if (req.method === 'DELETE') {
        const name = String(urlObj.searchParams.get('name') || '').trim();
        if (!name || name === DEFAULT_LIST) { send(res, 400, { error: 'liste par défaut ou nom manquant' }); return true; }
        store.lists = store.lists.filter((l) => l !== name);
        for (const b of store.bookmarks) if (b.list === name) b.list = DEFAULT_LIST;
        saveBookmarks(root, store); send(res, 200, { lists: store.lists }); return true;
      }
    }
    const m = /^\/api\/bookmarks\/([^/]+)$/.exec(p);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const store = loadBookmarks(root);
      const idx = store.bookmarks.findIndex((b) => b.id === id);
      if (idx < 0) { send(res, 404, { error: 'signet introuvable' }); return true; }
      if (req.method === 'PUT' || req.method === 'PATCH') {
        const body = JSON.parse(await readBody(req) || '{}');
        const b = cleanInput(body, store.bookmarks[idx]);
        store.bookmarks[idx] = b;
        if (!store.lists.includes(b.list)) store.lists.push(b.list);
        saveBookmarks(root, store); send(res, 200, { bookmark: b, lists: store.lists }); return true;
      }
      if (req.method === 'DELETE') {
        store.bookmarks.splice(idx, 1);
        saveBookmarks(root, store); send(res, 200, { ok: true, total: store.bookmarks.length }); return true;
      }
    }
    send(res, 404, { error: 'route inconnue' });
  } catch (err) {
    send(res, err.status || 400, { error: err.message || String(err) });
  }
  return true;
}
