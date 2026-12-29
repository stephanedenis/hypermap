#!/usr/bin/env python3
"""Construit le MNT du sud du Québec depuis les tuiles Terrarium (AWS Open Data).

Sorties :
  data/dem/height.f16   hauteurs float16 (m), lignes du sud au nord, largeur W
  data/dem/normal.bin   normales RG8 (nx, ny), même ordre
  data/dem/meta.json    métadonnées et statistiques
"""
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
from common import CACHE, DATA, Progress, ensure_dir, load_region, mercator_pixel, projection, tile_range

UA = {"User-Agent": "hypermap-data-builder/0.1 (relief map; contact: +https://github.com/stephanedenis/hypermap)"}
URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"


def fetch_tile(z: int, x: int, y: int, dest: Path) -> bool:
    if dest.exists() and dest.stat().st_size > 100:
        return False
    url = URL.format(z=z, x=x, y=y)
    last = None
    for attempt in range(4):
        try:
            r = requests.get(url, headers=UA, timeout=30)
            if r.status_code == 200 and len(r.content) > 100:
                tmp = dest.with_suffix(".tmp")
                tmp.write_bytes(r.content)
                tmp.replace(dest)
                return True
            last = f"HTTP {r.status_code}"
        except Exception as exc:  # noqa: BLE001
            last = str(exc)
        time.sleep(0.5 * (attempt + 1))
    raise RuntimeError(f"Tuile Terrarium {z}/{x}/{y} impossible: {last}")


def decode_terrarium(path: Path) -> np.ndarray:
    rgb = np.asarray(Image.open(path).convert("RGB"), dtype=np.float32)
    return np.rint(rgb[..., 0] * 256.0 + rgb[..., 1] + rgb[..., 2] / 256.0 - 32768.0).astype(np.int16)


