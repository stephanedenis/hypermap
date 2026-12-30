# Signets HyperMap et lieux enregistrés Google Maps

## Signets locaux

- Bouton **🔖** de la barre supérieure → panneau **Signets & lieux enregistrés**.
- **Ajouter la vue actuelle** : enregistre le nom, la liste, une note et la vue (lon/lat, zoom, yaw, pitch,
  exagération, source d’imagerie). Les signets s’affichent sur la carte (pastille ★ + nom) et un clic sur **Aller**
  vole vers le lieu en restaurant la vue.
- **Éditer** : nom, liste, note, adresse, longitude, latitude. **Supprimer** ; les listes sont créées à la volée en
  saisissant un nouveau nom de liste.
- **Stockage** : `cache/bookmarks/bookmarks.json` (cache local ignoré par Git, écriture atomique côté serveur) ;
  aucune donnée n’est envoyée à un service externe. API locale `/api/bookmarks` (GET/POST/PUT/DELETE), protégée
  contre les requêtes cross-origin.

## Compte Google Maps : import/export Google Takeout

Google n’expose **pas d’API publique** permettant de lire ou modifier directement les listes « Enregistrés » d’un
compte Google Maps sans créer un projet OAuth/Google Cloud et utiliser des API non prévues pour cet usage. Le
mécanisme fiable et sans secret est l’export **Google Takeout** :

1. Dans Google Takeout, sélectionner **Maps (your places / vos lieux)** et exporter.
2. Dans HyperMap : **Importer Google Takeout** avec `Saved Places.json` (GeoJSON/JSON), un **KML** (Google My Maps /
   Takeout) ou un **CSV** ; mode *Fusionner* (mise à jour des lieux déjà importés par `place_id`/nom+coordonnées)
   ou *Remplacer tout*.
3. Voir et éditer les lieux importés dans le panneau (notes, listes, coordonnées, adresses) : les éléments issus de
   Takeout sont marqués « Google Takeout ».
4. **Exporter** en **KML** (réimportable dans Google My Maps ou d’autres logiciels cartographiques), GeoJSON ou CSV.

Formats acceptés :

- `Saved Places.json` / GeoJSON : `FeatureCollection` de `Feature` `Point` (propriétés `name`, `address`, `note`,
  `list`, `google_maps_url`…), ou tableau/objet JSON de lieux (`name`/`title`, `lat`/`latitude`, `lon`/`lng`,
  `location`, `coordinates`).
- KML : dossiers (`<Folder><name>…`) utilisés comme listes, `<Placemark>` avec `<Point><coordinates>lon,lat</coordinates>`,
  `description`, `ExtendedData` (`note`, `list`, `url`, `place_id`).
- CSV : colonnes `Title/Name`, `List/Folder`, `Latitude`, `Longitude`, `Note/Comment`, `Address`, `URL` (les
  coordonnées peuvent être extraites d’une URL Google Maps `@lat,lon`, `!3d…!4d…`, `query=lat,lon`).

Limites honnêtes : pas de synchronisation bidirectionnelle automatique avec le compte Google (pas de connexion au
compte) ; les liens courts `maps.app.goo.gl` sans coordonnées ne sont pas résolus hors-ligne ; les tracés/polygones
KML ne sont pas importés comme signets (seuls les points le sont). Le stockage local reste sur la machine.
