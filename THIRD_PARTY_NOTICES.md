# Notices sur les composants et données tiers

HyperMap (le code MIT de ce dépôt) s'appuie sur des composants logiciels et des données/services tiers qui conservent
leurs licences et conditions propres. Les données volumineuses (`data/`, `cache/`) ne sont pas incluses dans le dépôt :
elles sont téléchargées ou construites localement par l'utilisateur.

## 1. Données cartographiques, imagerie et services en ligne

| Élément | Fournisseur / source | Licence / conditions | Attributions et remarques |
|---|---|---|---|
| OpenStreetMap (toponymie, rues, vecteurs, adresses) | © OpenStreetMap contributors | ODbL 1.0 — attribution obligatoire, partage à l'identique des bases dérivées | « © OpenStreetMap contributors » ; ne pas redistribuer les bases extraites sans respecter l'ODbL |
| OpenMapTiles / OpenFreeMap (tuiles vectorielles) | OpenMapTiles, OpenFreeMap | Conditions OpenMapTiles / OpenFreeMap, données OSM ODbL | Attributions dans l'interface et le manifeste ; usage raisonnable du service public |
| Nominatim (géocodage) | OpenStreetMap Foundation | ODbL + [Usage Policy](https://operations.osmfoundation.org/policies/nominatim/) | Requêtes limitées (délai ≥ 1 s, cache local `cache/search`, User-Agent identifiable) ; pas d'extraction massive |
| Esri World Imagery | Esri, Maxar, Earthstar Geographics, and the GIS User Community | Conditions Esri / MapServer / ArcGIS Online | Attribution affichée ; vérifier les conditions pour tout usage autre que local/personnel |
| Google Satellite (opt-in) | Google, Airbus, Maxar, CNES/Airbus, CNES/Airbus DS, USGS, AeroGRID, IGN, GIS User Community | [Google Maps Platform Terms](https://developers.google.com/maps/terms) — usage local strictement personnel, aucune redistribution, aucun service public/commercial, aucun préchargement massif | Source **désactivée par défaut** (`optIn: true`) ; le dépôt ne contient aucune tuile Google ; l'utilisateur qui l'active assume la conformité aux conditions Google |
| Sentinel-2 cloudless 2020/2025 | EOX IT Services GmbH (contains modified Copernicus Sentinel data 2020/2025) | CC BY-NC-SA 4.0 — **usage non commercial uniquement** ; licence commerciale requise auprès d'EOX sinon | Attribution complète requise ; pas de revente |
| NASA GIBS — MODIS Terra | NASA EOSDIS GIBS | Données NASA ouvertes (attribution NASA) | Image du 2024-09-15 |
| USGS NAIP | USGS The National Map / NAIP | Domaine public / conditions USGS, États-Unis | Complété par Esri hors États-Unis |
| Cadastre du Québec (lots rénovés) | © Gouvernement du Québec — MRNF/MERN | Licence ouverte / conditions Données Québec | Attribution « © Gouvernement du Québec — Cadastre du Québec (lots rénovés) » ; service public sans garantie |
| GRHQ (Géobase du réseau hydrographique du Québec) | © Gouvernement du Québec — MRNF/MELCCFP | Conditions Données Québec / WMS public | Attribution obligatoire ; service soumis à disponibilité |
| Lits d'écoulement potentiels LiDAR | © Gouvernement du Québec — MRNF | Conditions Données Québec / WMS public | Couverture partielle ; attribution obligatoire |
| Relief (Terrain Tiles Terrarium) | AWS Open Data / Mapzen et sources d'altitude ouvertes | Licences ouvertes des jeux sources | Attribution dans le README/interface |
| HydroBASINS v1c (niveau 6) | WWF / HydroSHEDS | Licence HydroSHEDS (attribution, usage non commercial sauf autorisation) | 160 bassins dans l'emprise |

**Remarque importante** : les conditions ci-dessus sont résumées de bonne foi ; les licences et conditions officielles
des fournisseurs prévalent. Vérifiez-les avant tout usage autre que local et personnel, toute publication ou toute
redistribution. Voir `DISCLAIMER.md`.


## 2 bis. God's Eye View — plugin externe et jeux de données embarqués

Le plugin `plugins/gods-eye-view/` adapte des fonctionnalités de **God's Eye View**
(https://github.com/BilawalSidhu/gods-eye-view), dont le **code** est sous licence **MIT**
(© 2026 Bilawal Sidhu — texte dans `plugins/gods-eye-view/LICENSE`). Le registre complet
transcrit depuis God's Eye View figure dans **`docs/GODS_EYE_VIEW_DATA_SOURCES.md`** et,
sous forme structurée pour l'interface, dans **`plugins/gods-eye-view/licenses.json`**.
L'interface expose ce registre via le bouton **⚖ Licences, sources et fonctionnalités**.

**Jeux de données embarqués (licences distinctes du code MIT) :**

| Élément | Fichier | Licence / conditions | Attribution |
|---|---|---|---|
| Centres de données (~4 351) | `plugins/gods-eye-view/data/datacenters.geojsonl` | **ODbL 1.0** (extrait OSM) — commercial permis avec attribution + partage à l'identique de la base dérivée | © OpenStreetMap contributors ; voir `data/README-datacenters.md` |
| Barrages (704) | `plugins/gods-eye-view/data/dams.geojsonl` | **ODbL 1.0** (OpenInfraMap / OSM) | © OpenStreetMap contributors + Open Infrastructure Map ; voir `data/README-dams.md` |
| Câbles sous-marins (712 câbles + 1 917 points) | `plugins/gods-eye-view/data/cable-geo.json`, `landing-point-geo.json` | **CC BY-NC-SA 3.0 — NON COMMERCIAL** : interdits pour un usage commercial ; retirer ces fichiers ou obtenir une licence de TeleGeography | © TeleGeography — submarinecablemap.com ; voir `data/README-telegeography.md` |
| satellite.js (SGP4) | `plugins/gods-eye-view/vendor/satellite.es.js` | **MIT** ; © 2013 Shashwat Kandadai, UCSC | voir `vendor/LICENSE-satellite.js.md` |

**Sources live utilisées ou documentées par le plugin** (via le proxy local `/api/gev/*`, cache
`cache/gev/`, aucune donnée n'est redistribuée) : OpenSky Network (licence recherche/éducation non
commerciale), **adsb.lol** (ODbL 1.0), AISStream.io (service bêta), **CelesTrak** (données
gouvernementales américaines, citation demandée : Dr T.S. Kelso), The Space Devs Launch Library 2,
**USGS** (domaine public), OpenStreetMap Overpass/ALPR (ODbL 1.0), Photon (fair use, ODbL),
**Nominatim** (ODbL + politique d'usage 1 req/s), Open-Meteo (CC BY 4.0), Google News RSS (usage
personnel non commercial), GDELT (citation + lien), **NASA FIRMS** (clé `FIRMS_MAP_KEY` requise ;
reconnaissance NASA EOSDIS FIRMS), TomTom Traffic (clé, conditions TomTom), Google Map Tiles /
Places (conditions Google Maps), Esri World Imagery (conditions Esri), OSRM FOSSGIS (politique
d'usage + lien « fix the map »), Radio Browser (PDDL 1.0), Re:Earth/Mapterhorn (CC BY 4.0) /
EGM2008 (NGA domaine public), flux CCTV publics (Austin, TxDOT, Caltrans, TfL, Ontario 511,
Fintraffic CC BY 4.0, DriveBC OGL-BC, Tallinn, Tarktee, Warendorf, Live Traffic NSW CC BY 4.0,
Calgary OGL), GBFS et flux GTFS-Realtime (MBTA/MassDOT, CapMetro, Metro Transit, HSL CC BY 4.0,
OVapi, Entur NLOD, TransLink CC BY 4.0).

**Modèles 3D d'origine** (non copiés dans HyperMap ; licence **CC BY 4.0** pour chacun :
`airplane.glb` zairiq-123, `jet.glb` Nick the Name, `ship.glb` Javier_Fernandez, `bell206.glb`
terran4627, `c172.glb` e737, `citation2.glb` BlenderCommunityHead, `mq9.glb` IProZenoN,
`b789.glb` Nobilis 2, `atr72.glb` Oyan3D) : attributions complètes dans
`docs/GODS_EYE_VIEW_DATA_SOURCES.md` et `plugins/gods-eye-view/licenses.json`.

**Autres snapshots documentés** : Natural Earth (domaine public), DataSF Analysis Neighborhoods
(PDDL 1.0), hauteurs au sol CCTV, événement Bhote Koshi 2026 (Vantor + GeoPera, CC BY-NC 4.0,
non commercial, non embarqué dans HyperMap).

**Nouveaux calques HyperMap** : chemins de fer (`data/vectors/railways.json`) et lignes
électriques (`data/vectors/power-lines.json`) issus d'OpenStreetMap / OpenMapTiles / OpenFreeMap
et Overpass — **© OpenStreetMap contributors, ODbL 1.0** (lignes électriques : crédit OpenInfraMap) ;
bâtiments 3D, sentiers, traversiers et quais issus des tuiles OpenMapTiles z13–z14 de détail —
**© OpenStreetMap contributors / OpenMapTiles / OpenFreeMap, ODbL 1.0**.

## 2 ter. RealtyAPI — annonces immobilières (plugin externe)

Le plugin `plugins/realtyapi/` interroge **RealtyAPI** (https://www.realtyapi.io/, exploité par SORIKU LIMITED) via le
proxy local `/api/realty/*` et la clé `REALTYAPI_KEY` conservée côté serveur. RealtyAPI est un **service propriétaire
non officiel**, soumis à ses propres conditions d'utilisation et à ses crédits (recherche ≈ 1 crédit, détails ≈ 1 crédit) ;
il n'est **ni affilié, ni approuvé** par Centris.ca, Realtor.ca ou leurs sociétés mères. Les données proviennent des
annonces publiquement affichées par Centris.ca et Realtor.ca ; les marques et contenus des annonces (photos, textes)
appartiennent à leurs propriétaires respectifs. L'utilisateur doit respecter les conditions RealtyAPI (clé personnelle,
pas de revente, redistribution ou sous-licence de l'accès, pas de collecte au-delà de l'usage autorisé) et ne pas
redistribuer les annonces téléchargées. Les réponses sont mises en cache localement (`cache/realty/`, 10 min pour les
recherches, 60 min pour les détails) uniquement pour économiser les crédits et ne sont pas incluses dans le dépôt.
Aucune clé n'est stockée dans Git (`.env` est ignoré ; voir `.env.example`).

## 2. Bibliothèques et outils logiciels

Le code applicatif navigateur n'embarque pas de cadre tiers (DOM/TS natif + WebGL2 ; `earcut` est empaqueté pour la
triangulation des plans d'eau). Les dépendances de développement/build/tests sont déclarées dans `package.json` et
`package-lock.json`, chacune sous sa licence propre (MIT, ISC, BSD, Apache-2.0 notamment), sans que cette liste soit
exhaustive : consultez `node_modules/*/LICENSE` ou `npm ls --all`.

Principaux composants : TypeScript (Apache-2.0), Vite (MIT), Vitest (MIT), Playwright (`playwright-core`, Apache-2.0),
earcut (ISC), @mapbox/vector-tile (BSD-3-Clause), pbf (BSD-3-Clause), Python/Pillow/requests/numpy (licences respectives)
pour les scripts de données, Google Chrome (usage selon ses propres conditions) pour les tests et l'affichage.

## 3. Séparation logiciel / données

La licence MIT de ce dépôt couvre le code et la documentation rédigés par ses auteurs. Elle ne couvre **aucune** donnée
tierce, tuile, image, base de données ou service, ni les marques citées. Les fichiers générés (`data/`, `cache/`,
`dist/`) et les téléchargements effectués par l'utilisateur restent soumis aux conditions de leurs sources respectives.


## Mosaïques dérivées locales (`fusion`, `data/ortho`, tuiles `fusion`)

Les bitmaps produits localement par `scripts/data/fuse_imagery.py` (fusion des sources d’imagerie, orthomosaïques issues du cache) ne sont pas distribués dans ce dépôt (`data/` et `cache/` sont ignorés). Ils combinent des données dont les licences et attributions sont celles des sources utilisées (Esri World Imagery, Sentinel-2 cloudless 2025/2020 par EOX sous CC BY-NC-SA 4.0, NASA GIBS, USGS, Google Satellite en usage local strictement non redistribuable). Toute redistribution d’un bitmap dérivé doit respecter ces licences et conserver les attributions écrites dans les métadonnées `.json`.


## Dépôt privé de tuiles fines multi-saisons (`hypermap-tiles`)

Les tuiles fines multi-saisons générées localement (Esri/Sentinel/EOX, jamais Google) sont stockées dans un dépôt **privé distinct** (`stephanedenis/hypermap-tiles`, non distribué avec HyperMap). Il ne doit jamais être rendu public ni redistribué ; les attributions/licences des sources sont recopiées dans ses index et son `NOTICE.md`. Les variantes saisonnières déterministes sont des simulations de couleur, pas des prises de vue réelles ; les métadonnées par tuile sont inférées par le contenu, sans date/EXIF.
