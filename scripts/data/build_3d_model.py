#!/usr/bin/env python3
"""Modélisation 3D fine de la végétation à partir de plusieurs sources d'un même lieu.

Entrées (même emprise, plusieurs tuiles/sources) :
  - orthomosaïque fusionnée locale data/ortho/montreal-centre.jpg (+ .json bbox EPSG:3857) : texture haute
    résolution pour la détection de couronnes (verdure locale, rugosité, luminosité) ;
  - modèle de scène multi-années cache/season-model/season-model.npz : végétation, canopée, altitude, pente,
    eau, confiance (Sentinel-2 2020/2025, GIBS, Esri, Google local) ;
  - MNT local (via le modèle de scène altitude_m et le relief).
Sortie : data/3d-model/vegetation.json — instances d'arbres (lon, lat, hauteur, rayon, port, confiance, rang)
avec provenance multi-sources. Aucun modèle IA génératif n'est utilisé : heuristique géométrique reproductible,
étiquetée comme reconstruction. Les données restent locales (data/ ignoré par Git).
"""
from __future__ import annotations

import hashlib
import json
import math
import time
from pathlib import Path

import numpy as np
from PIL import Image

from common import ROOT, load_region

OUT_DIR = ROOT / "data" / "3d-model"
ORTHO = ROOT / "data" / "ortho" / "montreal-centre"
SEASON = ROOT / "cache" / "season-model" / "season-model.npz"
MAX_TREES = 3200
SPACING_M = 14.0


def merc_y(lat: float) -> float:
    r = math.radians(lat)
    return math.log(math.tan(math.pi / 4.0 + r / 2.0))


def inv_merc_y(y: float) -> float:
    return math.degrees(2.0 * math.atan(math.exp(y)) - math.pi / 2.0)


def smoothstep(a: float, b: float, x: np.ndarray | float):
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def hash01(*parts) -> float:
    h = hashlib.sha256(":".join(str(p) for p in parts).encode("utf-8")).digest()
    return int.from_bytes(h[:4], "big") / 0xFFFFFFFF


def bilinear(arr: np.ndarray, u: float, v: float):
    h, w = arr.shape
    x = max(0.0, min(w - 1.001, u * (w - 1)))
    y = max(0.0, min(h - 1.001, v * (h - 1)))
    x0, y0 = int(x), int(y)
    fx, fy = x - x0, y - y0
    return float((arr[y0, x0] * (1 - fx) + arr[y0, x0 + 1] * fx) * (1 - fy) + (arr[y0 + 1, x0] * (1 - fx) + arr[y0 + 1, x0 + 1] * fx) * fy)


