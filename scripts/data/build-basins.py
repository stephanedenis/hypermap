#!/usr/bin/env python3
"""Découpe les polygones HydroBASINS (niveau 6) à l'emprise de la carte.

Sortie intermédiaire : data/cache/basins.geojson (coordonnées u,v dans [0,1]).
Le pack binaire final est produit par scripts/pack-basins.mjs.
"""
from __future__ import annotations

import glob
import json
import sys
import urllib.request
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import CACHE, DATA, ensure_dir, load_region

BASE = "https://data.hydrosheds.org/file/HydroBASINS/standard/hybas_na_lev{level:02d}_v1c.zip"


def download(level: int) -> Path:
    out_dir = CACHE / "hydrobasins"
    ensure_dir(out_dir)
    zip_path = out_dir / f"hybas_na_lev{level:02d}_v1c.zip"
    extract_dir = out_dir / f"na_lev{level:02d}"
    if not zip_path.exists() or zip_path.stat().st_size < 10000:
        req = urllib.request.Request(BASE.format(level=level), headers={"User-Agent": "Mozilla/5.0 hypermap-data-builder"})
        with urllib.request.urlopen(req, timeout=180) as r:
            zip_path.write_bytes(r.read())
    if not extract_dir.exists() or not list(extract_dir.glob("*.shp")):
        ensure_dir(extract_dir)
        with zipfile.ZipFile(zip_path) as z:
            z.extractall(extract_dir)
    return Path(glob.glob(str(extract_dir / "*.shp"))[0])


def ring_area(ring):
    a = 0.0
    for i in range(len(ring)):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % len(ring)]
        a += x1 * y2 - x2 * y1
    return a / 2.0


def clip_ring_unit(ring):
    """Sutherland-Hodgman contre [0,1]x[0,1]."""
    def clip(poly, inside, intersect):
        if not poly:
            return []
        out = []
        prev = poly[-1]
        prev_in = inside(prev)
        for cur in poly:
            cur_in = inside(cur)
            if cur_in:
                if not prev_in:
                    out.append(intersect(prev, cur))
                out.append(cur)
            elif prev_in:
                out.append(intersect(prev, cur))
            prev, prev_in = cur, cur_in
        return out

    def ix(xc):
        return lambda a, b: (xc, a[1] + (b[1] - a[1]) * (xc - a[0]) / (b[0] - a[0]))
    def iy(yc):
        return lambda a, b: (a[0] + (b[0] - a[0]) * (yc - a[1]) / (b[1] - a[1]), yc)

    poly = list(ring)
    for inside, inter in [
        (lambda p: p[0] >= 0, ix(0.0)), (lambda p: p[0] <= 1, ix(1.0)),
        (lambda p: p[1] >= 0, iy(0.0)), (lambda p: p[1] <= 1, iy(1.0)),
    ]:
        poly = clip(poly, inside, inter)
        if not poly:
            return []
    return poly



def rasterize_colors(features, region):
    """Texture RGBA des couleurs de bassins, drapée par le shader du terrain (ligne 0 = sud)."""
    from PIL import Image, ImageDraw
    W, H = int(region["basins"].get("textureWidth", 4096)), int(region["basins"].get("textureHeight", 2048))
    palette = json.load(open(Path(__file__).resolve().parents[2] / "config" / "basins-palette.json", encoding="utf-8"))
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ordered = sorted(features, key=lambda f: f["properties"]["hybas_id"])
    for idx, feat in enumerate(ordered):
        hexcol = palette[idx % len(palette)].lstrip("#")
        col = (int(hexcol[0:2], 16), int(hexcol[2:4], 16), int(hexcol[4:6], 16), 255)
        # Un masque par bassin pour gérer proprement les trous (îles, enclaves).
        mask = Image.new("L", (W, H), 0)
        draw = ImageDraw.Draw(mask)
        for poly in feat["geometry"]["coordinates"]:
            outer = [(float(u) * W, (1.0 - float(v)) * H) for u, v in poly[0]]
            if len(outer) >= 3:
                draw.polygon(outer, fill=255)
            for hole in poly[1:]:
                hp = [(float(u) * W, (1.0 - float(v)) * H) for u, v in hole]
                if len(hp) >= 3:
                    draw.polygon(hp, fill=0)
        img.paste(col, (0, 0), mask)
    # WebGL : la première ligne téléchargée correspond à v=0 (sud).
    img = img.transpose(Image.Transpose.FLIP_TOP_BOTTOM)
    out = DATA / "basins" / "basin-colors.png"
    ensure_dir(out.parent)
    img.save(out, optimize=True)
    print(f"Texture des bassins: {out} ({W}x{H}, {out.stat().st_size / 1024:.0f} Ko)")


