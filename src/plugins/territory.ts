// Module « Territoire, santé & socio-économique » : hôpitaux (OSM), découpages administratifs (MERN),
// socio-économique municipal (MAMH), écoles et indice de défavorisation (MEQ/INSPQ).
// Overlay 2D : frontières administratives, choroplèthe, marqueurs hôpitaux/écoles et fiche au clic.
import type { HypermapPlugin, OverlayFrame } from '../plugin-api';

interface Hospital { id: string; name: string; lat: number; lon: number; emergency?: boolean | null; operator?: string; beds?: string; address?: string; city?: string; phone?: string; website?: string; healthcare?: string }
interface School { id: string; name: string; schoolBoard: string; level: string; lat: number; lon: number; imse?: number; rankImse?: number; sfr?: number; rankSfr?: number; students?: number; year?: string }
interface Feature { code: string; name: string; rings: number[][]; drawRings?: number[][]; region?: string; mrc?: string; regionCode?: string; mrcCode?: string; designation?: string; municipalityType?: string; bbox?: [number, number, number, number]; centroid?: [number, number] }
interface AdminData { layers: { regions: Feature[]; mrcs: Feature[]; municipalities: Feature[] }; counts: { regions: number; mrcs: number; municipalities: number } }
interface SocioEntry { code: string; name: string; designation?: string; mrc?: string; region?: string; population?: number | null; areaKm2?: number | null; densityPerKm2?: number | null; website?: string; financial?: Record<string, number | null> }
interface SocioData { indicators: Record<string, { label: string; unit: string; format: string }>; byCode: Record<string, SocioEntry> }
interface Selected { type: 'municipality' | 'hospital' | 'school'; feature?: Feature; hospital?: Hospital; school?: School; socio?: SocioEntry }

function fastProject(frame: OverlayFrame, lon: number, lat: number, liftMeters = 0) {
  return frame.projectFast ? frame.projectFast(lon, lat, liftMeters) : frame.project(lon, lat, liftMeters);
}

export function normalizeCode(code: unknown, len = 5): string {
  const d = String(code ?? '').replace(/\D/g, '');
  return d ? d.padStart(len, '0') : '';
}

export function pointInRing(lon: number, lat: number, ring: number[]): boolean {
  let inside = false;
  const n = Math.floor(ring.length / 2);
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2], yi = ring[i * 2 + 1], xj = ring[j * 2], yj = ring[j * 2 + 1];
    if (((yi > lat) !== (yj > lat)) && (lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}

export function pointInFeature(lon: number, lat: number, feat: Feature): boolean {
  if (feat.bbox && (lon < feat.bbox[0] || lon > feat.bbox[2] || lat < feat.bbox[1] || lat > feat.bbox[3])) return false;
  return feat.rings.some((ring) => pointInRing(lon, lat, ring));
}

export function colorRamp(t: number): [number, number, number] {
  const k = Math.max(0, Math.min(1, t));
  const stops: Array<[number, number, number]> = [[52, 120, 200], [80, 190, 160], [245, 205, 90], [240, 110, 75]];
  const f = k * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(f)), r = f - i;
  return [Math.round(stops[i][0] + (stops[i + 1][0] - stops[i][0]) * r), Math.round(stops[i][1] + (stops[i + 1][1] - stops[i][1]) * r), Math.round(stops[i][2] + (stops[i + 1][2] - stops[i][2]) * r)];
}

function prepareFeature(f: Feature): void {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity, sx = 0, sy = 0, cnt = 0;
  for (const ring of f.rings) {
    for (let i = 0; i < ring.length; i += 2) {
      const x = ring[i], y = ring[i + 1];
      if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y;
      sx += x; sy += y; cnt++;
    }
  }
  f.bbox = [w, s, e, n];
  f.centroid = cnt ? [sx / cnt, sy / cnt] : [0, 0];
  // Pour le rendu : conserver les anneaux principaux (îles côtières exclues au-delà de 8) pour tenir 60 FPS.
  f.drawRings = [...f.rings].map((ring) => {
    let rw = Infinity, rs = Infinity, re = -Infinity, rn = -Infinity;
    for (let i = 0; i < ring.length; i += 2) {
      const x = ring[i], y = ring[i + 1];
      if (x < rw) rw = x; if (x > re) re = x; if (y < rs) rs = y; if (y > rn) rn = y;
    }
    return { ring, area: Math.max(0, re - rw) * Math.max(0, rn - rs) };
  }).sort((a, b) => b.area - a.area).slice(0, 8).map((r) => r.ring);
}

