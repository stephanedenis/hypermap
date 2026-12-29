// Imagerie haute résolution à la demande : quand la caméra est proche, le proxy local renvoie une image
// d'export ArcGIS (Esri) ou WMS (EOX Sentinel-2 cloudless) pour l'emprise visible, drapée sur le terrain
// par le shader (slot HD dédié, sous les couches Données Québec).
import { padBBox, rectContains, createOverlayTexture } from './overlay-layer';

export interface HdImageryRequest {
  sourceId: string;
  enabled: boolean;
  /** Emprise visible non étendue, [ouest, sud, est, nord] en degrés. */
  bbox: [number, number, number, number] | null;
  distanceKm: number;
}
export interface HdImageryBinding {
  active: boolean; texture: WebGLTexture | null; rect: [number, number, number, number];
}
export interface HdImageryStatus {
  active: boolean; loading: boolean; error: string | null; sourceId: string | null; rect: [number, number, number, number] | null;
}
interface DomainDegrees { west: number; south: number; east: number; north: number }

function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image HD illisible'));
    img.src = url;
  });
}

export class HdImageryLayer {
  private gl!: WebGL2RenderingContext;
  private domain!: DomainDegrees;
  private sources = new Set<string>();
  private maxDistanceKm = 140;
  private notify: (message: string) => void = () => {};
  private texture: WebGLTexture | null = null;
  private rect: [number, number, number, number] | null = null;
  private loadedSource: string | null = null;
  private active = false;
  private loading = false;
  private loadingSource: string | null = null;
  private error: string | null = null;
  private token = 0;
  private retryAfter = 0;
  private lastErrorAt = 0;

  init(gl: WebGL2RenderingContext, domain: DomainDegrees, config: { sources: string[]; maxDistanceKm: number }, notify: (message: string) => void): void {
    this.gl = gl;
    this.domain = domain;
    this.sources = new Set(config.sources || []);
    this.maxDistanceKm = Number.isFinite(config.maxDistanceKm) ? config.maxDistanceKm : 140;
    this.notify = notify;
  }

  get ready(): boolean { return this.sources.size > 0; }
  supports(sourceId: string): boolean { return this.sources.has(sourceId); }
  isLoading(): boolean { return this.loading; }

  update(req: HdImageryRequest): void {
    const now = performance.now();
    const eligible = Boolean(req.enabled && req.bbox && req.distanceKm <= this.maxDistanceKm && this.sources.has(req.sourceId));
    if (!eligible) { this.active = false; return; }
    if (this.loadedSource !== req.sourceId) {
      // Ne jamais afficher l'imagerie HD d'une autre source pendant le chargement de la nouvelle.
      this.active = false;
      if (this.loading && this.loadingSource !== req.sourceId) { this.token++; this.loading = false; this.loadingSource = null; }
    } else if (this.rect && this.texture && rectContains(this.rect, req.bbox!)) {
      this.active = true;
      return;
    }
    if (this.loading) return;
    if (now < this.retryAfter) { this.active = false; return; }
    this.request(req.sourceId, padBBox(req.bbox!, this.domain as DomainDegrees, 0.16));
  }

  private request(sourceId: string, bbox: [number, number, number, number]): void {
    const gl = this.gl;
    const token = ++this.token;
    this.loading = true;
    this.loadingSource = sourceId;
    const url = `/api/imagery-hd/${encodeURIComponent(sourceId)}?bbox=${bbox.map((v) => v.toFixed(6)).join(',')}`;
    (async () => {
      let objectUrl: string | null = null;
      try {
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) {
          let detail = `HTTP ${res.status}`;
          try { const j = await res.json(); if (j?.error) detail = j.error; } catch { /* ignore */ }
          throw new Error(detail);
        }
        const blob = await res.blob();
        objectUrl = URL.createObjectURL(blob);
        const image = await loadImageElement(objectUrl);
        if (token !== this.token) return;
        const tex = createOverlayTexture(gl, image);
        if (this.texture) gl.deleteTexture(this.texture);
        this.texture = tex;
        this.rect = bbox;
        this.loadedSource = sourceId;
        this.active = true;
        this.error = null;
        this.lastErrorAt = 0;
      } catch (err) {
        if (token !== this.token) return;
        this.active = false;
        this.error = (err as Error)?.message || String(err);
        this.retryAfter = performance.now() + 8000;
        if (performance.now() - this.lastErrorAt > 12000) {
          this.lastErrorAt = performance.now();
          this.notify(`Imagerie haute résolution indisponible : ${this.error}`);
        }
      } finally {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        if (token === this.token) { this.loading = false; this.loadingSource = null; }
      }
    })();
  }

  getBinding(): HdImageryBinding {
    if (!this.active || !this.texture || !this.rect) return { active: false, texture: null, rect: [0, 0, 0, 0] };
    const d = this.domain, [w, so, e, n] = this.rect;
    return {
      active: true, texture: this.texture,
      rect: [(w - d.west) / (d.east - d.west), (so - d.south) / (d.north - d.south), (e - w) / (d.east - d.west), (n - so) / (d.north - d.south)],
    };
  }

  status(): HdImageryStatus {
    return { active: this.active, loading: this.loading, error: this.error, sourceId: this.loadedSource, rect: this.rect };
  }

  dispose(): void {
    if (this.gl && this.texture) this.gl.deleteTexture(this.texture);
    this.texture = null;
  }
}
