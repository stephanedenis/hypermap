# Source HyperMap Master et modélisation 3D fine

Objectif : faire de **HyperMap Master** une source dérivée **paramétrable et supérieure à chacune des sources
individuelles** (Esri, Google local, Sentinel-2 cloudless, GIBS, USGS, fusion), en combinant par tuile/zoom le
meilleur matériau disponible et en ajoutant une restitution 3D fine multi-sources.

## 1. Imagerie composite (livrée, `imageSource = hypermap`)

- **Bitmap régional** : réutilise la mosaïque fusionnée harmonisée (`imagery-fusion.jpg`), déclarée comme source
  dérivée `hypermap` (alias de `fusion`) dans `config/region.json` et `data/manifest.json`.
- **Tuiles HD composites** (`GET /api/imagery-tile/hypermap/<z>/<x>/<y>`, maxZoom 20) : `server/overlay-proxy.mjs`
  choisit pour chaque tuile :
  1. le dépôt privé `hypermap-tiles` (saison `real`, quadtree reconstruit dynamiquement) s'il couvre la tuile ;
  2. le **cache local Google** (jamais de nouvel appel Google pour cette source : respect de l'opt-in local-only) ;
  3. Esri z≤19 (cache/réseau) ;
  4. à z20, un quadrant agrandi (LANCZOS) d'une tuile Esri z19, mis en cache `cache/hd-tiles/hypermap/20/`.
- **Rehaussement paramétrable dans le shader du terrain** (actif quand `state.imagerySource === 'hypermap'`) :
  - `masterSharpness` 0–1 : masque flou (unsharp mask) sur les tuiles HD (5 échantillons, `uHdTexel`) ;
  - `masterContrast` 0–1 : contraste autour du gris moyen ;
  - `masterSaturation` 0,5–1,5 : saturation chromatique ;
  - `masterProfile` : `natural`, `ultra` (défaut), `analytic` (saturation douce), `custom` (réglages manuels).
  Les fondus et le relief restent inchangés ; le rehaussement s'applique avant les couches Données Québec, qui
  gardent la priorité visuelle.
- **Contrôles** (groupe *Altimétrie*) : Profil HyperMap Master, Netteté, Contraste, Saturation — l'état est encodé
  dans le permalien comme les autres réglages non par défaut.

### Variantes saisonnières IA simulées

`hypermap-autumn`, `hypermap-winter`, `hypermap-spring` (maxZoom 17) servent les tuiles locales générées par
`npm run ai:season` depuis l'orthomosaïque Esri locale avec SD-Turbo img2img (automne/hiver/printemps), avec repli
HyperMap Master réel hors zone/zoom. Elles sont libellées « IA simulée » ; la géométrie n'est pas garantie et rien
n'est publié. Détails : `docs/AI_LOCAL.md`.

### Provenance des tuiles

`GET /api/hypermap/master/info` (`server/overlay-proxy.mjs`, `masterProvenance`) expose les origines utilisées pour
les tuiles servies (dépôt privé `repo`, cache Google local `google-local`, Esri `esri`, repli z20 `esri-upscaled`),
les 20 dernières tuiles et la politique de composition ; les compteurs sont persistés (débounce 400 ms) dans
`cache/hd-tiles/hypermap/provenance.json`. La route est protégée par la même règle cross-origin que le reste du serveur.

## 2. Modélisation 3D fine multi-tuiles

- Les bâtiments 3D proviennent du détail OpenMapTiles/OSM z14 (hauteurs `render_height`) et sont extrudés avec
  occlusion terrain. `scripts/data/build_3d_buildings.mjs` + `scripts/data/sample_building_colors.py` (appelés par
  `npm run data:3d`) extraient les empreintes/hauteurs OSM de la zone Montréal centre et échantillonnent dans
  l'orthomosaïque fusionnée la couleur médiane de toiture et une teinte de façade par bâtiment →
  `data/3d-model/buildings.json` (141 bâtiments colorés au dernier build, 13 Ko, local ignoré par Git). `DetailLayer`
  applique ces couleurs réelles (attribut `aColor`, murs/roof distincts) et garde le repli procédural ailleurs.
- La **végétation 3D reconstituée** est livrée : `scripts/data/build_3d_model.py` (`npm run data:3d`) croise plusieurs
  sources de la même emprise — orthomosaïque fusionnée haute résolution (verdure locale, luminance, rugosité de
  couronnes), modèle de scène multi-années (végétation, canopée, eau, altitude, pente, confiance) et MNT — pour
  produire des instances d'arbres (lon/lat, hauteur, rayon, port feuillu/conifère, confiance, rang) dans
  `data/3d-model/vegetation.json` (zone Montréal centre ; 1 587 arbres, 241 Ko au dernier build, sortie locale ignorée
  par Git).
- La couche WebGL **Végétation 3D** (`src/layers/vegetation-layer.ts`) dessine des billboards procéduraux instanciés,
  hauteur issue du MNT GPU, occlusion terrain dans le shader, distance ≤ 32 km. Elle est réordonnable dans le stade
  WebGL, possède son opacité (`vegetationOpacity`) et trois contrôles dans *Réseaux, bâtiments 3D* :
  activation, **échelle des arbres** (0,6–1,6×) et **densité** (0–100 %, filtrage déterministe par rang).

## 3. Limites et honnêteté

- La source maître est **supérieure en composition et en réglage** (meilleure tuile disponible + rehaussement), mais
  elle n'invente pas de détail absent : les tuiles z20 de repli Esri agrandies n'apportent pas plus que z19, et le
  rehaussement accentue aussi le bruit. Les données Google restent locales et non redistribuées.
- Aucune sortie synthétique n'est présentée comme une observation réelle ; toute reconstruction 3D heuristique/IA
  porte sa provenance et sa confiance.
