import { describe, expect, it, vi } from 'vitest';
import { Store } from '../../src/core/store';
import { mat4Identity, mat4Invert, mat4Multiply, mat4Perspective, mat4LookAt, extractFrustum, sphereInFrustum, wrapDegrees, clamp } from '../../src/core/math';
import { Camera, projectWorld, worldToLonLat, lonLatToWorld } from '../../src/core/camera';
import type { CameraConfig } from '../../src/types';

const config: CameraConfig = {
  fov: 42, minDistanceKm: 4, maxDistanceKm: 2600, minPitch: 8, maxPitch: 89.5,
  presets: [
    { id: 'a', name: 'A', lon: -71, lat: 47, distanceKm: 300, yaw: 0, pitch: 35 },
    { id: 'b', name: 'B', lon: -68, lat: 48, distanceKm: 120, yaw: 30, pitch: 50 },
  ],
};
const domain = { west: -76, south: 44, east: -64, north: 50, kLon: 75, kLat: 111, widthKm: 900, heightKm: 666 };
function makeCamera() {
  return new Camera(domain, config, (x, y) => 0.3 + 0.0005 * x + 0.0002 * y, () => 10, 2);
}

describe('Store', () => {
  it('notifie les abonnés et ignore les écritures identiques', () => {
    const store = new Store({ a: 1, b: 'x' });
    const all = vi.fn(); const onlyA = vi.fn();
    store.subscribe(all); store.subscribeKey('a', onlyA);
    store.set('a', 2); store.set('a', 2); store.set('b', 'y');
    expect(all).toHaveBeenCalledTimes(2);
    expect(onlyA).toHaveBeenCalledTimes(1);
    expect(store.all()).toEqual({ a: 2, b: 'y' });
    store.toggle('b' as any); store.update({ a: 5 });
    expect(store.all()).toEqual({ a: 5, b: false });
  });
});

describe('Mathématiques', () => {
  it('inverse une matrice view-projection et projette correctement', () => {
    const view = mat4LookAt([0, -10, 5], [0, 0, 0], [0, 0, 1]);
    const proj = mat4Perspective(Math.PI / 4, 16 / 9, 0.1, 500);
    const vp = mat4Multiply(proj, view);
    const inv = mat4Invert(vp);
    const id = mat4Multiply(vp, inv);
    for (let i = 0; i < 16; i++) expect(id[i]).toBeCloseTo(mat4Identity()[i], 4);
  });
  it('extrait un frustum qui contient le point visé', () => {
    const view = mat4LookAt([0, -10, 5], [0, 0, 0], [0, 0, 1]);
    const proj = mat4Perspective(Math.PI / 4, 1, 0.1, 500);
    const frustum = extractFrustum(mat4Multiply(proj, view));
    expect(sphereInFrustum(frustum, 0, 0, 0, 1)).toBe(true);
    expect(sphereInFrustum(frustum, 0, 100, 0, 1)).toBe(false);
  });
  it('normalise les angles et borne les valeurs', () => {
    expect(wrapDegrees(370)).toBeCloseTo(10);
    expect(wrapDegrees(-190)).toBeCloseTo(170);
    expect(clamp(5, 0, 3)).toBe(3);
  });
});

describe('Caméra', () => {
  it('convertit lon/lat ↔ km et applique un préréglage', () => {
    const [x, y] = lonLatToWorld(domain, -70, 47);
    expect(x).toBeCloseTo(450);
    expect(worldToLonLat(domain, x, y)[0]).toBeCloseTo(-70);
    const cam = makeCamera();
    cam.setViewport(1600, 900);
    expect(cam.getState().lon).toBeCloseTo(-71);
    cam.setPreset(config.presets[1], true);
    expect(cam.desired.distance).toBe(120);
    expect(cam.current.yaw).toBe(30);
  });

  it('invalide le cache de pose quand la caméra bouge', () => {
    const cam = makeCamera(); cam.setViewport(1280, 720);
    const p1 = cam.pose();
    cam.orbit(20, 5); cam.update(0.016);
    const p2 = cam.pose();
    expect(p2).not.toBe(p1);
    expect(p2.yaw).toBeGreaterThan(p1.yaw);
    const p2again = cam.pose();
    expect(p2again).toBe(p2);
  });

  it('borne la cible, l’inclinaison et la distance', () => {
    const cam = makeCamera();
    cam.flyToXY(1e6, -1e6, { distance: 1e9, pitch: 200, yaw: 400 });
    expect(cam.desired.x).toBe(domain.widthKm);
    expect(cam.desired.y).toBe(0);
    expect(cam.desired.distance).toBe(config.maxDistanceKm);
    expect(cam.desired.pitch).toBe(config.maxPitch);
    cam.zoomBy(1e-9); expect(cam.desired.distance).toBe(config.minDistanceKm);
    cam.orbit(0, -1000); expect(cam.desired.pitch).toBe(config.minPitch);
  });

  it('déplace la cible dans le bon sens au glisser-déposer', () => {
    const cam = makeCamera(); cam.setViewport(1000, 1000); cam.update(0.016);
    const before = { ...cam.desired };
    cam.panByPixels(120, 0); // glisser vers la droite → la cible recule vers l'ouest (x diminue)
    expect(cam.desired.x).toBeLessThan(before.x);
    expect(cam.desired.y).toBeCloseTo(before.y);
    const mid = { ...cam.desired };
    cam.panByPixels(0, 80); // glisser vers le bas → la cible avance vers le nord (y augmente, yaw=0)
    expect(cam.desired.y).toBeGreaterThan(mid.y);
    cam.panKm(10, 0); expect(cam.desired.y).toBeGreaterThan(mid.y);
  });

  it('projette un point du monde au centre de l’écran quand il est visé', () => {
    const cam = makeCamera(); cam.setViewport(1000, 500); cam.update(0.016);
    const pose = cam.pose();
    const exag = 10;
    const targetZ = (0.3 + 0.0005 * cam.current.x + 0.0002 * cam.current.y) * exag;
    const pr = projectWorld(pose, pose.viewProj, cam.current.x, cam.current.y, targetZ, 1000, 500);
    expect(pr.visible).toBe(true);
    expect(pr.x).toBeCloseTo(500, 0);
    expect(pr.y).toBeCloseTo(250, 0);
  });
});
