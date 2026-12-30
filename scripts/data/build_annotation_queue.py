#!/usr/bin/env python3
"""File d'annotation / détection d'objets à reconstruire.

Croise :
  - cache/source-plan/plan.json (file priorityCells et classes de priorité du modèle de scène) ;
  - cache/season-model/season-model.npz (features multi-années) ;
  - data/3d-model/{vegetation,buildings}.json (zones déjà modélisées 3D et couvertes).
Produit cache/annotation-queue/queue.json : tâches d'annotation/revue (bbox, cibles d'objets, signaux, sources,
actions) pour guider la détection d'objets et les futures reconstructions (bâtiments, voirie, arbres, eau,
changements). Aucun téléchargement ni modèle IA : simple priorisation reproductible.
"""
from __future__ import annotations

import json
import time
from pathlib import Path

import numpy as np

from common import ROOT, load_region

OUT = ROOT / "cache" / "annotation-queue"
PLAN = ROOT / "cache" / "source-plan" / "plan.json"
SEASON = ROOT / "cache" / "season-model" / "season-model.npz"
GRID_W, GRID_H = 64, 32
TARGETS_BY_SIGNAL = {
    "buildings_roads": ["building_footprints", "roof_colors", "road_and_rail_centerlines", "bridge_decks"],
    "trees_canopy": ["tree_crowns", "canopy_height", "species_broadleaf_conifer"],
    "water_hydrography": ["water_bodies", "river_banks", "flow_paths"],
    "change_detection": ["new_or_changed_buildings", "vegetation_change", "road_change"],
    "snow_ice": ["snow_cover", "ice_on_water"],
}


