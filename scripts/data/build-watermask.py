#!/usr/bin/env python3
"""Rasterise le masque d'eau (polygones OpenMapTiles z11) pour le shader du terrain.

Sortie : data/raster/water-mask.png (niveau de gris, ligne 0 = sud, 8192x4096).
Le shader du terrain remplace la couleur du terrain par la couleur de l'eau là où le masque vaut 1 :
les plans d'eau restent ainsi parfaitement plats et suivent le MNT sans artefacts de tuiles.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import CACHE, DATA, ensure_dir, load_region


def main() -> None:
    region = load_region()
    cache_file = CACHE / "vector" / "water-polygons.json"
    if not cache_file.exists():
        print("water-polygons.json absent : lancez d'abord l'étape vectors")
        return
    data = json.loads(cache_file.read_text(encoding="utf-8"))
    W = int(region["waterMask"]["width"]); H = int(region["waterMask"]["height"])
    mask = Image.new("L", (W, H), 0)
    draw = ImageDraw.Draw(mask)
    holes_count = 0
    # Tous les extérieurs d'abord, puis les trous (îles) : un seul masque suffit.
    for rings in data["polygons"]:
        outer = [(u * W, (1.0 - v) * H) for u, v in rings[0]]
        if len(outer) >= 3:
            draw.polygon(outer, fill=255)
        if len(rings) > 1:
            holes_count += 1
    for rings in data["polygons"]:
        for hole in rings[1:]:
            hp = [(u * W, (1.0 - v) * H) for u, v in hole]
            if len(hp) >= 3:
                draw.polygon(hp, fill=0)
    out = DATA / "raster" / "water-mask.png"
    ensure_dir(out.parent)
    # WebGL : la première ligne téléchargée correspond à v=0 (sud).
    mask = mask.transpose(Image.Transpose.FLIP_TOP_BOTTOM)
    mask.save(out, optimize=True)
    arr = np.asarray(mask)
    print(f"Masque d'eau: {out} ({W}x{H}, {data['zoom']}, {len(data['polygons'])} polygones dont {holes_count} à trous, {100.0 * (arr > 127).mean():.1f} % d'eau, {out.stat().st_size / 1024:.0f} Ko)")


if __name__ == "__main__":
    main()
