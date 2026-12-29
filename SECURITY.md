# Sécurité et usage responsable

## Modèle de sécurité

HyperMap est un **serveur local** conçu pour écouter par défaut sur `127.0.0.1` (interface de boucle locale) sans
authentification. Il ne doit **pas** être exposé sur Internet ni sur un réseau non fiable sans mesures de protection
supplémentaires (pare-feu, reverse proxy authentifié, quotas, TLS, filtrage des origines). Les API locales refusent par
ailleurs les requêtes d'API cross-origin (`Sec-Fetch-Site: cross-site` ou en-tête `Origin` tiers) et n'émettent pas
d'en-têtes CORS permissifs.

## Signaler une vulnérabilité

N'ouvrez pas d'issue publique pour une vulnérabilité exploitable. Utilisez l'**avis de sécurité privé** du dépôt :
<https://github.com/stephanedenis/hypermap/security/advisories/new>. Indiquez la version/commit, les étapes de
reproduction et l'impact, sans joindre de données personnelles ni de secrets. Vous recevrez un accusé de réception dans
les meilleurs délais ; la divulgation publique coordonnée est encouragée après correction.

## Signaler un abus ou un problème de droits

Pour signaler un usage abusif du logiciel/dépôt, une atteinte à des droits ou demander un retrait/correction, utilisez
les issues GitHub ou l'avis privé ci-dessus. Les mainteneurs peuvent retirer ou modifier tout contenu contraire aux
licences tierces ou aux présentes conditions.

## Bonnes pratiques utilisateur

- Gardez le serveur sur `127.0.0.1` ; ne définissez pas `HYPERMAP_HOST=0.0.0.0` sans protection.
- Protégez/vérifiez les dossiers `data/` et `cache/` (données tierces soumises à leurs licences ; ne pas les publier).
- Utilisez de préférence le menu **🔑 Clés API** (ou `.env`, ignoré par Git, permissions 600) pour vos clés
  (`REALTYAPI_KEY`, `FIRMS_MAP_KEY`) : elles restent côté serveur, ne sont jamais renvoyées au navigateur ni journalisées.
- Ne committez jamais de secrets, de clés ou de données personnelles ; le dépôt public ne doit contenir que du code et
  de la documentation.
- Respectez les conditions des services tiers (Google opt-in local uniquement, Nominatim 1 req/s + cache, EOX non
  commercial, ODbL/attribution OSM, Données Québec) — voir `DISCLAIMER.md` et `THIRD_PARTY_NOTICES.md`.
