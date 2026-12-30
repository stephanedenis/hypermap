#!/usr/bin/env python3
"""Extrait un quadrant (128×128) d'une tuile parente 256×256 et l'agrandit en 256×256.
Utilisé par la source HyperMap Master pour le repli z20 depuis les tuiles Esri z19 (cache local).
Usage : upscale_tile_quadrant.py parent.jpg sortie.jpg qx qy  (qx,qy ∈ {0,1})."""
import sys
from PIL import Image

def main():
    parent, out, qx, qy = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
    im = Image.open(parent).convert("RGB")
    w, h = im.size
    cw, ch = w // 2, h // 2
    crop = im.crop((qx * cw, qy * ch, (qx + 1) * cw, (qy + 1) * ch))
    crop.resize((256, 256), Image.Resampling.LANCZOS).save(out, "JPEG", quality=90, optimize=True, progressive=False, subsampling=1)

if __name__ == "__main__":
    main()
