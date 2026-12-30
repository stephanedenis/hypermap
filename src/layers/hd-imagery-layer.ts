// Imagerie à résolution maximale : mosaïque de tuiles natives Web Mercator (Esri jusqu'à z19, EOX Sentinel-2 z14)
// assemblée dans un canvas puis drapée sur le terrain. Le shader convertit la latitude équirectangulaire en
// ordonnée Web Mercator pour que la mosaïque reste parfaitement alignée avec le MNT et les autres couches.
import { padBBox, rectContains, createOverlayTexture } from './overlay-layer';

export interface HdImageryRequest {
  sourceId: string;
  enabled: boolean;
  /** Emprise visible non étendue, [ouest, sud, est, nord] en degrés. */
  bbox: [number, number, number, number] | null;
  distanceKm: number;
  /** Largeur cible en pixels (écran 4K, etc.) pour choisir un zoom de mosaïque suffisant. */
  targetPx?: number;
}
export interface HdImageryBinding {
  active: boolean; texture: WebGLTexture | null;
  /** Rectangle UV équirectangulaire de l'emprise de la mosaïque. */
  rect: [number, number, number, number];
  /** Bornes Web Mercator (sud, nord) de la mosaïque pour l'échantillonnage vertical. */
  mercSouth: number; mercNorth: number;
  /** Taille d'un texel de la mosaïque (1/largeur, 1/hauteur) pour le rehaussement HyperMap Master. */
  texelX: number; texelY: number;
}
export interface HdImageryStatus {
  active: boolean; loading: boolean; error: string | null; sourceId: string | null;
  zoom: number | null; tileCount: number; tilesDone: number; width: number; height: number;
  rect: [number, number, number, number] | null;
}
interface DomainDegrees { west: number; south: number; east: number; north: number }
interface TileSourceInfo { maxZoom: number }
interface TileGrid {
  zoom: number; x0: number; x1: number; y0: number; y1: number; cols: number; rows: number; count: number;
  bbox: [number, number, number, number]; width: number; height: number;
}
interface LoadedMosaic {
  sourceId: string; zoom: number; bbox: [number, number, number, number]; mercSouth: number; mercNorth: number;
  width: number; height: number; tileCount: number; texture: WebGLTexture;
}

const TILE = 256;
const MAX_TILES = 320;
const MAX_DIM = 6144;
// Budget étendu utilisé uniquement si la mosaïque normale n'atteint pas la résolution de l'écran
// (ex. écran 4K) : quelques tuiles de plus pour éviter l'interpolation entre deux échelles.
const EXT_TILES = 600;
const EXT_DIM = 8192;
const CONCURRENCY = 24;
const DEFAULT_MAX_ZOOM: Record<string, number> = { google: 20, esri: 19, 's2cloudless-2025': 14, 's2cloudless-2020': 14, fusion: 19, 'fusion-summer': 19, 'fusion-autumn': 19, 'fusion-winter': 19, 'fusion-spring': 19, hypermap: 20, 'hypermap-autumn': 17, 'hypermap-winter': 17, 'hypermap-spring': 17 };

