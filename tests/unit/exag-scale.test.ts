import { describe, it, expect } from 'vitest';
import { DEFAULT_STATE } from '../../src/types';
import { EXAG_CENTER, EXAG_MAX, EXAG_MIN, EXAG_SLIDER_CENTER, EXAG_SLIDER_MAX, exagFromSlider, exagScalePercent, sliderFromExag } from '../../src/core/exag-scale';

describe('échelle non linéaire d’exagération du relief', () => {
  it('place 5× au centre exact et 1×/80× aux extrémités', () => {
    expect(DEFAULT_STATE.exaggeration).toBe(3);
    expect(exagFromSlider(EXAG_SLIDER_CENTER)).toBe(EXAG_CENTER);
    expect(exagFromSlider(0)).toBe(EXAG_MIN);
    expect(exagFromSlider(EXAG_SLIDER_MAX)).toBe(EXAG_MAX);
    // Deux moitiés géométriques : 1→5 à gauche, 5→80 à droite.
    expect(exagFromSlider(250)).toBeCloseTo(Math.sqrt(5), 1);
    expect(exagFromSlider(750)).toBeCloseTo(20, 1);
    expect(sliderFromExag(5)).toBe(500);
    expect(sliderFromExag(1)).toBe(0);
    expect(sliderFromExag(80)).toBe(1000);
    expect(exagScalePercent(5)).toBe(50);
  });

  it('est strictement croissante et fait un aller-retour fidèle pour les préréglages usuels', () => {
    let prev = -Infinity;
    for (let v = 0; v <= 1000; v += 10) {
      const e = exagFromSlider(v);
      expect(e).toBeGreaterThanOrEqual(prev);
      prev = e;
    }
    for (const e of [1, 2, 3, 5, 6, 8, 12, 20, 25, 45, 60, 80]) {
      const back = exagFromSlider(sliderFromExag(e));
      expect(Math.abs(back - e)).toBeLessThan(e < 10 ? 0.11 : 0.6);
    }
    // Valeurs hors bornes bornées proprement.
    expect(exagFromSlider(-50)).toBe(1);
    expect(exagFromSlider(5000)).toBe(80);
    expect(sliderFromExag(500)).toBe(1000);
    expect(sliderFromExag(0.1)).toBe(0);
  });
});