def main() -> None:
    t0 = time.time()
    region = load_region()
    meta_path = ORTHO.with_suffix(".json")
    jpg_path = ORTHO.with_suffix(".jpg")
    if not jpg_path.exists() or not meta_path.exists():
        raise SystemExit("Orthomosaïque montreal-centre absente : lancer d'abord l'assemblage ortho.")
    if not SEASON.exists():
        raise SystemExit("Modèle de scène absent : lancer npm run season:model.")
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    bbox = meta["bboxWgs84"]
    im = Image.open(jpg_path).convert("RGB")
    rgb = np.asarray(im, dtype=np.float32) / 255.0
    H, W = rgb.shape[:2]
    luma = rgb[..., 0] * 0.2126 + rgb[..., 1] * 0.7152 + rgb[..., 2] * 0.0722
    green = rgb[..., 1] - 0.5 * (rgb[..., 0] + rgb[..., 2])
    # Rugosité locale (texture de canopée) par gradient simple.
    gy = np.abs(np.diff(luma, axis=0, prepend=luma[:1, :]))
    gx = np.abs(np.diff(luma, axis=1, prepend=luma[:, :1]))
    rough = np.clip((gx + gy) * 12.0, 0.0, 1.0)

    season = np.load(SEASON, allow_pickle=False)
    def chan(name: str):
        return season[name].astype(np.float32) if name in season.files else None
    veg = chan("veg_fraction")
    canopy = chan("canopy_proxy")
    water = chan("water_mask")
    alt = chan("altitude_m")
    slope = chan("slope_proxy")
    conf = chan("confidence")
    rw = region["bbox"]
    gh, gw = veg.shape if veg is not None else (512, 1024)

    # Emprise de l'ortho en Web Mercator, conversion mètres → pixels.
    x_min, x_max = math.radians(bbox["west"]), math.radians(bbox["east"])
    y_min, y_max = merc_y(bbox["south"]), merc_y(bbox["north"])
    mx_span = (x_max - x_min) * 6378137.0
    my_span = (y_max - y_min) * 6378137.0
    px_per_m_x = W / mx_span
    px_per_m_y = H / my_span
    step_x = max(1.0, SPACING_M * px_per_m_x)
    step_y = max(1.0, SPACING_M * px_per_m_y)
    start = 4.0
    cands = []
    for py in np.arange(start, H - 4, step_y):
        for px in np.arange(start, W - 4, step_x):
            ix, iy = int(px), int(py)
            g = float(green[iy, ix])
            l = float(luma[iy, ix])
            r = float(rough[iy, ix])
            # jitter déterministe dans la cellule (rayon ~4 m) pour éviter une grille visible
            jx = (hash01("x", ix, iy) - 0.5) * step_x * 0.55
            jy = (hash01("y", ix, iy) - 0.5) * step_y * 0.55
            qx, qy = int(max(0, min(W - 1, px + jx))), int(max(0, min(H - 1, py + jy)))
            # Coordonnées géographiques du pixel (ligne 0 = nord).
            mx = x_min + (qx + 0.5) / W * (x_max - x_min)
            my = y_max - (qy + 0.5) / H * (y_max - y_min)
            lon = math.degrees(mx)
            lat = inv_merc_y(my)
            u = (lon - rw["west"]) / (rw["east"] - rw["west"])
            v = (lat - rw["south"]) / (rw["north"] - rw["south"])  # ligne 0 = sud dans le modèle
            if not (0.0 <= u <= 1.0 and 0.0 <= v <= 1.0):
                continue
            s_veg = bilinear(veg, u, v) if veg is not None else 0.5
            s_can = bilinear(canopy, u, v) if canopy is not None else s_veg
            s_water = bilinear(water, u, v) if water is not None else 0.0
            s_alt = bilinear(alt, u, v) if alt is not None else 0.0
            s_conf = bilinear(conf, u, v) if conf is not None else 0.5
            g2 = float(green[qy, qx])
            l2 = float(luma[qy, qx])
            r2 = float(rough[qy, qx])
            # Score multi-sources : verdure haute résolution + végétation saisonnière + texture de canopée.
            score = 0.58 * smoothstep(0.015, 0.11, g2) + 0.27 * smoothstep(0.25, 0.85, s_veg) + 0.15 * smoothstep(0.12, 0.65, r2)
            if s_water > 0.55 or g2 < -0.015 or l2 > 0.62 and g2 < 0.02:
                continue
            if score < 0.50:
                continue
            # Port : conifère si feuillage sombre et peu riche en rouge ; feuillu sinon.
            red_bias = float(rgb[qy, qx, 0] - rgb[qy, qx, 2])
            conifer = bool(l2 < 0.22 and g2 < 0.075 and red_bias < 0.06) or (hash01("species", ix, iy) < 0.18 and l2 < 0.28)
            hrand = hash01("h", ix, iy)
            height = 5.5 + 11.5 * float(np.clip(s_can, 0, 1)) + 3.5 * r2 + 2.2 * (hrand - 0.5)
            height = float(np.clip(height, 4.5, 23.0))
            radius = height * (0.23 if conifer else 0.33) * (0.9 + 0.2 * hash01("r", ix, iy))
            confv = float(np.clip(0.45 + 0.3 * score + 0.25 * s_conf, 0, 1))
            cands.append({
                "lon": round(lon, 6), "lat": round(lat, 6),
                "heightM": round(height, 2), "radiusM": round(radius, 2),
                "species": "conifer" if conifer else "broadleaf",
                "conf": round(confv, 3), "score": round(float(score), 4),
                "rank": round(hash01("rank", ix, iy), 5),
                "altM": round(float(s_alt), 1), "slope": round(float(bilinear(slope, u, v)) if slope is not None else 0.0, 2),
            })
    cands.sort(key=lambda t: (t["score"], t["conf"]), reverse=True)
    trees = cands[:MAX_TREES]
    species_counts = {"broadleaf": sum(1 for t in trees if t["species"] == "broadleaf"), "conifer": sum(1 for t in trees if t["species"] == "conifer")}
    heights = [t["heightM"] for t in trees] or [0.0]
    out = {
        "version": 1,
        "kind": "hypermap-3d-vegetation",
        "name": "Montréal centre — arbres reconstitués multi-sources",
        "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "bboxWgs84": {"west": bbox["west"], "south": bbox["south"], "east": bbox["east"], "north": bbox["north"]},
        "projection": "WGS84 lon/lat (conversion équirectangulaire locale côté client)",
        "method": "Détection multi-sources : orthomosaïque fusionnée haute résolution (verdure locale, luminance, rugosité de couronnes) + modèle de scène multi-années (végétation, canopée, eau, altitude, pente, confiance) + MNT ; instances déterministes, port conifère/feuillu heuristique ; aucune génération IA.",
        "sources": [
            {"id": "ortho-montreal-centre", "role": "texture haute résolution", "sources": [s.get("id") for s in meta.get("sources", [])], "width": W, "height": H},
            {"id": "season-model", "role": "contexte multi-années (Sentinel-2 2020/2025, GIBS, Esri, Google local, MNT)", "grid": [gw, gh]},
        ],
        "caveats": [
            "Reconstruction heuristique étiquetée : positions/tailles indicatives, pas une mesure LiDAR.",
            "Zone limitée à l'emprise de l'orthomosaïque Montréal centre ; généralisation prévue par zones.",
            "Aucune donnée Google n'est publiée : sortie locale data/ ignorée par Git.",
        ],
        "statistics": {
            "candidates": len(cands), "trees": len(trees), "species": species_counts,
            "heightM": {"min": round(min(heights), 1), "max": round(max(heights), 1), "mean": round(sum(heights) / len(heights), 1)},
            "spacingM": SPACING_M,
        },
        "trees": trees,
    }
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out_file = OUT_DIR / "vegetation.json"
    out_file.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"[3d-model] {len(trees)} arbres ({species_counts['broadleaf']} feuillus, {species_counts['conifer']} conifères) sur {len(cands)} candidats ; hauteur moyenne {out['statistics']['heightM']['mean']} m -> {out_file.relative_to(ROOT)} ({out_file.stat().st_size / 1024:.0f} Ko) en {time.time() - t0:.1f} s")


if __name__ == "__main__":
    main()
