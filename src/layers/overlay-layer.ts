// Couches optionnelles Données Québec : images WMS / ArcGIS export drapées sur le terrain par le shader.
// Le proxy local (/api/overlay/<id>?bbox=...) met en cache les images ; le client les charge à la demande
// lorsque la caméra est stable, et ne redemande une image que si la vue sort de l'emprise déjà couverte.

export interface OverlaySourceMeta {
  id: string; name: string; attribution: string; note: string;
  defaultOpacity: number; maxDistanceKm: number; order: number;
}
export interface OverlayBinding {
  active: boolean; texture: WebGLTexture | null; rect: [number, number, number, number]; opacity: number;
}
export interface OverlayRequest {
  id: string; enabled: boolean; opacity: number;
  /** Emprise visible non étendue, [ouest, sud, est, nord] en degrés. */
  bbox: [number, number, number, number] | null;
}
interface DomainDegrees { west: number; south: number; east: number; north: number }
interface CachedOverlay { texture: WebGLTexture; rect: [number, number, number, number]; }
interface State {
  meta: OverlaySourceMeta;
  cache: CachedOverlay[];
  texture: WebGLTexture | null;
  rect: [number, number, number, number] | null;
  active: boolean;
  loading: boolean;
  opacity: number;
  token: number;
  retryAfter: number;
  lastErrorAt: number;
  error: string | null;
}

function rectContains(outer: [number, number, number, number], inner: [number, number, number, number], eps = 1e-6): boolean {
  return outer[0] <= inner[0] + eps && outer[2] >= inner[2] - eps && outer[1] <= inner[1] + eps && outer[3] >= inner[3] - eps;
}

function padBBox(inner: [number, number, number, number], domain: DomainDegrees, frac = 0.18): [number, number, number, number] {
  const dx = Math.max((inner[2] - inner[0]) * frac, 0.003);
  const dy = Math.max((inner[3] - inner[1]) * frac, 0.002);
  return [
    Math.max(domain.west, inner[0] - dx), Math.max(domain.south, inner[1] - dy),
    Math.min(domain.east, inner[2] + dx), Math.min(domain.north, inner[3] + dy),
  ];
}

/**
 * Le service du Cadastre renvoie des fonds de lots semi-transparents (alpha ~60–100) qui voilent l'imagerie
 * et des limites noires peu lisibles sur orthophoto. On conserve les limites (alpha ≥ 100), on renforce leur
 * alpha et on les colore en cyan clair pour qu'elles restent nettes au-dessus de l'imagerie HD et du relief.
 */
function refineCadastreImage(image: HTMLImageElement): TexImageSource {
  const w = image.naturalWidth, h = image.naturalHeight;
  if (!w || !h) return image;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return image;
  ctx.drawImage(image, 0, 0);
  try {
    const data = ctx.getImageData(0, 0, w, h);
    const px = data.data;
    for (let i = 0; i < px.length; i += 4) {
      const a = px[i + 3];
      if (a === 0) continue;
      // Le service ne renvoie que des limites (le remplissage des lots est transparent) : on recolore le
      // trait en cyan clair et on renforce légèrement l'alpha pour qu'il reste lisible sur l'orthophoto.
      px[i] = 135; px[i + 1] = 235; px[i + 2] = 255;
      px[i + 3] = a;
    }
    ctx.putImageData(data, 0, 0);
    return c;
  } catch { return image; }
}

export function createOverlayTexture(gl: WebGL2RenderingContext, image: TexImageSource): WebGLTexture {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); // les images WMS/ArcGIS sont nord en haut ; le shader attend v=0 au sud
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.bindTexture(gl.TEXTURE_2D, null);
  const err = gl.getError();
  if (err !== gl.NO_ERROR) { gl.deleteTexture(tex); throw new Error(`upload texture overlay (GL 0x${err.toString(16)})`); }
  return tex;
}

function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image illisible'));
    img.src = url;
  });
}

export class DynamicOverlayLayer {
  private gl!: WebGL2RenderingContext;
  private domain!: DomainDegrees;
  private states: State[] = [];
  private notify: (message: string) => void = () => {};

  init(gl: WebGL2RenderingContext, domain: DomainDegrees, sources: OverlaySourceMeta[], notify: (message: string) => void): void {
    this.gl = gl;
    this.domain = domain;
    this.notify = notify;
    this.states = [...sources].sort((a, b) => a.order - b.order).map((meta) => ({
      meta, cache: [], texture: null, rect: null, active: false, loading: false, opacity: meta.defaultOpacity, token: 0, retryAfter: 0, lastErrorAt: 0, error: null,
    }));
  }

  get sources(): OverlaySourceMeta[] { return this.states.map((s) => s.meta); }
  get ready(): boolean { return this.states.length > 0; }
  isLoading(): boolean { return this.states.some((s) => s.loading); }

