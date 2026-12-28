# AGENTS.md — HyperMap

Instructions pour les agents (DSH et autres) qui travaillent dans ce dépôt.

## Contexte

- **HyperMap** est une application locale de carte 3D en relief du **sud du Québec et des régions voisines** :
  relief exagérable de 1× à 80× (6× par défaut), plans d'eau, rivières, routes, frontières, localités, sommets,
  noms de rues progressifs sans chevauchement (option désactivable),
  courbes de niveau, teinte altimétrique, **5 sources d’imagerie satellite** et **bassins versants HydroBASINS**,
  plus des couches optionnelles **Données Québec** (Cadastre, GRHQ, lits d’écoulement potentiels LiDAR).
- Le dépôt Git est `stephanedenis/hypermap` (GitHub, distant `origin`, branche `main`).
- Le dossier est enregistré comme **workspace DSH « hypermap »** (visible dans la barre latérale de DSH Web/Desktop).
  Ce fichier `AGENTS.md` est la mémoire de projet lue au démarrage des sessions DSH.
- Interface et documentation en **français** ; le code et les identifiants techniques sont en anglais ou français selon
  l'usage existant (les commentaires sont en français).

## Démarrage local

```bash
npm run dev                 # Vite sur http://127.0.0.1:5173 (nécessite data/)
npm run build && npm start  # build + serveur local sur http://127.0.0.1:4173
npm run setup               # clone neuf : .venv Python + npm install + npm run data:build
```

`data/` (≈ 530 Mo), `dist/`, `node_modules/` et `.venv/` sont **ignorés par Git** et générés localement.
Ne jamais committer `data/`, `dist/`, `.venv/`, `node_modules/`.

- Machine cible : station de travail Linux, 40 cœurs, 125 Go de RAM, **NVIDIA Quadro RTX 5000 16 Go**.
- Priorité : performance et qualité sur cette machine ; la portabilité n'est pas un objectif.
- Chrome/Chromium avec WebGL2 matériel est la cible ; les tests e2e utilisent `playwright-core` et `/usr/bin/google-chrome`.

## Commandes utiles

| Commande | Rôle |
|---|---|
| `npm test` | Tests unitaires Vitest (`tests/unit/*.test.ts`) |
| `npm run typecheck` | `tsc --noEmit` (inclut `tests/` et `src/plugin-api.ts`) |
| `npm run build` | Typecheck + bundle Vite dans `dist/` |
| `npm run test:e2e` | Smoke test complet sur le serveur de production (Chrome headless, 36 vérifications) |
| `npm run data:build` | Reconstruit toutes les données (scripts Python + Node, tuiles en cache ; inclut les noms de rues z12) |
| `npm run data:build -- manifest verify` | Réécrit seulement le manifeste puis vérifie les données |
| `npm run benchmark` | Mesures FPS/triangles sur plusieurs résolutions et vues |
| `npm run screenshots` | Régénère `docs/screenshots/*.jpg` depuis le build de production |

## Architecture

```
src/
  main.ts                  point d'entrée : manifeste → Store → Renderer → PluginHost → AppUI → boucle
  plugin-api.ts            contrat public des plugins (API, contrôles, overlays, commandes, sources)
  types.ts                 types partagés + DEFAULT_STATE
  core/                    store réactif, PluginHost, caméra orbitale, maths matricielles
  engine/renderer.ts       WebGL2, boucle, LOD vectoriel, picking, entrées, résolution adaptative
  engine/gl.ts             compilation shaders, textures, blending, direction du soleil
  layers/terrain-layer.ts  heightmap GPU R16F + normales RG8 + imagerie + bassin + masque d'eau ; quadtree LOD
  layers/vector-layer.ts   rivières, routes, frontières (rubans GPU par zoom)
  layers/basin-layer.ts    contours des bassins (le remplissage est peint par le shader du terrain)
  layers/overlay-layer.ts  couches optionnelles WMS/ArcGIS (Cadastre, GRHQ, LiDAR) : textures drapées + cache client
  overlays/                OverlayManager (canvas 2D) + BuiltinOverlay (villes, sommets, bassins, rues, échelle)
  sources/                 chargement HTTP, parseur HMPK, Heightfield (échantillonnage + raycast), index bassins
  plugins/builtins.ts      6 plugins intégrés (altimétrie + source d’imagerie, hydrographie, voirie, repères, navigation, données Québec)
  ui/app-ui.ts             DOM : HUD, préréglages, contrôles générés par plugins, aide, notifications
plugins/                   plugins externes chargés à chaud (sunlight, graticule, minimap)
config/region.json         emprise, résolutions, zooms, préréglages caméra
config/basins-*.json       palette et noms des bassins
scripts/                   pipeline de données, e2e, benchmark, captures
server/index.mjs           serveur local de production (statiques, gzip, Range, /api/plugins, /api/overlay*, /api/health)
server/overlay-proxy.mjs   adaptateurs WMS/ArcGIS (Cadastre, GRHQ, LiDAR), cache disque data/cache/overlays, /api/overlays/sources
data/                      généré, ignoré par Git
```

### Invariants et pièges à connaître

