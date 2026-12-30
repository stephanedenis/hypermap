#!/usr/bin/env python3
"""Construit les mosaïques d'imagerie satellite des différentes sources (Esri, EOX Sentinel-2 cloudless, NASA GIBS, USGS).

Chaque source produit data/raster/imagery-<id>.jpg (8272×4096 au maximum, ligne 0 = sud) et imaging.json
décrit les sources disponibles pour le manifeste et l'application.
"""
from __future__ import annotations

import concurrent.futures as cf
import json
import math
import os
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image
import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import CACHE, DATA, Progress, ensure_dir, load_region, mercator_pixel, tile_range
from fuse_imagery import build_fusion_base

UA = {"User-Agent": "hypermap-data-builder/0.1 (relief map)"}


def fetch_tile(url: str, dest: Path) -> str:
    if dest.exists() and dest.stat().st_size > 80:
        return "cached"
    last = None
    for attempt in range(5):
        try:
            r = requests.get(url, headers=UA, timeout=40)
            if r.status_code == 200 and len(r.content) > 80:
                tmp = dest.with_suffix(dest.suffix + ".tmp")
                tmp.write_bytes(r.content)
                tmp.replace(dest)
                return "downloaded"
            if r.status_code == 404:
                return "missing"
            last = f"HTTP {r.status_code}"
        except Exception as exc:  # noqa: BLE001
            last = str(exc)
        time.sleep(0.4 * (attempt + 1))
    raise RuntimeError(f"Tuile {url} impossible: {last}")


def tile_url(template: str, z: int, x: int, y: int) -> str:
    return template.replace("{z}", str(z)).replace("{x}", str(x)).replace("{y}", str(y))


def is_blank(arr: np.ndarray) -> bool:
    """Tuile vide (placeholder USGS blanc ou quasi uniforme)."""
    return bool(arr.max() - arr.min() < 4 or (arr.mean() > 248 and arr.std() < 3))


def build_source(region: dict, src: dict, fallback_src: dict | None) -> dict:
    cfg = region["imagery"]
    W, H, z = int(cfg["width"]), int(cfg["height"]), int(src["zoom"])
    b = region["bbox"]
    x0, x1, y0, y1 = tile_range(region, z)
    nx, ny = x1 - x0 + 1, y1 - y0 + 1
    tile_dir = CACHE / src["cache"] / f"z{z}"
    ensure_dir(tile_dir)
    jobs = [(xx, yy) for yy in range(y0, y1 + 1) for xx in range(x0, x1 + 1)]
    fb_dir = None
    if fallback_src:
        fb_dir = CACHE / fallback_src["cache"] / f"z{z}"
        ensure_dir(fb_dir)
    print(f"\n[imagerie:{src['id']}] {W}x{H} depuis {len(jobs)} tuiles z={z} ({src['name']})", flush=True)
    counts = {"downloaded": 0, "cached": 0, "missing": 0}
    progress = Progress(f"imagerie:{src['id']}", len(jobs), every=5.0)

    def work(job):
        xx, yy = job
        status = fetch_tile(tile_url(src["url"], z, xx, yy), tile_dir / f"{xx}_{yy}.jpg")
        counts[status] = counts.get(status, 0) + 1
        if fallback_src and status != "missing":
            fb_file = fb_dir / f"{xx}_{yy}.jpg"
            if not fb_file.exists():
                fetch_tile(tile_url(fallback_src["url"], z, xx, yy), fb_file)
        progress.tick()

    with cf.ThreadPoolExecutor(max_workers=28) as pool:
        for _ in pool.map(work, jobs):
            pass

    mosaic = np.zeros((ny * 256, nx * 256, 3), dtype=np.uint8)
    used_fallback = 0
    for iy, yy in enumerate(range(y0, y1 + 1)):
        for ix, xx in enumerate(range(x0, x1 + 1)):
            file = tile_dir / f"{xx}_{yy}.jpg"
            arr = None
            if file.exists():
                try:
                    arr = np.asarray(Image.open(file).convert("RGB"))
                    if arr.shape[:2] != (256, 256):
                        arr = None
                except Exception:  # noqa: BLE001
                    arr = None
            if arr is None or (fallback_src and is_blank(arr)):
                if fallback_src:
                    fb = fb_dir / f"{xx}_{yy}.jpg"
                    if fb.exists():
                        try:
                            arr = np.asarray(Image.open(fb).convert("RGB"))
                            used_fallback += 1
                        except Exception:  # noqa: BLE001
                            arr = None
                if arr is None or arr.shape[:2] != (256, 256):
                    arr = np.zeros((256, 256, 3), dtype=np.uint8)
            mosaic[iy * 256:(iy + 1) * 256, ix * 256:(ix + 1) * 256] = arr

    n = 2 ** z
    gx0 = (b["west"] + 180.0) / 360.0 * n * 256.0 - x0 * 256.0
    gx1 = (b["east"] + 180.0) / 360.0 * n * 256.0 - x0 * 256.0
    gy0 = mercator_pixel(b["north"], z) - y0 * 256.0
    gy1 = mercator_pixel(b["south"], z) - y0 * 256.0
    crop = Image.fromarray(mosaic).crop((gx0, gy0, gx1, gy1))
    del mosaic
    img = crop.resize((W, H), Image.Resampling.LANCZOS).transpose(Image.Transpose.FLIP_TOP_BOTTOM)
    out_file = DATA / "raster" / f"imagery-{src['id']}.jpg"
    ensure_dir(out_file.parent)
    img.save(out_file, "JPEG", quality=int(cfg.get("quality", 88)), optimize=True, progressive=False, subsampling=1)
    print(f"[imagerie:{src['id']}] {counts}, repli utilisé {used_fallback} tuiles -> {out_file.name} ({out_file.stat().st_size / 1048576:.1f} Mo)", flush=True)
    result = {
        "id": src["id"], "name": src["name"], "file": out_file.name, "url": f"/data/raster/{out_file.name}",
        "attribution": src["attribution"], "note": src.get("note", ""), "zoom": z, "width": W, "height": H, "bytes": out_file.stat().st_size,
    }
    if src.get("fallback"):
        result["fallback"] = src["fallback"]
    return result


