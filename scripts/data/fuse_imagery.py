#!/usr/bin/env python3
"""Fusion multi-sources d'imagerie : mosaïque de base « fusion » et orthomosaïques fines issues du cache.

Deux modes :
  base   : fusionne les mosaïques de base disponibles (Esri, Sentinel-2 cloudless, NASA GIBS, USGS, Google local)
           en data/raster/imagery-fusion.jpg (8192×4096, même projection que les mosaïques de base) avec
           harmonisation colorimétrique, pondération netteté/nuages et raccords fondus.
  ortho  : assemble les tuiles HD en cache (cache/hd-tiles/<source>/<z>/<x>_<y>.jpg) en une orthomosaïque
           Web Mercator (ou EPSG:4326) fine : correction radiale du vignettage par tuile, recalage résiduel
           par corrélation de phase entre sources, harmonisation colorimétrique, remplacement des zones
           nuageuses/manquantes avec fondu, fichier .jpg + worldfile .jgw + métadonnées .json, publication
           optionnelle des tuiles fusionnées dans cache/hd-tiles/fusion/ (source « fusion » de l'application).

Note honnête sur les angles de caméra : les tuiles fournisseur sont des orthophotos Web Mercator déjà
orthorectifiées, sans RPC, pose capteur ni EXIF. Aucun angle hors-nadir réel n'est donc « deviné » ici : on estime
et corrige empiriquement les paramètres accessibles (vignettage optique radial, écart de recalage résiduel entre
prises de vue, exposition/couleur, nébulosité) et on adapte la projection (Web Mercator ou géographique).

Usage :
  python3 scripts/data/fuse-imagery.py base
  python3 scripts/data/fuse-imagery.py ortho --bbox O,S,E,N [--zoom auto|18] [--sources google,esri,s2cloudless-2025]
        [--name mon-secteur] [--out data/ortho/mon-secteur.jpg] [--publish] [--projection epsg3857|epsg4326]
  python3 scripts/data/fuse-imagery.py --selftest
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, map_coordinates, shift as nd_shift

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import DATA, ROOT, ensure_dir, load_region, mercator_pixel

CACHE = Path(os.environ.get("HYPERMAP_CACHE_DIR") or (ROOT / "cache"))
R_EARTH = 6378137.0
PRIORITY_BASE = {
    "esri": 1.0, "google": 1.04, "s2cloudless-2025": 0.78, "s2cloudless-2020": 0.68,
    "usgs": 0.62, "gibs": 0.38, "fusion": 0.0,
}
PRIORITY_ORTHO = {
    "google": 1.24, "esri": 1.0, "s2cloudless-2025": 0.72, "s2cloudless-2020": 0.64,
}
PROVIDER_LABEL = {
    "esri": "Esri World Imagery",
    "google": "Google Satellite (usage local uniquement, non redistribuable)",
    "s2cloudless-2025": "Sentinel-2 cloudless 2025 (EOX, CC BY-NC-SA 4.0)",
    "s2cloudless-2020": "Sentinel-2 cloudless 2020 (EOX, CC BY-NC-SA 4.0)",
    "usgs": "USGS NAIP / Esri",
    "gibs": "NASA GIBS MODIS Terra",
}


# --------------------------------------------------------------------------- projections Web Mercator
def _merc_y(lat: float) -> float:
    r = math.radians(lat)
    return math.log(math.tan(math.pi / 4.0 + r / 2.0))


def _merc_lat(y: float) -> float:
    return math.degrees(math.atan(math.sinh(y)))


def world_xy(lon: float, lat: float) -> tuple[float, float]:
    return (math.radians(lon) * R_EARTH, _merc_y(lat) * R_EARTH)


def bbox_tiles(bbox: tuple[float, float, float, float], z: int) -> tuple[int, int, int, int]:
    west, south, east, north = bbox
    n = 2 ** z
    x0 = max(0, math.floor((west + 180.0) / 360.0 * n))
    x1 = min(n - 1, math.ceil((east + 180.0) / 360.0 * n) - 1)
    y0 = max(0, math.floor(mercator_pixel(north, z) / 256.0))
    y1 = min(n - 1, math.ceil(mercator_pixel(south, z) / 256.0) - 1)
    if x1 < x0:
        x1 = x0
    if y1 < y0:
        y1 = y0
    return x0, x1, y0, y1


# --------------------------------------------------------------------------- estimation / corrections
def _luma(rgb: np.ndarray) -> np.ndarray:
    return (0.2126 * rgb[..., 0] + 0.7152 * rgb[..., 1] + 0.0722 * rgb[..., 2]).astype(np.float32)


def _robust_plane_radial(lum: np.ndarray) -> tuple[float, float, float, float]:
    """Ajuste log(luminance) ≈ a + bx·x + by·y + d·r² (x,y ∈ [-1,1], r² normalisé à 1 aux coins).

    Le coefficient d négatif décrit un assombrissement radial (vignettage optique en cos⁴) ; le plan absorbe
    les gradients naturels de luminance (pente de terrain/albédo) pour ne pas les confondre avec le vignettage.
    """
    h, w = lum.shape
    ys = np.linspace(-1.0, 1.0, h, dtype=np.float32)
    xs = np.linspace(-1.0, 1.0, w, dtype=np.float32)
    x, y = np.meshgrid(xs, ys)
    r2 = np.clip((x * x + y * y) / 2.0, 0.0, 1.0)
    z = np.log(np.clip(lum, 0.03, 1.5)).ravel()
    A = np.stack([np.ones(x.size, np.float32), x.ravel(), y.ravel(), r2.ravel()], axis=1)
    wgt = np.ones_like(z)
    coef = np.zeros(4, np.float32)
    for _ in range(5):
        Aw = A * wgt[:, None]
        lhs = Aw.T @ A + np.eye(4, dtype=np.float32) * 1e-6
        rhs = Aw.T @ z
        try:
            coef = np.linalg.solve(lhs, rhs).astype(np.float32)
        except np.linalg.LinAlgError:
            break
        resid = z - A @ coef
        s = float(np.median(np.abs(resid))) * 1.4826 + 1e-4
        # Pondération robuste de Tukey : ignore les bâtiments/ombres extrêmes
        u = resid / (4.685 * s)
        wgt = np.where(np.abs(u) < 1.0, (1.0 - u * u) ** 2, 1e-3).astype(np.float32)
    return float(coef[0]), float(coef[1]), float(coef[2]), float(coef[3])


def estimate_vignetting(rgb: np.ndarray) -> dict:
    """Estime le vignettage radial d'une tuile (ou d'une petite image).

    Retourne {d, corrected, gain_corner, plane}. Ne corrige que si les coins sont plus sombres d'au moins ~2 %
    (d < -0.02) et pas au-delà de -0.65 ; l'estimation est faite sur une version 64×64 pour être robuste au bruit.
    """
    if rgb.shape[0] < 16 or rgb.shape[1] < 16:
        return {"d": 0.0, "corrected": False, "gain_corner": 1.0, "plane": [0.0, 0.0]}
    small = np.asarray(Image.fromarray(rgb).resize((64, 64), Image.Resampling.BOX), dtype=np.float32) / 255.0
    lum = _luma(small)
    a, bx, by, d = _robust_plane_radial(lum)
    d = float(np.clip(d, -0.55, 0.10))
    # Contrôle de symétrie radiale : un vrai vignettage assombrit les 4 coins/8 secteurs de façon comparable.
    # Un coin sombre isolé (eau, forêt, ombre) ou une pente ne doit pas être « corrigé » comme du vignettage.
    h, w = lum.shape
    ys = np.linspace(-1.0, 1.0, h, dtype=np.float32)
    xs = np.linspace(-1.0, 1.0, w, dtype=np.float32)
    x, y = np.meshgrid(xs, ys)
    r2 = np.clip((x * x + y * y) / 2.0, 0.0, 1.0)
    resid = np.log(np.clip(lum, 0.03, 1.5)) - (a + bx * x + by * y)
    ang = np.arctan2(y, x)
    sector_idx = np.floor((ang + math.pi) / (2.0 * math.pi) * 8.0).astype(int) % 8
    inner = r2 < 0.12
    outer = r2 > 0.62
    falloffs = []
    for k in range(8):
        m = sector_idx == k
        oi, oo = m & inner, m & outer
        if oi.sum() >= 4 and oo.sum() >= 8:
            falloffs.append(float(np.median(resid[oo]) - np.median(resid[oi])))
    neg = sum(1 for f in falloffs if f < -0.015)
    med_fall = float(np.median(falloffs)) if falloffs else 0.0
    corrected = bool(d < -0.035 and len(falloffs) >= 6 and neg >= 6 and med_fall < -0.02)
    # Correction plafonnée : même si l'estimation est plus forte, on n'éclaircit pas les coins de plus de ~28 %.
    applied_d = float(np.clip(min(d, med_fall * 1.15), -0.22, 0.0)) if corrected else 0.0
    return {
        "d": d, "appliedD": applied_d, "corrected": corrected,
        "gain_corner": float(1.0 / (1.0 + applied_d)) if corrected else 1.0,
        "sectors": len(falloffs), "sectorsDark": neg, "sectorFalloff": med_fall,
        "plane": [bx, by],
    }


def apply_vignetting(rgb: np.ndarray, d: float, strength: float = 0.85) -> np.ndarray:
    """Compense le vignettage radial estimé : I_corr = I / (1 + strength·d·r²), d plafonné à -0.22."""
    d = float(np.clip(d, -0.22, 0.05))
    if abs(d) < 1e-4 or strength <= 0:
        return rgb
    h, w = rgb.shape[:2]
    ys = np.linspace(-1.0, 1.0, h, dtype=np.float32)
    xs = np.linspace(-1.0, 1.0, w, dtype=np.float32)
    r2 = np.clip((xs[None, :] ** 2 + ys[:, None] ** 2) / 2.0, 0.0, 1.0)
    gain = 1.0 / np.clip(1.0 + strength * d * r2, 0.55, 1.35)
    out = rgb.astype(np.float32) * gain[..., None]
    return np.clip(out, 0.0, 255.0).astype(np.uint8)


def phase_shift(ref_gray: np.ndarray, mov_gray: np.ndarray, max_shift: int = 24) -> dict:
    """Corrélation de phase entre deux images de même taille ; retourne le décalage (dx, dy) à appliquer à mov.

    Positif dx décale l'image mobile vers la droite, positif dy vers le bas. Sous-pixel par interpolation parabolique.
    """
    h, w = ref_gray.shape
    if h < 8 or w < 8:
        return {"dx": 0.0, "dy": 0.0, "confidence": 0.0}
    a = ref_gray.astype(np.float32)
    b = mov_gray.astype(np.float32)
    a = a - a.mean()
    b = b - b.mean()
    win = np.outer(np.hanning(h), np.hanning(w)).astype(np.float32)
    fa = np.fft.rfft2(a * win)
    fb = np.fft.rfft2(b * win)
    cross = fa * np.conj(fb)
    denom = np.abs(cross)
    cross = cross / np.maximum(denom, 1e-6)
    corr = np.fft.irfft2(cross, s=(h, w))
    # Recherche du pic dans une fenêtre bornée pour éviter les faux appariements lointains.
    mask = np.zeros_like(corr, dtype=bool)
    for y in range(h):
        sy = y if y <= h // 2 else y - h
        if abs(sy) > max_shift:
            continue
        for x in range(w):
            sx = x if x <= w // 2 else x - w
            if abs(sx) <= max_shift:
                mask[y, x] = True
    corr_masked = np.where(mask, corr, -np.inf)
    py, px = np.unravel_index(int(np.argmax(corr_masked)), corr.shape)
    peak = float(corr[py, px])
    vals = corr[mask]
    conf = float((peak - float(vals.mean())) / (float(vals.std()) + 1e-6))
    dy = float(py if py <= h // 2 else py - h)
    dx = float(px if px <= w // 2 else px - w)
    # Sous-pixel (parabole 3 points, voisins circulaires)
    def sub(c_m: float, c_0: float, c_p: float) -> float:
        den = c_m - 2.0 * c_0 + c_p
        return 0.0 if abs(den) < 1e-9 else 0.5 * (c_m - c_p) / den
    if 1 <= px < w - 1:
        dx += sub(float(corr[py, px - 1]), peak, float(corr[py, px + 1]))
    if 1 <= py < h - 1:
        dy += sub(float(corr[py - 1, px]), peak, float(corr[py + 1, px]))
    # Le pic (sous-pixel) donne directement le décalage à appliquer à mov pour le superposer à ref.
    return {"dx": float(dx), "dy": float(dy), "confidence": conf}


def estimate_color(src: np.ndarray, ref: np.ndarray, mask: np.ndarray) -> dict:
    """Estime gain + offset par canal pour harmoniser src sur ref dans les zones de recouvrement valides."""
    if mask.sum() < 64:
        return {"gain": [1.0, 1.0, 1.0], "offset": [0.0, 0.0, 0.0], "overlap": 0.0}
    ds = 4 if max(src.shape[:2]) > 1400 else 1
    s = src[::ds, ::ds].astype(np.float32)
    r = ref[::ds, ::ds].astype(np.float32)
    m = mask[::ds, ::ds].astype(bool)
    if m.sum() < 32:
        m = mask[::ds, ::ds] > 0.25
    gains, offsets = [], []
    for c in range(3):
        sv = s[..., c][m]
        rv = r[..., c][m]
        if sv.size < 16:
            gains.append(1.0)
            offsets.append(0.0)
            continue
        s_lo, s_med, s_hi = np.percentile(sv, [10, 50, 90])
        r_lo, r_med, r_hi = np.percentile(rv, [10, 50, 90])
        gain = (r_hi - r_lo) / max(8.0, (s_hi - s_lo))
        gain = float(np.clip(gain, 0.55, 1.8))
        offset = float(r_med - gain * s_med)
        gain = 0.5 + 0.5 * gain  # prudence : on ne force pas complètement le contraste
        offset = float(r_med - gain * s_med)
        gains.append(gain)
        offsets.append(float(np.clip(offset, -90.0, 90.0)))
    return {"gain": gains, "offset": offsets, "overlap": float(mask.mean())}


def apply_color(rgb: np.ndarray, corr: dict) -> np.ndarray:
    out = rgb.astype(np.float32)
    for c in range(3):
        out[..., c] = out[..., c] * float(corr["gain"][c]) + float(corr["offset"][c])
    return np.clip(out, 0.0, 255.0).astype(np.uint8)


def cloud_penalty(rgb: np.ndarray) -> np.ndarray:
    """Carte [0..1] de pénalité nuageuse (pixels très clairs et peu saturés), lissée."""
    a = rgb.astype(np.float32) / 255.0
    mx = a.max(axis=2)
    mn = a.min(axis=2)
    luma = _luma(a)
    sat = (mx - mn) / np.maximum(mx, 1e-3)
    # Les toits blancs sont clairs et peu saturés comme les nuages : on exige en plus une faible texture
    # locale (les nuages sont lisses) pour éviter de remplacer inutilement l'imagerie haute résolution.
    h, w = luma.shape
    f = max(1, int(math.ceil(max(h, w) / 1024)))
    small_l = luma[::f, ::f]
    gy, gx = np.gradient(small_l)
    grad = gaussian_filter(np.sqrt(gx * gx + gy * gy), 2.0)
    med = float(np.median(grad)) if grad.size else 0.0
    smooth_thresh = max(0.002, med * 0.32)
    low_tex = np.asarray(Image.fromarray(grad.astype(np.float32)).resize((w, h), Image.Resampling.BILINEAR), dtype=np.float32) < smooth_thresh
    cloud = ((luma > 0.88) & (sat < 0.10) & (mx > 0.92) & low_tex).astype(np.float32)
    if h * w > 2_000_000:
        cloud = np.asarray(Image.fromarray((cloud * 255).astype(np.uint8)).resize((max(1, w // 4), max(1, h // 4)), Image.Resampling.BOX), dtype=np.float32) / 255.0
        cloud = gaussian_filter(cloud, 2.4)
        cloud = np.asarray(Image.fromarray(np.clip(cloud * 255, 0, 255).astype(np.uint8)).resize((w, h), Image.Resampling.BILINEAR), dtype=np.float32) / 255.0
    else:
        cloud = gaussian_filter(cloud, 5.0)
    return np.clip(cloud * 2.5, 0.0, 1.0)


def sharpness_map(rgb: np.ndarray) -> np.ndarray:
    a = rgb.astype(np.float32) / 255.0
    luma = _luma(a)
    h, w = luma.shape[:2]
    if max(h, w) > 2048:
        f = max(1, int(math.ceil(max(h, w) / 2048)))
        small = luma[::f, ::f]
        gy, gx = np.gradient(small)
        sm = gaussian_filter(gx * gx + gy * gy, 1.5)
        return np.asarray(Image.fromarray(sm).resize((w, h), Image.Resampling.BILINEAR), dtype=np.float32)
    gy, gx = np.gradient(luma)
    return gaussian_filter(gx * gx + gy * gy, 1.5).astype(np.float32)


def _pct(arr: np.ndarray, q: float) -> float:
    return float(np.percentile(arr, q)) if arr.size else 0.0


# --------------------------------------------------------------------------- fusion des mosaïques de base
def build_fusion_base(region: dict | None = None) -> dict:
    region = region or load_region()
    cfg = region["imagery"]
    W, H = int(cfg["width"]), int(cfg["height"])
    sources_cfg = [s for s in (cfg.get("sources") or []) if not s.get("derived")]
    available: list[tuple[dict, Path]] = []
    for s in sources_cfg:
        file = DATA / "raster" / f"imagery-{s['id']}.jpg"
        if file.exists() and file.stat().st_size > 1000:
            available.append((s, file))
    if not available:
        raise RuntimeError("Aucune mosaïque de base disponible pour la fusion (lancer d'abord l'étape imagerie)")
    ref_id = "esri" if any(s["id"] == "esri" for s, _ in available) else available[0][0]["id"]
    ref_img = None
    loaded: list[dict] = []
    t0 = time.time()
    print(f"[fusion:base] {W}×{H} — sources disponibles : {', '.join(s['id'] for s, _ in available)} (référence {ref_id})", flush=True)
    # 1) Chargement + harmonisation colorimétrique sur la référence.
    for s, file in available:
        img = np.asarray(Image.open(file).convert("RGB"))
        if img.shape[0] != H or img.shape[1] != W:
            img = np.asarray(Image.fromarray(img).resize((W, H), Image.Resampling.LANCZOS))
        if s["id"] == ref_id:
            ref_img = img
            loaded.append({"id": s["id"], "src": s, "rgb": img, "color": {"gain": [1.0, 1.0, 1.0], "offset": [0.0, 0.0, 0.0], "overlap": 1.0}})
            continue
        overlap = ((ref_img.max(axis=2) > 8) & (img.max(axis=2) > 8)).astype(np.float32)
        # version réduite pour l'estimation de couleur
        s_small = np.asarray(Image.fromarray(img).resize((1024, 512), Image.Resampling.BILINEAR))
        r_small = np.asarray(Image.fromarray(ref_img).resize((1024, 512), Image.Resampling.BILINEAR))
        m_small = np.asarray(Image.fromarray((overlap * 255).astype(np.uint8)).resize((1024, 512), Image.Resampling.NEAREST)) > 127
        corr = estimate_color(s_small, r_small, m_small.astype(np.float32))
        rgb_corr = apply_color(img, corr)
        loaded.append({"id": s["id"], "src": s, "rgb": rgb_corr, "color": corr})
        print(f"[fusion:base] {s['id']} : gain {[round(g, 2) for g in corr['gain']]}, offset {[round(o, 1) for o in corr['offset']]}, recouvrement {corr['overlap']*100:.0f}%", flush=True)
    # 2) Cartes de qualité (netteté, nuages, couverture) à 1024×512 puis poids lissés.
    EW, EH = 1024, 512
    stats: dict[str, dict] = {}
    weight_maps: list[tuple[dict, np.ndarray]] = []
    for item in loaded:
        rgb = item["rgb"]
        small = Image.fromarray(rgb).resize((EW, EH), Image.Resampling.BILINEAR)
        arr = np.asarray(small, dtype=np.float32) / 255.0
        luma = _luma(arr)
        gy, gx = np.gradient(luma)
        sharp = gaussian_filter(gx * gx + gy * gy, 1.5)
        mx = arr.max(axis=2)
        mn = arr.min(axis=2)
        sat = (mx - mn) / np.maximum(mx, 1e-3)
        cloud = gaussian_filter(((luma > 0.8) & (sat < 0.14) & (mx > 0.84)).astype(np.float32), 3.0)
        valid = (mx > 0.025).astype(np.float32)
        cloud = np.clip(cloud * 1.4, 0.0, 1.0)
        sharp_med = max(1e-5, float(np.median(sharp[valid > 0.5]))) if (valid > 0.5).any() else 1e-4
        sharp_rel = np.clip(sharp / (sharp_med * 2.0), 0.0, 2.5)
        prio = float(PRIORITY_BASE.get(item["id"], 0.5))
        # la référence garde un avantage pour la cohérence géométrique ; les zones nuageuses sont fortement pénalisées
        quality = valid * np.clip(1.0 - 0.92 * cloud, 0.03, 1.0) * (0.55 + 0.75 * sharp_rel) * prio
        weight_maps.append((item, quality.astype(np.float32)))
        stats[item["id"]] = {
            "cloudFraction": float(cloud[valid > 0.5].mean()) if (valid > 0.5).any() else 0.0,
            "sharpness": float(sharp[valid > 0.5].mean()) if (valid > 0.5).any() else 0.0,
            "validFraction": float((valid > 0.5).mean()),
        }
    # normalisation des poids (avec lissage spatial pour des raccords doux)
    total_w = np.zeros((EH, EW), np.float32)
    for item, q in weight_maps:
        item["_w"] = gaussian_filter(np.power(q, 2.4), 2.2)
        total_w += item["_w"]
    total_w = np.maximum(total_w, 1e-5)
    out = np.zeros((H, W, 3), np.float32)
    wsum = np.zeros((H, W), np.float32)
    for item, q in weight_maps:
        w_small = (item["_w"] / total_w).astype(np.float32)
        share = float((w_small).mean())
        stats[item["id"]]["meanWeight"] = share
        stats[item["id"]]["color"] = item["color"]
        w_full = np.asarray(Image.fromarray(w_small).resize((W, H), Image.Resampling.BILINEAR), dtype=np.float32)
        rgb_f = item["rgb"].astype(np.float32)
        out += rgb_f * w_full[..., None]
        wsum += w_full
        del rgb_f, w_full, w_small
        print(f"[fusion:base] {item['id']} : poids moyen {share*100:.1f}%, nuages {stats[item['id']]['cloudFraction']*100:.1f}%", flush=True)
    wsum = np.maximum(wsum, 1e-5)
    out /= wsum[..., None]
    fused = np.clip(out, 0.0, 255.0).astype(np.uint8)
    del out, wsum
    # 3) Écriture de l'image et des métadonnées originales.
    ensure_dir(DATA / "raster")
    out_file = DATA / "raster" / "imagery-fusion.jpg"
    Image.fromarray(fused).save(out_file, "JPEG", quality=int(cfg.get("quality", 88)) + 2, optimize=True, progressive=False, subsampling=1)
    used_ids = [it["id"] for it in loaded]
    attrs = []
    for s, _ in available:
        a = (s.get("attribution") or s.get("name") or s["id"]).strip()
        if a and a not in attrs:
            attrs.append(a)
    attribution = "Mosaïque HyperMap — fusion locale multi-sources : " + " ; ".join(attrs)
    if "google" in used_ids:
        attribution += " — Google Satellite utilisé uniquement en local (non redistribuable)"
    source_name = next((s["name"] for s in sources_cfg if s["id"] == "fusion"), None)
    meta = {
        "id": "fusion",
        "name": source_name or "HyperMap Fusion (multi-sources, cache local)",
        "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "algorithm": "fusion multi-sources : harmonisation colorimétrique robuste (p10/p50/p90), poids qualité (netteté, nuages, priorité) lissés, raccords fondus ; pas de correction radiale sur les mosaïques fournisseur déjà égalisées",
        "projection": "EPSG:4326 équirectangulaire (identique aux mosaïques de base, ligne 0 = sud)",
        "width": W, "height": H,
        "reference": ref_id,
        "sources": [{"id": i, **stats.get(i, {})} for i in used_ids],
        "cameraPose": "indisponible : tuiles orthorectifiées sans RPC/pose capteur ; recalage résiduel estimé par corrélation de phase dans la fusion ortho",
        "vignetting": "Les tuiles HD en cache sont corrigées par tuile dans le mode ortho (modèle radial cos⁴ robuste) ; les mosaïques de base subissent une harmonisation globale de couleur/luminance.",
        "durationSeconds": round(time.time() - t0, 1),
    }
    meta_file = DATA / "raster" / "imagery-fusion.json"
    meta_file.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    note = f"Bitmap original fusionné localement à partir de {len(used_ids)} source(s) : {', '.join(used_ids)} (harmonisation couleur, netteté/nuages, raccords fondus). Métadonnées : /data/raster/imagery-fusion.json."
    result = {
        "id": "fusion", "name": meta["name"], "file": out_file.name, "url": f"/data/raster/{out_file.name}",
        "attribution": attribution, "note": note, "zoom": 10, "width": W, "height": H, "bytes": out_file.stat().st_size,
        "derived": True,
    }
    print(f"[fusion:base] terminé en {time.time() - t0:.1f} s -> {out_file.name} ({out_file.stat().st_size / 1048576:.1f} Mo)", flush=True)
    return result


# --------------------------------------------------------------------------- orthomosaïque fine depuis le cache
def _cached_zooms(source_id: str) -> list[int]:
    root = CACHE / "hd-tiles" / source_id
    if not root.is_dir():
        return []
    out = []
    for p in root.iterdir():
        if p.is_dir() and p.name.isdigit():
            out.append(int(p.name))
    return sorted(out, reverse=True)


def _coverage(source_id: str, bbox: tuple[float, float, float, float], z: int) -> tuple[int, int]:
    x0, x1, y0, y1 = bbox_tiles(bbox, z)
    total = (x1 - x0 + 1) * (y1 - y0 + 1)
    folder = CACHE / "hd-tiles" / source_id / str(z)
    present = 0
    for y in range(y0, y1 + 1):
        for x in range(x0, x1 + 1):
            f = folder / f"{x}_{y}.jpg"
            if f.exists() and f.stat().st_size > 100:
                present += 1
    return present, total


def _pick_zoom(bbox: tuple[float, float, float, float], sources: list[str], requested: int | None, max_tiles: int, min_cov: float) -> int:
    def choose_for(src: str, cap: int) -> int | None:
        for z in _cached_zooms(src):
            if z > cap:
                continue
            x0, x1, y0, y1 = bbox_tiles(bbox, z)
            total = (x1 - x0 + 1) * (y1 - y0 + 1)
            if total > max_tiles:
                continue
            present, _ = _coverage(src, bbox, z)
            if present / max(1, total) >= min_cov:
                return z
        return None

    if requested is not None:
        x0, x1, y0, y1 = bbox_tiles(bbox, requested)
        total = (x1 - x0 + 1) * (y1 - y0 + 1)
        if total > max_tiles:
            raise RuntimeError(f"bbox trop grande à z{requested} : {total} tuiles > {max_tiles} (--max-tiles) ; réduisez l'emprise ou le zoom")
        return requested
    best = None
    for src in sources:
        z = choose_for(src, 19)
        if z is not None and (best is None or z > best):
            best = z
    if best is None:
        raise RuntimeError("aucune tuile HD en cache pour cette emprise (voir cache/hd-tiles) ; ajustez --bbox/--sources ou visitez la zone dans l'application")
    return best


def _blank_tile(arr: np.ndarray) -> bool:
    if arr.ndim != 3 or arr.shape[:2] != (256, 256):
        return True
    small = arr[::4, ::4].astype(np.float32)
    luma = _luma(small)
    return bool(luma.max() < 0.02 or (luma.mean() > 0.97 and luma.std() < 0.015))


def _load_source_mosaic(source_id: str, z_out: int, x0: int, x1: int, y0: int, y1: int,
                        vignette_strength: float = 1.0) -> dict | None:
    """Assemble les tuiles en cache d'une source à son meilleur zoom ≤ z_out et les rééchantillonne sur la grille de sortie."""
    zooms = [z for z in _cached_zooms(source_id) if z <= z_out]
    chosen = None
    info = None
    for z in zooms:
        delta = z_out - z
        sx0 = x0 >> delta
        sx1 = x1 >> delta
        sy0 = y0 >> delta
        sy1 = y1 >> delta
        total = (sx1 - sx0 + 1) * (sy1 - sy0 + 1)
        folder = CACHE / "hd-tiles" / source_id / str(z)
        present = sum(1 for yy in range(sy0, sy1 + 1) for xx in range(sx0, sx1 + 1) if (folder / f"{xx}_{yy}.jpg").exists())
        cov = present / max(1, total)
        if present > 0:
            info = (z, sx0, sx1, sy0, sy1, folder, total, present, cov)
            if cov >= 0.3:
                chosen = info
                break
            if chosen is None:
                chosen = info
    if chosen is None or info is None:
        return None
    z_s, sx0, sx1, sy0, sy1, folder, total, present, cov = chosen
    sw, sh = (sx1 - sx0 + 1) * 256, (sy1 - sy0 + 1) * 256
    mosaic = np.zeros((sh, sw, 3), np.uint8)
    mask = np.zeros((sh, sw), np.float32)
    # Traitement par tuile : détection de vide + estimation/correction du vignettage radial.
    vig_ds: list[float] = []
    vig_corrected = 0
    for iy, yy in enumerate(range(sy0, sy1 + 1)):
        for ix, xx in enumerate(range(sx0, sx1 + 1)):
            f = folder / f"{xx}_{yy}.jpg"
            if not f.exists() or f.stat().st_size <= 100:
                continue
            try:
                arr = np.asarray(Image.open(f).convert("RGB"))
            except Exception:  # noqa: BLE001
                continue
            if arr.shape[:2] != (256, 256) or _blank_tile(arr):
                continue
            vig = estimate_vignetting(arr)
            vig_ds.append(vig["d"])
            if vig["corrected"] and vignette_strength > 0:
                arr = apply_vignetting(arr, vig.get("appliedD", vig["d"]), vignette_strength * 0.85)
                vig_corrected += 1
            mosaic[iy * 256:(iy + 1) * 256, ix * 256:(ix + 1) * 256] = arr
            mask[iy * 256:(iy + 1) * 256, ix * 256:(ix + 1) * 256] = 1.0
    if mask.sum() < 256 * 256 * 0.05:
        return None
    # Recadrage/rééchantillonnage exact sur la grille de sortie (tuiles Web Mercator gigognes).
    delta = z_out - z_s
    W_out, H_out = (x1 - x0 + 1) * 256, (y1 - y0 + 1) * 256
    if delta == 0:
        rgb_out = mosaic
        mask_out = mask
    else:
        scale = float(1 << delta)
        ox = (x0 - sx0 * (1 << delta)) * 256.0 / scale
        oy = (y0 - sy0 * (1 << delta)) * 256.0 / scale
        box = (ox, oy, ox + W_out / scale, oy + H_out / scale)
        rgb_out = np.asarray(Image.fromarray(mosaic).resize((W_out, H_out), Image.Resampling.LANCZOS, box=box))
        mask_out = np.asarray(Image.fromarray((mask * 255).astype(np.uint8)).resize((W_out, H_out), Image.Resampling.BILINEAR, box=box), dtype=np.float32) / 255.0
    # Correction de vignettage résiduelle à l'échelle de la source (moyenne) : les tuiles fournisseur sont déjà
    # égalisées, on n'applique que si la statistique est significative (d < -0.04), sinon on cappe l'effet.
    return {
        "id": source_id, "zoom": z_s, "rgb": rgb_out, "mask": np.clip(mask_out, 0.0, 1.0),
        "tiles_total": total, "tiles_present": present, "coverage": float(np.clip(mask_out, 0, 1).mean()),
        "vignetting": {
            "tilesAnalyzed": len(vig_ds), "tilesCorrected": vig_corrected,
            "medianD": float(np.median(vig_ds)) if vig_ds else 0.0,
            "meanD": float(np.mean(vig_ds)) if vig_ds else 0.0,
            "minD": float(np.min(vig_ds)) if vig_ds else 0.0,
            "strength": round(vignette_strength * 0.85, 2),
            "applied": vig_corrected,
        },
        "tileCovRatio": present / max(1, total),
    }


