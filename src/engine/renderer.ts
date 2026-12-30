import { Camera, lonLatToWorld, worldToLonLat, projectWorld, type Domain } from '../core/camera';
import { clamp, formatNumberFr, transformPoint, wrapDegrees, type Vec3 } from '../core/math';
import { Store } from '../core/store';
import { OverlayManager } from '../overlays/overlay-manager';
import { BuiltinOverlay } from '../overlays/builtin-overlay';
import { TerrainLayer } from '../layers/terrain-layer';
import { VectorLayer, type RenderEnv } from '../layers/vector-layer';
import { BasinLayer } from '../layers/basin-layer';
import { DynamicOverlayLayer, type OverlayRequest, type OverlaySourceMeta } from '../layers/overlay-layer';
import { HdImageryLayer } from '../layers/hd-imagery-layer';
import { LAYERS, effectiveLayerOpacity, parseLayerOrder } from '../core/layers';
import { DetailLayer, type DetailRequest } from '../layers/detail-layer';
import { NetworksLayer } from '../layers/networks-layer';
import { VegetationLayer } from '../layers/vegetation-layer';
import { Heightfield } from '../sources/heightfield';
import { fetchBinary, fetchHmpk, fetchImage, fetchJson, pickVectorZoom } from '../sources/dataset';
import { BasinIndex } from '../sources/basin-index';
import { sunDirection } from './gl';
import type { AppState, CameraPreset, Manifest, ProbeInfo, RoadName, ToponymsData, VectorPackMeta } from '../types';
import type { CameraApi, OverlayFrame, PluginApi, TerrainApi } from '../plugin-api';

export interface FrameStats {
  fps: number; frameMs: number; triangles: number; patches: number; drawCalls: number;
  width: number; height: number; dpr: number; vectorZoom: number; gpu: string;
}
export interface RendererCallbacks {
  onProgress?: (label: string, fraction: number | null) => void;
  onProbe?: (probe: ProbeInfo | null) => void;
  onStats?: (stats: FrameStats) => void;
  onHelp?: () => void;
  onCloseHelp?: () => void;
  onFullscreen?: () => void;
  onNotice?: (message: string, tone?: 'info' | 'error') => void;
  onVectorZoom?: (zoom: number, loading: boolean) => void;
  onMapClick?: (lon: number, lat: number, x?: number, y?: number) => void;
}
interface ProbeHit { internal: ProbeInfo; px: number; py: number }

const FOG_COLOR: Vec3 = [0.76, 0.84, 0.90];
const FOG_DENSITY = 0.0001;

export class HypermapRenderer {
  readonly manifest: Manifest;
  readonly store: Store<AppState>;
  readonly canvas: HTMLCanvasElement;
  readonly overlay: OverlayManager;
  readonly domain: Domain;
  readonly camera: Camera;
  readonly terrain = new TerrainLayer();
  readonly vectors = new VectorLayer();
  readonly basins = new BasinLayer();
  readonly builtinOverlay = new BuiltinOverlay();
  readonly overlayLayer = new DynamicOverlayLayer();
  readonly hdLayer = new HdImageryLayer();
  readonly detailLayer = new DetailLayer();
  readonly networksLayer = new NetworksLayer();
  readonly vegetationLayer = new VegetationLayer();
  readonly callbacks: RendererCallbacks;
  gl!: WebGL2RenderingContext;
  heightfield!: Heightfield;
  basinIndex: BasinIndex | null = null;
  gpuName = 'WebGL2';
  cssWidth = 1; cssHeight = 1; dpr = 1; renderScale = 1;
  time = 0;
  probe: ProbeInfo | null = null;
  streetLabels: RoadName[] = [];
  toponyms: ToponymsData | null = null;
  get wantedVectorZoom(): number { return this.wantedZoom; }
  get activeVectorZoom(): number { return this.activeZoom; }
  private probeScreen: { x: number; y: number } | null = null;
  private overlayVisibleBBox: [number, number, number, number] | null = null;
  private overlayVisibleSig = '';
  private overlayVisibleAt = 0;

  private raf = 0;
  private lastNow = 0;
  private lastStats = 0;
  private fpsSmoothed = 60;
  private frameCounter = 0;
  private activeZoom = -1;
  private wantedZoom = -1;
  private loadingZoom = -1;
  private drawCalls = 0;
  private disposed = false;
  private dragMode: 'none' | 'orbit' | 'pan' = 'none';
  private dragPointer = -1;
  private dragX = 0; private dragY = 0; private dragStartX = 0; private dragStartY = 0; private dragMoved = 0;
  private hoverX = 0; private hoverY = 0; private hoverDirty = false;
  private hoverActive = false;
  private didDrag = false;
  private imageryRequests = new Set<string>();
  private imageryWarned = new Set<string>();
  private overlaySignatures = '';
  private overlayCameraSig = '';
  private overlayDirty = true;
  private overlayLastCamChange = 0;
  private detailCameraSig = '';
  private detailLastCamChange = 0;
  private detailCoversView = false;

  constructor(canvas: HTMLCanvasElement, overlayCanvas: HTMLCanvasElement, manifest: Manifest, store: Store<AppState>, callbacks: RendererCallbacks = {}) {
    this.canvas = canvas;
    this.manifest = manifest;
    this.store = store;
    this.callbacks = callbacks;
    this.overlay = new OverlayManager(overlayCanvas);
    const b = manifest.region.bbox;
    this.domain = {
      west: b.west, south: b.south, east: b.east, north: b.north,
      kLon: manifest.projection.kLon, kLat: manifest.projection.kLat,
      widthKm: manifest.projection.widthKm, heightKm: manifest.projection.heightKm,
    };
    this.camera = new Camera(
      this.domain, manifest.camera,
      (x, y) => this.heightfield ? this.heightfield.sampleXY(x, y, this.domain.widthKm, this.domain.heightKm) / 1000 : 0,
      () => this.store.get('exaggeration'),
      manifest.dem.maxMeters / 1000 + 0.5,
    );
  }

