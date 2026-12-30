# AGENTS.md — HyperMap

Instructions pour les agents (DSH et autres) qui travaillent dans ce dépôt.

## Contexte

- **HyperMap** est une application locale de carte 3D en relief du **sud du Québec et des régions voisines** :
  relief exagérable de 1× à 80× (3× par défaut ; échelle de curseur non linéaire avec 5× au centre), plans d'eau, rivières, routes, frontières, localités, sommets,
  noms de rues progressifs sans chevauchement (option désactivable),
  courbes de niveau, teinte altimétrique, **5 sources d’imagerie (+ Google Satellite en opt-in local-only) et une source dérivée `fusion` multi-sources / orthomosaïques locales** et **bassins versants HydroBASINS**,
  plus des couches optionnelles **Données Québec** (Cadastre, GRHQ, lits d’écoulement potentiels LiDAR).
  **Toponymie complète** OSM : 13 457 villes/villages/lieux-dits, 8 797 montagnes/collines, 61 557 lacs et 4 221 rivières
  (71 242 libellés d’eau), affichés progressivement sans chevauchement.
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

`data/` (≈ 550 Mo), `cache/` (cache local hors-ligne), `dist/`, `node_modules/` et `.venv/` sont **ignorés par Git** et générés localement.
Ne jamais committer `data/`, `cache/`, `dist/`, `.venv/`, `node_modules/`. **Exception encadrée** : les snapshots tiers de
`plugins/gods-eye-view/data/` (ODbL ; TeleGeography CC BY-NC-SA 3.0 non commercial) et `vendor/satellite.js` (MIT) sont
embarqués avec leurs licences/README ; ne pas en ajouter sans licence compatible et retirer TeleGeography pour un usage
commercial. Le dépôt est **public** : pas de secrets, de courriels personnels ni de données tierces. Respecter `DISCLAIMER.md`, `THIRD_PARTY_NOTICES.md`, `CONTRIBUTING.md` et `SECURITY.md` ; Google Satellite est **opt-in** (`optIn: true`, ignoré par le build standard), le serveur refuse les API cross-origin et n'émet pas de CORS `*`.

- Machine cible : station de travail Linux, 40 cœurs, 125 Go de RAM, **NVIDIA Quadro RTX 5000 16 Go**.
- Priorité : performance et qualité sur cette machine ; la portabilité n'est pas un objectif.
- Chrome/Chromium avec WebGL2 matériel est la cible ; les tests e2e utilisent `playwright-core` et `/usr/bin/google-chrome`.

## Commandes utiles

| Commande | Rôle |
|---|---|
| `npm test` | Tests unitaires Vitest (`tests/unit/*.test.ts`) |
| `npm run typecheck` | `tsc --noEmit` (inclut `tests/` et `src/plugin-api.ts`) |
| `npm run build` | Typecheck + bundle Vite dans `dist/` |
| `npm run test:e2e` | Smoke test complet sur le serveur de production (Chrome headless, 69 vérifications) |
| `npm run cache:stats` | Statistiques du cache local `cache/` (catégories, fichiers, taille) |
| `npm run cache:preload -- --preset <id> --dist <km> [--cadastre --grhq --lidar]` | Précharge une vue (imagerie HD, détail, couches, lots) dans `cache/` via le vrai client headless |
| `npm run cache:clear -- --yes` | Purge le cache local `cache/` |
| `npm run imagery:fuse -- ortho --bbox O,S,E,N [--sources esri] [--name nom] [--publish] [--repo ../hypermap-tiles --seasons real,summer,autumn,winter,spring]` | Assemble une orthomosaïque fine depuis les tuiles HD en cache (vignettage radial par tuile, recalage corrélation de phase, harmonisation couleur, nuages/raccords fondus) ; `--publish` alimente `cache/hd-tiles/fusion/` (source HD `fusion`) |
| `npm run imagery:fuse:selftest` | Autotest Python : vignettage synthétique, recalage sous-pixel, harmonisation couleur |
| `npm run sources:plan` | Audit de couverture HD + découverte STAC Sentinel-2/Sentinel-1 + cellules prioritaires + historique (`cache/source-plan/`) |
| `npm run annotations:plan` | File d’annotation/détection d’objets à reconstruire (cellules prioritaires + revues 3D) → `cache/annotation-queue/queue.json` |
| `npm run territory:build` | Hôpitaux OSM + découpages MERN + socio-économique MAMH + écoles MEQ/INSPQ → `data/territory/` |
| `npm run hrdem:fetch` | Extrait HRDEM LiDAR 1 m (DTM/DSM/nDSM/normales) Montréal → `data/hrdem/` |
| `npm run hrdem:refine` | Raffine hauteurs 3D arbres/bâtiments via nDSM HRDEM |
| `npm run data:3d` | Reconstruit `data/3d-model/` : végétation 3D multi-sources + couleurs toiture/façade des bâtiments 3D |
| `npm run ai:detect` | Segmentation SegFormer + profondeur Depth Anything V2 + détection Grounding DINO (GPU 1) → `cache/ai/detections/`, `data/3d-model/ai-detections.json` |
| `npm run ai:refine3d` | Filtre la végétation 3D par masque IA/profondeur, confiance fusionnée → `data/3d-model/vegetation.json` |
| `npm run ai:season` | Synthèse saisonnière SD-Turbo img2img (automne/hiver/printemps simulés) → `cache/ai/seasonal/` + tuiles z16–z17 |
| `npm run ai:all` | Enchaîne `ai:detect`, `ai:refine3d`, `ai:season` |
| `npm run season:model` | Construit le cache de modèle de scène multi-années `cache/season-model/` (20 canaux par cellule) pour la future reconstitution saisonnière IA |
| `npm run data:lake-altitudes` | Enrichit `data/labels/toponyms.json` avec l’altitude `altM` des lacs (OSM `ele` ou MNT local) |
| `npm run data:build` | Reconstruit toutes les données (scripts Python + Node, tuiles en cache ; inclut rues z12, toponymie, rails, lignes électriques) |
| `npm run data:build -- railways bridges power` | Reconstruit les packs rails (`railways.json`), l’inventaire des ponts (`bridges.json`) et les lignes électriques (`power-lines.json`, Overpass) |
| `npm run data:build -- manifest verify` | Réécrit seulement le manifeste puis vérifie les données |
| `npm run benchmark` | Mesures FPS/triangles sur plusieurs résolutions et vues |
| `npm run screenshots` | Régénère `docs/screenshots/*.jpg` depuis le build de production |

## Architecture

