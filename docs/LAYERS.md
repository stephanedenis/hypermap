# Spécification des calques, de l’ordre de superposition et des opacités

Ce document est la **référence unique** de l’ordre de rendu et de la configuration par défaut des calques
d’HyperMap. Le registre exécutable est `src/core/layers.ts` (`LAYERS`, `DEFAULT_LAYER_ORDER`) ; l’état par défaut
est dans `src/types.ts` (`DEFAULT_STATE`). Toute modification de l’ordre ou des opacités doit mettre à jour les deux
et ce document.

## 1. Pipeline de rendu réel (de bas en haut)

1. **Shader du terrain** (un seul draw opaque, ordre interne fixe) :
   `imagerie de base + hypsométrie → peinture des bassins → relief/ombres portées/contours d’occlusion →
   courbes de niveau → eau (masque raster) → imagerie HD (`uHdAlpha`) → [filtre saisonnier retiré] →
   Cadastre → GRHQ → LiDAR (3 textures drapées) → brume`.
2. **Passes WebGL transparentes** (réordonnables, `state.layerOrder`) — ordre par défaut :
   `bassins (contours) → voirie/rivières régionales → détail local & bâtiments 3D → réseaux (rails, électricité, ponts) → frontières`.
3. **Habillage 2D** sur le canvas `#overlay` au-dessus de la scène WebGL (réordonnable entre overlays) — ordre par
   défaut : `graticule → repères et libellés → God’s Eye View → annonces RealtyAPI → mini-carte`.
   Les overlays tiers non répertoriés restent au-dessus, triés par `zIndex` puis ordre d’enregistrement.

**Contrat de stade** : le fond (shader terrain) reste toujours en bas ; les calques 2D restent toujours au-dessus du
WebGL. Le réordonnancement s’effectue **à l’intérieur de chaque stade** (les flèches et le glisser-déposer refusent
un changement de stade). Cela garantit qu’une étiquette ou un panneau 2D ne peut pas passer sous le terrain.

## 2. Configuration par défaut

| # | Calque (id) | Stade | Clé d’opacité | Défaut | Rôle / contenu | Ordre |
|---|---|---|---|---|---|---|
| 1 | Imagerie haute résolution (`hd`) | terrain | `hdOpacity` | 1 | Tuiles HD Google/Esri/EOX/fusion dans le shader | fixe |
| 2 | Cadastre (`cadastre`) | terrain | `cadastreOpacity` | 0,70 | Limites de lots (WMS/ArcGIS) | fixe |
| 3 | GRHQ (`grhq`) | terrain | `grhqOpacity` | 0,82 | Hydrographie détaillée | fixe |
| 4 | LiDAR (`lidar`) | terrain | `lidarOpacity` | 0,90 | Lits d’écoulement potentiels | fixe |
| 5 | Contours des bassins (`basins`) | WebGL | `basinsOpacity` | 1 | Contours (le remplissage reste réglé par `basinOpacity`, défaut 0,24) | réordonnable |
| 6 | Voirie et rivières régionales (`vectors`) | WebGL | `vectorsOpacity` | 1 | Rubans z6–z11 statiques | réordonnable |
| 7 | Détail local & bâtiments 3D (`detail`) | WebGL | `detailOpacity` | 1 | Rues, rails, sentiers, eau, bâtiments z12–z14 | réordonnable |
| 8 | Réseaux (`networks`) | WebGL | `networksOpacity` | 1 | Rails régionaux, lignes électriques, ponts surélevés | réordonnable |
| 9 | Frontières (`boundaries`) | WebGL | `boundariesOpacity` | 1 | Frontières politiques | réordonnable |
| 10 | Graticule (`graticule`) | 2D | `graticuleOpacity` | 1 | Méridiens/parallèles | réordonnable |
| 11 | Repères et libellés (`labels`) | 2D | `labelsOpacity` | 1 | Villes, montagnes, eau, bassins, rues, échelle, curseur | réordonnable |
| 12 | God’s Eye View (`godseye`) | 2D | `godsEyeOpacity` | 1 | Vols, séismes, satellites, feux, infrastructures | réordonnable |
| 13 | Annonces RealtyAPI (`realty`) | 2D | `realtyOpacity` | 1 | Pastilles de prix immobiliers | réordonnable |
| 14 | Mini-carte (`minimap`) | 2D | `minimapOpacity` | 1 | Mini-carte de situation | réordonnable |

