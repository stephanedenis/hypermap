#!/usr/bin/env node
// Orchestre la construction complète des données locales HyperMap.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const region = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/region.json'), 'utf8'));
const only = new Set(process.argv.slice(2).filter((a) => !a.startsWith('-')).flatMap((a) => a.split(',')));
const want = (step) => only.size === 0 || only.has(step);
const t0 = Date.now();

function run(label, cmd, args) {
  console.log(`\n━━ ${label} ━━`);
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit' });
  if (r.status !== 0) { console.error(`Échec de l'étape ${label}`); process.exit(r.status ?? 1); }
}

if (want('dem')) run('MNT', 'node', ['scripts/py.mjs', 'scripts/data/build-dem.py']);
if (want('imagery')) run('Imagerie satellite', 'node', ['scripts/py.mjs', 'scripts/data/build-imagery.py']);
if (want('vectors')) run('Tuiles vectorielles', 'node', ['scripts/fetch-vectors.mjs']);
if (want('streets')) run('Noms de rues (tuiles z12 des localités)', 'node', ['scripts/fetch-streets.mjs']);
if (want('toponyms')) run('Toponymie complète (villes, montagnes/collines, lacs, rivières)', 'node', ['scripts/fetch-toponyms.mjs']);
if (want('railways')) run('Chemins de fer (réseau régional)', 'node', ['scripts/fetch-railways.mjs']);
if (want('bridges')) run('Inventaire des ponts (tabliers surélevés)', 'node', ['scripts/fetch-bridges.mjs']);
if (want('power')) run('Lignes électriques (Overpass/OSM)', 'node', ['scripts/fetch-power-lines.mjs']);
if (want('watermask')) run('Masque d\'eau', 'node', ['scripts/py.mjs', 'scripts/data/build-watermask.py']);
if (want('basins')) {
  run('Bassins versants (découpage)', 'node', ['scripts/py.mjs', 'scripts/data/build-basins.py']);
  run('Bassins versants (pack)', 'node', ['scripts/pack-basins.mjs']);
}
if (want('manifest')) writeManifest();
if (want('verify')) run('Vérification', 'node', ['scripts/verify-data.mjs']);
console.log(`\nDonnées prêtes en ${((Date.now() - t0) / 1000).toFixed(1)} s.`);

function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function size(file) { return fs.existsSync(file) ? fs.statSync(file).size : 0; }

