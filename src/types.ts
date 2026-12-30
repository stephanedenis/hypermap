import { DEFAULT_LAYER_ORDER } from './core/layers';
export interface BBox { west: number; south: number; east: number; north: number }
export interface CameraPreset { id: string; name: string; lon: number; lat: number; distanceKm: number; yaw: number; pitch: number }
export interface CameraConfig {
  fov: number; minDistanceKm: number; maxDistanceKm: number; minPitch: number; maxPitch: number; presets: CameraPreset[];
}
export interface ImagerySource {
  id: string; name: string; url: string; attribution: string; note?: string; license?: string;
  bytes: number; width: number; height: number; zoom: number; fallback?: string;
}
export interface OverlaySourceMeta { id: string; name: string; attribution: string; note: string; defaultOpacity: number; maxDistanceKm: number; order: number }
export interface VectorZoomSummary {
  zoom: number; url: string; bytes: number; stats: Record<string, number>; triangleCount: number; lineVertices: number; placeCount: number; peakCount: number;
}
export interface Manifest {
  version: number; generatedAt: string;
  region: { id: string; name: string; bbox: BBox; anchor: { lon: number; lat: number } };
  projection: { kLon: number; kLat: number; widthKm: number; heightKm: number };
  dem: { width: number; height: number; heightUrl: string; normalUrl: string; heightBytes: number; normalBytes: number; minMeters: number; maxMeters: number; meanMeters: number; stdMeters: number; source: string; sourceZoom: number };
  imagery: { width: number; height: number; defaultSource: string; sources: ImagerySource[] } | null;
  water: { maskUrl: string; width: number; height: number; zoom: number; bytes: number; polygonCount: number } | null;
  streets: { url: string; bytes: number; count: number; sourceZoom: number; labelZoom: number; classes: string[] } | null;
  railways?: { url: string; bytes: number; lines: number; points?: number; attribution: string } | null;
  powerLines?: { url: string; bytes: number; lines: number; minorLines?: number; points?: number; attribution: string } | null;
  bridges?: { url: string; bytes: number; lines: number; roadLines?: number; railLines?: number; totalKm?: number; attribution: string } | null;
  toponyms: { url: string; bytes: number; count: number; counts: ToponymCounts; source?: string } | null;
  vectors: { url: string; attribution: string; zooms: VectorZoomSummary[] };
  basins: { url: string; metaUrl: string; textureUrl: string; bytes: number; level: number; attribution: string; basinCount: number; labelCount: number } | null;
  camera: CameraConfig;
  attributions: string[];
}

export interface ToponymCounts { places: number; peaks: number; peakSummits?: number; hills: number; lakes: number; rivers: number; riverAnchors?: number; water: number; placeClasses?: Record<string, number> }
export interface WaterLabel { name: string; lon: number; lat: number; kind: 'lake' | 'river' | 'stream'; cls: string; score: number; size?: number; span?: number; altM?: number }
export interface ToponymsData { source?: string; generatedAt?: string; counts?: ToponymCounts; places: Place[]; peaks: Peak[]; water: WaterLabel[] }

export interface AppState {
  exaggeration: number;
  hypsometric: boolean;
  imagery: boolean;
  imagerySource: string;
  /** Ordre des calques réordonnables (bas → haut), voir src/core/layers.ts. */
  layerOrder: string;
  hdOpacity: number;
  basinsOpacity: number;
  vectorsOpacity: number;
  detailOpacity: number;
  networksOpacity: number;
  boundariesOpacity: number;
  graticuleOpacity: number;
  labelsOpacity: number;
  godsEyeOpacity: number;
  realtyOpacity: number;
  minimapOpacity: number;
  hdImagery: boolean;
  contours: boolean;
  water: boolean;
  rivers: boolean;
  roads: boolean;
  boundaries: boolean;
  basins: boolean;
  basinOpacity: number;
  basinLabels: boolean;
  places: boolean;
  peaks: boolean;
  roadNames: boolean;
  waterNames: boolean;
  lakeAltitudes: boolean;
  railways: boolean;
  powerLines: boolean;
  paths: boolean;
  buildings3d: boolean;
  vegetation3d: boolean;
  treeHeightScale: number;
  treeDensity: number;
  sunAzimuth: number;
  sunElevation: number;
  autoRotate: boolean;
  minimap: boolean;
  cadastre: boolean;
  cadastreOpacity: number;
  grhq: boolean;
  grhqOpacity: number;
  lidar: boolean;
  lidarOpacity: number;
  [key: string]: unknown;
}

