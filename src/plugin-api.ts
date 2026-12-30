import type { CameraPose } from './core/camera';
import type { AppState, CameraPreset, ProjectedPoint } from './types';

export interface ControlButton { id: string; label: string; title?: string; onClick: () => void | Promise<void>; active?: () => boolean; primary?: boolean }
export interface ControlSelectOption { value: string; label: string }

/** Contrôle déclaratif rendu dans la barre latérale, fourni par un plugin. */
export interface ControlDef {
  id: string;
  label: string;
  type: 'toggle' | 'slider' | 'select' | 'buttons' | 'note';
  hint?: string;
  order?: number;
  get?: () => unknown;
  set?: (value: any) => void;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  format?: (value: number) => string;
  options?: ControlSelectOption[];
  buttons?: ControlButton[];
  text?: string;
}
export interface RegisteredControl extends ControlDef { pluginId: string }

/** Contexte remis aux overlays 2D (canvas au-dessus de la scène WebGL). */
export interface OverlayFrame {
  ctx: CanvasRenderingContext2D;
  /** Dimensions CSS de la vue. */
  width: number; height: number; dpr: number; time: number; dt: number;
  pose: CameraPose;
  state: Readonly<AppState>;
  domain: { west: number; south: number; east: number; north: number; widthKm: number; heightKm: number; kLon: number; kLat: number };
  /** Projette un point géographique (altitude réelle en m, + décalage) en pixels CSS. */
  project(lon: number, lat: number, liftMeters?: number): ProjectedPoint;
  /** Projection rapide sans test d'occlusion terrain (pour polygones/marqueurs d'overlays). */
  projectFast?(lon: number, lat: number, liftMeters?: number): ProjectedPoint;
  heightAtLonLat(lon: number, lat: number): number;
  heightAtUv(u: number, v: number): number;
  toLonLat(u: number, v: number): { lon: number; lat: number };
  camera: CameraApi;
  terrain: TerrainApi;
  /** Emprise géographique visible approximative (pour préfiltre spatial des libellés). */
  visibleBBox?: [number, number, number, number] | null;
}
export interface OverlayDef {
  id: string;
  title?: string;
  /** Ordre de dessin : petit = dessous (la scène WebGL est toujours dessous), grand = dessus. */
  zIndex?: number;
  draw(ctx: CanvasRenderingContext2D, frame: OverlayFrame): void;
}
export interface CameraApi {
  get(): { lon: number; lat: number; x: number; y: number; yaw: number; pitch: number; distanceKm: number };
  flyTo(target: { lon?: number; lat?: number; distanceKm?: number; yaw?: number; pitch?: number }): void;
  orbit(deltaYaw: number, deltaPitch: number): void;
  topView(): void;
  reset(): void;
  setAutoRotate(enabled: boolean): void;
}
export interface TerrainApi {
  heightAtLonLat(lon: number, lat: number): number;
  heightAtUv(u: number, v: number): number;
  /** Altitude maximale de l'emprise (m). */
  maxMeters: number;
  domain(): OverlayFrame['domain'];
}
export interface StateApi {
  get<T = unknown>(key: string): T;
  set(key: string, value: unknown): void;
  toggle(key: string): void;
  subscribe(key: string, listener: (value: unknown) => void): () => void;
  all(): Readonly<AppState>;
}
export interface CommandDef { title: string; run: () => void | Promise<void>; shortcut?: string }
export interface SourceProvider { kind: string; [key: string]: unknown }

/** Surface publique offerte aux plugins (intégrés et externes). */
export interface PluginApi {
  readonly id: string;
  state: StateApi;
  controls: { add(control: ControlDef): () => void };
  overlays: { register(overlay: OverlayDef): () => void };
  commands: { register(id: string, command: CommandDef): () => void; run(id: string): Promise<void> };
  presets: { register(preset: CameraPreset): () => void };
  camera: CameraApi;
  terrain: TerrainApi;
  sources: { register(name: string, provider: SourceProvider): () => void; get(name: string): SourceProvider | undefined; list(): string[] };
  notify(message: string, tone?: 'info' | 'error'): void;
  log(...args: unknown[]): void;
}

export interface HypermapPlugin {
  id: string;
  name: string;
  description?: string;
  version?: string;
  activate(api: PluginApi): void | (() => void) | Promise<void | (() => void)>;
  deactivate?(): void;
}

export interface PluginInfo {
  id: string; name: string; description: string; version: string; origin: 'builtin' | 'external'; path?: string; status: 'loaded' | 'error' | 'skipped'; error?: string;
}
