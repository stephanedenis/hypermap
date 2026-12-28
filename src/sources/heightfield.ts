import type { Vec3 } from '../core/math';

type Float16ArrayCtor = new (buffer: ArrayBuffer, byteOffset?: number, length?: number) => ArrayLike<number> & { [index: number]: number };

const Float16Ctor: Float16ArrayCtor | undefined = (globalThis as any).Float16Array;

/** Décodage float16 → float32 de secours si Float16Array n'existe pas. */
function decodeFloat16Slow(buffer: ArrayBuffer): Float32Array {
  const u16 = new Uint16Array(buffer);
  const out = new Float32Array(u16.length);
  const view = new DataView(new ArrayBuffer(4));
  for (let i = 0; i < u16.length; i++) {
    const h = u16[i];
    const sign = (h & 0x8000) >> 15, exp = (h & 0x7c00) >> 10, frac = h & 0x03ff;
    let value: number;
    if (exp === 0) value = (frac / 1024) * 2 ** -14;
    else if (exp === 31) value = frac ? NaN : Infinity;
    else value = (1 + frac / 1024) * 2 ** (exp - 15);
    out[i] = sign ? -value : value;
  }
  void view;
  return out;
}

/** Grille d'altitudes (m) échantillonnable au sol et par lancer de rayon. */
export class Heightfield {
  readonly width: number;
  readonly height: number;
  readonly values: ArrayLike<number>;
  readonly minMeters: number;
  readonly maxMeters: number;

  constructor(buffer: ArrayBuffer, width: number, height: number, minMeters = -100, maxMeters = 3200) {
    this.width = width;
    this.height = height;
    this.values = Float16Ctor ? new Float16Ctor(buffer) : decodeFloat16Slow(buffer);
    if (this.values.length !== width * height) throw new Error(`height.f16: ${this.values.length} valeurs au lieu de ${width * height}`);
    this.minMeters = minMeters;
    this.maxMeters = maxMeters;
  }

  /** Altitude bilinéaire (m) au point (u,v) ∈ [0,1]², v=0 au sud. */
  sampleUV(u: number, v: number): number {
    const W = this.width, H = this.height, d = this.values;
    const x = Math.min(W - 1, Math.max(0, u * W - 0.5));
    const y = Math.min(H - 1, Math.max(0, v * H - 0.5));
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(H - 1, y0 + 1);
    const fx = x - x0, fy = y - y0;
    const a = d[y0 * W + x0], b = d[y0 * W + x1], c = d[y1 * W + x0], e = d[y1 * W + x1];
    return (a + (b - a) * fx) * (1 - fy) + (c + (e - c) * fx) * fy;
  }

  sampleXY(x: number, y: number, widthKm: number, heightKm: number): number {
    return this.sampleUV(x / widthKm, y / heightKm);
  }

  /**
   * Lancer de rayon contre le relief exagéré. Retourne le premier impact dans l'emprise.
   * Coordonnées en km, altitude en km (mètres/1000 × exagération).
   */
  raycast(origin: Vec3, dir: Vec3, widthKm: number, heightKm: number, exag: number): { x: number; y: number; z: number; meters: number; t: number; u: number; v: number } | null {
    const scale = 0.001 * exag;
    const zLo = this.minMeters * scale, zHi = this.maxMeters * scale;
    // Intersection rayon / boîte [0,W]×[0,H]×[zLo,zHi].
    let t0 = 0, t1 = 1e9;
    const slabs: Array<[number, number, number, number]> = [
      [origin[0], dir[0], 0, widthKm], [origin[1], dir[1], 0, heightKm], [origin[2], dir[2], zLo, zHi],
    ];
    for (const [o, d, lo, hi] of slabs) {
      if (Math.abs(d) < 1e-12) { if (o < lo || o > hi) return null; continue; }
      let a = (lo - o) / d, b = (hi - o) / d;
      if (a > b) [a, b] = [b, a];
      if (a > t0) t0 = a;
      if (b < t1) t1 = b;
      if (t0 > t1) return null;
    }
    const f = (t: number) => {
      const x = origin[0] + dir[0] * t, y = origin[1] + dir[1] * t, z = origin[2] + dir[2] * t;
      const h = this.sampleUV(x / widthKm, y / heightKm) * scale;
      return z - h;
    };
    const STEPS = 256;
    let prevT = t0, prevF = f(prevT);
    if (prevF <= 0) return null; // caméra sous le relief : pas de picking fiable
    for (let i = 1; i <= STEPS; i++) {
      const t = t0 + ((t1 - t0) * i) / STEPS;
      const ft = f(t);
      if (ft <= 0) {
        let lo = prevT, hi = t, flo = prevF;
        for (let k = 0; k < 22; k++) {
          const mid = (lo + hi) / 2, fm = f(mid);
          if (fm > 0) { lo = mid; flo = fm; } else hi = mid;
        }
        const tHit = (lo + hi) / 2;
        const x = origin[0] + dir[0] * tHit, y = origin[1] + dir[1] * tHit, z = origin[2] + dir[2] * tHit;
        const u = Math.min(1, Math.max(0, x / widthKm)), v = Math.min(1, Math.max(0, y / heightKm));
        return { x, y, z, meters: this.sampleUV(u, v), t: tHit, u, v };
      }
      prevT = t; prevF = ft;
    }
    return null;
  }
}
