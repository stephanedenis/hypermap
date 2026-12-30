import { describe, expect, it, vi } from 'vitest';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Store } from '../../src/core/store';
import { PluginHost } from '../../src/core/plugin-host';
import { OverlayManager } from '../../src/overlays/overlay-manager';
import { builtinPlugins } from '../../src/plugins/builtins';
import { DEFAULT_STATE, type AppState } from '../../src/types';
import type { HypermapPlugin } from '../../src/plugin-api';

function fakeOverlayManager() {
  const entries = new Map<string, any>();
  return {
    entries,
    register(overlay: any, owner: string) {
      if (entries.has(overlay.id)) throw new Error('Overlay déjà enregistré : ' + overlay.id);
      entries.set(overlay.id, { overlay, owner });
      return () => { entries.delete(overlay.id); };
    },
    unregisterOwner(owner: string) { for (const [id, e] of entries) if (e.owner === owner) entries.delete(id); },
  };
}
function fakeRenderer() {
  const calls = { topView: 0, reset: 0 };
  return {
    calls,
    cameraApi: () => ({
      topView: () => { calls.topView++; }, reset: () => { calls.reset++; },
      get: () => ({ lon: 0, lat: 0, x: 0, y: 0, yaw: 0, pitch: 30, distanceKm: 100 }),
      flyTo: vi.fn(), orbit: vi.fn(), setAutoRotate: vi.fn(),
    }),
    terrainApi: () => ({ heightAtLonLat: () => 0, heightAtUv: () => 0, maxMeters: 2000, domain: () => ({}) }),
  } as any;
}
function setup() {
  const store = new Store<AppState>({ ...DEFAULT_STATE });
  const overlay = fakeOverlayManager();
  const renderer = fakeRenderer();
  const notify = vi.fn();
  const host = new PluginHost(store, overlay as any, () => renderer, notify);
  return { store, overlay, renderer, notify, host };
}

