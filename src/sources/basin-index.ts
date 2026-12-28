import type { BasinLabelsMeta, BasinPolygon } from '../types';

export interface BasinHit { hybasId: number; name: string | null; areaKm2: number }

function pointInRing(u: number, v: number, ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if ((yi > v) !== (yj > v) && u < ((xj - xi) * (v - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Recherche du bassin versant contenant un point (u,v) dans l'emprise. */
export class BasinIndex {
  readonly meta: BasinLabelsMeta;
  private polygons: BasinPolygon[];

  constructor(meta: BasinLabelsMeta) {
    this.meta = meta;
    this.polygons = meta.polygons;
  }

  locate(u: number, v: number): BasinHit | null {
    for (const poly of this.polygons) {
      for (const ring of poly.rings) {
        if (pointInRing(u, v, ring)) return { hybasId: poly.hybasId, name: poly.name, areaKm2: poly.areaKm2 };
      }
    }
    return null;
  }

  nameFor(id: number | null): string | null {
    if (id == null) return null;
    const p = this.polygons.find((b) => b.hybasId === id);
    return p?.name ?? null;
  }
}
