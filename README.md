# HyperMap — relief 3D du sud du Québec

**HyperMap** est une application locale de cartographie 3D en relief : elle affiche le sud du Québec et les provinces
et États voisins (Ontario, Nouveau-Brunswick, Nouvelle-Écosse, Maine, New Hampshire, Vermont, New York…) dans un cadre
rectangulaire navigable, avec un relief exagérable de **1× à 80×**, les plans d'eau, les rivières, les routes, les
frontières, les villes, les sommets, les courbes de niveau, la teinte altimétrique, l'imagerie satellite et les
**bassins versants**.

Le moteur est écrit à la main en **WebGL2 + TypeScript**, sans framework de rendu ni dépendance runtime. Les données
sont construites une fois depuis des sources ouvertes puis servies **localement** : aucune requête réseau n'est
nécessaire pour utiliser l'application.

![Vue d'ensemble du sud du Québec](docs/screenshots/sud-quebec.jpg)

## En bref

- **Relief ajustable en direct** : curseur 1×–80×, **6× par défaut**, et raccourcis 1×, 3×, 6×, 12×, 25×, 45×. Le MNT
  est déplacé sur le GPU (heightmap 8192×4096, R16F) avec un quadtree LOD sans couture visible.
- **Lecture altimétrique** : teinte hypsométrique 0–2 000 m, courbes de niveau 100 m / 500 m, ombrage solaire réglable,
  sonde d'altitude au survol (coordonnées, altitude, bassin versant).
- **Eau** : lacs, fleuve Saint-Laurent, rivières et océan sont peints par un masque 8192×4096 (86 378 polygones z11)
  appliqué dans le shader du terrain : surfaces parfaitement planes, pas d'artefacts de tuiles.
- **Bassins versants** : 160 bassins HydroBASINS niveau 6, teintés sur le terrain et contourés, avec les noms des
  principaux bassins (Fleuve Saint-Laurent, Outaouais, Saguenay, Lac-Saint-Jean, Saint-Maurice, Richelieu,
  Saint-François, Hudson, Connecticut, Penobscot, Kennebec, Miramichi, Ristigouche, Saint-Jean…).
- **Voirie** : autoroutes, routes nationales, régionales et tertiaires drapées sur le relief, avec contours sombres et
  remplissage, plus les frontières internationales et provinciales/États en pointillés.
- **Repères** : villes et villages adaptés au zoom, sommets nommés avec altitude (corrigée depuis le MNT quand les
  données OSM sont en pieds), **noms de rues progressifs** (23 367 libellés z12 en zone habitée, plus les grands axes
  des packs z10/z11) placés sans chevauchement, désactivables via l'option « Noms de rues ». Aucun libellé n'est placé
  sous la barre latérale, les contrôles, la mini-carte ou le HUD.
- **Navigation façon Google Maps 3D** : clic gauche + glisser pour déplacer la carte, clic droit (ou bouton du milieu)
  + glisser pour pivoter/incliner, molette pour zoomer vers le curseur, double-clic pour voler vers un lieu ; contrôles
  à l'écran **+ / −**, **2D/3D** et **boussole** (retour au nord) ; clavier WASD/flèches et 8 points de vue prédéfinis.
- **Cadre rectangulaire et extensible** : l'emprise est configurable dans `config/region.json` ; le pipeline de
  données accepte n'importe quelle boîte géographique, et les plugins peuvent ajouter des couches, contrôles, overlays,
  commandes, sources et points de vue.
- **Plugins** : architecture inspirée de l'approche « couches + sources + providers » de `gods-eye-view`, adaptée à un
  moteur local. Cinq plugins intégrés et trois plugins externes chargés à chaud depuis `plugins/` sans recompilation.
- **Performance** : 60 images/s en 1080p, 1440p et 4K sur la Quadro RTX 5000 de la station (voir
  [Performances](#performances)), rendu 2D natif superposé, aucune bibliothèque tierce dans le bundle.

## Démarrage rapide

Les données locales (`data/`, ≈ 500 Mo) sont déjà présentes dans ce dossier de travail. Pour lancer l'application :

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

Étapes séparées : `npm run data:dem`, `data:imagery`, `data:vectors`, `data:streets` (noms de rues z12),
`data:watermask`, `data:basins`, `data:manifest`, `data:verify`.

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

La barre latérale regroupe l'exagération du relief et les contrôles **générés par les plugins** : altimétrie, imagerie,
courbes de niveau, eau et rivières, bassins versants (activation, opacité, libellés), routes et frontières, villes et
sommets, **noms de rues** (désactivables), plus les réglages du soleil, la graticule et la mini-carte. Le bas de l'écran affiche les performances
(FPS, millions de triangles, résolution du tampon, zoom vectoriel actif) et la sonde sous le curseur.

![Gaspésie à 28×](docs/screenshots/gaspesie-28x.jpg)

![Grand Montréal](docs/screenshots/montreal.jpg)

![Montréal rapproché : noms de villes et de rues](docs/screenshots/montreal-rues.jpg)

À mesure qu'on zoome, les libellés suivent une hiérarchie sans chevauchement : villes et villages d'abord, sommets et
bassins ensuite, puis noms de routes. Les grands axes (z10/z11) apparaissent en premier ; en vue rapprochée (z11), les
rues secondaires puis tertiaires issues des tuiles z12 s'ajoutent, en privilégiant les rues locales. L'option
**Noms de rues** du groupe *Repères* masque ou réaffiche ces libellés sans toucher aux noms de villes.

### Paramètres d'URL

| Paramètre | Exemple | Effet |
|---|---|---|
| `view` | `?view=gaspesie` | Applique un préréglage (`sud-quebec`, `montreal`, `quebec-charlevoix`, `gaspesie`, `saguenay`, `estrie`, `laurentides`, `cote-nord`) |
| `lon`, `lat`, `dist`, `yaw`, `pitch` | `?lon=-70.9&lat=47.2&dist=220&pitch=35` | Caméra personnalisée (ajouter `immediate` pour sauter l'animation) |
| `exag` | `?exag=45` | Exagération initiale (1 à 80) |
| `dpr` / `scale` | `?dpr=1.5` ou `?scale=0.8` | Force la résolution du tampon WebGL au lieu du mode adaptatif |
| `help=1` | `?help=1` | Ouvre l'aide au démarrage |

## Architecture

```
┌──────────────────────────── navigateur (Chrome/WebGL2) ────────────────────────────┐
│  index.html + src/style.css                                                       │
│  src/main.ts ── Store réactif ── PluginHost ── AppUI (DOM, contrôles, HUD)        │
│         │                         │ API plugins (controls, overlays, commands…)   │
│         ▼                         ▼                                                │
│  HypermapRenderer (src/engine)                                                     │
│   ├─ Camera orbitale (lissage, clamp, matrices, raycast écran)                     │
│   ├─ TerrainLayer   MNT R16F + normales RG8 + imagerie + bassins + masque d'eau    │
│   │                 quadtree LOD 48×48 par patch, shaders GLSL ES 3.00             │
│   ├─ VectorLayer    rivières / routes / frontières en rubans GPU par zoom          │
│   ├─ BasinLayer     contours des bassins densifiés                                 │
│   └─ OverlayManager canvas 2D : BuiltinOverlay + overlays des plugins               │
│  Sources (src/sources) : manifeste, HMPK, Heightfield CPU (sonde + raycast), bassins│
└────────────────────────────────────────────────────────────────────────────────────┘
        │ /data/*.json, *.f16, *.bin, *.hmpk, *.png, *.jpg          │ /api/plugins
        ▼                                                           ▼
   data/ (généré par scripts/)                              plugins/*/ (modules ES)
        ▲
        │ scripts/build-data.mjs orchestre Python + Node
   sources ouvertes : Terrarium, Esri World Imagery, OpenFreeMap/OpenMapTiles/OSM, HydroBASINS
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

Plugins intégrés (même API, enregistrés par `main.ts`) : `altimetry`, `hydrography`, `roads`, `places`, `navigation`.

## Données et pipeline

L'emprise par défaut est **80,5° O – 62,0° O, 43,5° N – 51,0° N** (18,5° × 7,5°, soit environ 1 398 × 832 km), centrée
sur le sud du Québec et incluant l'est de l'Ontario, le Nouveau-Brunswick, la Nouvelle-Écosse, l'Île-du-Prince-Édouard,
l'ouest de Terre-Neuve-et-Labrador, le Maine, le New Hampshire, le Vermont et le nord de l'État de New York.

| Donnée | Source | Traitement | Sortie |
|---|---|---|---|
| Relief | Terrain Tiles (Terrarium) z11, AWS Open Data / Mapzen — 6 784 tuiles | Mosaïque, rééchantillonnage bilinéaire, normales RG8, float16 | `data/dem/height.f16` (67 Mo), `normal.bin` (67 Mo), `meta.json` |
| Imagerie | Esri World Imagery z10 — 1 752 tuiles | Mosaïque, recadrage, rééchantillonnage Lanczos, miroir nord/sud | `data/raster/imagery.jpg` (8 Mo, 8192×4096) |
| Vecteurs | OpenFreeMap / OpenMapTiles / OpenStreetMap, z6 à z11 | Découpage MVT, simplification Douglas-Peucker (0,1 km à z11 pour l'eau), filtrage des petits plans d'eau, rubans, lieux, sommets, noms de routes (z10/z11) | `data/vectors/z6..z11.hmpk` (2,9 Mo à 190 Mo) |
| Noms de rues | OpenFreeMap / OpenStreetMap, tuiles z12 des zones habitées | 15 860 tuiles z12 (parents z11 avec localité), extraction des classes carrossables hors jonctions/tunnels, dédoublonnage | `data/labels/streets.json` (23 367 libellés, 1,6 Mo) |
| Eau | Polygones `water` OpenMapTiles z11 | Rasterisation 8192×4096, trous (îles) préservés | `data/raster/water-mask.png` |
| Bassins versants | HydroBASINS v1c niveau 6 (WWF / HydroSHEDS), 160 bassins dans l'emprise | Découpage, noms, palette, texture de couleurs 4096×2048, contours densifiés | `data/basins/basin-colors.png`, `basins.hmpk`, `basins.json` |
| Manifeste | Orchestrateur | Tailles, zooms, préréglages, attributions | `data/manifest.json` |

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
npm test             # 24 tests unitaires Vitest
npm run typecheck    # TypeScript strict
npm run build        # typecheck + bundle Vite
npm run test:e2e     # 30 vérifications de bout en bout dans Chrome (serveur de production)
npm run data:verify  # intégrité des données + altitudes de référence
```

Le test e2e vérifie notamment : WebGL2 matériel, chargement des 8 plugins et des 23 367 noms de rues, exagération par
defaut 6×, clic gauche = déplacement, clic droit = orbite, zoom vers le curseur, apparition sans chevauchement des noms
de villes et de rues, option « Noms de rues » désactivable, préréglage Gaspésie avec bascule z11, boussole, boutons
+ / −, bascule 2D/3D, clavier, contrôles des plugins, exagération 60×, export PNG téléchargé, résolution adaptative en 4K
et absence d'erreurs console.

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
- **Imagerie Esri** : fournie à titre de fond de carte avec attribution ; vérifier les conditions d'utilisation Esri
  pour tout usage autre que personnel/local. Le MNT Terrarium, les vecteurs OSM/OpenMapTiles et HydroBASINS ont leurs
  licences propres.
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
scripts/        pipeline de données, tests e2e, benchmark, captures
server/         serveur local de production
tests/          tests unitaires Vitest
docs/           captures d'écran
AGENTS.md       instructions agents / mémoire du workspace DSH
```

## Sources, attributions et licences des données

- **Relief** : Terrain Tiles (Terrarium) — AWS Open Data / Mapzen, dérivés de plusieurs jeux d'altitude ouverts.
- **Imagerie** : Esri, Maxar, Earthstar Geographics, and the GIS User Community (Esri World Imagery).
- **Vecteurs** : © OpenStreetMap contributors, OpenMapTiles, OpenFreeMap (données OSM sous ODbL).
- **Bassins versants** : HydroBASINS v1c — WWF / HydroSHEDS (niveau 6).

Le code de l'application est publié sous licence MIT (voir [`LICENSE`](LICENSE)) ; cette licence ne couvre pas les
données téléchargées et affichées, qui restent soumises aux licences et conditions de leurs sources respectives.
