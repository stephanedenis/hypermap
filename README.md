# HyperMap — relief 3D du sud du Québec

> **Usage local et cadre légal** — HyperMap est un logiciel libre (MIT) destiné à un **usage local et personnel**. Le dépôt
> ne contient **aucune donnée cartographique** : les données et tuiles sont téléchargées localement et restent soumises aux
> licences de leurs sources (OpenStreetMap ODbL, Esri, EOX CC BY-NC-SA non commercial, NASA, USGS, Données Québec,
> HydroBASINS ; Google Satellite est une option **opt-in** strictement locale, soumise aux conditions Google Maps).
> Lisez [`DISCLAIMER.md`](DISCLAIMER.md), [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md), [`SECURITY.md`](SECURITY.md)
> et [`CONTRIBUTING.md`](CONTRIBUTING.md) avant tout usage, téléchargement ou redistribution.

**HyperMap** est une application locale de cartographie 3D en relief : elle affiche le sud du Québec et les provinces
et États voisins (Ontario, Nouveau-Brunswick, Nouvelle-Écosse, Maine, New Hampshire, Vermont, New York…) dans un cadre
rectangulaire navigable, avec un relief exagérable de **1× à 80×**, les plans d'eau, les rivières, les routes, les
frontières, les villes, les sommets, les courbes de niveau, la teinte altimétrique, **cinq sources d'imagerie satellite (+ Google Satellite en opt-in local, et une source dérivée `fusion` multi-sources / orthomosaïques issues du cache)**, **chemins de fer, lignes électriques, sentiers et bâtiments 3D**, le plugin **God's Eye View** (vols, séismes, satellites, feux, infrastructures) et son registre de licences,
les **bassins versants** et des couches optionnelles **Données Québec** (Cadastre, GRHQ, lits d'écoulement LiDAR).

Le moteur est écrit à la main en **WebGL2 + TypeScript**, sans framework de rendu ni dépendance runtime. Les données
sont construites une fois depuis des sources ouvertes puis servies **localement** : aucune requête réseau n'est
nécessaire pour utiliser l'application.

![Vue d'ensemble du sud du Québec](docs/screenshots/sud-quebec.jpg)

*Captures réalisées avec la source d’imagerie dérivée **HyperMap Fusion** (mosaïques Google/Esri/Sentinel-2/GIBS/USGS harmonisées et orthomosaïques fines issues du cache) — voir [docs/IMAGERY_FUSION.md](docs/IMAGERY_FUSION.md).*

## En bref

- **Relief ajustable en direct** : curseur non linéaire 1×–80× (**5× au centre**), **3× par défaut**, raccourcis 1×, 2×, 2,5×, 3×, 5×, 12×, 25×, 45×. Le MNT
  est déplacé sur le GPU (heightmap 8192×4096, R16F) avec un quadtree LOD sans couture visible.
- **Lecture altimétrique** : teinte hypsométrique 0–2 000 m, courbes de niveau 100 m / 500 m, ombrage solaire réglable,
  sonde d'altitude au survol (coordonnées, altitude, bassin versant).
- **Eau** : lacs, fleuve Saint-Laurent, rivières et océan sont peints par un masque 8192×4096 (86 378 polygones z11)
  appliqué dans le shader du terrain : surfaces parfaitement planes, pas d'artefacts de tuiles. À zoom rapproché (≤ 30 km),
  des **plans d’eau et ruisseaux détaillés** (tuiles z12–z14) remplacent visuellement le masque régional ; les couches
  officielles **GRHQ** et **LiDAR** (peintes dans le shader) ont priorité et masquent le détail OSM pour éviter tout mélange
  de sources.
- **Toponymie complète** : tous les noms de **villes, villages, hameaux et lieux-dits** (13 457), de **montagnes et
  collines** (8 797 entrées : sommets et collines, altitude OSM ou MNT), de **lacs, réservoirs et étangs** (61 557) et de
  **rivières** (4 221 rivières, 9 685 ancrages le long des cours ; 71 242 libellés d’eau au total), issus d’OpenStreetMap
  (Overpass API) et affichés progressivement selon le zoom, sans chevauchement. Bascule dédiée « Noms de lacs et
  rivières » ; les villes et villages gardent toujours la priorité sur les autres libellés.
- **Imagerie satellite multi-sources** : cinq mosaïques locales 8192×4096 commutables à chaud — Esri World Imagery,
  Sentinel-2 cloudless 2025 et 2020 (EOX), NASA GIBS MODIS Terra (2024-09-15) et USGS NAIP + repli Esri. Le sélecteur
  « Source d’imagerie » se trouve dans le groupe *Altimétrie* ; le changement est immédiat et sans réseau. À zoom
  rapproché (≤ 140 km), une **imagerie à résolution maximale** (tuiles natives Web Mercator : Esri jusqu’à z19, Sentinel-2
  cloudless jusqu’à z14) est assemblée en mosaïque et superposée à la mosaïque régionale, avec une bascule indépendante
  « Imagerie haute résolution ».
- **Couches optionnelles Données Québec** : Cadastre du Québec (lots rénovés, zoom maximal), GRHQ
  (hydrographie détaillée officielle) et lits d’écoulement potentiels issus du LiDAR (MRNF), chargés à la demande par
  un proxy local avec cache disque, opacité réglable, drapés sur le relief dans le shader du terrain. Désactivées par
  défaut ; indépendantes de l’imagerie HD et des autres couches.
- **Bassins versants** : 160 bassins HydroBASINS niveau 6, teintés sur le terrain et contourés, avec les noms des
  principaux bassins (Fleuve Saint-Laurent, Outaouais, Saguenay, Lac-Saint-Jean, Saint-Maurice, Richelieu,
  Saint-François, Hudson, Connecticut, Penobscot, Kennebec, Miramichi, Ristigouche, Saint-Jean…).
- **Voirie** : autoroutes, routes nationales, régionales et tertiaires drapées sur le relief, avec contours sombres et
  remplissage, plus les frontières internationales et provinciales/États en pointillés.
- **Repères** : **tous les noms de villes et villages** (plus hameaux et lieux-dits), **montagnes et collines** nommées
  avec altitude (OSM corrigée depuis le MNT, complétée par le MNT si absente) et **tous les lacs et rivières nommés**,
  affichés progressivement par zoom et par importance (taille du lac, longueur de la rivière, altitude, population) ;
  **noms de rues progressifs** (23 367 libellés z12 en zone habitée, plus les grands axes z10/z11 et les rues locales
  nommées du détail z12–z14 à zoom rapproché) placés sans chevauchement, désactivables via l'option « Noms de rues ».
  **Les villes et villages ont toujours priorité** : leur rectangle est réservé en premier, puis montagnes/collines,
  lacs/rivières, bassins, et enfin les noms de rues qui ne remplissent que l’espace restant. Aucun libellé n'est placé
  sous la barre latérale, les contrôles, la mini-carte ou le HUD.
- **Navigation façon Google Maps 3D** : clic gauche + glisser pour déplacer la carte, clic droit (ou bouton du milieu)
  + glisser pour pivoter/incliner, molette pour zoomer vers le curseur, double-clic pour voler vers un lieu ; contrôles
  à l'écran **+ / −**, **2D/3D** et **boussole** (retour au nord) ; clavier WASD/flèches et 8 points de vue prédéfinis.
- **Cadre rectangulaire et extensible** : l'emprise est configurable dans `config/region.json` ; le pipeline de
  données accepte n'importe quelle boîte géographique, et les plugins peuvent ajouter des couches, contrôles, overlays,
  commandes, sources et points de vue.
- **Plugins** : architecture inspirée de l'approche « couches + sources + providers » de `gods-eye-view`, adaptée à un
  moteur local. Six plugins intégrés et trois plugins externes chargés à chaud depuis `plugins/` sans recompilation
  (67 contrôles, 12 groupes), un champ de recherche intelligente.
- **Performance** : 60 images/s en 1080p et 1440p sur la Quadro RTX 5000 de la station, 4K avec résolution interne
  adaptative (voir [Performances](#performances)), rendu 2D natif superposé, aucune bibliothèque tierce dans le bundle.

## Démarrage rapide

Les données locales (`data/`, ≈ 550 Mo) sont déjà présentes dans ce dossier de travail. Pour lancer l'application :

```bash
npm run build
npm start
# → http://127.0.0.1:4173/
```

`npm start` sert le build de production, les données locales et les plugins. Options : `--port 4180`, `--host 0.0.0.0`
(déconseillé, l'application n'a pas d'authentification), `--open` pour ouvrir le navigateur. `npm run start:open` fait
la même chose avec ouverture automatique.

Pour le développement avec rechargement à chaud :

```bash
npm run dev
# → http://127.0.0.1:5173/
```

### Clone neuf : reconstruire les données

`data/`, `dist/`, `node_modules/` et `.venv/` sont ignorés par Git. Sur une nouvelle machine :

```bash
npm run setup
```

`setup` crée un environnement Python `.venv` (avec `--system-site-packages`), installe `pyshp`, installe les
dépendances npm si besoin, puis exécute `npm run data:build`. Prérequis : Node ≥ 24, Python ≥ 3.11 avec `numpy`,
`Pillow` et `requests`, accès réseau pour le premier téléchargement (tuiles MNT, imagerie, vecteurs, HydroBASINS).
Compter quelques minutes au premier passage ; les tuiles sont ensuite mises en cache dans `data/cache/`.

Étapes séparées : `npm run data:dem`, `data:imagery` (les 6 sources + fusion dérivée ; arguments possibles : `google esri s2cloudless-2025 fusion`),
`data:vectors`, `data:streets` (noms de rues z12), `data:watermask`, `data:basins`, `data:manifest`, `data:verify`.
Le premier build télécharge aussi les tuiles Google (1 749), EOX (2 × 1 749), GIBS (~460) et USGS (1 749), soit quelques
minutes supplémentaires, puis les mises en cache. Les données à la demande (imagerie HD, couches Données Québec, rues/eau
détaillées) sont conservées séparément dans le dossier **`cache/`** (voir [Cache local et mode hors-ligne](#cache-local-et-mode-hors-ligne)).

## Utilisation

![Québec–Charlevoix à 30×](docs/screenshots/quebec-charlevoix-30x.jpg)

| Action | Effet |
|---|---|
| Clic gauche + glisser | Déplacer la carte (la cible suit le curseur) |
| Clic droit ou bouton du milieu + glisser | Pivoter / incliner la caméra |
| Molette | Zoomer / dézoomer vers le curseur |
| Double-clic | Voler vers le point cliqué et se rapprocher |
| Boutons `+` / `−` (à droite) | Zoom avant / arrière |
| Bouton `2D` / `3D` (à droite) | Bascule vue de dessus (nord en haut) ↔ relief incliné |
| Boussole (à droite) | Revenir au nord |
| `W A S D` / flèches | Déplacer la cible |
| `Q` / `E` | Pivoter par pas de 15° |
| `R` / `V` | Incliner la caméra |
| `+` / `-` | Zoom avant / arrière |
| `1` … `8` | Points de vue prédéfinis |
| `T` / `0` | Vue de dessus / vue initiale |
| `Espace` | Rotation automatique |
| `H` ou `?` / `Échap` | Ouvrir / fermer l'aide |
| `F` | Plein écran |

La barre latérale regroupe l'exagération du relief et les contrôles **générés par les plugins** : altimétrie
(hypsométrie, imagerie, **imagerie haute résolution**, **source d’imagerie**), courbes de niveau, eau et rivières,
**noms de lacs et rivières**, bassins versants (activation, opacité, libellés), routes et frontières, villes et villages,
**montagnes et collines**, **noms de rues** (désactivables), **Données Québec** (Cadastre, GRHQ, LiDAR et leurs
opacités), plus les réglages du soleil, la graticule et la mini-carte. Le bas de
l'écran affiche les performances (FPS, millions de triangles, résolution du tampon, zoom vectoriel actif) et la sonde
sous le curseur.

![Gaspésie à 28×](docs/screenshots/gaspesie-28x.jpg)

![Grand Montréal](docs/screenshots/montreal.jpg)

![Montréal rapproché : noms de villes et de rues](docs/screenshots/montreal-rues.jpg)

![Orthomosaïque fusionnée ultra-précise de Montréal centre](docs/screenshots/fusion-ortho.jpg)

*Orthomosaïque locale **ultra-précise** (Google z18 + Esri z16, recalage par corrélation de phase, correction du vignettage radial par tuile, harmonisation couleur, raccords fondus) publiée comme tuiles HD de la source `fusion` ; bâtiments 3D, rues et libellés restent superposés.*

### Occlusion terrain : libellés 2D et détails 3D derrière les montagnes

Les libellés 2D (villes, montagnes, eau, bassins, rues) sont testés par ligne de vue sur le MNT : ceux dont le lieu est caché par une crête ne sont plus dessinés par-dessus le relief. Les rubans et bâtiments 3D (`DetailLayer`, `NetworksLayer`, `VectorLayer`, `BasinLayer`) appliquent le même test d’occlusion dans leurs shaders de fragments : les routes, rails, ponts et bâtiments situés derrière une montagne sont masqués, tandis que les ponts réellement visibles au-dessus de la silhouette restent affichés. Le repère de recherche reste toujours visible.

### Territoire, santé & socio-économique

Le module **Territoire, santé & socio-économique** ajoute les **hôpitaux** (OSM), les **découpages administratifs** (régions, MRC, municipalités — MERN), une **choroplèthe socio-économique** (population, densité, évaluations, RFU/unité, indice RFU — MAMH 2025), les **écoles et l’indice de défavorisation** (MEQ/INSPQ 2025-2026), avec une **fiche au clic** (municipalité, hôpital, école). Le **relief LiDAR HRDEM 1 m** (CanElevation/Québec) raffine les normales du terrain et les hauteurs 3D des arbres et bâtiments dans la zone Montréal. Détails : [docs/TERRITORY.md](docs/TERRITORY.md), [docs/RELIEF_HRDEM.md](docs/RELIEF_HRDEM.md).

### Signets locaux et lieux enregistrés Google Takeout

Le bouton **🔖** ouvre le panneau **Signets & lieux enregistrés** : ajout de la vue actuelle, édition (nom, liste, note, adresse, coordonnées), suppression, repères ★ sur la carte et vol vers le lieu. Les lieux enregistrés d’un compte Google Maps s’importent via **Google Takeout** (`Saved Places.json`, KML ou CSV), s’éditent localement puis s’exportent en **KML** (Google My Maps), GeoJSON ou CSV — Google n’expose pas d’API publique pour éditer directement les listes du compte. Détails : [docs/BOOKMARKS.md](docs/BOOKMARKS.md).

### Chaîne IA locale (segmentation, détection, saisonnalité simulée)

Les modèles ouverts sont installés dans `.venv` : SegFormer b0 (segmentation ADE20k), Depth Anything V2 Small (profondeur relative), Grounding DINO tiny (détection zero-shot) et SD-Turbo fp16 (synthèse saisonnière img2img). `npm run ai:detect`, `npm run ai:refine3d` et `npm run ai:season` produisent localement masques/détections/boîtes, un modèle de végétation raffiné et des variantes saisonnières simulées (**HyperMap Automne/Hiver/Printemps (IA simulée)**, tuiles z16–z17 Montréal, repli réel ailleurs). Détails, sorties et limites : [docs/AI_LOCAL.md](docs/AI_LOCAL.md).

### Source HyperMap Master (paramétrable, multi-sources)

La source d’imagerie **HyperMap Master** combine le bitmap fusionné harmonisé et des tuiles HD composites choisies par tuile/zoom (dépôt privé, cache Google local, Esri, repli z20 Esri agrandi), avec un rehaussement réglable dans le shader du terrain (profil Naturel/Ultra/Analytique/Personnalisé, netteté, contraste, saturation — groupe *Altimétrie*). S’y ajoute la **végétation 3D reconstituée** multi-sources (`npm run data:3d`, couche WebGL *Végétation 3D*, échelle et densité paramétrables). Spécification et limites : [docs/HYPERMAP_MASTER.md](docs/HYPERMAP_MASTER.md).

### Calques, ordre de superposition et transparence

Les calques sont **distribués dans chaque module** : chaque plugin porte ses propres calques (opacité, ordre ↑/↓ ou glisser-déposer intra-stade) et un **interrupteur maître**, et chaque groupe de modules (*Socle — imagerie, relief & données*, *Scène 3D*, *Habillage — repères, capteurs & outils*) possède son propre interrupteur maître. Couper un module/groupe masque ses calques sans effacer les opacités choisies ; **Réinitialiser** restaure ordre, opacités et interrupteurs. Spécification complète et configuration par défaut :
[docs/LAYERS.md](docs/LAYERS.md).

### Saisonnalité : reconstitution IA (pas un filtre)

Le filtre saisonnier par shader a été retiré : la saisonnalité sera une **reconstitution par IA** multi-sources et
multi-années, avec un cache de modèle de scène riche plutôt que des tuiles photo. `npm run season:model` construit
`cache/season-model/` (grille 1024×512, 20 canaux float16 : verdure/luminance Sentinel-2 2020/2025, GIBS 2024,
Esri/Google local, deltas inter-annuels, végétation, urbain, neige, eau, altitude, pente, canopée, confiance).
Architecture inspirée des stratégies de Microsoft Flight Simulator (extrapolation IA type Blackshark, lissage des
ruptures de couleur entre bandes, tuiles annotées pour l’apprentissage, génération de détail, LOD/atmosphère),
matériel local (2 × RTX 5000, 2 × Xeon 40 threads, 125 Go) et feuille de route : [docs/SEASONAL_AI.md](docs/SEASONAL_AI.md).

### Imagerie satellite : cinq sources (+ Google Satellite en opt-in) + fusion locale multi-sources

Le sélecteur **Source d’imagerie** (groupe *Altimétrie*) commute entre cinq mosaïques locales construites par
`npm run data:imagery`, plus **Google Satellite** en option *opt-in* (non téléchargée par le build standard, voir ci-dessous) ; la bascule est instantanée une fois la texture chargée (cache GPU par source). Pour voir
l’imagerie seule, désactiver *Teinte altimétrique* et *Bassins versants*.

| Source | Mosaïque | Résolution / particularité | Attribution et conditions |
|---|---|---|---|
| **Google Satellite** *(opt-in, usage local uniquement)* | z10, 1 749 tuiles | Très haute résolution ; tuiles natives disponibles jusqu’à **z20** (~0,1 m/px) en HD, y compris en zone rurale | Google, Airbus, Maxar, CNES/Airbus, USGS, AeroGRID, IGN — conditions Google Maps ; téléchargement/cache local uniquement, ne pas redistribuer |
| **Esri World Imagery** (défaut) | z10, 1 749 tuiles | Très haute résolution, imagerie commerciale | Esri, Maxar, Earthstar Geographics, and the GIS User Community — conditions Esri |
| **Sentinel-2 cloudless 2025** (EOX) | z10, 1 749 tuiles | 10 m, sans nuages, millésime 2025 ; tuiles sans données complétées par Esri | Sentinel-2 cloudless 2025 by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2025) — CC BY-NC-SA 4.0 (usage non commercial ; licence commerciale auprès d’EOX) |
| **Sentinel-2 cloudless 2020** (EOX) | z10, 1 749 tuiles | 10 m, sans nuages, millésime 2020 ; évolution pluriannuelle | Sentinel-2 cloudless 2020 by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2020) — CC BY-NC-SA 4.0 |
| **NASA GIBS — MODIS Terra (2024-09-15)** | z9, ~460 tuiles | ~250–500 m, image quotidienne d’une journée claire (nuages résiduels, aspect naturel) | NASA EOSDIS GIBS — MODIS Terra Corrected Reflectance True Color, 2024-09-15 |
| **USGS NAIP (États-Unis) + repli Esri** | z10, 1 749 tuiles | Orthophotos NAIP côté américain ; Esri au Québec/Canada (1 436 tuiles de repli) | USGS The National Map / NAIP ; Esri World Imagery ailleurs |

Les fichiers `data/raster/imagery-<id>.jpg` (5 fichiers / 36 Mo, + `imagery-google.jpg` 9,9 Mo si opt-in activé) et `imagery.json` décrivent les sources ; le manifeste
et le pied de page reprennent les attributions.

**Google Satellite (opt-in local uniquement).** Le build standard ne télécharge pas Google : la source porte `optIn: true` dans `config/region.json` et est ignorée par `npm run data:build`. Pour l’activer explicitement sur votre poste, après avoir vérifié et accepté les [conditions Google Maps](https://developers.google.com/maps/terms) pour un usage **strictement local et personnel** :
```bash
npm run data:imagery -- google
npm run data:build -- manifest verify
```
Aucune tuile Google n’est incluse dans le dépôt ; le cache local (`cache/hd-tiles/google/`) reste chez vous et ne doit pas être redistribué ni utilisé pour un service public/commercial.

**Imagerie à résolution maximale (tuiles natives).** Dès que la caméra est à ≤ 140 km et que « Imagerie haute
résolution » est activée, le client télécharge les **tuiles natives Web Mercator** de la source via le proxy local
(`/api/imagery-tile/<source>/<z>/<x>/<y>`, cache local `cache/hd-tiles/<source>/<z>/`), les assemble dans un canvas puis
les dresse sur le relief :
- **Google Satellite** : tuiles natives jusqu’à **z20** (~0,1 m/px au Québec ; données réelles même en zone rurale) ;
- **Esri World Imagery** : tuiles jusqu’à **z19** (~0,2 m/px ; z19 peut être vide/upsamplé hors des grands centres) ;
- **Sentinel-2 cloudless 2020 / 2025** : tuiles EOX jusqu’à **z14** (~6,7 m/px au Québec, natif 10 m) ;
- **NASA GIBS** et **USGS NAIP** n’ont pas de tuiles HD : ils utilisent la mosaïque régionale 8192×4096.

Le zoom de mosaïque est choisi **le plus élevé possible** pour l’emprise visible (18 % de marge) dans un budget de
**320 tuiles et 6144 px** par côté (ex. : z16, ~300 tuiles, mosaïque ~5600×3500 px à 4 km de distance, soit une
résolution égale ou supérieure à celle de l’écran). Pour des images plus précises que la mosaïque Esri régionale
(surtout en zone rurale), choisir **Google Satellite** comme source d’imagerie. Le temps de chargement du premier
affichage d’une zone est de quelques secondes, puis les tuiles sont servies par le cache local `cache/hd-tiles/` et le
cache navigateur (et donc disponibles hors-ligne ; voir `npm run cache:preload`). La mosaïque est en Web Mercator : le
shader convertit la latitude équirectangulaire en ordonnée Mercator (`uHdMerc`, `uLatRange`) pour un alignement exact
avec le MNT, le cadastre et la GRHQ. La bascule « Imagerie haute résolution » du groupe *Altimétrie* est indépendante de
la source, du cadastre et des couches hydrographiques. L’endpoint `/api/imagery-hd/<source>` (export EPSG:4326) reste
disponible pour compatibilité et tests, mais n’est plus utilisé par le client.

![Sentinel-2 cloudless 2025 sans teinte hypsométrique](docs/screenshots/imagerie-sentinel2.jpg)

### Couches optionnelles Données Québec

Le plugin intégré **Données Québec (optionnel)** ajoute trois couches désactivées par défaut, avec activation et opacité
réglables. Contrairement au reste de l’application, elles sont chargées **à la demande depuis les services en ligne du
gouvernement du Québec** : le navigateur appelle le proxy local (`/api/overlay/<id>?bbox=...`), qui construit la requête
WMS/ArcGIS, met l’image en cache dans `cache/overlays/` et la renvoie. Une connexion Internet est donc requise au
premier affichage de chaque zone ; les affichages suivants sont servis par le cache local (et fonctionnent donc
hors-ligne).

| Couche | Service source | Échelle d’affichage | Remarques |
|---|---|---|---|
| **Cadastre du Québec (lots)** | ArcGIS REST `Cadastre_allege/MapServer/export` (lots rénovés, limites en cyan clair) | **Zoom maximal : distance caméra ≤ 7,5 km** (le service exige une échelle ≤ 1:30 000) | Emprise carrée de ±3,6 km autour de la cible, export **2048 px** en EPSG:4326 ; limites de lots recolorées en cyan clair à l’affichage (le service ne renvoie que des contours, remplissage transparent) pour rester lisibles sur l’orthophoto ; opacité par défaut 70 %, dessinées au-dessus de l’imagerie HD |
| **GRHQ — hydrographie détaillée** | WMS détaillé `GRHQ_WMS` (20 couches : surfaces, cours d’eau permanents/intermittents, rives, sens d’écoulement, jonctions) | Distance caméra ≤ 450 km | Emprise visible + 18 %, image jusqu’à 2048 px ; style WMS officiel (surfaces bleu clair, rives vertes, toponymes) |
| **Lits d’écoulement potentiels LiDAR** | WMS `geoegl.msp.gouv.qc.ca` — couche `hydrolidar_lits` (MRNF) | **Zoom rapproché : distance caméra ≤ 32 km** (le WMS ne rend rien au-delà de ~60 km d’emprise) | Emprise carrée de ±21 km autour de la cible ; couverture partielle (secteurs acquis par LiDAR aérien ; réseau fin bleu) |

**Détail vectoriel, cohérence et alignement.** Pour corriger deux limites du jeu régional (masque d’eau 8192×4096
grossier à 170 m/px, voirie z11 limitée aux grands axes), l’application charge à la demande des tuiles OpenMapTiles
z12–z14 autour de la cible via `/api/detail?z=…&bbox=…` :
- distance ≤ 5,5 km : **z14** (rues mineures/résidentielles, ruisseaux, plans d’eau fins, noms de rues et d’eau) ;
- ≤ 14 km : **z13** ; ≤ 30 km : **z12** (emprise carrée élargie si la vue est rasante, plafonnée à 81 tuiles ; au-delà,
  la voirie/rivières régionales z11 restent affichées) ;
- les **polygones d’eau** z12–z14 sont triangulés (earcut) et drapés sur le relief, les ruisseaux et rivières sont des
  rubans GPU : ils s’alignent sur l’imagerie HD et remplacent visuellement le masque d’eau régional au zoom rapproché ;
- quand **GRHQ** ou **LiDAR** (couches officielles, peintes dans le shader du terrain avant ce détail) sont actifs, les
  polygones d’eau et ruisseaux OSM détaillés sont **masqués** pour ne jamais superposer deux jeux hydrographiques
  divergents : la GRHQ officielle, alignée avec le cadastre du Québec, fait alors référence ;
- **corrélation et alignement** : les images WMS/ArcGIS (cadastre, GRHQ, LiDAR) sont demandées en **EPSG:4326**
  (`imageSR=4326`, WMS 1.1.1 `srs=EPSG:4326`) puis échantillonnées dans le même repère équirectangulaire que le terrain
  et l’imagerie, sans décalage de reprojection. Les services ArcGIS `export` **ajustent l’emprise pour conserver le
  rapport d’aspect de l’image** (`adjustAspectRatio`) : les dimensions demandées sont donc calculées dans le rapport
  d’aspect **en degrés** de la bbox (`imageSizeFor`) et non en kilomètres, sinon le cadastre était étiré de ~40 % et
  l’imagerie HD décalée de ~20 %. L’imagerie HD en tuiles Web Mercator est elle convertie en latitude Mercator dans le
  shader. Résultat : cadastre, GRHQ, rues/plans d’eau détaillés et imagerie HD se superposent au même endroit ; les
  couches Données Québec sont dessinées au-dessus de l’imagerie HD et le cadastre reste visible par-dessus (test de
  pixels e2e) ; pour une hydrographie officielle alignée au cadastre, activer GRHQ (qui masque les plans d’eau OSM) ;
- les villes et villages sont toujours placés avant les noms de rues et d’eau, qui ne prennent que l’espace libre.

**Fiche de lot cadastrale.** En mode Cadastre, un **clic simple** sur la carte (sans glisser) interroge le service
cadastral par point (`/api/cadastre/lot?lon=…&lat=…`, requête `query` ArcGIS au point) et ouvre une fiche flottante :
**numéro de lot** (`NO_LOT`), **aire** calculée depuis le polygone (m² et ha), point cliqué, clé interne (`OBJECTID`) et
source (© Gouvernement du Québec). La réponse est mise en cache dans `cache/lots/` pour être rouverte hors-ligne. Si
aucun lot n’est trouvé (hors Québec habité, zoom insuffisant) ou si le service est injoignable au premier clic, la fiche
l’indique sans bloquer la carte.

L’image est drapée sur le terrain par le shader (rectangles UV, échantillonnage RGBA, mipmaps) : elle suit le relief,
l’exagération, l’eau et l’imagerie, sans géométrie supplémentaire. Les couches restent optionnelles et n’ont aucun coût
tant qu’elles sont désactivées.

| Cadastre du Québec (zoom maximal) | Lits d’écoulement LiDAR (Lac-Saint-Jean) | GRHQ (Gaspésie) |
|---|---|---|
| ![Cadastre](docs/screenshots/cadastre.jpg) | ![LiDAR](docs/screenshots/lidar.jpg) | ![GRHQ](docs/screenshots/grhq.jpg) |

### Recherche intelligente (adresses et lieux)

Un champ **« Rechercher une adresse, un lieu… »** est placé en haut de la barre latérale :

- **Suggestions locales instantanées** (hors-ligne) sur la toponymie complète : villes/villages/lieux-dits, rues
  (23 367 libellés regroupés par nom), lacs/rivières, montagnes/collines. La recherche normalise accents, apostrophes,
  tirets et développe les abréviations courantes (`st` → saint, `boul` → boulevard, `mt` → mont, `rte` → route…),
  accepte les préfixes de mots et une petite faute de frappe ; les résultats sont classés par pertinence, type et
  population/proximité. Exemples : `st-jean`, `mont tremblant`, `boul st-laurent`, `lac st-jean`.
- **Adresses et lieux géocodés** via **Nominatim (OpenStreetMap)** quand le service est joignable : requête limitée à
  6 résultats, User-Agent identifiable, délai minimal de 1,1 s entre requêtes et **cache disque dans `cache/search/`**
  (une recherche déjà effectuée reste disponible hors-ligne). Exemple d’adresse : `363 rue Saint-Joseph est Québec`.
- **Sélection d’un résultat** (clic, ↑/↓ + Entrée) : la caméra vole vers le lieu, un **repère** orange avec étiquette est
  dessiné sur la carte, et l’URL (permalien) suit la nouvelle vue. Navigation clavier (↑/↓, Entrée, Échap), bouton × pour
  effacer le champ et le repère.
- **API** : `GET /api/search?q=…&lat=…&lon=…&online=0|1` (résultats locaux immédiats avec `online=0`, fusion adresses en
  ligne avec `online=1`) ; service `server/search-proxy.mjs` ; le panneau 💾 du cache compte la catégorie `search`.
- **Hors-ligne** : les suggestions locales fonctionnent sans Internet ; les recherches d’adresses déjà effectuées
  proviennent du cache `cache/search/` ; en cas d’indisponibilité de Nominatim, un pied de liste l’indique et seuls les
  résultats locaux sont affichés. L’usage de Nominatim doit respecter sa
  [politique d’usage](https://operations.osmfoundation.org/policies/nominatim/) (pas d’extraction massive, cache autorisé).

### Toponymie complète : villes, montagnes, collines, lacs et rivières

Les libellés ne se limitent plus aux 900 lieux / 600 sommets des packs vectoriels : `scripts/fetch-toponyms.mjs`
interroge l’API Overpass d’OpenStreetMap (réponses brutes mises en cache dans `data/cache/toponyms/`) et produit
`data/labels/toponyms.json` (~11 Mo) :

| Catégorie | Contenu | Traitement |
|---|---|---|
| **Villes et villages** | 13 457 entrées : `city` 98, `town` 593, `village` 3 973, `hamlet` 3 459, `locality` 5 277, `isolated_dwelling` 57 | Déduplication par nom et proximité (~3 km), tri classe → population → nom |
| **Montagnes et collines** | 8 797 entrées (`natural=peak` 8 665, `natural=hill/ridge` 132), altitude OSM corrigée (pieds/aberrations) ou complétée depuis le MNT | Tri altitude décroissante ; altitudes affichées pour les sommets et collines |
| **Lacs et rivières** | 61 557 lacs/réservoirs/étangs nommés (`natural=water`, `water=lake/reservoir/pond`) + 4 221 rivières (`waterway=river`/`water=river`, 9 685 ancrages répartis le long des cours, un par ~8 km) = 71 242 libellés d’eau | Lacs triés par taille (aire de la bbox), rivières par étendue ; scores comparables pour la priorité |

Affichage progressif et performance :
- les listes sont chargées une fois avec le manifeste (`manifest.toponyms`) et pré-triées ; le rendu utilise l’emprise
  visible (`frame.visibleBBox`, calculée en cache ~450 ms) pour ne projeter que les libellés de la vue ;
- **villes** : `city`/`town` à tous les zooms, `village` dès z9, `hamlet` dès z10, `locality`/`isolated_dwelling` dès z11 ;
- **montagnes/collines** : filtre d’altitude à vue régionale (≥ 900 m à z≤7, ≥ 650 m à z8, ≥ 350 m à z9, toutes à z≥10) ;
- **eau** : seuil de score décroissant avec la distance (≥ 50 à > 500 km, ≥ 30 à > 300 km, ≥ 15 à > 150 km, ≥ 6 à > 75 km,
  ≥ 2 à > 35 km, 0 en deçà) ; passages séparés **lacs puis rivières** pour que les grands lacs aient leur chance avant les
  longues rivières ; étangs et ruisseaux locaux réservés aux vues rapprochées ; les noms venant du détail z12–z14 sont
  ajoutés en dernier ;
- chaque famille a un plafond de placement et de tentatives (ex. 220 villes, 140 montagnes, 180 noms d’eau) pour
  préserver 60 FPS ; les libellés en conflit sont omis et réapparaissent en zoomant/déplaçant la vue ; ils sont
  désactivables par les contrôles « Villes et villages », « Montagnes et collines » et « Noms de lacs et rivières ».

### Cache local et mode hors-ligne

HyperMap est conçue pour un **usage local autonome**. Deux dossiers sont ignorés par Git et générés localement :

| Dossier | Contenu | Rôle |
|---|---|---|
| **`data/`** | MNT, 6 mosaïques d’imagerie, vecteurs z6–z11, masque d’eau, bassins, noms de rues, toponymie (~11 Mo), manifeste | **Données de base entièrement locales** : la carte, le relief, les frontières, les villes/villages, les montagnes/collines, les lacs/rivières et les noms de rues fonctionnent **sans Internet** |
| **`cache/`** | `hd-tiles/` (Google/Esri/Sentinel-2), `overlays/` (Cadastre, GRHQ, LiDAR), `detail/` (tuiles z12–z14), `lots/` (fiches de lots), `search/` (adresses Nominatim), `gev/`, `realty/` | **Cache local à la demande** : tout ce qui est consulté une fois est conservé sur disque et re-servi sans Internet ; dossier surchargeable par `HYPERMAP_CACHE_DIR` |

Le dossier `cache/` est créé automatiquement par le serveur (proxy d’overlays, tuiles HD, détail, fiches de lots,
recherches) ; l’interface n’a plus besoin du réseau pour les données de base, et les couches optionnelles/détail/HD
fonctionnent hors-ligne pour les zones déjà consultées ou préchargées.

**Le cache est toujours prioritaire, même quand Internet est disponible** : le serveur lit d’abord le disque (images
WMS/ArcGIS, tuiles HD, tuiles z12–z14, fiches de lots, recherches Nominatim) et ne contacte l’amont qu’en cas de miss.
Côté navigateur, les retours sur un lieu déjà visité sont **instantanés** dans la session grâce à des caches mémoire :
mosaïques HD conservées (LRU, avec réutilisation d’une mosaïque couvrant la vue), textures des couches Données Québec
réutilisées par emprise (LRU par couche), réponses `/api/detail` gardées en mémoire côté serveur et en cache HTTP
(`Cache-Control: private, max-age=3600`), tuiles HD en cache HTTP 24 h et **mosaïques HD assemblées conservées dans
Cache Storage** (`hypermap-hd-v1`, jusqu’à 24 entrées) pour accélérer les rechargements. Seul un rechargement complet
de l’application reprend le démarrage normal (manifeste, MNT, vecteurs de base). Un clic sur le bouton **💾** de la barre supérieure ouvre le
panneau **Cache local et mode hors-ligne** (chemin, taille, nombre de fichiers par catégorie, état en ligne/hors-ligne) ;
un badge **« Hors-ligne · cache local »** apparaît automatiquement quand le navigateur perd la connexion.

Outils en ligne de commande :

```bash
npm run cache:stats                                      # taille et fichiers par catégorie
npm run cache:preload -- --preset montreal --dist 6 --cadastre   # précharge une vue (HD + détail + couches)
npm run cache:preload -- --url "http://127.0.0.1:4173/?lon=-73.575&lat=45.507&dist=4.2&pitch=62&immediate=1&cadastre=1&grhq=1"
npm run cache:clear -- --yes                             # vide le cache local
```

`cache:preload` pilote le vrai client dans Chrome headless (même code que l’application) pour télécharger exactement les
tuiles, images de couches et plans d’eau nécessaires à la vue, puis les écrire dans `cache/`. Un permalien
(`--url`) préchargé peut ensuite être rouvert **sans Internet** (le serveur local et `data/` restent nécessaires ;
`cache/` peut être copié/sauvegardé avec `data/` pour un poste hors-ligne). Les échecs réseau amont sont signalés
proprement (toasts) sans bloquer la carte de base ; les réponses déjà en cache restent prioritaires.

### Paramètres d'URL

| Paramètre | Exemple | Effet |
|---|---|---|
| `view` | `?view=gaspesie` | Applique un préréglage (`sud-quebec`, `montreal`, `quebec-charlevoix`, `gaspesie`, `saguenay`, `estrie`, `laurentides`, `cote-nord`) |
| `lon`, `lat`, `dist`, `yaw`, `pitch` | `?lon=-70.9&lat=47.2&dist=220&pitch=35` | Caméra personnalisée (ajouter `immediate` pour sauter l'animation) |
| `exag` | `?exag=45` | Exagération initiale (1 à 80) |
| `dpr` / `scale` | `?dpr=1.5` ou `?scale=0.8` | Force la résolution du tampon WebGL au lieu du mode adaptatif |
| `help=1` | `?help=1` | Ouvre l'aide au démarrage |
| `imagerySource`, `hdImagery`, `imagery`, `cadastre`, `grhq`, `lidar`, `roads`, `water`, `basins`, `contours`, `hypsometric`, `places`, `peaks`, `roadNames`, `boundaries`, `basinOpacity`, `cadastreOpacity`, `grhqOpacity`, `lidarOpacity`… | `?cadastre=1&grhq=1&imagerySource=s2cloudless-2025` | Réglages et couches (booléens `1`/`0`, nombres, source d’imagerie validée contre le manifeste) |

### Permalien : l’URL suit la vue

L’adresse de la barre du navigateur est **mise à jour automatiquement** (via `history.replaceState`, sans créer
d’entrées d’historique) dès que la caméra se stabilise ou que les couches changent : elle contient toujours `lon`, `lat`,
`dist`, `yaw`, `pitch`, `immediate=1`, `exag` si différent de 3, et uniquement les réglages/couches non par défaut. Le
bouton **🔗 Copier le lien de la vue** de la barre supérieure copie cette URL. Il suffit de la rouvrir pour retrouver
exactement la même vue, la même source d’imagerie et les mêmes couches (les paramètres `dpr`/`scale` sont conservés ;
la rotation automatique n’est pas partagée). Exemple :

```
http://127.0.0.1:4173/?lon=-71.245&lat=46.825&dist=4.2&yaw=0&pitch=89&immediate=1&exag=1&cadastre=1&grhq=1
```

## Architecture

```
┌──────────────────────────── navigateur (Chrome/WebGL2) ────────────────────────────┐
│  index.html + src/style.css                                                       │
│  src/main.ts ── Store réactif ── PluginHost ── AppUI (DOM, contrôles, HUD)        │
│         │                         │ API plugins (controls, overlays, commands…)   │
│         ▼                         ▼                                                │
│  HypermapRenderer (src/engine)                                                     │
│   ├─ Camera orbitale (lissage, clamp, matrices, raycast écran)                     │
│   ├─ TerrainLayer   MNT R16F + normales RG8 + imageries multi-sources + bassins     │
│   │                 + masque d'eau + 3 overlays WMS/ArcGIS ; quadtree LOD 48×48    │
│   ├─ DynamicOverlayLayer  images Cadastre/GRHQ/LiDAR via /api/overlay, cache local │
│   ├─ HdImageryLayer      tuiles natives HD Google/Esri/EOX via /api/imagery-tile   │
│   ├─ NetworksLayer       rails régionaux + lignes électriques drapés sur le relief │
│   ├─ DetailLayer         rues locales/ruisseaux/plans d'eau z12–z14 via /api/detail│
│   ├─ VectorLayer    rivières / routes / frontières en rubans GPU par zoom          │
│   ├─ BasinLayer     contours des bassins densifiés                                 │
│   └─ OverlayManager canvas 2D : BuiltinOverlay + overlays des plugins               │
│  Sources (src/sources) : manifeste, HMPK, Heightfield CPU (sonde + raycast), bassins│
└────────────────────────────────────────────────────────────────────────────────────┘
        │ /data/*.json, *.f16, *.bin, *.hmpk, *.png, *.jpg   │ /api/plugins, /api/overlay*, /api/detail
        ▼                                                    ▼
   data/ (généré par scripts/)              plugins/*/ + proxies WMS/ArcGIS/tuiles (cache disque)
        ▲
        │ scripts/build-data.mjs orchestre Python + Node
   sources ouvertes : Terrarium, Esri World Imagery, EOX, NASA GIBS, USGS, OpenFreeMap/OpenMapTiles/OSM, HydroBASINS
```

### Rendu du terrain

- **Maillage** : quadtree sur l'emprise, patches de 48×48 cellules sélectionnés par erreur de projection
  (seuil 240 px) et testés contre le frustum ; jupes (skirts) pour masquer les fissures inter-niveaux.
- **Vertex shader** : échantillonne la heightmap R16F (niveau de mip adapté au patch), applique
  `z = altitude_m / 1000 × exagération`.
- **Fragment shader** : normale dérivée du relief réel × exagération plafonnée (10×) pour l'ombrage, rampe
  hypsométrique, imagerie satellite, teinte des bassins, contours 100 m / 500 m anti-aliasés par `fwidth`, occlusion de
  vallée à basse fréquence, reflet spéculaire discret, eau (fresnel + vaguelettes estompées à distance), brume
  atmosphérique.
- **Routes et rivières** : rubans pré-extrudés par zoom (z6–z11), élargis à l'écran selon la distance, surélevés de
  quelques dizaines de mètres (indépendamment de l'exagération) pour éviter le z-fighting ; contour sombre puis
  remplissage pour les routes ; pointillés pour les frontières.
- **Bassins** : remplissage par texture RGBA peinte dans le shader du terrain, contours en rubans densifiés (≤ 4 km)
  pour épouser le relief.
- **Peaufinage** : `preserveDrawingBuffer` pour l'export PNG, canvas WebGL transparent laissant voir un dégradé de ciel
  CSS, blending alpha séparé pour préserver l'opacité, MSAA matériel.

### Résolution adaptative

Le tampon WebGL vise environ **4,8 Mpx** : en 4K (8,3 Mpx), le rendu 3D est calculé en 2921×1643 (×0,76) puis agrandi
par le compositeur, tandis que l'overlay 2D (libellés, échelle, sonde) reste en 3840×2160. En 1080p et 1440p, le
tampon est natif. `?dpr=` ou `?scale=` permettent de forcer un autre réglage.

## Plugins

L'API publique est décrite dans [`src/plugin-api.ts`](src/plugin-api.ts). Un plugin est un simple module ES :

```js
// plugins/mon-plugin/hypermap.plugin.json
{ "id": "mon-plugin", "name": "Mon plugin", "version": "1.0.0", "description": "…", "entry": "index.js" }

// plugins/mon-plugin/index.js
export default {
  id: 'mon-plugin', name: 'Mon plugin', version: '1.0.0',
  activate(api) {
    api.controls.add({
      id: 'mon-toggle', label: 'Mon calque', type: 'toggle',
      get: () => api.state.get('monCalque') ?? false,
      set: (v) => api.state.set('monCalque', v),
    });
    api.overlays.register({
      id: 'mon-overlay', title: 'Mon overlay', zIndex: 80,
      draw(ctx, frame) {
        if (!frame.state.monCalque) return;
        const p = frame.project(-71.2, 46.85, 0); // pixels CSS, altitude prise en compte
        ctx.fillStyle = '#ff9d3c'; ctx.beginPath(); ctx.arc(p.x, p.y, 6, 0, Math.PI * 2); ctx.fill();
      },
    });
  },
};
```

- **Découverte** : `GET /api/plugins` liste les dossiers de `plugins/` contenant `hypermap.plugin.json` (même route en
  développement Vite et en production). Le client importe dynamiquement `/plugins/<dossier>/<entry>`.
- **Contrôles déclaratifs** : `toggle`, `slider`, `select`, `buttons`, `note` sont rendus automatiquement dans la barre
  latérale, groupés par plugin, avec un badge « plugin externe ».
- **Overlays 2D** : canvas au-dessus de la scène, avec `frame.project(lon, lat, liftMeters)`, `frame.heightAtUv`,
  `frame.domain`, `frame.camera`, `frame.pose`, l'état courant et le temps. `zIndex` ordonne les overlays (la graticule
  est à −5, la mini-carte à 100).
- **Cycle de vie** : `PluginHost` isole les erreurs (un plugin cassé n'empêche pas les autres de fonctionner), annule
  ses contributions en cas d'échec d'activation et expose `deactivate(id)` pour tout retirer (contrôles, overlays,
  commandes, sources, préréglages, abonnements).
- **Autres points d'extension** : `api.commands.register`, `api.presets.register` (points de vue),
  `api.sources.register` (fournisseurs de données, comme les providers de `gods-eye-view`), `api.camera`, `api.terrain`.

Plugins externes fournis :

| Plugin | Rôle |
|---|---|
| `plugins/sunlight` | Azimut et hauteur du soleil, ambiances Matin / Midi / Soir / Nord-Ouest, source `sunlight:ephemeris` de démonstration |
| `plugins/graticule` | Parallèles et méridiens projetés sur le relief, pas réglable (0,5° à 5°), libellés de coordonnées |
| `plugins/minimap` | Mini-carte hypsométrique du sud du Québec avec position de la caméra et cône de visée |

Plugins intégrés (même API, enregistrés par `main.ts`) : `altimetry`, `hydrography`, `roads`, `places`, `navigation`,
`quebec-data` (Données Québec : Cadastre, GRHQ, LiDAR).

## Données et pipeline

L'emprise par défaut est **80,5° O – 62,0° O, 43,5° N – 51,0° N** (18,5° × 7,5°, soit environ 1 398 × 832 km), centrée
sur le sud du Québec et incluant l'est de l'Ontario, le Nouveau-Brunswick, la Nouvelle-Écosse, l'Île-du-Prince-Édouard,
l'ouest de Terre-Neuve-et-Labrador, le Maine, le New Hampshire, le Vermont et le nord de l'État de New York.

| Donnée | Source | Traitement | Sortie |
|---|---|---|---|
| Relief | Terrain Tiles (Terrarium) z11, AWS Open Data / Mapzen — 6 784 tuiles | Mosaïque, rééchantillonnage bilinéaire, normales RG8, float16 | `data/dem/height.f16` (67 Mo), `normal.bin` (67 Mo), `meta.json` |
| Hôpitaux, découpages, socio-économique, écoles | OSM Overpass, MERN SDA 100k, MAMH 2024-2025, MEQ/INSPQ 2025-2026 | `scripts/data/build_territory.py` (`npm run territory:build`) | `data/territory/{hospitals,admin-boundaries,socio,schools,meta}.json` (local) |
| Relief LiDAR HRDEM 1 m | CanElevation/HRDEM (NRCan, LiDAR Québec `QC-600023_52_CMM_2024-1m`) | `scripts/data/fetch_hrdem.py` (`npm run hrdem:fetch`) + `refine_hrdem.py` | `data/hrdem/{dtm,ndsm}.f16`, `normal.png`, `meta.json` (local) |
| Détections/segmentation IA locale | SegFormer b0 ADE20k, Depth Anything V2 Small, Grounding DINO tiny | `scripts/ai/run_detection.py` (`npm run ai:detect`) + `refine_vegetation.py` | `cache/ai/detections/` + `data/3d-model/ai-detections.json` (locaux) |
| Orthomosaïques saisonnières IA simulées | Orthomosaïque Esri locale + SD-Turbo fp16 (diffusion img2img) | `scripts/ai/seasonal_synthesis.py` (`npm run ai:season`) | `cache/ai/seasonal/<saison>/ortho.jpg` + tuiles z16–z17 (local) |
| Végétation 3D reconstituée multi-sources | Orthomosaïque fusionnée, modèle de scène multi-années, MNT | `scripts/data/build_3d_model.py` (`npm run data:3d`) | `data/3d-model/vegetation.json` (instances d’arbres, local) |
| Bâtiments 3D colorés | Empreintes/hauteurs OSM z14 + couleurs de toiture/façade de l’orthomosaïque fusionnée | `scripts/data/build_3d_buildings.mjs` + `sample_building_colors.py` (`npm run data:3d`) | `data/3d-model/buildings.json` (couleurs réelles, local) |
| Plan d’approvisionnement images/détection | Cache HD, dépôt privé, STAC Sentinel-2/Sentinel-1, modèle de scène, modèles 3D | `scripts/data/plan_sources.py` (`npm run sources:plan`) | `cache/source-plan/plan.json`, `sentinel2-scenes.json`, `sentinel1-scenes.json`, `priority.json`, `history.jsonl` |
| File d’annotation/détection | Cellules prioritaires, modèle de scène, modèles 3D | `scripts/data/build_annotation_queue.py` (`npm run annotations:plan`) | `cache/annotation-queue/queue.json` |
| Imagerie (6 sources + `fusion`) | Google Satellite z10, Esri World Imagery z10, EOX Sentinel-2 cloudless 2025 et 2020 z10, NASA GIBS MODIS Terra 2024-09-15 z9, USGS NAIP z10 ; fusion dérivée des bases disponibles | Mosaïque, recadrage, rééchantillonnage Lanczos, miroir nord/sud, repli Esri ; fusion qualité/netteté/nuages/couleur | `data/raster/imagery-<id>.jpg`, `imagery-fusion.jpg`, `imagery.json`, `imagery-fusion.json` |
| Orthomosaïque fine depuis cache | tuiles HD en cache (`cache/hd-tiles/<source>/<z>/<x>_<y>.jpg`) | `scripts/data/fuse_imagery.py ortho [--repo ../hypermap-tiles --seasons …]` | `data/ortho/<nom>.jpg` + `.jgw` + `.json` ; `cache/hd-tiles/fusion/` ; dépôt privé `tiles/<saison>/<z>/…` + métadonnées inférées (quadtree reconstruit dynamiquement) |
| Vecteurs | OpenFreeMap / OpenMapTiles / OpenStreetMap, z6 à z11 | Découpage MVT, simplification Douglas-Peucker (0,1 km à z11 pour l'eau), filtrage des petits plans d'eau, rubans, lieux, sommets, noms de routes (z10/z11) | `data/vectors/z6..z11.hmpk` (2,9 Mo à 190 Mo) |
| Noms de rues | OpenFreeMap / OpenStreetMap, tuiles z12 des zones habitées | 15 860 tuiles z12 (parents z11 avec localité), extraction des classes carrossables hors jonctions/tunnels, dédoublonnage | `data/labels/streets.json` (23 367 libellés, 1,6 Mo) |
| Toponymie complète | OpenStreetMap via Overpass API (villes/villages, montagnes/collines, lacs, rivières) | Requêtes Overpass en cache `data/cache/toponyms/`, dédoublonnage, tri de priorité, altitude MNT complémentaire | `data/labels/toponyms.json` (~11 Mo : 13 457 lieux, 8 797 montagnes/collines, 71 242 libellés d’eau) |
| Eau | Polygones `water` OpenMapTiles z11 | Rasterisation 8192×4096, trous (îles) préservés | `data/raster/water-mask.png` |
| Bassins versants | HydroBASINS v1c niveau 6 (WWF / HydroSHEDS), 160 bassins dans l'emprise | Découpage, noms, palette, texture de couleurs 4096×2048, contours densifiés | `data/basins/basin-colors.png`, `basins.hmpk`, `basins.json` |
| Manifeste | Orchestrateur | Tailles, zooms, préréglages, sources d’imagerie, attributions | `data/manifest.json` |

Les **couches optionnelles Données Québec** ne sont pas préconstruites : elles sont interrogées à la demande via
`server/overlay-proxy.mjs` (Cadastre ArcGIS export, GRHQ WMS détaillé, LiDAR WMS) et mises en cache dans
`cache/overlays/` (ignoré par Git), avec les fiches de lots dans `cache/lots/`.

Le MNT conserve les altitudes du sud du Québec jusqu'au mont Washington (1 917 m OSM / 1 908 m dans le MNT) ; les
contrôles de vérification incluent le mont Jacques-Cartier (1 182 m au maillage), le mont Tremblant (926 m), Québec
(101 m) et le mont Washington.

### Format HMPK

Les packs vectoriels et les contours de bassins utilisent un conteneur binaire minimal :

```
"HMPK" (4 o) | version u32 | jsonLen u32 | binLen u32 | JSON (métadonnées + sections) | padding | sections alignées 4 o
```

Le navigateur (`src/sources/hmpk.ts`) crée des vues typées sans copie dans le fichier téléchargé ; le Node
(`scripts/lib/hmpk.mjs`) copie les sections pour ses tests et vérifications. Les sections sont décrites par
`{offset, length, count, type, itemSize}`.

### Étendre la carte

1. Modifier `config/region.json` : `bbox`, `anchor`, résolutions `heightmap` / `imagery`, `waterMask`, zooms vectoriels,
   préréglages caméra. Pour un emprise différente, ajuster aussi `config/basins-names.json` (les noms sont indexés par
   `HYBAS_ID`).
2. Lancer `npm run data:build` (les tuiles ne sont pas partagées entre emprises ; prévoir le téléchargement).
3. Rebuilder et relancer. Les plugins peuvent ajouter des préréglages et des sources sans toucher au cœur.

## Performances

Mesures sur la station de travail cible (Quadro RTX 5000 16 Go, 40 cœurs, Chrome headless avec GPU matériel via ANGLE,
`npm run benchmark`) :

| Scénario | Viewport | Tampon interne | Échelle | FPS | Triangles | Patches |
|---|---|---|---:|---:|---:|---:|
| Vue Sud du Québec, 12× | 1920×1080 | 1920×1080 | 1,00 | 60 | 1,70 M | 294 |
| Vue Sud du Québec, 12× | 2560×1440 | 2560×1440 | 1,00 | 60 | 2,65 M | 484 |
| Vue Sud du Québec, 12× | 3840×2160 | 2921×1643 | 0,76 | 38–60 | 3,35 M | 624 |
| Québec–Charlevoix, 45× | 3840×2160 | 2921×1643 | 0,76 | 49–56 | 11,24 M | 1 588 |
| Gaspésie, 30× | 3840×2160 | 2921×1643 | 0,76 | 37–60 | 8,22 M | 983 |
| Gaspésie, 60× | 2560×1440 | 2560×1440 | 1,00 | 60 | 9,10 M | 1 160 |

Le test e2e (`npm run test:e2e`) mesure également 60 FPS en 4K dans la configuration Gaspésie 30× après chargement du
pack vectoriel z11. Les chiffres varient selon la charge de la machine et le mode headless ; le benchmark est
reproductible.

### Choix de performance

- Aucun moteur tiers : ~80 Ko de JavaScript compressé (hors données), aucune étape de parsing lourde au démarrage.
- Le MNT et les textures sont téléchargés une fois depuis le disque local puis résident sur le GPU ; seuls les packs
  vectoriels du zoom courant (et du zoom demandé) sont conservés.
- Les packs z6 → z8 (3 à 14 Mo) couvrent la vue d'ensemble ; z9 (54 Mo), z10 (76 Mo) et z11 (190 Mo) sont chargés à la
  demande quand la caméra se rapproche, sans bloquer le rendu précédent.
- Le quadtree maintient quelques centaines de patches à l'écran (1 600 patches et ~11 M triangles dans le pire cas
  mesuré à 45× en 4K) au lieu d'un maillage global.
- L'eau et les bassins ne coûtent aucune géométrie : tout est peint dans le shader du terrain.
- Le tri et le rendu des libellés se font sur un canvas 2D séparé, à la résolution native de l'écran.

## Tests et qualité

```bash
npm test             # 55 tests unitaires Vitest
npm run typecheck    # TypeScript strict
npm run build        # typecheck + bundle Vite
npm run test:e2e     # 69 vérifications de bout en bout dans Chrome (serveur de production)
npm run data:verify  # intégrité des données + altitudes de référence
```

Le test e2e vérifie notamment : WebGL2 matériel, chargement des 13 plugins (12 groupes, 67 contrôles), ponts (inventaire + tabliers surélevés), menu 🔑 des clés API, zoom extrême, cache hors-ligne, des 23 367 noms de rues, des
5 sources d’imagerie (+ Google opt-in si construit + fusion locale), du cache local (`/api/cache/stats` + panneau 💾), de la fiche de
lot cadastral au clic, de la recherche intelligente, des rails/lignes électriques/sentiers/bâtiments 3D et du panneau
⚖ de licences/fonctionnalités, exagération par défaut 3×, changement de source d’imagerie à chaud, clic gauche = déplacement,
clic droit = orbite, zoom vers le curseur, apparition sans chevauchement des noms de villes et de rues, **priorité des
villes/villages sur les noms de rues**, option « Noms de rues » désactivable, préréglage Gaspésie avec bascule z11,
boussole, boutons + / −, bascule 2D/3D, clavier, contrôles des plugins, exagération 60×, export PNG téléchargé, API et
affichage effectif des trois couches Données Québec (Cadastre, LiDAR, GRHQ), **imagerie HD en tuiles natives (z16,
~308 tuiles, mosaïque 5632×3584) et bascule découplée**, **test de pixels prouvant que le cadastre est dessiné au-dessus
de l’imagerie HD**, **détail z14 (rues, ruisseaux, plans d’eau, libellés)**, **toponymie complète (13 457 lieux, 8 797
montagnes/collines, 61 557 lacs, 4 221 rivières) et bascule des noms d’eau**, **permalien (URL mise à jour et réouverture
directe de la même vue avec la GRHQ active)**, résolution adaptative en 4K et absence d’erreurs console.

## Limites et choix assumés

- **Priorité à cette machine** : aucune recherche de portabilité (WebGL2 matériel requis, chemins Linux, Chrome/ANGLE
  testé). Pas de mode mobile/tactile multipoint.
- **Résolution du MNT** : 8192×4096 pour 1 398 × 832 km, soit environ 170 m (est-ouest) × 203 m (nord-sud) par texel.
  Le relief est donc régional : les petits reliefs locaux sous ~500 m de largeur ne sont pas résolus. Le pipeline
  accepte une résolution supérieure (`heightmap.width/height` et `zoom`), au prix de tuiles et de mémoire GPU.
- **Vecteurs jusqu'à z11** : les rues mineures ne sont pas dessinées (OpenMapTiles z11 ne les fournit pas) ; les rues
  tertiaires et collectrices le sont. Les noms de rues viennent de tuiles z12 des zones habitées (principales classes
  carrossables : autoroute, nationale, primaire, secondaire, tertiaire, hors rues mineures) ; au-delà de z11, les packs
  sont suréchantillonnés. Les libellés en conflit sont simplement omis, jamais superposés.
- **Noms de rues** : les tuiles z12 ne sont téléchargées que pour les tuiles z11 contenant une localité nommée ; les
  routes rurales isolées gardent les noms d'axes des packs z10/z11. Le premier `npm run data:build` télécharge donc
  aussi ~16 000 petites tuiles z12 (≈ 1 min, mises en cache).
- **Eau et bassins** : textures 8192×4096 et 4096×2048 ; les traits de côte et limites de bassins sont donc lissés à
  l'échelle du texel. Les noms de bassins proviennent d'une table `config/basins-names.json` (16 bassins nommés sur
  160) ; les autres affichent leur identifiant HYBAS dans la sonde.
- **Ombres** : l'ombrage est directionnel (normales + occlusion de vallée) sans shadow mapping ; les ombres portées
  géométriques ne sont pas simulées.
- **Imagerie Google Satellite** : ajoutée comme source pour un **usage local uniquement** (tuiles natives jusqu’à z20,
  meilleure précision en zone rurale que la mosaïque Esri) ; elle reste soumise aux conditions d’utilisation Google Maps
  (pas de redistribution, pas de service public). Les autres sources gardent leurs licences propres.
- **Cache local et hors-ligne** : `cache/` ne contient que les zones déjà consultées ou préchargées ; une panne Internet
  laisse la carte de base entièrement fonctionnelle, mais les couches optionnelles/HD/détail hors cache et les nouvelles
  fiches de lots ne peuvent pas être téléchargées. Le préchargement (`npm run cache:preload`) est la façon de préparer
  une vue pour le hors-ligne ; le dossier est surchargeable par `HYPERMAP_CACHE_DIR`. La fiche de lot dépend du service
  cadastral au premier clic (puis cache `cache/lots/`).
- **Imagerie multi-sources** : Esri World Imagery, Sentinel-2 cloudless 2020/2025 (EOX, CC BY-NC-SA 4.0, usage non
  commercial ; licence commerciale requise auprès d’EOX pour un usage commercial), NASA GIBS (MODIS Terra, image
  quotidienne du 2024-09-15 avec nuages résiduels) et USGS NAIP (États-Unis seulement, repli Esri ailleurs). Les
  mosaïques sont préconstruites à 8192×4096 ; la résolution native des sources est supérieure mais n’est pas exploitée
  au-delà de cette grille régionale.
- **Couches Données Québec optionnelles** : elles dépendent des services WMS/ArcGIS en ligne du gouvernement du Québec
  (disponibilité, latence et style non contrôlés) ; le proxy local met les images en cache mais le premier affichage
  d’une zone nécessite Internet. Le Cadastre n’est rendu par le service qu’au zoom maximal (≤ 7,5 km) et limité à
  ±3,6 km autour de la cible ; ses limites cyan (opacité 70 % par défaut) restent denses dans les quartiers à petits lots et
  l’opacité est réglable ; les lits LiDAR ne sont disponibles que dans les secteurs acquis et à ≤ 32 km ; la GRHQ
  est disponible jusqu’à 450 km. Ces couches sont désactivées par défaut et n’ont aucun coût lorsqu’elles sont masquées.
- **Toponymie** : elle rassemble tout ce qui est **nommé dans OpenStreetMap** dans l’emprise (certains petits lacs ou
  collines sans nom OSM n’apparaissent donc pas, et les noms peuvent différer de la toponymie officielle du Québec).
  L’affichage est progressif : à une échelle donnée, seuls les libellés qui tiennent sans chevauchement et parmi les
  plus importants sont dessinés ; zoomer ou déplacer la vue révèle les autres. Les libellés d’eau à vue régionale sont
  limités aux grands lacs et rivières (seuil de score), tous les lacs/ruisseaux locaux apparaissant en vue rapprochée.
- **Détail vectoriel et sources hydrographiques** : le détail z12–z14 (rues locales, ruisseaux, plans d’eau, libellés)
  provient d’OpenMapTiles/OSM, téléchargé à la demande et mis en cache localement ; la première vue d’une zone nécessite
  Internet. Il peut différer de quelques mètres des données officielles : pour une hydrographie et un cadastre cohérents,
  activer **GRHQ** (hydrographie officielle) qui masque automatiquement le détail OSM de l’eau. Le masque d’eau régional
  8192×4096 reste approximatif au-delà de 30 km ; les polygones d’eau détaillés ne couvrent que l’emprise de détail
  autour de la cible. L’imagerie HD en tuiles natives n’est disponible que pour Esri (z19) et Sentinel-2 cloudless (z14),
  pas GIBS ni USGS ; à ≤ 140 km, avec un budget de 320 tuiles / 6144 px par mosaïque et quelques secondes de chargement
  au premier affichage d’une zone (ensuite cache local/navigateur). Les tuiles Esri z20 ne sont pas garanties (non
  natives) : le zoom maximal utilisé est z19 ; Google Satellite monte jusqu’à z20. Malgré l’alignement géométrique exact des couches, l’imagerie Esri et le
  cadastre officiel peuvent présenter de légers écarts de géoréférencement propres aux sources ; la GRHQ et le cadastre,
  issus du même référentiel gouvernemental, sont cohérents entre eux.
  Le MNT Terrarium, les vecteurs OSM/OpenMapTiles, EOX, NASA, USGS, Esri et HydroBASINS ont leurs licences propres.
- **Premier build réseau** : `npm run data:build` télécharge plusieurs centaines de Mo de tuiles sources. Les données
  générées ne sont pas committées.
- **Pas de mode hors-ligne « données incluses »** : cloner le dépôt ne suffit pas, il faut lancer `npm run setup` ou
  `npm run data:build` sur une machine connectée.

## Workspace DSH et développement

Le dossier est enregistré comme **workspace DSH « hypermap »** ; les sessions DSH qui y travaillent chargent
automatiquement [`AGENTS.md`](AGENTS.md), qui décrit l'architecture, les invariants, les commandes et les pièges.
`AGENTS.md` sert aussi de guide pour tout contributeur.

Structure du dépôt :

```
src/            application TypeScript (WebGL2, plugins, UI)
plugins/        plugins externes chargés à chaud
config/         emprise, préréglages, palette et noms des bassins
scripts/        pipeline de données, cache.mjs (stats/préchargement), tests e2e, benchmark, captures
server/         serveur local + overlay-proxy.mjs (WMS/ArcGIS + tuiles HD + fiche lot), detail-proxy.mjs, cache-store.mjs
cache/          cache local hors-ligne (tuiles HD, couches DQ, détail, lots) — ignoré par Git
tests/          tests unitaires Vitest
docs/           captures d'écran, spécifications (LAYERS.md, IMAGERY_FUSION.md, SEASONAL_AI.md, SOURCE_STRATEGY.md, …)
AGENTS.md       instructions agents / mémoire du workspace DSH
```

## Cadre légal, licences et partage

Le dépôt GitHub est **public** pour partager le code, mais il ne contient **aucune donnée ni cache** (`data/`, `cache/`,
`dist/`, `.venv/`, `node_modules/` sont ignorés). Avant tout clone, exécution, téléchargement de données ou contribution :

| Document | Portée |
|---|---|
| [`LICENSE`](LICENSE) | Licence **MIT** du code et de la documentation rédigés par les auteurs ; les données tierces n'en relèvent pas |
| [`DISCLAIMER.md`](DISCLAIMER.md) | Avertissement légal, absence de garantie, limitation de responsabilité, non-affiliation, usage acceptable et prévention des abus, droit applicable (Québec/Canada) |
| [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) | Attributions, licences et conditions de toutes les données/services tiers (OSM ODbL, Nominatim, Esri, Google opt-in, EOX CC BY-NC-SA, NASA, USGS, Données Québec, HydroBASINS, bibliothèques) |
| [`SECURITY.md`](SECURITY.md) | Modèle de sécurité du serveur local, signalement privé des vulnérabilités, usage responsable |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Règles de contribution : pas de données/secrets dans Git, respect des licences et limites, contributions sous MIT |

Nouveauté : le dépôt embarque un **nombre limité de jeux de données tiers** dans `plugins/gods-eye-view/data/` (centres de données et barrages ODbL 1.0 ; câbles sous-marins TeleGeography **CC BY-NC-SA 3.0 — non commercial** ; README de licence dans chaque dossier) et `satellite.js` (MIT) dans `plugins/gods-eye-view/vendor/`. Le registre complet des licences est transcrit dans `plugins/gods-eye-view/licenses.json`, `docs/GODS_EYE_VIEW_DATA_SOURCES.md` et le panneau ⚖ de l'application. Pour un usage commercial, retirer les fichiers TeleGeography.

Garde-fous intégrés : serveur lié par défaut à `127.0.0.1`, refus des requêtes d’API cross-origin, absence d’en-têtes
CORS permissifs, Google Satellite en opt-in (ignorée par le build standard, aucune tuile dans le dépôt), Nominatim
limité (1,1 s entre requêtes, cache local, User-Agent identifiable), caches locaux pour éviter les appels répétés,
attributions affichées dans l’interface. Ne pas exposer publiquement le serveur local ni utiliser le logiciel comme
service de géocodage ou de redistribution de données. Pour tout signalement : issues ou avis de sécurité privé du dépôt
<https://github.com/stephanedenis/hypermap>.

## Sources, attributions et licences des données

- **Relief** : Terrain Tiles (Terrarium) — AWS Open Data / Mapzen, dérivés de plusieurs jeux d'altitude ouverts.
- **Imagerie Google Satellite** : Google, Airbus, Maxar, CNES/Airbus, CNES/Airbus DS, USGS, AeroGRID, IGN, GIS User
  Community — téléchargée et mise en cache localement pour un usage local uniquement, selon les conditions Google Maps.
- **Imagerie** : Esri, Maxar, Earthstar Geographics, and the GIS User Community (Esri World Imagery) ; Sentinel-2
  cloudless 2020 et 2025 by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2020/2025, CC BY-NC-SA
  4.0) ; NASA EOSDIS GIBS (MODIS Terra Corrected Reflectance True Color, 2024-09-15) ; USGS The National Map / NAIP.
- **Données Québec (couches optionnelles)** : © Gouvernement du Québec — Cadastre du Québec (lots rénovés, ministère
  de l’Énergie et des Ressources naturelles / MERN) ; Géobase du réseau hydrographique du Québec (GRHQ, MRNF/MELCCFP) ;
  lits d’écoulement potentiels issus du LiDAR (MRNF).
- **Vecteurs, toponymie et recherche** : © OpenStreetMap contributors, OpenMapTiles, OpenFreeMap, Nominatim (données
  OSM sous ODbL ; les noms de villes/villages, montagnes/collines, lacs/rivières proviennent d’Overpass/OSM ; Nominatim
  est utilisé selon sa politique d’usage, avec cache local).
- **Bassins versants** : HydroBASINS v1c — WWF / HydroSHEDS (niveau 6).

Le code de l'application est publié sous licence MIT (voir [`LICENSE`](LICENSE)) ; cette licence ne couvre pas les
données téléchargées et affichées, qui restent soumises aux licences et conditions de leurs sources respectives.
