# Saisonnalité, végétation 3D et IA locale : spécification de reconstitution (pas un filtre)

## 1. Décision : pas de filtre saisonnier

Le filtre saisonnier par shader (`Altimétrie → Apparence saisonnière`) a été **retiré de l’application et du code du
shader** (état `season`, `uSeason`, captures automne/hiver supprimées). Recolorer les pixels d’une image est un
**filtre**, pas une reconstitution : cela ne crée ni phénologie, ni structure de canopée, ni cohérence multi-années.
La saisonnalité HyperMap sera une **reconstitution par IA** à partir de données multi-sources et multi-années,
stockée dans un cache de modèle riche (pas seulement des tuiles photo). Ce document en fixe l’architecture, les
stratégies retenues (dont celles de Microsoft Flight Simulator) et l’état d’avancement. Les anciennes variantes
`saison` du dépôt privé `hypermap-tiles` restent des **tuiles de démonstration techniques** (placeholder), pas la
fonctionnalité saisonnière cible.

## 2. Ce qu’il faut savoir sur dates/heures et données

- Les tuiles Google/Esri du cache **n’ont ni date, ni heure, ni pose capteur** ; Sentinel-2 cloudless 2020/2025 et
  GIBS 2024-09-15 portent une année (mosaïques multi-dates sans nuages pour Sentinel).
- Avec des dates/heures ET des métadonnées solaires, on peut dériver la géométrie d’éclairage, la phénologie
  (séries temporelles NDVI/NDRE/NBR), la neige (NDSI), l’humidité, et — avec LiDAR/DSM ou stéréo — la structure
  verticale de la végétation. Sans ces données, toute « saison » est une hypothèse.
- Les sources nécessaires (STAC Sentinel-2/Landsat, scènes utilisateur drone/satellite, LiDAR/HRDEM CanElevation)
  doivent être importées avec leur provenance ; les features inférées par contenu (voir §4) complètent les années
  manquantes sans prétendre être des dates réelles.

## 3. Stratégies de Microsoft Flight Simulator (recherche) et transposition HyperMap

MSFS ne se contente pas d’afficher des tuiles disparates : il **normalise, complète et reconstruit** un monde
cohérent à partir de sources hétérogènes. Éléments documentés :

| Stratégie MSFS | Ce que fait MSFS | Transposition HyperMap |
|---|---|---|
| **Socle + streaming multi-sources** | Maillage/textures de base mondiaux et flux Azure de données haute résolution (plusieurs Po) à la demande ; imagerie aérienne/satellite, MNT, TIN photogrammétrique | Base locale `data/` + cache disque hors-ligne `cache/` + tuiles fines/quadtree dynamique du dépôt privé ; modèle de scène en cache (§4) plutôt que tuiles uniquement |
| **Extrapolation IA des zones sans photogrammétrie** | Blackshark.ai (Azure AI) analyse imagerie/map data pour générer bâtiments, arbres, terrain ; la photogrammétrie ne couvre qu’une fraction du globe, l’IA extrapole le reste | Segmentation locale (occupation, couronnes, hauteur), complétion des zones non stéréo ; sortie = modèle 3D/végétation labellisé, pas une simple recoloration |
| **Lissage des ruptures de couleurs entre bandes aériennes** | Les prises de vue se font par bandes étroites ; l’IA/le pipeline doit « smoother les ondulations et fondre les ruptures de couleur » (AVweb) | Fusion homogénéisée actuelle : inférence de métadonnées par contenu, vignettage, gain luminance borné, harmonisation inter-sources, recalage ; phase IA suivante = harmonisation neuronale des raccords entre millésimes/sources |
| **Génération ML de détail terrain à partir de tuiles annotées** | MSFS 2024 : équipe ayant annoté ~28 000 tuiles pour entraîner un système ML Azure générant le détail du terrain à la demande | Boucle humaine « marquer/corriger des tuiles » → jeu d’entraînement local (masques de végétation, saison, neige, canopée) → fine-tuning LoRA/segmentation sur les 2 GPU ; cache des corrections |
| **Nouvelles données + procédural pour la campagne** | Nouvelles images satellite/MNT, davantage de villes TIN, technologie rurale jusqu’à ~50 cm/px ; génération procédurale là où la capture est impossible | Modèle de scène multi-années + génération procédurale GPU pour la canopée 3D/champs/herbes ; textures IA uniquement où le modèle est confiant, fallback procédural sinon |
| **Cohérence par le rendu** | Rendu atmosphérique (humidité, pollution, diffusion), perspective aérienne et LOD masquent les différences micro-locales ; l’échelle macro pardonne moins de micro-détails | Atmosphère/brume + LOD + étalonnage colorimétrique global ; panneau Calques pour homogénéiser/opacifier les couches ; contrôle de cohérence à l’échelle de la vue |
| **Confiance/validation humaine** | Interventions humaines possibles pour scènes à forte valeur | Interface de validation/correction des tuiles, journal de provenance, étiquetage « simulé » des sorties IA |

