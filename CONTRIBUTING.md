# Contribuer à HyperMap

Merci de votre intérêt. Ce dépôt est public pour partager le **code** d'une application locale de cartographie 3D ;
il n'a pas vocation à héberger, redistribuer ou mettre à disposition des données cartographiques tierces.

## Règles de contribution

1. **Données dans Git** : ne commitez jamais `data/`, `cache/`, `dist/`, `.venv/`, `node_modules/`, des tuiles,
   images, extractions OSM, données cadastrales, GRHQ, LiDAR, adresses Nominatim ou journaux de cache. **Exception
   encadrée** : les snapshots tiers de `plugins/gods-eye-view/data/` déjà présents (ODbL, CC BY-NC-SA 3.0 non
   commercial, etc.) doivent conserver leurs README de licence et être inscrits dans
   `plugins/gods-eye-view/licenses.json`, `THIRD_PARTY_NOTICES.md` et `docs/GODS_EYE_VIEW_DATA_SOURCES.md` ; ne pas y
   ajouter de données sans licence compatible, et **retirer TeleGeography pour tout usage commercial**.
2. **Respect des licences et conditions tierces** : toute nouvelle source de données ou d'imagerie doit être
   documentée dans `THIRD_PARTY_NOTICES.md`, `plugins/gods-eye-view/licenses.json` (registre de l'interface), le README
   et, le cas échéant, `plugins/gods-eye-view/features.json` (statut du portage God's Eye View). Les sources
   restrictives ou non redistribuables (ex. Google Maps) doivent être **opt-in**, désactivées par défaut, sans données
   incluses ni téléchargement automatique lors du build standard.
3. **Pas d'abus** : ne contournez pas les caches, délais (Nominatim ≥ 1 s), en-têtes User-Agent, limites de tuiles, ni le
   refus des requêtes d'API cross-origin. Ne proposez pas de scripts de moissonnage massif, de revente de données ou de
   contournement de quotas. Le serveur doit rester lié par défaut à `127.0.0.1`, sans exposition publique.
4. **Pas de secrets ni de données personnelles** : aucun mot de passe, jeton, clé d'API, courriel personnel ou donnée
   privée dans le code, les exemples, les captures d'écran ou l'historique Git.
5. **Licence des contributions** : en proposant une modification, vous acceptez qu'elle soit publiée sous licence MIT
   (`LICENSE`), et vous confirmez détenir les droits nécessaires sur le code proposé (pas de copier-coller de code tiers
   incompatible).
6. **Qualité** : décrire le changement, mettre à jour la documentation (README/AGENTS.md) et les tests si nécessaire ;
   exécuter avant envoi :
   ```bash
   npm test && npm run build && npm run test:e2e
   npm run data:build -- manifest verify
   ```
   Les tests e2e supposent Chrome/Chromium et un GPU WebGL2 ; les sources opt-in absentes (Google) sont signalées sans
   faire échouer la suite.
7. **Signalements** : utilisez les issues GitHub pour les bogues/documentation ; pour les questions de sécurité ou de
   droits, suivez `SECURITY.md` et n'incluez pas de données sensibles dans une issue publique.

## Style

- Interface et documentation en **français**, code/identifiants en anglais ou français selon l'usage existant.
- TypeScript strict, pas de framework UI supplémentaire (DOM natif + WebGL2), dépendances runtime minimales.
- Commits atomiques avec message clair ; ne réécrivez pas l'historique public sans raison majeure.
