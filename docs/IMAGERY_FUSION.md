# Fusion d’imagerie, vignettage, angles de caméra et photogrammétrie

## 1. Ce que l’on peut réellement « deviner » sur une tuile satellite

Les tuiles Google, Esri, Sentinel-2 cloudless et les mosaïques de base sont des **orthophotos Web Mercator déjà
orthorectifiées** par leurs fournisseurs. Elles n’embarquent ni pose de capteur (RPC), ni matrice intrinsèque, ni
angle hors-nadir, ni certificat de prise de vue. **Il est donc impossible de retrouver de façon fiable l’angle
réel de la caméra** à partir des seules tuiles en cache, et prétendre le contraire serait de la fausse précision.

Ce que le pipeline `scripts/data/fuse_imagery.py` estime et corrige empiriquement, à partir des images elles-mêmes :

| Paramètre estimé | Méthode | Utilisation |
|---|---|---|
| **Vignettage optique radial** par tuile | ajustement robuste `log(luminance) ≈ a + bx·x + by·y + d·r²` (IRLS, plan pour retirer pentes/albédo), **contrôle de symétrie sur 8 secteurs** | correction `I / (1 + 0,85·d·r²)`, `d` plafonné à −0,22 et seuil `d < −0,035` ; les coins ne sont jamais éclaircis de plus de ~28 % et un coin sombre isolé (eau, forêt) n’est pas « corrigé » |
| **Recalage résiduel entre prises de vue** | corrélation de phase sous-pixel (fenêtre de Hann, parabole 3 points, confiance = pic/écart-type) | décalage `(dx, dy)` appliqué à la source secondaire pour la superposer à la référence ; appliqué seulement si confiance > 4,5 et |décalage| ≤ 16 px |
| **Exposition / couleur** | correspondance robuste p10/p50/p90 par canal dans le recouvrement (gain borné 0,55–1,8, prudence 50 %) | harmonisation des sources avant fusion, sans écraser le contraste |
| **Nébulosité** | pixels très clairs, peu saturés **et** à faible texture locale (les toits blancs texturés ne sont plus pris pour des nuages) | pénalité de qualité ; une source plus fine remplace les zones nuageuses ou manquantes |
| **Netteté** | énergie de gradient lissée | pondération secondaire dans le choix de la meilleure source par pixel |

La projection est **adaptée à la sortie** : assemblage sur la grille Web Mercator exacte (tuiles gigognes, rééchantillonnage
Lanczos), puis découpe sur la bbox demandée et écriture d’un **worldfile** (`.jgw`) + métadonnées `.json`. L’option
`--projection epsg4326` rééchantillonne le bitmap en projection géographique (lon/lat) avec le même worldfile.

> Limite : si l’on disposait un jour de scènes brutes multi-vues avec RPC/poses, on pourrait raffiner la géométrie
> (ajustement de faisceaux, MVS). Les orthomosaïques actuelles ne le permettent pas ; voir §5.

## 2. Mosaïque de base `fusion` (régionale, 8192×4096)

- Source dérivée déclarée dans `config/region.json` (`"derived": true`) ; jamais téléchargée. Elle est construite en
  fin d’étape imagerie (`npm run data:imagery` ou `npm run data:imagery -- fusion`) à partir des mosaïques de base
  présentes localement : Esri, Sentinel-2 cloudless 2025/2020, NASA GIBS, USGS et Google si le fichier local existe
  (Google reste opt-in, usage local, non redistribuable).
- Harmonisation colorimétrique sur Esri (ou la première source disponible), cartes de qualité **netteté + nuages +
  priorité** à 1024×512, poids lissés (gaussienne), raccords fondus sur toute l’image.
- Sorties : `data/raster/imagery-fusion.jpg` et `data/raster/imagery-fusion.json` (sources utilisées, poids moyens,
  gains/offsets, fractions nuageuses, durées, note sur les angles de caméra). Métadonnées et attributions fusionnées
  sont reprises dans le manifeste et affichées dans l’interface (source « HyperMap Fusion »).
- `data/` étant ignoré par Git, ce bitmap dérivé n’est **pas** publié dans le dépôt ; il est reconstruit localement.
  Il hérite des licences des sources utilisées (notamment EOX Sentinel-2 cloudless **CC BY-NC-SA 4.0**, Google
  **usage local non redistribuable**).

## 2 bis. Qualité : métadonnées inférées par le contenu et homogénéisation des tuiles

Sans date/EXIF exploitables, le pipeline **infère par le contenu** de chaque tuile un ensemble de métadonnées
(`infer_tile_metadata`) : luminance p10/p50/p90, contraste, saturation, verdure (`g − max(r,b)`), dominante chaude,
netteté (gradient), score de nébulosité, cast chromatique, palette et **saison probable** (été/automne/hiver/printemps).
Ces métadonnées sont résumées par source dans le JSON de l’orthomosaïque et écrites par tuile dans
`<dépôt privé>/metadata/<z>/<x>_<y>.json`.

