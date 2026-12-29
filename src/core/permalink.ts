// Permalien de vue : encode la caméra et les réglages non par défaut dans l'URL (?lon=…&lat=…&dist=…),
// et relit ces paramètres au démarrage pour rouvrir directement la même vue avec les mêmes couches.
import type { AppState } from '../types';
import { parseLayerOrder } from './layers';

export interface CameraView {
  lon: number; lat: number; distance: number; yaw: number; pitch: number;
}
export interface PreservedParam { name: string; value: string }

// Clés d'état non incluses dans la boucle générique (exagération = paramètre `exag`, rotation auto non partagée).
const STATE_URL_EXCLUDE = new Set(['exaggeration', 'autoRotate']);
const PARSE_EXCLUDE = new Set(['exaggeration', 'autoRotate']);

function roundTo(value: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(value * f) / f;
}

/** Construit la query string (avec « ? ») représentant la vue et les réglages non par défaut. */
export function encodeViewSearch(view: CameraView, state: Readonly<Record<string, unknown>>, defaults: Readonly<Record<string, unknown>>, preserved: PreservedParam[] = []): string {
  const p = new URLSearchParams();
  p.set('lon', String(roundTo(view.lon, 5)));
  p.set('lat', String(roundTo(view.lat, 5)));
  p.set('dist', String(roundTo(view.distance, 2)));
  p.set('yaw', String(roundTo(view.yaw, 1)));
  p.set('pitch', String(roundTo(view.pitch, 1)));
  p.set('immediate', '1');
  const exag = Number(state.exaggeration);
  const defExag = Number(defaults.exaggeration);
  if (Number.isFinite(exag) && Math.abs(roundTo(exag, 3) - defExag) > 1e-9) p.set('exag', String(roundTo(exag, 2)));
  for (const key of Object.keys(defaults)) {
    if (STATE_URL_EXCLUDE.has(key)) continue;
    const val = state[key], def = defaults[key];
    if (val === undefined || val === def) continue;
    if (typeof val === 'boolean') {
      if (val !== def) p.set(key, val ? '1' : '0');
    } else if (typeof val === 'number') {
      if (!Number.isFinite(val)) continue;
      const rounded = roundTo(val, 4), roundedDef = roundTo(Number(def), 4);
      if (Math.abs(rounded - roundedDef) > 1e-9) p.set(key, String(rounded));
    } else if (typeof val === 'string') {
      if (val !== def && val !== '') p.set(key, val);
    }
  }
  for (const extra of preserved) if (!p.has(extra.name)) p.set(extra.name, extra.value);
  return `?${p.toString()}`;
}

/** Extrait les réglages (hors caméra) présents dans l'URL, validés selon leur type par défaut. */
export function parseStateParams(params: URLSearchParams, defaults: Readonly<Record<string, any>>, imagerySources?: string[]): Partial<AppState> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(defaults)) {
    if (PARSE_EXCLUDE.has(key) || !params.has(key)) continue;
    const raw = params.get(key) ?? '';
    const def = defaults[key];
    if (typeof def === 'boolean') {
      const v = raw.toLowerCase();
      if (v === '1' || v === 'true' || v === 'oui' || v === 'on') out[key] = true;
      else if (v === '0' || v === 'false' || v === 'non' || v === 'off') out[key] = false;
    } else if (typeof def === 'number') {
      const n = Number(raw);
      if (Number.isFinite(n)) out[key] = n;
    } else if (typeof def === 'string') {
      if (key === 'imagerySource' && imagerySources && imagerySources.length && !imagerySources.includes(raw)) continue;
      if (key === 'layerOrder') { out[key] = parseLayerOrder(raw).join(','); continue; }
      if (raw !== '') out[key] = raw;
    }
  }
  return out as Partial<AppState>;
}
