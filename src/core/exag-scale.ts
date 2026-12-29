// Échelle non linéaire du curseur d'exagération du relief.
// Le centre exact du curseur (valeur 500 sur 0–1000) correspond à 5× ; les deux moitiés sont
// géométriques : 1× → 5× à gauche, 5× → 80× à droite. Les valeurs sont arrondies à 0,1× pour
// un affichage stable (formatExag) sans perdre les valeurs entières usuelles (6, 12, 25, 45…).
export const EXAG_MIN = 1;
export const EXAG_CENTER = 5;
export const EXAG_MAX = 80;
export const EXAG_SLIDER_MAX = 1000;
export const EXAG_SLIDER_CENTER = 500;

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

/** Convertit la position du curseur (0–1000) en exagération (1×–80×, 5× au centre). */
export function exagFromSlider(value: number): number {
  const t = clamp01(Number(value) / EXAG_SLIDER_MAX);
  const linearExag = t <= 0.5
    ? EXAG_MIN * Math.pow(EXAG_CENTER / EXAG_MIN, t / 0.5)
    : EXAG_CENTER * Math.pow(EXAG_MAX / EXAG_CENTER, (t - 0.5) / 0.5);
  return Math.round(linearExag * 10) / 10;
}

/** Convertit une exagération (1×–80×) en position du curseur (0–1000). */
export function sliderFromExag(exag: number): number {
  const e = Math.max(EXAG_MIN, Math.min(EXAG_MAX, Number(exag) || EXAG_MIN));
  const t = e <= EXAG_CENTER
    ? 0.5 * Math.log(e / EXAG_MIN) / Math.log(EXAG_CENTER / EXAG_MIN)
    : 0.5 + 0.5 * Math.log(e / EXAG_CENTER) / Math.log(EXAG_MAX / EXAG_CENTER);
  return Math.round(clamp01(t) * EXAG_SLIDER_MAX);
}

/** Position en pourcentage (0–100) d'une valeur sur l'échelle, pour les repères visuels. */
export function exagScalePercent(exag: number): number {
  return (sliderFromExag(exag) / EXAG_SLIDER_MAX) * 100;
}
