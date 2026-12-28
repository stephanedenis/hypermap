import type { HypermapPlugin } from '../plugin-api';

const altimetry: HypermapPlugin = {
  id: 'altimetry', name: 'Altimétrie', version: '1.0.0',
  description: 'Teinte hypsométrique, imagerie satellite et courbes de niveau.',
  activate(api) {
    api.controls.add({ id: 'hypsometric', label: 'Teinte altimétrique', type: 'toggle', order: 1, hint: 'Rampe de couleurs par altitude (0 à 2 000 m)', get: () => api.state.get('hypsometric'), set: (v) => api.state.set('hypsometric', v) });
    api.controls.add({ id: 'imagery', label: 'Imagerie satellite', type: 'toggle', order: 2, hint: 'Fond Esri World Imagery drapé sur le relief', get: () => api.state.get('imagery'), set: (v) => api.state.set('imagery', v) });
    api.controls.add({ id: 'contours', label: 'Courbes de niveau', type: 'toggle', order: 3, hint: 'Équidistance 100 m, courbes maîtresses tous les 500 m', get: () => api.state.get('contours'), set: (v) => api.state.set('contours', v) });
  },
};

const hydro: HypermapPlugin = {
  id: 'hydrography', name: 'Hydrographie & bassins versants', version: '1.0.0',
  description: 'Plans d’eau, rivières, bassins versants HydroBASINS et leurs libellés.',
  activate(api) {
    api.controls.add({ id: 'water', label: 'Eau et rivières', type: 'toggle', order: 1, hint: 'Lacs, fleuve, rivières et ruisseaux', get: () => api.state.get('water'), set: (v) => api.state.set('water', v) });
    api.controls.add({ id: 'basins', label: 'Bassins versants', type: 'toggle', order: 2, hint: '160 bassins HydroBASINS niveau 6, colorés et contourés', get: () => api.state.get('basins'), set: (v) => api.state.set('basins', v) });
    api.controls.add({ id: 'basinOpacity', label: 'Opacité des bassins', type: 'slider', order: 3, min: 0.06, max: 0.7, step: 0.02, format: (v) => `${Math.round(v * 100)} %`, get: () => api.state.get('basinOpacity'), set: (v) => api.state.set('basinOpacity', v) });
    api.controls.add({ id: 'basinLabels', label: 'Libellés des bassins', type: 'toggle', order: 4, hint: 'Noms des principaux bassins (Saint-Laurent, Outaouais, Saguenay…)', get: () => api.state.get('basinLabels'), set: (v) => api.state.set('basinLabels', v) });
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

const places: HypermapPlugin = {
  id: 'places', name: 'Repères', version: '1.0.0',
  description: 'Villes et villages, sommets, altitudes et noms de rues selon le zoom.',
  activate(api) {
    api.controls.add({ id: 'places', label: 'Villes et villages', type: 'toggle', order: 1, hint: 'Toponymes adaptés au zoom', get: () => api.state.get('places'), set: (v) => api.state.set('places', v) });
    api.controls.add({ id: 'peaks', label: 'Sommets', type: 'toggle', order: 2, hint: 'Sommets nommés avec altitude (OpenStreetMap)', get: () => api.state.get('peaks'), set: (v) => api.state.set('peaks', v) });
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

export function builtinPlugins(): HypermapPlugin[] {
  return [altimetry, hydro, roads, places, navigation];
}