def build_ortho(args: argparse.Namespace) -> dict:
    t0 = time.time()
    bbox = tuple(float(v) for v in args.bbox.split(","))
    if len(bbox) != 4 or not (bbox[0] < bbox[2] and bbox[1] < bbox[3]):
        raise SystemExit("--bbox doit être O,S,E,N avec O<E et S<N")
    if args.sources:
        sources = [s.strip() for s in args.sources.split(",") if s.strip()]
    else:
        if args.use_google:
            sources = ["google", "esri", "s2cloudless-2025", "s2cloudless-2020"]
        else:
            # Google est opt-in local : on ne l'utilise que si explicitement demandé.
            sources = ["esri", "s2cloudless-2025", "s2cloudless-2020"]
    sources = [s for s in sources if s in PRIORITY_ORTHO]
    if not sources:
        raise SystemExit("aucune source valide (google, esri, s2cloudless-2025, s2cloudless-2020)")
    z_out = _pick_zoom(bbox, sources, args.zoom, args.max_tiles, args.min_coverage)
    x0, x1, y0, y1 = bbox_tiles(bbox, z_out)
    W, H = (x1 - x0 + 1) * 256, (y1 - y0 + 1) * 256
    if W * H > 64_000_000:
        raise SystemExit(f"sortie trop grande ({W}×{H} px) : réduisez le zoom/emprise")
    print(f"[fusion:ortho] z{z_out}, grille {x1-x0+1}×{y1-y0+1} tuiles ({W}×{H} px), sources demandées : {', '.join(sources)}", flush=True)
    layers: list[dict] = []
    for sid in sources:
        layer = _load_source_mosaic(sid, z_out, x0, x1, y0, y1, vignette_strength=args.vignette_strength)
        if layer is None:
            print(f"[fusion:ortho] {sid} : aucune tuile en cache pour cette emprise — ignorée", flush=True)
            continue
        layers.append(layer)
        v = layer["vignetting"]
        print(f"[fusion:ortho] {sid} : z{layer['zoom']}, couverture {layer['coverage']*100:.0f}%, vignettage corrigé {v['tilesCorrected']}/{v['tilesAnalyzed']} tuiles (d médian {v['medianD']:+.3f})", flush=True)
    if not layers:
        raise SystemExit("aucune tuile exploitable trouvée")
    # Référence : première source demandée avec couverture suffisante (sinon la plus couverte).
    ref = next((l for l in layers if l["coverage"] >= 0.25), max(layers, key=lambda l: l["coverage"]))
    ref_gray = _luma(ref["rgb"].astype(np.float32) / 255.0)
    # 1) Recalage résiduel des autres sources sur la référence par corrélation de phase.
    align_report = []
    for layer in layers:
        if layer is ref:
            layer["alignment"] = {"dx": 0.0, "dy": 0.0, "confidence": 0.0, "applied": False, "reference": True}
            align_report.append({"id": layer["id"], **layer["alignment"]})
            continue
        overlap = (ref["mask"] > 0.5) & (layer["mask"] > 0.5)
        overlap_ratio = float(overlap.mean())
        if overlap_ratio > 0.05 and layer["coverage"] > 0.08:
            f = max(1, int(math.ceil(max(W, H) / 1024)))
            rg = ref_gray[::f, ::f]
            lg = _luma(layer["rgb"].astype(np.float32) / 255.0)[::f, ::f]
            ov = overlap[::f, ::f]
            # masquer les zones sans recouvrement en les ramenant à la moyenne
            rg_m = np.where(ov, rg, float(rg[ov].mean()) if ov.any() else 0.0)
            lg_m = np.where(ov, lg, float(lg[ov].mean()) if ov.any() else 0.0)
            est = phase_shift(rg_m, lg_m, max_shift=max(4, max(4, 24 // f)))
            dx, dy = est["dx"] * f, est["dy"] * f
            applied = bool(est["confidence"] > 4.5 and 0.08 < max(abs(dx), abs(dy)) <= 16.0)
            if applied:
                layer["rgb"] = np.clip(nd_shift(layer["rgb"].astype(np.float32), shift=(dy, dx, 0), order=1, mode="nearest"), 0, 255).astype(np.uint8)
                layer["mask"] = np.clip(nd_shift(layer["mask"].astype(np.float32), shift=(dy, dx), order=1, mode="nearest"), 0.0, 1.0)
            layer["alignment"] = {"dx": round(float(dx), 2), "dy": round(float(dy), 2), "confidence": round(float(est["confidence"]), 2), "applied": applied, "overlap": round(overlap_ratio, 3), "reference": False}
        else:
            layer["alignment"] = {"dx": 0.0, "dy": 0.0, "confidence": 0.0, "applied": False, "overlap": round(overlap_ratio, 3), "reference": False}
        align_report.append({"id": layer["id"], **layer["alignment"]})
        print(f"[fusion:ortho] {layer['id']} recalage : dx={layer['alignment']['dx']:+.2f}px dy={layer['alignment']['dy']:+.2f}px (confiance {layer['alignment']['confidence']:.1f}, {'appliqué' if layer['alignment']['applied'] else 'non appliqué'})", flush=True)
    # 2) Harmonisation colorimétrique sur la référence dans le recouvrement.
    for layer in layers:
        if layer is ref:
            layer["color"] = {"gain": [1.0, 1.0, 1.0], "offset": [0.0, 0.0, 0.0], "overlap": 1.0}
            continue
        ov = ((ref["mask"] > 0.5) & (layer["mask"] > 0.5)).astype(np.float32)
        corr = estimate_color(layer["rgb"], ref["rgb"], ov)
        layer["color"] = corr
        layer["rgb"] = apply_color(layer["rgb"], corr)
        print(f"[fusion:ortho] {layer['id']} couleur : gain {[round(g, 2) for g in corr['gain']]}, offset {[round(o, 1) for o in corr['offset']]}", flush=True)
    # 3) Masques nuages + netteté, sélection de la meilleure source par pixel et raccords fondus.
    chosen = np.full((H, W), -1, np.int16)
    best_score = np.full((H, W), -1.0, np.float32)
    for i, layer in enumerate(layers):
        arr = layer["rgb"].astype(np.float32) / 255.0
        cloud = cloud_penalty(layer["rgb"])
        sharp = sharpness_map(layer["rgb"])
        valid = layer["mask"] > 0.35
        clean = np.clip(1.0 - 0.92 * cloud, 0.02, 1.0)
        prio = float(PRIORITY_ORTHO.get(layer["id"], 0.7))
        sharp_rel = np.clip(sharp / (float(sharp[valid].mean()) + 1e-5), 0.0, 2.0)
        score = ((prio ** 3) * clean * (0.85 + 0.15 * sharp_rel)).astype(np.float32)
        score = np.where(valid, score, -1.0)
        upd = score > best_score
        chosen[upd] = i
        best_score[upd] = score[upd]
        layer["cloud"] = cloud
        layer["cloudFraction"] = float(np.clip(cloud[valid], 0.0, 1.0).mean()) if valid.any() else 0.0
        layer["score"] = score
        layer["_arr"] = arr
    # fallback : pixels non attribués -> source avec le masque le plus fort
    unassigned = chosen < 0
    if unassigned.any():
        best_mask = np.zeros((H, W), np.float32)
        for i, layer in enumerate(layers):
            upd = unassigned & (layer["mask"] > best_mask)
            chosen[upd] = i
            best_mask[upd] = layer["mask"][upd]
    # poids doux : indicateurs lissés (sigma ~7 px) pour fondre les raccords entre sources
    sigma = max(2.0, min(W, H) * 0.0025)
    total = np.zeros((H, W), np.float32)
    for i, layer in enumerate(layers):
        ind = ((chosen == i) & (layer["mask"] > 0.2)).astype(np.float32)
        w = gaussian_filter(ind, sigma)
        w *= np.clip(layer["mask"], 0.0, 1.0)
        layer["_w"] = w
        total += w
    total = np.maximum(total, 1e-6)
    out = np.zeros((H, W, 3), np.float32)
    for i, layer in enumerate(layers):
        w = layer["_w"] / total
        layer["share"] = float(((chosen == i) & (layer["mask"] > 0.2)).mean())
        out += layer["_arr"] * 255.0 * w[..., None]
        del layer["_arr"], layer["_w"], layer["score"], layer["cloud"]
    fused_full = np.clip(out, 0, 255).astype(np.uint8)
    del out
    # 4) Découpe exacte sur la bbox demandée (coordonnées Web Mercator).
    fx0 = (bbox[0] + 180.0) / 360.0 * (2 ** z_out) * 256.0 - x0 * 256.0
    fx1 = (bbox[2] + 180.0) / 360.0 * (2 ** z_out) * 256.0 - x0 * 256.0
    fy0 = mercator_pixel(bbox[3], z_out) - y0 * 256.0
    fy1 = mercator_pixel(bbox[1], z_out) - y0 * 256.0
    cw = max(1, int(round(fx1 - fx0)))
    ch = max(1, int(round(fy1 - fy0)))
    xs = fx0 + np.arange(cw, dtype=np.float32)
    ys = fy0 + np.arange(ch, dtype=np.float32)
    ygrid, xgrid = np.meshgrid(ys, xs, indexing="ij")
    crop = np.empty((ch, cw, 3), np.uint8)
    for c in range(3):
        crop[..., c] = np.clip(map_coordinates(fused_full[..., c].astype(np.float32), [ygrid, xgrid], order=1, mode="nearest"), 0, 255).astype(np.uint8)
    # 5) Projection de sortie : Web Mercator (défaut) ou géographique EPSG:4326.
    projection = args.projection.lower()
    if projection in ("epsg4326", "4326", "geo", "equirect"):
        W_out = cw
        H_out = max(1, int(round(cw * (bbox[3] - bbox[1]) / max(1e-9, bbox[2] - bbox[0]))))
        out_rgb = np.empty((H_out, W_out, 3), np.uint8)
        # pour chaque pixel géographique, retrouver la position Web Mercator dans le crop
        lons = bbox[0] + (np.arange(W_out, dtype=np.float32) + 0.5) / W_out * (bbox[2] - bbox[0])
        lats = bbox[3] - (np.arange(H_out, dtype=np.float32) + 0.5) / H_out * (bbox[3] - bbox[1])
        mx = (lons + 180.0) / 360.0 * (2 ** z_out) * 256.0 - x0 * 256.0 - fx0
        my = np.array([mercator_pixel(float(la), z_out) for la in lats], dtype=np.float32) - y0 * 256.0 - fy0
        mygrid, mxgrid = np.meshgrid(my, mx, indexing="ij")
        for c in range(3):
            out_rgb[..., c] = np.clip(map_coordinates(crop[..., c].astype(np.float32), [mygrid, mxgrid], order=1, mode="nearest"), 0, 255).astype(np.uint8)
        proj_name = "EPSG:4326"
        world = {
            "A": (bbox[2] - bbox[0]) / W_out, "D": 0.0, "B": 0.0, "E": -(bbox[3] - bbox[1]) / H_out,
            "C": bbox[0] + (bbox[2] - bbox[0]) / W_out / 2.0, "F": bbox[3] - (bbox[3] - bbox[1]) / H_out / 2.0,
        }
    else:
        out_rgb = crop
        xmin, ymax = world_xy(bbox[0], bbox[3])
        xmax, ymin = world_xy(bbox[2], bbox[1])
        proj_name = "EPSG:3857"
        world = {
            "A": (xmax - xmin) / cw, "D": 0.0, "B": 0.0, "E": -(ymax - ymin) / ch,
            "C": xmin + (xmax - xmin) / cw / 2.0, "F": ymax - (ymax - ymin) / ch / 2.0,
        }
    # 6) Écriture des fichiers (JPEG + worldfile + métadonnées JSON).
    name = args.name or time.strftime("ortho-%Y%m%d-%H%M%S")
    out_arg = args.out or str(DATA / "ortho" / f"{name}.jpg")
    out_path = Path(out_arg)
    if not out_path.is_absolute():
        out_path = (ROOT / out_path).resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(out_rgb).save(out_path, "JPEG", quality=92, optimize=True, progressive=False, subsampling=1)
    wf = out_path.with_suffix(".jgw")
    wf.write_text("\n".join(f"{world[k]:.10f}" for k in ["A", "D", "B", "E", "C", "F"]) + "\n", encoding="utf-8")
    sizes = [layer["tiles_present"] for layer in layers]
    meta = {
        "name": name,
        "file": out_path.name,
        "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "projection": proj_name,
        "bboxWgs84": {"west": bbox[0], "south": bbox[1], "east": bbox[2], "north": bbox[3]},
        "width": int(out_rgb.shape[1]), "height": int(out_rgb.shape[0]),
        "zoom": z_out,
        "tileGrid": {"x0": x0, "x1": x1, "y0": y0, "y1": y1},
        "worldFile": {k: world[k] for k in ["A", "D", "B", "E", "C", "F"]},
        "reference": ref["id"],
        "sources": [
            {
                "id": layer["id"], "zoom": layer["zoom"], "tilesPresent": layer["tiles_present"],
                "tilesTotal": layer["tiles_total"], "coverage": round(layer["coverage"], 3),
                "share": round(layer.get("share", 0.0), 3), "cloudMean": round(layer.get("cloudFraction", 0.0), 4), "alignment": layer["alignment"],
                "color": layer["color"], "vignetting": layer["vignetting"],
            }
            for layer in layers
        ],
        "algorithm": "vignettage radial par tuile (ajustement robuste log-luminance plan + r², correction 1/(1+d·r²)), recalage sous-pixel par corrélation de phase, harmonisation couleur p10/p50/p90, remplacement des zones nuageuses/manquantes avec poids lissés, rééchantillonnage Lanczos sur grille Web Mercator",
        "cameraAngles": "non fournis par les tuiles orthorectifiées (aucune pose/RPC) : seules les corrections empiriques ci-dessus sont estimées ; la projection de sortie est choisie/adaptée (EPSG:3857 ou EPSG:4326)",
        "attribution": "Fusion locale HyperMap : " + " ; ".join(PROVIDER_LABEL.get(l["id"], l["id"]) for l in layers),
        "licenseNote": "Données dérivées locales (data/ortho, cache/hd-tiles/fusion, ignorés par Git). Elles héritent des licences des sources utilisées : EOX Sentinel-2 cloudless CC BY-NC-SA 4.0 (non commercial), Google Satellite usage local non redistribuable, Esri/NASA/USGS selon attribution.",
        "durationSeconds": round(time.time() - t0, 1),
    }
    meta_path = out_path.with_suffix(".json")
    meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    published = None
    if args.publish:
        pdir = CACHE / "hd-tiles" / "fusion" / str(z_out)
        ensure_dir(pdir)
        n_pub = 0
        for iy, yy in enumerate(range(y0, y1 + 1)):
            for ix, xx in enumerate(range(x0, x1 + 1)):
                tile = fused_full[iy * 256:(iy + 1) * 256, ix * 256:(ix + 1) * 256]
                if tile.size == 0 or float(tile.std()) < 0.5:
                    continue
                Image.fromarray(tile).save(pdir / f"{xx}_{yy}.jpg", "JPEG", quality=90, optimize=True, subsampling=1)
                n_pub += 1
        published = {"zoom": z_out, "tiles": n_pub, "dir": str(pdir)}
        pub_meta_file = CACHE / "hd-tiles" / "fusion" / "published.json"
        try:
            prev = json.loads(pub_meta_file.read_text(encoding="utf-8")) if pub_meta_file.exists() else {}
        except Exception:  # noqa: BLE001
            prev = {}
        entries = prev.get("entries", []) if isinstance(prev, dict) else []
        entries = [e for e in entries if not (e.get("zoom") == z_out and e.get("name") == name)]
        entries.append({"name": name, "zoom": z_out, "bbox": meta["bboxWgs84"], "tiles": n_pub, "sources": [l["id"] for l in layers], "at": meta["createdAt"]})
        pub_meta_file.write_text(json.dumps({"entries": entries}, ensure_ascii=False, indent=2), encoding="utf-8")
        meta["published"] = published
        meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[fusion:ortho] {out_rgb.shape[1]}×{out_rgb.shape[0]} {proj_name} -> {out_path} ({out_path.stat().st_size / 1048576:.1f} Mo) + {wf.name} + {meta_path.name}" + (f" ; {published['tiles']} tuiles publiées dans cache/hd-tiles/fusion/z{z_out}" if published else ""), flush=True)
    return meta


# --------------------------------------------------------------------------- autotest
def selftest() -> None:
    rng = np.random.default_rng(7)
    yy, xx = np.mgrid[0:128, 0:128].astype(np.float32)
    base = 150.0 + 35.0 * np.sin(xx / 9.0) * np.cos(yy / 11.0) + 20.0 * rng.standard_normal((128, 128))
    base_img = np.clip(np.stack([base, base, base], axis=2), 0, 255).astype(np.uint8)
    # gradient planaire + vignettage d = -0.28 aux coins
    xn = (xx / 127.0) * 2.0 - 1.0
    yn = (yy / 127.0) * 2.0 - 1.0
    r2 = np.clip((xn * xn + yn * yn) / 2.0, 0.0, 1.0)
    vig = base_img.astype(np.float32) * (1.0 - 0.28 * r2)[..., None]
    vig_img = np.clip(vig, 0, 255).astype(np.uint8)
    est = estimate_vignetting(vig_img)
    assert est["corrected"] and abs(est["d"] + 0.275) < 0.07, f"vignettage mal estimé : {est}"
    corr = apply_vignetting(vig_img, est["d"]).astype(np.float32)
    center = float(corr[54:74, 54:74].mean())
    corners = float(np.mean([corr[:12, :12].mean(), corr[:12, -12:].mean(), corr[-12:, :12].mean(), corr[-12:, -12:].mean()]))
    before = float(vig_img[54:74, 54:74].mean())
    before_corners = float(np.mean([vig_img[:12, :12].mean(), vig_img[:12, -12:].mean(), vig_img[-12:, :12].mean(), vig_img[-12:, -12:].mean()]))
    assert abs(corners / center - 1.0) < abs(before_corners / before - 1.0), "correction de vignettage insuffisante"
    # recalage : motif décalé de (+4, -3) px
    ref = np.zeros((96, 96), np.float32)
    ref[25:45, 30:60] = 1.0
    ref[60:72, 15:45] = 0.6
    mov = nd_shift(ref, shift=(-3.0, 4.0), order=1, mode="constant")
    sh = phase_shift(ref, mov, max_shift=20)
    assert abs(sh["dx"] + 4.0) < 0.6 and abs(sh["dy"] - 3.0) < 0.6, f"recalage inattendu : {sh} (attendu dx≈-4, dy≈+3 à appliquer à mov)"
    # harmonisation couleur
    src = np.clip(base_img.astype(np.float32) * np.array([0.8, 1.1, 1.2]) + 5, 0, 255).astype(np.uint8)
    c = estimate_color(src, base_img, np.ones((128, 128), np.float32))
    fixed = apply_color(src, c)
    err = float(np.abs(fixed.astype(np.float32) - base_img.astype(np.float32)).mean())
    assert err < 16.0, f"harmonisation couleur insuffisante : erreur moyenne {err}"
    print(f"selftest OK — vignettage d={est['d']:+.3f}, recalage dx={sh['dx']:+.2f}/dy={sh['dy']:+.2f}, couleur erreur={err:.1f}/255")


def main() -> None:
    if "--selftest" in sys.argv:
        selftest()
        return
    parser = argparse.ArgumentParser(description="Fusion multi-sources d'imagerie HyperMap")
    sub = parser.add_subparsers(dest="mode", required=True)
    sub.add_parser("base", help="Fusionne les mosaïques de base en imagery-fusion.jpg")
    p = sub.add_parser("ortho", help="Assemble une orthomosaïque fine depuis les tuiles HD en cache")
    p.add_argument("--bbox", required=True, help="O,S,E,N en degrés WGS84")
    p.add_argument("--zoom", type=int, default=None, help="zoom Web Mercator de sortie (défaut : auto)")
    p.add_argument("--sources", default="", help="liste ordonnée : google,esri,s2cloudless-2025,s2cloudless-2020")
    p.add_argument("--use-google", action="store_true", help="inclure Google en priorité si des tuiles locales existent (opt-in local)")
    p.add_argument("--name", default=None)
    p.add_argument("--out", default=None, help="chemin de sortie .jpg (défaut data/ortho/<name>.jpg)")
    p.add_argument("--publish", action="store_true", help="publier les tuiles fusionnées dans cache/hd-tiles/fusion/<z>/ (source HD fusion)")
    p.add_argument("--projection", default="epsg3857", choices=["epsg3857", "epsg4326"], help="projection du bitmap de sortie")
    p.add_argument("--max-tiles", type=int, default=256)
    p.add_argument("--min-coverage", type=float, default=0.35)
    p.add_argument("--vignette-strength", type=float, default=1.0)
    args = parser.parse_args()
    if args.mode == "base":
        build_fusion_base()
    elif args.mode == "ortho":
        if args.zoom is not None and (args.zoom < 0 or args.zoom > 20):
            raise SystemExit("--zoom doit être entre 0 et 20")
        if args.zoom is not None and args.zoom > 19 and args.publish:
            print("[fusion:ortho] attention : la source HD fusion de l'application est plafonnée à z19 ; les tuiles z20 publiées ne seront pas lues", flush=True)
        meta = build_ortho(args)
        print(json.dumps({"file": meta["file"], "projection": meta["projection"], "size": [meta["width"], meta["height"]], "sources": [s["id"] for s in meta["sources"]]}, ensure_ascii=False))


if __name__ == "__main__":
    main()
