import type { OverlayFrame } from '../plugin-api';
import type { BasinLabel, Place, ProbeInfo, RoadName, VectorPackMeta } from '../types';
import type { DetailLabel } from '../layers/detail-layer';
import { formatNumberFr } from '../core/math';

interface Rect { x0: number; y0: number; x1: number; y1: number }

function niceDistance(km: number): number {
  const exp = Math.floor(Math.log10(km));
  const base = 10 ** exp;
  const f = km / base;
  const nice = f >= 5 ? 5 : f >= 2 ? 2 : 1;
  return nice * base;
}

const FONT_STACK = '"Inter", "Segoe UI", "Helvetica Neue", Arial, sans-serif';

/** Overlay intégré : lieux, sommets, bassins, noms de rues, échelle, curseur. */
export class BuiltinOverlay {
  readonly id = 'builtin-labels';
  readonly title = 'Repères et libellés';
  readonly zIndex = 20;
  getVectorMeta: () => { meta: VectorPackMeta; zoom: number } | null = () => null;
  getBasinLabels: () => BasinLabel[] | null = () => null;
  getStreetLabels: () => RoadName[] = () => [];
  getDetailLabels: () => DetailLabel[] = () => [];
  /** Statistiques exposées pour les tests e2e et le débogage. */
  cityLabelsPlaced = 0;
  roadLabelsPlaced = 0;
  roadLabelsSample: string[] = [];
  probe: ProbeInfo | null = null;
  probeScreen: { x: number; y: number } | null = null;

