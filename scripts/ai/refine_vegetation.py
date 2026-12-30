#!/usr/bin/env python3
"""Raffine le modèle de végétation 3D avec l'IA locale (SegFormer + Depth Anything V2).

- Filtre les arbres candidats dont la couronne ne tombe pas dans le masque « trees » de SegFormer (faux positifs
  sur toits/voirie) et recalcule une confiance fusionnée avec la fraction IA.
- Ajoute des indices de profondeur relative (Depth Anything V2) par arbre (canopée/relief, pas une mesure métrique).
- Met à jour data/3d-model/vegetation.json (provenance IA ajoutée) ; sauvegarde locale de l'ancien modèle dans
  cache/ai/detections/vegetation-heuristic.json. Sortie locale ignorée par Git.
"""
from __future__ import annotations

import json
import math
import time
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
VEG = ROOT / "data" / "3d-model" / "vegetation.json"
ORTHO_META = ROOT / "data" / "ortho" / "montreal-centre.json"
DET = ROOT / "cache" / "ai" / "detections" / "detections.json"
MASK = ROOT / "cache" / "ai" / "detections" / "segformer-mask.png"
DEPTH = ROOT / "cache" / "ai" / "detections" / "depth.png"


def main():
    t0 = time.time()
    if not (VEG.exists() and DET.exists() and MASK.exists()):
        raise SystemExit("Lancer d'abord npm run ai:detect (et npm run data:3d pour la végétation).")
    veg = json.loads(VEG.read_text(encoding="utf-8"))
    meta = json.loads(ORTHO_META.read_text(encoding="utf-8"))
    det = json.loads(DET.read_text(encoding="utf-8"))
    bb = meta["bboxWgs84"]
    mask = np.asarray(Image.open(MASK).convert("L"))
    depth = np.asarray(Image.open(DEPTH).convert("I;16"), dtype=np.float32) / 65535.0 if DEPTH.exists() else None
    H, W = mask.shape
    tree_id = int((det.get("segmentation", {}).get("groupMask") or {}).get("trees", 0))
    # sauvegarde locale de l'ancien modèle
    backup = DET.parent / "vegetation-heuristic.json"
    if not backup.exists():
        backup.write_text(json.dumps(veg, ensure_ascii=False), encoding="utf-8")
    kept = []
    removed = 0
    for tree in veg.get("trees", []):
        lon, lat = float(tree["lon"]), float(tree["lat"])
        px = int(np.clip((lon - bb["west"]) / (bb["east"] - bb["west"]) * W, 0, W - 1))
        py = int(np.clip((bb["north"] - lat) / (bb["north"] - bb["south"]) * H, 0, H - 1))
        rad = max(2, int(round((float(tree.get("radiusM", 4.0)) / 950.0) / (bb["east"] - bb["west"]) * W)))
        x0, x1 = max(0, px - rad), min(W, px + rad + 1)
        y0, y1 = max(0, py - rad), min(H, py + rad + 1)
        patch = mask[y0:y1, x0:x1]
        tree_frac = float((patch == tree_id).mean()) if tree_id and patch.size else 0.0
        # conservation : au moins 15 % de couronne IA, ou arbre déjà très confiant et à faible fraction (petite couronne)
        if tree_frac < 0.15 and not (float(tree.get("conf", 0.5)) > 0.72 and tree_frac > 0.04):
            removed += 1
            continue
        dval = float(depth[py, px]) if depth is not None and py < depth.shape[0] and px < depth.shape[1] else 0.5
        tree["aiTreeFraction"] = round(tree_frac, 3)
        tree["aiDepth"] = round(dval, 4)
        base_conf = float(tree.get("conf", 0.5))
        tree["confHeuristic"] = round(base_conf, 3)
        tree["conf"] = round(min(1.0, 0.45 * base_conf + 0.55 * min(1.0, tree_frac * 1.4)), 3)
        kept.append(tree)
    veg["trees"] = kept
    veg["statistics"]["trees"] = len(kept)
    veg["statistics"]["species"] = {"broadleaf": sum(1 for t in kept if t.get("species") == "broadleaf"), "conifer": sum(1 for t in kept if t.get("species") == "conifer")}
    if kept:
        hs = [float(t.get("heightM", 0)) for t in kept]
        veg["statistics"]["heightM"] = {"min": round(min(hs), 1), "max": round(max(hs), 1), "mean": round(sum(hs) / len(hs), 1)}
    veg["aiRefinement"] = {
        "appliedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "models": det.get("models", {}),
        "kept": len(kept), "removed": removed,
        "method": "filtrage des candidats par fraction de masque SegFormer « trees » (≥ 0,15 ou confiance > 0,72 avec ≥ 0,04) ; confiance fusionnée 45 % heuristique + 55 % masque IA ; indice de profondeur relative Depth Anything V2 ajouté par arbre.",
        "note": "Reconstruction assistée par IA pré-entraînée, non validée terrain ; données locales non publiées.",
    }
    VEG.write_text(json.dumps(veg, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"[ai-refine] végétation : {len(kept)} arbres conservés, {removed} écartés (masque IA) en {time.time() - t0:.1f} s")


if __name__ == "__main__":
    main()