def main() -> None:
    region = load_region()
    cfg = region["imagery"]
    all_sources = cfg.get("sources") or []
    if not all_sources:
        print("Aucune source d'imagerie configurée")
        return
    ensure_dir(DATA / "raster")
    # Source dérivée « fusion » : construite à partir des mosaïques/cache locaux, jamais téléchargée.
    derived_sources = [s for s in all_sources if s.get("derived")]
    sources = [s for s in all_sources if not s.get("derived")]
    # Filtre optionnel : noms de sources passés en argument
    only = set(sys.argv[1:])
    by_id = {s["id"]: s for s in sources}
    optin = [s["id"] for s in sources if s.get("optIn")]
    run_derived = [s for s in derived_sources if (not only) or (s["id"] in only)]
    if not only and optin:
        print(f"Sources opt-in ignorées par défaut : {', '.join(optin)} (activer explicitement avec : npm run data:imagery -- {' '.join(optin)})", flush=True)
    order = [
        s for s in sources
        if (not only or s["id"] in only or (s.get("fallback") in only and s.get("fallback") in by_id))
        and (not s.get("optIn") or s["id"] in only)
    ]
    # Les sources de repli doivent être construites d'abord (cache Esri).
    for src in order:
        if src.get("fallback") in by_id:
            fb = by_id[src["fallback"]]
            fb_dir = CACHE / fb["cache"] / f"z{fb['zoom']}"
            if not fb_dir.exists() or not any(fb_dir.glob("*.jpg")):
                build_source(region, fb, None)
    results = {}
    for src in order:
        fb = by_id.get(src.get("fallback")) if src.get("fallback") else None
        results[src["id"]] = build_source(region, src, fb)
    for ds in run_derived:
        if ds["id"] == "fusion":
            results["fusion"] = build_fusion_base(region)
        elif ds.get("aliasOf") == "fusion":
            fusion_img = DATA / "raster" / "imagery-fusion.jpg"
            fusion_meta = DATA / "raster" / "imagery-fusion.json"
            if not fusion_img.exists():
                results["fusion"] = build_fusion_base(region)
            if not fusion_meta.exists():
                print(f"[{ds['id']}] métadonnées fusion absentes : ignorée", flush=True)
                continue
            fm = json.loads(fusion_meta.read_text(encoding="utf-8"))
            results[ds["id"]] = {
                "id": ds["id"], "name": ds.get("name", ds["id"]),
                "file": fusion_img.name, "url": f"/data/raster/{fusion_img.name}",
                "attribution": ds.get("attribution", fm.get("attribution", "")),
                "note": ds.get("note", fm.get("note", "")),
                "zoom": ds.get("zoom", 10), "width": cfg["width"], "height": cfg["height"],
                "bytes": fusion_img.stat().st_size, "derived": True, "aliasOf": "fusion",
            }
    meta_file = DATA / "raster" / "imagery.json"
    # Fusionne avec les sources déjà construites si on n'en reconstruit qu'une partie.
    old = {}
    if only and meta_file.exists():
        try:
            old = {s["id"]: s for s in json.loads(meta_file.read_text(encoding="utf-8")).get("sources", [])}
        except Exception:  # noqa: BLE001
            old = {}
    old.update(results)
    ordered = [old[s["id"]] for s in all_sources if s["id"] in old]
    out = {"width": cfg["width"], "height": cfg["height"], "defaultSource": cfg.get("defaultSource", sources[0]["id"]), "sources": ordered}
    meta_file.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\nImageries prêtes : {', '.join(s['id'] for s in ordered)} ({sum(s['bytes'] for s in ordered) / 1048576:.1f} Mo)")


if __name__ == "__main__":
    main()
