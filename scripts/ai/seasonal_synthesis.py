#!/usr/bin/env python3
"""Synthèse saisonnière IA locale par diffusion (SD-Turbo img2img) à partir de l'orthomosaïque Esri locale.

Génère des variantes simulées automne / hiver / printemps de la zone Montréal centre :
  - img2img SD-Turbo fp16 par tuiles 512×512 avec chevauchement 64 px et fondu (GPU 1) ;
  - orthomosaïque saisonnière locale cache/ai/seasonal/<saison>/ortho.jpg + metadata.json ;
  - tuiles Web Mercator z16/z17 (cache/ai/seasonal/<saison>/tiles/<z>/<x>_<y>.jpg) servies par la source
    HyperMap <Saison> (IA simulée) avec repli source réelle hors zone.
Toutes les sorties sont locales (cache/ ignoré par Git), étiquetées « simulé » ; aucune n'est publiée ni envoyée
dans le dépôt privé sans validation. Source : orthomosaïque Esri locale (pas Google) pour respecter les garde-fous.
"""
from __future__ import annotations

import argparse
import json
import math
import time
from pathlib import Path

import numpy as np
import torch
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
OUT_ROOT = ROOT / "cache" / "ai" / "seasonal"
MODEL_ID = "stabilityai/sd-turbo"
PROMPTS = {
    "autumn": ("aerial orthophoto of a city in autumn, orange red and golden maple trees, brown foliage, clear day", 0.55),
    "winter": ("aerial orthophoto of a city in winter after snowfall, white snow covering ground roofs trees and parks, frozen river, clear day", 0.72),
    "spring": ("aerial orthophoto of a city in spring, fresh bright green foliage, clear day", 0.55),
}
SEEDS = {"autumn": 101, "winter": 202, "spring": 303}


def lon_to_tile(lon, z): return int(math.floor((lon + 180.0) / 360.0 * (2 ** z)))
def lat_to_tile(lat, z):
    r = math.radians(lat)
    return int(math.floor((1.0 - math.log(math.tan(r) + 1.0 / math.cos(r)) / math.pi) / 2.0 * (2 ** z)))


def load_pipeline(device):
    from diffusers import AutoPipelineForImage2Image
    try:
        pipe = AutoPipelineForImage2Image.from_pretrained(MODEL_ID, variant="fp16", dtype=torch.float16, safety_checker=None, requires_safety_checker=False)
    except Exception:
        pipe = AutoPipelineForImage2Image.from_pretrained(MODEL_ID, variant="fp16", torch_dtype=torch.float16)
    pipe = pipe.to(device)
    pipe.set_progress_bar_config(disable=True)
    return pipe


