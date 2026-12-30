import type { Store } from '../core/store';
import type { PluginHost } from '../core/plugin-host';
import type { HypermapRenderer, FrameStats } from '../engine/renderer';
import type { AppState, CameraPreset, Manifest, ProbeInfo } from '../types';
import type { ControlButton, RegisteredControl } from '../plugin-api';
import { formatNumberFr } from '../core/math';
import { exagFromSlider, sliderFromExag } from '../core/exag-scale';
import { DEFAULT_LAYER_ORDER, LAYERS, LAYER_GROUPS, LAYER_MODULES, LAYER_BY_MODULE, MODULE_GROUP_BY_ID, layersOfStage, moveLayerInStage, moveLayerRelative, parseLayerOrder, moduleHasLayers, moduleGroup, isModuleMuted, isGroupMuted, setMutedInList, type LayerSpec } from '../core/layers';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Élément DOM manquant : #${id}`);
  return el as T;
};

/** Interface DOM : HUD, présets, contrôles déclaratifs des plugins, aide et notifications. */
export class AppUI {
  private store: Store<AppState>;
  private host: PluginHost;
  private renderer: HypermapRenderer;
  private manifest: Manifest;
  private controlUpdaters: Array<() => void> = [];
  private activePresetId: string | null = null;
  private toastTimer = 0;
  private unsubStore: () => void;
  private unsubRegistry: () => void;
  private maxPresetsShown = 0;
  private last3DPitch = 35;
  private searchResults: Array<{ name: string; kind: string; sub?: string; detail?: string; lon: number; lat: number; zoomKm?: number; source?: string }> = [];
  private searchActiveIndex = 0;
  private searchTimer = 0;
  private searchSeq = 0;
  private searchAbort: AbortController | null = null;
  private licensesData: any = null;
  private featuresData: any = null;
  private renderedLayerOrder = '';
  private renderedOverlaySig = '';
  private layerRows: Array<{ spec: LayerSpec; input: HTMLInputElement; out: HTMLElement }> = [];
  private dragLayerId: string | null = null;
  private bookmarksData: { version?: number; updatedAt?: string | null; lists?: string[]; bookmarks?: any[] } = { lists: ['Mes signets'], bookmarks: [] };
  private editingBookmarkId: string | null = null;
  private bookmarksLoading: Promise<void> | null = null;

  constructor(deps: { store: Store<AppState>; host: PluginHost; renderer: HypermapRenderer; manifest: Manifest }) {
    this.store = deps.store;
    this.host = deps.host;
    this.renderer = deps.renderer;
    this.manifest = deps.manifest;
    this.bindStaticControls();
    this.renderStaticInfo();
    this.renderPresets();
    this.renderControls();
    this.renderPluginStatus();
    this.unsubStore = this.store.subscribe(() => this.onStateChange());
    this.unsubRegistry = this.host.onChange(() => { this.renderPresets(); this.renderControls(); this.renderPluginStatus(); });
    this.onStateChange();
    this.updateMapControls();
    void this.loadBookmarks();
  }