describe('PluginHost — plugins intégrés', () => {
  it('charge les plugins intégrés et expose contrôles, overlays et commandes', async () => {
    const { host, store, renderer } = setup();
    for (const p of builtinPlugins()) host.register(p, 'builtin');
    expect(host.infos.map((i) => i.id)).toEqual(['altimetry', 'hydrography', 'roads', 'networks', 'territory', 'places', 'navigation', 'quebec-data']);
    expect(host.infos.every((i) => i.status === 'loaded')).toBe(true);
    expect(host.controls.length).toBeGreaterThanOrEqual(21);
    expect(host.controls.some((c) => c.pluginId === 'altimetry' && c.id === 'hdImagery')).toBe(true);
    expect(host.controls.some((c) => c.pluginId === 'altimetry' && c.id === 'imagerySource')).toBe(true);
    expect(host.controls.filter((c) => c.pluginId === 'quebec-data').map((c) => c.id)).toEqual(['cadastre', 'cadastreOpacity', 'grhq', 'grhqOpacity', 'lidar', 'lidarOpacity', 'quebecNote']);
    expect(host.controls.some((c) => c.pluginId === 'altimetry' && c.id === 'contours')).toBe(true);
    // Un contrôle passe bien par le store
    const contours = host.controls.find((c) => c.id === 'contours')!;
    contours.set?.(false);
    expect(store.get('contours')).toBe(false);
    expect(contours.get?.()).toBe(false);
    // Source d'imagerie : le choix active l'imagerie si besoin
    const source = host.controls.find((c) => c.id === 'imagerySource')!;
    expect(source.type).toBe('select');
    expect(source.options?.length).toBeGreaterThanOrEqual(1);
    store.set('imagery', false);
    source.set?.('s2cloudless-2025');
    expect(store.get('imagerySource')).toBe('s2cloudless-2025');
    expect(store.get('imagery')).toBe(true);
    // Couches Données Québec
    host.controls.find((c) => c.id === 'cadastre')!.set?.(true);
    host.controls.find((c) => c.id === 'grhq')!.set?.(true);
    host.controls.find((c) => c.id === 'lidar')!.set?.(true);
    expect([store.get('cadastre'), store.get('grhq'), store.get('lidar')]).toEqual([true, true, true]);
    host.controls.find((c) => c.id === 'grhqOpacity')!.set?.(0.5);
    expect(store.get('grhqOpacity')).toBe(0.5);
    // Noms de lacs et rivières (toponymie complète)
    const waterNames = host.controls.find((c) => c.id === 'waterNames')!;
    expect(waterNames.pluginId).toBe('hydrography');
    expect(store.get('waterNames')).toBe(true);
    waterNames.set?.(false);
    expect(store.get('waterNames')).toBe(false);
    // Imagerie haute résolution découplée de la mosaïque régionale
    expect(store.get('hdImagery')).toBe(true);
    host.controls.find((c) => c.id === 'hdImagery')!.set?.(false);
    expect(store.get('hdImagery')).toBe(false);
    expect(store.get('imagery')).toBe(true);
    // Commande de navigation
    await host.run('view:top');
    expect(renderer.calls.topView).toBe(1);
    await host.run('view:reset');
    expect(renderer.calls.reset).toBe(1);
    await host.run('view:auto-rotate');
    expect(store.get('autoRotate')).toBe(true);
  });

  it('désactive un plugin et retire toutes ses contributions', () => {
    const { host, store, renderer, overlay } = setup();
    const cleanup = vi.fn();
    const plugin: HypermapPlugin = {
      id: 'demo', name: 'Démo',
      activate(api) {
        api.controls.add({ id: 'toggle', label: 'Activer', type: 'toggle', get: () => api.state.get('minimap'), set: (v) => api.state.set('minimap', v) });
        api.overlays.register({ id: 'demo-overlay', draw: () => {} });
        api.commands.register('demo:run', { title: 'Lancer', run: () => {} });
        api.presets.register({ id: 'demo-view', name: 'Vue démo', lon: -70, lat: 47, distanceKm: 200, yaw: 0, pitch: 30 });
        api.sources.register('demo:source', { kind: 'test' });
        api.state.subscribe('imagery', () => {});
        return cleanup;
      },
    };
    const info = host.register(plugin, 'external', 'demo');
    expect(info.status).toBe('loaded');
    expect(host.controls.some((c) => c.pluginId === 'demo')).toBe(true);
    expect(overlay.entries.has('demo-overlay')).toBe(true);
    expect(host.commands.has('demo:run')).toBe(true);
    expect(host.presets.map((p) => p.id)).toEqual(['demo-view']);
    expect(host.sources.has('demo:source')).toBe(true);
    expect(host.deactivate('demo')).toBe(true);
    expect(cleanup).toHaveBeenCalledOnce();
    expect(host.controls.some((c) => c.pluginId === 'demo')).toBe(false);
    expect(overlay.entries.has('demo-overlay')).toBe(false);
    expect(host.commands.has('demo:run')).toBe(false);
    expect(host.presets).toEqual([]);
    expect(host.sources.has('demo:source')).toBe(false);
    expect(host.infos.some((i) => i.id === 'demo')).toBe(false);
    expect(store.get('minimap')).toBe(true);
    expect(renderer.calls.topView).toBe(0);
  });

  it('annule proprement un plugin qui échoue en cours d’activation', () => {
    const { host, overlay } = setup();
    const remove = vi.fn();
    const bad: HypermapPlugin = {
      id: 'bad', name: 'Cassé',
      activate(api) {
        api.controls.add({ id: 'x', label: 'X', type: 'toggle', get: () => true });
        api.overlays.register({ id: 'bad-overlay', draw: () => {} });
        api.sources.register('bad:source', { kind: 'test' });
        throw new Error('boum');
      },
    };
    const info = host.register(bad, 'external');
    expect(info.status).toBe('error');
    expect(info.error).toContain('boum');
    expect(host.controls.some((c) => c.pluginId === 'bad')).toBe(false);
    expect(overlay.entries.has('bad-overlay')).toBe(false);
    expect(host.sources.has('bad:source')).toBe(false);
    expect(host.infos.at(-1)?.status).toBe('error');
    void remove;
  });

  it('refuse les doublons de plugin et de contrôle', () => {
    const { host } = setup();
    const ok = host.register({ id: 'p', name: 'P', activate: () => {} }, 'builtin');
    expect(ok.status).toBe('loaded');
    const dup = host.register({ id: 'p', name: 'P2', activate: () => {} }, 'builtin');
    expect(dup.status).toBe('error');
    expect(dup.error).toContain('déjà chargé');
    host.register({ id: 'q', name: 'Q', activate(api) { api.controls.add({ id: 'c', label: 'C', type: 'toggle', get: () => true }); api.controls.add({ id: 'c', label: 'C', type: 'toggle', get: () => true }); } }, 'builtin');
    expect(host.infos.find((i) => i.id === 'q')!.status).toBe('error');
    expect(host.controls.filter((c) => c.pluginId === 'q')).toHaveLength(0);
  });

  it('charge les plugins externes réels depuis plugins/ (soleil, graticule, mini-carte)', async () => {
    const { host, store, overlay } = setup();
    const fileUrl = (name: string) => pathToFileURL(path.join(process.cwd(), 'plugins', name, 'index.js')).href;
    const list = [
      { id: 'sunlight', name: 'Soleil & lumière', version: '1.0.0', entry: fileUrl('sunlight') },
      { id: 'graticule', name: 'Graticule', version: '1.0.0', entry: fileUrl('graticule') },
      { id: 'minimap', name: 'Mini-carte de situation', version: '1.0.0', entry: fileUrl('minimap') },
    ];
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ plugins: list }) })));
    const logSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      await host.loadExternal('/api/plugins');
    } finally {
      logSpy.mockRestore();
      vi.unstubAllGlobals();
    }
    expect(host.infos.map((i) => `${i.id}:${i.status}`)).toEqual(['sunlight:loaded', 'graticule:loaded', 'minimap:loaded']);
    expect(overlay.entries.has('graticule-lines')).toBe(true);
    expect(overlay.entries.has('minimap')).toBe(true);
    const sun = host.controls.find((c) => c.pluginId === 'sunlight' && c.id === 'sun-azimuth')!;
    sun.set?.(120); expect(store.get('sunAzimuth')).toBe(120);
    // Bouton d'ambiance : "Matin" règle azimut 100 / hauteur 20
    const buttons = host.controls.find((c) => c.pluginId === 'sunlight' && c.id === 'sun-presets')!;
    buttons.buttons!.find((b) => b.id === 'morning')!.onClick();
    expect(store.get('sunAzimuth')).toBe(100);
    expect(store.get('sunElevation')).toBe(20);
    const graticule = host.controls.find((c) => c.pluginId === 'graticule' && c.id === 'graticule-enabled')!;
    graticule.set?.(true); expect(store.get('graticule')).toBe(true);
    graticule.set?.(false); expect(store.get('graticule')).toBe(false);
    expect(host.sources.has('sunlight:ephemeris')).toBe(true);
    // Désactivation : l'overlay de la graticule disparaît, pas celui de la mini-carte.
    host.deactivate('graticule');
    expect(overlay.entries.has('graticule-lines')).toBe(false);
    expect(overlay.entries.has('minimap')).toBe(true);
    host.deactivate('minimap');
    expect(overlay.entries.has('minimap')).toBe(false);
  });
});

