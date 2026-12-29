import { describe, expect, it } from 'vitest';
import { buildRealtySearchRequest, buildRealtyDetailsRequest, normalizeRealtyListing, normalizeRealtySearch } from '../../server/realty-proxy.mjs';

describe('RealtyAPI — requêtes et normalisation', () => {
  it('construit les requêtes Centris.ca et Realtor.ca sans exposer de clé', () => {
    const c = buildRealtySearchRequest({ lat: 45.5017, lon: -73.5673, radiusKm: 3.5, searchType: 'For_Rent', propertyType: 'Plex', bedrooms: '2+', priceRange: 'max:500000' }, 'centris');
    expect(c.url.startsWith('https://centris.realtyapi.io/search/bycoordinates?')).toBe(true);
    expect(c.query).toMatchObject({ latitude: '45.501700', longitude: '-73.567300', radius: '3.5', searchType: 'For_Rent', propertyType: 'Plex', bedrooms: '2+', priceRange: 'max:500000' });
    expect(c.url).not.toContain('realtyapi-key');
    const r = buildRealtySearchRequest({ lat: 45.5, lon: -73.57, radiusKm: 16.09344, propertyType: 'House', bedrooms: '3+', searchType: 'Sold' }, 'realtorca');
    expect(r.url.startsWith('https://realtorca.realtyapi.io/search/bycoordinates?')).toBe(true);
    expect(r.query).toMatchObject({ radius: '10', propertyType: 'Residential', beds: '3+', searchType: 'Sold' });
    const d = buildRealtyDetailsRequest('centris', '13441060');
    expect(d.url).toBe('https://centris.realtyapi.io/details/byid?id=13441060');
    expect(() => buildRealtyDetailsRequest('centris', '../secret')).toThrow();
  });

  it('normalise les formats d’annonces variables (plate ou imbriqué/GeoJSON)', () => {
    const flat = normalizeRealtyListing({ id: '13441060', address: '123 Rue Saint-Paul', city: 'Montréal', price: '749 000 $', latitude: 45.51, longitude: -73.55, propertyType: 'Condo', bedrooms: 2, bathrooms: 1, livingArea: 920, url: 'https://www.centris.ca/fr/propriete/13441060', photos: ['https://img.example/1.jpg'] }, 'centris');
    expect(flat).toMatchObject({ id: '13441060', provider: 'centris', address: '123 Rue Saint-Paul', city: 'Montréal', price: 749000, lat: 45.51, lon: -73.55, bedrooms: 2, livingArea: 920, photo: 'https://img.example/1.jpg' });
    const nested = normalizeRealtyListing({ mlsNumber: 'C12635200', address: { streetAddress: '10 Rue King', city: 'Sherbrooke', postalCode: 'J1H 1A1' }, listPrice: 525000, location: { latitude: 45.4, longitude: -71.9 }, propertyType: 'Residential', bedroomsTotal: 3, bathroomsTotal: 2, url: 'https://www.realtor.ca/real-estate/123', media: [{ url: 'https://img/2.jpg' }] }, 'realtorca');
    expect(nested).toMatchObject({ id: 'C12635200', provider: 'realtorca', address: '10 Rue King', city: 'Sherbrooke', postalCode: 'J1H 1A1', price: 525000, lat: 45.4, lon: -71.9, photo: 'https://img/2.jpg' });
  });

  it('filtre les annonces sans coordonnées et lit total/nextPage', () => {
    const res = normalizeRealtySearch({ total: 4, nextPage: true, searchResults: [
      { id: 'a', price: 400000, latitude: 45.5, longitude: -73.5 },
      { id: 'b', price: 500000 }, // sans coordonnées : comptée mais non affichable
      { id: 'c', price: 600000, coordinates: { latitude: 45.6, longitude: -73.6 } },
    ] }, 'centris');
    expect(res.total).toBe(4);
    expect(res.nextPage).toBe(true);
    expect(res.withoutCoords).toBe(1);
    expect(res.listings.map((l) => l.id)).toEqual(['a', 'c']);
  });
});