  private bindStaticControls(): void {
    const range = $<HTMLInputElement>('exag-range');
    range.addEventListener('input', () => this.store.set('exaggeration', exagFromSlider(Number(range.value))));
    const quick = $('exag-presets');
    quick.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('button[data-exag]') as HTMLButtonElement | null;
      if (btn) this.store.set('exaggeration', Number(btn.dataset.exag));
    });
    $('btn-rotate').addEventListener('click', () => this.store.set('autoRotate', !this.store.get('autoRotate')));
    // Contrôles de carte façon Google Maps 3D : zoom +/−, bascule 2D/3D, boussole.
    $('mc-zoom-in').addEventListener('click', () => this.renderer.camera.zoomBy(0.72));
    $('mc-zoom-out').addEventListener('click', () => this.renderer.camera.zoomBy(1 / 0.72));
    $('mc-tilt').addEventListener('click', () => this.toggleTilt());
    $('mc-north').addEventListener('click', () => this.renderer.camera.setYaw(0));
    $('btn-reset').addEventListener('click', () => { this.renderer.resetView(); this.setActivePreset(this.manifest.camera.presets[0]?.id ?? null); });
    $('btn-link').addEventListener('click', () => void this.copyViewLink());
    $('btn-cache').addEventListener('click', () => void this.toggleCachePanel());
    $('cache-close').addEventListener('click', () => this.closeCachePanel());
    $('cache-panel').addEventListener('click', (e) => { if (e.target === $('cache-panel')) this.closeCachePanel(); });
    $('btn-licenses').addEventListener('click', () => void this.toggleLicensesPanel());
    $('licenses-close').addEventListener('click', () => this.closeLicensesPanel());
    $('licenses-panel').addEventListener('click', (e) => { if (e.target === $('licenses-panel')) this.closeLicensesPanel(); });
    $('btn-keys').addEventListener('click', () => void this.toggleKeysPanel());
    $('keys-close').addEventListener('click', () => this.closeKeysPanel());
    $('keys-panel').addEventListener('click', (e) => { if (e.target === $('keys-panel')) this.closeKeysPanel(); });
    $('btn-bookmarks').addEventListener('click', () => void this.toggleBookmarksPanel());
    $('bookmarks-close').addEventListener('click', () => this.closeBookmarksPanel());
    $('bookmarks-panel').addEventListener('click', (e) => { if (e.target === $('bookmarks-panel')) this.closeBookmarksPanel(); });
    $('bookmarks-content').addEventListener('click', (e) => void this.onBookmarksClick(e));
    $('bookmarks-content').addEventListener('submit', (e) => { e.preventDefault(); void this.onBookmarksSubmit(e); });
    $('bookmarks-content').addEventListener('change', (e) => { const t = e.target as HTMLInputElement; if (t.id === 'bm-import-file' && t.files?.[0]) { const mode = (document.getElementById('bm-import-mode') as HTMLSelectElement | null)?.value || 'merge'; void this.importBookmarkFile(t.files[0], mode); t.value = ''; } });
    $('keys-content').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('.keys-btn') as HTMLElement | null;
      if (!btn) return;
      const id = btn.dataset.key || '';
      if (btn.dataset.action === 'save') void this.saveApiKey(id);
      else if (btn.dataset.action === 'clear') void this.clearApiKey(id);
    });
    window.addEventListener('hypermap:open-licenses', () => void this.openLicensesPanel());
    $('lot-close').addEventListener('click', () => this.hideLotCard());
    const searchInput = $<HTMLInputElement>('search-input');
    searchInput.addEventListener('input', () => this.onSearchInput());
    searchInput.addEventListener('keydown', (e) => this.onSearchKey(e));
    $('search-clear').addEventListener('click', () => this.clearSearch());
    $('search-results').addEventListener('click', (e) => {
      const row = (e.target as HTMLElement).closest('.search-result') as HTMLElement | null;
      if (row && row.dataset.index != null) this.selectSearchResult(Number(row.dataset.index));
    });
    document.addEventListener('pointerdown', (e) => {
      const box = document.getElementById('search-box');
      if (box && !box.contains(e.target as Node)) this.closeSearchResults();
    });
    window.addEventListener('online', () => this.updateOfflineBadge());
    window.addEventListener('offline', () => { this.updateOfflineBadge(); this.toast('Connexion Internet perdue — le cache local est utilisé'); });
    this.updateOfflineBadge();
    $('layer-reset')?.addEventListener('click', () => this.resetLayerConfiguration());
    $('btn-shot').addEventListener('click', () => void this.saveScreenshot());
    $('btn-full').addEventListener('click', () => this.toggleFullscreen());
    $('btn-help').addEventListener('click', () => this.toggleHelp());
    $('help-close').addEventListener('click', () => this.closeHelp());
    $('help').addEventListener('click', (e) => { if (e.target === $('help')) this.closeHelp(); });
    window.addEventListener('fullscreenchange', () => { $('btn-full').classList.toggle('active', Boolean(document.fullscreenElement)); this.renderer.resize(); });
  }

  /** Bascule 2D (vue de dessus, nord en haut) ↔ 3D (relief incliné), comme le bouton 2D/3D de Google Maps. */
  private toggleTilt(): void {
    const s = this.renderer.camera.desired;
    if (s.pitch > 70) {
      this.renderer.camera.flyToXY(s.x, s.y, { pitch: this.last3DPitch, yaw: s.yaw });
    } else {
      this.last3DPitch = s.pitch;
      this.renderer.camera.flyToXY(s.x, s.y, { pitch: 89, yaw: 0 });
    }
    this.updateMapControls();
  }

  /** Synchronise l'état visuel des contrôles de carte avec la caméra (appelé 4×/s via setStats). */
  private updateMapControls(): void {
    if (!this.renderer?.camera) return;
    const s = this.renderer.camera.desired;
    const tiltBtn = $('mc-tilt');
    const tilted = s.pitch < 70;
    tiltBtn.textContent = tilted ? '2D' : '3D';
    tiltBtn.title = tilted ? 'Passer en vue 2D (vue de dessus)' : 'Passer en vue 3D (relief incliné)';
    tiltBtn.setAttribute('aria-pressed', String(tilted));
    const arrow = document.getElementById('mc-north-arrow');
    arrow?.style.setProperty('--bearing', `${-s.yaw}deg`);
    const cfg = this.manifest.camera;
    ($('mc-zoom-in') as HTMLButtonElement).disabled = s.distance <= cfg.minDistanceKm + 1e-3;
    ($('mc-zoom-out') as HTMLButtonElement).disabled = s.distance >= cfg.maxDistanceKm - 1e-3;
  }

  private renderStaticInfo(): void {
    $('attributions').innerHTML = this.manifest.attributions.map((a) => `<span>${escapeHtml(a)}</span>`).join('');
    $('exag-value').textContent = `${formatExag(this.store.get('exaggeration'))}`;
    const state = this.store.get('autoRotate');
    $('btn-rotate').classList.toggle('active', Boolean(state));
    $('btn-rotate').setAttribute('aria-pressed', String(Boolean(state)));
  }

  private currentPresets(): CameraPreset[] {
    return [...this.manifest.camera.presets, ...this.host.presets];
  }

  private renderPresets(): void {
    const container = $('presets');
    const presets = this.currentPresets();
    const signature = presets.map((p) => p.id).join('|');
    if (container.dataset.signature === signature) return;
    container.dataset.signature = signature;
    container.innerHTML = '';
    for (const preset of presets) {
      const btn = document.createElement('button');
      btn.className = 'preset-btn';
      btn.dataset.preset = preset.id;
      btn.textContent = preset.name;
      btn.title = `${preset.name} — touche ${presets.indexOf(preset) + 1}`;
      btn.addEventListener('click', () => {
        this.renderer.goToPreset(preset);
        this.setActivePreset(preset.id);
      });
      container.appendChild(btn);
    }
    this.maxPresetsShown = presets.length;
    this.setActivePreset(this.activePresetId ?? presets[0]?.id ?? null);
  }

  selectPreset(id: string | null): void { this.setActivePreset(id); }
  private setActivePreset(id: string | null): void {
    this.activePresetId = id;
    for (const el of document.querySelectorAll<HTMLElement>('.preset-btn')) el.classList.toggle('active', el.dataset.preset === id);
  }

  // ---------------------------------------------------------------- Contrôles des plugins + calques distribués
  private runUpdaters(): void { for (const u of this.controlUpdaters) { try { u(); } catch (err) { console.warn('[UI] mise à jour contrôle:', err); } } }

  private resetLayerConfiguration(): void {
    const updates: Record<string, unknown> = { layerOrder: DEFAULT_LAYER_ORDER, mutedModules: '', mutedGroups: '' };
    for (const l of LAYERS) updates[l.opacityKey] = l.defaultOpacity;
    this.store.update(updates as Partial<AppState>);
    this.toast('Calques, opacités et interrupteurs maîtres réinitialisés');
  }

  private renderControls(): void {
    const container = $('plugin-controls');
    container.innerHTML = '';
    this.controlUpdaters = [];
    this.layerRows = [];
    const order = parseLayerOrder(String(this.store.get('layerOrder') ?? DEFAULT_LAYER_ORDER));
    const overlayIds = this.renderer.overlay.ids();
    this.renderedLayerOrder = order.join(',');
    this.renderedOverlaySig = overlayIds.join(',');
    const loaded = this.host.infos.filter((info) => info.status === 'loaded');
    const byId = new Map(loaded.map((info) => [info.id, info]));
    const controlsOf = (pluginId: string) => this.host.controls.filter((c) => c.pluginId === pluginId).sort((a, b) => (a.order ?? 50) - (b.order ?? 50));
    const knownIds = new Set(LAYER_MODULES.map((m) => m.id));
    // Modules du registre + éventuels plugins externes non listés (rattachés à « habillage »).
    const moduleDefs: Array<{ id: string; group: string; fallback: boolean }> = LAYER_MODULES.map((m) => ({ id: m.id, group: m.group, fallback: false }));
    for (const info of loaded) if (!knownIds.has(info.id)) moduleDefs.push({ id: info.id, group: 'habillage', fallback: true });

    for (const groupSpec of LAYER_GROUPS) {
      const groupModules = moduleDefs.filter((m) => m.group === groupSpec.id && byId.has(m.id) && (controlsOf(m.id).length > 0 || moduleHasLayers(m.id)));
      if (!groupModules.length) continue;
      const groupEl = document.createElement('section');
      groupEl.className = 'module-group';
      groupEl.dataset.layerGroup = groupSpec.id;
      groupEl.title = groupSpec.hint;
      const groupHead = document.createElement('div');
      groupHead.className = 'module-group-head';
      const gTitle = document.createElement('span');
      gTitle.className = 'module-group-title';
      gTitle.textContent = groupSpec.label;
      groupHead.appendChild(gTitle);
      const groupHasLayers = groupModules.some((m) => moduleHasLayers(m.id));
      if (groupHasLayers) groupHead.appendChild(this.buildMasterSwitch('group', groupSpec.id, `Interrupteur maître du groupe « ${groupSpec.label} » : coupe tous les calques du groupe`));
      groupEl.appendChild(groupHead);
      const groupBody = document.createElement('div');
      groupBody.className = 'module-group-body';

      for (const mod of groupModules) {
        const info = byId.get(mod.id)!;
        const controls = controlsOf(mod.id);
        const layers = LAYER_BY_MODULE[mod.id] ?? [];
        const section = document.createElement('section');
        section.className = 'ctrl-group';
        section.dataset.plugin = mod.id;
        section.dataset.layerModule = mod.id;
        const head = document.createElement('div');
        head.className = 'group-head';
        const title = document.createElement('span');
        title.className = 'group-title';
        title.textContent = info.name;
        head.appendChild(title);
        const tools = document.createElement('span');
        tools.className = 'module-head-tools';
        if (info.origin === 'external') {
          const badge = document.createElement('span');
          badge.className = 'ext-badge';
          badge.textContent = 'plugin externe';
          tools.appendChild(badge);
        }
        if (layers.length) tools.appendChild(this.buildMasterSwitch('module', mod.id, `Interrupteur maître du module « ${info.name} » : coupe tous ses calques sans effacer leurs opacités`));
        head.appendChild(tools);
        section.appendChild(head);
        for (const control of controls) section.appendChild(this.buildControl(control));

        if (layers.length) {
          const box = document.createElement('div');
          box.className = 'module-layers';
          const lhead = document.createElement('div');
          lhead.className = 'module-layers-head';
          lhead.textContent = 'Calques & transparence';
          box.appendChild(lhead);
          let added = false;
          for (const stage of ['terrain', 'webgl', 'overlay2d'] as const) {
            let specs: LayerSpec[];
            let reorderable = false;
            if (stage === 'terrain') {
              specs = layers.filter((l) => l.stage === 'terrain');
            } else {
              reorderable = true;
              specs = layersOfStage(order, stage).map((id) => layers.find((l) => l.id === id)).filter((l): l is LayerSpec => Boolean(l)).reverse();
            }
            if (!specs.length) continue;
            const stageHead = document.createElement('div');
            stageHead.className = 'module-layer-stage';
            stageHead.textContent = stage === 'terrain' ? 'Fond (shader terrain — ordre fixe)' : stage === 'webgl' ? 'Scène 3D (haut → bas)' : 'Habillage 2D (haut → bas)';
            box.appendChild(stageHead);
            for (const spec of specs) { box.appendChild(this.buildLayerRow(spec, order, reorderable, overlayIds)); added = true; }
          }
          if (added) section.appendChild(box);
        }
        groupBody.appendChild(section);
      }
      groupEl.appendChild(groupBody);
      container.appendChild(groupEl);
    }
    this.runUpdaters();
    this.syncLayerPanel();
  }

  /** Interrupteur maître (module ou groupe) : coupe/restaure tous les calques associés. */
  private buildMasterSwitch(kind: 'module' | 'group', id: string, title: string): HTMLElement {
    const label = document.createElement('label');
    label.className = `master-switch ${kind}-master`;
    label.title = title;
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'switch-input';
    input.setAttribute(`data-${kind}-master`, id);
    input.setAttribute('aria-label', title);
    label.appendChild(input);
    const sw = document.createElement('span');
    sw.className = 'switch';
    label.appendChild(sw);
    input.addEventListener('change', () => {
      const key = kind === 'module' ? 'mutedModules' : 'mutedGroups';
      const next = setMutedInList(this.store.get(key), id, !input.checked);
      this.store.set(key, next);
    });
    return label;
  }

  private buildLayerRow(spec: LayerSpec, order: string[], reorderable: boolean, overlayIds: string[]): HTMLElement {
    const row = document.createElement('div');
    row.className = `layer-row${reorderable ? '' : ' fixed'}`;
    row.dataset.layer = spec.id;
    row.dataset.stage = spec.stage;
    row.title = spec.hint;
    const head = document.createElement('div');
    head.className = 'layer-row-head';
    if (reorderable) {
      const grip = document.createElement('span');
      grip.className = 'layer-grip';
      grip.textContent = '⋮⋮';
      grip.title = 'Glisser pour réordonner (même groupe)';
      grip.setAttribute('aria-hidden', 'true');
      head.appendChild(grip);
    }
    const name = document.createElement('span');
    name.className = 'layer-name';
    name.textContent = spec.label;
    head.appendChild(name);
    if (reorderable) {
      const stageIds = layersOfStage(order, spec.stage);
      const pos = stageIds.indexOf(spec.id);
      const arrows = document.createElement('span');
      arrows.className = 'layer-arrows';
      const mk = (dir: 1 | -1, label: string) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'layer-move';
        btn.dataset.move = String(dir);
        btn.textContent = dir > 0 ? '↑' : '↓';
        btn.title = `${label} (${spec.stage === 'webgl' ? 'scène 3D' : 'habillage 2D'})`;
        btn.setAttribute('aria-label', `${label} : ${spec.label}`);
        btn.disabled = dir > 0 ? pos >= stageIds.length - 1 : pos <= 0;
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const next = moveLayerInStage(String(this.store.get('layerOrder') ?? DEFAULT_LAYER_ORDER), spec.id, dir);
          if (next) this.store.set('layerOrder', next);
        });
        return btn;
      };
      arrows.appendChild(mk(1, 'Monter'));
      arrows.appendChild(mk(-1, 'Descendre'));
      head.appendChild(arrows);
    } else if (spec.stage === 'terrain') {
      const badge = document.createElement('span');
      badge.className = 'layer-badge';
      badge.textContent = 'fond';
      head.appendChild(badge);
    }
    if (spec.overlayId && !overlayIds.includes(spec.overlayId)) {
      row.classList.add('unavailable');
      name.title = 'Overlay non enregistré (plugin non chargé)';
    }
    row.appendChild(head);
    const opRow = document.createElement('div');
    opRow.className = 'layer-opacity-row';
    const input = document.createElement('input');
    input.type = 'range';
    input.className = 'layer-opacity';
    input.min = '0'; input.max = '1'; input.step = '0.05';
    input.setAttribute('aria-label', `Opacité — ${spec.label}`);
    input.addEventListener('input', () => {
      this.store.set(spec.opacityKey, Number(input.value));
      out.textContent = `${Math.round(Number(input.value) * 100)} %`;
    });
    const out = document.createElement('output');
    out.className = 'layer-opacity-value';
    opRow.appendChild(input);
    opRow.appendChild(out);
    row.appendChild(opRow);
    this.layerRows.push({ spec, input, out });
    if (reorderable) {
      row.draggable = true;
      row.addEventListener('dragstart', (e) => {
        this.dragLayerId = spec.id;
        row.classList.add('dragging');
        e.dataTransfer?.setData('text/plain', spec.id);
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
      });
      row.addEventListener('dragend', () => { this.dragLayerId = null; row.classList.remove('dragging'); for (const r of document.querySelectorAll('.layer-row.drop-target')) r.classList.remove('drop-target'); });
      row.addEventListener('dragover', (e) => {
        if (!this.dragLayerId || this.dragLayerId === spec.id) return;
        e.preventDefault();
        row.classList.add('drop-target');
      });
      row.addEventListener('dragleave', () => row.classList.remove('drop-target'));
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        row.classList.remove('drop-target');
        const dragId = this.dragLayerId || e.dataTransfer?.getData('text/plain') || '';
        if (!dragId || dragId === spec.id) return;
        const rect = row.getBoundingClientRect();
        // L'interface est affichée de haut en bas : déposer dans la moitié supérieure = au-dessus (plus haut dans la pile).
        const after = e.clientY < rect.top + rect.height / 2;
        const next = moveLayerRelative(String(this.store.get('layerOrder') ?? DEFAULT_LAYER_ORDER), dragId, spec.id, after);
        if (next) this.store.set('layerOrder', next);
      });
    }
    return row;
  }

  private syncLayerPanel(): void {
    const order = parseLayerOrder(String(this.store.get('layerOrder') ?? DEFAULT_LAYER_ORDER)).join(',');
    const overlaySig = this.renderer.overlay.ids().join(',');
    if (order !== this.renderedLayerOrder || overlaySig !== this.renderedOverlaySig) { this.renderControls(); return; }
    for (const row of this.layerRows) {
      const raw = Number(this.store.get(row.spec.opacityKey));
      const v = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : row.spec.defaultOpacity;
      if (document.activeElement !== row.input || Math.abs(Number(row.input.value) - v) > 1e-9) row.input.value = String(v);
      row.out.textContent = `${Math.round(v * 100)} %`;
    }
    const state = this.store.all();
    for (const input of document.querySelectorAll<HTMLInputElement>('[data-module-master]')) {
      const id = input.dataset.moduleMaster || '';
      input.checked = !isModuleMuted(state, id);
      const section = input.closest<HTMLElement>('.ctrl-group');
      const muted = isModuleMuted(state, id) || isGroupMuted(state, moduleGroup(id));
      section?.classList.toggle('muted', muted);
    }
    for (const input of document.querySelectorAll<HTMLInputElement>('[data-group-master]')) {
      const id = input.dataset.groupMaster || '';
      input.checked = !isGroupMuted(state, id);
      const group = input.closest<HTMLElement>('.module-group');
      group?.classList.toggle('muted', isGroupMuted(state, id));
      for (const mod of document.querySelectorAll<HTMLElement>(`[data-layer-module]`)) {
        const mid = mod.dataset.layerModule || '';
        if (moduleGroup(mid) !== id) continue;
        mod.classList.toggle('muted', isGroupMuted(state, id) || isModuleMuted(state, mid));
      }
    }
  }

  private buildControl(control: RegisteredControl): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = `ctrl ctrl-${control.type}`;
    wrap.dataset.control = `${control.pluginId}/${control.id}`;
    if (control.type === 'toggle') {
      const label = document.createElement('label');
      label.className = 'ctrl-toggle';
      label.innerHTML = `<span class="ctrl-text"><span class="ctrl-label">${escapeHtml(control.label)}</span>${control.hint ? `<span class="ctrl-hint">${escapeHtml(control.hint)}</span>` : ''}</span>`;
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.className = 'switch-input';
      label.appendChild(input);
      const sw = document.createElement('span');
      sw.className = 'switch';
      label.appendChild(sw);
      input.addEventListener('change', () => { control.set?.(input.checked); });
      wrap.appendChild(label);
      this.controlUpdaters.push(() => { input.checked = Boolean(control.get?.()); });
    } else if (control.type === 'slider') {
      const head = document.createElement('div');
      head.className = 'ctrl-head';
      head.innerHTML = `<span class="ctrl-label">${escapeHtml(control.label)}</span>`;
      const out = document.createElement('output');
      out.className = 'ctrl-value';
      head.appendChild(out);
      wrap.appendChild(head);
      const input = document.createElement('input');
      input.type = 'range';
      input.min = String(control.min ?? 0); input.max = String(control.max ?? 100); input.step = String(control.step ?? 1);
      input.setAttribute('aria-label', control.label);
      input.addEventListener('input', () => { control.set?.(Number(input.value)); });
      wrap.appendChild(input);
      if (control.hint) { const hint = document.createElement('div'); hint.className = 'ctrl-hint'; hint.textContent = control.hint; wrap.appendChild(hint); }
      const update = () => {
        const v = Number(control.get?.() ?? 0);
        if (document.activeElement !== input || Math.abs(Number(input.value) - v) > 1e-9) input.value = String(v);
        out.textContent = control.format ? control.format(v) : `${formatNumberFr(v, Number.isInteger(control.step ?? 1) ? 0 : 1)}${control.unit ?? ''}`;
      };
      this.controlUpdaters.push(update);
    } else if (control.type === 'select') {
      const head = document.createElement('div');
      head.className = 'ctrl-head';
      head.innerHTML = `<span class="ctrl-label">${escapeHtml(control.label)}</span>`;
      wrap.appendChild(head);
      const select = document.createElement('select');
      select.className = 'ctrl-select';
      for (const opt of control.options ?? []) {
        const o = document.createElement('option');
        o.value = opt.value; o.textContent = opt.label; select.appendChild(o);
      }
      select.addEventListener('change', () => control.set?.(select.value));
      wrap.appendChild(select);
      if (control.hint) { const hint = document.createElement('div'); hint.className = 'ctrl-hint'; hint.textContent = control.hint; wrap.appendChild(hint); }
      this.controlUpdaters.push(() => { const v = String(control.get?.() ?? ''); if (document.activeElement !== select) select.value = v; });
    } else if (control.type === 'buttons') {
      if (control.label) { const head = document.createElement('div'); head.className = 'ctrl-head'; head.innerHTML = `<span class="ctrl-label">${escapeHtml(control.label)}</span>`; wrap.appendChild(head); }
      const row = document.createElement('div');
      row.className = 'ctrl-buttons';
      const buttons = control.buttons ?? [];
      const els = buttons.map((btn: ControlButton) => {
        const b = document.createElement('button');
        b.className = 'mini-btn';
        b.textContent = btn.label;
        if (btn.title) b.title = btn.title;
        b.addEventListener('click', () => void btn.onClick());
        row.appendChild(b);
        return b;
      });
      wrap.appendChild(row);
      this.controlUpdaters.push(() => { buttons.forEach((btn, i) => els[i].classList.toggle('active', Boolean(btn.active?.()))); });
    } else if (control.type === 'note') {
      const title = control.label ? `<div class="ctrl-label">${escapeHtml(control.label)}</div>` : '';
      wrap.innerHTML = `${title}<p class="ctrl-note">${escapeHtml(control.text ?? '')}</p>`;
    }
    return wrap;
  }

  private renderPluginStatus(): void {
    const container = $('plugin-status');
    const infos = this.host.infos;
    if (!infos.length) { container.innerHTML = ''; return; }
    container.innerHTML = '';
    const details = document.createElement('details');
    details.className = 'plugin-list';
    const errors = infos.filter((i) => i.status === 'error').length;
    details.open = errors > 0;
    const summary = document.createElement('summary');
    summary.innerHTML = `<span>Plugins</span><span class="plugin-count">${infos.length} chargés${errors ? ` · ${errors} en erreur` : ''}</span>`;
    details.appendChild(summary);
    const list = document.createElement('div');
    list.className = 'plugin-rows';
    for (const info of infos) {
      const row = document.createElement('div');
      row.className = `plugin-row ${info.status}`;
      row.title = `${info.name} v${info.version} — ${info.description}${info.error ? `\nERREUR : ${info.error}` : ''}`;
      row.innerHTML = `<span class="status-dot"></span><span class="plugin-name">${escapeHtml(info.name)}</span><span class="plugin-meta">${info.origin === 'external' ? 'externe' : 'intégré'} · v${escapeHtml(info.version)}</span>`;
      list.appendChild(row);
    }
    details.appendChild(list);
    container.appendChild(details);
  }

  private onStateChange(): void {
    const exag = this.store.get('exaggeration');
    $('exag-value').textContent = formatExag(exag);
    const range = $<HTMLInputElement>('exag-range');
    const sliderValue = sliderFromExag(exag);
    if (document.activeElement !== range || Math.abs(Number(range.value) - sliderValue) > 0) range.value = String(sliderValue);
    for (const btn of document.querySelectorAll<HTMLButtonElement>('#exag-presets button')) btn.classList.toggle('active', Math.abs(Number(btn.dataset.exag) - exag) < 1e-6);
    const rot = Boolean(this.store.get('autoRotate'));
    $('btn-rotate').classList.toggle('active', rot);
    $('btn-rotate').setAttribute('aria-pressed', String(rot));
    this.runUpdaters();
    this.syncLayerPanel();
  }

  // ---------------------------------------------------------------- Boot / HUD / notifications
  setBootProgress(label: string, fraction: number | null): void {
    $('boot-status').textContent = label;
    const bar = $('boot-progress');
    if (fraction == null) { bar.classList.add('indeterminate'); bar.style.width = '40%'; }
    else { bar.classList.remove('indeterminate'); bar.style.width = `${Math.max(2, Math.min(100, fraction * 100))}%`; }
  }
  showBootError(message: string): void {
    $('boot-status').textContent = message;
    $('boot-status').classList.add('error');
    $('boot-progress').classList.remove('indeterminate');
    $('boot-progress').style.width = '100%';
    $('boot-progress').style.background = '#e4572e';
  }
  hideBoot(): void {
    const boot = $('boot');
    boot.classList.add('done');
    window.setTimeout(() => boot.classList.add('hidden'), 520);
  }

  setProbe(probe: ProbeInfo | null): void {
    if (!probe) {
      $('probe-coords').textContent = 'Survolez la carte';
      $('probe-elev').textContent = '—';
      $('probe-basin').textContent = '—';
      return;
    }
    const lat = `${Math.abs(probe.lat).toFixed(4).replace('.', ',')}° N`;
    const lon = `${Math.abs(probe.lon).toFixed(4).replace('.', ',')}° O`;
    $('probe-coords').textContent = `${lat} · ${lon}`;
    $('probe-elev').textContent = `${formatNumberFr(Math.round(probe.heightMeters))} m`;
    $('probe-basin').textContent = probe.basinId == null ? 'Bassin : hors données' : `Bassin : ${probe.basinName ?? 'HYBAS ' + probe.basinId}`;
  }

  setStats(stats: FrameStats): void {
    this.updateMapControls();
    const fpsEl = $('stat-fps');
    fpsEl.textContent = `${Math.round(stats.fps)} FPS`;
    fpsEl.classList.toggle('bad', stats.fps < 28);
    fpsEl.classList.toggle('warn', stats.fps >= 28 && stats.fps < 50);
    $('stat-tris').textContent = `${(stats.triangles / 1e6).toFixed(2).replace('.', ',')} M triangles`;
    const loading = this.renderer.vectors.isLoading(this.renderer.wantedVectorZoom);
    const scaleNote = this.renderer.renderScale < 0.995 ? ` (×${this.renderer.renderScale.toFixed(2).replace('.', ',')})` : '';
    $('stat-res').textContent = `${stats.width}×${stats.height}${scaleNote} · vecteurs z${stats.vectorZoom}${loading ? ' (chargement…)' : ''}`;
    $('hud-left').title = `${stats.gpu} · ${stats.patches} patches · ${stats.drawCalls} groupes de dessin · ${stats.frameMs.toFixed(1)} ms`;
  }

  toast(message: string, tone: 'info' | 'error' = 'info'): void {
    const el = $('toast');
    el.textContent = message;
    el.classList.toggle('error', tone === 'error');
    el.classList.add('show');
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => el.classList.remove('show'), 3400);
  }

  toggleHelp(): void { $('help').classList.toggle('hidden'); }
  closeHelp(): void { $('help').classList.add('hidden'); }
  isHelpOpen(): boolean { return !$('help').classList.contains('hidden'); }

  toggleFullscreen(): void {
    if (!document.fullscreenElement) void document.documentElement.requestFullscreen?.().catch(() => this.toast('Plein écran indisponible', 'error'));
    else void document.exitFullscreen?.();
  }

  // ---------------------------------------------------------------- Recherche intelligente
  private onSearchInput(): void {
    const input = $<HTMLInputElement>('search-input');
    const q = input.value.trim();
    $('search-clear').classList.toggle('hidden', q.length === 0);
    window.clearTimeout(this.searchTimer);
    if (!q) {
      this.searchAbort?.abort();
      this.searchResults = [];
      this.closeSearchResults();
      this.renderer.builtinOverlay.searchPin = null;
      return;
    }
    this.searchTimer = window.setTimeout(() => void this.runSearch(q), 220);
  }

  private async runSearch(q: string): Promise<void> {
    const seq = ++this.searchSeq;
    this.searchAbort?.abort();
    const ac = new AbortController();
    this.searchAbort = ac;
    const cam = this.renderer.camera.getState();
    const base = `/api/search?q=${encodeURIComponent(q)}&lat=${cam.lat.toFixed(4)}&lon=${cam.lon.toFixed(4)}`;
    // 1) Résultats locaux immédiats (hors-ligne, toponymie + rues)
    try {
      const res = await fetch(`${base}&online=0`, { signal: ac.signal, cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (seq !== this.searchSeq || $<HTMLInputElement>('search-input').value.trim() !== q) return;
      this.showSearchResults(data, q, false);
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
    }
    if (q.length < 2 || navigator.onLine === false) return;
    // 2) Adresses et lieux via Nominatim (mis en cache local), fusionnés aux résultats locaux
    try {
      const res = await fetch(`${base}&online=1`, { signal: ac.signal, cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (seq !== this.searchSeq || $<HTMLInputElement>('search-input').value.trim() !== q) return;
      this.showSearchResults(data, q, true);
    } catch { /* les résultats locaux restent affichés */ }
  }

  private showSearchResults(data: any, q: string, finalPass: boolean): void {
    const results = Array.isArray(data.results) ? data.results : [];
    this.searchResults = results;
    if (this.searchActiveIndex >= results.length) this.searchActiveIndex = 0;
    const panel = $('search-results');
    const iconFor = (kind: string): string => kind === 'address' ? '🏠' : kind === 'street' ? '🛣️' : kind === 'water' ? '💧' : kind === 'peak' ? '⛰️' : '📍';
    let html = '';
    if (!results.length) {
      html += `<div class="search-empty">${finalPass ? 'Aucun résultat pour « ' + escapeHtml(q) + ' »' : 'Recherche…'}</div>`;
    } else {
      html += results.map((r: any, i: number) => `<button class="search-result${i === this.searchActiveIndex ? ' active' : ''}" data-index="${i}" role="option" aria-selected="${i === this.searchActiveIndex}">
        <span class="sr-icon" aria-hidden="true">${iconFor(r.kind)}</span>
        <span class="sr-main"><span class="sr-name">${escapeHtml(r.name)}</span><span class="sr-detail">${escapeHtml(r.detail || r.sub || '')}</span></span>
        <span class="sr-kind">${escapeHtml(r.sub || '')}</span>
      </button>`).join('');
    }
    if (finalPass && results.length) {
      const note = data.online === false
        ? 'Résultats locaux uniquement (service d’adresses en ligne indisponible ou hors-ligne).'
        : (data.cached ? 'Adresses et lieux via OpenStreetMap / Nominatim (réponse en cache local).' : 'Adresses et lieux via OpenStreetMap / Nominatim ; les recherches sont mises en cache local.');
      html += `<div class="search-foot">${note}</div>`;
    }
    panel.innerHTML = html;
    panel.classList.remove('hidden');
  }

  private onSearchKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') { this.closeSearchResults(); return; }
    if (!this.searchResults.length) {
      if (e.key === 'Enter') e.preventDefault();
      return;
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); this.searchActiveIndex = (this.searchActiveIndex + 1) % this.searchResults.length; this.showSearchResults({ results: this.searchResults, online: true }, $<HTMLInputElement>('search-input').value.trim(), false); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); this.searchActiveIndex = (this.searchActiveIndex - 1 + this.searchResults.length) % this.searchResults.length; this.showSearchResults({ results: this.searchResults, online: true }, $<HTMLInputElement>('search-input').value.trim(), false); }
    else if (e.key === 'Enter') { e.preventDefault(); this.selectSearchResult(this.searchActiveIndex); }
  }

  private closeSearchResults(): void { $('search-results').classList.add('hidden'); }

  private selectSearchResult(index: number): void {
    const r = this.searchResults[index];
    if (!r) return;
    const input = $<HTMLInputElement>('search-input');
    input.value = r.name;
    $('search-clear').classList.remove('hidden');
    this.closeSearchResults();
    this.renderer.builtinOverlay.searchPin = { lon: r.lon, lat: r.lat, name: r.name, kind: r.kind, detail: r.sub || '' };
    const pitch = Math.max(32, this.renderer.camera.desired.pitch);
    this.renderer.camera.flyToLonLat(r.lon, r.lat, { distance: r.zoomKm || 8, pitch });
    this.setActivePreset(null);
  }

  private clearSearch(): void {
    const input = $<HTMLInputElement>('search-input');
    input.value = '';
    $('search-clear').classList.add('hidden');
    window.clearTimeout(this.searchTimer);
    this.searchAbort?.abort();
    this.searchResults = [];
    this.closeSearchResults();
    this.renderer.builtinOverlay.searchPin = null;
    input.focus();
  }

  private updateOfflineBadge(): void {
    const badge = document.getElementById('offline-badge');
    if (badge) badge.classList.toggle('hidden', navigator.onLine !== false);
  }

  private closeKeysPanel(): void { $('keys-panel').classList.add('hidden'); }

  private async toggleKeysPanel(): Promise<void> {
    const panel = $('keys-panel');
    if (!panel.classList.contains('hidden')) { panel.classList.add('hidden'); return; }
    await this.openKeysPanel();
  }

  private async openKeysPanel(): Promise<void> {
    const panel = $('keys-panel');
    panel.classList.remove('hidden');
    await this.refreshKeysPanel();
  }

  private renderKeysPanel(data: any): void {
    const content = $('keys-content');
    const keys = Array.isArray(data?.keys) ? data.keys : [];
    const rows = keys.map((k: any) => {
      const on = Boolean(k.configured);
      const src = k.source === 'file' ? 'fichier .env local' : k.source === 'env' ? 'variable d’environnement' : '';
      const link = k.url ? `<a href="${escapeHtml(k.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(k.url)}</a>` : '';
      return `<div class="keys-row" data-key="${escapeHtml(k.id)}">
        <div class="keys-head"><span class="keys-label">${escapeHtml(k.label || k.id)} · <code>${escapeHtml(k.id)}</code></span><span class="keys-status${on ? ' on' : ''}">${on ? 'Configurée' : 'Non configurée'}${src ? ` · ${escapeHtml(src)}` : ''}</span></div>
        <div class="keys-desc">${escapeHtml(k.description || '')} ${link}</div>
        <div class="keys-form">
          <input class="keys-input" id="keys-input-${escapeHtml(k.id)}" type="password" autocomplete="off" spellcheck="false" placeholder="${on ? 'Saisir une nouvelle clé pour remplacer…' : 'Saisir la clé…'}" aria-label="Nouvelle clé ${escapeHtml(k.label || k.id)}" />
          <button class="keys-btn" type="button" data-action="save" data-key="${escapeHtml(k.id)}">Enregistrer</button>
          ${on ? `<button class="keys-btn danger" type="button" data-action="clear" data-key="${escapeHtml(k.id)}">Effacer</button>` : ''}
        </div>
      </div>`;
    }).join('');
    content.innerHTML = `
      <p class="keys-intro">Les clés sont stockées <strong>uniquement côté serveur</strong> dans le fichier local <code class="cache-cmd">${escapeHtml(data?.file || '.env')}</code> (ignoré par Git, permissions 600) ou dans l’environnement. Elles ne sont jamais renvoyées au navigateur après enregistrement et ne sont pas journalisées. Les services concernés utilisent la nouvelle clé immédiatement, sans redémarrage.</p>
      ${rows || '<p class="lot-empty">Aucune clé configurable.</p>'}
      <p class="keys-foot">Sécurité : ne saisis une clé que sur ton serveur local (127.0.0.1). Le serveur refuse les requêtes cross-origin ; ne l’expose pas publiquement. Les clés restent soumises aux conditions de leurs fournisseurs (RealtyAPI, NASA FIRMS).</p>`;
  }

  private async refreshKeysPanel(): Promise<void> {
    const content = $('keys-content');
    try {
      const res = await fetch('/api/config/keys', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.renderKeysPanel(await res.json());
    } catch (err) {
      content.innerHTML = `<p class="lot-empty">Configuration des clés indisponible : ${escapeHtml((err as Error).message)}</p>`;
    }
  }

  private async saveApiKey(id: string): Promise<void> {
    const input = document.getElementById(`keys-input-${id}`) as HTMLInputElement | null;
    const value = input?.value.trim() || '';
    if (!value) { this.toast('Saisis une clé avant d’enregistrer', 'error'); return; }
    try {
      const res = await fetch('/api/config/keys', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, value }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      if (input) input.value = '';
      this.renderKeysPanel(data);
      window.dispatchEvent(new CustomEvent('hypermap:keys-updated'));
      this.toast(`Clé ${id} enregistrée côté serveur`, 'info');
    } catch (err) {
      this.toast(`Enregistrement impossible : ${(err as Error).message}`, 'error');
    }
  }

  private async clearApiKey(id: string): Promise<void> {
    try {
      const res = await fetch('/api/config/keys', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, value: '' }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      this.renderKeysPanel(data);
      window.dispatchEvent(new CustomEvent('hypermap:keys-updated'));
      this.toast(`Clé ${id} effacée`, 'info');
    } catch (err) {
      this.toast(`Suppression impossible : ${(err as Error).message}`, 'error');
    }
  }

  private closeLicensesPanel(): void { $('licenses-panel').classList.add('hidden'); }

  private async toggleLicensesPanel(): Promise<void> {
    const panel = $('licenses-panel');
    if (!panel.classList.contains('hidden')) { panel.classList.add('hidden'); return; }
    await this.openLicensesPanel();
  }

  private async openLicensesPanel(): Promise<void> {
    const panel = $('licenses-panel');
    panel.classList.remove('hidden');
    const content = $('licenses-content');
    if (this.licensesData && this.featuresData) { this.renderLicensesPanel(content); return; }
    content.innerHTML = '<p>Chargement du registre des licences…</p>';
    try {
      const [licRes, featRes] = await Promise.all([
        fetch('/plugins/gods-eye-view/licenses.json'),
        fetch('/plugins/gods-eye-view/features.json'),
      ]);
      if (!licRes.ok || !featRes.ok) throw new Error(`HTTP ${licRes.status}/${featRes.status}`);
      this.licensesData = await licRes.json();
      this.featuresData = await featRes.json();
      this.renderLicensesPanel(content);
    } catch (err) {
      content.innerHTML = `<p class="lot-empty">Registre des licences indisponible : ${escapeHtml((err as Error).message)}</p>`;
    }
  }

  private renderLicensesPanel(content: HTMLElement): void {
    const lic = this.licensesData || {};
    const feats = Array.isArray(this.featuresData?.features) ? this.featuresData.features : [];
    const pills = (commercial: string): string => {
      const c = String(commercial || '');
      const cls = /^non|NON/.test(c) ? 'warn' : /selon|conditions|—|partage/.test(c) ? 'part' : 'ok';
      return `<span class="lic-pill ${cls}">${escapeHtml(c || 'voir licence')}</span>`;
    };
    const licRow = (x: any): string => `<div class="license-row"><div class="license-head"><span class="license-title">${escapeHtml(x.title || x.id || '')}</span>${pills(x.commercial)}</div><div class="license-meta"><span class="lic-pill">${escapeHtml(x.license || '')}</span>${x.bundledIn ? `<span class="lic-pill">${escapeHtml(x.bundledIn)}</span>` : ''}</div><div class="license-attr">${escapeHtml(x.attribution || '')}</div></div>`;
    const section = (title: string, rows: any[]): string => rows?.length ? `<div class="licenses-section"><h3>${escapeHtml(title)}</h3><div class="licenses-list">${rows.map(licRow).join('')}</div></div>` : '';
    const fClass = (status: string): string => status === 'porté' ? 'port' : status.startsWith('porté') ? 'part' : 'none';
    const featuresHtml = feats.map((f: any) => `<div class="license-row"><div class="license-head"><span class="license-title">${escapeHtml(f.title || f.id || '')}</span><span class="feature-st ${fClass(String(f.status || ''))}">${escapeHtml(f.status || '')}</span></div><div class="license-attr">${escapeHtml(f.detail || '')}</div></div>`).join('');
    content.innerHTML = `
      <p class="licenses-intro">Registre des sources, licences et attributions de <strong>HyperMap</strong> et du portage local de <strong>God’s Eye View</strong> (code MIT de Bilawal Sidhu ; les données et modèles tiers conservent leurs licences propres). Le registre détaillé est aussi dans <code class="cache-cmd">docs/GODS_EYE_VIEW_DATA_SOURCES.md</code>, <code class="cache-cmd">THIRD_PARTY_NOTICES.md</code> et <code class="cache-cmd">DISCLAIMER.md</code>. Les données ne sont pas couvertes par la licence MIT du code ; respectez chaque licence (notamment TeleGeography CC BY-NC-SA 3.0 : usage non commercial ; OSM ODbL : attribution et partage à l’identique).</p>
      <div class="licenses-section"><h3>Fonctionnalités God’s Eye View — état du portage local</h3><div class="licenses-list">${featuresHtml || '<p class="cache-note">Catalogue indisponible.</p>'}</div></div>
      ${section('Code et bibliothèques', lic.code || [])}
      ${section('Sources live', lic.liveSources || [])}
      ${section('Jeux de données embarqués (licences distinctes du code)', lic.bundledSnapshots || [])}
      ${section('Modèles 3D d’origine (non copiés dans HyperMap)', lic.models || [])}
      ${section('Crédits conditionnels et données HyperMap', lic.conditional || [])}`;
  }

  private closeCachePanel(): void { $('cache-panel').classList.add('hidden'); }

  private async toggleCachePanel(): Promise<void> {
    const panel = $('cache-panel');
    if (!panel.classList.contains('hidden')) { panel.classList.add('hidden'); return; }
    panel.classList.remove('hidden');
    await this.refreshCachePanel();
  }

  private async refreshCachePanel(): Promise<void> {
    const content = $('cache-content');
    content.innerHTML = '<p>Lecture du cache local…</p>';
    try {
      const res = await fetch('/api/cache/stats', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const stats = await res.json();
      const fmtBytes = (b: number): string => {
        if (!Number.isFinite(b) || b < 1024) return `${Math.round(b || 0)} o`;
        if (b < 1048576) return `${(b / 1024).toFixed(1)} Ko`;
        if (b < 1073741824) return `${(b / 1048576).toFixed(1)} Mo`;
        return `${(b / 1073741824).toFixed(2)} Go`;
      };
      const rows = Object.entries(stats.categories || {}).sort((a, b) => (b[1] as any).bytes - (a[1] as any).bytes)
        .map(([id, cat]: [string, any]) => `<tr><td>${escapeHtml(cat.label || id)}</td><td class="num">${formatNumberFr(cat.files)}</td><td class="num">${fmtBytes(cat.bytes)}</td></tr>`).join('');
      const onlineText = navigator.onLine === false ? 'hors-ligne (cache local)' : 'en ligne';
      content.innerHTML = `
        <p>Le serveur local utilise un dossier de cache dédié pour toutes les données chargées à la demande (imagerie haute résolution, couches Données Québec, rues/eau détaillées, fiches de lots). Les données de base (MNT, imageries régionales, vecteurs, noms de rues, toponymie) restent locales dans <code class="cache-cmd">data/</code> : l’application fonctionne sans Internet pour la carte de base et pour toute zone déjà mise en cache.</p>
        <div class="cache-path">${escapeHtml(stats.root || '')}</div>
        <p><strong>État :</strong> ${onlineText} · <strong>${formatNumberFr(stats.totalFiles || 0)}</strong> fichier(s) · <strong>${fmtBytes(stats.totalBytes || 0)}</strong></p>
        <table class="cache-table">
          <thead><tr><th>Catégorie</th><th class="num">Fichiers</th><th class="num">Taille</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="3">Aucune donnée en cache pour le moment.</td></tr>'}</tbody>
        </table>
        <p class="cache-note">${escapeHtml(stats.note || '')}</p>
        <p class="cache-note">Pour précharger une vue avant une panne Internet : <code class="cache-cmd">npm run cache:preload -- --url "&lt;permalink&gt;"</code> ou <code class="cache-cmd">npm run cache:preload -- --preset montreal --dist 10 --cadastre --grhq</code>. Le dossier peut être déplacé avec la variable <code class="cache-cmd">HYPERMAP_CACHE_DIR</code>. Les données live (RealtyAPI : recherches 6 h / détails 7 j ; God’s Eye View : vols, séismes, satellites, feux) sont conservées dans <code class="cache-cmd">cache/realty/</code> et <code class="cache-cmd">cache/gev/</code> et restent servies hors-ligne même périmées.</p>`;
    } catch (err) {
      content.innerHTML = `<p class="lot-empty">Statistiques du cache indisponibles : ${escapeHtml((err as Error).message)}</p>`;
    }
  }

  hideLotCard(): void { $('lot-card').classList.add('hidden'); }

  /** Fiche d'information sur le lot cadastral au point cliqué (mode cadastre). */
  async inspectLotAt(lon: number, lat: number): Promise<void> {
    const card = $('lot-card');
    const content = $('lot-content');
    card.classList.remove('hidden');
    card.dataset.found = 'pending';
    content.innerHTML = `<div class="lot-eyebrow">Cadastre du Québec</div><div class="lot-number">Recherche du lot…</div><p class="lot-source">${lat.toFixed(5)}° N, ${Math.abs(lon).toFixed(5)}° O</p>`;
    try {
      const res = await fetch(`/api/cadastre/lot?lon=${lon.toFixed(6)}&lat=${lat.toFixed(6)}`);
      if (!res.ok) {
        let detail = `HTTP ${res.status}`;
        try { const j = await res.json(); if (j?.error) detail = j.error; } catch { /* ignore */ }
        throw new Error(detail);
      }
      const data = await res.json();
      if (!data.found || !data.lot) {
        card.dataset.found = 'false';
        content.innerHTML = `<div class="lot-eyebrow">Cadastre du Québec</div><div class="lot-number">Aucun lot</div><p class="lot-empty">Aucun lot rénové trouvé à ce point (le service cadastral couvre le Québec habité et le zoom maximal).</p><p class="lot-source">${lat.toFixed(5)}° N, ${Math.abs(lon).toFixed(5)}° O</p>`;
        return;
      }
      const lot = data.lot;
      card.dataset.found = 'true';
      const area = lot.areaM2 != null ? `${formatNumberFr(Math.round(lot.areaM2))} m²` : '—';
      const areaHa = lot.areaHa != null ? `${formatNumberFr(Math.round(lot.areaHa * 100) / 100)} ha` : '—';
      content.innerHTML = `
        <div class="lot-eyebrow">Cadastre du Québec · lot rénové</div>
        <div class="lot-number" id="lot-number">Lot ${escapeHtml(String(lot.noLot ?? '—'))}</div>
        <dl class="lot-grid">
          <dt>Aire</dt><dd>${area}</dd>
          <dt>Superficie</dt><dd>${areaHa}</dd>
          <dt>Point cliqué</dt><dd>${Number(lot.lat).toFixed(5)}° N, ${Math.abs(Number(lot.lon)).toFixed(5)}° O</dd>
          <dt>Clé interne</dt><dd>${escapeHtml(String(lot.objectId ?? '—'))}</dd>
        </dl>
        <p class="lot-source">${escapeHtml(lot.source || '© Gouvernement du Québec — Cadastre du Québec')} · mise en cache locale pour réouverture hors-ligne.</p>`;
    } catch (err) {
      card.dataset.found = 'error';
      content.innerHTML = `<div class="lot-eyebrow">Cadastre du Québec</div><div class="lot-number">Fiche indisponible</div><p class="lot-empty">${escapeHtml((err as Error).message)}</p><p class="lot-source">La fiche de lot nécessite le service du gouvernement du Québec au premier clic (puis cache local).</p>`;
    }
  }

  private async copyViewLink(): Promise<void> {
    // Demande une synchronisation immédiate de l'URL avant la copie (la caméra a pu bouger depuis le dernier tick).
    window.dispatchEvent(new Event('hypermap:sync-url'));
    const url = location.href;
    try {
      await navigator.clipboard.writeText(url);
      this.toast('Lien de la vue copié dans le presse-papiers');
    } catch {
      window.prompt('Lien de la vue :', url);
    }
  }

  async saveScreenshot(): Promise<void> {
    try {
      const blob = await this.renderer.screenshot();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
      a.href = url; a.download = `hypermap-${stamp}.png`;
      document.body.appendChild(a); a.click(); a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
      this.toast('Capture PNG enregistrée');
    } catch (err) {
      this.toast(`Capture impossible : ${(err as Error).message}`, 'error');
    }
  }

  // ---------------------------------------------------------------- Signets & lieux enregistrés (Google Takeout)
  private async loadBookmarks(): Promise<void> {
    if (this.bookmarksLoading) return this.bookmarksLoading;
    this.bookmarksLoading = (async () => {
      try {
        const res = await fetch('/api/bookmarks', { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        this.bookmarksData = await res.json();
      } catch { /* stockage local indisponible : on garde la liste vide */ }
      this.applyBookmarksToMap();
      const count = this.bookmarksData.bookmarks?.length ?? 0;
      const btn = document.getElementById('btn-bookmarks');
      if (btn) btn.title = `Signets et lieux enregistrés (${count}) — import Google Takeout / export KML`;
      if (!$('bookmarks-panel').classList.contains('hidden')) this.renderBookmarksPanel();
    })().finally(() => { this.bookmarksLoading = null; });
    return this.bookmarksLoading;
  }

  private applyBookmarksToMap(): void {
    const list = (this.bookmarksData.bookmarks ?? []).filter((b) => b && Number.isFinite(Number(b.lon)) && Number.isFinite(Number(b.lat)));
    this.renderer.builtinOverlay.bookmarks = list.map((b) => ({ id: String(b.id), name: String(b.name), lon: Number(b.lon), lat: Number(b.lat), list: b.list }));
  }

  private currentViewForBookmark(): { lon: number; lat: number; view: { dist: number; yaw: number; pitch: number; exag: number; imagerySource: string } } {
    const c = this.renderer.camera.getState();
    return {
      lon: Number(c.lon.toFixed(5)), lat: Number(c.lat.toFixed(5)),
      view: { dist: Number(c.distance.toFixed(3)), yaw: Number(c.yaw.toFixed(2)), pitch: Number(c.pitch.toFixed(2)), exag: Number(this.store.get('exaggeration')), imagerySource: String(this.store.get('imagerySource') || 'esri') },
    };
  }

  private bookmarksListOptions(selected?: string): string {
    const lists = [...new Set([...(this.bookmarksData.lists ?? ['Mes signets']), ...(this.bookmarksData.bookmarks ?? []).map((b) => String(b.list || 'Mes signets'))])];
    return lists.map((l) => `<option value="${escapeHtml(l)}"${l === selected ? ' selected' : ''}>${escapeHtml(l)}</option>`).join('');
  }

  private renderBookmarksPanel(): void {
    const content = $('bookmarks-content');
    const data = this.bookmarksData;
    const bookmarks = [...(data.bookmarks ?? [])].sort((a, b) => String(a.list || '').localeCompare(String(b.list || ''), 'fr') || String(a.name || '').localeCompare(String(b.name || ''), 'fr'));
    const lists = [...new Set([...(data.lists ?? ['Mes signets']), ...bookmarks.map((b) => String(b.list || 'Mes signets'))])];
    const cur = this.currentViewForBookmark();
    const groups = lists.map((list) => {
      const items = bookmarks.filter((b) => String(b.list || 'Mes signets') === list);
      if (!items.length) return '';
      const rows = items.map((b) => {
        const id = escapeHtml(String(b.id));
        if (this.editingBookmarkId === b.id) {
          return `<div class="bm-row" data-id="${id}"><form class="bm-edit-form" data-bm-edit="${id}">
            <div class="bm-form-row"><input class="bm-input" name="name" value="${escapeHtml(b.name || '')}" placeholder="Nom" required maxlength="200"><input class="bm-input" name="list" list="bm-lists" value="${escapeHtml(b.list || 'Mes signets')}" placeholder="Liste"></div>
            <div class="bm-form-row"><input class="bm-input" name="note" value="${escapeHtml(b.note || '')}" placeholder="Note"><input class="bm-input" name="address" value="${escapeHtml(b.address || '')}" placeholder="Adresse"></div>
            <div class="bm-form-row"><input class="bm-input" name="lon" type="number" step="0.00001" value="${Number(b.lon)}" placeholder="Longitude"><input class="bm-input" name="lat" type="number" step="0.00001" value="${Number(b.lat)}" placeholder="Latitude"><button class="bm-btn primary" type="submit">Enregistrer</button><button class="bm-btn" type="button" data-bm-action="cancel-edit">Annuler</button></div>
          </form></div>`;
        }
        const src = b.source === 'google-takeout' ? '<span class="bm-src">Google Takeout</span>' : b.source === 'local' ? '' : `<span class="bm-src">${escapeHtml(String(b.source || ''))}</span>`;
        const meta = [
          `${formatNumberFr(Number(b.lat), 5)}°, ${formatNumberFr(Number(b.lon), 5)}°`,
          b.address ? escapeHtml(b.address) : '',
          b.note ? escapeHtml(b.note) : '',
        ].filter(Boolean).join(' · ');
        return `<div class="bm-row" data-id="${id}">
          <div class="bm-main"><div class="bm-name">★ ${escapeHtml(b.name || 'Sans nom')}${src}</div><div class="bm-meta">${meta}</div></div>
          <div class="bm-actions"><button class="bm-btn primary" type="button" data-bm-action="go" data-id="${id}">Aller</button><button class="bm-btn" type="button" data-bm-action="edit" data-id="${id}">Modifier</button><button class="bm-btn danger" type="button" data-bm-action="delete" data-id="${id}">Supprimer</button></div>
        </div>`;
      }).join('');
      return `<section class="bm-group" data-bm-list="${escapeHtml(list)}"><div class="bm-group-head">★ ${escapeHtml(list)} · ${items.length}</div>${rows}</section>`;
    }).join('');
    content.innerHTML = `
      <p class="bm-intro">Les signets sont stockés localement dans <code>cache/bookmarks/bookmarks.json</code> (ignoré par Git). Google n’expose pas d’API publique pour les lieux enregistrés d’un compte : importe ton export <strong>Google Takeout</strong> (<em>Saved Places.json</em>, KML ou CSV), édite les lieux ici, puis réexporte en <strong>KML</strong> (Google My Maps), GeoJSON ou CSV.</p>
      <form id="bm-add-form" class="bm-form">
        <div class="bm-form-row"><input class="bm-input" id="bm-name" name="name" placeholder="Nom du signet (vue actuelle)" maxlength="200"><input class="bm-input" id="bm-list" name="list" list="bm-lists" value="Mes signets" placeholder="Liste"></div>
        <div class="bm-form-row"><input class="bm-input" id="bm-note" name="note" placeholder="Note (optionnel)" maxlength="2000"><button class="keys-btn" type="submit">★ Ajouter la vue actuelle</button></div>
        <datalist id="bm-lists">${this.bookmarksListOptions()}</datalist>
        <div class="bm-coords">Vue actuelle : ${formatNumberFr(cur.lat, 5)}°, ${formatNumberFr(cur.lon, 5)}° · zoom ${formatNumberFr(cur.view.dist, 2)} km · ${cur.view.imagerySource}</div>
      </form>
      <div class="bm-tools">
        <label class="keys-btn bm-file-label" title="Importer Saved Places.json, KML ou CSV exporté de Google Takeout / Google My Maps">Importer Google Takeout<input id="bm-import-file" type="file" accept=".json,.geojson,.kml,.csv,application/json,application/geo+json,application/vnd.google-earth.kml+xml,text/csv" hidden></label>
        <select id="bm-import-mode" class="bm-select" title="Mode d’import"><option value="merge">Fusionner</option><option value="replace">Remplacer tout</option></select>
        <span class="bm-sep"></span>
        <select id="bm-export-format" class="bm-select" title="Format d’export"><option value="kml">KML (Google My Maps)</option><option value="geojson">GeoJSON</option><option value="csv">CSV</option></select>
        <button class="keys-btn" type="button" data-bm-action="export">Exporter</button>
      </div>
      ${groups || '<p class="bm-empty">Aucun signet pour l’instant : ajoute la vue actuelle ou importe tes lieux enregistrés Google Takeout.</p>'}
      <p class="keys-foot">Astuce : dans Google Takeout, coche « Maps (your places) » ; le fichier <em>Saved Places.json</em> (ou un KML/CSV de Google My Maps) s’importe tel quel. Les coordonnées et notes restent modifiables localement ; aucune donnée n’est envoyée à Google.</p>`;
  }

  private async toggleBookmarksPanel(): Promise<void> {
    const panel = $('bookmarks-panel');
    if (!panel.classList.contains('hidden')) { this.closeBookmarksPanel(); return; }
    panel.classList.remove('hidden');
    await this.loadBookmarks();
    this.renderBookmarksPanel();
  }
  private closeBookmarksPanel(): void { $('bookmarks-panel').classList.add('hidden'); this.editingBookmarkId = null; }

  private async onBookmarksClick(e: Event): Promise<void> {
    const target = (e.target as HTMLElement).closest<HTMLElement>('[data-bm-action]');
    if (!target) return;
    const action = target.dataset.bmAction;
    const id = target.dataset.id || '';
    if (action === 'export') {
      const fmt = (document.getElementById('bm-export-format') as HTMLSelectElement | null)?.value || 'kml';
      const a = document.createElement('a');
      a.href = `/api/bookmarks/export?format=${encodeURIComponent(fmt)}`;
      a.download = `hypermap-signets.${fmt === 'geojson' ? 'geojson' : fmt}`;
      document.body.appendChild(a); a.click(); a.remove();
      this.toast(`Export ${fmt.toUpperCase()} lancé`);
      return;
    }
    if (action === 'go') {
      const b = (this.bookmarksData.bookmarks ?? []).find((x) => x.id === id);
      if (!b) return;
      const v = b.view || {};
      const dist = Math.max(0.1, Math.min(80, Number(v.dist) || 8));
      this.closeBookmarksPanel();
      this.renderer.camera.flyToLonLat(Number(b.lon), Number(b.lat), { distance: dist, yaw: Number.isFinite(Number(v.yaw)) ? Number(v.yaw) : undefined, pitch: Number.isFinite(Number(v.pitch)) ? Number(v.pitch) : 35 });
      if (Number.isFinite(Number(v.exag))) this.store.set('exaggeration', Number(v.exag));
      if (v.imagerySource && this.manifest.imagery?.sources?.some((s) => s.id === v.imagerySource)) this.store.set('imagerySource', String(v.imagerySource));
      return;
    }
    if (action === 'edit') { this.editingBookmarkId = id; this.renderBookmarksPanel(); return; }
    if (action === 'cancel-edit') { this.editingBookmarkId = null; this.renderBookmarksPanel(); return; }
    if (action === 'delete') {
      try {
        const res = await fetch(`/api/bookmarks/${encodeURIComponent(id)}`, { method: 'DELETE' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        this.toast('Signet supprimé');
        await this.loadBookmarks();
        this.renderBookmarksPanel();
      } catch (err) { this.toast(`Suppression impossible : ${(err as Error).message}`, 'error'); }
    }
  }

  private async onBookmarksSubmit(e: Event): Promise<void> {
    const form = e.target as HTMLFormElement;
    try {
      if (form.id === 'bm-add-form') {
        const cur = this.currentViewForBookmark();
        const name = ((document.getElementById('bm-name') as HTMLInputElement | null)?.value || '').trim() || `Vue ${formatNumberFr(cur.lat, 3)}°, ${formatNumberFr(cur.lon, 3)}°`;
        const list = ((document.getElementById('bm-list') as HTMLInputElement | null)?.value || '').trim() || 'Mes signets';
        const note = ((document.getElementById('bm-note') as HTMLInputElement | null)?.value || '').trim();
        const res = await fetch('/api/bookmarks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, list, note, lon: cur.lon, lat: cur.lat, view: cur.view, source: 'local' }) });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
        this.toast(`Signet « ${name} » ajouté`);
        await this.loadBookmarks();
        this.renderBookmarksPanel();
        return;
      }
      const editId = form.dataset.bmEdit;
      if (editId) {
        const fd = new FormData(form);
        const body: Record<string, unknown> = {
          name: String(fd.get('name') || '').trim(), list: String(fd.get('list') || '').trim() || 'Mes signets',
          note: String(fd.get('note') || ''), address: String(fd.get('address') || ''),
          lon: Number(fd.get('lon')), lat: Number(fd.get('lat')),
        };
        const res = await fetch(`/api/bookmarks/${encodeURIComponent(editId)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
        this.editingBookmarkId = null;
        this.toast('Signet mis à jour');
        await this.loadBookmarks();
        this.renderBookmarksPanel();
      }
    } catch (err) { this.toast(`Enregistrement impossible : ${(err as Error).message}`, 'error'); }
  }

  private async importBookmarkFile(file: File, mode: string): Promise<void> {
    try {
      const content = await file.text();
      const res = await fetch('/api/bookmarks/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filename: file.name, content, mode }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      this.toast(`Import ${data.format || file.name} : ${data.imported ?? 0} ajouté(s), ${data.updated ?? 0} mis à jour`);
      await this.loadBookmarks();
      this.renderBookmarksPanel();
    } catch (err) { this.toast(`Import impossible : ${(err as Error).message}`, 'error'); }
  }

  dispose(): void { this.unsubStore(); this.unsubRegistry(); }
}

function formatExag(v: number): string {
  return `${Number.isInteger(v) ? v : v.toFixed(1).replace('.', ',')}×`;
}
function escapeHtml(text: string): string {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}