def main() -> None:
    import shapefile  # pyshp

    region = load_region()
    b = region["bbox"]
    level = int(region["basins"].get("level", 6))
    shp = download(level)
    reader = shapefile.Reader(str(shp))
    fields = [f[0] for f in reader.fields[1:]]
    features = []
    for sr in reader.iterShapeRecords():
        bb = sr.shape.bbox
        if bb[2] < b["west"] or bb[0] > b["east"] or bb[3] < b["south"] or bb[1] > b["north"]:
            continue
        rec = dict(zip(fields, sr.record))
        pts = sr.shape.points
        parts = list(sr.shape.parts) + [len(pts)]
        rings = []
        for i in range(len(parts) - 1):
            ring = []
            for lon, lat in pts[parts[i]:parts[i + 1]]:
                u = (lon - b["west"]) / (b["east"] - b["west"])
                v = (lat - b["south"]) / (b["north"] - b["south"])
                ring.append((u, v))
            if len(ring) >= 3:
                rings.append(ring)
        if not rings:
            continue
        # Le plus grand anneau donne le signe des extérieurs (sens horaire dans les shapefiles).
        largest = max(rings, key=lambda r: abs(ring_area(r)))
        outer_sign = 1 if ring_area(largest) >= 0 else -1
        polys = []
        cur = None
        for ring in rings:
            if (ring_area(ring) >= 0) == (outer_sign >= 0):
                cur = {"outer": ring, "holes": []}
                polys.append(cur)
            elif cur is not None:
                cur["holes"].append(ring)
        out_polys = []
        for poly in polys:
            outer = clip_ring_unit(poly["outer"])
            if len(outer) < 3:
                continue
            holes = [h for h in (clip_ring_unit(hr) for hr in poly["holes"]) if len(h) >= 3]
            out_polys.append([outer] + holes)
        if not out_polys:
            continue
        features.append({
            "type": "Feature",
            "properties": {
                "hybas_id": int(rec["HYBAS_ID"]), "main_bas": int(rec["MAIN_BAS"]),
                "sub_area": float(rec["SUB_AREA"]), "up_area": float(rec["UP_AREA"]),
                "order": int(rec["ORDER"]), "pfaf_id": int(rec["PFAF_ID"]),
                "coast": int(rec["COAST"]), "endo": int(rec["ENDO"]),
            },
            "geometry": {"type": "MultiPolygon", "coordinates": out_polys},
        })

    out = {"type": "FeatureCollection", "features": features, "source": "HydroBASINS level %d (WWF/HydroSHEDS v1c)" % level}
    ensure_dir(CACHE)
    with open(CACHE / "basins.geojson", "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False)
    print(f"Bassins: {len(features)} polygones HydroBASINS niveau {level} découpés -> data/cache/basins.geojson")
    rasterize_colors(features, region)
    # Liste lisible pour constituer config/basins-names.json
    for feat in sorted(features, key=lambda x: -x["properties"]["sub_area"]):
        outer = feat["geometry"]["coordinates"][0][0]
        cu = sum(p[0] for p in outer) / len(outer)
        cv = sum(p[1] for p in outer) / len(outer)
        lon = b["west"] + cu * (b["east"] - b["west"])
        lat = b["south"] + cv * (b["north"] - b["south"])
        pr = feat["properties"]
        print(f"{pr['hybas_id']} main={pr['main_bas']} area={pr['sub_area']:.0f}km2 centre=({lon:.2f},{lat:.2f})")


if __name__ == "__main__":
    main()