```
src/
  main.ts                  point d'entrée : manifeste → Store → Renderer → PluginHost → AppUI → boucle
  plugin-api.ts            contrat public des plugins (API, contrôles, overlays, commandes, sources)
  types.ts                 types partagés + DEFAULT_STATE
  core/                    store réactif, PluginHost, caméra orbitale, maths matricielles, permalien (permalink.ts), registre des calques/modules/groupes + interrupteurs maîtres (layers.ts), échelle d’exagération (exag-scale.ts — 5× au centre, défaut 3×)
  engine/renderer.ts       WebGL2, boucle, LOD vectoriel, picking, entrées, résolution adaptative
  engine/gl.ts             compilation shaders, textures, blending, direction du soleil
  layers/terrain-layer.ts  heightmap GPU R16F + normales RG8 + imagerie + bassin + masque d'eau ; quadtree LOD
  layers/vector-layer.ts   rivières, routes, frontières (rubans GPU par zoom)
  layers/basin-layer.ts    contours des bassins (le remplissage est peint par le shader du terrain)
  layers/overlay-layer.ts  couches optionnelles WMS/ArcGIS (Cadastre, GRHQ, LiDAR) : textures drapées + cache client
  layers/hd-imagery-layer.ts  tuiles natives HD Google (z20) / Esri (z19) / EOX (z14) / HyperMap Master (z20 composite) en mosaïque Web Mercator, overlay sous les couches DQ
  layers/detail-layer.ts   détail z12–z14 (rues, rails, sentiers, ruisseaux, eau earcut, bâtiments 3D, libellés) en GPU
  layers/networks-layer.ts rails régionaux + lignes électriques (transport + distribution cellulisée) drapés
  layers/vegetation-layer.ts  arbres 3D instanciés (feuillus/conifères) reconstitués multi-sources, raffinés par IA (SegFormer + profondeur)
scripts/ai/              run_detection.py (SegFormer/Depth/Grounding DINO), refine_vegetation.py, seasonal_synthesis.py (SD-Turbo), requirements.txt
  overlays/                OverlayManager (canvas 2D) + BuiltinOverlay (villes, montagnes/collines, eau, bassins, rues)
  sources/                 chargement HTTP, parseur HMPK, Heightfield (échantillonnage + raycast), index bassins
  overlays/                OverlayManager + BuiltinOverlay (libellés + pastilles de signets)
  plugins/territory.ts     module Territoire : hôpitaux, découpages administratifs, socio-économique, écoles, fiche au clic
  plugins/builtins.ts      8 plugins intégrés (altimétrie, hydrographie, voirie, réseaux/bâtiments 3D, territoire, repères, navigation, données Québec)
  ui/app-ui.ts             DOM : HUD, préréglages, contrôles, recherche intelligente, cache, fiche de lot, aide
plugins/                   plugins externes (sunlight, graticule, minimap, gods-eye-view + data licenciées + licenses.json/features.json, realtyapi)
config/region.json         emprise, résolutions, zooms, préréglages caméra
config/basins-*.json       palette et noms des bassins
scripts/                   pipeline de données (fetch-toponyms.mjs, data/fuse_imagery.py, data/build_season_model.py), e2e, benchmark, captures
server/index.mjs           serveur local de production (statiques, gzip, Range, /api/plugins, /api/overlay*, /api/health)
server/overlay-proxy.mjs   WMS/ArcGIS (Cadastre 2048 px, GRHQ, LiDAR) + tuiles HD (Google z20, Esri z19, EOX z14) + fiche lot /api/cadastre/lot ; cache via cache-store
server/cache-store.mjs     racine du cache local (cache/ ou HYPERMAP_CACHE_DIR), statistiques /api/cache/stats
server/search-proxy.mjs    index local (toponymie/rues) + adresses Nominatim en cache, /api/search ; UA GitHub (pas de courriel)
server/gev-proxy.mjs       proxy God's Eye View (/api/gev/{flights,mil,quakes,satellites,fires}) + cache cache/gev
server/realty-proxy.mjs    proxy RealtyAPI (/api/realty/{status,search,details}) ; clé serveur, cache cache/realty
server/config-proxy.mjs    clés API (GET/POST /api/config/keys) : statuts seulement, écriture .env atomique 0600
server/bookmarks.mjs       signets locaux (/api/bookmarks CRUD/listes), import Google Takeout JSON/KML/CSV, export KML/GeoJSON/CSV ; stockage cache/bookmarks/
server/env.mjs             chargement local de .env (ignoré, valeurs jamais journalisées) ; .env.example fourni
scripts/cache.mjs          CLI cache:stats / cache:preload (Chrome headless) / cache:clear
server/detail-proxy.mjs    tuiles OpenFreeMap z12–z14 → rues, rails, sentiers, ruisseaux, eau, bâtiments 3D, libellés (/api/detail)
data/                      données de base locales, généré, ignoré par Git
cache/                     cache local hors-ligne (hd-tiles, fusion-quadtree, overlays, detail, lots, search, gev, realty, season-model, source-plan, annotation-queue, bookmarks, ai, territory, hrdem), ignoré par Git
```

### Invariants et pièges à connaître

- **Coordonnées** : projection équirectangulaire locale. `x = (lon - west) * kLon`, `y = (lat - south) * kLat`, en km ;
  hauteur GPU en km = `altitude_m / 1000 * exaggeration`. Le MNT et toutes les textures sont stockés avec la **ligne 0 = sud**
  (v=0 au sud) ; l'imagerie JPEG est retournée en conséquence dans `build-imagery.py`, et `UNPACK_FLIP_Y_WEBGL` reste `false`.
- **Rapport d’aspect des images WMS/ArcGIS** : `imageSizeFor(bbox, maxDim)` calcule les dimensions dans le rapport
  d’aspect **en degrés** de la bbox (et non en km). Les services ArcGIS `export` ajustent l’emprise (`adjustAspectRatio`)
  pour conserver l’aspect de l’image : demander un `size` au rapport km (≈ 1,47× différent en degrés au Québec) étirait
  le cadastre de ~40 % et décalait l’imagerie HD de ~20 %. Toute image EPSG:4326 drapée linéairement dans le repère
  équirectangulaire doit garder l’aspect en degrés.
