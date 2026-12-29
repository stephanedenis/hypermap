#!/usr/bin/env python3
"""Planificateur d'approvisionnement en images sources et priorités de détection d'objets.

Fonctions :
  1. Audit local : couverture des tuiles HD en cache (par source et zoom), dépôt privé de tuiles fines,
     mosaïques de base, modèle de scène saisonnier ; estimation de la couverture haute résolution (z ≥ 16)
     sur une grille 64×32 de l'emprise.
  2. Découverte STAC en ligne (Microsoft Planetary Computer, Sentinel-2 L2A) sur les 24 derniers mois :
     dates/heures, couverture nuageuse, azimut/élévation solaires, tuile MGRS, actifs (B02/B03/B04/B08/SCL).
     Requête réseau optionnelle (délai court, repli hors-ligne propre) ; aucune image n'est téléchargée.
  3. Carte de priorité de détection à partir de cache/season-model/season-model.npz : bâtiments/voirie
     (urbain), arbres/canopée (végétation), eau/hydrographie, changements inter-annuels, neige.
  4. Écrit cache/source-plan/plan.json + sentinel2-scenes.json + priority.json et affiche les prochaines actions.

Aucune donnée n'est publiée : le cache local est ignoré par Git. Voir docs/SOURCE_STRATEGY.md.
"""
from __future__ import annotations

import json
import math
import time
import urllib.request
from pathlib import Path

import numpy as np

from common import ROOT, load_region

CACHE = ROOT / "cache"
OUT = CACHE / "source-plan"
GRID_W, GRID_H = 64, 32
STAC_URL = "https://planetarycomputer.microsoft.com/api/stac/v1/search"
UA = "hypermap-data-builder/0.1 (+https://github.com/stephanedenis/hypermap)"


def _tile_ranges_for_bbox(bbox: tuple[float, float, float, float], z: int):
    west, south, east, north = bbox
    n = 2 ** z
    x0 = max(0, math.floor((west + 180.0) / 360.0 * n))
    x1 = min(n - 1, math.ceil((east + 180.0) / 360.0 * n) - 1)
    def my(lat):
        r = math.radians(lat)
        return (1.0 - math.log(math.tan(r) + 1.0 / math.cos(r)) / math.pi) / 2.0 * n
    y0 = max(0, math.floor(my(north)))
    y1 = min(n - 1, math.ceil(my(south)) - 1)
    return x0, x1, y0, y1


