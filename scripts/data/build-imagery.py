#!/usr/bin/env python3
"""Mosaïque d'imagerie satellite Esri World Imagery pour le fond de carte."""
from __future__ import annotations

import concurrent.futures as cf
import json
import math
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image
import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import CACHE, DATA, Progress, ensure_dir, load_region, mercator_pixel, tile_range

UA = {"User-Agent": "hypermap-data-builder/0.1 (relief map)"}
URL = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
ATTRIBUTION = "Esri, Maxar, Earthstar Geographics, and the GIS User Community"


def fetch_tile(z: int, x: int, y: int, dest: Path) -> bool:
    if dest.exists() and dest.stat().st_size > 200:
        return False
    url = URL.format(z=z, x=x, y=y)
    last = None
    for attempt in range(5):
        try:
            r = requests.get(url, headers=UA, timeout=30)
            if r.status_code == 200 and len(r.content) > 200:
                tmp = dest.with_suffix(".tmp")
                tmp.write_bytes(r.content)
                tmp.replace(dest)
                return True
            last = f"HTTP {r.status_code}"
        except Exception as exc:  # noqa: BLE001
            last = str(exc)
        time.sleep(0.4 * (attempt + 1))
    raise RuntimeError(f"Tuile imagerie {z}/{x}/{y} impossible: {last}")


def main() -> None:
    region = load_region()
    cfg = region["imagery"]
    if not cfg.get("enabled", True):
        print("Imagerie désactivée dans config/region.json")
        return
    W, H, z = int(cfg["width"]), int(cfg["height"]), int(cfg["zoom"])
    b = region["bbox"]
    x0, x1, y0, y1 = tile_range(region, z)
    nx, ny = x1 - x0 + 1, y1 - y0 + 1
    tile_dir = CACHE / "esri_imagery" / f"z{z}"
    out_dir = DATA / "raster"
    ensure_dir(tile_dir)
    ensure_dir(out_dir)
    jobs = [(xx, yy) for yy in range(y0, y1 + 1) for xx in range(x0, x1 + 1)]
    print(f"Imagerie: {W}x{H} depuis {len(jobs)} tuiles Esri z={z}", flush=True)
    progress = Progress("imagerie", len(jobs))
    with cf.ThreadPoolExecutor(max_workers=28) as pool:
        futs = [pool.submit(fetch_tile, z, xx, yy, tile_dir / f"{xx}_{yy}.jpg") for xx, yy in jobs]
        for fut in cf.as_completed(futs):
            fut.result()
            progress.tick()

    mosaic = np.zeros((ny * 256, nx * 256, 3), dtype=np.uint8)
    for iy, yy in enumerate(range(y0, y1 + 1)):
        for ix, xx in enumerate(range(x0, x1 + 1)):
            img = Image.open(tile_dir / f"{xx}_{yy}.jpg").convert("RGB")
            mosaic[iy * 256:(iy + 1) * 256, ix * 256:(ix + 1) * 256] = np.asarray(img)

    # Recadrage exact sur la bbox (en pixels mondiaux z), puis rééchantillonnage.
    n = 2 ** z
    gx0 = (b["west"] + 180.0) / 360.0 * n * 256.0 - x0 * 256.0
    gx1 = (b["east"] + 180.0) / 360.0 * n * 256.0 - x0 * 256.0
    gy0 = mercator_pixel(b["north"], z) - y0 * 256.0
    gy1 = mercator_pixel(b["south"], z) - y0 * 256.0
    crop = Image.fromarray(mosaic).crop((gx0, gy0, gx1, gy1))
    del mosaic
    # Lignes du sud (v=0) au nord pour coller à la texture de hauteur.
    target_h = max(1, int(round(W * (gy1 - gy0) / (gx1 - gx0))))
    img = crop.resize((W, target_h), Image.Resampling.LANCZOS).transpose(Image.Transpose.FLIP_TOP_BOTTOM)
    if target_h != H:
        img = img.resize((W, H), Image.Resampling.LANCZOS)
    out_file = out_dir / "imagery.jpg"
    img.save(out_file, "JPEG", quality=int(cfg.get("quality", 88)), optimize=True, progressive=False, subsampling=1)
    meta = {"file": "imagery.jpg", "width": W, "height": H, "zoom": z, "attribution": ATTRIBUTION, "source": "Esri World Imagery", "bytes": out_file.stat().st_size}
    (out_dir / "imagery.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Imagerie prête: {out_file} ({meta['bytes'] / 1048576:.1f} Mo)", flush=True)


if __name__ == "__main__":
    main()