- **Coordonnées** : projection équirectangulaire locale. `x = (lon - west) * kLon`, `y = (lat - south) * kLat`, en km ;
  hauteur GPU en km = `altitude_m / 1000 * exaggeration`. Le MNT et toutes les textures sont stockés avec la **ligne 0 = sud**
  (v=0 au sud) ; l'imagerie JPEG est retournée en conséquence dans `build-imagery.py`, et `UNPACK_FLIP_Y_WEBGL` reste `false`.
- **MNT** : `data/dem/height.f16` est du float16 brut (W×H×2 octets), pas du float32. `normal.bin` est RG8 (2 octets/texel).
- **Eau** : il n'y a **pas** de géométrie d'eau. `data/raster/water-mask.png` (8192×4096) est rasterisé depuis les polygones
  OpenMapTiles z11 (`scripts/data/build-watermask.py`) et appliqué dans le fragment shader du terrain. C'est volontaire :
  les surfaces restent planes et suivent le MNT sans artefacts de tuiles ni z-fighting.
- **Bassins** : `basin-colors.png` (4096×2048, RGBA) est peint dans le shader du terrain ; `basins.hmpk` ne contient que
  les contours (densifiés ≤ 4 km). Les remplissages ne sont plus des maillages GPU.
- **Imagerie multi-sources** : `manifest.imagery.sources` liste 5 mosaïques locales (`esri`, `s2cloudless-2025`,
  `s2cloudless-2020`, `gibs`, `usgs`). `TerrainLayer` garde un cache `Map<id, WebGLTexture>` ; `state.imagerySource`
  sélectionne la texture active, `Renderer.ensureImagerySource()` charge la nouvelle source sans bloquer l'ancienne.
  Les tuiles EOX sans données et les tuiles USGS hors États-Unis sont remplacées par Esri dans `build-imagery.py`.
- **Couches optionnelles Données Québec** : `server/overlay-proxy.mjs` construit les requêtes amont (WMS 1.1.1
  `EPSG:4326` pour GRHQ/LiDAR, ArcGIS `export` pour le Cadastre), met en cache dans `data/cache/overlays/<id>/<sha1>.png`
  et sert `/api/overlay/<id>?bbox=...`. Le client (`DynamicOverlayLayer`) ne demande une image que lorsque la caméra est
  stable et que la vue sort de l'emprise couverte ; `TerrainLayer` échantillonne jusqu'à 3 textures overlay (unités 5–7,
  `uOverlayRect*` en UV, `uOverlayAlpha*`). Contraintes des services : Cadastre ≤ 7,5 km (carré ±3,6 km), LiDAR ≤ 32 km
  (carré ±21 km, couverture partielle), GRHQ ≤ 450 km (emprise visible + 18 %). Les couches sont désactivées par défaut
  et nécessitent Internet au premier affichage (puis cache).
- **Caméra** : `Camera.update()` invalide `lastPose` ; ne jamais mettre en cache `pose()` au-delà d'une frame sans invalider.
  Contrôles souris façon Google Maps : clic gauche = `panByPixels`, clic droit/milieu = `orbit`, molette = zoom vers le
  curseur (la cible glisse vers le point visé proportionnellement au facteur de zoom). Le cluster HTML `#map-controls`
  (zoom +/−, bascule 2D/3D, boussole) est piloté par `AppUI.updateMapControls()` depuis `setStats` ; ne pas réintroduire
  de boussole dessinée dans l'overlay.
- **Libellés** : `BuiltinOverlay` réserve d'abord les zones de l'interface (barre latérale, topbar, contrôles, mini-carte,
  HUD), puis place villes → sommets → bassins → routes/rues ; tout libellé qui chevaucherait un rectangle déjà réservé est
  omis. Les noms de rues (z11) viennent de `vec.meta.roadLabels` (z10/z11) + `data/labels/streets.json` (z12) ; les
  paliers secondaires/tertiaires s'ajoutent selon `frame.pose.distance`. L'état `roadNames` (défaut `true`) est exposé par
  le contrôle « Noms de rues » du plugin `places`.
- **HMPK** : format binaire maison `magic HMPK + version + jsonLen + binLen + JSON + sections alignées`.
  `scripts/lib/hmpk.mjs` (Node, copie) et `src/sources/hmpk.ts` (navigateur, vues sans copie) doivent rester cohérents.
  Les offsets de `readHmpk` sont relatifs à la vue `bytes`, pas au buffer sous-jacent.
- **Résolution adaptative** : le tampon WebGL vise ~4,8 Mpx (`renderScale`), l'overlay 2D reste à la résolution native.
  `?dpr=1.5` ou `?scale=0.8` forcent le mode pour les tests.
- **Sommets OSM** : `fetch-vectors.mjs` corrige les altitudes aberrantes (pieds confondus avec des mètres, valeurs > MNT + 600 m)
  à l'aide du MNT.
- **Performances** : pas de dépendance runtime côté navigateur ; le shader du terrain est le principal coût fill-rate.
  Toute modification du shader doit être re-benchmarkée (`npm run benchmark`, `npm run test:e2e`).

## Plugins

