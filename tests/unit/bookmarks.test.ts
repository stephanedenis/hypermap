import { describe, it, expect } from 'vitest';
import { parseImport, parseGoogleMapsUrl, exportKml, exportGeoJson, exportCsv } from '../../server/bookmarks.mjs';

describe('signets et import Google Takeout', () => {
  it('parse les formats Saved Places GeoJSON, KML et CSV', () => {
    const gj = JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [-73.57, 45.5] }, properties: { name: 'Montréal', address: 'Québec', note: 'centre' } }] });
    const g = parseImport(gj, 'Saved Places.json');
    expect(g.format).toBe('geojson');
    expect(g.places).toHaveLength(1);
    expect(g.places[0]).toMatchObject({ name: 'Montréal', lon: -73.57, lat: 45.5, note: 'centre', address: 'Québec' });

    const kml = '<?xml version="1.0"?><kml><Document><Folder><name>Restaurants</name><Placemark><name>Café &amp; Thé</name><description>Bon café</description><Point><coordinates>-73.6,45.51,0</coordinates></Point></Placemark></Folder></Document></kml>';
    const k = parseImport(kml, 'Saved Places.kml');
    expect(k.format).toBe('kml');
    expect(k.places[0]).toMatchObject({ name: 'Café & Thé', lon: -73.6, lat: 45.51, note: 'Bon café', list: 'Restaurants' });

    const csv = 'Title,Note,URL,Comment\n"Parc, centre","Un parc","https://www.google.com/maps/place//@45.49,-73.58,17z","Très beau, à voir"\n';
    const c = parseImport(csv, 'Saved Places.csv');
    expect(c.format).toBe('csv');
    expect(c.places).toHaveLength(1);
    expect(c.places[0]).toMatchObject({ name: 'Parc, centre', lon: -73.58, lat: 45.49, note: 'Un parc' });
    expect(c.places[0].note).toBe('Un parc');
  });

  it('extrait les coordonnées des URLs Google Maps et exporte en KML/GeoJSON/CSV', () => {
    expect(parseGoogleMapsUrl('https://www.google.com/maps/place//@45.49,-73.58,17z/data=!3m1!4b1')).toEqual({ lat: 45.49, lon: -73.58 });
    expect(parseGoogleMapsUrl('https://www.google.com/maps/search/?api=1&query=45.5,-73.6')).toEqual({ lat: 45.5, lon: -73.6 });
    expect(parseGoogleMapsUrl('https://example.com')).toBeNull();
    const store = {
      updatedAt: '2026-01-01T00:00:00Z',
      lists: ['Mes signets', 'Travail'],
      bookmarks: [
        { id: 'a', name: 'Bureau', note: 'Bien situé', list: 'Travail', lon: -73.57, lat: 45.5, address: 'Montréal', url: '', source: 'local', googlePlaceId: '', view: { dist: 4, yaw: 0, pitch: 40, exag: 3 } },
        { id: 'b', name: 'Parc', note: '', list: 'Mes signets', lon: -73.6, lat: 45.51, source: 'google-takeout' },
      ],
    };
    const kml = exportKml(store as any);
    expect(kml).toContain('<name>Travail</name>');
    expect(kml).toContain('<name>Bureau</name>');
    expect(kml).toContain('<coordinates>-73.57,45.5,0</coordinates>');
    expect(kml).toContain('google-takeout');
    expect((parseImport(kml, 'export.kml') as any).places).toHaveLength(2);
    const geo = JSON.parse(exportGeoJson(store as any));
    expect(geo.type).toBe('FeatureCollection');
    expect(geo.features).toHaveLength(2);
    expect(geo.features[0].properties.name).toBe('Bureau');
    expect(geo.features[0].geometry.coordinates).toEqual([-73.57, 45.5]);
    const csv = exportCsv(store as any);
    expect(csv.split('\n')[0]).toContain('Title,List,Latitude,Longitude');
    expect(csv).toContain('"Bureau","Travail","45.5","-73.57"');
  });

  it('rejette les fichiers vides et ignore les entrées sans coordonnées valides', () => {
    expect(() => parseImport('', 'x.json')).toThrow();
    const g = parseImport(JSON.stringify([{ name: 'Sans coord' }, { name: 'OK', lat: 45.5, lon: -73.5 }, { name: 'Hors bornes', lat: 120, lon: 0 }]), 'places.json');
    expect(g.places.map((p: any) => p.name)).toEqual(['OK']);
  });
});
