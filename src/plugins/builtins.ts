import type { HypermapPlugin } from '../plugin-api';
import type { Manifest } from '../types';
import { territoryPlugin } from './territory';

function altimetryPlugin(manifest?: Manifest): HypermapPlugin {
  const sources = manifest?.imagery?.sources ?? [];
  const options = sources.length
    ? sources.map((src) => ({ value: src.id, label: src.name }))
    : [{ value: 'esri', label: 'Esri World Imagery' }];
  return {
    id: 'altimetry', name: 'Altimétrie', version: '1.1.0',
    description: 'Teinte hypsométrique, imagerie satellite multi-sources et courbes de niveau.',
    activate(api) {
      api.controls.add({ id: 'hypsometric', label: 'Teinte altimétrique', type: 'toggle', order: 1, hint: 'Rampe de couleurs par altitude (0 à 2 000 m)', get: () => api.state.get('hypsometric'), set: (v) => api.state.set('hypsometric', v) });
      api.controls.add({ id: 'imagery', label: 'Imagerie satellite', type: 'toggle', order: 2, hint: 'Mosaïque satellite drapée sur le relief (voir la source ci-dessous)', get: () => api.state.get('imagery'), set: (v) => api.state.set('imagery', v) });
      api.controls.add({ id: 'hdImagery', label: 'Imagerie haute résolution', type: 'toggle', order: 3, hint: 'Tuiles natives Google (z20), Esri (z19) / Sentinel-2 (z14) à zoom rapproché (≤ 140 km), superposées à la mosaïque régionale', get: () => api.state.get('hdImagery'), set: (v) => api.state.set('hdImagery', v) });
      api.controls.add({
        id: 'imagerySource', label: 'Source d’imagerie', type: 'select', order: 4,
        hint: 'Mosaïques locales : Google Satellite (usage local), Esri, Sentinel-2 cloudless 2020/2025, NASA GIBS, USGS NAIP + repli Esri. Changement immédiat ; l’imagerie haute résolution (tuiles natives jusqu’à z20) s’ajoute à zoom rapproché.',
        options,
        get: () => String(api.state.get('imagerySource') ?? 'esri'),
        set: (v) => { api.state.set('imagerySource', String(v)); if (!api.state.get('imagery')) api.state.set('imagery', true); },
      });
      api.controls.add({ id: 'contours', label: 'Courbes de niveau', type: 'toggle', order: 5, hint: 'Équidistance 100 m, courbes maîtresses tous les 500 m', get: () => api.state.get('contours'), set: (v) => api.state.set('contours', v) });
      const applyProfile = (id: string) => {
        const profiles: Record<string, [number, number, number] | null> = {
          natural: [0.15, 0.0, 1.0], ultra: [0.45, 0.18, 1.08], analytic: [0.20, 0.25, 0.75], custom: null,
        };
        const p = profiles[id] ?? null;
        api.state.set('masterProfile', id);
        if (p) { api.state.set('masterSharpness', p[0]); api.state.set('masterContrast', p[1]); api.state.set('masterSaturation', p[2]); }
      };
      api.controls.add({
        id: 'masterProfile', label: 'Profil HyperMap Master', type: 'select', order: 6,
        hint: 'Rehaussement de la source HyperMap Master (netteté, contraste, saturation) — actif quand la source d’imagerie est « HyperMap Master »',
        options: [{ value: 'natural', label: 'Naturel' }, { value: 'ultra', label: 'Ultra (netteté/contraste)' }, { value: 'analytic', label: 'Analytique (saturation douce)' }, { value: 'custom', label: 'Personnalisé' }],
        get: () => String(api.state.get('masterProfile') ?? 'ultra'),
        set: (v) => applyProfile(String(v)),
      });
      const pct = (v: number) => `${Math.round(v * 100)} %`;
      api.controls.add({ id: 'masterSharpness', label: 'Netteté HyperMap', type: 'slider', order: 7, min: 0, max: 1, step: 0.05, format: pct, hint: 'Accentuation locale (unsharp mask) des tuiles HD de la source HyperMap Master', get: () => Number(api.state.get('masterSharpness') ?? 0.45), set: (v) => { api.state.set('masterSharpness', v); api.state.set('masterProfile', 'custom'); } });
      api.controls.add({ id: 'masterContrast', label: 'Contraste HyperMap', type: 'slider', order: 8, min: 0, max: 1, step: 0.05, format: pct, hint: 'Contraste de l’imagerie HyperMap Master', get: () => Number(api.state.get('masterContrast') ?? 0.18), set: (v) => { api.state.set('masterContrast', v); api.state.set('masterProfile', 'custom'); } });
      api.controls.add({ id: 'masterSaturation', label: 'Saturation HyperMap', type: 'slider', order: 9, min: 0.5, max: 1.5, step: 0.05, format: (v) => `${v.toFixed(2)} ×`, hint: 'Saturation chromatique de l’imagerie HyperMap Master', get: () => Number(api.state.get('masterSaturation') ?? 1.08), set: (v) => { api.state.set('masterSaturation', v); api.state.set('masterProfile', 'custom'); } });
      api.controls.add({ id: 'hrdemRelief', label: 'Relief LiDAR HRDEM 1 m (local)', type: 'toggle', order: 10, hint: 'Normales haute résolution HRDEM/CanElevation 1 m sur la zone Montréal (relief, pentes et ombrage plus fins) — nécessite npm run hrdem:fetch', get: () => api.state.get('hrdemRelief') !== false, set: (v) => api.state.set('hrdemRelief', v) });
    },
  };
}

