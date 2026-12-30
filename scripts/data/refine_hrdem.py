#!/usr/bin/env python3
"""Raffine les hauteurs 3D (végétation et bâtiments) avec le nDSM LiDAR HRDEM 1 m.

Entrées : data/hrdem/{meta.json,ndsm.f16} (ligne 0 = sud), data/3d-model/{vegetation,buildings}.json.
Sorties : met à jour les hauteurs (heightM / h) et ajoute les métadonnées hrdemRefinement.
Le nDSM = DSM − DTM mesure la hauteur des objets surélevés (toits, canopée) au-dessus du sol.
Étiquetage : hauteur mesurée LiDAR (HRDEM/CanElevation), remplace les proxies pour les objets couverts ;
les objets hors zone HRDEM conservent leur hauteur précédente. Données locales non publiées.
"""
from __future__ import annotations

import json
import math
import time
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
HRDEM = ROOT / "data" / "hrdem"
VEG = ROOT / "data" / "3d-model" / "vegetation.json"
BLD = ROOT / "data" / "3d-model" / "buildings.json"


def sample(arr: np.ndarray, meta: dict, lon: float, lat: float, radius: int = 1, mode: str = "median"):
    bb = meta["bboxWgs84"]
    H, W = arr.shape
    if not (bb["west"] <= lon <= bb["east"] and bb["south"] <= lat <= bb["north"]):
        return None
    x = (lon - bb["west"]) / (bb["east"] - bb["west"]) * (W - 1)
    y = (lat - bb["south"]) / (bb["north"] - bb["south"]) * (H - 1)  # ligne 0 = sud
    ix, iy = int(round(x)), int(round(y))
    x0, x1 = max(0, ix - radius), min(W, ix + radius + 1)
    y0, y1 = max(0, iy - radius), min(H, iy + radius + 1)
    vals = arr[y0:y1, x0:x1].astype(np.float32)
    if vals.size == 0:
        return None
    v = float(np.percentile(vals, 90) if mode == "p90" else np.median(vals))
    return v if math.isfinite(v) and v > 0 else None


def main():
    t0 = time.time()
    meta_p = HRDEM / "meta.json"
    ndsm_p = HRDEM / "ndsm.f16"
    if not meta_p.exists() or not ndsm_p.exists():
        raise SystemExit('HRDEM absent : lancer npm run hrdem:fetch')
    meta = json.loads(meta_p.read_text(encoding="utf-8"))
    bb = meta["bboxWgs84"]
    arr = np.fromfile(ndsm_p, dtype=np.float16).reshape((meta["height"], meta["width"]))
    source = f"{meta.get('collection')}/{meta.get('itemId')} — {meta.get('attribution')}"
    veg_stats = bld_stats = None
    if VEG.exists():
        veg = json.loads(VEG.read_text(encoding="utf-8"))
        updated = 0; total_in = 0
        for tree in veg.get("trees", []):
            lon, lat = float(tree["lon"]), float(tree["lat"])
            if not (bb["west"] <= lon <= bb["east"] and bb["south"] <= lat <= bb["north"]):
                continue
            total_in += 1
            old_h = float(tree.get("heightM", 8))
            z = sample(arr, meta, lon, lat, radius=1, mode="p90")
            if z is None or z < 1.5:
                continue
            new_h = round(float(min(32.0, max(2.5, z))), 2)
            ratio = new_h / max(old_h, 1.0)
            tree["heightHrdemM"] = new_h
            tree["heightM"] = new_h
            tree["radiusM"] = round(float(min(12.0, max(1.0, float(tree.get("radiusM", 3.0)) * ratio))), 2)
            tree["heightSource"] = "hrdem-ndsm"
            updated += 1
        hs = [float(t.get("heightM", 0)) for t in veg.get("trees", [])]
        veg["statistics"]["heightM"] = {"min": round(min(hs), 1), "max": round(max(hs), 1), "mean": round(sum(hs) / len(hs), 1)} if hs else veg["statistics"].get("heightM")
        veg["hrdemRefinement"] = {
            "appliedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "source": source,
            "treesInZone": total_in, "heightsUpdated": updated,
            "method": "hauteur = percentile 90 du nDSM (DSM − DTM LiDAR 1 m) autour de la couronne ; rayon ajusté proportionnellement ; clamp 2,5–32 m.",
        }
        VEG.write_text(json.dumps(veg, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        veg_stats = (total_in, updated)
    if BLD.exists():
        bld = json.loads(BLD.read_text(encoding="utf-8"))
        updated = 0; total_in = 0
        for b in bld.get("buildings", []):
            lon, lat = float(b["lon"]), float(b["lat"])
            if not (bb["west"] <= lon <= bb["east"] and bb["south"] <= lat <= bb["north"]):
                continue
            total_in += 1
            z = sample(arr, meta, lon, lat, radius=2, mode="p90")
            if z is None or z < 1.5:
                continue
            old_h = float(b.get("h") or 5.0)
            new_h = round(float(min(220.0, max(2.0, z))), 1)
            b["hHrdemM"] = new_h
            b["hOsm"] = old_h
            b["h"] = new_h
            b["heightSource"] = "hrdem-ndsm"
            updated += 1
        bld["hrdemRefinement"] = {
            "appliedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "source": source,
            "buildingsInZone": total_in, "heightsUpdated": updated,
            "method": "hauteur = percentile 90 du nDSM LiDAR autour du centroïde ; clamp 2–220 m ; hauteur OSM conservée dans hOsm.",
        }
        BLD.write_text(json.dumps(bld, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        bld_stats = (total_in, updated)
    print(f"[hrdem-refine] végétation zone={veg_stats} ; bâtiments zone={bld_stats} en {time.time() - t0:.1f} s" if veg_stats and bld_stats else f"[hrdem-refine] terminé en {time.time() - t0:.1f} s")


if __name__ == "__main__":
    main()