function mercY(lat: number): number {
  const r = (lat * Math.PI) / 180;
  return Math.log(Math.tan(Math.PI / 4 + r / 2));
}
function mercLat(y: number, n: number): number {
  return (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
}
function tileGridFor(bbox: [number, number, number, number], zoom: number, maxTiles = MAX_TILES, maxDim = MAX_DIM): TileGrid | null {
  const n = 2 ** zoom;
  const x0 = Math.max(0, Math.floor(((bbox[0] + 180) / 360) * n));
  const x1 = Math.min(n - 1, Math.floor(((bbox[2] + 180) / 360) * n - 1e-9));
  const yFor = (lat: number) => ((1 - mercY(lat) / Math.PI) / 2) * n;
  const y0 = Math.max(0, Math.floor(yFor(bbox[3])));
  const y1 = Math.min(n - 1, Math.floor(yFor(bbox[1]) - 1e-9));
  if (x1 < x0 || y1 < y0) return null;
  const cols = x1 - x0 + 1, rows = y1 - y0 + 1, count = cols * rows;
  if (count > maxTiles || cols * TILE > maxDim || rows * TILE > maxDim) return null;
  const west = (x0 / n) * 360 - 180, east = ((x1 + 1) / n) * 360 - 180;
  const north = mercLat(y0, n), south = mercLat(y1 + 1, n);
  return { zoom, x0, x1, y0, y1, cols, rows, count, bbox: [west, south, east, north], width: cols * TILE, height: rows * TILE };
}
function chooseGrid(bbox: [number, number, number, number], maxZoom: number, targetPx = 3200): TileGrid | null {
  const top = Math.max(0, Math.min(22, maxZoom));
  const bestWithin = (maxTiles: number, maxDim: number): TileGrid | null => {
    for (let z = top; z >= 3; z--) {
      const g = tileGridFor(bbox, z, maxTiles, maxDim);
      if (g) return g;
    }
    return null;
  };
  const normal = bestWithin(MAX_TILES, MAX_DIM);
  if (!normal) return bestWithin(EXT_TILES, EXT_DIM);
  // La mosaïque normale est déjà au moins aussi large que l'écran : inutile de charger plus de tuiles.
  if (normal.width >= targetPx * 0.98) return normal;
  const extended = bestWithin(EXT_TILES, EXT_DIM);
  return extended && extended.zoom > normal.zoom ? extended : normal;
}
function tileImage(url: string, signal: AbortSignal): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    const cleanup = () => { signal.removeEventListener('abort', onAbort); img.onload = null; img.onerror = null; };
    const onAbort = () => { cleanup(); img.src = ''; reject(new DOMException('aborted', 'AbortError')); };
    signal.addEventListener('abort', onAbort, { once: true });
    img.onload = () => { cleanup(); resolve(img); };
    img.onerror = () => { cleanup(); reject(new Error('tuile HD illisible')); };
    img.src = url;
  });
}

export class HdImageryLayer {
  private gl!: WebGL2RenderingContext;
  private domain!: DomainDegrees;
  private sources = new Set<string>();
  private tileMaxZoom: Record<string, number> = { ...DEFAULT_MAX_ZOOM };
  private maxDistanceKm = 140;
  private notify: (message: string) => void = () => {};
  private loaded: LoadedMosaic | null = null;
  private mosaics: LoadedMosaic[] = [];
  private active = false;
  private loading = false;
  private loadingSig: string | null = null;
  private loadingSource: string | null = null;
  private loadingDone = 0;
  private loadingTotal = 0;
  private controller: AbortController | null = null;
  private token = 0;
  private error: string | null = null;
  private retryAfter = 0;
  private lastErrorAt = 0;

  init(gl: WebGL2RenderingContext, domain: DomainDegrees, config: { sources: string[]; maxDistanceKm: number; tileSources?: Record<string, TileSourceInfo> }, notify: (message: string) => void): void {
    this.gl = gl;
    this.domain = domain;
    this.sources = new Set(config.sources || []);
    this.maxDistanceKm = Number.isFinite(config.maxDistanceKm) ? config.maxDistanceKm : 140;
    const maxZooms: Record<string, number> = { ...DEFAULT_MAX_ZOOM };
    for (const [id, info] of Object.entries(config.tileSources || {})) {
      if (Number.isFinite(info?.maxZoom)) maxZooms[id] = info.maxZoom;
    }
    this.tileMaxZoom = maxZooms;
    this.notify = notify;
  }

  get ready(): boolean { return this.sources.size > 0; }
  supports(sourceId: string): boolean { return this.sources.has(sourceId) && Number.isFinite(this.tileMaxZoom[sourceId]); }
  isLoading(): boolean { return this.loading; }

  update(req: HdImageryRequest): void {
    const now = performance.now();
    const eligible = Boolean(req.enabled && req.bbox && req.distanceKm <= this.maxDistanceKm && this.supports(req.sourceId));
    if (!eligible) {
      this.active = false;
      if (this.loading) this.cancelLoading();
      return;
    }
    const padded = padBBox(req.bbox!, this.domain as DomainDegrees, 0.16);
    const grid = chooseGrid(padded, this.tileMaxZoom[req.sourceId] ?? 20, req.targetPx ?? 3200);
    if (!grid) { this.active = false; return; }
    // Cache client des mosaïques déjà assemblées : un lieu revisité est réaffiché instantanément
    // (aucun téléchargement, aucune décompression ni téléversement GPU).
    const cached = this.findCachedMosaic(req.sourceId, grid.zoom, padded, req.bbox!);
    if (cached) {
      this.loaded = cached;
      this.touchMosaic(cached);
      this.active = true;
      return;
    }
    const current = this.loaded;
    // Une mosaïque déjà affichée (même plus détaillée que la grille théorique) qui couvre la vue
    // reste affichée : on préfère les tuiles détaillées en cache à une interpolation entre échelles.
    if (current && current.sourceId === req.sourceId && current.zoom >= grid.zoom && (rectContains(current.bbox, padded) || rectContains(current.bbox, req.bbox!))) {
      this.active = true;
      return;
    }
    const sig = `${req.sourceId}|${grid.zoom}|${grid.x0}|${grid.y0}|${grid.x1}|${grid.y1}`;
    // Conserver l'ancienne texture de la même source pendant le chargement (pas de clignotement).
    this.active = Boolean(current && current.sourceId === req.sourceId);
    if (this.loading) {
      if (this.loadingSig === sig) return;
      this.cancelLoading();
    }
    if (now < this.retryAfter) return;
    this.request(req.sourceId, grid, sig);
  }