def audit_local(region: dict) -> dict:
    hd_root = CACHE / "hd-tiles"
    sources = {}
    high_mask = np.zeros((GRID_H, GRID_W), dtype=bool)
    bbox = region["bbox"]
    if hd_root.is_dir():
        for sdir in sorted(hd_root.iterdir()):
            if not sdir.is_dir():
                continue
            zooms = {}
            for zdir in sdir.iterdir():
                if not zdir.is_dir() or not zdir.name.isdigit():
                    continue
                z = int(zdir.name)
                files = [f for f in zdir.iterdir() if f.is_file() and f.suffix.lower() in (".jpg", ".jpeg", ".png")]
                if not files:
                    continue
                zooms[z] = len(files)
                if z >= 16:
                    for f in files:
                        stem = f.stem
                        if "_" not in stem:
                            continue
                        try:
                            x, y = (int(v) for v in stem.split("_")[:2])
                        except ValueError:
                            continue
                        n = 2 ** z
                        west = x / n * 360.0 - 180.0
                        east = (x + 1) / n * 360.0 - 180.0
                        def lat_at(yy):
                            r = math.pi * (1.0 - 2.0 * yy / n)
                            return math.degrees(math.atan(math.sinh(r)))
                        north, south = lat_at(y), lat_at(y + 1)
                        cx0 = int(max(0, min(GRID_W - 1, math.floor((west - bbox["west"]) / (bbox["east"] - bbox["west"]) * GRID_W))))
                        cx1 = int(max(0, min(GRID_W - 1, math.floor((east - bbox["west"]) / (bbox["east"] - bbox["west"]) * GRID_W))))
                        cy0 = int(max(0, min(GRID_H - 1, math.floor((bbox["north"] - north) / (bbox["north"] - bbox["south"]) * GRID_H))))
                        cy1 = int(max(0, min(GRID_H - 1, math.floor((bbox["north"] - south) / (bbox["north"] - bbox["south"]) * GRID_H))))
                        high_mask[cy0:cy1 + 1, cx0:cx1 + 1] = True
            sources[sdir.name] = {
                "zooms": {str(k): v for k, v in sorted(zooms.items())},
                "totalTiles": sum(zooms.values()),
                "maxZoom": max(zooms) if zooms else None,
                "z16plusTiles": sum(v for z, v in zooms.items() if z >= 16),
            }
    # Dépôt privé (feuilles fines uniquement)
    repo = Path(str((ROOT.parent / "hypermap-tiles").resolve()))
    repo_info = {"path": repo.name, "available": False, "seasons": {}}
    try:
        idx = json.loads((repo / "index.json").read_text(encoding="utf-8"))
        repo_info["available"] = True
        for season, data in (idx.get("seasons") or {}).items():
            leaves = data.get("leaves") or {}
            count = sum(int(v.get("count", 0)) for v in leaves.values())
            repo_info["seasons"][season] = {"zooms": data.get("zooms", []), "tiles": count}
    except Exception:  # noqa: BLE001
        pass
    base = {}
    raster = ROOT / "data" / "raster"
    for p in sorted(raster.glob("imagery-*.jpg")):
        base[p.stem.replace("imagery-", "")] = {"bytes": p.stat().st_size}
    fusion_meta = None
    fm = raster / "imagery-fusion.json"
    if fm.exists():
        try:
            m = json.loads(fm.read_text(encoding="utf-8"))
            fusion_meta = {"sources": [s["id"] for s in m.get("sources", [])], "createdAt": m.get("createdAt"), "reference": m.get("reference")}
        except Exception:  # noqa: BLE001
            pass
    season_model = None
    sm = CACHE / "season-model" / "index.json"
    if sm.exists():
        try:
            m = json.loads(sm.read_text(encoding="utf-8"))
            season_model = {"format": m.get("format"), "grid": m.get("grid"), "channels": len(m.get("channels", [])), "datedSources": m.get("datedSources", []), "undatedSources": m.get("undatedSources", [])}
        except Exception:  # noqa: BLE001
            pass
    coverage_pct = round(float(high_mask.mean()) * 100.0, 2)
    return {
        "hdSources": sources,
        "privateTilesRepo": repo_info,
        "baseMosaics": base,
        "fusionMetadata": fusion_meta,
        "seasonModel": season_model,
        "highResCoverage": {"thresholdZoom": 16, "grid": [GRID_W, GRID_H], "cellPercent": coverage_pct, "method": "cellules 64×32 couvertes par au moins une tuile HD z≥16 en cache (sources publiques et dépôt privé)"},
    }


def stac_discover(region: dict, months: int = 24, cloud_max: int = 25, limit: int = 60) -> dict:
    b = region["bbox"]
    end = time.time()
    start = end - months * 30.4375 * 86400
    fmt = lambda t: time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t))
    body = {
        "collections": ["sentinel-2-l2a"],
        "bbox": [b["west"], b["south"], b["east"], b["north"]],
        "datetime": f"{fmt(start)}/{fmt(end)}",
        "limit": limit,
        "query": {"eo:cloud_cover": {"lt": cloud_max}},
        "sortby": [{"field": "properties.datetime", "direction": "desc"}],
    }
    req = urllib.request.Request(STAC_URL, data=json.dumps(body).encode("utf-8"), headers={"Content-Type": "application/json", "User-Agent": UA})
    try:
        raw = urllib.request.urlopen(req, timeout=20).read()
        data = json.loads(raw)
        scenes = []
        for f in data.get("features", []):
            p = f.get("properties", {})
            scenes.append({
                "id": f.get("id"),
                "datetime": p.get("datetime"),
                "cloudCover": p.get("eo:cloud_cover"),
                "platform": p.get("platform"),
                "sunAzimuth": p.get("view:sun_azimuth"),
                "sunElevation": p.get("view:sun_elevation"),
                "mgrsTile": p.get("s2:mgrs_tile"),
                "bbox": f.get("bbox"),
                "assets": sorted((f.get("assets") or {}).keys()),
            })
        # Résumé par année/mois pour piloter la sélection saisonnière
        by_year: dict[str, int] = {}
        for s in scenes:
            y = str((s.get("datetime") or "")[:4])
            by_year[y] = by_year.get(y, 0) + 1
        return {"ok": True, "source": "Microsoft Planetary Computer STAC (Sentinel-2 L2A)", "query": {"months": months, "cloudMax": cloud_max, "limit": limit}, "sceneCount": len(scenes), "byYear": by_year, "scenes": scenes, "note": "Métadonnées uniquement (aucune image téléchargée) ; dates/heures et géométrie solaire utilisables pour la reconstitution saisonnière."}
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "source": "Microsoft Planetary Computer STAC", "error": str(exc), "scenes": [], "note": "Découverte hors-ligne : les scènes déjà en cache et les autres sources ouvertes restent disponibles."}