function writeManifest() {
  const dem = readJson(path.join(ROOT, 'data/dem/meta.json'));
  if (!dem) throw new Error('data/dem/meta.json absent : lancez d\'abord l\'étape dem');
  const imagery = readJson(path.join(ROOT, 'data/raster/imagery.json'));
  const vectorIndex = readJson(path.join(ROOT, 'data/vectors/index.json'), { zooms: [] });
  const basinsInfo = readJson(path.join(ROOT, 'data/basins/basins.json'));
  const waterMaskFile = path.join(ROOT, 'data/raster/water-mask.png');
  const waterMaskExists = fs.existsSync(waterMaskFile);
  const streetsInfo = readJson(path.join(ROOT, 'data/labels/streets.json'));
  const streetsFile = path.join(ROOT, 'data/labels/streets.json');
  const topoInfo = readJson(path.join(ROOT, 'data/labels/toponyms.json'));
  const topoFile = path.join(ROOT, 'data/labels/toponyms.json');
  const railInfo = readJson(path.join(ROOT, 'data/vectors/railways.json'));
  const railFile = path.join(ROOT, 'data/vectors/railways.json');
  const powerInfo = readJson(path.join(ROOT, 'data/vectors/power-lines.json'));
  const powerFile = path.join(ROOT, 'data/vectors/power-lines.json');
  const bridgeInfo = readJson(path.join(ROOT, 'data/vectors/bridges.json'));
  const bridgeFile = path.join(ROOT, 'data/vectors/bridges.json');
  const manifest = {
    version: 1,
    generatedAt: new Date().toISOString(),
    region: { id: region.id, name: region.name, bbox: region.bbox, anchor: region.anchor },
    projection: { kLon: dem.kLon, kLat: dem.kLat, widthKm: dem.widthKm, heightKm: dem.heightKm },
    dem: {
      width: dem.width, height: dem.height, heightUrl: '/data/dem/height.f16', normalUrl: '/data/dem/normal.bin',
      heightBytes: size(path.join(ROOT, 'data/dem/height.f16')), normalBytes: size(path.join(ROOT, 'data/dem/normal.bin')),
      minMeters: dem.minMeters, maxMeters: dem.maxMeters, meanMeters: dem.meanMeters, stdMeters: dem.stdMeters,
      source: dem.source, sourceZoom: dem.sourceZoom,
    },
    imagery: imagery && Array.isArray(imagery.sources) ? {
      width: imagery.width, height: imagery.height, defaultSource: imagery.defaultSource || imagery.sources[0].id,
      sources: imagery.sources.map((s) => ({ id: s.id, name: s.name, url: s.url, attribution: s.attribution, note: s.note || '', bytes: s.bytes, width: s.width, height: s.height, zoom: s.zoom, ...(s.fallback ? { fallback: s.fallback } : {}) })),
    } : null,
    vectors: {
      url: '/data/vectors/index.json', attribution: vectorIndex.attribution || '© OpenStreetMap contributors',
      zooms: vectorIndex.zooms.map((z) => ({ zoom: z.zoom, url: `/data/${z.file}`, bytes: z.bytes, stats: z.stats, lineVertices: z.lines.vertexCount, placeCount: z.places?.length ?? 0, peakCount: z.peaks?.length ?? 0 })),
    },
    water: waterMaskExists ? { maskUrl: '/data/raster/water-mask.png', width: vectorIndex.waterMask?.width ?? 8192, height: vectorIndex.waterMask?.height ?? 4096, zoom: vectorIndex.waterMask?.zoom ?? 11, bytes: size(waterMaskFile), polygonCount: vectorIndex.waterMask?.polygonCount ?? 0 } : null,
    basins: basinsInfo ? {
      url: '/data/basins/basins.hmpk', metaUrl: '/data/basins/basins.json', textureUrl: '/data/basins/basin-colors.png',
      bytes: size(path.join(ROOT, 'data/basins/basins.hmpk')), textureBytes: size(path.join(ROOT, 'data/basins/basin-colors.png')),
      level: basinsInfo.level, attribution: basinsInfo.attribution, basinCount: basinsInfo.polygons.length, labelCount: basinsInfo.labels.length,
    } : null,
    railways: railInfo ? { url: '/data/vectors/railways.json', bytes: size(railFile), lines: railInfo.stats?.lines ?? railInfo.lines?.length ?? 0, points: railInfo.stats?.points, attribution: railInfo.attribution } : null,
    bridges: bridgeInfo ? { url: '/data/vectors/bridges.json', bytes: size(bridgeFile), lines: bridgeInfo.stats?.lines ?? bridgeInfo.bridges?.length ?? 0, roadLines: bridgeInfo.stats?.roadLines, railLines: bridgeInfo.stats?.railLines, totalKm: bridgeInfo.stats?.totalKm, attribution: bridgeInfo.attribution } : null,
    powerLines: powerInfo ? { url: '/data/vectors/power-lines.json', bytes: size(powerFile), lines: powerInfo.stats?.lines ?? powerInfo.lines?.length ?? 0, minorLines: powerInfo.stats?.minor_line, points: powerInfo.stats?.points, attribution: powerInfo.attribution } : null,
    streets: streetsInfo ? { url: '/data/labels/streets.json', bytes: size(streetsFile), count: streetsInfo.labels.length, sourceZoom: streetsInfo.sourceZoom, labelZoom: streetsInfo.labelZoom, classes: streetsInfo.classes } : null,
    toponyms: topoInfo ? { url: '/data/labels/toponyms.json', bytes: size(topoFile), count: (topoInfo.places?.length ?? 0) + (topoInfo.peaks?.length ?? 0) + (topoInfo.water?.length ?? 0), counts: topoInfo.counts, source: topoInfo.source } : null,
    camera: region.camera,
    attributions: [
      'Relief : Terrain Tiles (Terrarium) — AWS Open Data / Mapzen',
      ...(imagery && Array.isArray(imagery.sources) ? imagery.sources.map((src) => `Imagerie (${src.name}) : ${src.attribution}`) : []),
      'Vecteurs, noms de rues et toponymie (villes, montagnes/collines, lacs, rivières) : © OpenStreetMap contributors, OpenMapTiles, OpenFreeMap',
      railInfo ? 'Chemins de fer : © OpenStreetMap contributors / OpenMapTiles / OpenFreeMap (ODbL 1.0)' : null,
      bridgeInfo ? 'Ponts (inventaire et tabliers surélevés) : © OpenStreetMap contributors / OpenMapTiles / OpenFreeMap (ODbL 1.0)' : null,
      powerInfo ? 'Lignes électriques : © OpenStreetMap contributors (ODbL 1.0) — Overpass API / OpenInfraMap' : null,
      'Bâtiments 3D, sentiers, traversiers et quais : © OpenStreetMap contributors / OpenMapTiles / OpenFreeMap (ODbL 1.0)',
      basinsInfo ? 'Bassins versants : HydroBASINS v1c — WWF / HydroSHEDS' : null,
      'Couches optionnelles Données Québec : Cadastre du Québec, GRHQ et lits d’écoulement potentiels LiDAR — © Gouvernement du Québec',
    ].filter(Boolean),
  };
  const file = path.join(ROOT, 'data/manifest.json');
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2));
  console.log(`\nManifeste écrit : ${file} (${(size(file) / 1024).toFixed(1)} Ko)`);
}
