#!/usr/bin/env node
// Serveur local HyperMap : dist/ (application compilée), data/ (données locales), plugins/ (extensions).
// Aucune dépendance npm : http natif, cache mémoire pour les assets compressés, support Range.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { handleOverlayApi } from './overlay-proxy.mjs';
import { handleDetailApi } from './detail-proxy.mjs';
import { handleSearchApi } from './search-proxy.mjs';
import { handleGevApi } from './gev-proxy.mjs';
import { handleRealtyApi } from './realty-proxy.mjs';
import { handleConfigApi } from './config-proxy.mjs';
import { handleBookmarksApi } from './bookmarks.mjs';
import { loadDotEnv } from './env.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
loadDotEnv(ROOT);
const DIST = path.join(ROOT, 'dist');
const DATA = path.join(ROOT, 'data');
const PLUGINS = path.join(ROOT, 'plugins');
const args = process.argv.slice(2);
const argValue = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
const PORT = Number(argValue('port', process.env.PORT || 4173));
const HOST = argValue('host', process.env.HYPERMAP_HOST || '127.0.0.1');
const OPEN = args.includes('--open');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.hmpk': 'application/octet-stream', '.bin': 'application/octet-stream', '.f16': 'application/octet-stream',
  '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.map', '.svg', '.txt']);
const gzipCache = new Map();

if (!fs.existsSync(path.join(DIST, 'index.html'))) {
  console.error('dist/ est absent. Lancez « npm run build » avant « npm start ».');
  process.exit(1);
}
if (!fs.existsSync(path.join(DATA, 'manifest.json'))) {
  console.error('data/manifest.json est absent. Lancez « npm run data:build » (voir README).');
  process.exit(1);
}

