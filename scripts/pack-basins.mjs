#!/usr/bin/env node
// Compacte les bassins versants (data/cache/basins.geojson) en HMPK + JSON de libellés.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeHmpk } from './lib/hmpk.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const region = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/region.json'), 'utf8'));
const names = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/basins-names.json'), 'utf8'));
const geojson = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/cache/basins.geojson'), 'utf8'));
const b = region.bbox;
const K_LON = 111.32 * Math.cos((region.anchor.lat * Math.PI) / 180);
const K_LAT = 110.57;
const WIDTH_KM = (b.east - b.west) * K_LON;
const HEIGHT_KM = (b.north - b.south) * K_LAT;

const PALETTE = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/basins-palette.json'), 'utf8'));
function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function signedArea(ring) {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}
function centroid(ring) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    const f = p[0] * q[1] - q[0] * p[1];
    a += f; cx += (p[0] + q[0]) * f; cy += (p[1] + q[1]) * f;
  }
  if (Math.abs(a) < 1e-12) return [ring[0][0], ring[0][1]];
  return [cx / (3 * a), cy / (3 * a)];
}
// Les arêtes des bassins sont densifiées (≤ 4 km) pour que les contours épousent le relief.
const OUTLINE_MAX_SEGMENT_KM = 4;
function pushOutline(buffer, colors, ring, rgb) {
  const half = 0.032 / 2;
  const points = [];
  for (let i = 0; i + 1 < ring.length; i++) {
    const [u0, v0] = ring[i], [u1, v1] = ring[i + 1];
    const x0 = u0 * WIDTH_KM, y0 = v0 * HEIGHT_KM, x1 = u1 * WIDTH_KM, y1 = v1 * HEIGHT_KM;
    const len = Math.hypot(x1 - x0, y1 - y0);
    if (len < 1e-7) continue;
    const steps = Math.max(1, Math.ceil(len / OUTLINE_MAX_SEGMENT_KM));
    for (let k = 0; k < steps; k++) points.push([x0 + ((x1 - x0) * k) / steps, y0 + ((y1 - y0) * k) / steps]);
  }
  if (ring.length) {
    const [u, v] = ring[ring.length - 1];
    points.push([u * WIDTH_KM, v * HEIGHT_KM]);
  }
  for (let i = 0; i + 1 < points.length; i++) {
    const [x0, y0] = points[i], [x1, y1] = points[i + 1];
    const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy);
    if (len < 1e-7) continue;
    const ux = dx / len, uy = dy / len, nx = -uy * half, ny = ux * half;
    const ex = ux * half * 0.7, ey = uy * half * 0.7;
    const verts = [
      [x0 - ex, y0 - ey, nx, ny], [x0 - ex, y0 - ey, -nx, -ny], [x1 + ex, y1 + ey, nx, ny],
      [x0 - ex, y0 - ey, -nx, -ny], [x1 + ex, y1 + ey, -nx, -ny], [x1 + ex, y1 + ey, nx, ny],
    ];
    for (const [x, y, ox, oy] of verts) {
      buffer.push(x / WIDTH_KM, y / HEIGHT_KM, ox, oy, 0);
      colors.push(rgb[0], rgb[1], rgb[2], 255);
    }
  }
}

const outlineVertices = [];
const outlineColors = [];
const labels = [];
const polygons = [];

const features = [...geojson.features].sort((a, b) => a.properties.hybas_id - b.properties.hybas_id);
features.forEach((feat, index) => {
  const pr = feat.properties;
  const rgb = hexToRgb(PALETTE[index % PALETTE.length]);
  const dark = rgb.map((c) => Math.round(c * 0.42));
  let largest = null;
  for (const poly of feat.geometry.coordinates) {
    const outer = poly[0];
    for (let i = 0; i < outer.length; i++) outer[i] = [Math.min(1, Math.max(0, outer[i][0])), Math.min(1, Math.max(0, outer[i][1]))];
    if (!largest || Math.abs(signedArea(outer)) > Math.abs(signedArea(largest))) largest = outer;
    for (const ring of poly) {
      const closed = ring.concat([ring[0]]);
      pushOutline(outlineVertices, outlineColors, closed, dark);
    }
  }
  if (largest) {
    const [cu, cv] = centroid(largest);
    const name = names[String(pr.hybas_id)];
    if (name) labels.push({ name, hybasId: pr.hybas_id, u: +cu.toFixed(6), v: +cv.toFixed(6), areaKm2: Math.round(pr.sub_area), color: PALETTE[index % PALETTE.length] });
    polygons.push({ hybasId: pr.hybas_id, name: name || null, areaKm2: Math.round(pr.sub_area), rings: feat.geometry.coordinates.map((poly) => poly[0]) });
  }
});

const meta = {
  kind: 'basins', level: region.basins.level, attribution: 'HydroBASINS v1c (WWF/HydroSHEDS)',
  sections: {}, basinCount: features.length, labelCount: labels.length,
  outline: { vertices: 'outlineVertices', colors: 'outlineColors', stride: 5, vertexCount: outlineVertices.length / 5 },
  texture: { file: 'basin-colors.png', width: region.basins.textureWidth ?? 4096, height: region.basins.textureHeight ?? 2048 },
};
const outDir = path.join(ROOT, 'data/basins');
fs.mkdirSync(outDir, { recursive: true });
const result = writeHmpk(path.join(outDir, 'basins.hmpk'), meta, [
  { name: 'outlineVertices', type: 'f32', data: outlineVertices, itemSize: 5 },
  { name: 'outlineColors', type: 'u8', data: outlineColors, itemSize: 4 },
]);
fs.writeFileSync(path.join(outDir, 'basins.json'), JSON.stringify({
  kind: 'basin-labels', level: region.basins.level, attribution: 'HydroBASINS v1c (WWF/HydroSHEDS)',
  labels, polygons,
}, null, 0));
console.log(`Bassins compactés: ${features.length} bassins, ${outlineVertices.length / 5} sommets de contour, ${labels.length} libellés, ${(result.bytes / 1048576).toFixed(2)} Mo`);
