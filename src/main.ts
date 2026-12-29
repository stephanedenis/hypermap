import './style.css';
import { fetchManifest } from './sources/dataset';
import { Store } from './core/store';
import { PluginHost } from './core/plugin-host';
import { HypermapRenderer, type RendererCallbacks } from './engine/renderer';
import { AppUI } from './ui/app-ui';
import { builtinPlugins } from './plugins/builtins';
import { DEFAULT_STATE, type AppState, type Manifest } from './types';
import { encodeViewSearch, parseStateParams, type PreservedParam } from './core/permalink';

async function boot(): Promise<void> {
  const glCanvas = document.getElementById('gl') as HTMLCanvasElement;
  const overlayCanvas = document.getElementById('overlay') as HTMLCanvasElement;
  let ui!: AppUI;

  const setBoot = (label: string, fraction: number | null = null) => ui?.setBootProgress(label, fraction);
  let manifest: Manifest;
  try {
    setBoot('Lecture du manifeste local…');
    manifest = await fetchManifest();
  } catch (err) {
    const status = document.getElementById('boot-status');
    const bar = document.getElementById('boot-progress');
    if (status) { status.textContent = `${(err as Error).message}`; status.classList.add('error'); }
    if (bar) { bar.classList.remove('indeterminate'); bar.style.width = '100%'; bar.style.background = '#e4572e'; }
    console.error(err);
    return;
  }

  const effectiveDefaults: AppState = { ...DEFAULT_STATE, imagerySource: manifest.imagery?.defaultSource ?? DEFAULT_STATE.imagerySource };
  const store = new Store<AppState>({ ...effectiveDefaults });
  const callbacks: RendererCallbacks = {};
  const renderer = new HypermapRenderer(glCanvas, overlayCanvas, manifest, store, callbacks);
  let host!: PluginHost;
  host = new PluginHost(store, renderer.overlay, () => renderer, (message, tone) => ui.toast(message, tone ?? 'info'));
  ui = new AppUI({ store, host, renderer, manifest });

  callbacks.onProgress = (label, fraction) => ui.setBootProgress(label, fraction);
  callbacks.onProbe = (probe) => ui.setProbe(probe);
  callbacks.onStats = (stats) => ui.setStats(stats);
  callbacks.onHelp = () => ui.toggleHelp();
  callbacks.onCloseHelp = () => ui.closeHelp();
  callbacks.onFullscreen = () => ui.toggleFullscreen();
  callbacks.onNotice = (message, tone) => ui.toast(message, tone ?? 'info');
  callbacks.onVectorZoom = (zoom: number, loading: boolean) => { if (loading) console.info(`[HyperMap] chargement du pack vectoriel z${zoom}…`); };
  callbacks.onMapClick = (lon: number, lat: number) => { if (store.get('cadastre')) void ui.inspectLotAt(lon, lat); };

  for (const plugin of builtinPlugins(manifest)) host.register(plugin, 'builtin');

  try {
    await renderer.init();
  } catch (err) {
    console.error(err);
    ui.showBootError(`Impossible de démarrer HyperMap : ${(err as Error).message}`);
    return;
  }

  // Plugins externes déposés dans plugins/ (servis par le serveur local ou Vite).
  try { await host.loadExternal(); } catch (err) { console.warn('[HyperMap] plugins externes:', err); }

  applyUrlParams();
  renderer.start();
  ui.hideBoot();
  startPermalinkSync();

  // Surface de débogage / automatisation (tests e2e, benchmark, console).
  (window as unknown as Record<string, unknown>).hypermap = { renderer, store, host, manifest, ui };
  console.info(`[HyperMap] prêt — ${host.infos.length} plugins, relief ${manifest.dem.width}×${manifest.dem.height}, ${manifest.region.name}`);

  function applyUrlParams(): void {
    const params = new URLSearchParams(location.search);
    // Réglages et couches dans l'URL (ex. ?cadastre=1&grhq=1&imagerySource=s2cloudless-2025).
    store.update(parseStateParams(params, effectiveDefaults, manifest.imagery?.sources.map((src) => src.id)));
    const view = params.get('view');
    if (view) {
      const preset = [...manifest.camera.presets, ...host.presets].find((p) => p.id === view);
      if (preset) { renderer.camera.setPreset(preset, true); renderer.camera.invalidate(); ui.selectPreset(preset.id); }
    }
    const numberParam = (name: string): number | null => {
      const raw = params.get(name);
      if (raw == null) return null;
      const v = Number(raw);
      return Number.isFinite(v) ? v : null;
    };
    const lon = numberParam('lon'), lat = numberParam('lat'), dist = numberParam('dist');
    if (lon != null && lat != null) {
      renderer.camera.flyToLonLat(lon, lat, {
        distance: dist ?? undefined, yaw: numberParam('yaw') ?? undefined, pitch: numberParam('pitch') ?? undefined,
      });
      if (params.has('immediate')) {
        const d = renderer.camera.desired; renderer.camera.current = { ...d }; renderer.camera.invalidate();
      }
    }
    const exag = numberParam('exag');
    if (exag != null) store.set('exaggeration', Math.min(80, Math.max(1, exag)));
    if (params.get('help') === '1') ui.toggleHelp();
  }

  /** L'URL suit la vue (caméra + couches) pour être copiée/partagée et rouvrir directement la même vue. */
  function startPermalinkSync(): void {
    const initial = new URLSearchParams(location.search);
    const preserved: PreservedParam[] = ['dpr', 'scale']
      .map((name) => ({ name, value: initial.get(name) ?? '' }))
      .filter((entry) => entry.value !== '');
    let lastSearch = '';
    const sync = () => {
      if (store.get('autoRotate')) return;
      const cam = renderer.camera.getState();
      const search = encodeViewSearch(
        { lon: cam.lon, lat: cam.lat, distance: cam.distance, yaw: cam.yaw, pitch: cam.pitch },
        store.all(), effectiveDefaults, preserved,
      );
      if (search === lastSearch && location.search === search) return;
      lastSearch = search;
      if (location.search !== search) history.replaceState(null, '', `${location.pathname}${search}${location.hash}`);
    };
    sync();
    window.setInterval(sync, 400);
    window.addEventListener('beforeunload', sync);
    window.addEventListener('hypermap:sync-url', sync);
  }
}

void boot();