const quebecData: HypermapPlugin = {
  id: 'quebec-data', name: 'Données Québec (optionnel)', version: '1.0.0',
  description: 'Cadastre du Québec, GRHQ (hydrographie détaillée) et lits d’écoulement potentiels issus du LiDAR, chargés à la demande.',
  activate(api) {
    const pct = (v: number) => `${Math.round(v * 100)} %`;
    api.controls.add({ id: 'cadastre', label: 'Cadastre (lots)', type: 'toggle', order: 1, hint: 'Limites des lots rénovés (tracé clair) — cliquez un lot pour sa fiche ; zoom maximal requis (≤ 7,5 km)', get: () => api.state.get('cadastre'), set: (v) => api.state.set('cadastre', v) });
    api.controls.add({ id: 'cadastreOpacity', label: 'Opacité du cadastre', type: 'slider', order: 2, min: 0.1, max: 1, step: 0.05, format: pct, get: () => api.state.get('cadastreOpacity'), set: (v) => api.state.set('cadastreOpacity', v) });
    api.controls.add({ id: 'grhq', label: 'GRHQ — hydrographie détaillée', type: 'toggle', order: 3, hint: 'Surfaces, cours d’eau, rives et sens d’écoulement (WMS détaillé) — jusqu’à ~450 km', get: () => api.state.get('grhq'), set: (v) => api.state.set('grhq', v) });
    api.controls.add({ id: 'grhqOpacity', label: 'Opacité de la GRHQ', type: 'slider', order: 4, min: 0.1, max: 1, step: 0.05, format: pct, get: () => api.state.get('grhqOpacity'), set: (v) => api.state.set('grhqOpacity', v) });
    api.controls.add({ id: 'lidar', label: 'Lits d’écoulement potentiels LiDAR', type: 'toggle', order: 5, hint: 'Réseau fin dérivé du LiDAR (MRNF) — couverture partielle, zoom rapproché (≤ 32 km)', get: () => api.state.get('lidar'), set: (v) => api.state.set('lidar', v) });
    api.controls.add({ id: 'lidarOpacity', label: 'Opacité des lits LiDAR', type: 'slider', order: 6, min: 0.1, max: 1, step: 0.05, format: pct, get: () => api.state.get('lidarOpacity'), set: (v) => api.state.set('lidarOpacity', v) });
    api.controls.add({ id: 'quebecNote', label: 'Sources et cache', type: 'note', order: 7, text: 'Couches optionnelles chargées à la demande depuis les services du gouvernement du Québec (Internet requis au premier affichage, puis cache local).' });
  },
};