function listPlugins() {
  const out = [];
  if (!fs.existsSync(PLUGINS)) return out;
  for (const dir of fs.readdirSync(PLUGINS, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const manifestFile = path.join(PLUGINS, dir.name, 'hypermap.plugin.json');
    if (!fs.existsSync(manifestFile)) continue;
    try {
      const m = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
      const entry = String(m.entry || 'index.js').replace(/^\.\//, '');
      if (entry.includes('..') || path.isAbsolute(entry)) continue;
      out.push({ id: m.id || dir.name, name: m.name || dir.name, description: m.description || '', version: m.version || '0.0.0', entry: `/plugins/${dir.name}/${entry}`, dir: dir.name });
    } catch (err) { console.warn('[hypermap] manifeste de plugin invalide:', manifestFile, err.message); }
  }
  out.sort((a, b) => a.id.localeCompare(b.id));
  return out;
}

function safeJoin(base, urlPath) {
  const decoded = decodeURIComponent(urlPath.split('?')[0]);
  const file = path.resolve(base, `.${decoded}`);
  if (file !== path.resolve(base) && !file.startsWith(path.resolve(base) + path.sep)) return null;
  return file;
}

function sendJson(res, status, body) {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': data.length, 'Cache-Control': 'no-store' });
  res.end(data);
}

function serveFile(req, res, file, { cacheControl = 'no-cache', allowGzip = false } = {}) {
  let stat;
  try { stat = fs.statSync(file); } catch { return false; }
  if (!stat.isFile()) return false;
  const ext = path.extname(file).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const headers = {
    'Content-Type': type, 'Cache-Control': cacheControl, 'ETag': etag, 'Last-Modified': stat.mtime.toUTCString(),
    'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff',
  };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return true; }
  const acceptGzip = allowGzip && COMPRESSIBLE.has(ext) && /\bgzip\b/.test(String(req.headers['accept-encoding'] || '')) && stat.size > 1024;
  if (acceptGzip) {
    const key = `${file}:${stat.mtimeMs}:${stat.size}`;
    let gz = gzipCache.get(key);
    if (!gz) {
      gz = zlib.gzipSync(fs.readFileSync(file), { level: 6 });
      if (gzipCache.size > 64) gzipCache.delete(gzipCache.keys().next().value);
      gzipCache.set(key, gz);
    }
    headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = gz.length;
    headers['Vary'] = 'Accept-Encoding';
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : gz);
    return true;
  }
  const range = req.headers.range && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
  if (range) {
    let start = range[1] === '' ? Math.max(0, stat.size - Number(range[2])) : Number(range[1]);
    let end = range[1] === '' || range[2] === '' ? stat.size - 1 : Number(range[2]);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }); res.end(); return true;
    }
    end = Math.min(end, stat.size - 1);
    headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
    headers['Content-Length'] = end - start + 1;
    res.writeHead(206, headers);
    if (req.method === 'HEAD') res.end(); else fs.createReadStream(file, { start, end }).pipe(res);
    return true;
  }
  headers['Content-Length'] = stat.size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') { res.end(); return true; }
  fs.createReadStream(file).pipe(res);
  return true;
}

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  // Serveur local sans authentification : refuser les appels d'API provenant d'un autre site
  // (protège contre l'usage abusif via un navigateur tiers quand le serveur reste sur 127.0.0.1).
  if (urlPath.startsWith('/api/')) {
    const site = String(req.headers['sec-fetch-site'] || '');
    const origin = String(req.headers.origin || '');
    const host = String(req.headers.host || '');
    const crossOrigin = site === 'cross-site' || Boolean(origin && host && !origin.endsWith(`://${host}`));
    if (crossOrigin) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'requêtes cross-origin refusées : serveur local uniquement' }));
      return;
    }
  }
  if (urlPath.startsWith('/api/overlay') || urlPath.startsWith('/api/imagery-hd') || urlPath.startsWith('/api/imagery-tile') || urlPath.startsWith('/api/fusion-tiles') || urlPath.startsWith('/api/hypermap/') || urlPath === '/api/detail' || urlPath.startsWith('/api/cache') || urlPath.startsWith('/api/cadastre') || urlPath === '/api/search' || urlPath.startsWith('/api/gev/') || urlPath.startsWith('/api/realty') || urlPath.startsWith('/api/config/') || urlPath.startsWith('/api/bookmarks')) {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const handler = urlPath === '/api/detail' ? handleDetailApi : urlPath === '/api/search' ? handleSearchApi : urlPath.startsWith('/api/gev/') ? handleGevApi : urlPath.startsWith('/api/realty') ? handleRealtyApi : urlPath.startsWith('/api/config/') ? handleConfigApi : urlPath.startsWith('/api/bookmarks') ? handleBookmarksApi : handleOverlayApi;
    handler(req, res, urlObj, ROOT).catch((err) => {
      console.error('[api données]', err);
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'erreur interne du service de données' }));
    });
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); res.end(); return; }
  if (urlPath === '/api/plugins') { sendJson(res, 200, { plugins: listPlugins() }); return; }
  if (urlPath === '/api/health') { sendJson(res, 200, { ok: true, name: 'hypermap', version: '0.1.0', plugins: listPlugins().length }); return; }
  if (urlPath.startsWith('/data/')) {
    const file = safeJoin(DATA, urlPath.slice('/data'.length));
    if (!file || !serveFile(req, res, file, { cacheControl: urlPath === '/data/manifest.json' ? 'no-cache' : 'public, max-age=3600', allowGzip: true })) { res.writeHead(404); res.end('Not found'); }
    return;
  }
  if (urlPath.startsWith('/plugins/')) {
    const file = safeJoin(PLUGINS, urlPath.slice('/plugins'.length));
    if (!file || !serveFile(req, res, file, { cacheControl: 'no-cache', allowGzip: true })) { res.writeHead(404); res.end('Not found'); }
    return;
  }
  // Application compilée + repli SPA.
  let file = safeJoin(DIST, urlPath === '/' ? '/index.html' : urlPath);
  const isAsset = urlPath.startsWith('/assets/');
  if (file && serveFile(req, res, file, { cacheControl: isAsset ? 'public, max-age=31536000, immutable' : 'no-cache', allowGzip: true })) return;
  file = path.join(DIST, 'index.html');
  if (!serveFile(req, res, file, { cacheControl: 'no-cache', allowGzip: true })) { res.writeHead(404); res.end('Not found'); }
});

server.listen(PORT, HOST, () => {
  const url = `http://${HOST}:${PORT}/`;
  console.log(`HyperMap prêt sur ${url}`);
  console.log(`  · données locales : ${DATA}`);
  console.log(`  · plugins externes : ${listPlugins().map((p) => p.id).join(', ') || 'aucun'}`);
  if (OPEN) {
    const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
    const cmdArgs = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
    try { spawn(cmd, cmdArgs, { stdio: 'ignore', detached: true }).unref(); } catch { /* ignore */ }
  }
});
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') console.error(`Le port ${PORT} est déjà utilisé. Essayez --port ${PORT + 1}.`);
  else console.error(err);
  process.exit(1);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
