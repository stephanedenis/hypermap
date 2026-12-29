# Saisons, végétation 3D et IA locale : de ce qui est possible à ce qui est livré

## 1. Ce que dates et heures permettent — et ce qui manque encore

Si l’on connaît la **date et l’heure locales** d’une prise de vue, on peut calculer la géométrie solaire exacte
(azimut/élévation du soleil, ombres portées) et en déduire une partie de l’apparence : ombrage, longueur des ombres,
neige au sol selon la saison, phénologie approximative (feuillus verts / roux / nus). Avec **plusieurs dates** d’une
même scène (séries temporelles Sentinel-2/Landsat, archives haute résolution), on peut estimer :

- la **phénologie** (débourrement, sénescence, chute des feuilles) par séries temporelles d’indices (NDVI, NDRE, NBR) ;
- la **neige/glace** (NDSI), l’humidité et l’état des cultures ;
- la **structure verticale** de la végétation par inversion de modèle de transfert radiatif ou par LiDAR/DSM ;
- la **géométrie d’éclairage** (ombres) et, avec des scènes stéréo, un MNT/DSM.

**Mais les tuiles Google et Esri du cache ne contiennent pas de date de prise de vue** : les URL de tuiles n’exposent
ni EXIF, ni heure, ni pose de capteur. Sentinel-2 cloudless 2025/2020 est une **mosaïque multi-dates sans nuages**,
pas une scène unique. Les dates réelles ne sont accessibles que via des catalogues (STAC Sentinel-2/Landsat, métadonnées
de fournisseurs) ou des scènes brutes fournies par l’utilisateur. Toute « resimulation » doit donc être étiquetée
comme **simulation** et non comme une reconstruction fidèle d’une scène réelle.

## 2. Ce qui est livré dès maintenant (sans IA, hors-ligne, 60 FPS)

Le contrôle **Altimétrie → Apparence saisonnière** (`season`, permalien `season=…`) applique dans le shader du terrain
une resimulation déterministe en temps réel, sans réseau ni GPU dédié :

- **Été** : verts plus denses, légère chaleur ;
- **Automne** : les feuillus (détectés par excès de vert dans l’imagerie, affinés par la teinte HD) passent en roux,
  dorés et ochre, les zones urbaines restent neutres ;
- **Hiver** : neige sur le sol, conifères/bosquets sombres qui percent, lacs et fleuve figés en glace/neige ;
- **Printemps** : vert tendre, plaques de neige résiduelles en altitude.

La masque de végétation est calculé dans le fragmenteur à partir de l’imagerie (`g - max(r,b)` et luminance), utilisé
avant les overlays Données Québec (cadastre/GRHQ/LiDAR) et en conservant l’eau. C’est la **base déterministe** sur
laquelle la chaîne IA pourra broder des textures saisonnières réalistes ; elle fonctionne hors-ligne sur toutes les
vues, y compris avec la source `fusion` et les tuiles HD fusionnées.

## 3. Matériel local vérifié (audit du 29 décembre 2026)

| Ressource | État constaté |
|---|---|
| GPU | **2 × NVIDIA Quadro RTX 5000 (16 Go chacune, CUDA 13.2, pilote 580.196.07)** |
| CPU | **2 × Intel Xeon E5-2687W v3** (10 cœurs / 20 threads chacun, 40 threads, 3,1 GHz) |
| RAM | **125 Go** (≈111 Go disponibles) |
| PyTorch | `torch 2.16.0+cu132`, CUDA disponible dans `.venv` |
| Cache Hugging Face | ≈119 Go dans `~/.cache/huggingface/hub` (surtout LLM : Qwen2.5 0.5B→32B, Gemma 3 1B, Whisper, Qwen2-VL ; pas de modèle de segmentation/diffusion téléchargé) |
| Outils IA | `ollama` installé mais **aucun modèle** listé ; `diffusers`, `transformers`, `onnxruntime`, `torchvision`, `accelerate`, `safetensors` absents du `.venv` |
| Dépendances ajoutées au projet | **aucune dépendance runtime** : l’application reste WebGL2/Node ; l’IA locale serait un worker Python séparé |

Les 2 GPU permettent un partage simple : **GPU 0** pour l’inférence interactive/aperçu et les tests, **GPU 1** pour la
génération en lot (tuiles saisonnières, segmentation, depth) ; les 40 threads et 125 Go de RAM servent au prétraitement
des tuiles, à la stéréo/MVS et au cache disque. Aucun modèle n’est téléchargé automatiquement par le projet.