export const DEFAULT_STATE: AppState = {
  exaggeration: 3,
  masterProfile: 'ultra',
  masterSharpness: 0.45,
  masterContrast: 0.18,
  masterSaturation: 1.08,
  hrdemRelief: true,
  hospitals: true,
  schools: false,
  adminBoundaries: true,
  socioChoropleth: false,
  socioIndicator: 'population',
  hypsometric: true,
  imagery: true,
  imagerySource: 'esri',
  layerOrder: DEFAULT_LAYER_ORDER,
  mutedModules: '',
  mutedGroups: '',
  hdOpacity: 1,
  basinsOpacity: 1,
  vectorsOpacity: 1,
  detailOpacity: 1,
  vegetationOpacity: 1,
  networksOpacity: 1,
  boundariesOpacity: 1,
  graticuleOpacity: 1,
  labelsOpacity: 1,
  godsEyeOpacity: 1,
  realtyOpacity: 1,
  territoryOpacity: 1,
  minimapOpacity: 1,
  hdImagery: true,
  contours: true,
  water: true,
  rivers: true,
  roads: true,
  boundaries: true,
  basins: true,
  basinOpacity: 0.24,
  basinLabels: true,
  places: true,
  peaks: true,
  roadNames: true,
  waterNames: true,
  lakeAltitudes: false,
  railways: true,
  powerLines: true,
  paths: true,
  buildings3d: true,
  vegetation3d: true,
  treeHeightScale: 1,
  treeDensity: 0.85,
  sunAzimuth: 315,
  sunElevation: 38,
  autoRotate: false,
  minimap: true,
  cadastre: false,
  cadastreOpacity: 0.7,
  grhq: false,
  grhqOpacity: 0.82,
  lidar: false,
  lidarOpacity: 0.9,
};

export interface ProbeInfo {
  lon: number; lat: number; x: number; y: number; heightMeters: number; basinId: number | null; basinName: string | null;
}
export interface Place { name: string; lon: number; lat: number; u: number; v: number; rank: number; cls: string; capital: number; population?: number }
export interface Peak { name: string; ele: number; lon: number; lat: number; u: number; v: number; rank: number; cls: string }
export interface RoadName { name: string; lon: number; lat: number; u?: number; v?: number; cls: string }
export interface LineRange {
  id: string; layer: 'river' | 'road' | 'boundary'; style: string; pass: string; order: number; color: string; alpha: number; widthKm: number; start: number; count: number; dash?: [number, number];
}
export interface VectorPackMeta {
  kind: 'vectors'; zoom: number; attribution?: string;
  lines: { vertices: string; stride: number; vertexCount: number; ranges: LineRange[] };
  places: Place[]; peaks: Peak[]; roadLabels?: RoadName[]; stats: Record<string, number>;
  sections: Record<string, { offset: number; length: number; count: number; type: string; itemSize: number }>;
}
export interface BasinLabel { name: string; hybasId: number; u: number; v: number; areaKm2: number; color: string }
export interface BasinPolygon { hybasId: number; name: string | null; areaKm2: number; rings: [number, number][][] }
export interface BasinLabelsMeta { level: number; attribution: string; labels: BasinLabel[]; polygons: BasinPolygon[] }
export interface RawHmpk { meta: any; buffer: ArrayBuffer; binStart: number }

export interface ProjectedPoint {
  x: number;
  y: number;
  visible: boolean;
  depth: number;
  /** Vrai si le relief masque ce point depuis la caméra (libellés 2D masqués). */
  occluded?: boolean;
}
