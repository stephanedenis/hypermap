#!/usr/bin/env python3
"""Construit le cache « modèle de scène » multi-années (plus riche qu'une tuile photo).

Chaque cellule d'une grille (1024×512 par défaut) porte un vecteur de features float16 :
  - observables multi-années / multi-sources : verdure et luminance Sentinel-2 cloudless 2020 et 2025,
    GIBS 2024-09-15, Esri, Google local (si présent), deltas inter-annuels 2020→2025 ;
  - variables dérivées : fraction végétale, score urbain, neige/brillance, masque d'eau, altitude, pente,
    proxy de canopée, nombre de sources disponibles/confiance de provenance.
C'est un modèle de scène compressé (cache/season-model/season-model.npz + index.json), pas une mosaïque de
tuiles : il est destiné à la future chaîne IA de reconstitution saisonnière (segmentation, phénologie,
canopy 3D, synthèse conditionnée) décrite dans docs/SEASONAL_AI.md.

Les tuiles de base ne portent pas de date : seules s2cloudless-2020/2025 (millésimes 2020/2025) et GIBS
(2024-09-15) ont une année connue ; Esri/Google sont des références non datées. Google n'est utilisé que
s'il existe en local (opt-in) et n'est jamais copié dans le dépôt privé. Le cache est ignoré par Git.
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import DATA, ROOT

CACHE_DIR = ROOT / "cache" / "season-model"
GW, GH = 1024, 512

SOURCES = [
    {"id": "s2cloudless-2020", "year": 2020, "dated": True, "kind": "Sentinel-2 cloudless 2020 (EOX)", "features": ["green", "luma"]},
    {"id": "s2cloudless-2025", "year": 2025, "dated": True, "kind": "Sentinel-2 cloudless 2025 (EOX)", "features": ["green", "luma"]},
    {"id": "gibs", "year": 2024, "date": "2024-09-15", "dated": True, "kind": "NASA GIBS MODIS Terra", "features": ["green", "luma"]},
    {"id": "esri", "year": None, "dated": False, "kind": "Esri World Imagery", "features": ["green", "luma"]},
    {"id": "google", "year": None, "dated": False, "kind": "Google Satellite (local uniquement)", "features": ["green", "luma"], "localOnly": True},
]

DERIVED = [
    "delta_green_2020_2025", "delta_luma_2020_2025", "veg_fraction", "urban_score", "snow_score",
    "water_mask", "altitude_m", "slope_proxy", "canopy_proxy", "confidence",
]


def _smoothstep(a: float, b: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - a) / max(1e-6, b - a), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def _load_rgb(path: Path) -> np.ndarray | None:
    if not path.exists() or path.stat().st_size < 1000:
        return None
    im = Image.open(path).convert("RGB").resize((GW, GH), Image.Resampling.BILINEAR)
    return np.asarray(im, dtype=np.float32) / 255.0


def _half_to_float(h: np.ndarray) -> np.ndarray:
    # float16 direct via numpy (height.f16 est du float16 brut, ligne 0 = sud)
    return h.astype(np.float32)


def main() -> None:
    t0 = time.time()
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    channels: dict[str, np.ndarray] = {}
    provenance = []
    green_by_source: dict[str, np.ndarray] = {}
    luma_by_source: dict[str, np.ndarray] = {}
    for src in SOURCES:
        # Google est opt-in local : inclus seulement si la mosaïque locale existe.
        rgb = _load_rgb(DATA / "raster" / f"imagery-{src['id']}.jpg")
        if rgb is None:
            provenance.append({**src, "included": False, "reason": "mosaïque absente"})
            continue
        r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
        luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
        green = g - np.maximum(r, b)
        channels[f"green_{src['id']}"] = green.astype(np.float16)
        channels[f"luma_{src['id']}"] = luma.astype(np.float16)
        green_by_source[src["id"]] = green
        luma_by_source[src["id"]] = luma
        provenance.append({**src, "included": True, "file": f"imagery-{src['id']}.jpg"})
    if not green_by_source:
        raise SystemExit("Aucune mosaïque de base disponible : lancez d'abord l'étape imagery")
    # Variables dérivées
    if "s2cloudless-2020" in green_by_source and "s2cloudless-2025" in green_by_source:
        channels["delta_green_2020_2025"] = (green_by_source["s2cloudless-2025"] - green_by_source["s2cloudless-2020"]).astype(np.float16)
        channels["delta_luma_2020_2025"] = (luma_by_source["s2cloudless-2025"] - luma_by_source["s2cloudless-2020"]).astype(np.float16)
    else:
        channels["delta_green_2020_2025"] = np.zeros((GH, GW), np.float16)
        channels["delta_luma_2020_2025"] = np.zeros((GH, GW), np.float16)
    green_stack = np.stack(list(green_by_source.values()), axis=0)
    luma_stack = np.stack(list(luma_by_source.values()), axis=0)
    green_mean = green_stack.mean(axis=0)
    luma_mean = luma_stack.mean(axis=0)
    veg = np.clip(_smoothstep(0.008, 0.075, green_mean) * _smoothstep(0.03, 0.30, 1.0 - luma_mean), 0.0, 1.0)
    brightness = _smoothstep(0.45, 0.82, luma_mean)
    channels["veg_fraction"] = veg.astype(np.float16)
    channels["urban_score"] = np.clip(brightness * (1.0 - 0.6 * veg), 0.0, 1.0).astype(np.float16)
    channels["snow_score"] = np.clip(_smoothstep(0.72, 0.93, luma_mean) * (1.0 - veg), 0.0, 1.0).astype(np.float16)
    # Masque d'eau local (raster data/raster/water-mask.png)
    wm_path = DATA / "raster" / "water-mask.png"
    if wm_path.exists():
        wm = np.asarray(Image.open(wm_path).convert("L").resize((GW, GH), Image.Resampling.BILINEAR), dtype=np.float32) / 255.0
        channels["water_mask"] = (wm > 0.35).astype(np.float16)
    else:
        wm = np.zeros((GH, GW), np.float32)
        channels["water_mask"] = wm.astype(np.float16)
    # Altitude / pente depuis le MNT local (height.f16 float16, ligne 0 = sud)
    dem_path = DATA / "dem" / "height.f16"
    meta_path = DATA / "dem" / "meta.json"
    if dem_path.exists() and meta_path.exists():
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        H, W = int(meta["height"]), int(meta["width"])
        raw = np.fromfile(dem_path, dtype="<f2").reshape(H, W)
        # moyenne par blocs pour réduire vers GH×GW (facteurs entiers si possible)
        fy, fx = H // GH, W // GW
        if fy >= 1 and fx >= 1:
            alt = _half_to_float(raw[:fy * GH, :fx * GW]).reshape(GH, fy, GW, fx).mean(axis=(1, 3))
        else:
            alt = np.asarray(Image.fromarray(_half_to_float(raw)).resize((GW, GH), Image.Resampling.BILINEAR), dtype=np.float32)
        gy, gx = np.gradient(alt)
        channels["altitude_m"] = alt.astype(np.float16)
        channels["slope_proxy"] = np.clip(np.hypot(gx, gy), 0.0, 255.0).astype(np.float16)
        channels["canopy_proxy"] = np.clip(veg * (0.6 + 0.4 * np.clip(alt / 800.0, 0.0, 1.0)), 0.0, 1.0).astype(np.float16)
    else:
        channels["altitude_m"] = np.zeros((GH, GW), np.float16)
        channels["slope_proxy"] = np.zeros((GH, GW), np.float16)
        channels["canopy_proxy"] = veg.astype(np.float16)
    included = len(green_by_source)
    channels["confidence"] = (np.full((GH, GW), included / len(SOURCES), np.float32)).astype(np.float16)
    npz_path = CACHE_DIR / "season-model.npz"
    np.savez_compressed(npz_path, **channels)
    meta = {
        "format": "season-model-v1",
        "description": "Cache de modèle de scène multi-années : tenseur de features par cellule (plus riche qu'une tuile photo), destiné à la reconstitution saisonnière par IA. Ce n'est ni une image, ni un filtre : aucune synthèse d'image n'est effectuée ici.",
        "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "grid": {"width": GW, "height": GH, "rowOrder": "ligne 0 = sud (équirectangulaire, même repère que les mosaïques)"},
        "projection": "EPSG:4326 équirectangulaire locale",
        "bbox": json.loads((ROOT / "config/region.json").read_text(encoding="utf-8"))["bbox"],
        "channels": [{"name": k, "dtype": "float16", "min": float(np.min(v)), "max": float(np.max(v)), "mean": float(np.mean(v))} for k, v in channels.items()],
        "sources": provenance,
        "datedSources": [s["kind"] + (f" ({s.get('date')})" if s.get("date") else f" ({s['year']})") for s in provenance if s.get("included") and s.get("dated")],
        "undatedSources": [s["kind"] for s in provenance if s.get("included") and not s.get("dated")],
        "caveats": [
            "Les tuiles Google/Esri sont non datées ; seuls Sentinel-2 cloudless 2020/2025 et GIBS 2024-09-15 portent une année.",
            "Les features sont des proxys d'observation (verdure, luminance, pente, masque d'eau) et non un modèle neuronal entraîné.",
            "Google (si inclus) reste local (opt-in) et n'est jamais copié dans le dépôt privé.",
            "Ce modèle est le socle d'entrée de la chaîne IA décrite dans docs/SEASONAL_AI.md ; le filtre saisonnier par shader a été retiré de l'application.",
        ],
        "bytes": npz_path.stat().st_size,
        "durationSeconds": round(time.time() - t0, 1),
    }
    (CACHE_DIR / "index.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[season-model] {len(channels)} canaux, grille {GW}×{GH}, {included}/{len(SOURCES)} sources -> {npz_path.relative_to(ROOT)} ({npz_path.stat().st_size / 1048576:.1f} Mo) en {meta['durationSeconds']} s")
    print(f"[season-model] sources datées : {', '.join(meta['datedSources']) or '—'} ; non datées : {', '.join(meta['undatedSources'])}")


if __name__ == "__main__":
    main()
