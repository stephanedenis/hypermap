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
