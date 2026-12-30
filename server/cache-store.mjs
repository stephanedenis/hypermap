// Dossier de cache local des données à la demande (hors-ligne / performance).
// Par défaut : <racine du dépôt>/cache (surchargeable via HYPERMAP_CACHE_DIR).
// Sous-dossiers : overlays/<id>/ (Cadastre, GRHQ, LiDAR), hd-tiles/<source>/<z>/ (Esri, Sentinel-2, Google),
// detail/z<z>/ (tuiles OpenFreeMap z12–z14), lots/ (fiches de lots cadastraux).
import fs from 'node:fs';
import path from 'node:path';

export function cacheRoot(root) {
  return path.resolve(process.env.HYPERMAP_CACHE_DIR || path.join(root, 'cache'));
}

export function cacheDir(root, ...parts) {
  const dir = path.join(cacheRoot(root), ...parts);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function walk(dir, acc) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, acc);
    else if (entry.isFile()) {
      try {
        const st = fs.statSync(full);
        acc.files++;
        acc.bytes += st.size;
      } catch { /* fichier supprimé pendant le parcours */ }
    }
  }
}

export function cacheStats(root) {
  const dir = cacheRoot(root);
  const categories = {};
  let totalBytes = 0, totalFiles = 0;
  const labels = {
    overlays: 'Couches Données Québec (images WMS/ArcGIS)',
    'hd-tiles': 'Tuiles d’imagerie haute résolution',
    'fusion-quadtree': 'Quadtree fusion reconstruit dynamiquement (cache)',
    'season-model': 'Modèle de scène saisonnier multi-années (features par cellule)',
    'source-plan': 'Plan d’approvisionnement images sources & priorités de détection',
    'annotation-queue': 'File d’annotation et de détection d’objets à reconstruire',
    bookmarks: 'Signets et lieux enregistrés (locaux + import Google Takeout)',
    territory: 'Données brutes territoire (découpages, socio, écoles, hôpitaux)',
    detail: 'Tuiles vectorielles de détail (rues, eau, libellés)',
    lots: 'Fiches de lots cadastraux',
    search: 'Recherches géocodées (adresses, cache hors-ligne)',
    gev: 'God’s Eye View (vols, séismes, satellites, feux)',
    realty: 'Annonces immobilières RealtyAPI (Centris.ca / Realtor.ca)',
  };
  if (fs.existsSync(dir)) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { entries = []; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const acc = { files: 0, bytes: 0 };
      walk(path.join(dir, entry.name), acc);
      categories[entry.name] = { files: acc.files, bytes: acc.bytes, label: labels[entry.name] || entry.name };
      totalFiles += acc.files;
      totalBytes += acc.bytes;
    }
  }
  return {
    root: dir,
    relativeRoot: path.relative(root, dir) || '.',
    exists: fs.existsSync(dir),
    totalBytes, totalFiles, categories,
    offlineReady: totalFiles > 0,
    note: 'Les données de base (MNT, imageries régionales, vecteurs z6–z11, noms de rues, toponymie) sont locales dans data/ ; cache/ conserve tout ce qui est chargé à la demande pour un usage hors-ligne.',
  };
}
