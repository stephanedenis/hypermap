#!/usr/bin/env python3
"""Construit les données « Territoire, santé & socio-économique » (locales, data/ ignoré par Git).

Sources ouvertes :
  - Hôpitaux : OpenStreetMap via Overpass (amenity=hospital / healthcare=hospital), ODbL 1.0 ;
  - Découpages administratifs : MERN Québec, SDA 1/100 000 (régions, MRC, municipalités), licence ouverte Québec ;
  - Socio-économique : Répertoire des municipalités (MAMH, population/superficie/site) + Profil financier
    2024-2025 (MAMH : RFU, évaluations, ratios) ;
  - Écoles et indice de défavorisation : MEQ/INSPQ 2025-2026 (IMSE, SFR, rangs déciles) — optionnel.
Sorties : data/territory/{hospitals,admin-boundaries,socio,schools,meta}.json.
"""
from __future__ import annotations

import csv
import json
import math
import os
import time
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

import shapefile

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "data" / "territory"
CACHE = ROOT / "cache" / "territory"
UA = {"User-Agent": "hypermap/0.1 (+https://github.com/stephanedenis/hypermap)"}
REGION_BBOX = (-80.5, 43.5, -62.0, 51.0)
SDA_ZIP = CACHE / "SDA_100k.zip"
INDDEF_ZIP = CACHE / "inddef.zip"


def http_get(url: str, timeout: int = 120) -> bytes:
    return urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout).read()


def ensure_file(url: str, path: Path, timeout: int = 240) -> None:
    if path.exists() and path.stat().st_size > 1000:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    print(f"[territory] téléchargement {path.name}…", flush=True)
    path.write_bytes(http_get(url, timeout=timeout))


def fetch_hospitals() -> dict:
    raw_path = CACHE / "hospitals-osm.json"
    if not raw_path.exists():
        q = '''[out:json][timeout:90];
(
  node["amenity"="hospital"](43.5,-80.5,51.0,-62.0);
  way["amenity"="hospital"](43.5,-80.5,51.0,-62.0);
  relation["amenity"="hospital"](43.5,-80.5,51.0,-62.0);
  node["healthcare"="hospital"](43.5,-80.5,51.0,-62.0);
  way["healthcare"="hospital"](43.5,-80.5,51.0,-62.0);
  relation["healthcare"="hospital"](43.5,-80.5,51.0,-62.0);
);
out center tags;'''
        data = urllib.parse.urlencode({"data": q}).encode()
        print("[territory] requête Overpass hôpitaux…", flush=True)
        raw = urllib.request.urlopen(urllib.request.Request("https://overpass-api.de/api/interpreter", data=data, headers=UA), timeout=120).read()
        raw_path.write_bytes(raw)
    j = json.loads(raw_path.read_text(encoding="utf-8"))
    out, seen = [], set()
    for e in j.get("elements", []):
        tags = e.get("tags") or {}
        lat = e.get("lat") if e.get("lat") is not None else (e.get("center") or {}).get("lat")
        lon = e.get("lon") if e.get("lon") is not None else (e.get("center") or {}).get("lon")
        if lat is None or lon is None:
            continue
        name = (tags.get("name") or tags.get("official_name") or "").strip()
        if not name:
            continue
        key = (round(float(lat), 4), round(float(lon), 4), name.lower())
        if key in seen:
            continue
        seen.add(key)
        addr = " ".join(x for x in [tags.get("addr:housenumber"), tags.get("addr:street"), tags.get("addr:city")] if x)
        out.append({
            "id": f"osm-{e.get('type','node')}-{e.get('id')}",
            "name": name,
            "lat": round(float(lat), 6), "lon": round(float(lon), 6),
            "emergency": str(tags.get("emergency", "")).lower() in ("yes", "true", "1") if tags.get("emergency") else None,
            "operator": tags.get("operator") or "",
            "beds": tags.get("beds") or "",
            "address": addr,
            "city": tags.get("addr:city") or "",
            "phone": tags.get("phone") or tags.get("contact:phone") or "",
            "website": tags.get("website") or tags.get("contact:website") or "",
            "healthcare": tags.get("healthcare") or "",
            "source": "OpenStreetMap (Overpass)",
        })
    out.sort(key=lambda h: h["name"])
    return {
        "version": 1, "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "source": "OpenStreetMap via Overpass API — amenity=hospital / healthcare=hospital",
        "license": "OpenStreetMap, ODbL 1.0 (© OpenStreetMap contributors)",
        "count": len(out), "bboxWgs84": {"west": REGION_BBOX[0], "south": REGION_BBOX[1], "east": REGION_BBOX[2], "north": REGION_BBOX[3]},
        "hospitals": out,
    }


