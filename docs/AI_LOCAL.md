# Chaîne IA locale HyperMap (installée et opérationnelle)

Installation effectuée dans `.venv` (PyTorch 2.16 CUDA déjà présent) **sans sudo** : `diffusers 0.44.0`,
`transformers 5.27.1`, `accelerate 1.16.0`, `safetensors 0.8.0`, `huggingface_hub 2.8.0`, `onnxruntime 1.32.0`,
`opencv-python-headless 5.1.0`. Dépendances : `scripts/ai/requirements.txt`. Les poids sont dans le cache Hugging Face
local (`~/.cache/huggingface`, hors dépôt) ; aucune donnée Google n'est publiée.

## Modèles ouverts téléchargés

| Rôle | Modèle | Poids | Licence / note |
|---|---|---|---|
| Segmentation sémantique ADE20k | `nvidia/segformer-b0-finetuned-ade-512-512` | ~50 Mo | NVIDIA, usage recherche/ouvert ; b2 testé mais poids défectueux (sortie constante), b0 retenu |
| Profondeur relative | `depth-anything/Depth-Anything-V2-Small-hf` | ~99 Mo | Apache-2.0 |
| Détection zero-shot | `IDEA-Research/grounding-dino-tiny` | ~689 Mo | Apache-2.0 |
| Synthèse saisonnière img2img | `stabilityai/sd-turbo` (composants fp16) | ~2,6 Go | CreativeML OpenRAIL++-M ; sorties locales uniquement |

## Commandes et sorties

- `npm run ai:detect` (`scripts/ai/run_detection.py`, GPU 1 si présent) : segmentation SegFormer b0 (bâtiments 57,6 %,
  arbres 42,2 % sur l'ortho Montréal centre), profondeur Depth Anything V2, détection Grounding DINO (97 boîtes
  building/tree/road/water…), composantes connexes (39 bâtiments, 41 arbres) → `cache/ai/detections/`
  (`detections.json`, `segformer-mask.png`, `depth.png`, aperçus) + `data/3d-model/ai-detections.json` (local).
- `npm run ai:refine3d` (`scripts/ai/refine_vegetation.py`) : filtre le modèle de végétation 3D par masque SegFormer
  « trees » et ajoute un indice de profondeur par arbre (confiance fusionnée 45 % heuristique / 55 % IA) →
  `data/3d-model/vegetation.json` ; dernier run : **1 569 arbres conservés**, 18 faux positifs écartés (sur 1 587),
  sauvegarde locale `cache/ai/detections/vegetation-heuristic.json`.
- `npm run ai:season` (`scripts/ai/seasonal_synthesis.py`) : img2img SD-Turbo fp16 par tuiles 512×512 (chevauchement
  64 px, fondu, 8 pas, guidance 0) à partir de l'orthomosaïque **Esri locale** `montreal-esri-hom` (pas Google),
  saisons automne (force 0,55), hiver (0,72), printemps (0,55) → `cache/ai/seasonal/<saison>/ortho.jpg` +
  métadonnées + tuiles Web Mercator z16/z17 (192 + 660 tuiles par saison, ~15 Mo/saison, ~100 s au total).
  Sources d'imagerie **HyperMap Automne/Hiver/Printemps (IA simulée)** (`hypermap-autumn|winter|spring`, maxZoom 17,
  repli HyperMap Master réel hors zone/zoom), sélectionnables dans *Altimétrie → Source d'imagerie*.
- `npm run ai:all` enchaîne les trois étapes.

## Garde-fous et limites

- Toutes les sorties IA sont **locales** (`cache/`, `data/` ignorés par Git) et **étiquetées « IA simulée »** dans
  l'interface ; aucune image synthétique n'est présentée comme une observation réelle ni poussée dans le dépôt privé.
- La diffusion ne garantit pas la géométrie exacte des bâtiments/voiries (style/neige/feuillage simulés) ; les tuiles
  z16–z17 ne couvrent que la zone Montréal centre (repli réel ailleurs).
- SegFormer/Depth/Grounding DINO sont des modèles pré-entraînés non validés terrain ; la confiance de segmentation
  est un proxy. Aucun ré-entraînement n'a encore été effectué : la file `cache/annotation-queue/queue.json` et les
  détections servent de base à l'apprentissage actif.
