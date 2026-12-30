# Stratégie d’approvisionnement en images sources et détection d’objets à reconstituer

Objectif : **améliorer en continu** la résolution, la fraîcheur, l’homogénéité et la couverture des images
HyperMap, et alimenter une boucle de **détection d’objets / reconstitution 3D** (bâtiments, voirie, végétation,
hydrographie, changements) sans jamais publier de données tierces ni dépendre d’un service unique.

## 1. Portfolio de sources (priorité et droits)

| Source | Résolution / type | Millésime / cadence | Accès | Licence / conditions | Usage HyperMap |
|---|---|---|---|---|---|
| **Sentinel-2 L2A (Copernicus)** | 10–20 m, 13 bandes, dates+heures+soleil | 5 jours, archives depuis 2015 | STAC/API ouverts (Planetary Computer, CDSE OData), scènes COG/JP2 | Ouvert Copernicus (attribution) | Socle temporel/phénologie/neige/occupation ; **dates/heures fiables** pour la reconstitution saisonnière |
| **Sentinel-1 SAR** | 10–20 m, radar tout temps | 6–12 jours | CDSE / Planetary Computer STAC | Ouvert Copernicus | Structure, sol/humidité, eau, nuages ignorés ; complète les trous optiques |
| **Landsat 8/9** | 30 m | 16 jours, archives 2013+ | USGS STAC/API | Domaine public | Séries longues, changements, validation croisée |
| **Sentinel-2 cloudless (EOX)** | 10 m mosaïque sans nuages | 2016→2025 (annuel) | Tuiles WMTS EOX | CC BY-NC-SA 4.0 (non commercial) | Déjà intégré (2020/2025) ; base multi-années du modèle de scène |
| **NASA GIBS (MODIS/VIIRS)** | 250–500 m quotidien | quotidien | WMTS | Domaine public | Couverture journalière, neige/feux, contexte |
| **NAIP (USGS)** | 0,6–1 m aérien | campagnes 3–5 ans, USA | USGS/state WMS/COG | Domaine public | Haute résolution États-Unis ; déjà intégré en repli Esri |
| **USGS 3DEP / ortho** | LiDAR 1 m (DTM/DSM), ortho 0,3–1 m | variable | The National Map / 3DEP | Domaine public | MNT/DSM précis, canopée, bâtiments (zones US) |
| **NRCan CanElevation / HRDEM** | LiDAR 1–2 m DTM/DSM, couverture Canada | mises à jour par blocs | Open data NRCan (WCS/COG) | Licence ouverte Canada | **Priorité topographie/canopée** ; remplace les proxys de hauteur |
| **Québec MRNF : orthophotos, LiDAR, GRHQ, cadastre** | ortho 0,2–0,5 m, LiDAR 1 m, hydro détaillée | mises à jour périodiques | WMS/ArcGIS/Open data Québec | © Gouvernement du Québec (attribution) | Couches DQ déjà branchées (Cadastre/GRHQ/LiDAR) ; ajouter orthophotos/HRDEM locaux |
| **OpenStreetMap** | vecteurs bâtiments/voirie/occupation | quotidien | Overpass/Geofabrik/PBF | ODbL 1.0 | Labels d’entraînement, complétion, contrôle qualité ; déjà utilisé |
| **ESA WorldCover / HRL forêt** | 10 m occupation, couvert arboré | 2020/2021+ | AWS/Terrascope/COG | CC BY 4.0 | Masques d’occupation/forêt a priori pour la segmentation |
| **OpenAerialMap / drones locaux** | cm–dm, scènes ciblées | à la demande | OAM / captures locales | Variable (vérifier par scène) | Sites prioritaires (municipalités, zones en changement), photogrammétrie SfM |
| **Esri World Imagery / Bing / Google** | 0,3–1 m selon zones, **sans date/heure** | fournisseur | Actuellement tuiles/HD cache | Conditions fournisseur ; Google **usage local uniquement, non redistribuable** | Imagerie de référence locale, haute résolution là où les sources ouvertes manquent ; jamais dans le dépôt privé pour Google |
| **Planet / Maxar / Airbus / SkyFi (commercial)** | 0,3–0,5 m, stéréo possible, tasking | à la demande | API commerciales | Payant, licences par scène | Campagnes ciblées : zones prioritaires, stéréo MNT, saisons précises ; nécessite budget et accord explicite |
| **Données municipales / MRC / universités** | ortho cm–m, LiDAR | variable | Portails ouverts | Variable | Compléments locaux, contrôle au sol |

