# Relief LiDAR HRDEM 1 m (CanElevation) et raffinement 3D

## Acquisition (`npm run hrdem:fetch` → `scripts/data/fetch_hrdem.py`)

Source ouverte : **CanElevation / HRDEM** (Ressources naturelles Canada), collection STAC `hrdem-lidar`, projet
LiDAR Québec `QC-600023_52_CMM_2024-1m` (DTM + DSM 1 m en COG), attribution obligatoire. Lecture fenêtrée de
l’emprise Montréal centre `[-73.61, 45.475, -73.53, 45.515]` (6 667 × 3 333 px, ~1,3 m) en EPSG:4326 (~17 s).

Produits locaux `data/hrdem/` (ignoré par Git) :
- `dtm.f16`, `ndsm.f16` (float16 mètres, **ligne 0 = sud** comme `data/dem/height.f16`) ;
- `normal.png` (normales RG8 de la DTM), `hillshade.jpg`, `slope.png`, `ndsm.jpg` (aperçus) ;
- `meta.json` (bbox, dimensions, résolution, statistiques, URLs, attribution/licence).

Dernier extrait : DTM 8,4–29,8 m, nDSM moyen 7,8 m, 95e percentile 15,9 m (bâti + canopée). Emprise locale
Montréal centre uniquement ; les volumes LiDAR complets ne sont pas stockés dans Git/le cache.

## Effet sur la 3D et le rendu

- `npm run hrdem:refine` (`scripts/data/refine_hrdem.py`) remplace les hauteurs proxies par le **nDSM LiDAR** :
  - **1 569 arbres** : hauteur = 90e percentile nDSM autour de la couronne (clamp 2,5–32 m), rayon ajusté,
    `heightSource = hrdem-ndsm` ; hauteurs passées de 4,6–10,1 m (moyenne 8,2 m) à 10,6–15,9 m (moyenne 14,2 m) ;
  - **141 bâtiments** colorés : hauteur = 90e percentile nDSM autour du centroïde (clamp 2–220 m), hauteur OSM
    conservée dans `hOsm` ; `DetailLayer` applique `look.h` en override de la hauteur OSM.
- **Relief fin dans le shader du terrain** : `TerrainLayer.setHrdem()` charge `normal.png` (unité 9) ; dans la zone
  HRDEM, les normales 1 m remplacent la normale du MNT régional (pentes/ombrage plus fins). Contrôle *Altimétrie →
  Relief LiDAR HRDEM 1 m (local)* (`hrdemRelief`, activé par défaut si le fichier existe) ; inactif hors zone.
- Le MNT régional 8192×4096 reste la base ; le maillage global n’est pas modifié (géométrie fine portée par les
  normales et les objets 3D raffinés).

## Limites

- nDSM = DSM − DTM inclut toits, arbres et objets surélevés ; autour d’un arbre en bordure de bâtiment, le 90e
  percentile peut surestimer la hauteur (proxy LiDAR indicatif, pas une mesure dendrométrique validée).
- Les hauteurs hors zone HRDEM restent celles d’OSM/du modèle précédent.
- Autre zone : modifier `BBOX`, `ITEM_ID` et URLs COG dans `scripts/data/fetch_hrdem.py` (projet CanElevation couvert).
- Données CanElevation ouvertes avec attribution ; sorties locales `data/` non publiées.
