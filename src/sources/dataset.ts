import type { Manifest, RawHmpk, VectorPackMeta } from '../types';
import { parseHmpk } from './hmpk';

export type ProgressCallback = (loaded: number, total: number | null) => void;

export async function fetchManifest(): Promise<Manifest> {
  const res = await fetch('/data/manifest.json', { cache: 'no-store' });
  if (!res.ok) throw new Error(`Manifeste introuvable (${res.status}). Lancez « npm run data:build ».`);
  return res.json();
}

/** Télécharge un binaire avec progression (utile pour les gros packs locaux). */
export async function fetchBinary(url: string, onProgress?: ProgressCallback): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Chargement impossible : ${url} (${res.status})`);
  const total = Number(res.headers.get('content-length')) || null;
  if (!res.body || !onProgress) return res.arrayBuffer();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    onProgress(loaded, total);
  }
  const out = new Uint8Array(loaded);
  let offset = 0;
  for (const c of chunks) { out.set(c, offset); offset += c.byteLength; }
  return out.buffer;
}

export async function fetchHmpk<T = any>(url: string, onProgress?: ProgressCallback): Promise<{ raw: RawHmpk; meta: T & Record<string, any> }> {
  const buffer = await fetchBinary(url, onProgress);
  const raw = parseHmpk(buffer);
  return { raw, meta: raw.meta as T & Record<string, any> };
}

export async function fetchJson<T = any>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Chargement impossible : ${url} (${res.status})`);
  return res.json();
}

export async function fetchImage(url: string): Promise<ImageBitmap | HTMLImageElement> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Image introuvable : ${url}`);
  const blob = await res.blob();
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(blob, { imageOrientation: 'none', premultiplyAlpha: 'none', colorSpaceConversion: 'none' }); } catch { /* fallback */ }
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Décodage impossible : ${url}`));
    img.src = URL.createObjectURL(blob);
  });
}

/** Choisit le zoom vectoriel dont le pack sera chargé (et éventuellement préchargé). */
export function pickVectorZoom(manifest: Manifest, cameraDistanceKm: number, exaggeration: number): number {
  const zooms = manifest.vectors.zooms.map((z) => z.zoom).sort((a, b) => a - b);
  const maxZoom = zooms[zooms.length - 1];
  const minZoom = zooms[0];
  // Distance→zoom : vue d'ensemble ≈ 6-7, régionale ≈ 8-9, locale ≈ 10-11.
  let z = 6 + Math.log2(Math.max(1, 1400 / Math.max(1, cameraDistanceKm))) * 1.9;
  // Une forte exagération rend les lignes plus visibles : on garde un peu plus de détail.
  if (exaggeration > 30) z += 0.4;
  return Math.min(maxZoom, Math.max(minZoom, Math.round(z)));
}

export type { VectorPackMeta };
