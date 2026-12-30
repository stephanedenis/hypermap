import { describe, expect, it } from 'vitest';
import { OVERLAY_SOURCES, overlaySourcesPublic, parseBBox, imageSizeFor, buildUpstreamUrl, HD_IMAGERY_SOURCES, hdImageryPublic, buildHdImageryUrl, HD_TILE_SOURCES, buildHdTileUrl } from '../../server/overlay-proxy.mjs';

describe('Proxy des couches optionnelles Données Québec', () => {
  it('expose les trois sources (Cadastre, GRHQ, LiDAR) avec attribution', () => {
    const sources = overlaySourcesPublic();
    expect(sources.map((s) => s.id)).toEqual(['cadastre', 'grhq', 'lidar']);
    for (const s of sources) {
      expect(s.name.length).toBeGreaterThan(3);
      expect(s.attribution).toContain('Gouvernement du Québec');
      expect(s.maxDistanceKm).toBeGreaterThan(1);
      expect(s.defaultOpacity).toBeGreaterThan(0);
    }
    expect(sources[0].maxDistanceKm).toBeLessThan(sources[1].maxDistanceKm);
  });

  it('valide strictement les emprises', () => {
    expect(parseBBox('-73.7,45.45,-73.5,45.6')).toEqual({ west: -73.7, south: 45.45, east: -73.5, north: 45.6 });
    for (const bad of [null, '', '1,2,3', 'a,b,c,d', '10,45,-10,46', '-73.7,46,-73.5,45', '-200,45,-73,46', '-73.7,45,-73.5,45']) {
      expect(parseBBox(bad as any)).toBeNull();
    }
    expect(parseBBox('-71.65,48.42,-71.27,48.68')).not.toBeNull();
  });

  it('dimensionne l’image selon l’aspect en degrés EPSG:4326 (compatibilité ArcGIS adjustAspectRatio)', () => {
    const wide = imageSizeFor({ west: -73, south: 45, east: -72.8, north: 45.1 }, 2048);
    expect(wide.width).toBe(2048);
    expect(wide.height).toBe(1024);
    const tall = imageSizeFor({ west: -73, south: 45, east: -72.9, north: 45.4 }, 2048);
    expect(tall.height).toBe(2048);
    expect(tall.width).toBe(512);
    const large = imageSizeFor({ west: -74, south: 46, east: -68, north: 48.5 }, 2048);
    expect(large.width).toBe(2048);
    expect(large.height).toBe(853);
  });

  it('construit les URL amont WMS 1.1.1 et ArcGIS export', () => {
    const bbox = { west: -73.64, south: 45.46, east: -73.51, north: 45.55 };
    const cad = new URL(buildUpstreamUrl(OVERLAY_SOURCES.cadastre, bbox, 1600, 1600));
    expect(cad.origin + cad.pathname).toContain('/Cadastre_allege/MapServer/export');
    expect(cad.searchParams.get('bbox')).toBe('-73.640000,45.460000,-73.510000,45.550000');
    expect(cad.searchParams.get('bboxSR')).toBe('4326');
    expect(cad.searchParams.get('imageSR')).toBe('4326');
    expect(cad.searchParams.get('layers')).toBe('show:0');
    expect(cad.searchParams.get('f')).toBe('image');

    const gh = new URL(buildUpstreamUrl(OVERLAY_SOURCES.grhq, bbox, 1600, 1400));
    expect(gh.searchParams.get('request')).toBe('GetMap');
    expect(gh.searchParams.get('version')).toBe('1.1.1');
    expect(gh.searchParams.get('srs')).toBe('EPSG:4326');
    expect(gh.searchParams.get('layers')).toContain('20');
    expect(gh.searchParams.get('width')).toBe('1600');
    expect(gh.searchParams.get('transparent')).toBe('true');

    const lid = new URL(buildUpstreamUrl(OVERLAY_SOURCES.lidar, bbox, 1500, 1500));
    expect(lid.searchParams.get('layers')).toBe('hydrolidar_lits');
    expect(lid.searchParams.get('srs')).toBe('EPSG:4326');
  });

  it('construit les URL d’imagerie haute résolution (Esri export, WMS EOX)', () => {
    expect(hdImageryPublic().sources).toEqual(['google', 'esri', 's2cloudless-2025', 's2cloudless-2020', 'fusion', 'fusion-summer', 'fusion-autumn', 'fusion-winter', 'fusion-spring', 'hypermap', 'hypermap-autumn', 'hypermap-winter', 'hypermap-spring']);
    expect(hdImageryPublic().maxDistanceKm).toBeGreaterThan(50);
    expect(Object.keys(HD_IMAGERY_SOURCES)).toHaveLength(3);
    const bbox = { west: -73.62, south: 45.49, east: -73.54, north: 45.53 };
    const esri = new URL(buildHdImageryUrl('esri', bbox, 1600, 900)!);
    expect(esri.origin + esri.pathname).toContain('/World_Imagery/MapServer/export');
    expect(esri.searchParams.get('bboxSR')).toBe('4326');
    expect(esri.searchParams.get('imageSR')).toBe('4326');
    expect(esri.searchParams.get('size')).toBe('1600,900');
    expect(esri.searchParams.get('format')).toBe('jpg');
    const eox = new URL(buildHdImageryUrl('s2cloudless-2025', bbox, 1600, 900)!);
    expect(eox.origin + eox.pathname).toBe('https://tiles.maps.eox.at/wms');
    expect(eox.searchParams.get('request')).toBe('GetMap');
    expect(eox.searchParams.get('layers')).toBe('s2cloudless-2025');
    expect(eox.searchParams.get('srs')).toBe('EPSG:4326');
    expect(eox.searchParams.get('format')).toBe('image/jpeg');
    expect(buildHdImageryUrl('usgs', bbox, 1600, 900)).toBeNull();
    expect(buildHdImageryUrl('gibs', bbox, 1600, 900)).toBeNull();
  });

  it('construit les URL de tuiles natives Web Mercator (Esri z19, EOX z14)', () => {
    expect(HD_TILE_SOURCES.esri.maxZoom).toBe(19);
    expect(HD_TILE_SOURCES.google.maxZoom).toBe(20);
    expect(HD_TILE_SOURCES.hypermap.maxZoom).toBe(20);
    expect(HD_TILE_SOURCES['hypermap-autumn'].maxZoom).toBe(17);
    expect(buildHdTileUrl('google', 20, 309985, 375101)).toBe('https://mt1.google.com/vt/lyrs=s&x=309985&y=375101&z=20');
    expect(HD_TILE_SOURCES['s2cloudless-2025'].maxZoom).toBe(14);
    expect(hdImageryPublic().tileSources.esri.maxZoom).toBe(19);
    expect(hdImageryPublic().tileSources.google.maxZoom).toBe(20);
    expect(buildHdTileUrl('esri', 19, 154992, 187550)).toBe('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/19/187550/154992');
    expect(buildHdTileUrl('s2cloudless-2025', 14, 4843, 5860)).toBe('https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2025_3857/default/g/14/5860/4843.jpg');
    expect(buildHdTileUrl('esri', 20, 1, 1)).toBeNull();
    expect(buildHdTileUrl('esri', 3, 8, 1)).toBeNull();
    expect(buildHdTileUrl('usgs', 14, 1, 1)).toBeNull();
    expect(hdImageryPublic().tileSources.fusion.maxZoom).toBe(19);
    expect(buildHdTileUrl('fusion', 18, 1, 1)).toBeNull();
    expect(hdImageryPublic().tileSources['fusion-winter'].maxZoom).toBe(19);
    expect(buildHdTileUrl('fusion-autumn', 18, 1, 1)).toBeNull();
  });
});