def detection_priorities() -> dict:
    npz = CACHE / "season-model" / "season-model.npz"
    if not npz.exists():
        return {"available": False, "note": "Lancer d'abord npm run season:model"}
    d = np.load(npz, allow_pickle=False)
    def g(name, default=0.0):
        if name not in d.files:
            return np.full((GRID_H * 2, GRID_W * 2), default, dtype=np.float32)
        return d[name].astype(np.float32)
    veg = np.clip(g("veg_fraction"), 0, 1)
    urban = np.clip(g("urban_score"), 0, 1)
    water = g("water_mask") > 0.5
    canopy = np.clip(g("canopy_proxy"), 0, 1)
    snow = np.clip(g("snow_score"), 0, 1)
    dgreen = np.abs(g("delta_green_2020_2025"))
    dluma = np.abs(g("delta_luma_2020_2025"))
    change = np.clip(0.6 * (dgreen / (np.percentile(dgreen, 95) + 1e-6)) + 0.4 * (dluma / (np.percentile(dluma, 95) + 1e-6)), 0, 1)
    total = max(1, veg.size)
    def frac(mask):
        return round(float(np.count_nonzero(mask)) / total * 100.0, 2)
    land = ~water
    # Luma moyenne multi-sources pour un proxy urbain robuste (les scores urbains du modèle sont très épars).
    luma_keys = [k for k in d.files if k.startswith("luma_")]
    luma_mean = np.mean([d[k].astype(np.float32) for k in luma_keys], axis=0) if luma_keys else np.zeros_like(veg)
    luma_vals = luma_mean[land] if land.any() else luma_mean.ravel()
    luma_thr = float(np.quantile(luma_vals, 0.70))
    urban_thr = round(luma_thr, 4)
    urban_mask = land & (veg < 0.35) & (luma_mean >= luma_thr)
    change_vals = change[land] if land.any() else change.ravel()
    change_thr = float(np.quantile(change_vals, 0.90))
    change_mask = land & (change >= change_thr)
    return {
        "available": True,
        "source": "cache/season-model/season-model.npz",
        "classes": {
            "buildings_roads": {"cellsPercent": frac(urban_mask), "thresholdLuma": urban_thr, "method": "luma multi-sources ≥ p70 sur terres non végétalisées (proxy bâti/voirie)", "priorityMean": round(float(urban.mean()), 4), "suggestedModels": ["SAM2/Mask2Former + empreintes OSM", "RT-DETR/YOLO pour voirie et bâtiments manquants"], "sources": ["Google/Esri HD (local)", "NAIP/HRDEM/orthophotos Québec", "OSM pour labels"]},
            "trees_canopy": {"cellsPercent": frac(veg > 0.45), "priorityMean": round(float(canopy.mean()), 4), "suggestedModels": ["SegFormer forêt/espèces", "Depth Anything V2 (indice) + LiDAR/DSM pour hauteurs", "couronnes SAM2"], "sources": ["Sentinel-2 2020/2025", "LiDAR/HRDEM CanElevation", "drone SfM local"]},
            "water_hydrography": {"cellsPercent": frac(water), "priorityMean": round(float(water.mean()), 4), "suggestedModels": ["SegFormer/SAM2 eau", "fusion GRHQ/LiDAR lits d'écoulement"], "sources": ["Sentinel-1 SAR", "Sentinel-2", "GRHQ/MRNF LiDAR"]},
            "change_detection": {"highChangeCellsPercent": frac(change_mask), "threshold": round(change_thr, 4), "priorityMean": round(float(change.mean()), 4), "suggestedModels": ["différence bi-temporelle / change detection", "active learning sur tuiles incertaines"], "sources": ["Sentinel-2 L2A daté STAC", "archives Sentinel-2 cloudless 2020/2025", "prises haute résolution ciblées"]},
            "snow_ice": {"cellsPercent": frac(snow > 0.5), "priorityMean": round(float(snow.mean()), 4), "suggestedModels": ["indice NDSI / segmentation neige"], "sources": ["Sentinel-2 hiver daté", "MODIS/VIIRS GIBS"]},
        },
        "note": "Priorités calculées à partir des features de scène (proxys) : elles orientent la collecte d'images et l'annotation, pas une vérité terrain.",
    }


