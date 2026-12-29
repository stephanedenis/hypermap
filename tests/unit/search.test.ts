import { describe, expect, it } from 'vitest';
import { normalizeSearchText, expandSearchTerms, scoreName } from '../../server/search-proxy.mjs';

describe('Recherche intelligente', () => {
  it('normalise accents, apostrophes et ponctuation', () => {
    expect(normalizeSearchText('  L’Anse-aux-Fraises  ')).toBe('l anse aux fraises');
    expect(normalizeSearchText('QUÉBEC')).toBe('quebec');
    expect(normalizeSearchText('Sainte-Anne-de-Beaupré')).toBe('sainte anne de beaupre');
  });

  it('développe les abréviations courantes', () => {
    expect(expandSearchTerms('st-jean').tokens).toEqual(['saint', 'jean']);
    expect(expandSearchTerms('boul St-Laurent').tokens).toEqual(['boulevard', 'saint', 'laurent']);
    expect(expandSearchTerms('mt tremblant').expanded).toBe('mont tremblant');
  });

  it('classe exact, préfixe, mots et tolère une petite faute de frappe', () => {
    const q = expandSearchTerms('mont tremblant');
    expect(scoreName('mont tremblant', q)).toBeGreaterThan(900);
    const prefix = expandSearchTerms('mont tr');
    expect(scoreName('mont tremblant', prefix)).toBeGreaterThan(scoreName('montagne noire', prefix));
    const typo = expandSearchTerms('mont tremblent');
    expect(scoreName('mont tremblant', typo)).toBeGreaterThan(0);
    expect(scoreName('saguenay', expandSearchTerms('mont tremblant'))).toBe(0);
  });
});
