#!/usr/bin/env python3
"""Composition d'une tuile parente (256×256) à partir de ses 4 enfants (256×256) du quadtree.

Utilisé par server/fusion-tiles.mjs pour reconstruire dynamiquement les niveaux grossiers du dépôt privé de
tuiles fines (aucun parent n'est stocké). Chaque enfant est réduit à 128×128 (Lanczos) puis assemblé.
Usage : quadtree_tile.py <sortie.jpg> <enfant_NO> <enfant_NE> <enfant_SO> <enfant_SE>
"""
from __future__ import annotations

import sys
from pathlib import Path

from PIL import Image


def main() -> int:
    if len(sys.argv) != 6:
        print("usage: quadtree_tile.py <out.jpg> <TL> <TR> <BL> <BR>", file=sys.stderr)
        return 2
    out = Path(sys.argv[1])
    out.parent.mkdir(parents=True, exist_ok=True)
    canvas = Image.new("RGB", (256, 256), (18, 24, 28))
    positions = [(0, 0), (128, 0), (0, 128), (128, 128)]
    for src, (px, py) in zip(sys.argv[2:], positions):
        im = Image.open(src).convert("RGB")
        if im.size != (256, 256):
            im = im.resize((256, 256), Image.Resampling.LANCZOS)
        canvas.paste(im.resize((128, 128), Image.Resampling.LANCZOS), (px, py))
    tmp = out.with_suffix(".tmp")
    canvas.save(tmp, "JPEG", quality=90, optimize=True, subsampling=1)
    tmp.replace(out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
