import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { handleOverlayApi } from './server/overlay-proxy.mjs';
import { handleDetailApi } from './server/detail-proxy.mjs';
import { handleSearchApi } from './server/search-proxy.mjs';
import { handleGevApi } from './server/gev-proxy.mjs';
import { handleRealtyApi } from './server/realty-proxy.mjs';
import { handleConfigApi } from './server/config-proxy.mjs';
import { loadDotEnv } from './server/env.mjs';

const ROOT = import.meta.dirname;
loadDotEnv(ROOT);

function staticDir(urlPrefix: string, dir: string): Plugin {
  return {
    name: `hypermap-static-${urlPrefix.replace(/\W/g, '')}`,
    configureServer(server) {
      server.middlewares.use(urlPrefix, (req, res, next) => {
        const clean = decodeURIComponent((req.url || '/').split('?')[0]);
        const file = path.resolve(dir, `.${clean}`);
        if (!file.startsWith(path.resolve(dir) + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return next();
        const ext = path.extname(file);
        const types: Record<string, string> = { '.json': 'application/json', '.hmpk': 'application/octet-stream', '.bin': 'application/octet-stream', '.f16': 'application/octet-stream', '.jpg': 'image/jpeg', '.png': 'image/png', '.js': 'text/javascript', '.mjs': 'text/javascript' };
        res.setHeader('Content-Type', types[ext] || 'application/octet-stream');
        res.setHeader('Cache-Control', 'no-cache');
        fs.createReadStream(file).pipe(res);
      });
    },
  };
}

function pluginIndexApi(pluginsDir: string): Plugin {
  const handler = (req: any, res: any, next: any) => {
    if ((req.url || '').split('?')[0] !== '/api/plugins') return next();
    const list: any[] = [];
    if (fs.existsSync(pluginsDir)) {
      for (const dir of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
        if (!dir.isDirectory()) continue;
        const manifestFile = path.join(pluginsDir, dir.name, 'hypermap.plugin.json');
        if (!fs.existsSync(manifestFile)) continue;
        try {
          const m = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
          const entry = String(m.entry || 'index.js').replace(/^\.\//, '');
          if (entry.includes('..')) continue;
          list.push({ id: m.id || dir.name, name: m.name || dir.name, description: m.description || '', version: m.version || '0.0.0', entry: `/plugins/${dir.name}/${entry}`, dir: dir.name });
        } catch (err) { console.warn('[hypermap] plugin manifest invalide:', manifestFile, err); }
      }
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ plugins: list }));
  };
  return {
    name: 'hypermap-plugin-index',
    configureServer(server) { server.middlewares.use(handler); },
    configurePreviewServer(server) { server.middlewares.use(handler); },
  };
}

function overlayProxyApi(): Plugin {
  const handler = (req: any, res: any, next: any) => {
    const url = req.url || '/';
    const isDetail = url.startsWith('/api/detail');
    const isSearch = url.startsWith('/api/search');
    const isGev = url.startsWith('/api/gev/');
    const isRealty = url.startsWith('/api/realty');
    const isConfig = url.startsWith('/api/config/');
    if (!url.startsWith('/api/overlay') && !url.startsWith('/api/imagery-hd') && !url.startsWith('/api/imagery-tile') && !isDetail && !isSearch && !isGev && !isRealty && !isConfig && !url.startsWith('/api/cache') && !url.startsWith('/api/cadastre')) return next();
    const handler = isDetail ? handleDetailApi : isSearch ? handleSearchApi : isGev ? handleGevApi : isRealty ? handleRealtyApi : isConfig ? handleConfigApi : handleOverlayApi;
    handler(req, res, new URL(url, 'http://localhost'), ROOT).catch((err: Error) => {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: err.message }));
    });
  };
  return {
    name: 'hypermap-overlay-proxy',
    configureServer(server) { server.middlewares.use(handler); },
    configurePreviewServer(server) { server.middlewares.use(handler); },
  };
}

export default defineConfig({
  root: ROOT,
  plugins: [overlayProxyApi(), pluginIndexApi(path.join(ROOT, 'plugins')), staticDir('/data', path.join(ROOT, 'data')), staticDir('/plugins', path.join(ROOT, 'plugins'))],
  server: { host: '127.0.0.1', port: 5173, strictPort: false, fs: { allow: [ROOT] } },
  build: { target: 'esnext', outDir: 'dist', emptyOutDir: true, sourcemap: true },
  test: { include: ['tests/**/*.test.ts'], environment: 'node' },
} as any);
