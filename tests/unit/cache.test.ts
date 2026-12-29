import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cacheDir, cacheRoot, cacheStats } from '../../server/cache-store.mjs';

describe('Dossier de cache local', () => {
  const oldEnv = process.env.HYPERMAP_CACHE_DIR;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hypermap-cache-'));
  afterEach(() => {
    if (oldEnv == null) delete process.env.HYPERMAP_CACHE_DIR; else process.env.HYPERMAP_CACHE_DIR = oldEnv;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('place le cache dans <racine>/cache par défaut et respecte HYPERMAP_CACHE_DIR', () => {
    delete process.env.HYPERMAP_CACHE_DIR;
    expect(cacheRoot('/srv/hypermap')).toBe('/srv/hypermap/cache');
    process.env.HYPERMAP_CACHE_DIR = tmp;
    expect(cacheRoot('/srv/hypermap')).toBe(tmp);
  });

  it('crée les sous-dossiers et calcule statistiques et catégories', () => {
    process.env.HYPERMAP_CACHE_DIR = tmp;
    const hd = cacheDir('/srv/hypermap', 'hd-tiles', 'google', '16');
    fs.writeFileSync(path.join(hd, '1_2.jpg'), Buffer.alloc(1024));
    const lot = cacheDir('/srv/hypermap', 'lots');
    fs.writeFileSync(path.join(lot, 'lot.json'), '{"found":true}');
    fs.writeFileSync(path.join(tmp, 'README.txt'), 'ignoré car à la racine');
    const stats = cacheStats('/srv/hypermap');
    expect(stats.exists).toBe(true);
    expect(stats.totalFiles).toBe(2);
    expect(stats.totalBytes).toBe(1024 + 14);
    expect(stats.categories['hd-tiles'].files).toBe(1);
    expect(stats.categories.lots.bytes).toBe(14);
    expect(stats.offlineReady).toBe(true);
    expect(stats.note).toContain('data/');
  });
});