`DEFAULT_LAYER_ORDER` (stocké de **bas en haut**) :
`basins,vectors,detail,networks,boundaries,graticule,labels,godseye,realty,minimap`.

Les opacités existantes des contrôles de plugins (`cadastreOpacity`, `grhqOpacity`, `lidarOpacity`,
`basinOpacity`) restent la source de vérité : le panneau de calques réutilise les mêmes clés pour Cadastre/GRHQ/LiDAR
et ajoute les clés `*Opacity` listées ci-dessus. Les bornes sont 0–1, pas 0,05 ; l’affichage est en pourcentage.

## 3. Utilisation du menu gauche

Le panneau **Calques & transparence** (sous « Exagération du relief ») présente trois groupes :

- **Fond (shader terrain — ordre fixe)** : 4 surimpressions avec opacité seule (badge « fond »).
- **Scène 3D — calques WebGL (haut → bas)** : 5 calques réordonnables par glisser-déposer (poignée `⋮⋮`) ou
  boutons `↑`/`↓` ; chaque ligne a un curseur d’opacité et sa valeur en %.
- **Habillage 2D (haut → bas)** : 5 overlays réordonnables de la même manière.

Le bouton **Réinitialiser** restaure `layerOrder` et toutes les opacités de calques à leurs valeurs par défaut
(il ne modifie pas les contrôles de plugins sans rapport, comme `basinOpacity` ou les opacités de couches Québec).

### Correspondance interne

- `state.layerOrder` : liste d’identifiants réordonnables séparés par des virgules, **bas → haut** ; normalisée par
  `parseLayerOrder` (inconnus/doublons retirés, manquants ajoutés). L’interface affiche l’ordre **inversé** (haut → bas).
- `moveLayerInStage` déplace d’un cran dans un stade ; `moveLayerRelative` gère le glisser-déposer borné au même stade.
- `OverlayManager.draw(frame, order, opacities)` trie les overlays via `overlayIdToLayerId` et applique
  `ctx.globalAlpha` par overlay.
- `Renderer.tick` trie les 6 passes WebGL + 6 overlays 2D par rang dans `state.layerOrder` et transmet l’opacité de chaque passe
  (`drawOutline`, `drawRivers`/`drawRoads`, `draw`, `drawBoundaries`, shader `uOpacity` pour l’eau et les bâtiments).
- `layerOrder` et les opacités `*Opacity` sont génériquement encodés dans le permalien (booléens/nombres/chaînes) ;
  `layerOrder` est validé/normalisé à la lecture.

## 4. Revue de cohérence des spécifications

Corrections apportées lors de cette revue :

- **Filtre saisonnier retiré** : l’état `season`, le contrôle `altimetry/season`, le code `uSeason` du shader et les
  captures `automne-charlevoix.jpg`/`hiver-charlevoix.jpg` ont été supprimés ; la saisonnalité relève désormais de la
  reconstruction IA décrite dans `docs/SEASONAL_AI.md`. Le nombre de contrôles de plugins repasse à **53**.
- **Ordre de superposition unifié** : l’ordre historique (bassins → voirie → détail → réseaux → frontières → 2D) est
  formalisé dans un registre unique ; les commentaires et documents contradictoires sont alignés sur ce registre.
- **Cache** : ajout des catégories `fusion-quadtree` et `season-model` ; le shader reste dans l’ordre HD → Cadastre →
  GRHQ → LiDAR (ne pas factoriser les fusions GLSL, voir AGENTS).
- **Imagerie/HD** : les sources HD incluent désormais `fusion` et `fusion-summer/autumn/winter/spring` (dépôt privé,
  quadtree dynamique, repli Esri) ; documents et tests unitaires alignés.
- **Compteurs** : 67 contrôles (12 groupes, 13 plugins), **55 tests unitaires**, **69 vérifications e2e**.
- **Toponymie** : `data/labels/toponyms.json` ≈ 11 Mo avec `altM` sur les lacs (table des données corrigée).

## 5. Vérification

- `tests/unit/layers.test.ts` : registre, ordre par défaut, clés d’opacité dans `DEFAULT_STATE`, déplacements
  intra-stade (flèches/glisser-déposer), correspondance overlays 2D, bornes d’opacité.
- E2E : présence de 14 lignes (4 fixes + 10 réordonnables), ordre par défaut, déplacement de `networks` puis retour,
  opacité de `detail` à 50 %, réinitialisation, absence d’erreur GL, 60 FPS.