Pour rendre **homogènes** des tuiles issues de photos/dates différents :

1. **Vignettage radial** estimé/corrigé par tuile (garde-fous du §4).
2. **Homogénéisation achromatique** des tuiles d’une même source : un champ lisse de luminance cible (moyenne gaussienne
   sur le voisinage de tuiles) corrige les écarts locaux d’exposition par un gain de luminance borné 0,90–1,12, puis
   les joints sont adoucis sur 3 px. **Aucun gain RVB par tuile** : appliquer des gains par canal selon le contenu
   dominant (forêt verte, toits clairs) créait des artefacts magenta/verts — ne pas réintroduire cette approche.
3. **Harmonisation colorimétrique inter-sources** sur la référence (p10/p50/p90 par canal, prudence 50 %) et
   **recalage sous-pixel** par corrélation de phase.
4. **Sélection de la meilleure source par pixel** avec feathering, remplacement des zones nuageuses/manquantes.

## 3. Orthomosaïque fine depuis le cache (`ortho`)

```bash
# Utilise uniquement les tuiles HD déjà en cache (cache/hd-tiles/<source>/<z>/<x>_<y>.jpg)
npm run imagery:fuse -- ortho \
  --bbox=-73.579,45.4875,-73.5575,45.499 \
  --sources google,esri \
  --name montreal-centre \
  --publish
```

- Sélection automatique du zoom : zoom en cache le plus élevé avec couverture suffisante (`--min-coverage`, défaut 0,35)
  et plafond de tuiles (`--max-tiles`, défaut 256) ; `--zoom N` force le zoom. Chaque source est utilisée à son
  meilleur zoom en cache ≤ zoom de sortie, puis rééchantillonnée sur la grille de sortie.
- Pour chaque tuile : détection de vide, estimation/correction du vignettage (§1), cartographie des nuages.
- Recalage des sources secondaires sur la référence par corrélation de phase, harmonisation couleur dans le
  recouvrement, choix de la meilleure source par pixel (priorité × propreté nuageuse × légère netteté), puis
  **fusion à poids lissés** : la source la plus fine domine là où elle est propre, les autres comblent les trous,
  nuages et bords avec des raccords fondus.
- Sorties : `data/ortho/<nom>.jpg` + `.jgw` (worldfile) + `.json` (bbox WGS84, projection, zoom, grille de tuiles,
  part de chaque source, décalages estimés, gains couleur, statistiques de vignettage, attribution et licences).
  Exemple vérifié : `montreal-centre` — 4008×3058 px EPSG:3857, Google z18 + Esri z16, 221 tuiles, ~15 s, 5 Mo.
- `--publish` écrit les tuiles 256×256 fusionnées dans `cache/hd-tiles/fusion/<z>/` (et `published.json`). La source
  d’imagerie `fusion` de l’application utilise ces tuiles locales dans `HdImageryLayer` et **retombe sur Esri**
  partout où aucune tuile fusionnée n’a été publiée (source HD locale `fusion`, maxZoom 19, aucun appel amont
  spécifique). Sans `--sources google`, Google n’est jamais sollicité (opt-in local).

### Dépôt privé distinct des tuiles fines multi-saisons et quadtree dynamique

Les tuiles fines ne sont pas versionnées dans le dépôt public. Un dépôt **privé distinct**
[`stephanedenis/hypermap-tiles`](https://github.com/stephanedenis/hypermap-tiles) (défaut local `../hypermap-tiles`,
surcharge `HYPERMAP_TILES_REPO`) stocke **uniquement les feuilles fines** :

```
index.json                       # saisons, zooms, feuilles, bbox, attribution, licence
seasons/<saison>.json            # index d'une saison
tiles/<saison>/<z>/<x>_<y>.jpg   # tuiles fines 256×256 EPSG:3857 (ex. z16) — aucun parent stocké
metadata/<z>/<x>_<y>.json        # métadonnées inférées par contenu pour chaque tuile réelle
```

```bash
npm run imagery:fuse -- ortho --bbox=-73.61,45.475,-73.53,45.515 --zoom 16 --sources esri \
  --name montreal-esri-hom --out data/ortho/montreal-esri-hom.jpg \
  --repo ../hypermap-tiles --seasons real,summer,autumn,winter,spring
```

- Les variantes `summer/autumn/winter/spring` sont des **placeholders techniques** de palette (`seasonal_variant`) ;
  ce ne sont pas des prises de vue réelles ni la reconstitution IA cible (voir `docs/SEASONAL_AI.md`). Le filtre
  saisonnier par shader a été retiré de l’application.