- **MNT** : `data/dem/height.f16` est du float16 brut (W×H×2 octets), pas du float32. `normal.bin` est RG8 (2 octets/texel).
- **Eau** : au niveau régional, il n'y a **pas** de géométrie d'eau : `data/raster/water-mask.png` (8192×4096) est
  rasterisé depuis les polygones OpenMapTiles z11 (`scripts/data/build-watermask.py`) et appliqué dans le fragment shader
  du terrain (surfaces planes, pas d'artefacts de tuiles). À zoom rapproché (≤ 30 km), `DetailLayer` ajoute des
  polygones d'eau z12–z14 triangulés (earcut) drapés sur le MNT, sauf si GRHQ/LiDAR (couches officielles) est actif.
- **Bassins** : `basin-colors.png` (4096×2048, RGBA) est peint dans le shader du terrain ; `basins.hmpk` ne contient que
  les contours (densifiés ≤ 4 km). Les remplissages ne sont plus des maillages GPU.
- **Zoom extrême, mosaïques HD et occlusion 3D** : `config/region.json` `camera.minDistanceKm = 0.1` (plan proche
  caméra abaissé à 0,002 km dans `Camera.pose()`). `HdImageryLayer` : budget normal 320 tuiles/6144 px, budget étendu
  600 tuiles/8192 px choisi seulement si la largeur de mosaïque normale < `targetPx` (largeur CSS × DPR plafonnée 8192) ;
  mémoire LRU 54 Mpx ; réutilisation d'une mosaïque couvrant la vue visible même plus détaillée que la grille
  théorique ; Cache Storage `hypermap-hd-v1`. Le shader du terrain échantillonne la mosaïque HD avec un Mercator
  normalisé local (`dLat`, `cos(latMid)`) — ne pas revenir à `merc - uHdMerc` (annulation float32 → blocs z18–z20).
  Largeurs de rubans détaillées/réseaux réduites à très courte distance. Occlusion : ombres portées du relief par
  marche d'horizon (7 échantillons vers le soleil), assombrissement des pentes rasantes, occlusion de contact et
  contour de silhouette des bâtiments (shader `BUILDING_FRAGMENT`). Vérifier 60 FPS et l'absence de crénelage à
  `dist=0.12` (Google z20) et aux vues montagneuses.
- **Occlusion terrain (libellés 2D et géométrie 3D)** : `Renderer` expose `ProjectedPoint.occluded` (`src/engine/renderer.ts`, test de ligne de vue MNT sur 16 échantillons, désactivé au-delà de pitch 58°) ; `BuiltinOverlay` masque les libellés villes/montagnes/eau/bassins/rues dont le point est caché par le relief (le repère de recherche reste visible). Les shaders de fragments 3D (`DetailLayer` rubans/eau/bâtiments, `NetworksLayer`, `VectorLayer`, `BasinLayer`) importent `TERRAIN_OCCLUSION_FRAGMENT` (`src/layers/terrain-occlusion.ts`) qui échantillonne le MNT le long du rayon caméra→fragment (12 pas) et `discard` si le relief dépasse le rayon : cela masque les rubans/objets situés derrière une crête (maillage LOD, lift des ponts, précision de profondeur) sans cacher les ponts réellement visibles au-dessus de la silhouette. Ne pas retirer ces tests sans vérifier la vue `lon=-73.1482&lat=45.52961&dist=0.1&yaw=-24.6&pitch=8` et les FPS (60 FPS en 1600×1000, 4K ≈ 41 FPS headless).
- **Ponts et soulèvements (lifts)** : `scripts/fetch-bridges.mjs` extrait les ponts `brunnel=bridge` des tuiles z11 →
  `data/vectors/bridges.json` (4 113 tabliers : 652 routiers, 3 461 ferroviaires, 544 km ; manifest.bridges) ; `NetworksLayer`
  les dessine surélevés (~6,5 m) et `DetailLayer` extrait les ponts z12–z14 dans `data.bridges` (clés `road:…`/`rail:…`,
  `bridgeLines`, tabliers surélevés ~6 m, rampes aux approches). Les **lifts** ont été fortement réduits (avant : 22–160 m
  pour routes/rivières/rails/bassins/eau, ce qui faisait flotter les objets) : `DetailLayer` ~0,7 m max au plus près,
  `VectorLayer`/`BasinLayer`/`NetworksLayer` 0,5–0,6 m au plus près et quelques m seulement au loin, bâtiments ~0,1 m,
  eau ~0,35 m. Ne pas réintroduire de gros lifts : les ponts ont leur surélévation dédiée ; vérifier 60 FPS et
  l’absence de z-fighting. Les routes/rails normaux ne doivent pas être classés `bridge` (clés de `result.roads` : classe
  seule ; `result.bridges` : préfixe `road:`/`rail:`).
- **Menu des clés API (🔑)** : `server/config-proxy.mjs` expose `GET /api/config/keys` (statuts/source, jamais les
  valeurs) et `POST /api/config/keys {id,value}` (liste blanche `REALTYAPI_KEY`, `FIRMS_MAP_KEY` ; valeur vide = efface ;
  corps ≤ 8 Ko ; cross-origin refusé). Écriture atomique dans `.env` (ignoré par Git, permissions 600) + `process.env`
  immédiat ; le plugin RealtyAPI écoute `hypermap:keys-updated` pour rafraîchir son statut. L’UI (`#btn-keys`,
  `#keys-panel`, `AppUI` `openKeysPanel/saveApiKey/clearApiKey`) n’affiche que des champs masqués vides et des statuts.
  Ne jamais exposer une clé via l’API, les logs ou le DOM prérempli.
- **Rails, lignes électriques, bâtiments 3D** : `NetworksLayer` charge `manifest.railways` et `manifest.powerLines`
  (packs OpenMapTiles/OSM/Overpass ; `scripts/fetch-railways.mjs`, `scripts/fetch-power-lines.mjs`). Format de sommet :
  **4 floats = 16 octets** (uv2 + offset2) — ne pas remettre un stride erroné (cela produit des triangles géants et
  chute les FPS). Les lignes de distribution (`minor_line`) sont partitionnées en cellules de 0,5° et dessinées seulement
  si la cellule intersecte l'emprise visible sous 48 km ; les lignes de transport (`line`) restent visibles à toutes
  échelles. `DetailLayer` extrait aussi rails/sentiers/ferries/quais z12–z14 (les trottoirs `footway` sont exclus : trop
  denses) et les **bâtiments 3D** z14 (`render_height`, murs+toiture, shader avec éclairage/fog, depthMask avant les
  lignes transparentes). Les multipolygones `building` aberrants (> 24 anneaux ou > 600 points) sont filtrés côté serveur
  et client, contours plafonnés ~100–120 sommets, max 12 000 bâtiments / 520 000 sommets. Contrôles du plugin intégré
  `networks` : `railways`, `powerLines`, `paths`, `buildings3d` (tous `true` par défaut, permalien générique). Vérifier
  60 FPS après toute modification (`scripts/e2e-smoke.mjs`, debug FPS).
- **Plugin God's Eye View** : `plugins/gods-eye-view/` (externe, chargé à chaud) expose 8 toggles (`gevFlights`,
  `gevMilitary`, `gevQuakes`, `gevSatellites`, `gevFires`, `gevDatacenters`, `gevDams`, `gevCables`), un bouton
  d'ouverture du panneau ⚖ et une note ; overlay `gods-eye-view-overlay` (zIndex 18). Les données live passent par
  `server/gev-proxy.mjs` (`/api/gev/*`, cache disque+``cache/gev/`` pour vols/militaires/séismes/satellites/feux + mémoire,
  repli stale/`offline=1` sans appel amont, UA GitHub, FIRMS seulement si `FIRMS_MAP_KEY` côté serveur) ; le plugin
  ajoute `offline=1` hors-ligne et n'efface pas les données en cas d'erreur ; les snapshots `plugins/gods-eye-view/data/` (datacenters/dams ODbL, câbles TeleGeography CC BY-NC-SA
  3.0 **non commercial**) sont chargés paresseusement. `vendor/satellite.es.js` (MIT) propage les TLE. Le registre
  `licenses.json` (61 entrées) et le catalogue `features.json` (22 fonctionnalités, statut porté/non porté) alimentent
  le panneau `#licenses-panel` (bouton `#btn-licenses`, événement `hypermap:open-licenses`) ; le registre complet est
  aussi dans `docs/GODS_EYE_VIEW_DATA_SOURCES.md` et `THIRD_PARTY_NOTICES.md`. Toute nouvelle source doit être ajoutée à
  ces fichiers et à `licenses.json`. Ne pas prétendre que les fonctions non portées (Cesium/Google Photorealistic 3D,
  CCTV, voix/OpenAI, transit, etc.) le sont.
