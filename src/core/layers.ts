// Registre des calques de rendu : spécification unique de l'ordre de superposition, des opacités et des stades.
// Trois stades (du bas vers le haut) :
//   1. terrain   : surimpressions évaluées dans le shader du terrain (ordre fixe ; opacité seule) ;
//   2. webgl     : passes WebGL transparentes indépendantes, réordonnables entre elles ;
//   3. overlay2d : canvas 2D au-dessus de la scène WebGL, réordonnables entre eux.
// Les identifiants de `layerOrder` sont stockés de bas en haut ; l'interface les présente de haut en bas.

export type LayerStage = 'terrain' | 'webgl' | 'overlay2d';

export type LayerOpacityKey =
  | 'hdOpacity' | 'cadastreOpacity' | 'grhqOpacity' | 'lidarOpacity'
  | 'basinsOpacity' | 'vectorsOpacity' | 'detailOpacity' | 'vegetationOpacity' | 'networksOpacity' | 'boundariesOpacity'
  | 'graticuleOpacity' | 'labelsOpacity' | 'godsEyeOpacity' | 'realtyOpacity' | 'minimapOpacity';

export interface LayerSpec {
  id: string;
  label: string;
  hint: string;
  stage: LayerStage;
  opacityKey: LayerOpacityKey;
  defaultOpacity: number;
  /** Calque du shader terrain : son ordre relatif est fixe (seule l'opacité est réglable). */
  fixed?: boolean;
  /** Overlay 2D associé (pour le stade overlay2d). */
  overlayId?: string;
}

export const LAYERS: readonly LayerSpec[] = [
  // --- Stade terrain : ordre fixe dans le fragmenteur (base → bassins → relief → courbes → eau → HD → saison → Québec → brume).
  { id: 'hd', label: 'Imagerie haute résolution', hint: 'Mosaïque HD drapée dans le shader du terrain, sous les couches 3D et l’habillage 2D (ordre fixe)', stage: 'terrain', opacityKey: 'hdOpacity', defaultOpacity: 1, fixed: true },
  { id: 'cadastre', label: 'Cadastre (lots)', hint: 'Limites de lots drapées dans le shader du terrain (ordre fixe ; réglage détaillé aussi dans Données Québec)', stage: 'terrain', opacityKey: 'cadastreOpacity', defaultOpacity: 0.7, fixed: true },
  { id: 'grhq', label: 'GRHQ — hydrographie', hint: 'Hydrographie détaillée drapée dans le shader du terrain (ordre fixe)', stage: 'terrain', opacityKey: 'grhqOpacity', defaultOpacity: 0.82, fixed: true },
  { id: 'lidar', label: 'Lits d’écoulement LiDAR', hint: 'Lits LiDAR drapés dans le shader du terrain (ordre fixe)', stage: 'terrain', opacityKey: 'lidarOpacity', defaultOpacity: 0.9, fixed: true },

  // --- Stade WebGL : passes indépendantes, ordre par défaut = ordre historique du moteur.
  { id: 'basins', label: 'Contours des bassins', hint: 'Contours des bassins versants (le remplissage reste réglé par « Opacité des bassins »)', stage: 'webgl', opacityKey: 'basinsOpacity', defaultOpacity: 1 },
  { id: 'vectors', label: 'Voirie et rivières régionales', hint: 'Routes, rivières et rubans statiques z6–z11 (remplacés par le détail local quand il couvre la vue)', stage: 'webgl', opacityKey: 'vectorsOpacity', defaultOpacity: 1 },
  { id: 'detail', label: 'Détail local & bâtiments 3D', hint: 'Rues, rails, sentiers, eau et bâtiments 3D z12–z14', stage: 'webgl', opacityKey: 'detailOpacity', defaultOpacity: 1 },
  { id: 'vegetation', label: 'Végétation 3D (arbres reconstitués)', hint: 'Arbres 3D multi-sources (orthomosaïque fusionnée + modèle de scène + MNT) — zone modèle, ≤ 25 km', stage: 'webgl', opacityKey: 'vegetationOpacity', defaultOpacity: 1 },
  { id: 'networks', label: 'Réseaux (rails, électricité, ponts)', hint: 'Rails régionaux, lignes électriques et tabliers de ponts surélevés', stage: 'webgl', opacityKey: 'networksOpacity', defaultOpacity: 1 },
  { id: 'boundaries', label: 'Frontières', hint: 'Frontières internationales et provinciales/États', stage: 'webgl', opacityKey: 'boundariesOpacity', defaultOpacity: 1 },

  // --- Stade 2D : canvas superposé au-dessus de la scène WebGL.
  { id: 'graticule', label: 'Graticule', hint: 'Méridiens et parallèles (plugin Graticule)', stage: 'overlay2d', opacityKey: 'graticuleOpacity', defaultOpacity: 1, overlayId: 'graticule-lines' },
  { id: 'labels', label: 'Repères et libellés', hint: 'Villes, montagnes, eau, bassins, rues, échelle et curseur', stage: 'overlay2d', opacityKey: 'labelsOpacity', defaultOpacity: 1, overlayId: 'builtin-labels' },
  { id: 'godseye', label: "God's Eye View", hint: 'Vols, séismes, satellites, feux, infrastructures (plugin God’s Eye View)', stage: 'overlay2d', opacityKey: 'godsEyeOpacity', defaultOpacity: 1, overlayId: 'gods-eye-view-overlay' },
  { id: 'realty', label: 'Annonces RealtyAPI', hint: 'Pastilles de prix immobiliers (plugin RealtyAPI)', stage: 'overlay2d', opacityKey: 'realtyOpacity', defaultOpacity: 1, overlayId: 'realtyapi-overlay' },
  { id: 'minimap', label: 'Mini-carte', hint: 'Mini-carte de situation (plugin Minimap)', stage: 'overlay2d', opacityKey: 'minimapOpacity', defaultOpacity: 1, overlayId: 'minimap' },
];