def main() -> None:
    t0 = time.time()
    OUT.mkdir(parents=True, exist_ok=True)
    region = load_region()
    bb = region["bbox"]
    plan = json.loads(PLAN.read_text(encoding="utf-8")) if PLAN.exists() else {}
    entries = []
    model_zones = []
    for name in ("vegetation", "buildings"):
        p = ROOT / "data" / "3d-model" / f"{name}.json"
        if p.exists():
            try:
                d = json.loads(p.read_text(encoding="utf-8"))
                b = d.get("bboxWgs84")
                if b:
                    model_zones.append({"kind": name, "bbox": [b["west"], b["south"], b["east"], b["north"]], "count": d.get("statistics", {}).get("trees") or d.get("count")})
            except Exception:  # noqa: BLE001
                pass

    # 1) Cellules prioritaires du plan d'approvisionnement → cibles d'objets déduites des signaux.
    for i, cell in enumerate(plan.get("priorityCells", [])):
        sig = cell.get("signals", {})
        targets = []
        if sig.get("luma", 0) > 0.16 or sig.get("change", 0) > 0.4:
            targets += TARGETS_BY_SIGNAL["buildings_roads"]
        if sig.get("veg", 0) > 0.45:
            targets += TARGETS_BY_SIGNAL["trees_canopy"]
        if sig.get("change", 0) > 0.5:
            targets += TARGETS_BY_SIGNAL["change_detection"]
        if sig.get("water", 0) > 0.25:
            targets += TARGETS_BY_SIGNAL["water_hydrography"]
        targets = list(dict.fromkeys(targets)) or TARGETS_BY_SIGNAL["buildings_roads"] + TARGETS_BY_SIGNAL["trees_canopy"]
        entries.append({
            "id": f"cell-{i:02d}",
            "kind": "acquisition+annotation",
            "priority": round(float(cell.get("score", 0)), 4),
            "center": cell.get("center"),
            "bbox": cell.get("bbox"),
            "targets": targets,
            "signals": sig,
            "reason": "cellule hors couverture HD z≥16 à forte valeur multi-sources (urbain/lisière/changement)",
            "suggestedSources": cell.get("recommendedSources", []),
            "status": "todo",
        })

    # 2) Scènes du modèle de scène : cellules 64×32 les plus urbaines / arborées hors couverture 3D existante.
    if SEASON.exists():
        d = np.load(SEASON, allow_pickle=False)
        def coarse(name: str) -> np.ndarray:
            if name not in d.files:
                return np.zeros((GRID_H, GRID_W), np.float32)
            a = d[name].astype(np.float32)
            h, w = a.shape
            return a[: h // 16 * 16, : w // 16 * 16].reshape(GRID_H, 16, GRID_W, 16).mean(axis=(1, 3))
        veg = coarse("veg_fraction")
        luma_keys = [k for k in d.files if k.startswith("luma_")]
        luma = np.mean([coarse(k) for k in luma_keys], axis=0) if luma_keys else np.zeros_like(veg)
        water = coarse("water_mask")
        dgreen = np.abs(coarse("delta_green_2020_2025"))
        dluma = np.abs(coarse("delta_luma_2020_2025"))
        change = 0.6 * dgreen / (float(np.percentile(dgreen, 95)) + 1e-6) + 0.4 * dluma / (float(np.percentile(dluma, 95)) + 1e-6)
        covered = np.zeros((GRID_H, GRID_W), dtype=bool)
        for z in model_zones:
            w, so, e, n = z["bbox"]
            cx0 = int(max(0, min(GRID_W - 1, (w - bb["west"]) / (bb["east"] - bb["west"]) * GRID_W)))
            cx1 = int(max(0, min(GRID_W - 1, (e - bb["west"]) / (bb["east"] - bb["west"]) * GRID_W)))
            cy0 = int(max(0, min(GRID_H - 1, (bb["north"] - n) / (bb["north"] - bb["south"]) * GRID_H)))
            cy1 = int(max(0, min(GRID_H - 1, (bb["north"] - so) / (bb["north"] - bb["south"]) * GRID_H)))
            covered[cy0:cy1 + 1, cx0:cx1 + 1] = True
        dx = (bb["east"] - bb["west"]) / GRID_W
        dy = (bb["north"] - bb["south"]) / GRID_H
        luma_n = luma / (float(np.percentile(luma, 95)) + 1e-6)
        scores = {
            "urban": np.clip(0.6 * luma_n + 0.25 * (1 - veg) + 0.15 * change, 0, 5),
            "canopy": np.clip(0.65 * veg + 0.2 * change + 0.15 * luma_n, 0, 5),
            "change": np.clip(0.7 * change + 0.2 * veg + 0.1 * luma_n, 0, 5),
        }
        used = set()
        for key, arr in scores.items():
            arr = arr.copy()
            arr[covered] *= 0.15
            arr[water > 0.6] *= 0.25
            idx = np.dstack(np.unravel_index(np.argsort(arr.ravel())[::-1], arr.shape))[0]
            n_added = 0
            for cy, cx in idx:
                if n_added >= 10:
                    break
                if (int(cy), int(cx)) in used:
                    continue
                used.add((int(cy), int(cx)))
                w = bb["west"] + cx * dx
                e = w + dx
                n = bb["north"] - cy * dy
                so = n - dy
                targets = {
                    "urban": TARGETS_BY_SIGNAL["buildings_roads"] + TARGETS_BY_SIGNAL["water_hydrography"],
                    "canopy": TARGETS_BY_SIGNAL["trees_canopy"] + TARGETS_BY_SIGNAL["change_detection"],
                    "change": TARGETS_BY_SIGNAL["change_detection"] + TARGETS_BY_SIGNAL["buildings_roads"],
                }[key]
                entries.append({
                    "id": f"model-{key}-{n_added:02d}",
                    "kind": "annotation",
                    "priority": round(float(arr[cy, cx]), 4),
                    "center": {"lon": round((w + e) / 2, 4), "lat": round((so + n) / 2, 4)},
                    "bbox": [round(w, 4), round(so, 4), round(e, 4), round(n, 4)],
                    "targets": targets,
                    "signals": {"scoreKey": key, "veg": round(float(veg[cy, cx]), 3), "luma": round(float(luma[cy, cx]), 3), "change": round(float(change[cy, cx]), 3), "water": round(float(water[cy, cx]), 3)},
                    "reason": {"urban": "cellule urbaine prioritaire pour empreintes bâti/voirie", "canopy": "cellule arborée prioritaire pour couronnes/espèces/canopée", "change": "changement inter-annuel prioritaire pour revue"}[key],
                    "suggestedSources": ["Sentinel-2 L2A daté (STAC)", "orthophoto/HRDEM local ou Québec/NRCan", "OSM pour pré-annotation"],
                    "status": "todo",
                })
                n_added += 1

    # 3) Tâches de revue des modèles 3D déjà construits (contrôle qualité / complétion).
    for z in model_zones:
        entries.append({
            "id": f"review-{z['kind']}",
            "kind": "review",
            "priority": 1.0,
            "bbox": z["bbox"],
            "center": {"lon": round((z["bbox"][0] + z["bbox"][2]) / 2, 4), "lat": round((z["bbox"][1] + z["bbox"][3]) / 2, 4)},
            "targets": TARGETS_BY_SIGNAL["trees_canopy"] if z["kind"] == "vegetation" else TARGETS_BY_SIGNAL["buildings_roads"],
            "signals": {"modelledObjects": z["count"]},
            "reason": "revue humaine du modèle 3D (positions, hauteurs, couleurs/espèces, complétion bâti hors OSM)",
            "suggestedSources": ["modèle 3D local", "orthomosaïque fusionnée"],
            "status": "todo",
        })
    entries.sort(key=lambda e: e["priority"], reverse=True)
    out = {
        "version": 1,
        "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "description": "File d'annotation/détection d'objets à reconstruire : cellules prioritaires + revues des modèles 3D. Aucune donnée téléchargée ; prête pour un modèle de détection/segmentation local (SAM2/SegFormer/RT-DETR) et l'apprentissage actif.",
        "counts": {"total": len(entries), "acquisitionAnnotation": sum(1 for e in entries if e["kind"] == "acquisition+annotation"), "annotation": sum(1 for e in entries if e["kind"] == "annotation"), "review": sum(1 for e in entries if e["kind"] == "review")},
        "targets": TARGETS_BY_SIGNAL,
        "region": region["id"],
        "entries": entries,
    }
    (OUT / "queue.json").write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[annotations:plan] {len(entries)} tâches ({out['counts']}) -> cache/annotation-queue/queue.json en {time.time() - t0:.1f} s")


if __name__ == "__main__":
    main()
