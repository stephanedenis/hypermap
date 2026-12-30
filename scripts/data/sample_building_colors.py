#!/usr/bin/env python3
"""Échantillonne la couleur médiane de toiture/façade des bâtiments dans l'orthomosaïque fusionnée.
Usage : sample_building_colors.py raw.json ortho-prefix out.json"""
import json
import math
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image


def merc_y(lat: float) -> float:
    r = math.radians(lat)
    return math.log(math.tan(math.pi / 4.0 + r / 2.0))


def main():
    raw_path, ortho_prefix, out_path = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
    raw = json.loads(raw_path.read_text(encoding="utf-8"))
    meta = json.loads(ortho_prefix.with_suffix(".json").read_text(encoding="utf-8"))
    bb = meta["bboxWgs84"]
    im = Image.open(ortho_prefix.with_suffix(".jpg")).convert("RGB")
    rgb = np.asarray(im, dtype=np.uint8)
    H, W = rgb.shape[:2]
    xmin, xmax = math.radians(bb["west"]), math.radians(bb["east"])
    ymin, ymax = merc_y(bb["south"]), merc_y(bb["north"])

    def lon_to_px(lon):
        return (math.radians(lon) - xmin) / (xmax - xmin) * W

    def lat_to_py(lat):
        return (ymax - merc_y(lat)) / (ymax - ymin) * H

    out = []
    skipped = 0
    for b in raw.get("buildings", []):
        w, s, e, n = b["bbox"]
        x0 = max(0, int(math.floor(lon_to_px(w))))
        x1 = min(W - 1, int(math.ceil(lon_to_px(e))))
        y0 = max(0, int(math.floor(lat_to_py(n))))
        y1 = min(H - 1, int(math.ceil(lat_to_py(s))))
        if x1 < x0 or y1 < y0:
            skipped += 1
            continue
        step_x = max(1, (x1 - x0 + 1) // 7)
        step_y = max(1, (y1 - y0 + 1) // 7)
        patch = rgb[y0:y1 + 1:step_y, x0:x1 + 1:step_x].reshape(-1, 3)
        if not len(patch):
            skipped += 1
            continue
        # Médiane robuste (évite les pixels de bord/ombre isolés) + légère atténuation des extrêmes.
        med = np.median(patch, axis=0)
        # Si l'emprise est majoritairement très sombre (ombre), remonter un peu la luminance.
        if med.mean() < 35:
            med = med + 40
        roof = [round(float(max(0.08, min(0.92, v / 255.0))), 3) for v in med]
        lum = roof[0] * 0.3 + roof[1] * 0.59 + roof[2] * 0.11
        wall = [round(float(max(0.08, min(0.9, lum * 0.45 + v * 0.55 * 0.85))), 3) for v in roof]
        out.append({"lon": b["lon"], "lat": b["lat"], "h": b.get("h"), "roof": roof, "wall": wall})
    sources = [f"ortho-montreal-centre-{'+'.join(s.get('id', '?') for s in meta.get('sources', []))}"]
    out_path.write_text(json.dumps({
        "version": 1, "kind": "hypermap-3d-buildings", "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "bboxWgs84": bb, "sources": ["detail-z14-osm-openmaptiles"] + sources,
        "method": "Empreintes/hauteurs OpenMapTiles/OSM z14 + couleurs de toiture/façade échantillonnées dans l’orthomosaïque fusionnée locale (médiane par emprise) ; aucune génération IA.",
        "count": len(out), "skipped": skipped, "buildings": out,
    }, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"[3d-buildings] {len(out)} bâtiments colorés ({skipped} ignorés) -> {out_path.name} ({out_path.stat().st_size / 1024:.0f} Ko)")


if __name__ == "__main__":
    main()
