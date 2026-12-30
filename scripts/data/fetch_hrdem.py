#!/usr/bin/env python3
"""Extrait LiDAR HRDEM 1 m (CanElevation) pour une zone locale et calcule les produits de relief.

Source : STAC CanElevation (https://datacube.services.geo.ca/stac/api), collection `hrdem-lidar`,
projet LiDAR Québec (ex. QC-600023_52_CMM_2024-1m), DTM + DSM 1 m en COG (lecture fenêtrée via /vsicurl/).
Sortie locale data/hrdem/ (ignoré par Git) :
  - dtm.f16 / ndsm.f16 (float16 mètres, ligne 0 = sud, même convention que data/dem/height.f16),
  - normal.png (normales RG8 de la DTM HRDEM), hillshade.jpg, slope.png, ndsm.jpg (aperçus),
  - meta.json (bbox, résolution, dimensions, statistiques, provenance/licence).
Licence : Modèle numérique d'élévation de haute résolution (MNEHR/HRDEM) — Gouvernement du Canada (CanElevation),
attribution requise ; données ouvertes. Usage local uniquement.
"""
from __future__ import annotations

import json
import math
import os
import time
from pathlib import Path

import numpy as np
import rasterio
from PIL import Image
from rasterio.enums import Resampling
from rasterio.transform import from_bounds, rowcol
from rasterio.warp import reproject, transform_bounds, Resampling as WarpResampling

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "data" / "hrdem"
CACHE = ROOT / "cache" / "hrdem"
STAC = "https://datacube.services.geo.ca/stac/api"
COLLECTION = "hrdem-lidar"
# Emprise Montréal centre élargie (couvre l'ortho + quartiers voisins) en WGS84
BBOX = (-73.61, 45.475, -73.53, 45.515)
TARGET_CRS = "EPSG:4326"
TARGET_RES_DEG = 0.000012  # ~1.0 m en latitude; ~0.85 m en longitude à 45.5°
ITEM_ID = "QC-600023_52_CMM_2024-1m"
DSM_URL = "https://canelevation-dem.s3.ca-central-1.amazonaws.com/hrdem-lidar/QC-600023_52_CMM_2024-1m-dsm.tif"
DTM_URL = "https://canelevation-dem.s3.ca-central-1.amazonaws.com/hrdem-lidar/QC-600023_52_CMM_2024-1m-dtm.tif"


