// Lecture du dépôt privé de tuiles fines multi-saisons (hypermap-tiles) et reconstitution dynamique du quadtree.
// Les seules tuiles stockées sont les feuilles fines ; un parent demandé (z inférieur) est composé à la demande
// depuis ses 4 enfants, puis mis en cache mémoire + disque (cache/fusion-quadtree/<saison>/<z>/<x>_<y>.jpg).
// Dépôt configurable par HYPERMAP_TILES_REPO (défaut : ../hypermap-tiles à côté du dépôt public).
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cacheDir } from './cache-store.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FUSION_SEASONS = ['real', 'summer', 'autumn', 'winter', 'spring'];
const MEM_LIMIT = 128;
const mem = new Map();
const inflight = new Map();

export function fusionRepoRoot() {
  const configured = String(process.env.HYPERMAP_TILES_REPO || '').trim();
  return configured ? path.resolve(configured) : path.resolve(ROOT, '../hypermap-tiles');
}

function pythonBin() {
  const venv = path.join(ROOT, '.venv/bin/python');
  return fs.existsSync(venv) ? venv : 'python3';
}

function remember(key, value) {
  mem.delete(key);
  mem.set(key, value);
  while (mem.size > MEM_LIMIT) mem.delete(mem.keys().next().value);
}

export function fusionRepoInfo() {
  const repo = fusionRepoRoot();
  const info = { repo: path.basename(repo), available: false, seasons: {}, dynamicQuadtree: true, tileSize: 256, projection: 'EPSG:3857' };
  try {
    const index = JSON.parse(fs.readFileSync(path.join(repo, 'index.json'), 'utf8'));
    info.available = true;
    info.updatedAt = index.updatedAt || null;
    info.attribution = index.attribution || '';
    for (const [season, data] of Object.entries(index.seasons || {})) {
      const zooms = [...(data.zooms || [])].sort((a, b) => a - b);
      let count = 0;
      for (const z of zooms) count += Number(data.leaves?.[String(z)]?.count ?? 0);
      info.seasons[season] = { zooms, count };
    }
  } catch { /* dépôt absent ou illisible : le serveur retombe sur Esri */ }
  return info;
}

function storedZooms(season) {
  const dir = path.join(fusionRepoRoot(), 'tiles', season);
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && /^\d+$/.test(e.name)).map((e) => Number(e.name)).sort((a, b) => a - b);
  } catch { return []; }
}

function repoLeafPath(season, z, x, y) {
  const base = path.join(fusionRepoRoot(), 'tiles', season, String(z));
  for (const ext of ['jpg', 'jpeg', 'png']) {
    const file = path.join(base, `${x}_${y}.${ext}`);
    if (fs.existsSync(file) && fs.statSync(file).size > 0) return file;
  }
  return null;
}

function cacheTilePath(root, season, z, x, y) {
  return path.join(cacheDir(root, 'fusion-quadtree', season, String(z)), `${x}_${y}.jpg`);
}

function composeParent(outPath, children) {
  const script = path.join(ROOT, 'scripts/lib/quadtree_tile.py');
  return new Promise((resolve, reject) => {
    execFile(pythonBin(), [script, outPath, ...children], { timeout: 30000 }, (err) => {
      if (err) reject(err); else resolve();
    });
  });
}

/**
 * Retourne une tuile JPEG depuis le dépôt privé (feuille directe ou parent reconstitué dynamiquement),
 * ou null si elle n'existe pas / n'est pas reconstructible.
 */
export async function getFusionTile(root, season, z, x, y) {
  if (!FUSION_SEASONS.includes(season)) return null;
  if (![z, x, y].every(Number.isInteger) || z < 0 || z > 22) return null;
  const n = 2 ** z;
  if (x < 0 || y < 0 || x >= n || y >= n) return null;
  const key = `${season}/${z}/${x}/${y}`;
  const hit = mem.get(key);
  if (hit) { remember(key, hit); return hit; }
  if (inflight.has(key)) return inflight.get(key);
  const task = (async () => {
    const cachedPath = cacheTilePath(root, season, z, x, y);
    if (fs.existsSync(cachedPath) && fs.statSync(cachedPath).size > 0) {
      const buffer = fs.readFileSync(cachedPath);
      const res = { buffer, mime: 'image/jpeg', cached: true, fused: true, reconstructed: false, path: cachedPath };
      remember(key, res);
      return res;
    }
    const leaf = repoLeafPath(season, z, x, y);
    if (leaf) {
      const buffer = fs.readFileSync(leaf);
      fs.mkdirSync(path.dirname(cachedPath), { recursive: true });
      const tmp = `${cachedPath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, buffer);
      fs.renameSync(tmp, cachedPath);
      const res = { buffer, mime: 'image/jpeg', cached: true, fused: true, reconstructed: false, path: cachedPath };
      remember(key, res);
      return res;
    }
    // Reconstitution dynamique du parent depuis les 4 enfants (récursif jusqu'aux feuilles stockées).
    const zooms = storedZooms(season);
    if (!zooms.length || z >= zooms[zooms.length - 1]) return null;
    const kids = await Promise.all([
      getFusionTile(root, season, z + 1, x * 2, y * 2),
      getFusionTile(root, season, z + 1, x * 2 + 1, y * 2),
      getFusionTile(root, season, z + 1, x * 2, y * 2 + 1),
      getFusionTile(root, season, z + 1, x * 2 + 1, y * 2 + 1),
    ]);
    if (kids.some((k) => !k || !k.path)) return null;
    fs.mkdirSync(path.dirname(cachedPath), { recursive: true });
    await composeParent(cachedPath, kids.map((k) => k.path));
    const buffer = fs.readFileSync(cachedPath);
    const res = { buffer, mime: 'image/jpeg', cached: true, fused: true, reconstructed: true, path: cachedPath };
    remember(key, res);
    return res;
  })().finally(() => inflight.delete(key));
  inflight.set(key, task);
  return task;
}