  /** Applique l'état demandé pour chaque couche (activation, opacité, emprise visible, distance caméra). */
  update(requests: OverlayRequest[], distanceKm: number): void {
    const now = performance.now();
    for (const state of this.states) {
      const req = requests.find((r) => r.id === state.meta.id);
      state.opacity = req ? Math.max(0, Math.min(1, req.opacity)) : state.opacity;
      const eligible = Boolean(req && req.enabled && req.bbox && distanceKm <= state.meta.maxDistanceKm);
      if (!eligible) { state.active = false; continue; }
      const visible = req!.bbox!;
      if (state.rect && state.texture && rectContains(state.rect, visible)) { state.active = true; continue; }
      // Cache client par couche : réutilise une image déjà téléchargée qui couvre la vue (retour instantané).
      let reuse: CachedOverlay | null = null;
      for (const entry of state.cache) if (rectContains(entry.rect, visible)) reuse = entry;
      if (reuse) {
        state.texture = reuse.texture;
        state.rect = reuse.rect;
        state.active = true;
        state.error = null;
        const ix = state.cache.indexOf(reuse);
        if (ix >= 0) { state.cache.splice(ix, 1); state.cache.push(reuse); }
        continue;
      }
      if (state.loading) continue; // l'ancienne image reste affichée à son emplacement pendant le chargement
      if (now < state.retryAfter) { state.active = false; continue; }
      this.requestLayer(state, padBBox(visible, this.domain));
    }
  }

  private requestLayer(state: State, bbox: [number, number, number, number]): void {
    const gl = this.gl;
    const token = ++state.token;
    state.loading = true;
    const url = `/api/overlay/${encodeURIComponent(state.meta.id)}?bbox=${bbox.map((v) => v.toFixed(6)).join(',')}`;
    (async () => {
      let objectUrl: string | null = null;
      try {
        const res = await fetch(url);
        if (!res.ok) {
          let detail = `HTTP ${res.status}`;
          try { const j = await res.json(); if (j?.error) detail = j.error; } catch { /* ignore */ }
          throw new Error(detail);
        }
        const blob = await res.blob();
        objectUrl = URL.createObjectURL(blob);
        const image = await loadImageElement(objectUrl);
        if (token !== state.token) return;
        const source = state.meta.id === 'cadastre' ? refineCadastreImage(image) : image;
        const tex = createOverlayTexture(gl, source);
        const entry: CachedOverlay = { texture: tex, rect: bbox };
        state.cache.push(entry);
        while (state.cache.length > 4) {
          const idx = state.cache.findIndex((c) => c.texture !== tex && c.texture !== state.texture);
          if (idx < 0) break;
          const [evicted] = state.cache.splice(idx, 1);
          gl.deleteTexture(evicted.texture);
        }
        state.texture = tex;
        state.rect = bbox;
        state.active = true;
        state.error = null;
        state.lastErrorAt = 0;
      } catch (err) {
        if (token !== state.token) return;
        state.active = false;
        state.error = (err as Error)?.message || String(err);
        state.retryAfter = performance.now() + 8000;
        // Un seul message par source toutes les 12 s pour ne pas inonder l'utilisateur.
        if (performance.now() - state.lastErrorAt > 12000) {
          state.lastErrorAt = performance.now();
          this.notify(`${state.meta.name} indisponible : ${state.error}`);
        }
      } finally {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        if (token === state.token) state.loading = false;
      }
    })();
  }

  getBindings(): OverlayBinding[] {
    const d = this.domain;
    const out: OverlayBinding[] = this.states.map((s) => {
      let rect: [number, number, number, number] = [0, 0, 0, 0];
      if (s.rect) {
        const [w, so, e, n] = s.rect;
        rect = [(w - d.west) / (d.east - d.west), (so - d.south) / (d.north - d.south), (e - w) / (d.east - d.west), (n - so) / (d.north - d.south)];
      }
      return { active: s.active && Boolean(s.texture), texture: s.texture, rect, opacity: s.opacity };
    });
    while (out.length < 3) out.push({ active: false, texture: null, rect: [0, 0, 1, 1], opacity: 0 });
    return out;
  }

  status(): Record<string, { active: boolean; loading: boolean; error: string | null; rect: [number, number, number, number] | null }> {
    return Object.fromEntries(this.states.map((s) => [s.meta.id, { active: s.active, loading: s.loading, error: s.error, rect: s.rect }]));
  }

  dispose(): void {
    if (this.gl) {
      const seen = new Set<WebGLTexture>();
      for (const s of this.states) {
        for (const c of s.cache) if (!seen.has(c.texture)) { this.gl.deleteTexture(c.texture); seen.add(c.texture); }
        if (s.texture && !seen.has(s.texture)) { this.gl.deleteTexture(s.texture); seen.add(s.texture); }
      }
    }
    this.states = [];
  }
}

export { rectContains, padBBox };