function fmtValue(v: number | null | undefined, ind?: { format?: string; unit?: string }): string {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  if (ind?.format === 'cad' || ind?.unit === '$') return `${Math.round(n).toLocaleString('fr-CA')} $`;
  if (ind?.format === 'int') return Math.round(n).toLocaleString('fr-CA');
  if (Math.abs(n) >= 1e6) return `${(n / 1e6).toLocaleString('fr-CA', { maximumFractionDigits: 2 })} M${ind?.unit ? ` ${ind.unit}` : ''}`;
  return `${n.toLocaleString('fr-CA', { maximumFractionDigits: Math.abs(n) < 10 ? 2 : 1 })}${ind?.unit ? ` ${ind.unit}` : ''}`;
}

export function territoryPlugin(): HypermapPlugin {
  return {
    id: 'territory', name: 'Territoire, santé & socio-économique', version: '1.0.0',
    description: 'Hôpitaux, découpages administratifs, données socio-économiques municipales et écoles (indice de défavorisation).',
    activate(api) {
      let hospitals: Hospital[] = [];
      let schools: School[] = [];
      let admin: AdminData | null = null;
      let socio: SocioData | null = null;
      let loaded = false;
      let lastFrame: OverlayFrame | null = null;
      let selected: Selected | null = null;
      let valueRange: Record<string, [number, number]> = {};
      let mrcAgg: Record<string, Record<string, number>> = {};
      let regionAgg: Record<string, Record<string, number>> = {};
      const municipalityByCode = new Map<string, Feature>();
      const mrcByCode = new Map<string, Feature>();
      const pathCache = new WeakMap<Feature, Path2D>();
      const pathSig = new WeakMap<Feature, string>();
      let cacheCanvas: HTMLCanvasElement | null = null;
      let cacheSig = '';

      const computeStats = () => {
        valueRange = {}; mrcAgg = {}; regionAgg = {};
        if (!socio) return;
        const keys = Object.keys(socio.indicators);
        const vals: Record<string, number[]> = Object.fromEntries(keys.map((k) => [k, []]));
        const mrcRaw: Record<string, Record<string, number[]>> = {};
        const regRaw: Record<string, Record<string, number[]>> = {};
        for (const [code, e] of Object.entries(socio.byCode)) {
          const mrcCode = code.slice(0, 3), regCode = code.slice(0, 2);
          for (const k of keys) {
            let v: number | null | undefined;
            if (k === 'population') v = e.population;
            else if (k === 'densityPerKm2') v = e.densityPerKm2;
            else v = e.financial?.[k];
            if (v == null || !Number.isFinite(Number(v))) continue;
            vals[k].push(Number(v));
            (mrcRaw[mrcCode] ??= {})[k] = [...((mrcRaw[mrcCode]?.[k]) ?? []), Number(v)];
            (regRaw[regCode] ??= {})[k] = [...((regRaw[regCode]?.[k]) ?? []), Number(v)];
          }
        }
        for (const k of keys) {
          const arr = vals[k];
          valueRange[k] = arr.length ? [Math.min(...arr), Math.max(...arr)] : [0, 1];
          const agg = (raw: Record<string, Record<string, number[]>>) => {
            const out: Record<string, Record<string, number>> = {};
            for (const [id, rec] of Object.entries(raw)) {
              const a = rec[k] || [];
              if (!a.length) continue;
              (out[id] ??= {})[k] = k === 'population' ? a.reduce((x, y) => x + y, 0) : a.reduce((x, y) => x + y, 0) / a.length;
            }
            return out;
          };
          const m = agg(mrcRaw), r = agg(regRaw);
          for (const [id, rec] of Object.entries(m)) { mrcAgg[id] ??= {}; mrcAgg[id][k] = rec[k]; }
          for (const [id, rec] of Object.entries(r)) { regionAgg[id] ??= {}; regionAgg[id][k] = rec[k]; }
        }
      };

      const load = async () => {
        try {
          const [hRes, sRes, aRes, scRes] = await Promise.all([
            fetch('/data/territory/hospitals.json').catch(() => null),
            fetch('/data/territory/socio.json').catch(() => null),
            fetch('/data/territory/admin-boundaries.json').catch(() => null),
            fetch('/data/territory/schools.json').catch(() => null),
          ]);
          if (hRes?.ok) hospitals = (await hRes.json()).hospitals ?? [];
          if (sRes?.ok) socio = await sRes.json();
          if (aRes?.ok) {
            const a = await aRes.json() as AdminData;
            admin = a;
            for (const l of [a.layers.regions, a.layers.mrcs, a.layers.municipalities]) for (const f of l) prepareFeature(f);
            for (const f of a.layers.municipalities) municipalityByCode.set(normalizeCode(f.code, 5), f);
            for (const f of a.layers.mrcs) mrcByCode.set(normalizeCode(f.code, 3), f);
          }
          if (scRes?.ok) schools = (await scRes.json()).schools ?? [];
          computeStats();
          loaded = true;
        } catch { /* données territoriales absentes */ }
      };
      void load();

      api.controls.add({ id: 'hospitals', label: 'Hôpitaux', type: 'toggle', order: 1, hint: 'Hôpitaux OpenStreetMap (urgence, opérateur, lits, adresse, téléphone/site) — marqueurs et libellés progressifs', get: () => api.state.get('hospitals') !== false, set: (v) => api.state.set('hospitals', v) });
      api.controls.add({ id: 'schools', label: 'Écoles & indice de défavorisation', type: 'toggle', order: 2, hint: 'Écoles publiques primaires/secondaires (MEQ/INSPQ 2025-2026) colorées par rang IMSE (bleu = moins défavorisé, rouge = plus défavorisé)', get: () => Boolean(api.state.get('schools')), set: (v) => api.state.set('schools', v) });
      api.controls.add({ id: 'adminBoundaries', label: 'Découpages administratifs', type: 'toggle', order: 3, hint: 'Régions administratives, MRC et municipalités (MERN SDA 100k) ; cliquez une municipalité pour la fiche socio-économique', get: () => api.state.get('adminBoundaries') !== false, set: (v) => api.state.set('adminBoundaries', v) });
      api.controls.add({ id: 'socioChoropleth', label: 'Choroplèthe socio-économique', type: 'toggle', order: 4, hint: 'Colore les municipalités (ou MRC à vue régionale) selon l’indicateur choisi — MAMH 2025', get: () => Boolean(api.state.get('socioChoropleth')), set: (v) => api.state.set('socioChoropleth', v) });
      api.controls.add({
        id: 'socioIndicator', label: 'Indicateur socio-économique', type: 'select', order: 5,
        options: [
          { value: 'population', label: 'Population' },
          { value: 'densityPerKm2', label: 'Densité (hab./km²)' },
          { value: 'evalMoyenneResidence', label: 'Évaluation moyenne résidence' },
          { value: 'rfuParUnite', label: 'RFU par unité d’évaluation' },
          { value: 'indiceRfu', label: 'Indice de RFU' },
        ],
        get: () => String(api.state.get('socioIndicator') ?? 'population'),
        set: (v) => api.state.set('socioIndicator', String(v)),
      });
      api.controls.add({
        id: 'territoryNote', label: 'Sources & cadre légal', type: 'note', order: 6,
        text: 'Hôpitaux : © OpenStreetMap (ODbL). Découpages : © Gouvernement du Québec — MERN (SDA 100k). Socio-économique : © Gouvernement du Québec — MAMH (Répertoire des municipalités, Profil financier 2024-2025). Écoles/défavorisation : © Gouvernement du Québec — MEQ/INSPQ 2025-2026. Cliquez la carte pour la fiche d’une municipalité, d’un hôpital ou d’une école. Données locales, aucune requête externe.',
      });

      const visibleBounds = (frame: OverlayFrame): [number, number, number, number] => {
        const v = frame.visibleBBox;
        const d = frame.domain;
        return v ? [v[0] - 0.05 * (d.east - d.west), v[1] - 0.05 * (d.north - d.south), v[2] + 0.05 * (d.east - d.west), v[3] + 0.05 * (d.north - d.south)] : [d.west, d.south, d.east, d.north];
      };
      const featVisible = (f: Feature, bb: [number, number, number, number]) => !f.bbox || !(f.bbox[2] < bb[0] || f.bbox[0] > bb[2] || f.bbox[3] < bb[1] || f.bbox[1] > bb[3]);

      const drawPolygons = (frame: OverlayFrame, feats: Feature[], bb: [number, number, number, number], fillFor: ((f: Feature) => [number, number, number] | null) | null, stroke: string, width: number) => {
        const ctx = frame.ctx;
        const maxPts = 160;
        const camSig = `${frame.pose.targetX.toFixed(2)},${frame.pose.targetY.toFixed(2)},${frame.pose.distance.toFixed(2)},${frame.pose.yaw.toFixed(1)},${frame.pose.pitch.toFixed(1)},${frame.width},${frame.height}`;
        ctx.lineWidth = width;
        for (const f of feats) {
          if (!featVisible(f, bb)) continue;
          let path = pathCache.get(f);
          if (!path || pathSig.get(f) !== camSig) {
            path = new Path2D();
            let any = false;
            for (const ring of (f.drawRings ?? f.rings)) {
              const n = Math.floor(ring.length / 2);
              if (n < 3) continue;
              const step = Math.max(1, Math.floor(n / maxPts));
              let started = false;
              for (let i = 0; i < n; i += step) {
                const pr = fastProject(frame, ring[i * 2], ring[i * 2 + 1], 0);
                if (!Number.isFinite(pr.x) || !Number.isFinite(pr.y)) continue;
                if (!started) { path.moveTo(pr.x, pr.y); started = true; } else path.lineTo(pr.x, pr.y);
                any = true;
              }
              if (started) path.closePath();
            }
            if (!any) continue;
            pathCache.set(f, path); pathSig.set(f, camSig);
          }
          const fill = fillFor ? fillFor(f) : null;
          if (fill) { ctx.fillStyle = `rgba(${fill[0]}, ${fill[1]}, ${fill[2]}, 0.42)`; ctx.fill(path, 'evenodd'); }
          ctx.strokeStyle = stroke; ctx.stroke(path);
        }
      };

      const drawLabels = (frame: OverlayFrame, feats: Feature[], bb: [number, number, number, number], color: string, size: number, cap: number) => {
        const ctx = frame.ctx;
        const placed: Array<[number, number, number, number]> = [];
        let count = 0;
        for (const f of feats) {
          if (count >= cap || !featVisible(f, bb) || !f.centroid) continue;
          const pr = fastProject(frame, f.centroid[0], f.centroid[1], 0);
          if (!pr.visible || pr.x < 365 || pr.x > frame.width - 80 || pr.y < 75 || pr.y > frame.height - 60) continue;
          ctx.font = `650 ${size}px "Inter", "Segoe UI", Arial, sans-serif`;
          const tw = ctx.measureText(f.name).width;
          const r: [number, number, number, number] = [pr.x - tw / 2 - 4, pr.y - size, pr.x + tw / 2 + 4, pr.y + 3];
          if (placed.some((p) => !(r[2] < p[0] || r[0] > p[2] || r[3] < p[1] || r[1] > p[3]))) continue;
          placed.push(r);
          ctx.fillStyle = 'rgba(7, 14, 22, 0.62)';
          ctx.fillRect(r[0], r[1], r[2] - r[0], r[3] - r[1]);
          ctx.fillStyle = color; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
          ctx.fillText(f.name, pr.x, pr.y - 1);
          count++;
        }
      };

      api.overlays.register({
        id: 'territory-overlay', title: 'Territoire, santé & socio-économique', zIndex: 12,
        draw(ctx, frame) {
          lastFrame = frame;
          if (!loaded) return;
          const realCtx = ctx;
          const st = frame.state;
          const sig = `${frame.pose.targetX.toFixed(2)},${frame.pose.targetY.toFixed(2)},${frame.pose.distance.toFixed(2)},${frame.pose.yaw.toFixed(1)},${frame.pose.pitch.toFixed(1)},${frame.width},${frame.height},${realCtx.canvas.width},${realCtx.canvas.height},${st.hospitals},${st.adminBoundaries},${st.schools},${st.socioChoropleth},${st.socioIndicator}`;
          if (cacheCanvas && sig === cacheSig) { realCtx.drawImage(cacheCanvas, 0, 0, frame.width, frame.height); return; }
          const dpr = realCtx.canvas.width / Math.max(1, frame.width);
          if (!cacheCanvas) cacheCanvas = document.createElement('canvas');
          if (cacheCanvas.width !== realCtx.canvas.width || cacheCanvas.height !== realCtx.canvas.height) { cacheCanvas.width = realCtx.canvas.width; cacheCanvas.height = realCtx.canvas.height; }
          const off = cacheCanvas.getContext('2d')!;
          off.setTransform(1, 0, 0, 1, 0, 0); off.clearRect(0, 0, cacheCanvas.width, cacheCanvas.height); off.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx = off;
          const state = frame.state;
          const bb = visibleBounds(frame);
          const dist = frame.pose.distance;
          const indicator = String(state.socioIndicator ?? 'population');
          const choropleth = Boolean(state.socioChoropleth) && Boolean(socio);
          // 1) Découpages / choroplèthe (sous les libellés et marqueurs)
          if (state.adminBoundaries !== false || choropleth) {
            if (choropleth && socio) {
              const ind = socio.indicators[indicator] ?? { label: indicator, unit: '' };
              const range = valueRange[indicator] ?? [0, 1];
              const norm = (v: number | undefined | null) => (v == null || !Number.isFinite(Number(v)) || range[1] <= range[0]) ? 0.5 : (Number(v) - range[0]) / (range[1] - range[0]);
              if (dist > 55 && admin) {
                drawPolygons(frame, admin.layers.mrcs, bb, (f) => {
                  const code = normalizeCode(f.code, 3);
                  const val = mrcAgg[code]?.[indicator] ?? regionAgg[normalizeCode(code.slice(0, 2), 2)]?.[indicator];
                  return val == null ? null : colorRamp(norm(val));
                }, 'rgba(255,255,255,0.18)', 0.7);
              } else if (admin && socio) {
                const soc = socio;
                drawPolygons(frame, admin.layers.municipalities, bb, (f) => {
                  const e = soc.byCode[normalizeCode(f.code, 5)];
                  if (!e) return null;
                  const val = indicator === 'population' ? e.population : indicator === 'densityPerKm2' ? e.densityPerKm2 : e.financial?.[indicator];
                  return val == null ? null : colorRamp(norm(val));
                }, 'rgba(255,255,255,0.22)', 0.6);
              }
              // légende
              const lx = 372, ly = frame.height - 92;
              ctx.save();
              ctx.fillStyle = 'rgba(7, 14, 22, 0.78)';
              ctx.beginPath(); ctx.roundRect(lx - 8, ly - 22, 232, 46, 9); ctx.fill();
              ctx.fillStyle = '#dbe7ef'; ctx.font = '650 10px "Inter", Arial, sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
              ctx.fillText(`Socio-économique : ${ind.label}`, lx, ly - 7);
              for (let i = 0; i < 48; i++) {
                const c = colorRamp(i / 47);
                ctx.fillStyle = `rgb(${c[0]},${c[1]},${c[2]})`;
                ctx.fillRect(lx + i * 4.2, ly - 1, 4.4, 8);
              }
              ctx.fillStyle = '#9bb0c2'; ctx.font = '9px "Inter", Arial, sans-serif';
              ctx.fillText(`${fmtValue(range[0], ind)}`, lx, ly + 18);
              ctx.textAlign = 'right'; ctx.fillText(`${fmtValue(range[1], ind)}`, lx + 202, ly + 18);
              ctx.restore();
            } else if (state.adminBoundaries !== false && admin) {
              if (dist > 110) {
                drawPolygons(frame, admin.layers.regions, bb, null, 'rgba(125, 226, 255, 0.65)', 1.5);
              } else if (dist > 35) {
                drawPolygons(frame, admin.layers.mrcs, bb, null, 'rgba(255, 194, 122, 0.62)', 1.1);
                drawPolygons(frame, admin.layers.regions, bb, null, 'rgba(125, 226, 255, 0.45)', 1.5);
              } else {
                drawPolygons(frame, admin.layers.municipalities, bb, null, 'rgba(255, 255, 255, 0.42)', 0.8);
                drawPolygons(frame, admin.layers.mrcs, bb, null, 'rgba(255, 194, 122, 0.5)', 1.1);
              }
            }
            if (state.adminBoundaries !== false && admin && !choropleth) {
              if (dist > 150) drawLabels(frame, admin.layers.regions, bb, '#bfeaff', 10.5, 20);
              else if (dist > 45) drawLabels(frame, admin.layers.mrcs, bb, '#ffd9a8', 9.8, 30);
              else drawLabels(frame, admin.layers.municipalities, bb, '#e8f1f7', 9.5, 35);
            }
          }
          // 2) Écoles (défavorisation)
          if (state.schools && schools.length) {
            const maxLabels = 28;
            let labels = 0;
            const placed: Array<[number, number, number, number]> = [];
            for (const s of schools) {
              if (s.lon < bb[0] || s.lon > bb[2] || s.lat < bb[1] || s.lat > bb[3]) continue;
              const pr = fastProject(frame, s.lon, s.lat, 0);
              if (!pr.visible || pr.x < 360 || pr.x > frame.width - 70 || pr.y < 70 || pr.y > frame.height - 50) continue;
              const rank = s.rankImse ?? 5;
              const c = colorRamp((Math.max(1, Math.min(10, rank)) - 1) / 9);
              ctx.beginPath(); ctx.arc(pr.x, pr.y, dist < 25 ? 4.2 : 3, 0, Math.PI * 2);
              ctx.fillStyle = `rgba(${c[0]},${c[1]},${c[2]},0.92)`; ctx.fill();
              ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(10,16,22,0.85)'; ctx.stroke();
              if (dist < 22 && labels < maxLabels) {
                ctx.font = '600 9.5px "Inter", Arial, sans-serif';
                const tw = ctx.measureText(s.name).width;
                const r: [number, number, number, number] = [pr.x - tw / 2 - 3, pr.y + 5, pr.x + tw / 2 + 3, pr.y + 18];
                if (!placed.some((p) => !(r[2] < p[0] || r[0] > p[2] || r[3] < p[1] || r[1] > p[3]))) {
                  placed.push(r);
                  ctx.fillStyle = 'rgba(7,14,22,0.68)'; ctx.fillRect(r[0], r[1], r[2] - r[0], r[3] - r[1]);
                  ctx.fillStyle = '#eef5fa'; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.fillText(s.name, pr.x, pr.y + 15);
                  labels++;
                }
              }
            }
          }
          // 3) Hôpitaux
          if (state.hospitals !== false && hospitals.length) {
            const labelsCap = dist < 80 ? 34 : 0;
            let labels = 0;
            const placed: Array<[number, number, number, number]> = [];
            for (const h of hospitals) {
              if (h.lon < bb[0] || h.lon > bb[2] || h.lat < bb[1] || h.lat > bb[3]) continue;
              const pr = fastProject(frame, h.lon, h.lat, 0);
              if (!pr.visible || pr.x < 360 || pr.x > frame.width - 70 || pr.y < 70 || pr.y > frame.height - 50) continue;
              const r = dist < 35 ? 8 : 6.2;
              ctx.beginPath(); ctx.arc(pr.x, pr.y, r, 0, Math.PI * 2);
              ctx.fillStyle = h.emergency === true ? 'rgba(220, 55, 65, 0.95)' : 'rgba(190, 70, 80, 0.88)'; ctx.fill();
              ctx.lineWidth = 1.3; ctx.strokeStyle = 'rgba(255,255,255,0.92)'; ctx.stroke();
              ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.8;
              ctx.beginPath(); ctx.moveTo(pr.x - r * 0.45, pr.y); ctx.lineTo(pr.x + r * 0.45, pr.y); ctx.moveTo(pr.x, pr.y - r * 0.45); ctx.lineTo(pr.x, pr.y + r * 0.45); ctx.stroke();
              if (labels < labelsCap) {
                ctx.font = '600 9.6px "Inter", Arial, sans-serif';
                const tw = ctx.measureText(h.name).width;
                const rr: [number, number, number, number] = [pr.x - tw / 2 - 3, pr.y - 21, pr.x + tw / 2 + 3, pr.y - 8];
                if (!placed.some((p) => !(rr[2] < p[0] || rr[0] > p[2] || rr[3] < p[1] || rr[1] > p[3]))) {
                  placed.push(rr);
                  ctx.fillStyle = 'rgba(7,14,22,0.72)'; ctx.fillRect(rr[0], rr[1], rr[2] - rr[0], rr[3] - rr[1]);
                  ctx.fillStyle = '#ffd9d9'; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.fillText(h.name, pr.x, pr.y - 10);
                  labels++;
                }
              }
            }
          }
          cacheSig = sig;
          realCtx.drawImage(cacheCanvas, 0, 0, frame.width, frame.height);
        },
      });

      // Fiche informative dessinée au-dessus des libellés (overlay séparé, non listé comme calque).
      api.overlays.register({
        id: 'territory-card', title: 'Fiche territoire', zIndex: 40,
        draw(ctx, frame) {
          if (!selected) return;
          const lines: Array<[string, string]> = [];
          const state = frame.state;
          let title = '';
          if (selected.type === 'municipality') {
            const f = selected.feature!; const e = selected.socio;
            title = f.name;
            lines.push(['Type', f.designation || f.municipalityType || 'Municipalité']);
            if (f.mrc) lines.push(['MRC', String(f.mrc)]);
            if (f.region) lines.push(['Région', String(f.region)]);
            if (e) {
              const ind = socio?.indicators ?? {};
              lines.push(['Population', fmtValue(e.population, ind.population)]);
              lines.push(['Superficie', e.areaKm2 != null ? `${fmtValue(e.areaKm2, { unit: 'km²' })}` : '—']);
              lines.push(['Densité', fmtValue(e.densityPerKm2, ind.densityPerKm2)]);
              const fin = e.financial ?? {};
              lines.push(['Éval. moy. résidence', fmtValue(fin.evalMoyenneResidence, ind.evalMoyenneResidence)]);
              lines.push(['RFU / unité', fmtValue(fin.rfuParUnite, ind.rfuParUnite)]);
              lines.push(['Indice RFU', fmtValue(fin.indiceRfu, ind.indiceRfu)]);
              lines.push(['Part résidentielle', fin.partResidentielle != null ? `${Number(fin.partResidentielle).toLocaleString('fr-CA', { maximumFractionDigits: 1 })} %` : '—']);
              if (e.website) lines.push(['Site', e.website]);
            } else lines.push(['Socio-éco', 'Aucune donnée MAMH appariée']);
            lines.push(['Source', 'MERN SDA 100k · MAMH 2025']);
          } else if (selected.type === 'hospital') {
            const h = selected.hospital!; title = h.name;
            lines.push(['Urgence', h.emergency === true ? 'Oui' : h.emergency === false ? 'Non' : 'Non renseigné']);
            if (h.operator) lines.push(['Opérateur', h.operator]);
            if (h.beds) lines.push(['Lits', String(h.beds)]);
            if (h.address) lines.push(['Adresse', h.address]);
            if (h.phone) lines.push(['Téléphone', h.phone]);
            if (h.website) lines.push(['Site', h.website]);
            lines.push(['Source', 'OpenStreetMap (ODbL)']);
          } else if (selected.type === 'school') {
            const s = selected.school!; title = s.name;
            lines.push(['Niveau', s.level || '—']);
            if (s.schoolBoard) lines.push(['Centre de services', s.schoolBoard]);
            lines.push(['IMSE', s.imse != null ? `${Number(s.imse).toLocaleString('fr-CA', { maximumFractionDigits: 2 })} (rang ${s.rankImse ?? '—'}/10)` : '—']);
            lines.push(['Seuil faible revenu', s.sfr != null ? `${Number(s.sfr).toLocaleString('fr-CA', { maximumFractionDigits: 2 })} (rang ${s.rankSfr ?? '—'}/10)` : '—']);
            if (s.students != null) lines.push(['Élèves', String(Math.round(s.students))]);
            if (s.year) lines.push(['Année', s.year]);
            lines.push(['Source', 'MEQ/INSPQ 2025-2026']);
          }
          if (!title) return;
          const w = 336, lineH = 15.5;
          const h = 44 + lines.length * lineH + 18;
          const x = Math.max(366, Math.min(frame.width - w - 24, 372));
          const y = 78;
          ctx.save();
          ctx.fillStyle = 'rgba(8, 16, 24, 0.92)';
          ctx.strokeStyle = 'rgba(125, 226, 255, 0.35)'; ctx.lineWidth = 1;
          ctx.beginPath(); ctx.roundRect(x, y, w, h, 12); ctx.fill(); ctx.stroke();
          ctx.fillStyle = '#f1f7fc'; ctx.font = '700 13px "Inter", Arial, sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
          ctx.fillText(title.length > 40 ? `${title.slice(0, 39)}…` : title, x + 14, y + 23);
          ctx.strokeStyle = 'rgba(255,255,255,0.08)'; ctx.beginPath(); ctx.moveTo(x + 12, y + 31); ctx.lineTo(x + w - 12, y + 31); ctx.stroke();
          let ly = y + 47;
          for (const [k, v] of lines) {
            ctx.font = '600 10.4px "Inter", Arial, sans-serif'; ctx.fillStyle = '#8fa8bc'; ctx.fillText(k, x + 14, ly);
            ctx.font = '500 10.6px "Inter", Arial, sans-serif'; ctx.fillStyle = '#e8f1f7';
            const maxW = w - 134; let text = v; if (ctx.measureText(text).width > maxW) while (text.length > 4 && ctx.measureText(`${text}…`).width > maxW) text = text.slice(0, -1);
            ctx.fillText(text.length < v.length ? `${text}…` : text, x + 124, ly);
            ly += lineH;
          }
          ctx.fillStyle = '#7f97aa'; ctx.font = '500 9px "Inter", Arial, sans-serif';
          ctx.fillText('Cliquez ailleurs sur la carte pour fermer', x + 14, y + h - 10);
          ctx.restore();
        },
      });

      const onMapClick = (ev: Event) => {
        const frame = lastFrame;
        const detail = (ev as CustomEvent<{ lon: number; lat: number; x: number; y: number }>).detail;
        if (!frame || !detail || !loaded) return;
        const { lon, lat } = detail;
        let hitHospital: Hospital | null = null, hitSchool: School | null = null;
        let bestD = 15;
        for (const h of hospitals) {
          const pr = fastProject(frame, h.lon, h.lat, 0);
          if (!pr.visible) continue;
          const d = Math.hypot(pr.x - detail.x, pr.y - detail.y);
          if (d < bestD) { bestD = d; hitHospital = h; }
        }
        for (const s of schools) {
          const pr = fastProject(frame, s.lon, s.lat, 0);
          if (!pr.visible) continue;
          const d = Math.hypot(pr.x - detail.x, pr.y - detail.y);
          if (d < bestD) { bestD = d; hitSchool = s; hitHospital = null; }
        }
        if (hitHospital) { selected = { type: 'hospital', hospital: hitHospital }; return; }
        if (hitSchool) { selected = { type: 'school', school: hitSchool }; return; }
        if (admin) {
          let found: Feature | null = null;
          for (const f of admin.layers.municipalities) {
            if (pointInFeature(lon, lat, f)) { found = f; break; }
          }
          if (found) {
            const e = socio?.byCode[normalizeCode(found.code, 5)];
            selected = { type: 'municipality', feature: found, socio: e };
            return;
          }
        }
        selected = null;
      };
      if (typeof window !== 'undefined') window.addEventListener('hypermap:map-click', onMapClick);
      return () => { if (typeof window !== 'undefined') window.removeEventListener('hypermap:map-click', onMapClick); };
    },
  };
}