def main() -> None:
    region = load_region()
    west, south, east, north, k_lon, k_lat = projection(region)
    hcfg = region["heightmap"]
    W, H, z = int(hcfg["width"]), int(hcfg["height"]), int(hcfg["zoom"])
    out_dir = DATA / "dem"
    tile_dir = CACHE / "terrarium" / f"z{z}"
    ensure_dir(out_dir)
    ensure_dir(tile_dir)

    x0, x1, y0, y1 = tile_range(region, z)
    nx, ny = x1 - x0 + 1, y1 - y0 + 1
    total = nx * ny
    print(f"MNT: {W}x{H} depuis {total} tuiles Terrarium z={z} (x {x0}..{x1}, y {y0}..{y1})", flush=True)

    progress = Progress("terrarium", total)
    jobs = [(xx, yy) for yy in range(y0, y1 + 1) for xx in range(x0, x1 + 1)]
    with cf.ThreadPoolExecutor(max_workers=40) as pool:
        futs = {pool.submit(fetch_tile, z, xx, yy, tile_dir / f"{xx}_{yy}.png"): (xx, yy) for xx, yy in jobs}
        for fut in cf.as_completed(futs):
            fut.result()
            progress.tick()

    # Mosaïque int16 (la valeur Terrarium tient dans int16 après retrait de 32768).
    mosaic_w, mosaic_h = nx * 256, ny * 256
    mosaic = np.empty((mosaic_h, mosaic_w), dtype=np.int16)
    for iy, yy in enumerate(range(y0, y1 + 1)):
        for ix, xx in enumerate(range(x0, x1 + 1)):
            mosaic[iy * 256:(iy + 1) * 256, ix * 256:(ix + 1) * 256] = decode_terrarium(tile_dir / f"{xx}_{yy}.png")

    # Rééchantillonnage bilinéaire vers la grille W x H, lignes du sud (v=0) au nord.
    n = 2 ** z
    out = np.empty((H, W), dtype=np.float32)
    us = (np.arange(W, dtype=np.float64) + 0.5) / W
    lons = west + us * (east - west)
    gx = (lons + 180.0) / 360.0 * n * 256.0 - x0 * 256.0 - 0.5
    gx = np.clip(gx, 0, mosaic_w - 1.001)
    x_i = np.floor(gx).astype(np.int32)
    fx = (gx - x_i).astype(np.float32)
    for j0 in range(0, H, 256):
        j1 = min(H, j0 + 256)
        vs = (np.arange(j0, j1, dtype=np.float64) + 0.5) / H
        lats = south + vs * (north - south)
        gy = np.array([mercator_pixel(float(la), z) for la in lats]) - y0 * 256.0 - 0.5
        gy = np.clip(gy, 0, mosaic_h - 1.001)
        y_i = np.floor(gy).astype(np.int32)
        fy = (gy - y_i).astype(np.float32)[:, None]
        a = mosaic[y_i[:, None], x_i[None, :]].astype(np.float32)
        b = mosaic[y_i[:, None], x_i[None, :] + 1].astype(np.float32)
        c = mosaic[y_i[:, None] + 1, x_i[None, :]].astype(np.float32)
        d = mosaic[y_i[:, None] + 1, x_i[None, :] + 1].astype(np.float32)
        top = a + (b - a) * fx[None, :]
        bot = c + (d - c) * fx[None, :]
        out[j0:j1] = top + (bot - top) * fy

    del mosaic
    h = np.clip(out, float(hcfg["minMeters"]), float(hcfg["maxMeters"])).astype(np.float32)
    del out
    # Océan et fleuve : Terrarium peut descendre sous 0 ; on garde la valeur pour l'esthétique.
    h.astype(np.float16).tofile(out_dir / "height.f16")

    # Normales (nx, ny) encodées en RG8 dérivées du MNT réel en mètres.
    width_km = (east - west) * k_lon
    height_km = (north - south) * k_lat
    dx = width_km * 1000.0 / W
    dy = height_km * 1000.0 / H
    dhdx = np.empty_like(h)
    dhdy = np.empty_like(h)
    dhdx[:, 1:-1] = (h[:, 2:] - h[:, :-2]) / (2.0 * dx)
    dhdx[:, 0] = (h[:, 1] - h[:, 0]) / dx
    dhdx[:, -1] = (h[:, -1] - h[:, -2]) / dx
    dhdy[1:-1, :] = (h[2:, :] - h[:-2, :]) / (2.0 * dy)
    dhdy[0, :] = (h[1, :] - h[0, :]) / dy
    dhdy[-1, :] = (h[-1, :] - h[-2, :]) / dy
    inv = 1.0 / np.sqrt(dhdx * dhdx + dhdy * dhdy + 1.0)
    nx_f = (-dhdx * inv).astype(np.float32)
    ny_f = (-dhdy * inv).astype(np.float32)
    normal = np.empty((H, W, 2), dtype=np.uint8)
    normal[..., 0] = np.clip(np.rint((nx_f * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
    normal[..., 1] = np.clip(np.rint((ny_f * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
    normal.tofile(out_dir / "normal.bin")

    # Statistiques et points de contrôle.
    meta = {
        "width": W, "height": H, "bbox": region["bbox"], "anchor": region["anchor"],
        "widthKm": width_km, "heightKm": height_km, "kLon": k_lon, "kLat": k_lat,
        "minMeters": float(h.min()), "maxMeters": float(h.max()),
        "meanMeters": float(h.mean()), "stdMeters": float(h.std()),
        "source": "Terrain Tiles (Terrarium), AWS Open Data / Mapzen",
        "sourceZoom": z,
        "heightFile": "height.f16", "normalFile": "normal.bin",
        "normalBytes": W * H * 2,
    }
    with open(out_dir / "meta.json", "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)

    def sample(lon: float, lat: float) -> float:
        i = min(W - 1, max(0, int((lon - west) / (east - west) * W)))
        j = min(H - 1, max(0, int((lat - south) / (north - south) * H)))
        return float(h[j, i])

    checks = {
        "Mont Jacques-Cartier": (-66.0, 48.99), "Mont Royal": (-73.587, 45.509),
        "Mont Tremblant": (-74.560, 46.249), "Québec (ville)": (-71.21, 46.81),
        "Montréal (centre)": (-73.57, 45.50), "Mont Washington": (-71.30, 44.27),
    }
    print("Contrôles altimétriques (m) :", {k: round(sample(*v), 1) for k, v in checks.items()}, flush=True)
    print(f"MNT prêt : min={meta['minMeters']:.0f} m, max={meta['maxMeters']:.0f} m, moyenne={meta['meanMeters']:.0f} m", flush=True)


if __name__ == "__main__":
    main()
