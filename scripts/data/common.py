"""Utilitaires partagés du pipeline de données HyperMap."""
from __future__ import annotations

import json
import math
import os
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "data"
CACHE = DATA / "cache"


def load_region() -> dict:
    with open(ROOT / "config" / "region.json", encoding="utf-8") as f:
        return json.load(f)


def projection(region: dict) -> tuple[float, float, float, float]:
    """Retourne (west, south, east, north, km_par_deg_lon, km_par_deg_lat)."""
    b = region["bbox"]
    k_lon = 111.32 * math.cos(math.radians(region["anchor"]["lat"]))
    k_lat = 110.57
    return b["west"], b["south"], b["east"], b["north"], k_lon, k_lat


def tile_range(region: dict, z: int) -> tuple[int, int, int, int]:
    """Plage inclusive de tuiles XYZ couvrant la bbox."""
    b = region["bbox"]
    n = 2 ** z
    x0 = math.floor((b["west"] + 180.0) / 360.0 * n)
    x1 = math.ceil((b["east"] + 180.0) / 360.0 * n) - 1
    y_north = mercator_pixel(b["north"], z) / 256.0
    y_south = mercator_pixel(b["south"], z) / 256.0
    y0 = max(0, math.floor(y_north))
    y1 = min(n - 1, math.ceil(y_south) - 1)
    return x0, x1, y0, y1


def mercator_pixel(lat: float, z: int) -> float:
    n = 2 ** z
    lat_r = math.radians(lat)
    return (1.0 - math.log(math.tan(lat_r) + 1.0 / math.cos(lat_r)) / math.pi) / 2.0 * n * 256.0


def tile_bounds_mercator(x: int, y: int, z: int) -> tuple[float, float, float, float]:
    n = 2 ** z
    return (x / n * 360.0 - 180.0, (x + 1) / n * 360.0 - 180.0, y, y + 1)


def ensure_dir(path: Path) -> None:
    path.mkdir(parents=True, exist_ok=True)


class Progress:
    def __init__(self, label: str, total: int, every: float = 2.0):
        self.label = label
        self.total = total
        self.every = every
        self.start = time.time()
        self.last = 0.0
        self.done = 0

    def tick(self, n: int = 1) -> None:
        self.done += n
        now = time.time()
        if now - self.last >= self.every or self.done >= self.total:
            self.last = now
            elapsed = now - self.start
            rate = self.done / elapsed if elapsed > 0 else 0
            print(f"[{self.label}] {self.done}/{self.total} ({rate:.1f}/s, {elapsed:.0f}s)", flush=True)
