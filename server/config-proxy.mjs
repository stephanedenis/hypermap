// Configuration locale des clés API : lecture des statuts (jamais des valeurs) et écriture
// dans .env (fichier local ignoré par Git, permissions 600). Les clés restent côté serveur.
import fs from 'node:fs';
import path from 'node:path';

export const KEY_DEFS = [
  {
    id: 'REALTYAPI_KEY',
    label: 'RealtyAPI',
    description: 'Clé API RealtyAPI (annonces Centris.ca / Realtor.ca). Sans clé, le plugin RealtyAPI reste visible mais n’interroge aucun service.',
    url: 'https://www.realtyapi.io/',
  },
  {
    id: 'FIRMS_MAP_KEY',
    label: 'NASA FIRMS',
    description: 'Clé MAP_KEY NASA FIRMS (détections de feux actifs, plugin God’s Eye View). Optionnelle ; sans clé, la couche feux reste vide.',
    url: 'https://firms.modaps.eosdis.nasa.gov/api/map_key/',
  },
];
const ALLOWED = new Set(KEY_DEFS.map((k) => k.id));

export function isAllowedKey(id) { return ALLOWED.has(String(id || '')); }

export function validateKeyValue(value) {
  if (typeof value !== 'string') throw Object.assign(new Error('valeur de clé invalide'), { status: 400 });
  const v = value.trim();
  if (v.length > 400) throw Object.assign(new Error('clé trop longue (400 caractères max)'), { status: 400 });
  if (/[\r\n\0]/.test(v)) throw Object.assign(new Error('caractères de contrôle interdits dans une clé'), { status: 400 });
  return v;
}

/** Lit les clés présentes dans un fichier .env (noms uniquement, jamais utilisé pour exposer les valeurs). */
export function readEnvFileKeys(file) {
  const out = new Set();
  if (!fs.existsSync(file)) return out;
  let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch { return out; }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const val = m[2].trim().replace(/^['"]|['"]$/g, '');
    if (val) out.add(m[1]);
  }
  return out;
}

/** Met à jour ou supprime une clé dans le fichier .env en préservant les autres lignes/commentaires. */
export function updateEnvFile(file, key, value) {
  if (!ALLOWED.has(key)) throw Object.assign(new Error('clé non prise en charge'), { status: 400 });
  const clean = validateKeyValue(value);
  const exists = fs.existsSync(file);
  const lines = exists ? fs.readFileSync(file, 'utf8').split(/\r?\n/) : [];
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const re = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`);
  let found = false;
  const next = [];
  for (const line of lines) {
    if (re.test(line)) {
      found = true;
      if (clean) next.push(`${key}=${clean}`);
      // si clean est vide, on retire la ligne (clé effacée)
    } else next.push(line);
  }
  if (!found && clean) next.push(`${key}=${clean}`);
  const content = next.join('\n') + (next.length ? '\n' : '');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  try { fs.chmodSync(tmp, 0o600); } catch { /* best effort */ }
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
}

export async function handleConfigApi(req, res, urlObj, root) {
  if (!urlObj.pathname.startsWith('/api/config/')) return false;
  const send = (status, body) => {
    const payload = Buffer.from(JSON.stringify(body));
    if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': payload.length, 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : payload);
  };
  // Défense en profondeur : les mutations de configuration ne doivent jamais venir d'un site tiers.
  const site = String(req.headers['sec-fetch-site'] || '');
  const origin = String(req.headers.origin || '');
  const host = String(req.headers.host || '');
  if (site === 'cross-site' || (origin && host && !origin.endsWith(`://${host}`))) { send(403, { error: 'requêtes cross-origin refusées' }); return true; }
  const envFile = path.join(root, '.env');
  if (urlObj.pathname === '/api/config/keys' && (req.method === 'GET' || req.method === 'HEAD')) {
    const fromFile = readEnvFileKeys(envFile);
    send(200, {
      keys: KEY_DEFS.map((k) => ({
        id: k.id, label: k.label, description: k.description, url: k.url,
        configured: Boolean(process.env[k.id]),
        source: process.env[k.id] ? (fromFile.has(k.id) ? 'file' : 'env') : null,
      })),
      file: '.env',
    });
    return true;
  }
  if (urlObj.pathname === '/api/config/keys' && req.method === 'POST') {
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 8192) { send(413, { error: 'requête trop volumineuse' }); return true; }
    }
    let parsed;
    try { parsed = JSON.parse(body || '{}'); } catch { send(400, { error: 'JSON invalide' }); return true; }
    const id = String(parsed.id || '');
    if (!ALLOWED.has(id)) { send(400, { error: 'clé non prise en charge' }); return true; }
    let value;
    try { value = validateKeyValue(parsed.value ?? ''); } catch (err) { send(err.status || 400, { error: err.message }); return true; }
    try {
      updateEnvFile(envFile, id, value);
      if (value) process.env[id] = value; else delete process.env[id];
      const fromFile = readEnvFileKeys(envFile);
      send(200, { ok: true, key: { id, configured: Boolean(process.env[id]), source: process.env[id] ? (fromFile.has(id) ? 'file' : 'env') : null }, keys: KEY_DEFS.map((k) => ({ id: k.id, label: k.label, description: k.description, url: k.url, configured: Boolean(process.env[k.id]), source: process.env[k.id] ? (fromFile.has(k.id) ? 'file' : 'env') : null })), file: '.env' });
    } catch (err) {
      send(err.status || 500, { error: err.message || 'écriture de .env impossible' });
    }
    return true;
  }
  send(404, { error: 'route inconnue (GET/POST /api/config/keys)' });
  return true;
}