## 4. Architecture locale proposée (étapes suivantes)

1. **Ingestion horodatée et provenance** : sidecar JSON par tuile/emprise (`source`, `zoom`, `fetchedAt`, `acquiredAt`
   si connu, `sensor`, `sunAzimuth`, `sunElevation`, `cloudFraction`), import STAC Sentinel-2/Landsat (dates + bandes
   + masque de nuages), scènes utilisateur (drone/satellite). Les tuiles actuellement en cache gardent leur cache
   disque ; les nouvelles acquisitions enregistrent leurs métadonnées dans `cache/ai/`.
2. **Analyse par tuiles (GPU 1, lots de 512 px)** : segmentation d’occupation (forêt/feuillus/conifères/eau/urbain/
   neige) via un modèle local type SegFormer/Mask2Former/SAM2 ; couronnes et hauteur de canopée via LiDAR/DSM
   (HRDEM CanElevation, MRNF) ou depth monocular (Depth Anything V2) utilisé comme **indice**, pas comme mesure ;
   estimation d’ombres/soleil pour recaler l’éclairage ; résultats quantifiés stockés en masques PNG/HMPK par tuile.
3. **Synthèse saisonnière réaliste** : conserver le shader déterministe comme fallback instantané ; générer en
   tâche de fond des **tuiles de textures saisonnières** par img2img/img2img-ControlNet (SDXL/ControlNet ou Flux.1
   quantifié, LoRA par saison) conditionnées par masques + géométrie solaire + date. Les tuiles générées sont mises en
   cache (`cache/ai/seasons/<saison>/<z>/<x>_<y>.jpg`), servies de la même manière que `fusion` (source HD locale par
   saison), avec progression et annulation. Aucune inférence au moment du rendu 60 FPS.
4. **Végétation 3D** : reconstruire un champ de hauteurs de canopée (LiDAR/DSM en priorité ; stéréo satellite/drone
   si fourni) et des instances d’arbres (couronnes, hauteur, espèce/feuillu-conifère) ; rendu par instanciation GPU
   avec LOD par distance (boules/panneaux/textures croisées ou maillages légers), matériau saisonnier dans le shader.
   Sans LiDAR/stéréo, ne pas inventer de hauteurs métriques : le shader actuel donne seulement l’apparence.
5. **Pilotage et garde-fous** : GPU 0/GPU 1 isolés par processus, quantification et cache disque pour rester dans
   16 Go par carte ; étiquetage explicite « simulé » dans l’UI ; jamais d’envoi de données Google à un service tiers ni
   de redistribution de tuiles dérivées ; secrets/clés hors modèle ; fallback hors-ligne vers le shader déterministe.

## 5. Feuille de route recommandée

| Phase | Contenu | Livrable |
|---|---|---|
| **0 (livrée)** | Apparence saisonnière déterministe par shader + documentation + captures | `season` dans l’UI/perm alien, 60 FPS, hors-ligne |
| **0 bis (livrée)** | Dépôt privé distinct `hypermap-tiles` (tuiles fines multi-saisons, métadonnées inférées par contenu, homogénéisation luminance/couleur, quadtree reconstruit dynamiquement côté serveur) | `tiles/<saison>/<z>/…`, `/api/fusion-tiles/info`, `/api/imagery-tile/fusion[-saison]/…` ; voir `docs/IMAGERY_FUSION.md` |
| 1 | Sidecars de provenance/date + import Sentinel-2 STAC (dates/soleil/bandes) + segmentation locale | `cache/ai/metadata`, masques d’occupation, couche « données horodatées » |
| 2 | Textures saisonnières IA par tuiles, cache disque et source HD locale `season-*` | Cartes été/automne/hiver photoréalistes locales, sans bloquer le rendu |
| 3 | MNT/DSM LiDAR ou drone + canopée 3D instanciée | Relief et végétation 3D détaillés, 60 FPS sur RTX 5000 |

Installer les briques IA uniquement après accord explicite (téléchargements de plusieurs Go, modèles à licence
compatible usage local) : `pip install transformers diffusers accelerate safetensors onnxruntime` + modèles locaux ;
`ollama` peut être utilisé pour le VLM/captioning, mais n’a aucun modèle actuellement.