def main():
    t0 = time.time()
    OUT.mkdir(parents=True, exist_ok=True)
    CACHE.mkdir(parents=True, exist_ok=True)
    os.environ.setdefault("GDAL_DISABLE_READDIR_ON_OPEN", "EMPTY_DIR")
    os.environ.setdefault("CPL_VSIL_CURL_ALLOWED_EXTENSIONS", ".tif")
    os.environ.setdefault("GDAL_HTTP_TIMEOUT", "60")
    west, south, east, north = BBOX
    width = max(1, int(round((east - west) / TARGET_RES_DEG)))
    height = max(1, int(round((north - south) / TARGET_RES_DEG)))
    transform = from_bounds(west, south, east, north, width, height)
    print(f"[hrdem] cible {width}×{height} px, ~{TARGET_RES_DEG*111320:.1f} m, bbox {BBOX}", flush=True)

    def read_cog(url: str):
        with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif", GDAL_HTTP_TIMEOUT="120"):
            with rasterio.open(url) as src:
                print(f"[hrdem] source {src.width}×{src.height} {src.crs} res {src.res} {src.dtypes}", flush=True)
                dst = np.full((height, width), np.nan, dtype=np.float32)
                reproject(
                    source=rasterio.band(src, 1),
                    destination=dst,
                    src_transform=src.transform, src_crs=src.crs, src_nodata=src.nodata,
                    dst_transform=transform, dst_crs=TARGET_CRS, dst_nodata=np.nan,
                    resampling=Resampling.bilinear, num_threads=8,
                )
        return dst

    print('[hrdem] lecture DTM…', flush=True)
    dtm = read_cog(DTM_URL)
    print('[hrdem] lecture DSM…', flush=True)
    dsm = read_cog(DSM_URL)
    valid = np.isfinite(dtm) & np.isfinite(dsm)
    if not valid.any():
        raise SystemExit('Aucune donnée HRDEM valide sur l’emprise (vérifier le projet LiDAR).')
    # combler les trous éventuels par interpolation simple (plus proche voisin via ndimage)
    from scipy import ndimage
    if not valid.all():
        idx = ndimage.distance_transform_edt(~valid, return_distances=False, return_indices=True)
        dtm = dtm[tuple(idx)]; dsm = dsm[tuple(idx)]
    ndsm = np.clip(dsm - dtm, 0.0, 250.0)
    # pentes / aspect / hillshade (coordonnées mètres approchées)
    dx = TARGET_RES_DEG * 111320.0 * math.cos(math.radians((south + north) / 2))
    dy = TARGET_RES_DEG * 110570.0
    gy, gx = np.gradient(dtm.astype(np.float32), dy, dx)
    slope = np.degrees(np.arctan(np.hypot(gx, gy))).astype(np.float32)
    aspect = (np.degrees(np.arctan2(-gx, gy)) % 360).astype(np.float32)
    az = math.radians(315.0); alt = math.radians(45.0)
    # hillshade classique (convolution de Horn simplifiée via gradient)
    slope_r = np.radians(slope); aspect_r = np.radians(aspect)
    hs = np.sin(alt) * np.cos(slope_r) + np.cos(alt) * np.sin(slope_r) * np.cos(az - aspect_r)
    hs = np.clip(hs, 0, 1)
    # normales RG8
    nz = 1.0 / np.sqrt(gx * gx + gy * gy + 1.0)
    nx = -gx * nz; ny = -gy * nz
    normal = np.zeros((height, width, 3), dtype=np.uint8)
    normal[..., 0] = np.clip((nx * 0.5 + 0.5) * 255, 0, 255).astype(np.uint8)
    normal[..., 1] = np.clip((ny * 0.5 + 0.5) * 255, 0, 255).astype(np.uint8)
    normal[..., 2] = np.clip((nz * 0.5 + 0.5) * 255, 0, 255).astype(np.uint8)
    # ligne 0 = sud pour le moteur WebGL : retourner verticalement
    def flip_south(a): return np.flipud(a)
    dtm_s = flip_south(dtm.astype(np.float16)); ndsm_s = flip_south(ndsm.astype(np.float16)); normal_s = flip_south(normal)
    height_s = flip_south(np.clip((dtm - dtm.min()) / (np.ptp(dtm) + 1e-6) * 65535, 0, 65535).astype(np.uint16))
    slope_s = flip_south(slope); hs_s = flip_south(hs); aspect_s = flip_south(aspect)
    dtm_s.tofile(OUT / "dtm.f16")
    ndsm_s.tofile(OUT / "ndsm.f16")
    Image.fromarray(normal_s, 'RGB').save(OUT / "normal.png")
    Image.fromarray(np.clip(hs_s * 255, 0, 255).astype(np.uint8)).save(OUT / "hillshade.jpg", quality=88)
    Image.fromarray(np.clip(slope_s / 45.0 * 255, 0, 255).astype(np.uint8)).save(OUT / "slope.png")
    # nDSM colorisé (0–20 m)
    ncol = np.clip(ndsm_s.astype(np.float32) / 20.0, 0, 1)
    rgb = np.stack([np.clip(ncol * 1.5, 0, 1), np.clip(ncol * 1.1, 0, 1), np.clip(0.25 + 0.2 * ncol, 0, 1)], axis=-1)
    Image.fromarray((rgb * 255).astype(np.uint8)).save(OUT / "ndsm.jpg", quality=88)
    meta = {
        "version": 1,
        "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "source": "LiDAR HRDEM 1 m — CanElevation (Ressources naturelles Canada), projet Québec",
        "collection": COLLECTION, "itemId": ITEM_ID,
        "urls": {"dsm": DSM_URL, "dtm": DTM_URL},
        "license": "Modèle numérique d'élévation de haute résolution (MNEHR/HRDEM), Gouvernement du Canada — données ouvertes, attribution requise",
        "attribution": "© Sa Majesté le Roi du chef du Canada, représenté par le ministre des Ressources naturelles (HRDEM/CanElevation, LiDAR Québec)",
        "bboxWgs84": {"west": west, "south": south, "east": east, "north": north},
        "width": width, "height": height,
        "resolutionDeg": TARGET_RES_DEG,
        "resolutionM": {"x": round(dx, 2), "y": round(dy, 2)},
        "rowOrder": "ligne 0 = sud (fichiers .f16 et normal.png retournés pour le moteur WebGL)",
        "files": {"dtm": "dtm.f16", "ndsm": "ndsm.f16", "normal": "normal.png", "hillshade": "hillshade.jpg", "slope": "slope.png", "ndsmPreview": "ndsm.jpg"},
        "dtmMinM": round(float(dtm.min()), 2), "dtmMaxM": round(float(dtm.max()), 2),
        "ndsmMeanM": round(float(ndsm.mean()), 2), "ndsmP95M": round(float(np.percentile(ndsm, 95)), 2), "ndsmMaxM": round(float(ndsm.max()), 2),
        "validFraction": round(float(valid.mean()), 4),
        "durationSeconds": round(time.time() - t0, 1),
        "note": "Extrait local 1 m pour Montréal centre ; nDSM = DSM − DTM (bâti + canopée + objets surélevés).",
    }
    (OUT / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[hrdem] terminé en {meta['durationSeconds']} s : DTM {meta['dtmMinM']}–{meta['dtmMaxM']} m, nDSM moyen {meta['ndsmMeanM']} m, p95 {meta['ndsmP95M']} m -> data/hrdem/", flush=True)


if __name__ == "__main__":
    main()