Tout ce qui est activable (couches, contrôles, overlays, commandes, sources, préréglages) passe par `PluginApi`.
Les plugins intégrés sont dans `src/plugins/builtins.ts` et utilisent la même API que les plugins externes.

Pour ajouter un plugin externe :

1. Créer `plugins/mon-plugin/hypermap.plugin.json` : `{ "id", "name", "version", "description", "entry": "index.js" }`.
2. Créer `plugins/mon-plugin/index.js` : `export default { id, name, version, activate(api) { ... } }`.
   Le module doit être autonome (pas d'import de `src/`), car il est servi tel quel par `/plugins/...`.
   Son `activate` enregistre des contrôles (`api.controls.add`), overlays (`api.overlays.register`), commandes
   (`api.commands.register`), sources (`api.sources.register`) ou préréglages (`api.presets.register`).
   Les ressources sont nettoyées automatiquement quand le plugin échoue ou est désactivé.
3. Recharger la page : `GET /api/plugins` découvre le dossier (Vite et `server/index.mjs` exposent la même route).
4. Ajouter un test unitaire dans `tests/unit/plugins.test.ts` si le plugin est committé.

Plugins externes fournis : `sunlight` (azimut/hauteur du soleil, ambiances), `graticule` (grille parallèles/méridiens),
`minimap` (mini-carte de situation dessinée sur l'overlay 2D).

## Données

Sources ouvertes, téléchargées avec cache dans `data/cache/` (ignoré) :

| Donnée | Source | Script | Sortie |
|---|---|---|---|
| MNT 8192×4096, z11 Terrarium | AWS Open Data / Mapzen | `scripts/data/build-dem.py` | `data/dem/height.f16`, `normal.bin`, `meta.json` |
| Imagerie 8192×4096 (5 sources) | Esri World Imagery z10 ; EOX Sentinel-2 cloudless 2025/2020 z10 ; NASA GIBS MODIS Terra 2024-09-15 z9 ; USGS NAIP z10 | `scripts/data/build-imagery.py` (filtre par ids en argument) | `data/raster/imagery-<id>.jpg`, `imagery.json` |
| Vecteurs z6–z11 | OpenFreeMap / OpenMapTiles / OSM | `scripts/fetch-vectors.mjs` | `data/vectors/z*.hmpk`, `index.json` |
| Noms de rues z12 | OpenFreeMap / OSM (tuiles z12 des localités) | `scripts/fetch-streets.mjs` | `data/labels/streets.json` (≈ 23 000 libellés) |
| Masque d'eau 8192×4096 | polygones eau OpenMapTiles z11 | `scripts/data/build-watermask.py` | `data/raster/water-mask.png` |
| Bassins niveau 6 | HydroBASINS v1c (WWF/HydroSHEDS) | `scripts/data/build-basins.py`, `scripts/pack-basins.mjs` | `data/basins/*` |
| Manifeste | orchestrateur | `scripts/build-data.mjs` | `data/manifest.json` |
| Couches Données Québec (optionnelles) | Cadastre (ArcGIS REST), GRHQ WMS détaillé, lits LiDAR WMS | `server/overlay-proxy.mjs` à la demande (pas dans data:build) | cache `data/cache/overlays/` |

L'emprise et les résolutions se règlent dans `config/region.json` ; après modification, lancer `npm run data:build`.
Le pipeline complet est idempotent grâce au cache de tuiles ; `npm run data:verify` contrôle dimensions, altitudes
de référence (Jacques-Cartier, Tremblant, Washington), packs et fichiers.

## Tests et vérification

- `npm test` : 28 tests unitaires (maths, caméra, Store, Heightfield + raycast, HMPK, index bassins, PluginHost,
  OverlayManager, plugins externes réels, proxy d’overlays : validation bbox, tailles, URL WMS/ArcGIS).
- `npm run test:e2e` : lance le serveur de production sur le port 4199, pilote Chrome headless et vérifie 36 points
  (WebGL2 matériel, 9 plugins, 5 sources d’imagerie + changement à chaud, couches Données Québec via le proxy, sonde,
  6× par défaut, clic gauche = pan, clic droit = orbite, zoom vers le curseur, noms de villes/rues sans chevauchement
  + option désactivable, boussole, zoom +/−, 2D/3D, préréglage Gaspésie, clavier, contrôles, 60×, export PNG, 4K).
  En cas d'échec, le script nettoie le serveur et sort en code 1.
- `npm run benchmark` : tableau FPS/triangles/tampon interne (Chrome headless, GPU matériel).
- Les captures de `docs/screenshots/` sont régénérables par `npm run screenshots`.

## Conventions

- Pas de framework UI : DOM/TS natif et WebGL2 brut. Ne pas ajouter React, Three.js, MapLibre ou Cesium.
- Ne pas ajouter de dépendance runtime sans nécessité absolue ; les dépendances de dev servent au build, aux données et aux tests.
- Préserver le vocabulaire français de l'interface (« Exagération du relief », « Bassins versants », « Vue de dessus »…).
- Committer des changements atomiques et tester `npm test && npm run build && npm run test:e2e` avant de pousser sur `main`.