- **Quadtree reconstruit dynamiquement** : `server/fusion-tiles.mjs` sert une feuille directement ; si un parent
  (z15, z14…) est demandé, il est composé à la demande depuis ses 4 enfants (récursivement jusqu’aux feuilles) via
  `scripts/lib/quadtree_tile.py`, puis mis en cache mémoire + `cache/fusion-quadtree/<saison>/<z>/`. Si un enfant
  manque, la tuile retombe sur Esri. Routes : `/api/imagery-tile/fusion/<z>/<x>/<y>` (saison `real`, avec en plus
  l'ancien cache local `cache/hd-tiles/fusion` et repli Esri) et `/api/imagery-tile/fusion-<saison>/...` ;
  `/api/fusion-tiles/info` résume le dépôt (saisons, zooms, nombre de feuilles).
- **Licences** : dépôt strictement privé, non redistribuable ; **aucune tuile Google** n’y est stockée (les tuiles
  Google dérivées restent dans le cache local ignoré du poste). Voir `NOTICE.md` du dépôt privé et
  `THIRD_PARTY_NOTICES.md`.

Vérification interne : `npm run imagery:fuse:selftest` teste le vignettage synthétique, le recalage et la couleur.

## 4. Vignettage : garde-fous

Le risque principal est de corriger un assombrissement **réel** (eau, forêt, ombre de relief) comme s’il s’agissait
d’un vignettage optique. Le pipeline exige donc : (1) un terme radial significatif dans un ajustement robuste après
retrait d’un plan, (2) un assombrissement concordant dans au moins 6 des 8 secteurs angulaires, (3) `d < −0,035`,
(4) une correction plafonnée (`|d| ≤ 0,22`, force 0,85, gain borné 0,55–1,35). Les statistiques par source
(`tilesAnalyzed`, `tilesCorrected`, `medianD`, `meanD`, `minD`) sont écrites dans le JSON pour audit. Les mosaïques
de base fournisseur, déjà égalisées, ne subissent pas de correction radiale (seulement l’harmonisation couleur).

## 5. Photogrammétrie pour détailler la topographie : faisabilité et limites

**Avec les seules tuiles actuelles : non, pas de vraie photogrammétrie topographique.** Les raisons :

1. Les fournisseurs livrent des **orthomosaïques** (une seule vue redressée par zone), pas des paires stéréo
   chevauchantes avec poses, RPC et intrinsèques. Sans parallaxe multi-vues calibrée, impossible de reconstruire un
   MNT fiable ; entreprendre un « shape-from-shading » sur ces orthophotos produirait du relief inventé.
2. Les prises de vue Google et Esri peuvent différer légèrement, mais on ignore leurs angles/altitudes et elles sont
   déjà orthorectifiées : la parallaxe résiduelle des bâtiments permet au mieux d’**estimer un décalage relatif**
   (déjà fait par corrélation de phase), pas un modèle numérique de terrain de précision.
3. Le MNT actuel (Terrarium z11, ~30–40 m) est bien plus grossier que les tuiles z20 (~0,1–0,3 m/px) : le décalage
   d’échelle est énorme, et les couches LiDAR/GRHQ du Québec couvrent déjà l’hydrographie fine.

**Ce qui serait faisable, par ordre d’efficacité :**

| Piste | Données requises | Gain topographique | Intégration HyperMap |
|---|---|---|---|
| **HRDEM / CanElevation / LiDAR ouvert (NRCan, MRNF)** | MNT/DSM 1–2 m déjà dérivés de LiDAR, tuilables et hors-ligne | **Très élevé** : micro-topographie, talus, bâtiments, drainage, cours d’eau | Remplacer/compléter le MNT local, générer un pack hiérarchique (tuiles 512–1024 px) + normales + AO, lisser/exagérer dans le shader ; couche LiDAR déjà présente pour l’hydraulique |
| **Photogrammétrie drone (SfM)** | Photos obliques/verticales chevauchantes + GPS/IMU (ou points de contrôle) prises par l’utilisateur | Très élevé localement (cm à dm) | Pipeline local optionnel (OpenDroneMap/COLMAP ou Metashape externe) → export orthophoto + DSM/point cloud ; import comme `data/ortho` + MNT local et cache hors-ligne |
| **Stéréo satellite** (Pléiades, WorldView, ASTER archive) | Scènes stéréo brutes + RPC/intrinsèques | Moyen à élevé (2–5 m) | Ajustement de faisceaux + MVS hors app (GDAL/ASP/ERDAS) ; import MNT dans le même pipeline |
| **Parallaxe inter-sources en cache** | Google + Esri + Sentinel déjà en cache | Faible/incertain ; utile pour estimer un **proxy d’angle de visée** sur immeubles | Recherche exploratoire : disparité locale des bâtiments vs emprises OSM, sans garantie de précision ; à ne pas utiliser comme MNT |

**Recommandation** : pour détailler la topographie, viser d’abord une **couche HRDEM/LiDAR locale** (précision
métrique, hors-ligne, licences ouvertes) et éventuellement un **import drone SfM** pour des sites précis. La fusion
d’imagerie livrée ici améliore l’orthophoto (couleur, vignettage, recalage, combinaison de sources) sans inventer de
relief ; elle fournit déjà les métadonnées d’alignement et de qualité nécessaires à un futur raffinement géométrique.
