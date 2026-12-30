import type { OverlayFrame } from '../plugin-api';
import type { BasinLabel, Peak, Place, ProbeInfo, RoadName, VectorPackMeta, WaterLabel } from '../types';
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
  getToponymPlaces: () => Place[] | null = () => null;
  getToponymPeaks: () => Peak[] | null = () => null;
  getWaterLabels: () => WaterLabel[] | null = () => null;
  /** Statistiques exposées pour les tests e2e et le débogage. */
  cityLabelsPlaced = 0;
  peakLabelsPlaced = 0;
  private waterSplitCache: { src: WaterLabel[]; lakes: WaterLabel[]; rivers: WaterLabel[] } | null = null;
  waterLabelsPlaced = 0;
  waterAltitudesPlaced = 0;
  roadLabelsPlaced = 0;
  roadLabelsSample: string[] = [];
  probe: ProbeInfo | null = null;
  probeScreen: { x: number; y: number } | null = null;
  searchPin: { lon: number; lat: number; name: string; kind?: string; detail?: string } | null = null;
  /** Signets affichés sur la carte (pastilles étoile + nom). */
  bookmarks: Array<{ id: string; name: string; lon: number; lat: number; list?: string }> = [];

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
    const reserve = (x: number, y: number, textWidth: number, size: number, align: 'left' | 'center' | 'right', extraBottom = 0): boolean => {
      const x0 = align === 'left' ? x - 2 : align === 'center' ? x - textWidth / 2 - 2 : x - textWidth - 2;
      const r: Rect = { x0, y0: y - size, x1: x0 + textWidth + 4, y1: y + size * 0.45 + extraBottom };
      for (const p of placed) if (!(r.x1 < p.x0 || r.x0 > p.x1 || r.y1 < p.y0 || r.y0 > p.y1)) return false;
      if (r.x0 < -20 || r.x1 > w + 20 || r.y1 < 0 || r.y0 > h) return false;
      placed.push(r);
      return true;
    };

    const vec = this.getVectorMeta();
    const z = vec?.zoom ?? 8;

    // --- Lieux : tous les noms de villes, villages, hameaux et lieux-dits (liste toponymique complète).
    //     Les villes et villages sont placés en premier et gardent la priorité sur les rues et l'eau.
    const viewBox: [number, number, number, number] = frame.visibleBBox
      ? [frame.visibleBBox[0] - 0.02 * (frame.domain.east - frame.domain.west), frame.visibleBBox[1] - 0.02 * (frame.domain.north - frame.domain.south), frame.visibleBBox[2] + 0.02 * (frame.domain.east - frame.domain.west), frame.visibleBBox[3] + 0.02 * (frame.domain.north - frame.domain.south)]
      : [frame.domain.west, frame.domain.south, frame.domain.east, frame.domain.north];
    const inView = (lon: number, lat: number) => lon >= viewBox[0] && lon <= viewBox[2] && lat >= viewBox[1] && lat <= viewBox[3];
    if (state.places && vec) {
      const topoPlaces = this.getToponymPlaces();
      const source = topoPlaces && topoPlaces.length ? topoPlaces : vec.meta.places;
      const ordered = topoPlaces && topoPlaces.length ? source : [...source].sort((a, b) => a.rank - b.rank || b.capital - a.capital || a.name.localeCompare(b.name, 'fr'));
      const allowed = (p: Place): boolean => {
        if (p.cls === 'city' || p.cls === 'town') return true;
        if (p.cls === 'village') return z >= 9;
        if (p.cls === 'hamlet') return z >= 10;
        if (p.cls === 'locality' || p.cls === 'isolated_dwelling') return z >= 11;
        return false;
      };
      ctx.textBaseline = 'alphabetic';
      ctx.lineJoin = 'round';
      let placedPlaces = 0, rejected = 0, attempts = 0;
      const maxPlaced = 220;
      this.cityLabelsPlaced = 0;
      for (const p of ordered) {
        if (placedPlaces >= maxPlaced || rejected > 450 || attempts >= 650) break;
        if (!allowed(p) || !inView(p.lon, p.lat)) continue;
        attempts++;
        const pr = frame.project(p.lon, p.lat, 0);
        if (!pr.visible || pr.occluded || pr.x < 30 || pr.x > w - 30 || pr.y < 80 || pr.y > h - 60) { rejected++; continue; }
        const cls = p.cls;
        const isCity = cls === 'city', isTown = cls === 'town', isVillage = cls === 'village', isHamlet = cls === 'hamlet';
        const size = isCity ? 14 : isTown ? 12.5 : isVillage ? 11.2 : isHamlet ? 10.2 : cls === 'locality' ? 9.6 : 9.2;
        const weight = isCity ? 700 : isTown ? 600 : isVillage ? 550 : isHamlet ? 500 : 450;
        ctx.font = `${weight} ${size}px ${FONT_STACK}`;
        const tw = ctx.measureText(p.name).width;
        if (tw > 200) { rejected++; continue; }
        const dotR = isCity ? 3.4 : isTown ? 2.6 : isVillage ? 2 : isHamlet ? 1.6 : 1.1;
        const lx = pr.x + dotR + 4, ly = pr.y + size * 0.34;
        if (!reserve(lx, ly, tw, size, 'left')) { rejected++; continue; }
        ctx.lineWidth = isCity ? 3.4 : isTown ? 3 : 2.6;
        ctx.strokeStyle = 'rgba(8, 14, 20, 0.82)';
        ctx.strokeText(p.name, lx, ly);
        ctx.fillStyle = isCity ? '#ffffff' : isTown ? '#f4f8fb' : isVillage ? '#e9f1f7' : '#dde8f0';
        ctx.fillText(p.name, lx, ly);
        ctx.beginPath();
        ctx.arc(pr.x, pr.y, dotR, 0, Math.PI * 2);
        ctx.fillStyle = isCity ? '#ffd27a' : isTown ? '#f1f5f8' : '#d7e4ee';
        ctx.fill();
        if (isCity || isTown) {
          ctx.lineWidth = 1.2;
          ctx.strokeStyle = 'rgba(8, 14, 20, 0.85)';
          ctx.stroke();
        }
        placedPlaces++;
        rejected = 0;
      }
      this.cityLabelsPlaced = placedPlaces;
    }

    // --- Montagnes et collines : tous les sommets et collines nommés (altitude OSM ou MNT).
    this.peakLabelsPlaced = 0;
    if (state.peaks && vec) {
      const topoPeaks = this.getToponymPeaks();
      const source = topoPeaks && topoPeaks.length ? topoPeaks : vec.meta.peaks;
      const ordered = topoPeaks && topoPeaks.length ? source : [...source].sort((a, b) => b.ele - a.ele);
      const minEle = z <= 7 ? 900 : z <= 8 ? 650 : z <= 9 ? 350 : 0;
      let placedPeaks = 0, rejected = 0, attempts = 0;
      const maxPlaced = 140;
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      for (const p of ordered) {
        if (placedPeaks >= maxPlaced || rejected > 400 || attempts >= 450) break;
        if (minEle > 0 && p.ele < minEle) break; // liste triée par altitude décroissante
        if (!inView(p.lon, p.lat)) continue;
        attempts++;
        const pr = frame.project(p.lon, p.lat, 0);
        if (!pr.visible || pr.occluded || pr.x < 30 || pr.x > w - 30 || pr.y < 80 || pr.y > h - 60) { rejected++; continue; }
        const isHill = p.cls === 'hill';
        const label = p.ele > 0 ? `${p.name} · ${formatNumberFr(p.ele)} m` : p.name;
        const size = isHill ? 10 : 10.6;
        ctx.font = `${isHill ? 550 : 650} ${size}px ${FONT_STACK}`;
        const tw = ctx.measureText(label).width;
        if (tw > 210) { rejected++; continue; }
        const lx = pr.x + (isHill ? 8 : 9), ly = pr.y - 8;
        if (!reserve(lx, ly, tw, 11, 'left')) { rejected++; continue; }
        const r = isHill ? 4.4 : 5.2;
        ctx.beginPath();
        ctx.moveTo(pr.x, pr.y - r);
        ctx.lineTo(pr.x + r, pr.y + r * 0.62);
        ctx.lineTo(pr.x - r, pr.y + r * 0.62);
        ctx.closePath();
        ctx.fillStyle = isHill ? '#d3ecc3' : '#ffdca8';
        ctx.strokeStyle = 'rgba(8, 14, 20, 0.9)';
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.fill();
        ctx.lineWidth = 2.8;
        ctx.strokeStyle = 'rgba(8, 14, 20, 0.8)';
        ctx.strokeText(label, lx, ly);
        ctx.fillStyle = isHill ? '#e4f4d8' : '#ffeccf';
        ctx.fillText(label, lx, ly);
        placedPeaks++;
        rejected = 0;
      }
      this.peakLabelsPlaced = placedPeaks;
    }

    // --- Noms de lacs, réservoirs, rivières et ruisseaux (toponymie complète, priorité aux grandes étendues).
    this.waterLabelsPlaced = 0;
    this.waterAltitudesPlaced = 0;
    if (state.waterNames) {
      const water = this.getWaterLabels() ?? [];
      if (!this.waterSplitCache || this.waterSplitCache.src !== water) {
        const lakes: WaterLabel[] = [], rivers: WaterLabel[] = [];
        for (const wl of water) (wl.kind === 'river' ? rivers : lakes).push(wl);
        this.waterSplitCache = { src: water, lakes, rivers };
      }
      const { lakes, rivers } = this.waterSplitCache;
      const detailWater = this.getDetailLabels().filter((l) => l.kind === 'water');
      const dist = frame.pose.distance;
      // À vue régionale, on ne projette que les grandes étendues (tri par score décroissant) ;
      // en se rapprochant, le seuil descend jusqu'à 0 pour afficher tous les lacs et ruisseaux locaux.
      const minWaterScore = dist > 500 ? 50 : dist > 300 ? 30 : dist > 150 ? 15 : dist > 75 ? 6 : dist > 35 ? 2 : 0;
      const maxPlaced = 180;
      const nameCount = new Map<string, number>();
      let placedWater = 0;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      const tryWater = (name: string, lon: number, lat: number, kind: string, cls: string, score: number, altM?: number): number => {
        if (placedWater >= maxPlaced) return 0;
        if (cls === 'pond' && dist > 45) return 0;
        if (kind === 'stream' && dist > 35) return 0;
        if (!inView(lon, lat)) return 0;
        if ((nameCount.get(name) ?? 0) >= 1) return 0;
        const pr = frame.project(lon, lat, 0);
        if (!pr.visible || pr.occluded || pr.x < 36 || pr.x > w - 96 || pr.y < 80 || pr.y > h - 60) return 1;
        const big = score >= 55;
        const size = kind === 'stream' || cls === 'pond' ? 9.3 : big ? 11 : 10;
        // Option « Altitudes des lacs » : altitude estimée sous le nom (lacs, réservoirs, étangs ; pas les rivières).
        const showAlt = Boolean(state.lakeAltitudes && kind !== 'river' && kind !== 'stream' && Number.isFinite(altM));
        const altText = showAlt ? `≈ ${Math.round(Number(altM))} m` : '';
        const nameFont = `italic ${big ? 650 : 600} ${size}px ${FONT_STACK}`;
        ctx.font = nameFont;
        const tw = ctx.measureText(name).width;
        let twAlt = 0;
        if (showAlt) { ctx.font = `600 8.5px ${FONT_STACK}`; twAlt = ctx.measureText(altText).width; }
        if (Math.max(tw, twAlt) > 200) return 1;
        if (!reserve(pr.x, pr.y, Math.max(tw, twAlt) + 4, size + 1, 'center', showAlt ? 13 : 0)) return 1;
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(8, 14, 20, 0.78)';
        ctx.font = nameFont;
        ctx.strokeText(name, pr.x - tw / 2, pr.y);
        ctx.fillStyle = kind === 'stream' ? '#c2e6fb' : '#cbeeff';
        ctx.fillText(name, pr.x - tw / 2, pr.y);
        if (showAlt) {
          const altY = pr.y + 11.6;
          ctx.font = `600 8.5px ${FONT_STACK}`;
          ctx.lineWidth = 2.6;
          ctx.strokeStyle = 'rgba(8, 14, 20, 0.72)';
          ctx.strokeText(altText, pr.x - twAlt / 2, altY);
          ctx.fillStyle = '#a7d8ef';
          ctx.fillText(altText, pr.x - twAlt / 2, altY);
          this.waterAltitudesPlaced++;
        }
        nameCount.set(name, 1);
        placedWater++;
        this.waterLabelsPlaced = placedWater;
        return 1;
      };
      // Passe 1 : lacs et réservoirs (tous les grands lacs ont leur chance avant les rivières).
      // Passe 2 : rivières (ancrages répartis le long du cours). Passe 3 : ruisseaux locaux issus du détail.
      const passes: Array<{ list: WaterLabel[]; maxAttempts: number; scoreGated: boolean }> = [
        { list: lakes, maxAttempts: 280, scoreGated: true },
        { list: rivers, maxAttempts: 320, scoreGated: true },
      ];
      for (const pass of passes) {
        let attempts = 0;
        for (const wl of pass.list) {
          if (placedWater >= maxPlaced || attempts >= pass.maxAttempts) break;
          if (pass.scoreGated && wl.score < minWaterScore) break; // listes triées par score décroissant
          attempts += tryWater(wl.name, wl.lon, wl.lat, wl.kind, wl.cls, wl.score, wl.altM);
        }
      }
      let streamAttempts = 0;
      for (const dl of detailWater) {
        if (placedWater >= maxPlaced || streamAttempts >= 120) break;
        streamAttempts += tryWater(dl.name, dl.lon, dl.lat, 'stream', dl.cls || 'stream', 0);
      }
      ctx.textAlign = 'left';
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
          if (!pr.visible || pr.occluded || pr.x < 50 || pr.x > w - 50 || pr.y < 85 || pr.y > h - 65) continue;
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
        for (const r of detailLabels) if (r.kind !== 'water') candidates.push({ name: r.name, lon: r.lon, lat: r.lat, cls: r.cls, kind: r.kind });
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
        if (!pr.visible || pr.occluded || pr.x < leftBound || pr.x > rightBound || pr.y < topBound || pr.y > bottomBound) continue;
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

    // --- Repère de recherche (dernier résultat sélectionné dans le champ de recherche)
    // Signets : pastilles étoile visibles (même derrière une crête, comme repères de navigation).
    if (this.bookmarks.length) {
      ctx.save();
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (const bm of this.bookmarks) {
        const pr = frame.project(bm.lon, bm.lat, 0);
        if (!pr.visible || pr.x < -40 || pr.x > w + 40 || pr.y < 60 || pr.y > h - 40) continue;
        ctx.beginPath(); ctx.arc(pr.x, pr.y, 9, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 157, 60, 0.92)'; ctx.fill();
        ctx.lineWidth = 1.4; ctx.strokeStyle = 'rgba(255, 246, 230, 0.95)'; ctx.stroke();
        ctx.fillStyle = '#211406'; ctx.font = '700 10px ' + FONT_STACK; ctx.fillText('★', pr.x, pr.y + 0.5);
        if (pr.x > 330 && pr.x < w - 20 && pr.y > 80 && pr.y < h - 60) {
          ctx.font = '650 10px ' + FONT_STACK;
          const tw = ctx.measureText(bm.name).width;
          const lx = Math.max(8, Math.min(w - tw - 12, pr.x - tw / 2 - 4));
          const ly = pr.y + 14;
          ctx.fillStyle = 'rgba(7, 14, 22, 0.72)';
          ctx.fillRect(lx, ly - 1, tw + 8, 14);
          ctx.fillStyle = '#ffe1b8'; ctx.textAlign = 'left'; ctx.fillText(bm.name, lx + 4, ly + 6);
          ctx.textAlign = 'center';
        }
      }
      ctx.restore();
    }

    if (this.searchPin) {
      const sp = this.searchPin;
      const pr = frame.project(sp.lon, sp.lat, 0);
      if (pr.visible && pr.x > -40 && pr.x < w + 40 && pr.y > -40 && pr.y < h + 40) {
        const x = pr.x, y = pr.y;
        ctx.save();
        ctx.beginPath(); ctx.arc(x, y, 12, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255, 157, 60, 0.2)'; ctx.fill();
        ctx.beginPath(); ctx.arc(x, y, 6.6, 0, Math.PI * 2); ctx.fillStyle = '#ff9d3c'; ctx.fill();
        ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(8, 14, 20, 0.92)'; ctx.stroke();
        ctx.beginPath(); ctx.arc(x, y, 2.4, 0, Math.PI * 2); ctx.fillStyle = '#ffffff'; ctx.fill();
        const fullText = sp.name + (sp.detail ? ` · ${sp.detail}` : '');
        ctx.font = `650 11.5px ${FONT_STACK}`;
        let text = fullText;
        while (text.length > 6 && ctx.measureText(text).width > 250) text = `${text.slice(0, -2).trim()}…`;
        const tw = ctx.measureText(text).width;
        const boxW = tw + 18, boxH = 25;
        const bx = Math.max(12, Math.min(w - boxW - 14, x - boxW / 2));
        const by = Math.max(76, Math.min(h - 76 - boxH, y - 46));
        ctx.fillStyle = 'rgba(8, 15, 23, 0.94)'; ctx.strokeStyle = 'rgba(255, 157, 60, 0.7)'; ctx.lineWidth = 1;
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') ctx.roundRect(bx, by, boxW, boxH, 8); else ctx.rect(bx, by, boxW, boxH);
        ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#ffe6c7'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(text, bx + boxW / 2, by + boxH / 2 + 0.5);
        ctx.restore();
        ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      }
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
