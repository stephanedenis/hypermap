import { describe, it, expect } from 'vitest';
import {
  LAYERS, DEFAULT_LAYER_ORDER, TERRAIN_LAYERS, WEBGL_LAYERS, OVERLAY_LAYERS,
  parseLayerOrder, layersOfStage, moveLayerInStage, moveLayerRelative,
  overlayIdToLayerId, layerOpacity, LAYER_GROUPS, LAYER_MODULES, LAYER_BY_MODULE, moduleHasLayers,
  parseMuteList, isModuleMuted, isGroupMuted, setMutedInList, effectiveLayerOpacity, moduleGroup,
} from '../../src/core/layers';
import { DEFAULT_STATE } from '../../src/types';

describe('registre des calques', () => {
  it('définit un ordre par défaut complet, des stades cohérents et des clés d’opacité dans l’état', () => {
    const list = parseLayerOrder(DEFAULT_LAYER_ORDER);
    expect(list).toEqual([...WEBGL_LAYERS, ...OVERLAY_LAYERS].map((l) => l.id));
    expect(TERRAIN_LAYERS.every((l) => l.fixed && l.stage === 'terrain')).toBe(true);
    expect(new Set(LAYERS.map((l) => l.id)).size).toBe(LAYERS.length);
    expect(new Set(LAYER_KEYS()).size).toBe(LAYERS.length);
    for (const l of LAYERS) {
      expect(l.defaultOpacity).toBeGreaterThanOrEqual(0);
      expect(l.defaultOpacity).toBeLessThanOrEqual(1);
      expect(DEFAULT_STATE[l.opacityKey]).toBe(l.defaultOpacity);
    }
    expect(DEFAULT_STATE.layerOrder).toBe(DEFAULT_LAYER_ORDER);
    expect(parseLayerOrder('inconnu,detail,detail')).toEqual(expect.arrayContaining(['detail', 'basins', 'minimap']));
  });

  it('réordonne uniquement à l’intérieur d’un même stade (flèches et glisser-déposer)', () => {
    const base = DEFAULT_LAYER_ORDER;
    const up = moveLayerInStage(base, 'networks', 1)!;
    expect(layersOfStage(parseLayerOrder(up), 'webgl')).toEqual(['basins', 'vectors', 'detail', 'vegetation', 'boundaries', 'networks']);
    expect(moveLayerInStage(up, 'networks', 1)).toBeNull();
    expect(moveLayerInStage(up, 'networks', -1)).toBe(base);
    expect(moveLayerInStage(base, 'hd', 1)).toBeNull();
    const drag = moveLayerRelative(base, 'basins', 'networks', true)!;
    expect(layersOfStage(parseLayerOrder(drag), 'webgl')).toEqual(['vectors', 'detail', 'vegetation', 'networks', 'basins', 'boundaries']);
    expect(moveLayerRelative(base, 'basins', 'minimap', true)).toBeNull();
  });

  it('distribue chaque calque dans un module et un groupe avec interrupteurs maîtres', () => {
    expect(LAYERS.every((l) => LAYER_BY_MODULE[l.moduleId]?.includes(l))).toBe(true);
    expect(new Set(LAYERS.map((l) => l.moduleId)).size).toBe(11);
    expect(LAYER_GROUPS.map((g) => g.id)).toEqual(['socle', 'scene', 'territoire', 'habillage']);
    expect(LAYER_MODULES.every((m) => LAYER_GROUPS.some((g) => g.id === m.group))).toBe(true);
    expect(moduleHasLayers('altimetry')).toBe(true);
    expect(moduleHasLayers('quebec-data')).toBe(true);
    expect(moduleHasLayers('sunlight')).toBe(false);
    expect(moduleHasLayers('territory')).toBe(true);
    expect(moduleGroup('territory')).toBe('territoire');
    expect(moduleGroup('hydrography')).toBe('scene');
    expect(moduleGroup('quebec-data')).toBe('socle');
    expect(moduleGroup('altimetry')).toBe('socle');
    expect(moduleGroup('minimap')).toBe('habillage');
    expect(parseMuteList('a, b,,a')).toEqual(['a', 'b']);
    expect(isModuleMuted({ mutedModules: 'hydrography' }, 'hydrography')).toBe(true);
    expect(isGroupMuted({ mutedGroups: 'scene' }, 'scene')).toBe(true);
    expect(setMutedInList('a,b', 'c', true)).toBe('a,b,c');
    expect(setMutedInList('a,b', 'a', false)).toBe('b');
    expect(effectiveLayerOpacity({ detailOpacity: 0.5 }, 'detail')).toBe(0.5);
    expect(effectiveLayerOpacity({ detailOpacity: 0.5, mutedModules: 'networks' }, 'detail')).toBe(0);
    expect(effectiveLayerOpacity({ detailOpacity: 0.5, mutedGroups: 'scene' }, 'detail')).toBe(0);
    expect(effectiveLayerOpacity({ cadastreOpacity: 0.7, mutedModules: 'quebec-data' }, 'cadastre')).toBe(0);
    expect(DEFAULT_STATE.mutedModules).toBe('');
    expect(DEFAULT_STATE.mutedGroups).toBe('');
  });

  it('associe les overlays 2D, lit les opacités bornées et reste compatible avec les valeurs invalides', () => {
    expect(overlayIdToLayerId('builtin-labels')).toBe('labels');
    expect(overlayIdToLayerId('graticule-lines')).toBe('graticule');
    expect(overlayIdToLayerId('gods-eye-view-overlay')).toBe('godseye');
    expect(overlayIdToLayerId('realtyapi-overlay')).toBe('realty');
    expect(overlayIdToLayerId('territory-overlay')).toBe('territory');
    expect(overlayIdToLayerId('minimap')).toBe('minimap');
    expect(overlayIdToLayerId('inconnu')).toBeNull();
    expect(layerOpacity({ detailOpacity: 0.35 }, 'detail')).toBeCloseTo(0.35);
    expect(layerOpacity({ detailOpacity: 5 }, 'detail')).toBe(1);
    expect(layerOpacity({ detailOpacity: -2 }, 'detail')).toBe(0);
    expect(layerOpacity({}, 'detail')).toBe(1);
    expect(layerOpacity({}, 'cadastre')).toBe(0.7);
  });
});

function LAYER_KEYS(): string[] {
  return LAYERS.map((l) => l.opacityKey);
}