def synthesize(pipe, img: Image.Image, prompt: str, strength: float, seed: int, device, tile=512, overlap=64):
    W, H = img.size
    stride = tile - overlap
    xs = list(range(0, max(1, W - tile + 1), stride))
    ys = list(range(0, max(1, H - tile + 1), stride))
    if xs[-1] + tile < W: xs.append(max(0, W - tile))
    if ys[-1] + tile < H: ys.append(max(0, H - tile))
    acc = np.zeros((H, W, 3), dtype=np.float32)
    wsum = np.zeros((H, W), dtype=np.float32)
    # fenêtre de fondu (bords) pour atténuer les raccords
    ramp = np.minimum(1.0, np.minimum(np.arange(tile) + 1, tile - np.arange(tile)) / float(overlap)).astype(np.float32)
    win = np.minimum(ramp[:, None], ramp[None, :])
    total = len(xs) * len(ys)
    done = 0
    for y in ys:
        for x in xs:
            crop = img.crop((x, y, x + tile, y + tile))
            t0 = time.time()
            out = pipe(
                prompt=prompt, image=crop, strength=strength, guidance_scale=0.0, num_inference_steps=8,
                generator=torch.Generator(device=device).manual_seed(seed + (x // 1000) * 131 + (y // 1000) * 977),
            ).images[0].convert("RGB")
            arr = np.asarray(out, dtype=np.float32)
            acc[y:y + tile, x:x + tile] += arr * win[..., None]
            wsum[y:y + tile, x:x + tile] += win
            done += 1
            if done % 12 == 0 or done == total:
                print(f"    tuile {done}/{total} ({time.time() - t0:.2f}s)", flush=True)
    out_arr = np.clip(acc / np.maximum(wsum[..., None], 1e-6), 0, 255).astype(np.uint8)
    return Image.fromarray(out_arr)


def make_tiles(ortho_img: Image.Image, bbox: dict, season_dir: Path, zooms=(16, 17)) -> dict:
    arr = np.asarray(ortho_img.convert("RGB"), dtype=np.float32)
    H, W = arr.shape[:2]
    counts = {}
    for z in zooms:
        n = 2 ** z
        x0, x1 = lon_to_tile(bbox["west"], z), lon_to_tile(bbox["east"], z)
        y0, y1 = lat_to_tile(bbox["north"], z), lat_to_tile(bbox["south"], z)
        c = 0
        tdir = season_dir / "tiles" / str(z)
        tdir.mkdir(parents=True, exist_ok=True)
        for tx in range(x0, x1 + 1):
            for ty in range(y0, y1 + 1):
                # coins de la tuile en lon/lat
                tw = tx / n * 360.0 - 180.0; te = (tx + 1) / n * 360.0 - 180.0
                def lat_at(yy):
                    r = math.pi * (1.0 - 2.0 * yy / n)
                    return math.degrees(math.atan(math.sinh(r)))
                tn, ts = lat_at(ty), lat_at(ty + 1)
                if te < bbox["west"] or tw > bbox["east"] or tn < bbox["south"] or ts > bbox["north"]:
                    continue
                # échantillonnage bilinéaire de l'ortho pour les 256×256 pixels de la tuile
                px = np.arange(256, dtype=np.float32)[None, :] + 0.5
                py = np.arange(256, dtype=np.float32)[:, None] + 0.5
                lon = (tx + px / 256.0) / n * 360.0 - 180.0
                merc = 1.0 - 2.0 * (ty + py / 256.0) / n
                lat = np.degrees(np.arctan(np.sinh(math.pi * merc)))
                u = np.clip((lon - bbox["west"]) / (bbox["east"] - bbox["west"]) * (W - 1), 0, W - 1.001)
                v = np.clip((bbox["north"] - lat) / (bbox["north"] - bbox["south"]) * (H - 1), 0, H - 1.001)
                u = np.broadcast_to(u, (256, 256)); v = np.broadcast_to(v, (256, 256))
                ux, vy = np.floor(u).astype(np.int32), np.floor(v).astype(np.int32)
                fx, fy = (u - ux)[..., None], (v - vy)[..., None]
                tile = (arr[vy, ux] * (1 - fx) * (1 - fy) + arr[vy, ux + 1] * fx * (1 - fy) + arr[vy + 1, ux] * (1 - fx) * fy + arr[vy + 1, ux + 1] * fx * fy)
                Image.fromarray(np.clip(tile, 0, 255).astype(np.uint8)).save(tdir / f"{tx}_{ty}.jpg", quality=88, optimize=True)
                c += 1
        counts[str(z)] = c
    return counts


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ortho", default=str(ROOT / "data" / "ortho" / "montreal-esri-hom"))
    ap.add_argument("--seasons", default="autumn,winter,spring")
    ap.add_argument("--limit", type=int, default=0, help="limiter le nombre de tuiles générées (test)")
    args = ap.parse_args()
    t0 = time.time()
    ortho = Path(args.ortho)
    meta = json.loads(ortho.with_suffix(".json").read_text(encoding="utf-8"))
    bbox = meta["bboxWgs84"]
    src_img = Image.open(ortho.with_suffix(".jpg")).convert("RGB")
    if args.limit:
        src_img = src_img.crop((0, 0, min(src_img.width, 512), min(src_img.height, 512)))
    device = torch.device("cuda:1" if torch.cuda.is_available() and torch.cuda.device_count() > 1 else "cuda:0" if torch.cuda.is_available() else "cpu")
    print(f"[ai-season] source={ortho.relative_to(ROOT)} size={src_img.size} device={device}", flush=True)
    pipe = load_pipeline(device)
    index_path = OUT_ROOT / "index.json"
    index = json.loads(index_path.read_text(encoding="utf-8")) if index_path.exists() else {"version": 1, "seasons": {}}
    for season in [s.strip() for s in args.seasons.split(",") if s.strip()]:
        if season not in PROMPTS:
            continue
        ts = time.time()
        prompt, strength = PROMPTS[season]
        print(f"[ai-season] {season} strength={strength} seed={SEEDS[season]}…", flush=True)
        out = synthesize(pipe, src_img, prompt, strength, SEEDS[season], device)
        sdir = OUT_ROOT / season
        sdir.mkdir(parents=True, exist_ok=True)
        out.save(sdir / "ortho.jpg", quality=90)
        tile_counts = make_tiles(out, bbox, sdir)
        md = {
            "season": season, "label": "simulated-ai", "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "model": MODEL_ID, "method": "img2img SD-Turbo fp16, tuiles 512×512, chevauchement 64 px, fondu, 4 pas, guidance 0",
            "prompt": prompt, "strength": strength, "seed": SEEDS[season],
            "sourceOrtho": str(ortho.relative_to(ROOT)), "bboxWgs84": bbox, "size": list(out.size),
            "tiles": tile_counts, "durationSeconds": round(time.time() - ts, 1),
            "caveats": [
                "Image synthétique simulée par IA : ne représente pas une observation réelle de la saison.",
                "Préserver la géométrie n'est pas garanti (diffusion) ; utilisation locale uniquement, jamais publiée.",
                "Source Esri locale (pas Google) ; aucune image IA dans le dépôt public ni dans le dépôt privé.",
            ],
        }
        (sdir / "metadata.json").write_text(json.dumps(md, ensure_ascii=False, indent=2), encoding="utf-8")
        index["seasons"][season] = {"label": "simulated-ai", "updatedAt": md["createdAt"], "bboxWgs84": bbox, "tiles": tile_counts, "sourceOrtho": md["sourceOrtho"]}
        index["updatedAt"] = md["createdAt"]
        index_path.write_text(json.dumps(index, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"[ai-season] {season} terminé en {md['durationSeconds']} s, tuiles {tile_counts}", flush=True)
    index["generatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    index_path.write_text(json.dumps(index, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[ai-season] total {round(time.time() - t0, 1)} s -> {OUT_ROOT.relative_to(ROOT)}", flush=True)


if __name__ == "__main__":
    main()