describe('OverlayManager', () => {
  function makeManager() {
    const calls: any[] = [];
    const ctx = new Proxy({} as any, {
      get(target, prop) {
        if (prop === 'canvas') return canvas;
        if (!(prop in target)) target[prop] = (...args: any[]) => { calls.push([prop, ...args]); };
        return target[prop];
      },
    });
    const canvas: any = { width: 0, height: 0, getContext: () => ctx };
    const manager = new OverlayManager(canvas);
    return { manager, calls, canvas };
  }
  const baseFrame = { width: 800, height: 600, dpr: 2, time: 0, dt: 0.016 } as any;
  it('redimensionne le canvas et dessine par zIndex croissant', () => {
    const { manager, calls, canvas } = makeManager();
    manager.resize(800, 600, 2);
    expect(canvas.width).toBe(1600); expect(canvas.height).toBe(1200);
    const order: string[] = [];
    manager.register({ id: 'haut', zIndex: 60, draw: () => order.push('haut') }, 'a');
    manager.register({ id: 'bas', zIndex: -5, draw: () => order.push('bas') }, 'a');
    manager.register({ id: 'defaut', draw: () => order.push('defaut') }, 'b');
    manager.draw(baseFrame);
    expect(order).toEqual(['bas', 'defaut', 'haut']);
    expect(calls.some(([name]) => name === 'clearRect')).toBe(true);
  });
  it('isole les erreurs d’un overlay et nettoie par propriétaire', () => {
    const { manager } = makeManager();
    manager.resize(800, 600, 2);
    const after = vi.fn();
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    manager.register({ id: 'bad', zIndex: 1, draw: () => { throw new Error('overlay cassé'); } }, 'x');
    manager.register({ id: 'ok', zIndex: 2, draw: after }, 'x');
    expect(() => manager.draw(baseFrame)).not.toThrow();
    expect(after).toHaveBeenCalledOnce();
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
    manager.unregisterOwner('x');
    expect(manager.ids()).toEqual([]);
  });
  it('refuse deux overlays du même identifiant', () => {
    const { manager } = makeManager();
    manager.register({ id: 'same', draw: () => {} }, 'a');
    expect(() => manager.register({ id: 'same', draw: () => {} }, 'b')).toThrow();
  });
});
