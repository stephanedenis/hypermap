# Avertissement légal, conditions d'utilisation et décharge de responsabilité

**HyperMap** est un logiciel libre de cartographie 3D en relief destiné à un **usage local et personnel**. Ce document
complète la licence MIT (`LICENSE`), les notices sur les composants et données tiers (`THIRD_PARTY_NOTICES.md`) et le
README. En clonant, installant, exécutant ou redistribuant le logiciel, vous acceptez les conditions ci-dessous.

## 1. Objet et portée

- HyperMap est une **application locale** : le serveur fourni (`server/index.mjs`) écoute par défaut sur `127.0.0.1` et
  n'est ni hébergé, ni exploité, ni maintenu comme un service en ligne, une API publique ou un service de géocodage.
- Le dépôt GitHub contient du **code, des scripts et de la documentation**, ainsi qu'un **nombre limité de jeux de
  données tiers embarqués dans `plugins/gods-eye-view/data/`** (centres de données et barrages sous ODbL 1.0 ; câbles
  sous-marins TeleGeography sous **CC BY-NC-SA 3.0 — usage NON COMMERCIAL**), chacun accompagné de son README de licence.
  Les données volumineuses (`data/`), le cache local (`cache/`), les artefacts de compilation (`dist/`), les environnements
  Python (`.venv/`) et les dépendances (`node_modules/`) sont exclus du dépôt et ne sont **pas distribués** ; aucun
  tuile ou jeu de données Google/Esri/Données Québec n'est inclus.
- Toute récupération de données, de tuiles, d'imagerie, de toponymes, de cadastre ou de géocodage résulte d'une action
  volontaire de l'utilisateur sur sa machine, auprès de services tiers soumis à leurs propres conditions.

## 2. Absence de garantie

Le logiciel est fourni **« tel quel » et « tel que disponible »**, sans garantie d'aucune sorte, expresse ou implicite,
notamment sans garantie de qualité marchande, d'adéquation à un usage particulier, d'exactitude, d'exhaustivité, de
disponibilité, de sécurité ou d'absence de contrefaçon. Les données affichées (relief, imagerie, cadastre, hydrographie,
toponymie, adresses, limites administratives) peuvent contenir des erreurs, des imprécisions, des retards ou des
omissions et **ne doivent pas être utilisées pour la navigation, la sécurité des personnes, des travaux, des décisions
foncières, juridiques, environnementales, médicales ou financières**.

## 3. Limitation de responsabilité

Dans les limites permises par la loi, les auteurs et contributeurs ne peuvent être tenus responsables d'aucun dommage
direct, indirect, accessoire, spécial, punitif ou consécutif (perte de données, perte de profits, interruption d'activité,
dommage matériel ou corporel, réclamation de tiers, atteinte à la vie privée, sanction pour non-respect de conditions
d'utilisation d'un tiers), découlant de l'utilisation ou de l'impossibilité d'utiliser le logiciel, même s'ils ont été
informés de la possibilité d'un tel dommage. Vous assumez l'entière responsabilité de l'installation, de l'exécution, de
la configuration réseau et de l'usage que vous faites du logiciel et des données récupérées.

## 4. Non-affiliation et marques

HyperMap est un projet indépendant. Il n'est **ni affilié, ni approuvé, ni sponsorisé** par Google, Esri, Maxar,
OpenStreetMap Foundation, OpenMapTiles, OpenFreeMap, EOX IT Services GmbH, la NASA, l'USGS, le gouvernement du Québec,
le ministère des Ressources naturelles et des Forêts (MRNF/MERN), ni aucune autre organisation mentionnée. Toutes les
marques, noms commerciaux et logos appartiennent à leurs propriétaires respectifs et ne sont cités qu'à titre
d'identification et d'attribution.

## 5. Données et services tiers — responsabilité de l'utilisateur

L'application peut interroger ou afficher des données provenant de tiers, notamment :

