import type { AppState, CameraPreset } from '../types';
import type { CommandDef, ControlDef, HypermapPlugin, OverlayDef, PluginApi, PluginInfo, RegisteredControl, SourceProvider } from '../plugin-api';
import type { Store } from './store';
import type { OverlayManager } from '../overlays/overlay-manager';
import type { HypermapRenderer } from '../engine/renderer';

export interface ExternalPluginEntry { id: string; name: string; description?: string; version?: string; entry: string; dir?: string }
export type RegistryListener = () => void;

interface ActivePlugin { plugin: HypermapPlugin; info: PluginInfo; disposers: Array<() => void> }

/** Charge, active et désactive les plugins ; détient leurs contributions (contrôles, overlays, commandes, sources). */
export class PluginHost {
  readonly controls: RegisteredControl[] = [];
  readonly presets: CameraPreset[] = [];
  readonly infos: PluginInfo[] = [];
  readonly commands = new Map<string, CommandDef>();
  readonly sources = new Map<string, SourceProvider>();
  private active = new Map<string, ActivePlugin>();
  private listeners = new Set<RegistryListener>();
  private getRenderer: () => HypermapRenderer;
  private notifyFn: (message: string, tone?: 'info' | 'error') => void;
  private seq = 0;

  /** Exécute une commande enregistrée (raccourci pour l'interface et les tests). */
  async run(id: string): Promise<void> {
    const cmd = this.commands.get(id);
    if (!cmd) throw new Error(`Commande inconnue : ${id}`);
    await cmd.run();
  }

  constructor(private store: Store<AppState>, private overlay: OverlayManager, getRenderer: () => HypermapRenderer, notify: (message: string, tone?: 'info' | 'error') => void) {
    this.getRenderer = getRenderer;
    this.notifyFn = notify;
  }

