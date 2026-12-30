import { describe, it, expect } from 'vitest';
import { normalizeCode, pointInRing, pointInFeature, colorRamp } from '../../src/plugins/territory';

describe('territoire : géométries et codes', () => {
  it('normalise les codes géographiques et teste l’appartenance à un anneau/polygone', () => {
    expect(normalizeCode('46005', 5)).toBe('46005');
    expect(normalizeCode(46005, 5)).toBe('46005');
    expect(normalizeCode('46005', 5)).toBe('46005');
    expect(normalizeCode(' 46005 ', 5)).toBe('46005');
    expect(normalizeCode('999', 5)).toBe('00999');
    const ring = [-73.6, 45.5, -73.5, 45.5, -73.5, 45.6, -73.6, 45.6, -73.6, 45.5];
    expect(pointInRing(-73.55, 45.55, ring)).toBe(true);
    expect(pointInRing(-73.7, 45.55, ring)).toBe(false);
    const feat = { code: '66023', name: 'Montréal', rings: [ring], bbox: [-73.6, 45.5, -73.5, 45.6] as [number, number, number, number] };
    expect(pointInFeature(-73.55, 45.55, feat)).toBe(true);
    expect(pointInFeature(-73.7, 45.55, feat)).toBe(false);
  });

  it('fournit une rampe de couleurs bornée pour la choroplèthe', () => {
    expect(colorRamp(-1)).toEqual(colorRamp(0));
    expect(colorRamp(2)).toEqual(colorRamp(1));
    expect(colorRamp(0)).toHaveLength(3);
    expect(colorRamp(0.5)).toHaveLength(3);
  });
});