- **Plugin RealtyAPI** : `plugins/realtyapi/` (externe) expose 8 contrôles (activation, source Centris.ca/Realtor.ca,
  transaction, type, chambres, prix max, rafraîchir, note — pas de curseur de rayon, rayon déduit de la vue), un overlay `realtyapi-overlay` (pastilles de prix,
  max 80, clic via événement `hypermap:map-click` émis par `Renderer` avec `{lon,lat,x,y}`) et une fiche modale
  plugin-owned. Le secret `REALTYAPI_KEY` (ou `REALTY_API_KEY`) est lu côté serveur via `server/env.mjs`/`.env` ignoré par
  Git, envoyé uniquement dans l'en-tête `x-realtyapi-key` vers `centris.realtyapi.io` / `realtorca.realtyapi.io` ; ne
  jamais l'exposer au client, le journaliser ou le mettre en cache. `/api/realty/status` n'expose que `configured` ;
  `/search` (1 crédit) et `/details` (1 crédit) valident les paramètres, normalisent les réponses variables
  (`normalizeRealtySearch/normalizeRealtyListing`) et mettent en cache `cache/realty/` **6 h** (recherche, `REALTYAPI_SEARCH_TTL_MIN`)
  / **7 jours** (détails, `REALTYAPI_DETAIL_TTL_HOURS`) ; `refresh=1` force un appel ; `offline=1` sert immédiatement le
  cache disque même périmé sans appel amont (503 rapide si absent). En cas d'erreur amont, `cachedCall` renvoie le cache
  disque (stale) sauf 401/no_key. Le plugin passe `offline=1` quand `navigator.onLine === false` et conserve le dernier
  résultat affiché ; les recherches sont arrondies (cible 0,01°, rayon 1 km) pour mutualiser le cache. **Realtor.ca** renvoie les coordonnées dans chaque résultat de recherche
  (`address.latitude/longitude`, champs `building.*`, `priceUnformatted`, `agents`) ; **Centris.ca** ne renvoie pas
  de coordonnées dans `/search` : le serveur enrichit les `CENTRIS_ENRICH_MAX = 6` premières annonces via
  `/details/byid` (1 crédit chacune, cache détails partagé, 3 workers) puis filtre celles restées sans position. Le
  plugin demande `resultCount=6` pour Centris et 100 pour Realtor.ca, arrondit la cible à 0,01° et le rayon à 1 km
  (signature de requête) pour limiter les crédits. Sans clé : 503 `{noKey:true}` avant tout appel amont. Ne pas ajouter de
  requête amont sans cache/validation ; respecter les conditions RealtyAPI (pas de revente/redistribution de l'accès).
- **Fusion d’imagerie, homogénéisation et dépôt privé de tuiles** : `scripts/data/fuse_imagery.py` (importé par
  `build-imagery.py`) fournit `base` (fusion des mosaïques `data/raster/imagery-*.jpg` → `imagery-fusion.jpg/.json`,
  source dérivée `fusion` déclarée `derived: true` dans `config/region.json`, reconstruite en fin d’étape imagery ou via
  `data:imagery -- fusion`, jamais téléchargée) et `ortho` (assemblage des tuiles HD en cache → `data/ortho/<nom>.jpg`
  + `.jgw` + `.json`). **Métadonnées inférées par contenu** (`infer_tile_metadata`) : luminance/contraste/saturation,
  verdure, dominante chaude, netteté, nébulosité, cast, palette et saison probable (pas de date/EXIF dans les tuiles).
  **Homogénéisation** : vignettage radial par tuile (garde-fous : ajustement robuste plan+d·r², seuil d < −0,035,
  symétrie ≥6/8 secteurs, correction plafonnée |d|≤0,22, force 0,85, gain 0,55–1,35) ; puis **gain de luminance
  achromatique uniquement** (champ cible lissé, borné 0,90–1,12) + lissage des joints 3 px ; **ne jamais appliquer de
  gain RVB par tuile** (le contenu dominant d’une tuile colorait les bâtiments → artefacts magenta/verts) ;
  harmonisation inter-sources p10/p50/p90, recalage corrélation de phase (>4,5 et ≤16 px), nuages = clair+peu saturé+
  faible texture, sélection par pixel et fondu. Projection EPSG:3857 ou `epsg4326`.
  **Dépôt privé distinct** : `stephanedenis/hypermap-tiles` (privé, local `../hypermap-tiles`, surcharge
  `HYPERMAP_TILES_REPO`), créé via `gh repo create --private` ; ne contient que les **feuilles fines** multi-saisons
  (`tiles/<saison>/<z>/<x>_<y>.jpg` real/summer/autumn/winter/spring), `metadata/<z>/<x>_<y>.json` (métadonnées
  inférées) et `index.json` / `seasons/<saison>.json`. **Aucune tuile Google** dans ce dépôt (Google local uniquement,
  jamais poussé) ; dépôt strictement privé/non redistribuable (NOTICE.md). `server/fusion-tiles.mjs` sert les feuilles
  et **reconstruit dynamiquement les parents du quadtree** depuis leurs 4 enfants via `scripts/lib/quadtree_tile.py`
  (cache mémoire + `cache/fusion-quadtree/<saison>/<z>/`), repli Esri si un enfant manque ; routes
  `/api/imagery-tile/fusion[-<saison>]/<z>/<x>/<y>` (HD_TILE_SOURCES locales, maxZoom 19) et `/api/fusion-tiles/info`
  (dispatch `/api/fusion-tiles` ajouté dans `server/index.mjs`). `--publish` écrit aussi les tuiles réelles dans
  `cache/hd-tiles/fusion/<z>/` (legacy). Photogrammétrie : voir `docs/IMAGERY_FUSION.md` (pas de stéréo dans les
  orthophotos actuelles ; pistes HRDEM/LiDAR, drone SfM, stéréo satellite). `build-imagery.py` garde `derived` hors de
  la liste des sources téléchargées et conserve l’ordre du manifeste (`all_sources`). `npm run imagery:fuse:selftest`
  doit passer ; ne pas mettre de données dérivées dans le dépôt public.
- **Source HyperMap Master (paramétrable)** : source dérivée `hypermap` (alias de `fusion` dans `config/region.json`, bitmap `imagery-fusion.jpg`) + route `/api/imagery-tile/hypermap/<z>/<x>/<y>` (maxZoom 20) dans `server/overlay-proxy.mjs` : dépôt privé `real` → cache local Google (jamais d'appel Google pour cette source) → Esri → repli z20 quadrant Esri z19 agrandi (`scripts/lib/upscale_tile_quadrant.py`, cache `cache/hd-tiles/hypermap/`) ; rehaussement shader terrain `uMaster*` (`masterProfile` natural/ultra/analytic/custom, `masterSharpness`, `masterContrast`, `masterSaturation`) et contrôles dans *Altimétrie* (67 contrôles au total). Provenance : `GET /api/hypermap/master/info` (`masterProvenance`) compte les tuiles par origine (repo/google-local/esri/esri-upscaled), 20 dernières et politique ; persistée dans `cache/hd-tiles/hypermap/provenance.json` (débounce 400 ms). Doc : `docs/HYPERMAP_MASTER.md`. Ne pas ajouter d'appel Google amont dans cette source ; conserver le repli Esri et les limites de résolution.
- **Imagerie multi-sources** : `manifest.imagery.sources` liste 5 mosaïques par défaut (`esri`, `s2cloudless-2025`,
  `s2cloudless-2020`, `gibs`, `usgs`) + `google` en opt-in local + `fusion` dérivée locale (conditions Google Maps, ne pas redistribuer, tuiles
  natives jusqu’à z20, `optIn: true` dans `config/region.json`). `TerrainLayer` garde un cache `Map<id, WebGLTexture>` ; `state.imagerySource`
  sélectionne la texture active, `Renderer.ensureImagerySource()` charge la nouvelle source sans bloquer l'ancienne.
  Les tuiles EOX sans données et les tuiles USGS hors États-Unis sont remplacées par Esri dans `build-imagery.py`.
- **Couches optionnelles Données Québec** : `server/overlay-proxy.mjs` construit les requêtes amont (WMS 1.1.1
  `EPSG:4326` pour GRHQ/LiDAR, ArcGIS `export` pour le Cadastre 2048 px), met en cache dans
  `cache/overlays/<id>/<sha1>.png` (via `cacheDir`) et sert `/api/overlay/<id>?bbox=...`. Le client (`DynamicOverlayLayer`) ne demande
  une image que lorsque la caméra est stable et que la vue sort de l'emprise couverte ; `TerrainLayer` échantillonne
  jusqu'à 3 textures overlay (unités 5–7, `uOverlayRect*` en UV, `uOverlayAlpha*`) **puis** une texture HD (unité 8,
  `uHdImagery`/`uHdRect`/`uHdAlpha`). **Ne pas factoriser les fusions d'overlays dans une fonction GLSL avec paramètres
  `sampler2D` + `inout`** : ANGLE a produit un shader qui masquait le cadastre dès que l'imagerie HD était active ; les
  fusions sont explicites dans le shader (HD → overlay0 → overlay1 → overlay2) et un test de pixels e2e le vérifie.
  Contraintes des services : Cadastre ≤ 7,5 km (carré ±3,6 km), LiDAR ≤ 32 km (carré ±21 km, couverture partielle),
  GRHQ ≤ 450 km (emprise visible + 18 %). Les couches sont désactivées par défaut et nécessitent Internet au premier
  affichage (puis cache). Le service Cadastre ne renvoie que des limites (remplissage transparent, largeur 0,7 pt) ;
  `refineCadastreImage()` (overlay-layer) les recolore en cyan clair (alpha d’origine) pour qu’elles restent lisibles sur
  l’orthophoto, et l’opacité par défaut est 0,7. Un export 4096 px a été testé mais le service met ~65 s : rester à 2048 px.
- **Imagerie HD (tuiles natives)** : `HdImageryLayer` télécharge des tuiles Web Mercator via
  `/api/imagery-tile/<source>/<z>/<x>/<y>` quand `state.imagery && state.hdImagery`, que la source est `google` (z20),
  `esri` (z19), `s2cloudless-2025` ou `s2cloudless-2020` (z14), et que la caméra est à ≤ 140 km. Le zoom est le plus
  élevé possible sous budget normal 320 tuiles / 6144 px, étendu 600 tuiles / 8192 px si nécessaire pour atteindre
  `targetPx` (largeur CSS × DPR plafonnée 8192) ; voir l’invariant « Zoom extrême » pour le cache LRU 54 Mpx, Cache
  Storage et l’échantillonnage Mercator local. Chaque mosaïque est assemblée dans un canvas puis uploadée ; ne pas
  relancer de requête à chaque frame pendant le chargement (`loadingSig`/`loadingSource`/AbortController). Le budget
  normal ~300 tuiles donne z16 aux zooms rapprochés ; le budget étendu ne s’active que sur écran haute résolution.
  `/api/imagery-hd/<source>` (export EPSG:4326 2048 px) reste pour compatibilité/tests. La bascule `hdImagery` est
  découplée de `imagery` et des couches Données Québec.
- **Détail vectoriel z12–z14** : `Renderer.detailRequestFor()` choisit z14 (≤ 5,5 km), z13 (≤ 14 km) ou z12 (≤ 30 km),
  avec une emprise carrée autour de la cible, élargie au rectangle visible si la vue est rasante et plafonnée à 81
  tuiles (`cache/detail/z12..z14` ; z6–z11 restent le cache de build `data/cache/vector`). `DetailLayer` construit des rubans GPU (rues + ruisseaux) et des polygones d'eau
  triangulés avec **earcut**, drapés sur le terrain. Quand `state.grhq` ou `state.lidar` est actif, les ruisseaux et
  polygones d'eau OSM détaillés sont masqués (les couches officielles peintes dans le shader du terrain priment) ; la
  voirie statique z11 n'est masquée que si le détail couvre toute la vue (`detailCoversView`). Les noms de rues et d'eau
  du détail sont fournis à `BuiltinOverlay`, **après** le placement des villes/villages (priorité absolue des villes).
- **Toponymie complète** : `scripts/fetch-toponyms.mjs` (Overpass, cache brut `data/cache/toponyms/`) écrit
  `data/labels/toponyms.json` (listes `places`, `peaks`, `water` déjà triées par priorité ; ~11 Mo, `altM` sur les lacs). Le renderer le
  charge via `manifest.toponyms` et expose `getToponymPlaces/getToponymPeaks/getWaterLabels` à `BuiltinOverlay`.
  Ordre de priorité de placement : villes/villages → montagnes/collines → lacs/rivières → bassins → rues. Affichage
  progressif : villes (city/town tous zooms, village z≥9, hamlet z≥10, locality/isolated z≥11), montagnes (seuils
  d’altitude à z≤9, toutes à z≥10), eau (seuil de score décroissant avec la distance ; passes séparées lacs puis
  rivières ; étangs/ruisseaux en vue rapprochée). Pour tenir 60 FPS, le rendu utilise `frame.visibleBBox` (cache ~450 ms
  dans `buildOverlayFrame`) et des plafonds/tentatives (220 villes, 140 montagnes, 180 eaux) ; ne pas retirer ces
  garde-fous sans mesurer les FPS. Les noms d’eau du détail z12–z14 ne sont ajoutés qu’en dernier (ruisseaux locaux).
  Contrôles : `places/places`, `places/peaks` (« Montagnes et collines »), `hydrography/waterNames` (« Noms de lacs et
  rivières »), `hydrography/lakeAltitudes` (« Altitudes des lacs », défaut `false`). **Altitudes des lacs** :
  `scripts/lib/lake-altitudes.mjs` (importé par `fetch-toponyms.mjs`, CLI `npm run data:lake-altitudes`) ajoute
  `altM` (entier mètres) aux lacs/réservoirs/étangs (`kind !== 'river'`) : priorité au tag OSM `ele` du cache Overpass
  (`data/cache/toponyms/lakes.json`), sinon échantillonnage 5×5 du MNT local au 25e percentile (précision indicative
  ±10–30 m). `BuiltinOverlay` affiche `≈ N m` en petits caractères sous le nom quand l’option est active, réserve la
  boîte correspondante et incrémente `waterAltitudesPlaced` ; les rivières/ruisseaux n’affichent pas d’altitude. Le
  permalien encode `lakeAltitudes` comme booléen générique. Ne pas rendre cette option active par défaut. La toponymie OSM est complète pour ce qui est nommé dans OSM, pas la toponymie officielle du Québec.
- **Bâtiments 3D colorés** : `scripts/data/build_3d_buildings.mjs` (extrait les empreintes/hauteurs OSM z14 via `handleDetailApi` avec un cache PBF local, sans serveur) + `scripts/data/sample_building_colors.py` (échantillonne dans l'orthomosaïque fusionnée la couleur médiane de toiture et façade par bâtiment) → `data/3d-model/buildings.json` (local, ignoré par Git ; 141 bâtiments sur la zone Montréal centre). `DetailLayer.setBuildingColors()` charge ce modèle via `Renderer.init` et applique un attribut `aColor` (10 floats/sommet : uv2, normale3, hauteur1, teinte1, couleur3) ; repli procédural si absent. Ne pas publier ces couleurs dérivées de Google local ; ne pas casser le format 10 floats.\n- **Végétation 3D reconstituée** : `scripts/data/build_3d_model.py` (`npm run data:3d`) croise l'orthomosaïque fusionnée `data/ortho/montreal-centre.jpg`, le modèle de scène `cache/season-model/season-model.npz` (ligne 0 = sud) et le MNT pour écrire `data/3d-model/vegetation.json` (instances d'arbres lon/lat, hauteur, rayon, port feuillu/conifère, confiance, rang ; sortie locale ignorée par Git, heuristique étiquetée, aucune génération IA). Couche `src/layers/vegetation-layer.ts` : billboards WebGL instanciés, hauteur sur le MNT GPU, occlusion terrain, dessin ≤ 32 km, contrôle `vegetation3d` + curseurs `treeHeightScale` (0,6–1,6×) et `treeDensity` (0–1) dans le plugin réseaux, opacité de calque `vegetationOpacity`. Calque `vegetation` dans le registre (stade WebGL, entre `detail` et `networks`). Ne pas publier la sortie (dérivée de Google local) ; tester FPS et vue Montréal `lon=-73.568&lat=45.4933&dist=0.7&yaw=25&pitch=35`.\n- **Calques, ordre de superposition et opacités** : registre unique `src/core/layers.ts` (`LAYERS`,
  `DEFAULT_LAYER_ORDER`, `parseLayerOrder`, `moveLayerInStage`, `moveLayerRelative`, `overlayIdToLayerId`,
  `layerOpacity`) et spécification `docs/LAYERS.md`. Stades : `terrain` (surimpressions du shader, ordre fixe :
  HD → Cadastre → GRHQ → LiDAR, opacité seule), `webgl` (6 passes réordonnables : bassins → voirie régionale →
  détail/bâtiments → végétation 3D → réseaux → frontières), `overlay2d` (graticule → libellés → God’s Eye → Realty → mini-carte).
  L’état `layerOrder` (bas → haut, séparé par virgules) est réordonnable uniquement dans un même stade via
  `moveLayerInStage`/`moveLayerRelative` ; `OverlayManager.draw(frame, order, opacities)` applique l’ordre et
  `ctx.globalAlpha` ; `Renderer.tick` trie les passes WebGL par rang et passe `layerOpacity(state,id)` à
  `BasinLayer.drawOutline`, `VectorLayer.drawRivers/drawRoads/drawBoundaries`, `DetailLayer.draw` (alpha des
  rubans/eau + `uOpacity` bâtiments/eau), `NetworksLayer.draw` ; `TerrainLayer` applique `hdOpacity` à `uHdAlpha`.
  Clés d’opacité : `hdOpacity`, `cadastreOpacity`, `grhqOpacity`, `lidarOpacity`, `basinsOpacity`, `vectorsOpacity`,
  `detailOpacity`, `vegetationOpacity`, `networksOpacity`, `boundariesOpacity`, `graticuleOpacity`, `labelsOpacity`, `godsEyeOpacity`,
  `realtyOpacity`, `minimapOpacity` (tous défaut 1 sauf cadastre 0,70/GRHQ 0,82/LiDAR 0,90). Calques distribués par module : registre `LAYER_GROUPS` (`socle`, `scene`, `habillage`) et `LAYER_MODULES`
  (`moduleId` sur chaque `LayerSpec`, `LAYER_BY_MODULE`, `moduleGroup`, `moduleHasLayers`) ; chaque module porte ses
  propres lignes de calques (`#plugin-controls` : `AppUI.renderControls/buildLayerRow/buildMasterSwitch/syncLayerPanel`)
  et un interrupteur maître, chaque groupe un interrupteur maître. État `mutedModules`/`mutedGroups` (listes string
  pour le permalien) + `effectiveLayerOpacity(state,id)` utilisé par `Renderer`, `TerrainLayer` (HD) et les overlays
  Données Québec ; couper un module/groupe conserve les opacités individuelles. `#layer-toolbar`/`#layer-reset`
  remplace l’ancien `#layer-panel`; boutons ↑/↓ et glisser-déposer restent intra-stade (ordre global). `tests/unit/layers.test.ts` et le contrôle e2e « Calques & transparence » valident le tout ; ne pas
  casser le contrat de stade (fond toujours dessous, 2D toujours dessus).
- **Approvisionnement images et détection d’objets** : `scripts/data/plan_sources.py` (`npm run sources:plan`)
  écrit `cache/source-plan/{plan,sentinel2-scenes,sentinel1-scenes,priority}.json` + `history.jsonl` : audit de
  couverture HD z≥16 (grille 64×32), dépôt privé, mosaïques, modèle de scène, modèles 3D locaux ; découverte STAC
  légère (métadonnées seulement, Planetary Computer Sentinel-2 L2A 24 mois nuages <25 % avec date/heure/soleil et
  Sentinel-1 RTC 120 jours) ; file `priorityCells` (12 cellules hors couverture classées par signaux urbain/végétation/
  changement/eau avec sources et actions) ; priorités de détection par classe ; historique 200 entrées. `scripts/data/build_annotation_queue.py` (`npm run annotations:plan`) écrit `cache/annotation-queue/queue.json` (44 tâches : cellules acquisition+annotation, annotation bâti/voirie/canopée/changements, revues 3D ; cibles d'objets et sources suggérées) pour la boucle d'apprentissage actif/détection. Catalogue des sources ouvertes/commerciales, droits, cadence, boucle d’acquisition continue,
  cibles/modèles de détection et garde-fous : `docs/SOURCE_STRATEGY.md`. Ne jamais télécharger massivement sans
  accord ni publier Google/données tierces ; cache `source-plan` ignoré par Git.
- **Saisonnalité : reconstitution IA (pas un filtre)** : le filtre saisonnier par shader (`season`, `uSeason`,
  contrôle `altimetry/season`, captures automne/hiver) a été **retiré** ; ne pas le réintroduire comme
  « apparence saisonnière ». La cible est une reconstitution IA multi-sources/multi-années décrite dans
  `docs/SEASONAL_AI.md` (recherche MSFS : extrapolation IA type Blackshark, lissage des ruptures de couleur entre
  bandes, tuiles annotées pour l’apprentissage, génération de détail, LOD/atmosphère). Cache de modèle riche livré :
  `npm run season:model` (`scripts/data/build_season_model.py`) → `cache/season-model/season-model.npz` (grille
  1024×512, 20 canaux float16 : verdure/luminance 2020/2025/GIBS/Esri/Google local, deltas inter-annuels,
  végétation, urbain, neige, eau, altitude, pente, canopée, confiance) + `index.json` (sources datées/non datées,
  avertissements). Les variantes `summer/autumn/winter/spring` du dépôt privé sont des placeholders techniques, pas
  une reconstitution IA ; aucune sortie IA ne doit être présentée comme réelle, pas de Google dans le dépôt privé ni
  dans un jeu d’entraînement redistribué. Matériel : 2 × RTX 5000 16 Go, 2 × Xeon 40 threads, 125 Go RAM, PyTorch
  CUDA. Chaîne IA locale installée sans sudo dans `.venv` (diffusers 0.44, transformers 5.27, accelerate 1.16, onnxruntime,
  opencv) avec modèles ouverts en cache HF : SegFormer b0 ADE20k, Depth Anything V2 Small, Grounding DINO tiny, SD-Turbo
  fp16. `npm run ai:detect` → `cache/ai/detections/` (masque, profondeur, 97 boîtes DINO) + `data/3d-model/ai-detections.json` ;
  `npm run ai:refine3d` → végétation raffinée (1 569 arbres conservés / 18 faux positifs écartés, confiance fusionnée) ;
  `npm run ai:season` → variantes simulées automne/hiver/printemps (`cache/ai/seasonal/<saison>/ortho.jpg` + tuiles z16–z17)
  servies par les sources `hypermap-autumn|winter|spring` (maxZoom 17, libellé « IA simulée », repli HyperMap Master réel
  hors zone). Sources Esri locales pour la diffusion (pas Google) ; toutes les sorties IA restent locales, étiquetées
  « simulée » et jamais publiées (ni dépôt public ni dépôt privé). Doc `docs/AI_LOCAL.md` ; ne pas présenter ces images
  comme des observations réelles ; ne pas télécharger de nouveaux modèles sans accord (accord utilisateur donné pour cette
  chaîne ; vérifier licences).
- **Signets & lieux enregistrés Google Maps** : `server/bookmarks.mjs` expose `/api/bookmarks` (GET/POST/PUT/DELETE), `/api/bookmarks/lists`, `/api/bookmarks/import` (Saved Places JSON/GeoJSON, KML, CSV) et `/api/bookmarks/export?format=kml|geojson|csv` ; stockage local `cache/bookmarks/bookmarks.json` (ignoré par Git, cross-origin refusé). UI : bouton 🔖 `#btn-bookmarks`, panneau `#bookmarks-panel` (AppUI `loadBookmarks/renderBookmarksPanel/onBookmarksClick/onBookmarksSubmit/importBookmarkFile`), repères ★ dans `BuiltinOverlay.bookmarks` ; clic Aller = `camera.flyToLonLat` + restauration vue/exagération/source. Google n'expose pas d'API publique pour les listes « Enregistrés » d'un compte : l'accès se fait par import Google Takeout et export KML (Google My Maps)/GeoJSON/CSV ; ne pas prétendre à une synchronisation bidirectionnelle. Doc `docs/BOOKMARKS.md` ; tests `tests/unit/bookmarks.test.ts` + contrôle e2e « Signets ».
- **Territoire, santé & socio-économique** : `src/plugins/territory.ts` (builtin id `territory`, groupe `territoire`, calque overlay2d `territory`/opacité `territoryOpacity`, overlays `territory-overlay` + `territory-card`). Données locales `data/territory/` via `scripts/data/build_territory.py` (`npm run territory:build`, bruts `cache/territory/`) : hôpitaux OSM (427), découpages MERN SDA 100k simplifiés RDP (17 régions, 110 MRC, 1419 municipalités), socio MAMH 2025 (1291 municipalités : population, superficie, densité, finances : RFU, évaluations, part résidentielle, RFU/unité, indice RFU), écoles MEQ/INSPQ 2025-2026 (2475, IMSE/SFR + rangs déciles). Contrôles : `hospitals`, `schools`, `adminBoundaries`, `socioChoropleth`, `socioIndicator` (population/densityPerKm2/evalMoyenneResidence/rfuParUnite/indiceRfu), `territoryNote` (67 contrôles au total). Overlay mis en cache hors-écran par signature de caméra/état (ne pas retirer le cache : sinon ~20 ms/frame) ; polygones plafonnés 8 anneaux/160 pts ; clic `hypermap:map-click` → fiche municipalité/hôpital/école. Groupe `territoire` = 4ᵉ groupe maître. Doc `docs/TERRITORY.md` ; tests `tests/unit/territory.test.ts` + e2e.
- **Relief LiDAR HRDEM 1 m local** : `scripts/data/fetch_hrdem.py` (`npm run hrdem:fetch`) lit les COG HRDEM CanElevation (`hrdem-lidar`, projet `QC-600023_52_CMM_2024-1m`, DTM/DSM 1 m) en fenêtré via rasterio, calcule DTM/nDSM/normales/pente/hillshade → `data/hrdem/` (`.f16` ligne 0 = sud, `normal.png`, `meta.json`). `scripts/data/refine_hrdem.py` (`npm run hrdem:refine`) applique le nDSM : 1569 arbres et 141 bâtiments mis à jour (`heightSource=hrdem-ndsm`, `hOsm` conservé ; `DetailLayer.setBuildingColors` applique `look.h`). `TerrainLayer.setHrdem` charge `normal.png` (unité 9, `uHrdemNormal/uHrdemRect/uHrdemOn`) et remplace les normales du MNT dans la zone HRDEM ; contrôle Altimétrie `hrdemRelief` (défaut true ; sans effet si données absentes). Emprise Montréal centre ; autre zone : modifier `BBOX/ITEM_ID/URLs` dans le script. Licence CanElevation attribution requise ; sorties locales non publiées. Doc `docs/RELIEF_HRDEM.md`.
- **Recherche intelligente** : `server/search-proxy.mjs` construit un index mémoire (toponymie complète + rues
  regroupées par nom) : normalisation accents/apostrophes/tirets, abréviations (`st`→saint, `boul`→boulevard, `mt`→mont),
  préfixes de mots, petite faute de frappe, classement pertinence/population/proximité. `/api/search?q=&lat=&lon=&online=0|1`
  renvoie d'abord les résultats locaux (`online=0`, instantanés, hors-ligne), puis fusionne les adresses Nominatim
  (`online=1`, délai ≥ 1,1 s, cache `cache/search/`, User-Agent identifiable, limite 6). L'UI (`#search-box` dans la
  barre latérale) affiche les suggestions (↑/↓/Entrée/Échap), sélectionne un résultat → `camera.flyToLonLat` +
  `BuiltinOverlay.searchPin` (repère orange) ; les recherches déjà faites restent disponibles hors-ligne. Ne pas
  contourner le throttling Nominatim ni le cache.
- **Cadre légal et dépôt public** : dépôt public = code/documentation (`data/`, `cache/`, `dist/`, `.venv/`,
  `node_modules/` ignorés) + snapshots tiers encadrés de `plugins/gods-eye-view/data/` (ODbL/CC BY-NC-SA) et
  `vendor/satellite.js` (MIT). Documents `DISCLAIMER.md`, `THIRD_PARTY_NOTICES.md`, `CONTRIBUTING.md`, `SECURITY.md`,
  `LICENSE` (MIT). Google Satellite est `optIn: true` (ignoré par `npm run data:build` sauf `npm run data:imagery -- google`,
  usage local uniquement, non redistribuable) ; aucune tuile Google dans Git. Le serveur de production refuse les API
  cross-origin (`Sec-Fetch-Site: cross-site`/Origin tiers), n'émet plus `Access-Control-Allow-Origin: *` et écoute sur
  127.0.0.1 ; ne pas exposer publiquement. Les User-Agent des scripts utilisent l'URL du dépôt (pas de courriel personnel).
- **Cache local et fiche de lot** : tout le cache d’exécution est centralisé dans `cache/` (ou `HYPERMAP_CACHE_DIR`)
  via `server/cache-store.mjs` : `overlays/`, `hd-tiles/`, `detail/`, `lots/`, `search/`, `gev/`, `realty/`. `/api/cache/stats` alimente le panneau 💾
  de la barre supérieure ; un badge hors-ligne suit `navigator.onLine`. Le cache est **toujours prioritaire en ligne
  comme hors-ligne** : serveur cache-first, caches client LRU (mosaïques HD + Cache Storage `hypermap-hd-v1`, textures
  d’overlays par emprise), cache mémoire/HTTP du détail (`max-age=3600`) ; un retour sur un lieu visité est immédiat
  sans rechargement complet. `scripts/cache.mjs preload` lance un serveur
  temporaire + Chrome headless et ouvre la vue demandée pour télécharger exactement les ressources du client (mêmes
  emprises). En mode cadastre, un clic simple (sans glisser, détecté dans `endDrag`) appelle `callbacks.onMapClick` →
  `AppUI.inspectLotAt` → `/api/cadastre/lot?lon&lat` (requête ArcGIS `query` ponctuelle, aire calculée depuis le
  polygone, réponse mise en cache `cache/lots/`). La fiche affiche numéro de lot, aire m²/ha, point, OBJECTID et source.
- **Permalien** : `src/core/permalink.ts` encode la caméra (`lon,lat,dist,yaw,pitch,immediate=1,exag`) et les réglages
  non par défaut ; `main.ts` synchronise l’URL toutes les 400 ms (`history.replaceState`, pas de nouvelle entrée
  d’historique) sauf en rotation automatique, et relit les paramètres au démarrage (source d’imagerie validée contre le
  manifeste). Le bouton 🔗 de la barre supérieure déclenche `hypermap:sync-url` puis copie `location.href`. Les
  paramètres `dpr`/`scale` sont conservés ; `help` et `view` ne sont pas réécrits.
- **Caméra** : `Camera.update()` invalide `lastPose` ; ne jamais mettre en cache `pose()` au-delà d'une frame sans invalider.
  Contrôles souris façon Google Maps : clic gauche = `panByPixels`, clic droit/milieu = `orbit`, molette = zoom vers le
  curseur (la cible glisse vers le point visé proportionnellement au facteur de zoom). Le cluster HTML `#map-controls`
  (zoom +/−, bascule 2D/3D, boussole) est piloté par `AppUI.updateMapControls()` depuis `setStats` ; ne pas réintroduire
  de boussole dessinée dans l'overlay.
- **Libellés** : `BuiltinOverlay` réserve d'abord les zones de l'interface (barre latérale, topbar, contrôles, mini-carte,
  HUD), puis place villes/villages → montagnes/collines → lacs/rivières → bassins → routes/rues → rue locale du détail ;
  tout libellé qui chevaucherait un rectangle déjà réservé est omis. Les noms de rues (z11) viennent de
  `vec.meta.roadLabels` (z10/z11) + `data/labels/streets.json` (z12) ; les paliers secondaires/tertiaires s'ajoutent selon
  `frame.pose.distance`. Contrôles : `roadNames`, `waterNames`, et toponymie via `manifest.toponyms`.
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
`minimap` (mini-carte de situation dessinée sur l'overlay 2D), `gods-eye-view` (vols ADS-B, militaires, séismes,
satellites SGP4, feux NASA FIRMS, centres de données, barrages, câbles sous-marins + registre de licences et catalogue),
`realtyapi` (annonces immobilières Centris.ca / Realtor.ca ; clé `REALTYAPI_KEY` côté serveur, cache `cache/realty`).

## Données

Données de base dans `data/` (générées, ignorées) ; cache local d’exécution dans `cache/` (ignoré) :

| Donnée | Source | Script | Sortie |
|---|---|---|---|
| MNT 8192×4096, z11 Terrarium | AWS Open Data / Mapzen | `scripts/data/build-dem.py` | `data/dem/height.f16`, `normal.bin`, `meta.json` |
| Imagerie 8192×4096 (5 sources + Google opt-in + fusion) | Google Satellite z10 ; Esri World Imagery z10 ; EOX Sentinel-2 cloudless 2025/2020 z10 ; NASA GIBS MODIS Terra 2024-09-15 z9 ; USGS NAIP z10 ; fusion dérivée | `scripts/data/build-imagery.py` + `fuse_imagery.py base` | `data/raster/imagery-<id>.jpg`, `imagery-fusion.jpg`, `imagery.json`, `imagery-fusion.json` |
| Plan sources & détection | Cache HD, dépôt privé, STAC Sentinel-2/Sentinel-1, modèle de scène, modèles 3D | `scripts/data/plan_sources.py` (`npm run sources:plan`) | `cache/source-plan/plan.json`, `sentinel2-scenes.json`, `sentinel1-scenes.json`, `priority.json`, `history.jsonl` |
| File d’annotation/détection | Cellules prioritaires, modèle de scène, modèles 3D | `scripts/data/build_annotation_queue.py` (`npm run annotations:plan`) | `cache/annotation-queue/queue.json` |
| Végétation 3D reconstituée | Orthomosaïque fusionnée, modèle de scène, MNT | `scripts/data/build_3d_model.py` (`npm run data:3d`) | `data/3d-model/vegetation.json` (instances d'arbres, local) |
| Bâtiments 3D colorés | Empreintes/hauteurs OSM z14 + orthomosaïque fusionnée | `scripts/data/build_3d_buildings.mjs` + `sample_building_colors.py` (`npm run data:3d`) | `data/3d-model/buildings.json` (local) |
| Détections/segmentation IA locale | SegFormer b0, Depth Anything V2 Small, Grounding DINO tiny | `scripts/ai/run_detection.py` (`npm run ai:detect`) + `refine_vegetation.py` | `cache/ai/detections/` + `data/3d-model/ai-detections.json` (locaux) |
| Orthomosaïques saisonnières IA simulées | Orthomosaïque Esri locale + SD-Turbo fp16 | `scripts/ai/seasonal_synthesis.py` (`npm run ai:season`) | `cache/ai/seasonal/<saison>/ortho.jpg` + tuiles z16–z17 (local) |
| Territoire (santé, admin, socio-éco, écoles) | OSM Overpass, MERN SDA 100k, MAMH, MEQ/INSPQ | `scripts/data/build_territory.py` (`npm run territory:build`) | `data/territory/*.json` (local) |
| Relief LiDAR HRDEM 1 m | CanElevation/HRDEM (NRCan, LiDAR Québec) | `scripts/data/fetch_hrdem.py` + `refine_hrdem.py` (`npm run hrdem:fetch|hrdem:refine`) | `data/hrdem/*` (local) |
| Modèle de scène saisonnier multi-années | Mosaïques 2020/2025/GIBS/Esri/Google local, MNT, masque d'eau | `scripts/data/build_season_model.py` (`npm run season:model`) | `cache/season-model/season-model.npz` (20 canaux float16) + `index.json` |
| Orthomosaïque fine locale | tuiles HD en cache | `fuse_imagery.py ortho [--publish]` | `data/ortho/*` + `cache/hd-tiles/fusion/<z>/` |
| Vecteurs z6–z11 | OpenFreeMap / OpenMapTiles / OSM | `scripts/fetch-vectors.mjs` | `data/vectors/z*.hmpk`, `index.json` |
| Noms de rues z12 | OpenFreeMap / OSM (tuiles z12 des localités) | `scripts/fetch-streets.mjs` | `data/labels/streets.json` (≈ 23 000 libellés) |
| Altitudes des lacs | OSM `ele` (cache Overpass) ou MNT local | `scripts/lib/lake-altitudes.mjs` (via `fetch-toponyms.mjs` / `data:lake-altitudes`) | `altM` dans `data/labels/toponyms.json` |
| Recherche d’adresses | Nominatim / OpenStreetMap (ODbL, politique d’usage) | `server/search-proxy.mjs` (`/api/search`) | cache `cache/search/` (permanent) + index local hors-ligne |
| Toponymie complète | OpenStreetMap via Overpass API (lieux, montagnes/collines, lacs, rivières) | `scripts/fetch-toponyms.mjs` (cache `data/cache/toponyms/`) | `data/labels/toponyms.json` (~11 Mo, listes pré-triées, `altM` sur les lacs) |
| Masque d'eau 8192×4096 | polygones eau OpenMapTiles z11 | `scripts/data/build-watermask.py` | `data/raster/water-mask.png` |
| Bassins niveau 6 | HydroBASINS v1c (WWF/HydroSHEDS) | `scripts/data/build-basins.py`, `scripts/pack-basins.mjs` | `data/basins/*` |
| Manifeste | orchestrateur | `scripts/build-data.mjs` | `data/manifest.json` |
| Couches Données Québec (optionnelles) | Cadastre (ArcGIS REST, 2048 px, limites recolorées cyan), GRHQ WMS détaillé, lits LiDAR WMS, fiche de lot ponctuelle | `server/overlay-proxy.mjs` à la demande (pas dans data:build) | cache `cache/overlays/`, `cache/lots/` |
| Imagerie HD à la demande | Tuiles natives Google Satellite (z20), Esri World Imagery (z19), EOX Sentinel-2 cloudless (z14) | `server/overlay-proxy.mjs` (`/api/imagery-tile/<source>/<z>/<x>/<y>`) | cache `cache/hd-tiles/<source>/<z>/` |
| Chemins de fer (réseau régional) | OpenMapTiles / OSM z11 | `scripts/fetch-railways.mjs` | `data/vectors/railways.json` |
| Lignes électriques | OpenStreetMap via Overpass API | `scripts/fetch-power-lines.mjs` (cache `data/cache/power/`) | `data/vectors/power-lines.json` |
| God's Eye View — infrastructures | OSM/OpenInfraMap ODbL ; TeleGeography CC BY-NC-SA 3.0 (non commercial) | snapshots du plugin | `plugins/gods-eye-view/data/` |
| God's Eye View — live | adsb.lol, USGS, CelesTrak, NASA FIRMS (clé) | `server/gev-proxy.mjs` (`/api/gev/*`) | cache `cache/gev/` |
| Ponts (inventaire) | OpenMapTiles / OSM z11 `brunnel=bridge` | `scripts/fetch-bridges.mjs` | `data/vectors/bridges.json` (4 113 tabliers) |
| Détail vectoriel à la demande | OpenFreeMap / OpenMapTiles / OSM tuiles z12–z14 (rues, rails, sentiers, eau, bâtiments 3D) | `server/detail-proxy.mjs` (`/api/detail`) | cache local `cache/detail/z12..z14/` |

L'emprise et les résolutions se règlent dans `config/region.json` ; après modification, lancer `npm run data:build`.
Le pipeline complet est idempotent grâce au cache de tuiles ; `npm run data:verify` contrôle dimensions, altitudes
de référence (Jacques-Cartier, Tremblant, Washington), packs et fichiers.

## Tests et vérification

- `npm test` : 55 tests unitaires (maths, caméra, Store, Heightfield + raycast, HMPK, index bassins, PluginHost,
  OverlayManager, plugins externes réels, proxy d’overlays : validation bbox, aspect en degrés, URL WMS/ArcGIS, HD et
  tuiles natives ; cache local : racine/env, sous-dossiers, statistiques ; recherche : normalisation, abréviations,
  score ; territoire (codes géographiques, point dans polygone, rampe choroplèthe) ; signets (parse Saved Places GeoJSON/KML/CSV, URLs Google Maps, exports KML/GeoJSON/CSV) ; échelle non linéaire d’exagération (5× au centre) ; calques : registre, ordre par défaut, opacités, déplacements intra-stade, overlays 2D, modules/groupes et interrupteurs maîtres ; RealtyAPI : construction des requêtes Centris/Realtor, normalisation des annonces/réponses ; configuration des
  clés : écriture .env préservant le reste, validation/liste blanche ; permalien :
  encodage/lecture des réglages et aller-retour).
- `npm run test:e2e` : lance le serveur de production sur le port 4199, pilote Chrome headless et vérifie 69 points
  (WebGL2 matériel, 13 plugins / 12 groupes / 67 contrôles, occlusion terrain des libellés 2D à vue rasante, provenance HyperMap Master, module Territoire (hôpitaux/admin/socio/écoles), relief HRDEM 1 m, signets/import Google Takeout/export KML, sources saisonnières IA simulées, végétation 3D reconstituée, rails/lignes électriques/sentiers/bâtiments 3D, ponts/tabliers surélevés, panneau ⚖ licences/fonctionnalités, menu 🔑 clés API, plugin RealtyAPI + proxy protégé, toponymie complète chargée, noms d’eau désactivables et altitudes des lacs optionnelles, calques distribués par module avec interrupteurs maîtres module/groupe, réordonnancement/opacité, 5 sources
  d’imagerie (+ Google opt-in si présent) et changement à chaud, cache local/panneau 💾, fiche de lot cadastral au clic,
  recherche intelligente (suggestions locales, sélection avec repère/caméra), couches Données Québec via le proxy,
  imagerie HD en tuiles natives z16 et découplée,
  test de pixels cadastre au-dessus du HD, détail z14 rues/ruisseaux/plans d’eau, priorité des villes sur les rues en
  détail z12, permalien (URL à jour + réouverture directe avec GRHQ), sonde, 3× par défaut, clic gauche = pan, clic
  droit = orbite, zoom vers le curseur, noms de villes/rues, boussole, zoom +/−, 2D/3D, préréglage Gaspésie, clavier,
  contrôles, 60×, export PNG, 4K).
  En cas d'échec, le script nettoie le serveur et sort en code 1.
- `npm run benchmark` : tableau FPS/triangles/tampon interne (Chrome headless, GPU matériel).
- Les captures de `docs/screenshots/` sont régénérables par `npm run screenshots`.

## Conventions

- Pas de framework UI : DOM/TS natif et WebGL2 brut. Ne pas ajouter React, Three.js, MapLibre ou Cesium.
- Ne pas ajouter de dépendance runtime sans nécessité absolue ; les dépendances de dev servent au build, aux données et aux tests.
- Préserver le vocabulaire français de l'interface (« Exagération du relief », « Bassins versants », « Vue de dessus »…).
- Committer des changements atomiques et tester `npm test && npm run build && npm run test:e2e` avant de pousser sur `main`.