- **Google Satellite** (option *opt-in* désactivée par défaut) : les tuiles Google sont soumises aux
  [conditions d'utilisation de Google Maps Platform](https://developers.google.com/maps/terms). L'option est destinée à
  un **usage local strictement personnel** ; elle ne doit pas être utilisée pour un service public, un usage commercial,
  un préchargement massif, une redistribution de tuiles ou un contournement des quotas/conditions de Google. Le dépôt ne
  contient aucune tuile Google ; leur téléchargement et leur cache local sont sous votre responsabilité.
- **Esri World Imagery**, **Sentinel-2 cloudless (EOX, CC BY-NC-SA 4.0, usage non commercial)**, **NASA GIBS**,
  **USGS NAIP** : attributions, licences et conditions propres à chaque source (voir `THIRD_PARTY_NOTICES.md`).
- **OpenStreetMap / OpenMapTiles / OpenFreeMap / Nominatim** : données sous ODbL avec attribution obligatoire
  « © OpenStreetMap contributors » ; l'API publique Nominatim impose une politique d'usage (requêtes limitées, cache,
  User-Agent identifiable, pas d'extraction massive) : <https://operations.osmfoundation.org/policies/nominatim/>.
- **Données Québec** (Cadastre du Québec, GRHQ, lits d'écoulement LiDAR, © Gouvernement du Québec) : utilisation selon
  les licences ouvertes applicables et attribution obligatoire ; ne pas présenter ces données comme officielles ni les
  redistribuer en dehors des termes permis.
- **HydroBASINS** (WWF/HydroSHEDS), **Terrarium** (AWS Open Data / Mapzen) et autres : voir notices.

Vous devez vérifier et respecter ces conditions avant tout téléchargement, tout affichage ou toute redistribution, et
limiter vos requêtes aux volumes raisonnables nécessaires à un usage local. Les scripts respectent un cache local, un
délai entre requêtes Nominatim et une identification User-Agent ; ne les contournez pas.

## 6. Usage acceptable — prévention des abus

Il est interdit d'utiliser ce dépôt ou le logiciel pour :

1. extraire en masse, moissonner ou revendre des tuiles, images, adresses ou bases de données tierces ;
2. exposer publiquement le serveur local (aucune authentification n'est prévue) ou le mettre à disposition de tiers ;
3. contourner des quotas, des limitations techniques, des mesures d'accès ou des conditions d'utilisation ;
4. supprimer, masquer ou modifier les attributions et mentions de licence affichées par l'application ;
5. redistribuer des données téléchargées (imagerie, cadastre, GRHQ, LiDAR, adresses Nominatim, données OSM extraites)
   ou les jeux embarqués (centres de données, barrages, câbles TeleGeography, satellite.js) en violation de leurs licences
   respectives ; en particulier, **retirer `plugins/gods-eye-view/data/cable-geo.json` et `landing-point-geo.json`
   (ou obtenir une licence TeleGeography) pour tout usage commercial** ;
6. présenter le logiciel ou ses données comme un service officiel, une source gouvernementale ou un produit approuvé ;
7. porter atteinte aux serveurs tiers, à la vie privée de personnes ou à des droits de propriété intellectuelle.

Le serveur local refuse les requêtes d'API provenant d'autres sites (`Sec-Fetch-Site: cross-site` ou origine tierce),
n'émet pas d'en-têtes CORS permissifs et écoute par défaut sur `127.0.0.1`. Ne le configurez pas sur une interface
publique sans mesures de sécurité additionnelles (pare-feu, authentification, quotas).

## 7. Confidentialité et absence de télémétrie

HyperMap n'inclut ni compte utilisateur, ni publicité, ni télémétrie, ni analyse d'usage. Les requêtes vers les services
tiers (Esri, Google si activé, EOX, NASA, USGS, OpenFreeMap, Nominatim, services du gouvernement du Québec) sont émises
directement depuis votre machine via le proxy local ; elles sont donc visibles de ces tiers selon leurs politiques. Les
données et le cache restent sur votre disque (`data/`, `cache/`). Aucune information personnelle n'est collectée par
les auteurs. Les journaux du serveur local sont écrits uniquement dans votre terminal ou votre propre fichier redirigé.

## 7 bis. Données live et plugin God's Eye View

Le plugin externe `plugins/gods-eye-view` interroge des services tiers (adsb.lol, USGS, CelesTrak, NASA FIRMS,
OpenStreetMap/Overpass, etc.) via le proxy local `/api/gev/*` et met les réponses en cache dans `cache/gev/`. Ces
données sont fournies **sans garantie** (position, altitude, magnitude, présence de feux ou d'objets peuvent être
incomplètes, retardées ou erronées) et ne doivent pas servir à la navigation aérienne/maritime, à la sécurité ou à des
décisions critiques. La clé optionnelle `FIRMS_MAP_KEY` reste côté serveur et n'est jamais envoyée au navigateur.
Consultez `docs/GODS_EYE_VIEW_DATA_SOURCES.md`, `THIRD_PARTY_NOTICES.md` et `plugins/gods-eye-view/licenses.json`
pour les attributions et limites de chaque source ; le registre est également consultable dans l'application (bouton ⚖).

## 7 ter. RealtyAPI (annonces immobilières)

Le plugin RealtyAPI affiche des annonces issues de services tiers (RealtyAPI, Centris.ca, Realtor.ca) à titre
informatif, sans garantie d'exactitude, de disponibilité, de prix ni de conformité ; ces informations ne constituent
pas un avis immobilier, juridique ou financier. RealtyAPI est un service non officiel payant à crédits, soumis à ses
conditions ; vous êtes responsable de l'usage de votre clé (`REALTYAPI_KEY`, conservée côté serveur et à ne jamais
publier) et du respect des conditions RealtyAPI/Centris/Realtor.ca. Aucune clé ni donnée d'annonce n'est incluse dans le
dépôt public. Voir `THIRD_PARTY_NOTICES.md` et `plugins/gods-eye-view/licenses.json` (panneau ⚖).

## 8. Contenu et données publiques

Les données proviennent de sources ouvertes ou publiques décrites dans le README ; leurs auteurs et fournisseurs ne
garantissent ni leur exactitude ni leur disponibilité. Une donnée absente n'est pas une preuve d'absence dans la
réalité. La consultation d'une fiche cadastrale ou d'un résultat de recherche ne remplace pas une vérification auprès des
autorités compétentes (Registre foncier, ministère, municipalité, etc.).

## 9. Signalement, retrait et sécurité

Pour signaler une vulnérabilité, une utilisation abusive, un problème de droits ou demander une correction/retrait,
utilisez les issues ou l'avis de sécurité privé du dépôt GitHub :
<https://github.com/stephanedenis/hypermap>. Ne publiez pas de secrets ou d'informations personnelles dans une issue.
Voir `SECURITY.md` et `CONTRIBUTING.md`.

## 10. Droit applicable et divisibilité

Ce document est régi par les lois de la province de Québec et les lois fédérales du Canada applicables, sans égard aux
règles de conflit de lois. Les tribunaux compétents du district de Québec (Québec, Canada) ont juridiction exclusive
pour tout litige lié au logiciel ou à ces conditions, sous réserve des droits impératifs des consommateurs. Si une
clause est jugée invalide ou inapplicable, les autres clauses demeurent en vigueur. En cas de contradiction entre ces
documents et des licences tierces, les licences tierces prévalent pour les éléments concernés.

## English summary (non-binding)

HyperMap is free, local-use software provided "as is", without warranty. The repository contains code and documentation
only; no map tiles, imagery, cadastre, addresses or third-party datasets are redistributed. Google Satellite is an
opt-in source subject to Google Maps Platform Terms and restricted to strictly personal local use (no redistribution,
no public/commercial service, no scraping). You are solely responsible for complying with third-party licenses and terms
(OSM ODbL, Nominatim usage policy, EOX CC BY-NC-SA 4.0, Esri, NASA, USGS, Québec government data, HydroBASINS). Do not
expose the local server publicly or abuse third-party services. The French text prevails.

*Dernière mise à jour : 2026-12-29 (ajout God's Eye View, rails, lignes électriques, bâtiments 3D, registre de licences, plugin RealtyAPI).*
