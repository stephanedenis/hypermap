import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Heightfield } from '../../src/sources/heightfield';
import { parseHmpk, hmpkSection } from '../../src/sources/hmpk';
import { writeHmpk, readHmpk } from '../../scripts/lib/hmpk.mjs';
import { pickVectorZoom } from '../../src/sources/dataset';
import { BasinIndex } from '../../src/sources/basin-index';
import type { BasinLabelsMeta, Manifest } from '../../src/types';

describe('Heightfield', () => {
  it('interpole bilinéairement les altitudes', () => {
    const f16 = new Float16Array([0, 0, 0, 0, 100, 0, 0, 0, 0]);
    const hf = new Heightfield(f16.buffer as ArrayBuffer, 3, 3, -10, 200);
    expect(hf.sampleUV(0.5, 0.5)).toBeCloseTo(100, 1);
    expect(hf.sampleUV(0, 0)).toBeCloseTo(0, 3);
    expect(hf.sampleUV(-5, 9)).toBeCloseTo(0, 3);
  });
  it('lancer de rayon : touche le centre surélevé et rate hors emprise', () => {
    const f16 = new Float16Array([0, 0, 0, 0, 100, 0, 0, 0, 0]);
    const hf = new Heightfield(f16.buffer as ArrayBuffer, 3, 3, -10, 200);
    const hit = hf.raycast([50, 50, 50], [0, 0, -1], 100, 100, 1);
    expect(hit).not.toBeNull();
    expect(hit!.meters).toBeCloseTo(100, 0);
    expect(hit!.z).toBeCloseTo(0.1, 3);
    expect(hf.raycast([-10, 50, 50], [0, 0, -1], 100, 100, 1)).toBeNull();
    // Exagération ×10 : le sommet monte à 1 km
    const hit10 = hf.raycast([50, 50, 50], [0, 0, -1], 100, 100, 10);
    expect(hit10!.z).toBeCloseTo(1.0, 2);
  });
});

describe('Format HMPK', () => {
  it('écrit puis relit les sections sans perte (Node)', () => {
    const file = path.join(os.tmpdir(), `hypermap-test-${process.pid}.hmpk`);
    writeHmpk(file, { kind: 'test', answer: 42 }, [
      { name: 'f', type: 'f32', data: [1.5, -2.25, 3.75], itemSize: 1 },
      { name: 'u', type: 'u32', data: new Uint32Array([0, 1, 2, 3]) },
      { name: 'b', type: 'u8', data: [255, 0, 128, 7, 9] },
    ]);
    const { meta, sections } = readHmpk(fs.readFileSync(file));
    expect(meta.kind).toBe('test');
    expect(meta.answer).toBe(42);
    expect(Array.from(sections.f as Float32Array)).toEqual([1.5, -2.25, 3.75]);
    expect(Array.from(sections.u as Uint32Array)).toEqual([0, 1, 2, 3]);
    expect(Array.from(sections.b as Uint8Array)).toEqual([255, 0, 128, 7, 9]);
    // Lecture navigateur (vues sans copie) sur un ArrayBuffer autonome
    const raw = fs.readFileSync(file);
    const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
    const parsed = parseHmpk(ab);
    expect(Array.from(hmpkSection<Float32Array>(parsed, 'f'))).toEqual([1.5, -2.25, 3.75]);
    fs.unlinkSync(file);
  });
  it('rejette un fichier invalide', () => {
    expect(() => parseHmpk(new ArrayBuffer(32))).toThrow();
  });
});

describe('Sélection du zoom vectoriel', () => {
  const zooms = [6, 7, 8, 9, 10, 11].map((zoom) => ({ zoom }));
  const manifest = { vectors: { zooms } } as unknown as Manifest;
  it('augmente de façon monotone quand la caméra se rapproche', () => {
    const values = [2400, 1600, 1100, 800, 520, 320, 200, 120, 60, 15].map((d) => pickVectorZoom(manifest, d, 12));
    for (let i = 1; i < values.length; i++) expect(values[i]).toBeGreaterThanOrEqual(values[i - 1]);
    expect(values[0]).toBe(6);
    expect(values[values.length - 1]).toBe(11);
  });
  it('reste dans les bornes disponibles', () => {
    expect(pickVectorZoom(manifest, 99999, 80)).toBe(6);
    expect(pickVectorZoom(manifest, 0.1, 80)).toBe(11);
  });
});

describe('Index des bassins versants', () => {
  const meta: BasinLabelsMeta = {
    level: 6, attribution: 'test',
    labels: [{ name: 'Bassin A', hybasId: 1, u: 0.25, v: 0.25, areaKm2: 1000, color: '#fff' }],
    polygons: [
      { hybasId: 1, name: 'Bassin A', areaKm2: 1000, rings: [[[0, 0], [0.5, 0], [0.5, 0.5], [0, 0.5], [0, 0]]] },
      { hybasId: 2, name: null, areaKm2: 500, rings: [[[0.5, 0], [1, 0], [1, 0.5], [0.5, 0.5], [0.5, 0]]] },
    ],
  };
  it('localise un point et nomme les bassins', () => {
    const index = new BasinIndex(meta);
    expect(index.locate(0.25, 0.25)).toEqual({ hybasId: 1, name: 'Bassin A', areaKm2: 1000 });
    expect(index.locate(0.75, 0.25)).toEqual({ hybasId: 2, name: null, areaKm2: 500 });
    expect(index.locate(0.75, 0.75)).toBeNull();
    expect(index.nameFor(1)).toBe('Bassin A');
    expect(index.nameFor(2)).toBeNull();
  });
});