  private findCachedMosaic(sourceId: string, minZoom: number, padded: [number, number, number, number], visible?: [number, number, number, number]): LoadedMosaic | null {
    let best: LoadedMosaic | null = null;
    for (const m of this.mosaics) {
      if (m.sourceId !== sourceId || m.zoom < minZoom) continue;
      if (!rectContains(m.bbox, padded) && !(visible && rectContains(m.bbox, visible))) continue;
      if (!best || m.zoom > best.zoom) best = m;
    }
    return best;
  }

  private touchMosaic(entry: LoadedMosaic): void {
    const idx = this.mosaics.indexOf(entry);
    if (idx >= 0) { this.mosaics.splice(idx, 1); this.mosaics.push(entry); }
  }

  private rememberMosaic(entry: LoadedMosaic): void {
    const existing = this.mosaics.find((m) => m !== entry && m.sourceId === entry.sourceId && m.zoom === entry.zoom && m.bbox[0] === entry.bbox[0] && m.bbox[1] === entry.bbox[1] && m.bbox[2] === entry.bbox[2] && m.bbox[3] === entry.bbox[3]);
    if (existing) {
      const ix = this.mosaics.indexOf(existing);
      if (ix >= 0) this.mosaics.splice(ix, 1);
      if (existing.texture !== entry.texture && existing !== this.loaded) this.gl.deleteTexture(existing.texture);
    }
    this.mosaics.push(entry);
    const MAX_PIXELS = 54_000_000;
    const totalPixels = (): number => this.mosaics.reduce((sum, m) => sum + m.width * m.height, 0);
    while (this.mosaics.length > 3 || (totalPixels() > MAX_PIXELS && this.mosaics.length > 1)) {
      const idx = this.mosaics.findIndex((m) => m !== this.loaded);
      if (idx < 0) break;
      const [evicted] = this.mosaics.splice(idx, 1);
      this.gl.deleteTexture(evicted.texture);
    }
  }

  private cancelLoading(): void {
    this.token++;
    this.controller?.abort();
    this.controller = null;
    this.loading = false;
    this.loadingSig = null;
    this.loadingSource = null;
  }