export const LAYER_BY_ID: Record<string, LayerSpec> = Object.fromEntries(LAYERS.map((l) => [l.id, l]));

export const REORDERABLE_LAYERS = LAYERS.filter((l) => !l.fixed);
export const TERRAIN_LAYERS = LAYERS.filter((l) => l.stage === 'terrain');
export const WEBGL_LAYERS = LAYERS.filter((l) => l.stage === 'webgl');
export const OVERLAY_LAYERS = LAYERS.filter((l) => l.stage === 'overlay2d');

export const DEFAULT_LAYER_ORDER = REORDERABLE_LAYERS.map((l) => l.id).join(',');

const STAGE_ORDER: LayerStage[] = ['terrain', 'webgl', 'overlay2d'];

/** Normalise une liste d'identifiants : retire les inconnus/doublons et ajoute les calques manquants dans l'ordre par défaut. */
export function parseLayerOrder(raw: string | undefined | null): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of String(raw ?? '').split(',').map((s) => s.trim())) {
    if (!id || seen.has(id) || !LAYER_BY_ID[id] || LAYER_BY_ID[id].fixed) continue;
    seen.add(id); out.push(id);
  }
  for (const l of REORDERABLE_LAYERS) if (!seen.has(l.id)) out.push(l.id);
  return out;
}

/** Ordre par défaut sous forme de liste (bas → haut). */
export function defaultLayerList(): string[] {
  return parseLayerOrder(DEFAULT_LAYER_ORDER);
}

/** Calques d'un stade, dans l'ordre courant (bas → haut). */
export function layersOfStage(order: string[], stage: LayerStage): string[] {
  return order.filter((id) => LAYER_BY_ID[id]?.stage === stage);
}

/**
 * Déplace un calque d'une position (flèches ↑/↓ ou glisser-déposer) à l'intérieur de son stade.
 * `direction` : +1 = monter dans la pile (vers le haut / dessiné plus tard), -1 = descendre.
 * Retourne la nouvelle chaîne d'ordre, ou null si le mouvement est impossible.
 */
export function moveLayerInStage(rawOrder: string, id: string, direction: 1 | -1): string | null {
  const spec = LAYER_BY_ID[id];
  if (!spec || spec.fixed) return null;
  const order = parseLayerOrder(rawOrder);
  const stageIds = layersOfStage(order, spec.stage);
  const pos = stageIds.indexOf(id);
  const target = pos + direction;
  if (pos < 0 || target < 0 || target >= stageIds.length) return null;
  const other = stageIds[target];
  const i = order.indexOf(id), j = order.indexOf(other);
  [order[i], order[j]] = [order[j], order[i]];
  return order.join(',');
}

/** Déplace `dragId` juste avant ou après `targetId` dans son stade (glisser-déposer). */
export function moveLayerRelative(rawOrder: string, dragId: string, targetId: string, after: boolean): string | null {
  const a = LAYER_BY_ID[dragId], b = LAYER_BY_ID[targetId];
  if (!a || !b || a.fixed || b.fixed || a.stage !== b.stage || dragId === targetId) return null;
  const order = parseLayerOrder(rawOrder);
  const stageIds = layersOfStage(order, a.stage).filter((x) => x !== dragId);
  const t = stageIds.indexOf(targetId);
  if (t < 0) return null;
  stageIds.splice(t + (after ? 1 : 0), 0, dragId);
  // Réinjecte les identifiants du stade dans leur ordre courant global (les stades restent groupés dans l'ordre par défaut).
  const stageSet = new Set(stageIds);
  let k = 0;
  const merged: string[] = [];
  for (const x of order) merged.push(stageSet.has(x) ? stageIds[k++] : x);
  return merged.join(',');
}

export function overlayIdToLayerId(overlayId: string): string | null {
  const found = LAYERS.find((l) => l.overlayId === overlayId);
  return found ? found.id : null;
}

export function layerOverlayId(layerId: string): string | null {
  return LAYER_BY_ID[layerId]?.overlayId ?? null;
}

export function layerOpacity(state: Readonly<Record<string, unknown>>, layerId: string): number {
  const spec = LAYER_BY_ID[layerId];
  if (!spec) return 1;
  const raw = Number(state[spec.opacityKey]);
  return Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : spec.defaultOpacity;
}

export function layerStageLabel(stage: LayerStage): string {
  if (stage === 'terrain') return 'Fond (shader terrain — ordre fixe)';
  if (stage === 'webgl') return 'Scène 3D — calques WebGL (haut → bas)';
  return 'Habillage 2D (haut → bas)';
}
