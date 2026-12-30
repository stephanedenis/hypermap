# Territoire, santé & socio-économique

Module intégré **Territoire, santé & socio-économique** (groupe et calque 2D `territory`, interrupteur maître dédié) :
hôpitaux, découpages administratifs, socio-économique municipal, écoles et fiche au clic.

## Données locales (`npm run territory:build` → `data/territory/`, ignoré par Git)

| Fichier | Contenu | Source / licence |
|---|---|---|
| `hospitals.json` | 427 hôpitaux dans l’emprise (nom, urgence, opérateur, lits, adresse, téléphone, site) | OpenStreetMap via Overpass — ODbL 1.0 |
| `admin-boundaries.json` | Polygones simplifiés : 17 régions administratives, 110 MRC, 1 419 municipalités (codes, MRC, région, désignation) | MERN Québec — Découpages administratifs SDA 1/100 000 (BDAT) — licence ouverte Québec |
| `socio.json` | 1 291 municipalités : population, superficie, densité, site, profil financier 2025 (RFU, évaluations, part résidentielle, évaluation moyenne résidence/logement, RFU par unité, indice RFU) | MAMH — Répertoire des municipalités + Profil financier 2024-2025 — licence ouverte Québec |
| `schools.json` | 2 475 écoles publiques primaires/secondaires : centre de services, IMSE, rang décile IMSE, SFR, rang SFR, élèves, année 2025-2026 | MEQ/INSPQ — Indices de défavorisation 2025-2026 — licence ouverte Québec |
| `meta.json` | Attributions, sources, horodatage | — |

`scripts/data/build_territory.py` télécharge les données brutes dans `cache/territory/` (SDA 87 Mo, défavorisation
43 Mo, CSV MAMH), simplifie les polygones (RDP, tolérance 0,0012° municipalités / 0,004° MRC / 0,006° régions) et
produit les fichiers locaux ; reproductible et hors ligne une fois les bruts en cache.

## Utilisation

Contrôles du module (panneau gauche) :
- **Hôpitaux** (défaut activé) : pastilles croix rouge (plus vif si `emergency=yes`), libellés progressifs ;
- **Écoles & indice de défavorisation** (défaut désactivé) : points bleu→rouge par rang IMSE décile ;
- **Découpages administratifs** (défaut activé) : régions (vue régionale), MRC (moyenne distance), municipalités
  (rapproché) ; libellés selon le niveau affiché ;
- **Choroplèthe socio-économique** (défaut désactivé) + **Indicateur** (population, densité, évaluation moyenne
  résidence, RFU par unité, indice RFU) : municipalités en vue rapprochée, agrégation MRC en vue régionale, légende min/max ;
- **Sources & cadre légal** : attributions et licences.

**Clic sur la carte** : fiche d’une municipalité (type, MRC, région, population, superficie, densité, évaluation moyenne
résidence, RFU/unité, indice RFU, part résidentielle, site, sources) ou d’un hôpital / d’une école proche (urgence,
opérateur, adresse, IMSE/SFR et rangs, élèves). La fiche est dessinée dans un overlay dédié au-dessus des libellés ;
cliquer ailleurs la ferme. Le rendu de l’overlay Territoire est mis en cache hors-écran par signature de caméra/état
(territory-overlay ≈ 0,02 ms/frame à caméra fixe) ; polygones plafonnés à 8 anneaux / 160 points par anneau.

## Limites

- Données socio-économiques = MAMH 2025 (population, finances) : pas encore de recensement détaillé (âge, revenu
  médian, ménages) ni d’indice de défavorisation par aire de diffusion.
- Les superficies MAMH incluent les plans d’eau ; la densité est indicative pour les grands territoires.
- Polygones simplifiés pour l’affichage ; hôpitaux/écoles issus d’OSM/MEQ (pas un registre officiel exhaustif ;
  certains hôpitaux frontaliers US/Ontario/NB figurent dans l’emprise).