def rdp(points: list[tuple[float, float]], tol: float) -> list[tuple[float, float]]:
    if len(points) <= 3:
        return points
    closed = points[0] == points[-1]
    if closed:
        core = rdp(points[:-1], tol)
        return core + [core[0]]
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        a, b = stack.pop()
        if b <= a + 1:
            continue
        ax, ay = points[a]; bx, by = points[b]
        dx, dy = bx - ax, by - ay
        den = math.hypot(dx, dy) or 1e-12
        maxd, idx = -1.0, -1
        for i in range(a + 1, b):
            px, py = points[i]
            d = abs(dy * (px - ax) - dx * (py - ay)) / den
            if d > maxd:
                maxd, idx = d, i
        if maxd > tol:
            keep[idx] = True
            stack.append((a, idx)); stack.append((idx, b))
    return [p for p, k in zip(points, keep) if k]


def poly_features(reader: shapefile.Reader, tol: float, name_field: str, code_field: str, extra_fields: dict | None = None) -> list[dict]:
    out = []
    w, s, e, n = REGION_BBOX
    for sr in reader.iterShapeRecords():
        sh = sr.shape
        bb = sh.bbox
        if bb[2] < w or bb[0] > e or bb[3] < s or bb[1] > n:
            continue
        rec = sr.record.as_dict()
        name = str(rec.get(name_field, "") or "").strip()
        code = str(rec.get(code_field, "") or "").strip()
        if not name:
            continue
        parts = list(sh.parts) + [len(sh.points)]
        rings = []
        for i in range(len(parts) - 1):
            seg = [(float(px), float(py)) for px, py in sh.points[parts[i]:parts[i + 1]]]
            if len(seg) < 4:
                continue
            simp = rdp(seg, tol)
            if len(simp) < 4:
                continue
            flat = []
            for x, y in simp:
                flat += [round(x, 4), round(y, 4)]
            rings.append(flat)
        if not rings:
            continue
        feat = {"code": code, "name": name, "rings": rings}
        if extra_fields:
            for k, f in extra_fields.items():
                v = rec.get(f)
                if v not in (None, "", " "):
                    feat[k] = str(v).strip()
        out.append(feat)
    return out


def build_admin() -> dict:
    ensure_file("https://diffusion.mern.gouv.qc.ca/Diffusion/RGQ/Vectoriel/Theme/Regional/SDA_100k/SHP/BDAT(adm)_SHP.zip", SDA_ZIP, timeout=300)
    base = CACHE / "sda" / "Bdat" / "SHP"
    shp = base / "munic_s.shp"
    if not shp.exists():
        with zipfile.ZipFile(SDA_ZIP) as z:
            z.extractall(CACHE / "sda")
    regions = poly_features(shapefile.Reader(str(base / "regio_s.shp")), 0.006, "RES_NM_REG", "RES_CO_REG")
    mrcs = poly_features(shapefile.Reader(str(base / "mrc_s.shp")), 0.004, "MRS_NM_MRC", "MRS_CO_MRC", {"region": "MRS_NM_REG", "regionCode": "MRS_CO_REG"})
    munis = poly_features(shapefile.Reader(str(base / "munic_s.shp")), 0.0012, "MUS_NM_MUN", "MUS_CO_GEO", {"mrc": "MUS_NM_MRC", "mrcCode": "MUS_CO_MRC", "region": "MUS_NM_REG", "regionCode": "MUS_CO_REG", "designation": "MUS_DE_IND", "municipalityType": "MUS_CO_DES"})
    return {
        "version": 1, "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "source": "Ministère des Ressources naturelles et des Forêts (MERN) — Découpages administratifs, SDA 1/100 000 (BDAT)",
        "license": "Licence ouverte du gouvernement du Québec — attribution requise (© Gouvernement du Québec)",
        "attribution": "© Gouvernement du Québec — Découpages administratifs (MERN, SDA 100k)",
        "bboxFilter": list(REGION_BBOX),
        "layers": {"regions": regions, "mrcs": mrcs, "municipalities": munis},
        "counts": {"regions": len(regions), "mrcs": len(mrcs), "municipalities": len(munis)},
    }