const hydro: HypermapPlugin = {
  id: 'hydrography', name: 'Hydrographie & bassins versants', version: '1.0.0',
  description: 'Plans d’eau, rivières, bassins versants HydroBASINS et leurs libellés.',
  activate(api) {
    api.controls.add({ id: 'water', label: 'Eau et rivières', type: 'toggle', order: 1, hint: 'Lacs, fleuve, rivières et ruisseaux', get: () => api.state.get('water'), set: (v) => api.state.set('water', v) });
    api.controls.add({ id: 'waterNames', label: 'Noms de lacs et rivières', type: 'toggle', order: 2, hint: 'Tous les noms de lacs, réservoirs, rivières et ruisseaux (OpenStreetMap)', get: () => api.state.get('waterNames'), set: (v) => api.state.set('waterNames', v) });
    api.controls.add({ id: 'lakeAltitudes', label: 'Altitudes des lacs', type: 'toggle', order: 3, hint: 'Affiche l’altitude de la surface des lacs sous leur nom (OSM ele ou MNT, ≈ ±10–30 m)', get: () => api.state.get('lakeAltitudes'), set: (v) => api.state.set('lakeAltitudes', v) });
    api.controls.add({ id: 'basins', label: 'Bassins versants', type: 'toggle', order: 4, hint: '160 bassins HydroBASINS niveau 6, colorés et contourés', get: () => api.state.get('basins'), set: (v) => api.state.set('basins', v) });
    api.controls.add({ id: 'basinOpacity', label: 'Opacité des bassins', type: 'slider', order: 5, min: 0.06, max: 0.7, step: 0.02, format: (v) => `${Math.round(v * 100)} %`, get: () => api.state.get('basinOpacity'), set: (v) => api.state.set('basinOpacity', v) });
    api.controls.add({ id: 'basinLabels', label: 'Libellés des bassins', type: 'toggle', order: 6, hint: 'Noms des principaux bassins (Saint-Laurent, Outaouais, Saguenay…)', get: () => api.state.get('basinLabels'), set: (v) => api.state.set('basinLabels', v) });
  },
};

const roads: HypermapPlugin = {
  id: 'roads', name: 'Voirie & frontières', version: '1.0.0',
  description: 'Autoroutes, routes régionales et frontières politiques.',
  activate(api) {
    api.controls.add({ id: 'roads', label: 'Routes', type: 'toggle', order: 1, hint: 'Autoroutes, routes nationales, régionales et tertiaires', get: () => api.state.get('roads'), set: (v) => api.state.set('roads', v) });
    api.controls.add({ id: 'boundaries', label: 'Frontières', type: 'toggle', order: 2, hint: 'Frontières internationales et provinciales/États', get: () => api.state.get('boundaries'), set: (v) => api.state.set('boundaries', v) });
  },
};