  draw(ctx: CanvasRenderingContext2D, frame: OverlayFrame): void {
    const { width: w, height: h, state } = frame;
    const placed: Rect[] = [];
    // Zones occupées par l'interface : aucun libellé n'y est placé (il serait masqué ou tronqué).
    placed.push({ x0: 0, y0: 0, x1: w, y1: 68 }); // barre supérieure et présets
    if (w > 900) {
      placed.push({ x0: 0, y0: 0, x1: 358, y1: h }); // barre latérale
      placed.push({ x0: w - 76, y0: 0, x1: w, y1: 282 }); // contrôles de carte (zoom, 2D/3D, boussole)
      if (state.minimap !== false) placed.push({ x0: w - 272, y0: h - 282, x1: w, y1: h - 52 }); // mini-carte
    }
    placed.push({ x0: 0, y0: h - 52, x1: w, y1: h }); // HUD inférieur
    const reserve = (x: number, y: number, textWidth: number, size: number, align: 'left' | 'center' | 'right'): boolean => {
      const x0 = align === 'left' ? x - 2 : align === 'center' ? x - textWidth / 2 - 2 : x - textWidth - 2;
      const r: Rect = { x0, y0: y - size, x1: x0 + textWidth + 4, y1: y + size * 0.45 };
      for (const p of placed) if (!(r.x1 < p.x0 || r.x0 > p.x1 || r.y1 < p.y0 || r.y0 > p.y1)) return false;
      if (r.x0 < -20 || r.x1 > w + 20 || r.y1 < 0 || r.y0 > h) return false;
      placed.push(r);
      return true;
    };

    const vec = this.getVectorMeta();
    const z = vec?.zoom ?? 8;

    // --- Lieux
    if (state.places && vec) {
      const limit = z <= 6 ? 9 : z <= 7 ? 14 : z <= 8 ? 24 : z <= 9 ? 34 : z <= 10 ? 50 : 70;
      const allowed = (p: Place) => p.cls === 'city' || p.cls === 'town' || (z >= 10 && p.cls === 'village') || (z >= 11 && p.cls === 'hamlet');
      const candidates = vec.meta.places.filter(allowed).sort((a, b) => a.rank - b.rank || b.capital - a.capital);
      ctx.textBaseline = 'alphabetic';
      ctx.lineJoin = 'round';
      let placedPlaces = 0;
      this.cityLabelsPlaced = 0;
      for (const p of candidates) {
        if (placedPlaces >= limit) break;
        const pr = frame.project(p.lon, p.lat, 0);
        if (!pr.visible || pr.x < 30 || pr.x > w - 30 || pr.y < 80 || pr.y > h - 60) continue;
        const isCity = p.cls === 'city';
        const isTown = p.cls === 'town';
        const size = isCity ? 14 : isTown ? 12.5 : p.cls === 'village' ? 11.2 : 10.2;
        const weight = isCity ? 700 : isTown ? 600 : 500;
        ctx.font = `${weight} ${size}px ${FONT_STACK}`;
        const tw = ctx.measureText(p.name).width;
        const dotR = isCity ? 3.4 : isTown ? 2.6 : 2;
        const lx = pr.x + dotR + 4, ly = pr.y + size * 0.34;
        if (!reserve(lx, ly, tw, size, 'left')) continue;
        // Halo sombre pour la lisibilité sur neige, forêt ou eau.
        ctx.lineWidth = isCity ? 3.4 : 2.8;
        ctx.strokeStyle = 'rgba(8, 14, 20, 0.82)';
        ctx.strokeText(p.name, lx, ly);
        ctx.fillStyle = isCity ? '#ffffff' : '#eef4f8';
        ctx.fillText(p.name, lx, ly);
        ctx.beginPath();
        ctx.arc(pr.x, pr.y, dotR, 0, Math.PI * 2);
        ctx.fillStyle = isCity ? '#ffd27a' : '#f1f5f8';
        ctx.fill();
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = 'rgba(8, 14, 20, 0.85)';
        ctx.stroke();
        placedPlaces++;
      }
      this.cityLabelsPlaced = placedPlaces;
    }

    // --- Sommets
    if (state.peaks && vec) {
      const minEle = z <= 7 ? 900 : z <= 8 ? 720 : z <= 9 ? 520 : z <= 10 ? 350 : 0;
      const limit = z <= 7 ? 6 : z <= 8 ? 8 : z <= 9 ? 11 : z <= 10 ? 14 : 18;
      const peaks = vec.meta.peaks.filter((p) => p.ele >= minEle).sort((a, b) => b.ele - a.ele);
      ctx.textBaseline = 'middle';
      ctx.font = `600 10.6px ${FONT_STACK}`;
      ctx.lineJoin = 'round';
      let placedPeaks = 0;
      for (const p of peaks) {
        if (placedPeaks >= limit) break;
        const pr = frame.project(p.lon, p.lat, 0);
        if (!pr.visible || pr.x < 30 || pr.x > w - 30 || pr.y < 80 || pr.y > h - 60) continue;
        const label = `${p.name} · ${formatNumberFr(p.ele)} m`;
        const tw = ctx.measureText(label).width;
        const lx = pr.x + 9, ly = pr.y - 8;
        if (!reserve(lx, ly, tw, 11, 'left')) continue;
        ctx.beginPath();
        ctx.moveTo(pr.x, pr.y - 5.2);
        ctx.lineTo(pr.x + 5.2, pr.y + 3.2);
        ctx.lineTo(pr.x - 5.2, pr.y + 3.2);
        ctx.closePath();
        ctx.fillStyle = '#ffdca8';
        ctx.strokeStyle = 'rgba(8, 14, 20, 0.9)';
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.fill();
        ctx.lineWidth = 2.8;
        ctx.strokeStyle = 'rgba(8, 14, 20, 0.8)';
        ctx.strokeText(label, lx, ly);
        ctx.fillStyle = '#ffeccf';
        ctx.fillText(label, lx, ly);
        placedPeaks++;
      }
    }

    // --- Libellés des bassins versants
    if (state.basins && state.basinLabels) {
      const labels = this.getBasinLabels();
      if (labels && z >= 7) {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = `italic 700 10.5px ${FONT_STACK}`;
        (ctx as any).letterSpacing = '0.09em';
        ctx.lineJoin = 'round';
        for (const label of labels) {
          if (label.areaKm2 < 1500 && z < 10) continue;
          const [lon, lat] = [frame.domain.west + label.u * (frame.domain.east - frame.domain.west), frame.domain.south + label.v * (frame.domain.north - frame.domain.south)];
          const pr = frame.project(lon, lat, 0);
          if (!pr.visible || pr.x < 50 || pr.x > w - 50 || pr.y < 85 || pr.y > h - 65) continue;
          const text = label.name.toUpperCase();
          const tw = ctx.measureText(text).width;
          if (!reserve(pr.x, pr.y, tw, 11, 'center')) continue;
          ctx.lineWidth = 3.2;
          ctx.strokeStyle = 'rgba(8, 14, 20, 0.72)';
          ctx.strokeText(text, pr.x, pr.y);
          ctx.fillStyle = 'rgba(255, 248, 235, 0.95)';
          ctx.fillText(text, pr.x, pr.y);
        }
        (ctx as any).letterSpacing = '0px';
        ctx.textAlign = 'left';
      }
    }

    // --- Noms de routes, de rues et d'eau : placés APRÈS les villes, sommets et bassins.
    //     Les villes/villages ont toujours priorité : leur rectangle est déjà réservé, un nom de rue en conflit est omis.
    this.roadLabelsPlaced = 0;
    this.roadLabelsSample = [];
    if (state.roadNames && vec && z >= 10) {
      type Candidate = { name: string; lon: number; lat: number; cls: string; kind?: 'road' | 'water' };
      const dist = frame.pose.distance;
      const detailLabels = this.getDetailLabels();
      const useDetail = detailLabels.length > 0;
      const tierOf = (cls: string): number => (cls === 'secondary' ? 1 : cls === 'tertiary' ? 2 : 0);
      // z10 : grands axes seulement. z11 : secondaires puis tertiaires en se rapprochant.
      const maxTier = z <= 10 ? 0 : dist > 135 ? 0 : dist > 70 ? 1 : 2;
      const limit = useDetail ? 38 : z <= 10 ? 12 : maxTier === 0 ? 16 : maxTier === 1 ? 24 : 32;
      const candidates: Candidate[] = [];
      for (const r of vec.meta.roadLabels ?? []) if (tierOf(r.cls) <= maxTier) candidates.push(r);
      if (useDetail) {
        // Détail local (z12–z14) : rues mineures/résidentielles, tertiaires, secondaires + noms de rivières/lacs.
        for (const r of detailLabels) candidates.push({ name: r.name, lon: r.lon, lat: r.lat, cls: r.cls, kind: r.kind });
      } else if (z >= 11) {
        for (const r of this.getStreetLabels()) if (tierOf(r.cls) <= maxTier) candidates.push(r);
      }
      const isLocal = (cls: string) => cls === 'minor' || cls === 'residential' || cls === 'unclassified' || cls === 'living_street' || cls === 'service';
      const priority = (c: Candidate): number => {
        if (c.kind === 'water') return useDetail ? 4 : 9;
        if (!useDetail) return ({ tertiary: 0, secondary: 1, primary: 2, trunk: 3, motorway: 4 } as Record<string, number>)[c.cls] ?? 5;
        // En vue rapprochée, les rues locales passent avant les autoroutes (déjà bien visibles en orange).
        if (c.cls === 'tertiary') return 0;
        if (c.cls === 'secondary') return 1;
        if (isLocal(c.cls)) return 2;
        if (c.cls === 'primary') return 3;
        if (c.cls === 'trunk') return 5;
        if (c.cls === 'motorway') return 6;
        return 7;
      };
      candidates.sort((a, b) => priority(a) - priority(b));
      const cam = frame.camera.get();
      const reachKm = frame.pose.distance * 2.4 + 25;
      const leftBound = w > 900 ? 358 : 24, rightBound = w - 84, topBound = 78, bottomBound = h - 64;
      const nameCount = new Map<string, number>();
      let waterPlaced = 0;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      for (const r of candidates) {
        if (this.roadLabelsPlaced >= limit) break;
        const isWater = r.kind === 'water';
        if (isWater && waterPlaced >= 5) continue;
        const tier = isWater ? 2 : tierOf(r.cls);
        // Pré-filtre rapide autour de la cible : inutile de projeter tous les libellés.
        const dx = (r.lon - cam.lon) * frame.domain.kLon, dy = (r.lat - cam.lat) * frame.domain.kLat;
        if (Math.abs(dx) > reachKm || Math.abs(dy) > reachKm) continue;
        const seen = nameCount.get(r.name) ?? 0;
        if (seen >= 1) continue;
        const pr = frame.project(r.lon, r.lat, 0);
        if (!pr.visible || pr.x < leftBound || pr.x > rightBound || pr.y < topBound || pr.y > bottomBound) continue;
        const size = isWater ? 9.8 : tier === 0 ? 10.2 : tier === 2 ? 9.6 : 10;
        ctx.font = isWater ? `italic 600 ${size}px ${FONT_STACK}` : `${tier === 0 ? 650 : 600} ${size}px ${FONT_STACK}`;
        const tw = ctx.measureText(r.name).width;
        if (tw > 190) continue;
        if (!reserve(pr.x, pr.y, tw + 4, size + 1, 'center')) continue;
        ctx.lineWidth = 2.9;
        ctx.strokeStyle = 'rgba(8, 14, 20, 0.82)';
        ctx.strokeText(r.name, pr.x - tw / 2, pr.y);
        ctx.fillStyle = isWater ? '#c9ecff' : tier === 0 ? '#ffd7a3' : tier === 1 ? '#e3f0f9' : '#f4f8fb';
        ctx.fillText(r.name, pr.x - tw / 2, pr.y);
        nameCount.set(r.name, seen + 1);
        this.roadLabelsPlaced++;
        if (isWater) waterPlaced++;
        if (this.roadLabelsSample.length < 8) this.roadLabelsSample.push(r.name);
      }
      ctx.textAlign = 'left';
    }

    // --- Curseur d'altitude
    if (this.probe && this.probeScreen) {
      const { x, y } = this.probeScreen;
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.95)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(x, y, 6.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(8,14,20,0.8)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(x, y, 8.3, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = '#7fe3ff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x - 12, y); ctx.lineTo(x - 7.5, y);
      ctx.moveTo(x + 7.5, y); ctx.lineTo(x + 12, y);
      ctx.moveTo(x, y - 12); ctx.lineTo(x, y - 7.5);
      ctx.moveTo(x, y + 7.5); ctx.lineTo(x, y + 12);
      ctx.stroke();
      ctx.restore();
    }

    // --- Échelle graphique
    {
      const kmPerPx = (2 * frame.pose.distance * Math.tan(frame.pose.fovY / 2)) / h;
      const nice = niceDistance(kmPerPx * 120);
      const px = nice / kmPerPx;
      const x1 = w - 26, x0 = x1 - px, y = h - 66;
      ctx.save();
      ctx.lineCap = 'butt';
      ctx.strokeStyle = 'rgba(8,14,20,0.8)';
      ctx.lineWidth = 4;
      ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x0, y - 5); ctx.lineTo(x0, y + 5); ctx.moveTo(x1, y - 5); ctx.lineTo(x1, y + 5); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.95)';
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x0, y - 5); ctx.lineTo(x0, y + 5); ctx.moveTo(x1, y - 5); ctx.lineTo(x1, y + 5); ctx.stroke();
      const text = nice >= 1 ? `${formatNumberFr(nice)} km` : `${formatNumberFr(nice * 1000)} m`;
      ctx.font = `600 11px ${FONT_STACK}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(8,14,20,0.8)';
      ctx.strokeText(text, x1, y - 8);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(text, x1, y - 8);
      ctx.restore();
    }
  }
}
