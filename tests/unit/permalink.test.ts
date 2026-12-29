import { describe, expect, it } from 'vitest';
import { encodeViewSearch, parseStateParams } from '../../src/core/permalink';
import { DEFAULT_STATE } from '../../src/types';

describe('Permalien de vue', () => {
  const view = { lon: -73.5754, lat: 45.5071, distance: 4.4, yaw: 12.34, pitch: 62 };
  it('encode la caméra et seulement les réglages non par défaut', () => {
    const search = encodeViewSearch(view, { ...DEFAULT_STATE, cadastre: true, imagerySource: 's2cloudless-2025', grhqOpacity: 0.5 }, DEFAULT_STATE);
    const p = new URLSearchParams(search);
    expect(p.get('lon')).toBe('-73.5754');
    expect(p.get('lat')).toBe('45.5071');
    expect(p.get('dist')).toBe('4.4');
    expect(p.get('yaw')).toBe('12.3');
    expect(p.get('pitch')).toBe('62');
    expect(p.get('immediate')).toBe('1');
    expect(p.get('cadastre')).toBe('1');
    expect(p.get('imagerySource')).toBe('s2cloudless-2025');
    expect(p.get('grhqOpacity')).toBe('0.5');
    expect(p.has('basins')).toBe(false);
    expect(p.has('exaggeration')).toBe(false);
    expect(p.has('exag')).toBe(false);
    expect(p.has('autoRotate')).toBe(false);
  });

  it('encode l’exagération, les valeurs booléennes false et les paramètres conservés', () => {
    const search = encodeViewSearch(view, { ...DEFAULT_STATE, exaggeration: 12, hdImagery: false, basinOpacity: 0.5 }, DEFAULT_STATE, [{ name: 'scale', value: '0.8' }]);
    const p = new URLSearchParams(search);
    expect(p.get('exag')).toBe('12');
    expect(p.get('hdImagery')).toBe('0');
    expect(p.get('basinOpacity')).toBe('0.5');
    expect(p.get('scale')).toBe('0.8');
  });

  it('relit les réglages et les couches depuis l’URL, avec validation du type et de la source', () => {
    const params = new URLSearchParams('lon=-73.5&lat=45.5&dist=4&exag=12&cadastre=1&grhq=0&grhqOpacity=0.6&imagerySource=gibs&bad=1');
    const parsed = parseStateParams(params, DEFAULT_STATE, ['esri', 's2cloudless-2025', 'gibs']);
    expect(parsed).toEqual({ cadastre: true, grhq: false, grhqOpacity: 0.6, imagerySource: 'gibs' });
    const invalid = parseStateParams(new URLSearchParams('imagerySource=inconnue&cadastre=peut-etre&grhqOpacity=abc'), DEFAULT_STATE, ['esri']);
    expect(invalid).toEqual({});
    // Aller-retour
    const search = encodeViewSearch(view, { ...DEFAULT_STATE, cadastre: true, imagerySource: 'gibs' }, DEFAULT_STATE);
    const back = parseStateParams(new URLSearchParams(search), DEFAULT_STATE, ['esri', 'gibs']);
    expect(back).toEqual({ cadastre: true, imagerySource: 'gibs' });
  });
});