def main() -> None:
    t0 = time.time()
    OUT.mkdir(parents=True, exist_ok=True)
    region = load_region()
    local = audit_local(region)
    stac = stac_discover(region)
    prio = detection_priorities()
    (OUT / "sentinel2-scenes.json").write_text(json.dumps(stac, ensure_ascii=False, indent=2), encoding="utf-8")
    (OUT / "priority.json").write_text(json.dumps(prio, ensure_ascii=False, indent=2), encoding="utf-8")
    actions = []
    if local["highResCoverage"]["cellPercent"] < 100:
        actions.append("Compléter la couverture haute résolution (z≥16) : cibler les cellules hors couverture avec Esri/Google local, Orthophotos Québec/NAIP/HRDEM et le dépôt privé.")
    if local["privateTilesRepo"]["available"]:
        actions.append("Étendre le dépôt privé hypermap-tiles par zones/zooms utiles (feuilles fines uniquement, quadtree reconstruit dynamiquement).")
    else:
        actions.append("Initialiser/populer le dépôt privé hypermap-tiles (HYPERMAP_TILES_REPO).")
    if stac["ok"]:
        actions.append(f"Scènes Sentinel-2 L2A disponibles (24 mois, nuages<25 %) : {stac['sceneCount']} — sélectionner par date/heure/soleil pour la phénologie et la neige.")
    else:
        actions.append("Découverte STAC indisponible hors-ligne : réessayer avec réseau ou utiliser les scènes/caches locaux.")
    actions.append("Boucle continue : ré-auditer la couverture et les changements, annoter/corriger les tuiles prioritaires, entraîner/fine-tuner les détecteurs locaux sur les 2 GPU, publier les modèles/tuiles dans le cache/privé.")
    plan = {
        "version": 1,
        "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "region": region["id"],
        "localAudit": local,
        "stac": {k: v for k, v in stac.items() if k != "scenes"},
        "detectionPriorities": {k: v for k, v in prio.items() if k != "source"},
        "recommendedActions": actions,
        "docs": "docs/SOURCE_STRATEGY.md",
        "durationSeconds": round(time.time() - t0, 1),
    }
    (OUT / "plan.json").write_text(json.dumps(plan, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[sources:plan] couverture haute résolution (z≥16) : {local['highResCoverage']['cellPercent']:.1f} % de l'emprise ; dépôt privé : {'oui' if local['privateTilesRepo']['available'] else 'non'} ; modèle saisonnier : {'oui' if local['seasonModel'] else 'non'}")
    print(f"[sources:plan] STAC Sentinel-2 L2A : {'ok — ' + str(stac['sceneCount']) + ' scènes' if stac['ok'] else 'indisponible (' + stac.get('error','') + ')'}")
    if prio.get("available"):
        print("[sources:plan] priorités détection : " + ", ".join(f"{k}={v.get('cellsPercent', v.get('highChangeCellsPercent'))}%" for k, v in prio["classes"].items()))
    print("[sources:plan] -> " + ", ".join(str(p.relative_to(ROOT)) for p in [OUT / "plan.json", OUT / "sentinel2-scenes.json", OUT / "priority.json"]))


if __name__ == "__main__":
    main()