  onChange(listener: RegistryListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void { for (const l of this.listeners) l(); }

  private makeApi(pluginId: string, disposers: Array<() => void>): PluginApi {
    const store = this.store;
    const addDisposer = (fn: () => void) => { disposers.push(fn); return fn; };
    const self = this;
    return {
      id: pluginId,
      state: {
        get: (key) => store.get(key) as any,
        set: (key, value) => store.set(key, value),
        toggle: (key) => store.toggle(key),
        subscribe: (key, listener) => addDisposer(store.subscribeKey(key, listener)),
        all: () => store.all(),
      },
      controls: {
        add(control: ControlDef): () => void {
          if (!control?.id || !control?.label || !control?.type) throw new Error('Contrôle invalide : id, label et type sont requis');
          const full: RegisteredControl = { ...control, pluginId };
          if (self.controls.some((c) => c.pluginId === pluginId && c.id === control.id)) throw new Error(`Contrôle déjà enregistré : ${pluginId}/${control.id}`);
          self.controls.push(full);
          self.seq++;
          const remove = () => {
            const i = self.controls.indexOf(full);
            if (i >= 0) { self.controls.splice(i, 1); self.emit(); }
          };
          disposers.push(remove);
          self.emit();
          return remove;
        },
      },
      overlays: {
        register(overlay: OverlayDef): () => void {
          const unregister = self.overlay.register(overlay, pluginId);
          const dispose = () => { unregister(); disposers.splice(disposers.indexOf(dispose), 1); };
          addDisposer(dispose);
          return dispose;
        },
      },
      commands: {
        register(id: string, command: CommandDef): () => void {
          if (self.commands.has(id)) throw new Error(`Commande déjà enregistrée : ${id}`);
          self.commands.set(id, command);
          const dispose = () => { if (self.commands.get(id) === command) self.commands.delete(id); };
          addDisposer(dispose);
          return dispose;
        },
        run: async (id: string) => {
          const cmd = self.commands.get(id);
          if (!cmd) throw new Error(`Commande inconnue : ${id}`);
          await cmd.run();
        },
      },
      presets: {
        register(preset: CameraPreset): () => void {
          const existing = self.presets.findIndex((p) => p.id === preset.id);
          if (existing >= 0) self.presets.splice(existing, 1);
          self.presets.push(preset);
          self.emit();
          const dispose = () => { const i = self.presets.indexOf(preset); if (i >= 0) { self.presets.splice(i, 1); self.emit(); } };
          addDisposer(dispose);
          return dispose;
        },
      },
      get camera() { return self.getRenderer().cameraApi(); },
      get terrain() { return self.getRenderer().terrainApi(); },
      sources: {
        register(name: string, provider: SourceProvider): () => void {
          if (!name || !provider?.kind) throw new Error('Source invalide : nom et kind requis');
          if (self.sources.has(name)) throw new Error(`Source déjà enregistrée : ${name}`);
          self.sources.set(name, provider);
          const dispose = () => { if (self.sources.get(name) === provider) self.sources.delete(name); };
          addDisposer(dispose);
          return dispose;
        },
        get: (name) => self.sources.get(name),
        list: () => [...self.sources.keys()],
      },
      notify: (message, tone = 'info') => self.notifyFn(message, tone),
      log: (...args) => console.info(`[plugin:${pluginId}]`, ...args),
    };
  }

  /** Enregistre et active un plugin. En cas d'échec, renvoie un info en erreur sans lever. */
  register(plugin: HypermapPlugin, origin: 'builtin' | 'external', path?: string): PluginInfo {
    const id = String(plugin?.id || '').trim();
    const info: PluginInfo = { id: id || '(sans id)', name: plugin?.name || id || 'Plugin', description: plugin?.description || '', version: plugin?.version || '0.0.0', origin, path, status: 'loaded' };
    if (!id || typeof plugin?.activate !== 'function') {
      info.status = 'error'; info.error = 'Plugin invalide : id et fonction activate() requis';
      this.infos.push(info); this.emit(); return info;
    }
    if (this.active.has(id)) {
      info.status = 'error'; info.error = `Un plugin avec l'identifiant « ${id} » est déjà chargé`;
      this.infos.push(info); this.emit(); return info;
    }
    const disposers: Array<() => void> = [];
    const api = this.makeApi(id, disposers);
    try {
      const result = plugin.activate(api);
      if (typeof result === 'function') disposers.push(result);
      this.active.set(id, { plugin, info, disposers });
      this.infos.push(info);
    } catch (err) {
      for (const d of disposers.reverse()) { try { d(); } catch { /* ignore */ } }
      this.controls.splice(0, this.controls.length, ...this.controls.filter((c) => c.pluginId !== id));
      this.overlay.unregisterOwner(id);
      info.status = 'error'; info.error = (err as Error)?.message || String(err);
      console.error(`[HyperMap] Échec du plugin ${id}:`, err);
      this.infos.push(info);
    }
    this.emit();
    return info;
  }

  /** Désactive un plugin et retire toutes ses contributions. */
  deactivate(id: string): boolean {
    const entry = this.active.get(id);
    if (!entry) return false;
    for (const d of [...entry.disposers].reverse()) { try { d(); } catch (err) { console.warn('[HyperMap] disposer plugin', id, err); } }
    entry.disposers.length = 0;
    this.controls.splice(0, this.controls.length, ...this.controls.filter((c) => c.pluginId !== id));
    this.overlay.unregisterOwner(id);
    try { entry.plugin.deactivate?.(); } catch (err) { console.warn('[HyperMap] deactivate plugin', id, err); }
    this.active.delete(id);
    this.infos.splice(this.infos.indexOf(entry.info), 1);
    this.emit();
    return true;
  }

  /** Charge les plugins externes listés par le serveur local (/api/plugins). */
  async loadExternal(indexUrl = '/api/plugins'): Promise<void> {
    let list: ExternalPluginEntry[] = [];
    try {
      const res = await fetch(indexUrl, { cache: 'no-store' });
      if (!res.ok) return;
      list = (await res.json())?.plugins ?? [];
    } catch (err) {
      console.warn('[HyperMap] Index des plugins externes indisponible:', err);
      return;
    }
    for (const entry of list) {
      if (this.active.has(entry.id) || this.infos.some((i) => i.id === entry.id)) continue;
      let mod: any;
      try {
        mod = await import(/* @vite-ignore */ `${entry.entry}?v=${encodeURIComponent(entry.version || '0')}`);
      } catch (err) {
        const info: PluginInfo = { id: entry.id, name: entry.name || entry.id, description: entry.description || '', version: entry.version || '0.0.0', origin: 'external', path: entry.dir, status: 'error', error: `Import impossible : ${(err as Error)?.message || err}` };
        this.infos.push(info); this.emit();
        console.error('[HyperMap] import plugin externe:', err);
        continue;
      }
      const plugin: HypermapPlugin = mod?.default ?? mod?.plugin ?? mod;
      if (!plugin || typeof plugin !== 'object') {
        this.infos.push({ id: entry.id, name: entry.name || entry.id, description: entry.description || '', version: entry.version || '0.0.0', origin: 'external', path: entry.dir, status: 'error', error: 'Le module doit exporter un objet plugin par défaut' });
        this.emit();
        continue;
      }
      const merged: HypermapPlugin = {
        ...plugin,
        id: plugin.id || entry.id,
        name: plugin.name || entry.name || entry.id,
        description: plugin.description ?? entry.description ?? '',
        version: plugin.version || entry.version || '0.0.0',
      };
      this.register(merged, 'external', entry.dir || entry.entry);
    }
  }
}