const networks: HypermapPlugin = {
  id: 'networks', name: 'Réseaux, bâtiments 3D', version: '1.0.0',
  description: 'Chemins de fer, lignes électriques, sentiers et bâtiments extrudés en 3D.',
  activate(api) {
    api.controls.add({ id: 'railways', label: 'Chemins de fer', type: 'toggle', order: 1, hint: 'Réseau ferroviaire régional (OpenMapTiles/OSM) + voies détaillées, gares et embranchements à zoom rapproché', get: () => api.state.get('railways'), set: (v) => api.state.set('railways', v) });
    api.controls.add({ id: 'powerLines', label: 'Lignes électriques', type: 'toggle', order: 2, hint: 'Lignes de transport et de distribution (OSM/Overpass) : transport à toutes échelles, distribution sous 48 km', get: () => api.state.get('powerLines'), set: (v) => api.state.set('powerLines', v) });
    api.controls.add({ id: 'paths', label: 'Sentiers et voies piétonnes', type: 'toggle', order: 3, hint: 'Sentiers, pistes cyclables, passages piétons, traversiers et quais (détail z13+)', get: () => api.state.get('paths'), set: (v) => api.state.set('paths', v) });
    api.controls.add({ id: 'buildings3d', label: 'Bâtiments 3D', type: 'toggle', order: 4, hint: 'Bâtiments extrudés selon leur hauteur réelle (OpenMapTiles z14, ≤ 5,5 km) — comme les bâtiments 3D de Google Maps', get: () => api.state.get('buildings3d'), set: (v) => api.state.set('buildings3d', v) });
    api.controls.add({ id: 'vegetation3d', label: 'Végétation 3D reconstituée', type: 'toggle', order: 5, hint: 'Arbres 3D (feuillus/conifères) reconstitués à partir de l’orthomosaïque fusionnée, du modèle de scène multi-années et du MNT — zone modèle Montréal, ≤ 25 km', get: () => api.state.get('vegetation3d'), set: (v) => api.state.set('vegetation3d', v) });
    api.controls.add({ id: 'treeHeightScale', label: 'Échelle des arbres', type: 'slider', order: 6, min: 0.6, max: 1.6, step: 0.05, format: (v) => `${v.toFixed(2)} ×`, hint: 'Multiplicateur de hauteur et de largeur des arbres 3D (1,00 × par défaut)', get: () => Number(api.state.get('treeHeightScale') ?? 1), set: (v) => api.state.set('treeHeightScale', v) });
    api.controls.add({ id: 'treeDensity', label: 'Densité des arbres 3D', type: 'slider', order: 7, min: 0, max: 1, step: 0.05, format: (v) => `${Math.round(v * 100)} %`, hint: 'Part des arbres du modèle affichés (filtrage déterministe par rang)', get: () => Number(api.state.get('treeDensity') ?? 0.85), set: (v) => api.state.set('treeDensity', v) });
    api.controls.add({ id: 'networksNote', label: 'Sources réseaux', type: 'note', order: 8, text: 'Rails, bâtiments et sentiers : © OpenStreetMap contributors / OpenMapTiles / OpenFreeMap (ODbL 1.0). Lignes électriques : © OpenStreetMap contributors (ODbL 1.0), extraites via Overpass. Végétation 3D : reconstruction locale heuristique (données non publiées).' });
  },
};

const places: HypermapPlugin = {
  id: 'places', name: 'Repères', version: '1.0.0',
  description: 'Villes et villages, sommets, altitudes et noms de rues selon le zoom.',
  activate(api) {
    api.controls.add({ id: 'places', label: 'Villes et villages', type: 'toggle', order: 1, hint: 'Tous les noms de villes, villages, hameaux et lieux-dits (OpenStreetMap)', get: () => api.state.get('places'), set: (v) => api.state.set('places', v) });
    api.controls.add({ id: 'peaks', label: 'Montagnes et collines', type: 'toggle', order: 2, hint: 'Tous les sommets et collines nommés, avec altitude (OpenStreetMap / MNT)', get: () => api.state.get('peaks'), set: (v) => api.state.set('peaks', v) });
    api.controls.add({ id: 'roadNames', label: 'Noms de rues', type: 'toggle', order: 3, hint: 'Routes et rues nommées selon le zoom, sans chevauchement des libellés', get: () => api.state.get('roadNames'), set: (v) => api.state.set('roadNames', v) });
  },
};

const navigation: HypermapPlugin = {
  id: 'navigation', name: 'Navigation', version: '1.0.0',
  description: 'Commandes de vue : dessus, vue initiale, rotation automatique.',
  activate(api) {
    api.commands.register('view:top', { title: 'Vue de dessus', shortcut: 'T', run: () => api.camera.topView() });
    api.commands.register('view:auto-rotate', { title: 'Rotation automatique', shortcut: 'Espace', run: () => api.state.toggle('autoRotate') });
    api.commands.register('view:reset', { title: 'Vue initiale', shortcut: '0', run: () => api.camera.reset() });
  },
};

export function builtinPlugins(manifest?: Manifest): HypermapPlugin[] {
  return [altimetryPlugin(manifest), hydro, roads, networks, territoryPlugin(), places, navigation, quebecData];
}