**Règles** : `data/` et `cache/` ignorés par Git ; Google jamais poussé dans `hypermap-tiles` ; dépôt privé
strictement non redistribuable ; chaque scène/tuile conserve sa provenance (`source`, URL, licence, `acquiredAt`,
`fetchedAt`, capteur, soleil, nuages) dans un sidecar `cache/source-plan`/`cache/ai/metadata`.

## 2. Boucle d’approvisionnement continu

1. **Audit automatique** (`npm run sources:plan`) : couverture HD z≥16 par cellule, trous, sources disponibles,
   dépôt privé, modèle de scène, scènes Sentinel-2 récentes (STAC) avec date/heure/soleil/nuages.
2. **Découverte STAC** : interrogation planifiée (quotidienne/hebdomadaire) Sentinel-2 L2A (Planetary Computer /
   CDSE), Sentinel-1, Landsat ; sélection par emprise, saison, angle solaire, couverture nuageuse, fraîcheur ;
   métadonnées mises en cache (`cache/source-plan/sentinel2-scenes.json`) sans télécharger les images.
3. **Priorisation** : carte de priorité issue du modèle de scène (urbain → bâtiments/voirie, végétation/canopée →
   arbres, eau → hydrographie, changements inter-annuels, neige) + trous de couverture + demandes utilisateur +
   détections de changement. Seuils/KPI : couverture z≥16, fraîcheur (âge), nuages, netteté, homogénéité,
   écart de recalage.
4. **Acquisition ciblée** : télécharger d’abord les sources ouvertes (Sentinel/NAIP/LiDAR/orthos Québec) ; ensuite
   cache/HD local Esri/Google pour la visualisation ; tasking commercial ou drone uniquement sur budget/accord.
   Toujours privilégier le cache existant et les tuiles déjà acquises (éviter les quotas).
5. **Traitement** : fusion homogénéisée (`imagery:fuse`), inférence de métadonnées par contenu, détection d’objets,
   écriture du modèle de scène (`cache/season-model/`) et des tuiles fines validées dans le dépôt privé.
6. **Ré-audit** : boucle continue (cron/planificateur local), journal des acquisitions, seuils de rafraîchissement
   (ex. zones en changement > 2 ans, orthos Québec/LiDAR dès publication, Sentinel-2 chaque saison).

## 3. Détection d’objets et reconstitution

| Objet / cible | Données d’entrée | Modèles locaux candidats (GPU) | Labels / contrôle | Sortie |
|---|---|---|---|---|
| **Bâtiments** | imagerie HD + LiDAR/DSM + OSM | SAM2 (masques), Mask2Former/SegFormer, détecteur de contours, complétion guidée | Empreintes OSM, annotations humaines sur tuiles incertaines | Empreintes/hauteurs 3D, cache de complétion |
| **Voirie, ponts, rails** | imagerie HD, OSM, LiDAR | segmentation fine + suivi de rubans, détection de tabliers | OSM, vérification manuelle | Tracés/élévations, mise à jour réseau |
| **Lignes électriques/pylônes** | imagerie HD, OSM | détection de lignes fines + topologie | OSM/Overpass, revue ciblée | Réseau et supports |
| **Arbres / canopée / espèces** | imagerie multi-saison, LiDAR/DSM | SegFormer/Mask2Former (feuillus/conifères), couronnes SAM2, Depth Anything V2 (indice, pas mesure) | LiDAR HRDEM, annotations, phénologie temporelle | Hauteurs, densité, espèces, canopée 3D |
| **Eau / hydrographie** | Sentinel-1/2, imagerie HD, GRHQ | segmentation eau/berges, changement de crues | GRHQ/LiDAR lits, OSM | Masques et cours d’eau actualisés |
| **Changements** | paires datées Sentinel-2/orthos | différence bi-temporelle, change detection, active learning | Seuils + revue humaine | Carte de changement, déclencheur de ré-acquisition |
| **Neige/glace/saison** | Sentinel-2 daté, GIBS, MNE | NDSI/segmentation, modèle génératif conditionné | Dates/heures, météo, validation visuelle | Modèle saisonnier, textures IA étiquetées « simulé » |