  // ------------------------------------------------------------------ Initialisation
  async init(): Promise<void> {
    const gl = this.canvas.getContext('webgl2', {
      antialias: true, alpha: true, premultipliedAlpha: false, depth: true, stencil: false,
      preserveDrawingBuffer: true, powerPreference: 'high-performance', desynchronized: false,
    });
    if (!gl) throw new Error('WebGL2 est requis (Chrome/Chromium récent avec accélération matérielle).');
    this.gl = gl;
    gl.getExtension('EXT_color_buffer_float');
    gl.getExtension('OES_texture_float_linear');
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    if (dbg) {
      try { this.gpuName = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)).replace(/\s*\(0x[0-9a-f]+\)/i, ''); } catch { /* ignore */ }
    }
    console.info(`[HyperMap] ${this.gpuName} · WebGL2 · textures max ${gl.getParameter(gl.MAX_TEXTURE_SIZE)} px`);

    this.resize();
    this.callbacks.onProgress?.('Téléchargement du modèle numérique de terrain (MNT)…', 0.02);
    const m = this.manifest;
    const progress = (label: string, frac: number | null) => this.callbacks.onProgress?.(label, frac);
    const demP = Promise.all([
      fetchBinary(m.dem.heightUrl, (l, t) => progress('MNT (hauteurs)…', t ? (l / t) * 0.35 : null)),
      fetchBinary(m.dem.normalUrl, (l, t) => progress('MNT (normales)…', t ? 0.35 + (l / t) * 0.2 : null)),
    ]);
    const imageryCfg = m.imagery;
    const defaultImagery = imageryCfg && imageryCfg.sources.length
      ? (imageryCfg.sources.find((s) => s.id === imageryCfg.defaultSource) ?? imageryCfg.sources[0])
      : null;
    const requestedImagery = imageryCfg && imageryCfg.sources.length
      ? (imageryCfg.sources.find((s) => s.id === this.store.get('imagerySource')) ?? defaultImagery)
      : null;
    if (requestedImagery && this.store.get('imagerySource') !== requestedImagery.id) this.store.set('imagerySource', requestedImagery.id);
    const imageryP = requestedImagery
      ? fetchImage(requestedImagery.url)
          .then((image) => ({ id: requestedImagery.id, image }))
          .catch((err) => { console.warn('[HyperMap] imagerie indisponible:', err); return null; })
      : Promise.resolve(null);
    const basinCfg = m.basins;
    const basinColorP = basinCfg?.textureUrl
      ? fetchImage(basinCfg.textureUrl).catch((err) => { console.warn('[HyperMap] texture des bassins indisponible:', err); return null; })
      : Promise.resolve(null);
    const waterCfg = m.water;
    const waterMaskP = waterCfg?.maskUrl
      ? fetchImage(waterCfg.maskUrl).catch((err) => { console.warn('[HyperMap] masque d\'eau indisponible:', err); return null; })
      : Promise.resolve(null);
    const [heightBuf, normalBuf] = await demP;
    progress('Décodage du relief et création des textures GPU…', 0.6);
    const [imagery, basinColorImage, waterMaskImage] = await Promise.all([imageryP, basinColorP, waterMaskP]);
    this.heightfield = new Heightfield(heightBuf, m.dem.width, m.dem.height, m.dem.minMeters, m.dem.maxMeters);
    this.terrain.init(gl, m, heightBuf, normalBuf, imagery, basinColorImage, waterMaskImage);
    void (async () => { try { const r = await fetch('/data/hrdem/meta.json'); if (!r.ok) return; const meta = await r.json(); const img = await fetchImage('/data/hrdem/normal.png'); this.terrain.setHrdem(meta, img, this.domain); } catch { /* HRDEM local absent */ } })();
    this.vectors.init(gl, this.domain.widthKm, this.domain.heightKm);
    this.vectors.onError = (msg) => this.callbacks.onNotice?.(msg);
    this.basins.init(gl, this.domain.widthKm, this.domain.heightKm);
    this.camera.setViewport(this.canvas.width, this.canvas.height);

    // Index des bassins + pack GPU (chargés en parallèle du premier pack vectoriel).
    const basinP = basinCfg
      ? (async () => {
          const [meta] = await Promise.all([
            fetchJson(basinCfg.metaUrl),
            this.basins.load(basinCfg.url, basinCfg.metaUrl, (l, t) => progress('Bassins versants…', t ? 0.62 + (l / t) * 0.12 : null)),
          ]);
          this.basinIndex = new BasinIndex(meta);
        })().catch((err) => { console.warn('[HyperMap] bassins indisponibles:', err); this.callbacks.onNotice?.('Bassins versants indisponibles : ' + (err as Error).message); })
      : Promise.resolve();

    const streetsCfg = m.streets;
    const streetsP = streetsCfg
      ? fetchJson<{ labels: RoadName[] }>(streetsCfg.url)
          .then((data) => Array.isArray(data.labels) ? data.labels : [])
          .catch((err) => { console.warn('[HyperMap] noms de rues indisponibles:', err); return []; })
      : Promise.resolve([] as RoadName[]);
    const topoCfg = m.toponyms;
    const topoP = topoCfg
      ? fetchJson<ToponymsData>(topoCfg.url)
          .then((data) => ({ places: Array.isArray(data.places) ? data.places : [], peaks: Array.isArray(data.peaks) ? data.peaks : [], water: Array.isArray(data.water) ? data.water : [], counts: data.counts, source: data.source }))
          .catch((err) => { console.warn('[HyperMap] toponymie indisponible:', err); return null; })
      : Promise.resolve(null);
    const overlaySourcesP = fetchJson<{ sources: OverlaySourceMeta[]; hdImagery?: { sources: string[]; maxDistanceKm: number; tileSources?: Record<string, { maxZoom: number; tileSize?: number }> } }>('/api/overlays/sources')
      .then((data) => ({ sources: Array.isArray(data.sources) ? data.sources : [], hdImagery: data.hdImagery }))
      .catch(() => ({ sources: [] as OverlaySourceMeta[], hdImagery: undefined }));
    const initialZoom = pickVectorZoom(m, this.camera.desired.distance, this.store.get('exaggeration'));
    this.wantedZoom = initialZoom;
    progress('Chargement des données vectorielles…', 0.78);
    const info = m.vectors.zooms.find((z) => z.zoom === initialZoom) ?? m.vectors.zooms[0];
    await this.vectors.loadZoom(info.zoom, info.url, (l, t) => progress(`Vecteurs (zoom ${info.zoom})…`, t ? 0.78 + (l / t) * 0.2 : null));
    this.activeZoom = info.zoom;
    await basinP;
    this.streetLabels = await streetsP;
    this.toponyms = await topoP;
    const overlayInfo = await overlaySourcesP;
    const domainDegrees = { west: this.domain.west, south: this.domain.south, east: this.domain.east, north: this.domain.north };
    const notifyData = (message: string) => this.callbacks.onNotice?.(message, 'error');
    this.overlayLayer.init(gl, domainDegrees, overlayInfo.sources, notifyData);
    this.hdLayer.init(gl, domainDegrees, overlayInfo.hdImagery ?? { sources: [], maxDistanceKm: 140 }, notifyData);
    this.detailLayer.init(gl, { ...domainDegrees, kLon: this.domain.kLon, kLat: this.domain.kLat, widthKm: this.domain.widthKm, heightKm: this.domain.heightKm }, notifyData);
    this.vegetationLayer.init(gl, { ...domainDegrees, widthKm: this.domain.widthKm, heightKm: this.domain.heightKm }, notifyData);
    void this.vegetationLayer.load('/data/3d-model/vegetation.json');
    void fetch('/data/3d-model/buildings.json').then((r) => r.ok ? r.json() : null).then((d) => { if (d) this.detailLayer.setBuildingColors(d); }).catch(() => {});
    this.networksLayer.init(gl, { ...domainDegrees, widthKm: this.domain.widthKm, heightKm: this.domain.heightKm }, notifyData);
    await this.networksLayer.load({ railways: m.railways?.url, powerLines: m.powerLines?.url, bridges: m.bridges?.url }).catch(() => {});
    this.overlayDirty = true;

    this.builtinOverlay.getVectorMeta = () => {
      const meta = this.vectors.getMeta(this.activeZoom);
      return meta ? { meta: meta as VectorPackMeta, zoom: this.activeZoom } : null;
    };
    this.builtinOverlay.getBasinLabels = () => this.basins.labelsMeta?.labels ?? null;
    this.builtinOverlay.getStreetLabels = () => this.streetLabels;
    this.builtinOverlay.getDetailLabels = () => this.detailLayer.labels;
    this.builtinOverlay.getToponymPlaces = () => this.toponyms?.places ?? null;
    this.builtinOverlay.getToponymPeaks = () => this.toponyms?.peaks ?? null;
    this.builtinOverlay.getWaterLabels = () => this.toponyms?.water ?? null;
    this.overlay.register(this.builtinOverlay as any, 'builtin');
    this.attachInput();
    progress('Prêt.', 1);
  }

  // ------------------------------------------------------------------ Boucle
  start(): void {
    if (this.raf) return;
    this.lastNow = performance.now();
    const loop = (now: number) => {
      if (this.disposed) return;
      this.raf = requestAnimationFrame(loop);
      this.tick(now);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private tick(now: number): void {
    const gl = this.gl;
    const dt = Math.min(0.1, Math.max(0.001, (now - this.lastNow) / 1000));
    this.lastNow = now;
    this.time += dt;
    const state = this.store.all();

    if (state.autoRotate) this.camera.desired.yaw += dt * 4.5;
    this.camera.update(dt);
    this.updateVectorStreaming();
    const pose = this.camera.pose();
    this.ensureImagerySource(state);
    this.updateOverlayRequests(pose, state, now);
    this.updateDetailRequests(pose, now);

    if (this.hoverDirty && this.hoverActive && this.dragMode === 'none') {
      this.hoverDirty = false;
      this.refreshProbe(this.hoverX, this.hoverY);
    }

    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this.drawCalls = 0;

    this.terrain.update(pose, state.exaggeration);
    const sun = sunDirection(state.sunAzimuth, state.sunElevation);
    const env: RenderEnv = { heightTex: this.terrain.heightTexture, sun, fogColor: FOG_COLOR, fogDensity: FOG_DENSITY, time: this.time };
    const layerOrder = parseLayerOrder(String(state.layerOrder ?? ''));
    const layerRank = new Map(layerOrder.map((id, i) => [id, i]));
    const rankOf = (id: string): number => layerRank.get(id) ?? 999;

    this.terrain.draw(pose, state, sun, FOG_COLOR, FOG_DENSITY, this.time, this.overlayLayer.getBindings(), this.hdLayer.getBinding());
    this.drawCalls++;
    const pack = this.vectors.getPack(this.activeZoom);
    const detailDrawable = this.detailLayer.drawable;
    // Le détail dynamique remplace la voirie/rivières statiques seulement s'il couvre tout l'écran ;
    // sinon (vue rasante, détail partiel), on conserve la voirie statique en dessous.
    const hideStatic = detailDrawable && this.detailCoversView;
    // Passes WebGL réordonnables (ordre par défaut : bassins → voirie régionale → détail → réseaux → frontières).
    const passes: Array<{ id: string; run: () => void }> = [
      { id: 'basins', run: () => { this.basins.drawOutline(pose, state, env, effectiveLayerOpacity(state, 'basins')); this.drawCalls += 1; } },
      { id: 'vectors', run: () => {
        if (!pack || hideStatic) return;
        const op = effectiveLayerOpacity(state, 'vectors');
        this.vectors.drawRivers(pack, pose, state, env, op);
        this.vectors.drawRoads(pack, pose, state, env, op);
      } },
      { id: 'detail', run: () => { this.detailLayer.draw(pose, state, env, effectiveLayerOpacity(state, 'detail')); if (detailDrawable) this.drawCalls += 1; } },
      { id: 'vegetation', run: () => { this.vegetationLayer.draw(pose, state, env, effectiveLayerOpacity(state, 'vegetation')); if (this.vegetationLayer.drawable) this.drawCalls += 1; } },
      { id: 'networks', run: () => { this.networksLayer.draw(pose, state, env, effectiveLayerOpacity(state, 'networks')); this.drawCalls += 1; } },
      { id: 'boundaries', run: () => { if (pack) { this.vectors.drawBoundaries(pack, pose, state, env, effectiveLayerOpacity(state, 'boundaries')); this.drawCalls += 6; } } },
    ];
    passes.sort((a, b) => rankOf(a.id) - rankOf(b.id));
    for (const pass of passes) pass.run();

    this.builtinOverlay.probe = this.probe;
    this.builtinOverlay.probeScreen = this.probeScreen;
    const overlayOpacities: Record<string, number> = {};
    for (const l of LAYERS) if (l.stage === 'overlay2d') overlayOpacities[l.id] = effectiveLayerOpacity(state, l.id);
    this.overlay.draw(this.buildOverlayFrame(pose, state, dt), layerOrder, overlayOpacities);

    // Statistiques lissées, mises à jour 4 fois par seconde.
    this.frameCounter++;
    if (now - this.lastStats > 250) {
      const elapsed = (now - this.lastStats) / 1000;
      this.fpsSmoothed = this.frameCounter / Math.max(elapsed, 1e-3);
      this.frameCounter = 0;
      this.lastStats = now;
      const packMeta = pack?.meta;
      let tris = this.terrain.renderTriangles;
      if (packMeta) {
        for (const r of packMeta.lines.ranges) {
          if (r.layer === 'road' && !state.roads) continue;
          if (r.layer === 'boundary' && !state.boundaries) continue;
          if (r.layer === 'river' && !(state.water && state.rivers)) continue;
          tris += Math.floor(r.count / 3);
        }
      }
      this.callbacks.onStats?.({
        fps: this.fpsSmoothed, frameMs: 1000 / Math.max(1, this.fpsSmoothed), triangles: tris,
        patches: this.terrain.patchCount, drawCalls: this.drawCalls, width: this.canvas.width, height: this.canvas.height,
        dpr: this.dpr, vectorZoom: this.activeZoom, gpu: this.gpuName,
      });
    }
  }

  private buildOverlayFrame(pose: ReturnType<Camera['pose']>, state: Readonly<AppState>, dt: number): Omit<OverlayFrame, 'ctx'> {
    const self = this;
    const domain = this.domain;
    const exag = state.exaggeration;
    const nowMs = performance.now();
    const viewSig = `${pose.targetX.toFixed(1)},${pose.targetY.toFixed(1)},${pose.distance.toFixed(1)},${pose.yaw.toFixed(0)},${pose.pitch.toFixed(0)}`;
    if (viewSig !== this.overlayVisibleSig || nowMs - this.overlayVisibleAt > 450) {
      this.overlayVisibleBBox = this.computeVisibleOverlayBBox(pose);
      this.overlayVisibleSig = viewSig;
      this.overlayVisibleAt = nowMs;
    }
    // Test d'occlusion des libellés 2D par le relief : ligne de vue caméra→point échantillonnée sur le MNT.
    // Désactivé en vue quasi verticale (pitch ≥ 58°) où le relief ne masque pas les libellés, pour économiser le CPU.
    const terrainOccluded = (wx: number, wy: number, wz: number): boolean => {
      if (pose.pitch >= 58) return false;
      const cam = pose.position;
      const dx = wx - cam[0], dy = wy - cam[1], dz = wz - cam[2];
      if (Math.hypot(dx, dy, dz) < 0.05) return false;
      const margin = 0.0012 * Math.max(1, exag);
      for (let i = 1; i <= 16; i++) {
        const t = 0.035 + (0.90 - 0.035) * (i / 16);
        const qx = cam[0] + dx * t, qy = cam[1] + dy * t, qz = cam[2] + dz * t;
        const u = qx / domain.widthKm, v = qy / domain.heightKm;
        if (u < 0 || u > 1 || v < 0 || v > 1) continue;
        if (self.heightfield.sampleUV(u, v) * 0.001 * exag > qz + margin) return true;
      }
      return false;
    };
    const project = (lon: number, lat: number, liftMeters = 0) => {
      const x = (lon - domain.west) * domain.kLon, y = (lat - domain.south) * domain.kLat;
      const z = (self.heightfield.sampleUV((lon - domain.west) / (domain.east - domain.west), (lat - domain.south) / (domain.north - domain.south)) + liftMeters) * 0.001 * exag;
      const p = projectWorld(pose, pose.viewProj, x, y, z, self.cssWidth, self.cssHeight);
      const visible = p.visible && p.x > -2000 && p.x < self.cssWidth + 2000 && p.y > -2000 && p.y < self.cssHeight + 2000;
      const occluded = visible ? terrainOccluded(x, y, z) : false;
      return { x: p.x, y: p.y, visible, depth: p.ndcZ, occluded };
    };
    const projectFast = (lon: number, lat: number, liftMeters = 0) => {
      const x = (lon - domain.west) * domain.kLon, y = (lat - domain.south) * domain.kLat;
      const z = (self.heightfield.sampleUV((lon - domain.west) / (domain.east - domain.west), (lat - domain.south) / (domain.north - domain.south)) + liftMeters) * 0.001 * exag;
      const p = projectWorld(pose, pose.viewProj, x, y, z, self.cssWidth, self.cssHeight);
      return { x: p.x, y: p.y, visible: p.visible && p.x > -2000 && p.x < self.cssWidth + 2000 && p.y > -2000 && p.y < self.cssHeight + 2000, depth: p.ndcZ, occluded: false };
    };
    return {
      width: this.cssWidth, height: this.cssHeight, dpr: this.dpr, time: this.time, dt, pose, state, domain,
      project,
      projectFast,
      heightAtLonLat: (lon, lat) => this.heightAtLonLat(lon, lat),
      heightAtUv: (u, v) => this.heightfield.sampleUV(u, v),
      toLonLat: (u, v) => ({ lon: domain.west + u * (domain.east - domain.west), lat: domain.south + v * (domain.north - domain.south) }),
      camera: this.cameraApi(),
      terrain: this.terrainApi(),
      visibleBBox: this.overlayVisibleBBox,
    };
  }

  // ------------------------------------------------------------------ Flux vectoriel par zoom
  private updateVectorStreaming(): void {
    const exag = this.store.get('exaggeration');
    const wanted = pickVectorZoom(this.manifest, this.camera.desired.distance, exag);
    this.wantedZoom = wanted;
    if (wanted === this.activeZoom || wanted === this.loadingZoom) return;
    const info = this.manifest.vectors.zooms.find((z) => z.zoom === wanted);
    if (!info) return;
    const token = wanted;
    this.loadingZoom = token;
    this.callbacks.onVectorZoom?.(wanted, true);
    this.vectors.loadZoom(wanted, info.url)
      .then(() => {
        if (this.loadingZoom === token) this.loadingZoom = -1;
        // Si la caméra n'a pas continué à zoomer ailleurs, on affiche le pack fraîchement chargé.
        const currentWanted = pickVectorZoom(this.manifest, this.camera.desired.distance, this.store.get('exaggeration'));
        if (token === currentWanted || !this.vectors.hasZoom(currentWanted)) {
          this.activeZoom = token;
        }
        this.callbacks.onVectorZoom?.(this.activeZoom, false);
        const keep = [this.activeZoom, this.wantedZoom, this.loadingZoom, token].filter((z) => z >= 0);
        this.vectors.prune([...new Set(keep)]);
      })
      .catch((err) => {
        if (this.loadingZoom === token) this.loadingZoom = -1;
        console.error('[HyperMap] pack vectoriel:', err);
        this.callbacks.onNotice?.(`Pack vectoriel z${token} indisponible : ${(err as Error).message}`);
        this.callbacks.onVectorZoom?.(this.activeZoom, false);
      });
  }

  // ------------------------------------------------------------------ Picking / sonde
  raycastScreen(px: number, py: number): { lon: number; lat: number; x: number; y: number; u: number; v: number; meters: number } | null {
    const pose = this.camera.pose();
    const ndcX = (px / this.cssWidth) * 2 - 1, ndcY = 1 - (py / this.cssHeight) * 2;
    const inv = pose.invViewProj;
    const a = transformPoint(inv, ndcX, ndcY, -1), b = transformPoint(inv, ndcX, ndcY, 1);
    if (Math.abs(a[3]) < 1e-9 || Math.abs(b[3]) < 1e-9) return null;
    const o: Vec3 = [a[0] / a[3], a[1] / a[3], a[2] / a[3]];
    const p1: Vec3 = [b[0] / b[3], b[1] / b[3], b[2] / b[3]];
    let dx = p1[0] - o[0], dy = p1[1] - o[1], dz = p1[2] - o[2];
    const len = Math.hypot(dx, dy, dz) || 1; dx /= len; dy /= len; dz /= len;
    const hit = this.heightfield.raycast(o, [dx, dy, dz], this.domain.widthKm, this.domain.heightKm, this.store.get('exaggeration'));
    if (!hit) return null;
    const [lon, lat] = worldToLonLat(this.domain, hit.x, hit.y);
    return { lon, lat, x: hit.x, y: hit.y, u: hit.u, v: hit.v, meters: hit.meters };
  }

  private refreshProbe(px: number, py: number): void {
    const hit = this.raycastScreen(px, py);
    if (!hit) {
      this.setProbe(null, null);
      return;
    }
    const basin = this.basinIndex?.locate(hit.u, hit.v) ?? null;
    this.setProbe({ lon: hit.lon, lat: hit.lat, x: hit.x, y: hit.y, heightMeters: hit.meters, basinId: basin?.hybasId ?? null, basinName: basin?.name ?? null }, { x: px, y: py });
  }

  private setProbe(probe: ProbeInfo | null, screen: { x: number; y: number } | null): void {
    this.probe = probe;
    this.probeScreen = screen;
    this.callbacks.onProbe?.(probe);
  }

  // ------------------------------------------------------------------ Imagerie multi-sources
  private ensureImagerySource(state: Readonly<AppState>): void {
    const cfg = this.manifest.imagery;
    if (!cfg || !cfg.sources.length || !this.terrain.initialized) return;
    const id = String(state.imagerySource || cfg.defaultSource);
    const src = cfg.sources.find((s) => s.id === id);
    if (!src) return;
    if (this.terrain.hasImagery(id)) {
      if (this.terrain.currentImageryId !== id) this.terrain.setActiveImagery(id);
      return;
    }
    if (this.imageryRequests.has(id)) return;
    this.imageryRequests.add(id);
    fetchImage(src.url)
      .then((image) => {
        this.terrain.addImagery(id, image);
        if (String(this.store.get('imagerySource')) === id) this.terrain.setActiveImagery(id);
      })
      .catch((err) => {
        console.warn(`[HyperMap] imagerie ${id} indisponible:`, err);
        if (!this.imageryWarned.has(id)) { this.imageryWarned.add(id); this.callbacks.onNotice?.(`Source d’imagerie « ${src.name} » indisponible`, 'error'); }
      })
      .finally(() => this.imageryRequests.delete(id));
  }

  // ------------------------------------------------------------------ Couches optionnelles Données Québec
  /** Emprise visible approximative (échantillonnage de rayons écran → sol), en degrés. */
  private computeVisibleOverlayBBox(pose: ReturnType<Camera['pose']>): [number, number, number, number] | null {
    const inv = pose.invViewProj, exag = this.store.get('exaggeration');
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const add = (x: number, y: number) => { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; };
    add(pose.targetX, pose.targetY);
    for (let iy = 0; iy < 5; iy++) {
      for (let ix = 0; ix < 5; ix++) {
        const ndcX = ((ix / 4) * 2 - 1) * 0.96, ndcY = ((iy / 4) * 2 - 1) * 0.96;
        const a = transformPoint(inv, ndcX, ndcY, -1), b = transformPoint(inv, ndcX, ndcY, 1);
        if (Math.abs(a[3]) < 1e-9 || Math.abs(b[3]) < 1e-9) continue;
        const o: Vec3 = [a[0] / a[3], a[1] / a[3], a[2] / a[3]];
        const p1: Vec3 = [b[0] / b[3], b[1] / b[3], b[2] / b[3]];
        let dx = p1[0] - o[0], dy = p1[1] - o[1], dz = p1[2] - o[2];
        const l = Math.hypot(dx, dy, dz) || 1; dx /= l; dy /= l; dz /= l;
        const hit = this.heightfield.raycast(o, [dx, dy, dz], this.domain.widthKm, this.domain.heightKm, exag);
        if (hit) add(hit.x, hit.y);
      }
    }
    if (!Number.isFinite(minX)) return null;
    const d = this.domain;
    return [
      Math.max(d.west, d.west + minX / d.kLon), Math.max(d.south, d.south + minY / d.kLat),
      Math.min(d.east, d.west + maxX / d.kLon), Math.min(d.north, d.south + maxY / d.kLat),
    ];
  }

  /** Carré de ±half km autour de la cible : cadastre (le service exige une très grande échelle) et LiDAR (WMS limité en étendue). */
  private computeSquareOverlayBBox(pose: ReturnType<Camera['pose']>, half: number): [number, number, number, number] {
    const d = this.domain;
    const x0 = Math.max(0, pose.targetX - half), x1 = Math.min(d.widthKm, pose.targetX + half);
    const y0 = Math.max(0, pose.targetY - half), y1 = Math.min(d.heightKm, pose.targetY + half);
    return [d.west + x0 / d.kLon, d.south + y0 / d.kLat, d.west + x1 / d.kLon, d.south + y1 / d.kLat];
  }

  private updateOverlayRequests(pose: ReturnType<Camera['pose']>, state: Readonly<AppState>, now: number): void {
    if (!this.overlayLayer.ready && !this.hdLayer.ready) return;
    const enabled = { cadastre: Boolean(state.cadastre), grhq: Boolean(state.grhq), lidar: Boolean(state.lidar) };
    const hdSource = String(state.imagerySource || 'esri');
    const hdEligible = Boolean(state.imagery && state.hdImagery && this.hdLayer.supports(hdSource));
    const eff = { cadastre: effectiveLayerOpacity(state, 'cadastre'), grhq: effectiveLayerOpacity(state, 'grhq'), lidar: effectiveLayerOpacity(state, 'lidar'), hd: effectiveLayerOpacity(state, 'hd') };
    const sig = `${+enabled.cadastre}|${+enabled.grhq}|${+enabled.lidar}|${eff.cadastre}|${eff.grhq}|${eff.lidar}|${eff.hd}|${+hdEligible}|${hdSource}`;
    const camSig = `${pose.targetX.toFixed(2)},${pose.targetY.toFixed(2)},${pose.distance.toFixed(2)},${pose.yaw.toFixed(1)},${pose.pitch.toFixed(1)}`;
    if (camSig !== this.overlayCameraSig) { this.overlayCameraSig = camSig; this.overlayDirty = true; this.overlayLastCamChange = now; }
    if (sig !== this.overlaySignatures) { this.overlaySignatures = sig; this.overlayDirty = true; }
    if (!this.overlayDirty) return;
    // Laisse la caméra se stabiliser avant de demander de nouvelles images (sauf changement d'activation).
    if (now - this.overlayLastCamChange < 320) return;
    const anyOverlay = enabled.cadastre || enabled.grhq || enabled.lidar;
    const visible = anyOverlay || hdEligible ? this.computeVisibleOverlayBBox(pose) : null;
    const requests: OverlayRequest[] = [
      { id: 'cadastre', enabled: enabled.cadastre, opacity: eff.cadastre, bbox: enabled.cadastre ? this.computeSquareOverlayBBox(pose, 3.6) : null },
      { id: 'grhq', enabled: enabled.grhq, opacity: eff.grhq, bbox: visible },
      { id: 'lidar', enabled: enabled.lidar, opacity: eff.lidar, bbox: enabled.lidar ? this.computeSquareOverlayBBox(pose, 21) : null },
    ];
    this.overlayLayer.update(requests, pose.distance);
    const targetPx = Math.round(Math.min(8192, Math.max(1024, this.cssWidth * Math.min(2, window.devicePixelRatio || 1))));
    this.hdLayer.update({ sourceId: hdSource, enabled: hdEligible, bbox: visible, distanceKm: pose.distance, targetPx });
    this.overlayDirty = this.overlayLayer.isLoading() || this.hdLayer.isLoading();
  }

  /** Détail vectoriel (rues locales, ruisseaux) : zoom et emprise carrée autour de la cible selon la distance. */
  private detailRequestFor(pose: ReturnType<Camera['pose']>, visible: [number, number, number, number] | null = null): DetailRequest {
    const dist = pose.distance;
    let zoom: number, baseHalf: number;
    if (dist <= 5.5) { zoom = 14; baseHalf = 3.8; }
    else if (dist <= 14) { zoom = 13; baseHalf = 9.2; }
    else if (dist <= 30) { zoom = 12; baseHalf = 19.5; }
    else return { zoom: null, fetchBBox: null, requiredBBox: null };
    const d = this.domain;
    const halfWidthKm = dist * Math.tan(pose.fovY / 2) * pose.aspect * 1.04;
    const requiredHalf = Math.max(baseHalf * 0.55, halfWidthKm);
    const fetchHalf = Math.max(baseHalf, requiredHalf * 1.08);
    const x0 = Math.max(0, pose.targetX - fetchHalf), x1 = Math.min(d.widthKm, pose.targetX + fetchHalf);
    const y0 = Math.max(0, pose.targetY - fetchHalf), y1 = Math.min(d.heightKm, pose.targetY + fetchHalf);
    let bx0 = x0, bx1 = x1, by0 = y0, by1 = y1;
    // Si la vue réelle dépasse ce carré (vue rasante), on élargit l'emprise au rectangle visible.
    if (visible) {
      const vx0 = Math.max(0, (visible[0] - d.west) * d.kLon), vx1 = Math.min(d.widthKm, (visible[2] - d.west) * d.kLon);
      const vy0 = Math.max(0, (visible[1] - d.south) * d.kLat), vy1 = Math.min(d.heightKm, (visible[3] - d.south) * d.kLat);
      const padX = (vx1 - vx0) * 0.06 + 0.3, padY = (vy1 - vy0) * 0.06 + 0.3;
      bx0 = Math.max(0, Math.min(bx0, vx0 - padX)); bx1 = Math.min(d.widthKm, Math.max(bx1, vx1 + padX));
      by0 = Math.max(0, Math.min(by0, vy0 - padY)); by1 = Math.min(d.heightKm, Math.max(by1, vy1 + padY));
    }
    const lat = ((d.south + d.north) / 2) * Math.PI / 180;
    const tileKm = (40075 * Math.cos(lat)) / 2 ** zoom;
    const tilesX = Math.ceil((bx1 - bx0) / tileKm) + 1, tilesY = Math.ceil((by1 - by0) / tileKm) + 1;
    if (tilesX * tilesY > 81) return { zoom: null, fetchBBox: null, requiredBBox: null };
    return {
      zoom,
      requiredBBox: [d.west + x0 / d.kLon, d.south + y0 / d.kLat, d.west + x1 / d.kLon, d.south + y1 / d.kLat],
      fetchBBox: [d.west + bx0 / d.kLon, d.south + by0 / d.kLat, d.west + bx1 / d.kLon, d.south + by1 / d.kLat],
    };
  }

  private updateDetailRequests(pose: ReturnType<Camera['pose']>, now: number): void {
    const camSig = `${pose.targetX.toFixed(3)},${pose.targetY.toFixed(3)},${pose.distance.toFixed(3)}`;
    if (camSig !== this.detailCameraSig) { this.detailCameraSig = camSig; this.detailLastCamChange = now; }
    if (now - this.detailLastCamChange < 300) return;
    this.detailLayer.update(this.detailRequestFor(pose));
    if (this.detailLayer.drawable) {
      const visible = this.computeVisibleOverlayBBox(pose);
      // Si la vue dépasse le carré de détail, on tente une emprise élargie ; si c'est impossible
      // (trop de tuiles), le détail reste partiel et la voirie statique est conservée en dessous.
      if (visible && !this.detailLayer.covers(visible)) {
        const enlarged = this.detailRequestFor(pose, visible);
        if (enlarged.zoom != null) this.detailLayer.update(enlarged);
      }
      this.detailCoversView = this.detailLayer.covers(visible);
    } else {
      this.detailCoversView = false;
    }
  }

  vegetationStatus(): ReturnType<VegetationLayer['status']> { return this.vegetationLayer.status(); }

  detailStatus(): ReturnType<DetailLayer['status']> {
    return this.detailLayer.status();
  }

  networkStatus(): ReturnType<NetworksLayer['status']> {
    return this.networksLayer.status();
  }

  hdStatus(): ReturnType<HdImageryLayer['status']> {
    return this.hdLayer.status();
  }

  overlayStatus(): Record<string, { active: boolean; loading: boolean; error: string | null; rect: [number, number, number, number] | null }> {
    return this.overlayLayer.status();
  }

  heightAtLonLat(lon: number, lat: number): number {
    const b = this.manifest.region.bbox;
    const u = (lon - b.west) / (b.east - b.west), v = (lat - b.south) / (b.north - b.south);
    if (u < 0 || u > 1 || v < 0 || v > 1) return 0;
    return this.heightfield.sampleUV(u, v);
  }

  // ------------------------------------------------------------------ API plugins
  terrainApi(): TerrainApi {
    return {
      heightAtLonLat: (lon, lat) => this.heightAtLonLat(lon, lat),
      heightAtUv: (u, v) => this.heightfield.sampleUV(u, v),
      maxMeters: this.manifest.dem.maxMeters,
      domain: () => ({ ...this.domain }),
    };
  }

  cameraApi(): CameraApi {
    return {
      get: () => { const s = this.camera.getState(); return { lon: s.lon, lat: s.lat, x: s.x, y: s.y, yaw: s.yaw, pitch: s.pitch, distanceKm: s.distance }; },
      flyTo: (target) => {
        if (target.lon != null && target.lat != null) {
          const [x, y] = lonLatToWorld(this.domain, target.lon, target.lat);
          this.camera.flyToXY(x, y, target);
        } else {
          this.camera.flyToXY(this.camera.desired.x, this.camera.desired.y, target);
        }
      },
      orbit: (dy, dp) => this.camera.orbit(dy, dp),
      topView: () => this.topView(),
      reset: () => this.resetView(),
      setAutoRotate: (enabled) => this.store.set('autoRotate', enabled),
    };
  }

  // ------------------------------------------------------------------ Commandes de vue
  resetView(immediate = false): void {
    this.camera.setPreset(this.manifest.camera.presets[0], immediate);
    if (immediate) this.camera.invalidate();
  }

  goToPreset(preset: CameraPreset): void {
    this.camera.setPreset(preset);
  }

  topView(): void {
    const s = this.camera.desired;
    this.camera.flyToXY(s.x, s.y, { pitch: 89, yaw: 0 });
  }

  /** Capture PNG composite (WebGL + overlay 2D). */
  async screenshot(): Promise<Blob> {
    // Force un rendu frais puis compose les deux canvas.
    this.tick(performance.now());
    const w = this.canvas.width, h = this.canvas.height;
    const out = document.createElement('canvas');
    out.width = w; out.height = h;
    const ctx = out.getContext('2d')!;
    ctx.fillStyle = '#0b1620';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(this.canvas, 0, 0, w, h);
    // L'overlay a sa propre résolution (CSS × dpr), en principe identique.
    ctx.drawImage(this.overlayCanvasElement(), 0, 0, w, h);
    return new Promise((resolve, reject) => out.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Capture impossible')), 'image/png'));
  }
  private overlayCanvasElement(): HTMLCanvasElement {
    return (this.overlay as any).overlayCanvas as HTMLCanvasElement;
  }

  // ------------------------------------------------------------------ Redimensionnement
  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const cssW = Math.max(320, Math.round(rect.width || window.innerWidth));
    const cssH = Math.max(240, Math.round(rect.height || window.innerHeight));
    const baseDpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    const urlDpr = new URLSearchParams(location.search).get('dpr');
    const urlScale = new URLSearchParams(location.search).get('scale');
    let overlayDpr = baseDpr;
    let effectiveDpr: number;
    if (urlDpr && Number.isFinite(Number(urlDpr))) {
      effectiveDpr = clamp(Number(urlDpr), 0.4, 2);
      this.renderScale = 1;
    } else {
      // Résolution interne adaptative : ~4,8 Mpx de tampon de rendu (4K → ~0,76×), overlays toujours nets.
      const TARGET_PIXELS = 4.8e6;
      const rawScale = Math.min(1, Math.sqrt(TARGET_PIXELS / (cssW * cssH * baseDpr * baseDpr)));
      this.renderScale = urlScale && Number.isFinite(Number(urlScale)) ? clamp(Number(urlScale), 0.4, 1) : Math.max(0.55, rawScale);
      effectiveDpr = baseDpr * this.renderScale;
      overlayDpr = baseDpr;
    }
    const w = Math.max(1, Math.round(cssW * effectiveDpr)), h = Math.max(1, Math.round(cssH * effectiveDpr));
    if (this.canvas.width !== w || this.canvas.height !== h || this.dpr !== overlayDpr || this.cssWidth !== cssW || this.cssHeight !== cssH) {
      this.cssWidth = cssW; this.cssHeight = cssH; this.dpr = overlayDpr;
      this.canvas.width = w; this.canvas.height = h;
      this.overlay.resize(cssW, cssH, overlayDpr);
      if (this.camera) { this.camera.setViewport(w, h); this.camera.invalidate(); }
    }
  }

  // ------------------------------------------------------------------ Entrées
  private pointerPx(e: PointerEvent | MouseEvent | WheelEvent): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private attachInput(): void {
    const canvas = this.canvas;
    canvas.tabIndex = 0;
    window.addEventListener('resize', () => this.resize());
    window.addEventListener('orientationchange', () => this.resize());
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.button !== 1 && e.button !== 2) return;
      canvas.focus({ preventScroll: true });
      // Façon Google Maps : clic gauche = déplacer, clic droit (ou bouton du milieu) = pivoter/incliner.
      const useOrbit = e.button === 2 || e.button === 1;
      this.dragMode = useOrbit ? 'orbit' : 'pan';
      this.dragPointer = e.pointerId;
      this.dragX = e.clientX; this.dragY = e.clientY;
      this.dragStartX = e.clientX; this.dragStartY = e.clientY;
      this.dragMoved = 0;
      canvas.setPointerCapture(e.pointerId);
      canvas.classList.add('dragging');
      this.setProbe(null, null);
      this.hoverActive = false;
      e.preventDefault();
    });
    canvas.addEventListener('pointermove', (e) => {
      if (this.dragMode !== 'none' && e.pointerId === this.dragPointer) {
        const dx = e.clientX - this.dragX, dy = e.clientY - this.dragY;
        this.dragX = e.clientX; this.dragY = e.clientY;
        this.dragMoved += Math.abs(dx) + Math.abs(dy);
        if (this.dragMode === 'orbit') this.camera.orbit(-dx * 0.17, dy * 0.15);
        else this.camera.panByPixels(dx, dy);
        return;
      }
      if (e.pointerType === 'mouse' || e.pointerType === 'pen') {
        const p = this.pointerPx(e);
        this.hoverX = p.x; this.hoverY = p.y; this.hoverActive = true; this.hoverDirty = true;
      }
    });
    const endDrag = (e: PointerEvent) => {
      if (e.pointerId !== this.dragPointer) return;
      const wasPan = this.dragMode === 'pan';
      const moved = this.dragMoved;
      this.dragMode = 'none';
      this.dragPointer = -1;
      canvas.classList.remove('dragging');
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      // Clic simple (sans déplacement) : utilisé notamment pour ouvrir la fiche du lot cadastral.
      if (wasPan && e.type === 'pointerup' && e.button === 0 && moved < 5) {
        const p = this.pointerPx(e);
        const hit = this.raycastScreen(p.x, p.y);
        if (hit) {
          this.callbacks.onMapClick?.(hit.lon, hit.lat, p.x, p.y);
          // Événement public pour les plugins (marqueurs cliquables : annonces immobilières, etc.).
          window.dispatchEvent(new CustomEvent('hypermap:map-click', { detail: { lon: hit.lon, lat: hit.lat, x: p.x, y: p.y } }));
        }
      }
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('pointerleave', () => {
      if (this.dragMode === 'none') { this.hoverActive = false; this.hoverDirty = false; this.setProbe(null, null); }
    });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      const factor = Math.exp(clamp(delta, -400, 400) * 0.00115);
      const p = this.pointerPx(e);
      // Zoom vers le curseur, comme Google Maps : la cible glisse vers le point visé proportionnellement au zoom.
      const hit = this.raycastScreen(p.x, p.y);
      const before = this.camera.desired.distance;
      this.camera.zoomBy(factor);
      const applied = this.camera.desired.distance / before;
      if (hit && Math.abs(1 - applied) > 1e-4) {
        const shift = 1 - applied;
        this.camera.desired.x = clamp(this.camera.desired.x + (hit.x - this.camera.desired.x) * shift, 0, this.domain.widthKm);
        this.camera.desired.y = clamp(this.camera.desired.y + (hit.y - this.camera.desired.y) * shift, 0, this.domain.heightKm);
      }
      this.hoverX = p.x; this.hoverY = p.y; this.hoverActive = true; this.hoverDirty = true;
    }, { passive: false });
    canvas.addEventListener('dblclick', (e) => {
      const p = this.pointerPx(e);
      const hit = this.raycastScreen(p.x, p.y);
      if (!hit) return;
      const cur = this.camera.desired.distance;
      this.camera.flyToXY(hit.x, hit.y, { distance: clamp(cur * 0.52, this.manifest.camera.minDistanceKm, this.manifest.camera.maxDistanceKm), pitch: Math.max(this.camera.desired.pitch, 32) });
      this.callbacks.onNotice?.(`Vol vers ${hit.lat.toFixed(3)}° N, ${Math.abs(hit.lon).toFixed(3)}° O — ${Math.round(hit.meters)} m`);
    });

    window.addEventListener('keydown', (e) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key;
      if (target?.tagName === 'BUTTON' && (key === ' ' || key === 'Enter')) return;
      const step = Math.max(0.8, this.camera.desired.distance * 0.07);
      switch (key) {
        case 'w': case 'W': case 'ArrowUp': this.camera.panKm(step, 0); break;
        case 's': case 'S': case 'ArrowDown': this.camera.panKm(-step, 0); break;
        case 'a': case 'A': case 'ArrowLeft': this.camera.panKm(0, -step); break;
        case 'd': case 'D': case 'ArrowRight': this.camera.panKm(0, step); break;
        case 'q': case 'Q': this.camera.orbit(-15, 0); break;
        case 'e': case 'E': this.camera.orbit(15, 0); break;
        case 'r': case 'R': this.camera.orbit(0, 6); break;
        case 'v': case 'V': this.camera.orbit(0, -6); break;
        case 'f': case 'F': this.callbacks.onFullscreen?.(); break;
        case 't': case 'T': this.topView(); break;
        case '0': this.resetView(); break;
        case '+': case '=': this.camera.zoomBy(0.82); break;
        case '-': case '_': this.camera.zoomBy(1 / 0.82); break;
        case ' ': e.preventDefault(); this.store.set('autoRotate', !this.store.get('autoRotate')); break;
        case 'h': case 'H': case '?': this.callbacks.onHelp?.(); break;
        case 'Escape': this.callbacks.onCloseHelp?.(); break;
        default: {
          const n = Number(key);
          if (Number.isInteger(n) && n >= 1 && n <= this.manifest.camera.presets.length) {
            this.camera.setPreset(this.manifest.camera.presets[n - 1]);
          }
        }
      }
    });
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
    this.overlayLayer.dispose();
    this.hdLayer.dispose();
    this.detailLayer.dispose();
    this.networksLayer.dispose();
    this.terrain.dispose();
    this.vectors.dispose();
    this.basins.dispose();
  }
}