def fnum(v):
    try:
        if v in (None, ""): return None
        x = float(v)
        return x if math.isfinite(x) else None
    except Exception:
        return None


def build_socio() -> dict:
    ensure_file("https://donneesouvertes.affmunqc.net/repertoire/MUN.csv", CACHE / "MUN.csv", timeout=120)
    ensure_file("https://mamh.gouv.qc.ca/fichiersdonneesouvertes/PF-2024-2025.csv", CACHE / "PF-2024-2025.csv", timeout=120)
    mun = {str(r.get("mcode", "")).strip().zfill(5): r for r in csv.DictReader(open(CACHE / "MUN.csv", encoding="utf-8-sig"))}
    pf = {str(r.get("cod_geo", "")).strip().zfill(5): r for r in csv.DictReader(open(CACHE / "PF-2024-2025.csv", encoding="utf-8-sig"))}
    by_code = {}
    for code in sorted(set(mun) | set(pf)):
        m = mun.get(code, {}); p = pf.get(code, {})
        name = (p.get("nom_organisme") or m.get("munnom") or "").strip()
        if not name:
            continue
        pop = fnum(p.get("population")) or fnum(m.get("mpopul"))
        area = fnum(m.get("msuperf"))
        by_code[code] = {
            "code": code, "name": name,
            "designation": (m.get("mdes") or "").strip(),
            "mrc": (p.get("nom_mrc") or m.get("mrc") or "").strip(),
            "region": (p.get("nom_ra") or m.get("regadm") or "").strip(),
            "population": int(pop) if pop is not None else None,
            "areaKm2": round(area, 2) if area is not None else None,
            "densityPerKm2": round(pop / area, 1) if pop is not None and area else None,
            "website": (m.get("mweb") or "").strip(),
            "financial": {
                "year": 2025,
                "rfu": fnum(p.get("FIALX01959")),
                "evalResidentielle": fnum(p.get("FIALX01960")),
                "evalCommerciale": fnum(p.get("FIALX01961")),
                "evalAgricole": fnum(p.get("FIALX01962")),
                "evalAutre": fnum(p.get("FIALX01963")),
                "evalTotale": fnum(p.get("FIALX01977")),
                "partResidentielle": fnum(p.get("FIALX02005")),
                "evalMoyenneResidence": fnum(p.get("FIALX02009")),
                "evalMoyenneParLogement": fnum(p.get("FIALX02010")),
                "rfuParUnite": fnum(p.get("FIALX02011")),
                "indiceRfu": fnum(p.get("FIALX02097")),
            },
        }
    return {
        "version": 1, "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "sources": [
            {"id": "repertoire-municipalites", "title": "Répertoire des municipalités du Québec (MAMH)", "url": "https://donneesouvertes.affmunqc.net/repertoire/MUN.csv"},
            {"id": "profil-financier", "title": "Profil financier des municipalités locales 2024-2025 (MAMH), données 2025", "url": "https://mamh.gouv.qc.ca/fichiersdonneesouvertes/PF-2024-2025.csv"},
        ],
        "license": "Données ouvertes du gouvernement du Québec (MAMH) — attribution requise",
        "attribution": "© Gouvernement du Québec — MAMH (Répertoire des municipalités, Profil financier 2024-2025)",
        "indicators": {
            "population": {"label": "Population", "unit": "hab.", "format": "int"},
            "densityPerKm2": {"label": "Densité", "unit": "hab./km²", "format": "num1"},
            "evalMoyenneResidence": {"label": "Évaluation moyenne résidence", "unit": "$", "format": "cad"},
            "rfuParUnite": {"label": "RFU par unité d’évaluation", "unit": "$", "format": "cad"},
            "indiceRfu": {"label": "Indice de RFU", "unit": "", "format": "num2"},
        },
        "count": len(by_code),
        "byCode": by_code,
    }