Sources consultées :
- [AVweb — Best of the Web: How Microsoft Flight Sim Recreated the Planet](https://avweb.com/multimedia/best-of-the-web-how-microsoft-flight-sim-recreated-the-planet/) (Blackshark.ai, extrapolation, lissage des ruptures de couleur, perspective aérienne)
- [Wikipedia — Microsoft Flight Simulator (2020)](https://en.wikipedia.org/wiki/Microsoft_Flight_Simulator_(2020_video_game)) (Azure, >2 Po, Blackshark.ai)
- [Rock Paper Shotgun — How Microsoft Flight Simulator 2024 uses machine learning AI](https://www.rockpapershotgun.com/how-microsoft-flight-simulator-2024-uses-machine-learning-ai-and-how-much-of-your-data-it-might-need) (annotations de ~28 000 tuiles, plateforme ML en ligne)
- [FSElite — Everything We Learned about Microsoft Flight Simulator 2024](https://fselite.net/content/everything-we-learned-about-microsoft-flight-simulator-2024-at-the-global-preview-event) (nouvelles images/MNT, TIN, campagne ~50 cm/px, génération dans les zones sans capture)
- [Xbox Wire — Flight Simulator 2024, jumeau numérique](https://news.xbox.com/fr-fr/2024/09/19/microsoft-flight-simulator-2024-les-nombreuses-ameliorations-qui-en-font-le-simulateur-de-vol-le-plus-ambitieux-jamais-cree/) (images aériennes et MNT retravaillés)
- [Guru3D — MSFS graphics benchmark](https://www.guru3d.com/review/microsoft-flight-simulator-%282020%29-pc-graphics-performance-benchmark-review/page-2/) (streaming Azure, rendu atmosphérique)

## 4. Cache de modèle riche livré (Phase 1)

`npm run season:model` (`scripts/data/build_season_model.py`) construit un **modèle de scène multi-années** dans
`cache/season-model/` :

- `season-model.npz` : grille **1024×512**, **20 canaux float16** par cellule (~9 Mo) — verdure/luminance
  Sentinel-2 cloudless 2020 et 2025, GIBS 2024-09-15, Esri et Google local (si présent), deltas
  verdure/luminance 2020→2025, fraction végétale, score urbain, neige/brillance, masque d’eau, altitude, pente,
  proxy de canopée (LiDAR/HRDEM à substituer), confiance/provenance.
- `index.json` : grille, bbox, projection, bornes de chaque canal, sources **datées vs non datées**, avertissements
  (Google local non copié dans le dépôt privé ; features = proxys d’observation, pas un réseau entraîné).
- Le cache local (`cache/`, ignoré par Git) stocke ce modèle plus riche qu’une tuile photo ; il est conçu pour être
  complété par des millésimes/scènes supplémentaires et des embeddings IA sans réécrire les tuiles.

Approvisionnement continu (couverture HD, découverte STAC Sentinel-2 datée, priorités de détection, catalogue de sources) : voir `docs/SOURCE_STRATEGY.md` et `npm run sources:plan`.

## Chaîne IA locale installée (mise à jour)

La chaîne locale est **installée et opérationnelle** : voir `docs/AI_LOCAL.md` (pip sans sudo dans `.venv`, modèles
ouverts en cache HF, commandes `ai:detect`/`ai:refine3d`/`ai:season`, sorties locales et limites). Les sources
saisonnières `HyperMap Automne/Hiver/Printemps (IA simulée)` servent les tuiles SD-Turbo locales z16–z17 sur la zone
Montréal avec repli réel ailleurs ; aucune sortie synthétique n'est publiée ni présentée comme réelle.

## 5. Matériel local vérifié (29 décembre 2026)

| Ressource | État constaté |
|---|---|
| GPU | **2 × NVIDIA Quadro RTX 5000 (16 Go chacune, CUDA 13.2)** |
| CPU | **2 × Intel Xeon E5-2687W v3** (40 threads) |
| RAM | **125 Go** |
| PyTorch | `torch 2.16.0+cu132`, CUDA disponible |
| Cache Hugging Face | ~119 Go (surtout LLM Qwen2.5/Gemma/Whisper/Qwen2-VL ; aucun modèle de segmentation/diffusion téléchargé) |
| Outils IA | `ollama` sans modèle ; `diffusers`, `transformers`, `onnxruntime`, `torchvision`, `accelerate`, `safetensors` absents du `.venv` |

Répartition prévue : **GPU 0** segmentation/aperçu interactif, **GPU 1** génération en lots ; 40 threads pour le
prétraitement/la stéréo/les tuiles ; 125 Go de RAM pour les tenseurs et le cache. Aucun téléchargement de modèle
n’est effectué sans accord explicite ; aucune dépendance runtime n’est ajoutée au navigateur.

## 6. Architecture de reconstitution IA (étapes suivantes)

1. **Ingestion horodatée** : sidecars de provenance par tuile/scène (`source`, `fetchedAt`, `acquiredAt`, capteur,
   azimut/élévation solaires, nuages), import STAC Sentinel-2/Landsat, scènes drone/satellite fournies.
2. **Analyse (GPU 1)** : segmentation d’occupation et d’espèces (forêt/feuillus/conifères/eau/urbain/neige), couronnes,
   hauteur de canopée (LiDAR/DSM prioritaire, depth monocular comme indice prudent) ; stockage dans le modèle de
   scène (masques + features + confiance), pas dans des JPEG opaques.
3. **Reconstruction saisonnière** : modèle génératif conditionné par (a) tenseur de scène, (b) date/heure → géométrie
   solaire, (c) masques de matériaux, (d) canopée 3D, (e) style/étalonnage de référence. Génération par tuiles en
   tâche de fond (img2img/ControlNet/LoRA saisonniers ou modèle vidéo/3D), cache disque `cache/ai/seasons/...` et
   publication dans le dépôt privé (jamais dans le dépôt public). Étiquetage systématique « simulé » + confiance.
   Le rendu 60 FPS ne fait jamais d’inférence : il sert des tuiles/modèles précalculés ou le procédural GPU.
4. **Végétation 3D** : arbres instanciés (essence, hauteur, couronne) dérivés du DSM/LiDAR ou de couronnes IA,
   matériaux saisonniers et LOD GPU ; en l’absence de données métriques, le procédural est signalé comme tel.
5. **Homogénéité d’affichage (inspiration MSFS)** : chaîne colorimétrique commune, harmonisation inter-tuiles,
   raccords fondus, LOD/atmosphère, et validation humaine des tuiles importantes comme MSFS le fait pour ses
   ~28 000 tuiles annotées. Les corrections humaines sont stockées dans le cache/modèle et réutilisées.

## 7. Feuille de route

| Phase | Contenu | Statut |
|---|---|---|
| 0 | Fusion homogénéisée multi-sources + dépôt privé de tuiles fines/quatree dynamique | **livrée** (`docs/IMAGERY_FUSION.md`) |
| 1 | Modèle de scène multi-années en cache (20 canaux) + spécification IA/MSFS | **livrée** (`npm run season:model`) |
| 2 | Sidecars datés/STAC + segmentation locale + masques de matériaux/canopée | à faire (installer modèles + accord) |
| 3 | Synthèse saisonnière IA par tuiles, cache/privé, étiquetage simulé | à faire |
| 4 | Canopée 3D instanciée + validation humaine/annotations | à faire |

Garde-fous : ne jamais présenter une sortie synthétique comme une photo réelle ; pas de tuiles Google dans le dépôt
privé ni dans des jeux d’entraînement redistribués ; respecter les licences EOX/CC BY-NC-SA et Esri ; fallback
hors-ligne déterministe seulement pour le rendu, jamais appelé « reconstitution IA ».
