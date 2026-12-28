// Plugin externe HyperMap — lumière solaire.
// Un plugin est un simple module ES : export default { id, name, activate(api) }.
// Aucun bundler n'est requis : déposez un dossier ici, il est listé par /api/plugins.

/** @type {import('../../src/plugin-api').HypermapPlugin} */
export default {
  id: 'sunlight',
  name: 'Soleil & lumière',
  version: '1.0.0',
  description: "Azimut et hauteur du soleil : ombrage du relief, reflets sur l'eau, ambiances matin/midi/soir.",
  activate(api) {
    const setPreset = (azimuth, elevation) => {
      api.state.set('sunAzimuth', azimuth);
      api.state.set('sunElevation', elevation);
    };
    api.controls.add({
      id: 'sun-azimuth', label: 'Azimut du soleil', type: 'slider', order: 1,
      min: 0, max: 360, step: 1, unit: '°', hint: '0° = nord, 90° = est, 270° = ouest',
      get: () => api.state.get('sunAzimuth'), set: (v) => api.state.set('sunAzimuth', v),
    });
    api.controls.add({
      id: 'sun-elevation', label: 'Hauteur du soleil', type: 'slider', order: 2,
      min: 8, max: 80, step: 1, unit: '°', hint: 'Une hauteur faible allonge les ombres et accuse le relief',
      get: () => api.state.get('sunElevation'), set: (v) => api.state.set('sunElevation', v),
    });
    api.controls.add({
      id: 'sun-presets', label: 'Ambiances', type: 'buttons', order: 3,
      buttons: [
        { id: 'morning', label: 'Matin', title: 'Soleil rasant à l’est', onClick: () => setPreset(100, 20), active: () => api.state.get('sunAzimuth') === 100 && api.state.get('sunElevation') === 20 },
        { id: 'noon-ish', label: 'Midi', title: 'Soleil haut au sud', onClick: () => setPreset(180, 62), active: () => api.state.get('sunAzimuth') === 180 && api.state.get('sunElevation') === 62 },
        { id: 'evening', label: 'Soir', title: 'Soleil rasant à l’ouest', onClick: () => setPreset(255, 18), active: () => api.state.get('sunAzimuth') === 255 && api.state.get('sunElevation') === 18 },
        { id: 'nw', label: 'Nord-Ouest', title: 'Éclairage classique des cartes de relief', onClick: () => setPreset(315, 38), active: () => api.state.get('sunAzimuth') === 315 && api.state.get('sunElevation') === 38 },
      ],
    });
    api.sources.register('sunlight:ephemeris', { kind: 'ephemeris', note: 'Source de démonstration : le soleil est réglé manuellement.' });
    api.log('prêt — réglez le soleil dans la barre latérale');
  },
};