def build_schools() -> dict:
    ensure_file("https://www.donneesquebec.ca/recherche/dataset/004de02c-19f1-4da0-9af8-33f893e41972/resource/5a00456e-1633-45fd-9fce-95cd00a1409e/download/defavorisation-meq-mes-esrishp.zip", INDDEF_ZIP, timeout=240)
    base = CACHE / "inddef"
    if not (base / "Defav_Ecole_Prim_Public.shp").exists():
        with zipfile.ZipFile(INDDEF_ZIP) as z:
            z.extractall(base)
    out = []
    w, s, e, n = REGION_BBOX
    for level, fname in [("primaire", "Defav_Ecole_Prim_Public.shp"), ("secondaire", "Defav_Ecole_Sec_Public.shp")]:
        p = base / fname
        if not p.exists():
            continue
        for sr in shapefile.Reader(str(p)).iterShapeRecords():
            sh = sr.shape
            if not sh.points:
                continue
            x, y = sh.points[0]
            if not (w <= x <= e and s <= y <= n):
                continue
            rec = sr.record.as_dict()
            out.append({
                "id": f"{level}-{rec.get('Code_Org','')}",
                "name": str(rec.get("Nom_Org", "")).strip(),
                "schoolBoard": str(rec.get("Nom_Cs", "")).strip(),
                "level": level,
                "lon": round(float(x), 6), "lat": round(float(y), 6),
                "imse": fnum(rec.get("IMSE")),
                "rankImse": fnum(rec.get("RD_IMSE")),
                "sfr": fnum(rec.get("SFR")),
                "rankSfr": fnum(rec.get("RD_SFR")),
                "students": fnum(rec.get("Nbr_Eleves")),
                "year": str(rec.get("Annee_Scol", "")),
                "diffusion": str(rec.get("Diffusion", "")),
            })
    out.sort(key=lambda x: x["name"])
    return {
        "version": 1, "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "source": "Ministère de l’Éducation (MEQ) / INSPQ — Indices de défavorisation 2025-2026 (écoles publiques primaires et secondaires)",
        "license": "Données ouvertes du gouvernement du Québec — attribution requise",
        "attribution": "© Gouvernement du Québec — MEQ/INSPQ, indices de défavorisation 2025-2026",
        "indicators": {
            "imse": "Indice de milieu socio-économique (plus haut = plus défavorisé)",
            "rankImse": "Rang décile IMSE (1 = moins défavorisé, 10 = plus défavorisé)",
            "sfr": "Seuil de faible revenu",
            "rankSfr": "Rang décile SFR",
        },
        "count": len(out), "schools": out,
    }


def main():
    t0 = time.time()
    OUT.mkdir(parents=True, exist_ok=True)
    CACHE.mkdir(parents=True, exist_ok=True)
    print('[territory] hôpitaux…', flush=True)
    hosp = fetch_hospitals(); (OUT / "hospitals.json").write_text(json.dumps(hosp, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"  {hosp['count']} hôpitaux", flush=True)
    print('[territory] admin…', flush=True)
    admin = build_admin(); (OUT / "admin-boundaries.json").write_text(json.dumps(admin, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"  {admin['counts']}", flush=True)
    print('[territory] socio…', flush=True)
    socio = build_socio(); (OUT / "socio.json").write_text(json.dumps(socio, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"  {socio['count']} municipalités", flush=True)
    print('[territory] écoles…', flush=True)
    schools = build_schools(); (OUT / "schools.json").write_text(json.dumps(schools, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"  {schools['count']} écoles", flush=True)
    meta = {
        "version": 1, "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "files": {"hospitals": "hospitals.json", "adminBoundaries": "admin-boundaries.json", "socio": "socio.json", "schools": "schools.json"},
        "sources": ["OpenStreetMap (ODbL)", "MERN SDA 100k", "MAMH Répertoire des municipalités", "MAMH Profil financier 2024-2025", "MEQ/INSPQ défavorisation 2025-2026"],
        "attributions": [hosp["license"], admin["license"], socio["license"], schools["license"]],
        "durationSeconds": round(time.time() - t0, 1),
    }
    (OUT / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[territory] terminé en {meta['durationSeconds']} s", flush=True)


if __name__ == "__main__":
    main()