Boucle d’apprentissage actif : le plan de priorité(`cache/source-plan/priority.json`) désigne les cellules à
annoter ; les corrections humaines sont stockées par tuile (comme les ~28 000 tuiles annotées de MSFS 2024) et
servent au fine-tuning LoRA/segmentation sur **GPU 1** ; **GPU 0** sert l’aperçu/validation ; le rendu 60 FPS ne fait
jamais d’inférence. Détails saisonniers et références MSFS : `docs/SEASONAL_AI.md`.

## 4. Outil livré : `npm run sources:plan`

`scripts/data/plan_sources.py` produit dans `cache/source-plan/` :

- `plan.json` : audit local (tuiles HD par source/zoom, couverture z≥16 sur grille 64×32, dépôt privé, mosaïques,
  modèle de scène), résumé STAC et actions recommandées ;
- `sentinel2-scenes.json` : jusqu’à 60 scènes Sentinel-2 L2A des 24 derniers mois (nuages < 25 %) avec `datetime`,
  `cloudCover`, `platform`, `sunAzimuth`, `sunElevation`, `bbox`, actifs (B02/B03/B04/B08/SCL…) — métadonnées
  seulement, aucune image téléchargée ;
- `priority.json` : priorités par classe (bâtiments/voirie, arbres/canopée, eau, changements, neige) dérivées du
  modèle de scène, avec modèles et sources suggérés.

État du dernier audit local : couverture haute résolution z≥16 ≈ **1,2 %** de l’emprise (seules les zones visitées
sont en cache), dépôt privé disponible (z16 Montréal, 5 saisons), **60 scènes Sentinel-2 L2A** découvertes avec
soleil/date/heure, priorités de détection calculées. Le plan recommande de compléter la couverture haute résolution
par zones prioritaires, d’étendre le dépôt privé en feuilles fines, et d’utiliser les scènes datées pour la
phénologie/neige.

### File d’annotation et de détection (`npm run annotations:plan`)

`scripts/data/build_annotation_queue.py` croise `priorityCells`, le modèle de scène et les modèles 3D existants pour
écrire `cache/annotation-queue/queue.json` : **44 tâches** au dernier run (12 cellules d'acquisition+annotation,
30 cellules d'annotation ciblées bâti/voirie, canopée/espèces, changements — 10 par axe — et 2 revues des modèles 3D
végétation/bâtiments), avec centre/bbox, cibles d'objets (`building_footprints`, `roof_colors`,
`road_and_rail_centerlines`, `tree_crowns`, `canopy_height`, `species_broadleaf_conifer`, `water_bodies`,
`new_or_changed_buildings`…), signaux, sources suggérées et statut `todo`. C'est l'entrée directe d'une boucle
d'apprentissage actif : annoter/corriger humainement ou avec des modèles locaux (SAM2/SegFormer/RT-DETR), puis
ré-entraîner et republier les modèles 3D/cache privé.

## 5. Conformité et garde-fous

- Aucune image tierce dans Git ; pas de Google dans le dépôt privé ; licences/attributions recopiées dans les
  index ; les scènes commerciales nécessitent budget/accord et ne sont jamais redistribuées.
- Pas de téléchargement massif automatique : la découverte STAC est légère (métadonnées), les téléchargements
  d’images restent explicites et mis en cache.
- Toute sortie IA/synthétique est étiquetée « simulé » avec confiance ; le fallback procédural/déterministe ne doit
  jamais être présenté comme une reconstitution IA.