  private request(sourceId: string, grid: TileGrid, sig: string): void {
    const gl = this.gl;
    const token = ++this.token;
    const controller = new AbortController();
    this.controller = controller;
    this.loading = true;
    this.loadingSig = sig;
    this.loadingSource = sourceId;
    this.loadingDone = 0;
    this.loadingTotal = grid.count;
    (async () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = grid.width; canvas.height = grid.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('canvas 2D indisponible');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        // Cache persistant navigateur (Cache Storage) : un lieu déjà visité se réaffiche sans retélécharger
        // ni re-décoder les 100–300 tuiles, même après un rechargement de page.
        const persistUrl = `/__hypermap_hd/${encodeURIComponent(sourceId)}/${grid.zoom}/${grid.x0}_${grid.y0}_${grid.x1}_${grid.y1}.jpg`;
        let fromPersistent = false;
        if (typeof caches !== 'undefined') {
          try {
            const cache = await caches.open('hypermap-hd-v1');
            const resp = await cache.match(persistUrl);
            if (resp) {
              const blob = await resp.blob();
              const objectUrl = URL.createObjectURL(blob);
              try {
                const img = await tileImage(objectUrl, controller.signal);
                if (token !== this.token) return;
                ctx.drawImage(img, 0, 0, grid.width, grid.height);
                fromPersistent = true;
              } finally { URL.revokeObjectURL(objectUrl); }
            }
          } catch { /* cache persistant indisponible : repli sur les tuiles */ }
        }
        if (!fromPersistent) {
          const tiles: { x: number; y: number; px: number; py: number }[] = [];
          for (let y = grid.y0; y <= grid.y1; y++) for (let x = grid.x0; x <= grid.x1; x++) tiles.push({ x, y, px: (x - grid.x0) * TILE, py: (y - grid.y0) * TILE });
          let cursor = 0;
          const workers = Array.from({ length: Math.min(CONCURRENCY, tiles.length) }, async () => {
            for (;;) {
              if (token !== this.token) throw new DOMException('aborted', 'AbortError');
              const i = cursor++;
              if (i >= tiles.length) return;
              const t = tiles[i];
              const url = `/api/imagery-tile/${encodeURIComponent(sourceId)}/${grid.zoom}/${t.x}/${t.y}`;
              const img = await tileImage(url, controller.signal);
              if (token !== this.token) throw new DOMException('aborted', 'AbortError');
              ctx.drawImage(img, t.px, t.py, TILE, TILE);
              this.loadingDone++;
            }
          });
          await Promise.all(workers);
          if (token !== this.token) return;
          // Enregistre la mosaïque assemblée (JPEG) pour les prochaines visites (asynchrone, non bloquant).
          void (async () => {
            try {
              if (typeof caches === 'undefined' || typeof canvas.toBlob !== 'function') return;
              const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
              if (!blob) return;
              const cache = await caches.open('hypermap-hd-v1');
              await cache.put(persistUrl, new Response(blob, { headers: { 'Content-Type': 'image/jpeg' } }));
              const keys = await cache.keys();
              for (let i = 0; i < keys.length - 24; i++) await cache.delete(keys[i]);
            } catch { /* quota ou contexte non sécurisé : ignorer */ }
          })();
        }
        const tex = createOverlayTexture(gl, canvas);
        const [w, s, e, n] = grid.bbox;
        const entry: LoadedMosaic = {
          sourceId, zoom: grid.zoom, bbox: grid.bbox,
          mercSouth: mercY(s), mercNorth: mercY(n),
          width: grid.width, height: grid.height, tileCount: grid.count, texture: tex,
        };
        this.loaded = entry;
        this.rememberMosaic(entry);
        this.active = true;
        this.error = null;
        this.lastErrorAt = 0;
      } catch (err) {
        if ((err as Error)?.name === 'AbortError' || token !== this.token) return;
        // Ne pas masquer une texture précédente valide de la même source en cas d'échec ponctuel.
        this.active = Boolean(this.loaded && this.loaded.sourceId === sourceId);
        this.error = (err as Error)?.message || String(err);
        this.retryAfter = performance.now() + 8000;
        if (performance.now() - this.lastErrorAt > 12000) {
          this.lastErrorAt = performance.now();
          this.notify(`Imagerie haute résolution indisponible : ${this.error}`);
        }
      } finally {
        if (token === this.token) {
          this.loading = false;
          this.loadingSig = null;
          this.loadingSource = null;
          this.controller = null;
        }
      }
    })();
  }

  getBinding(): HdImageryBinding {
    const m = this.loaded;
    if (!this.active || !m) return { active: false, texture: null, rect: [0, 0, 0, 0], mercSouth: 0, mercNorth: 0, texelX: 0, texelY: 0 };
    const d = this.domain, [w, s, e, n] = m.bbox;
    return {
      active: true, texture: m.texture,
      rect: [(w - d.west) / (d.east - d.west), (s - d.south) / (d.north - d.south), (e - w) / (d.east - d.west), (n - s) / (d.north - d.south)],
      mercSouth: m.mercSouth, mercNorth: m.mercNorth,
      texelX: 1 / Math.max(1, m.width), texelY: 1 / Math.max(1, m.height),
    };
  }

  status(): HdImageryStatus {
    const m = this.loaded;
    return {
      active: this.active, loading: this.loading, error: this.error,
      sourceId: m?.sourceId ?? null, zoom: m?.zoom ?? null, tileCount: m?.tileCount ?? 0,
      tilesDone: this.loading ? this.loadingDone : (m?.tileCount ?? 0),
      width: m?.width ?? 0, height: m?.height ?? 0, rect: m?.bbox ?? null,
    };
  }

  dispose(): void {
    this.cancelLoading();
    if (this.gl) {
      const seen = new Set<WebGLTexture>();
      for (const m of this.mosaics) { if (!seen.has(m.texture)) { this.gl.deleteTexture(m.texture); seen.add(m.texture); } }
      if (this.loaded && !seen.has(this.loaded.texture)) this.gl.deleteTexture(this.loaded.texture);
    }
    this.mosaics = [];
    this.loaded = null;
  }
}
