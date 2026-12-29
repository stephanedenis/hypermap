import { clamp, extractFrustum, lerp, mat4Invert, mat4LookAt, mat4Multiply, mat4Perspective, wrapDegrees, type Frustum, type Mat4, type Vec3 } from './math';
import type { CameraConfig, CameraPreset } from '../types';

export interface Domain {
  west: number; south: number; east: number; north: number;
  kLon: number; kLat: number; widthKm: number; heightKm: number;
}

export interface CameraState {
  x: number; y: number; yaw: number; pitch: number; distance: number;
}

export interface CameraPose {
  position: Vec3; target: Vec3; forward: Vec3; right: Vec3; up: Vec3;
  targetX: number; targetY: number; yaw: number; pitch: number; distance: number;
  fovY: number; near: number; far: number; aspect: number; viewportWidth: number; viewportHeight: number; focalPx: number;
  view: Mat4; proj: Mat4; viewProj: Mat4; invViewProj: Mat4; frustum: Frustum;
}

const DEG = Math.PI / 180;

export function lonLatToWorld(domain: Domain, lon: number, lat: number): [number, number] {
  return [(lon - domain.west) * domain.kLon, (lat - domain.south) * domain.kLat];
}
export function worldToLonLat(domain: Domain, x: number, y: number): [number, number] {
  return [domain.west + x / domain.kLon, domain.south + y / domain.kLat];
}

export class Camera {
  readonly domain: Domain;
  readonly config: CameraConfig;
  desired: CameraState;
  current: CameraState;
  private ready = false;
  private viewportWidth = 1280;
  private viewportHeight = 720;
  private sampleHeightKm: (x: number, y: number) => number;
  private getExaggeration: () => number;
  private maxHeightKm: number;
  private lastPose: CameraPose | null = null;

  constructor(domain: Domain, config: CameraConfig, sampleHeightKm: (x: number, y: number) => number, getExaggeration: () => number, maxHeightKm = 3) {
    this.domain = domain;
    this.config = config;
    this.sampleHeightKm = sampleHeightKm;
    this.getExaggeration = getExaggeration;
    this.maxHeightKm = maxHeightKm;
    const p = config.presets[0];
    this.desired = this.presetToState(p);
    this.current = { ...this.desired };
    this.ready = true;
  }

  setViewport(width: number, height: number): void {
    this.viewportWidth = Math.max(1, width);
    this.viewportHeight = Math.max(1, height);
    this.lastPose = null;
  }

  presetToState(preset: CameraPreset): CameraState {
    const [x, y] = lonLatToWorld(this.domain, preset.lon, preset.lat);
    return {
      x: clamp(x, 0, this.domain.widthKm), y: clamp(y, 0, this.domain.heightKm),
      yaw: preset.yaw, pitch: preset.pitch, distance: preset.distanceKm,
    };
  }

  setPreset(preset: CameraPreset, immediate = false): void {
    this.desired = this.presetToState(preset);
    if (immediate || !this.ready) this.current = { ...this.desired };
  }

  /** Cible un point du monde (km) avec option de distance / orientation. */
  flyToXY(x: number, y: number, opts: Partial<Pick<CameraState, 'distance' | 'yaw' | 'pitch'>> = {}, immediate = false): void {
    const next: CameraState = {
      ...this.desired,
      x: clamp(x, 0, this.domain.widthKm),
      y: clamp(y, 0, this.domain.heightKm),
    };
    if (opts.distance != null) next.distance = clamp(opts.distance, this.config.minDistanceKm, this.config.maxDistanceKm);
    if (opts.yaw != null) next.yaw = this.desired.yaw + wrapDegrees(opts.yaw - this.desired.yaw);
    if (opts.pitch != null) next.pitch = clamp(opts.pitch, this.config.minPitch, this.config.maxPitch);
    this.desired = next;
    if (immediate) this.current = { ...next };
  }

  flyToLonLat(lon: number, lat: number, opts: Partial<Pick<CameraState, 'distance' | 'yaw' | 'pitch'>> = {}): void {
    const [x, y] = lonLatToWorld(this.domain, lon, lat);
    this.flyToXY(x, y, opts);
  }

  orbit(deltaYaw: number, deltaPitch: number): void {
    this.desired.yaw = this.desired.yaw + deltaYaw;
    this.desired.pitch = clamp(this.desired.pitch + deltaPitch, this.config.minPitch, this.config.maxPitch);
  }

  /** Déplacement écran (pixels) : la carte suit le curseur. */
  panByPixels(dx: number, dy: number): void {
    const pose = this.pose();
    const kmPerPx = (2 * this.desired.distance * Math.tan((pose.fovY) / 2)) / this.viewportHeight;
    const yaw = this.desired.yaw * DEG;
    const fx = Math.sin(yaw), fy = Math.cos(yaw); // avant (direction visée)
    const rx = Math.cos(yaw), ry = -Math.sin(yaw); // droite
    // Glisser vers la droite fait reculer la cible vers la gauche ; glisser vers le bas la fait avancer.
    this.desired.x = clamp(this.desired.x - rx * dx * kmPerPx + fx * dy * kmPerPx, 0, this.domain.widthKm);
    this.desired.y = clamp(this.desired.y - ry * dx * kmPerPx + fy * dy * kmPerPx, 0, this.domain.heightKm);
  }

  /** Déplacement clavier en km (avant/arrière, gauche/droite). */
  panKm(forwardKm: number, rightKm: number): void {
    const yaw = this.desired.yaw * DEG;
    const fx = Math.sin(yaw), fy = Math.cos(yaw);
    const rx = Math.cos(yaw), ry = -Math.sin(yaw);
    this.desired.x = clamp(this.desired.x + fx * forwardKm + rx * rightKm, 0, this.domain.widthKm);
    this.desired.y = clamp(this.desired.y + fy * forwardKm + ry * rightKm, 0, this.domain.heightKm);
  }

  zoomBy(factor: number): void {
    this.desired.distance = clamp(this.desired.distance * factor, this.config.minDistanceKm, this.config.maxDistanceKm);
  }

  setDistance(distance: number): void {
    this.desired.distance = clamp(distance, this.config.minDistanceKm, this.config.maxDistanceKm);
  }

  setYaw(yawDeg: number): void { this.desired.yaw = this.desired.yaw + wrapDegrees(yawDeg - this.desired.yaw); }
  setPitch(pitchDeg: number): void { this.desired.pitch = clamp(pitchDeg, this.config.minPitch, this.config.maxPitch); }

  /** Avance le lissage ; renvoie true si la caméra a bougé. */
  update(dt: number): boolean {
    this.lastPose = null;
    const k = 1 - Math.exp(-Math.min(dt, 0.1) * 7.5);
    const c = this.current, d = this.desired;
    const before = c.x + c.y + c.yaw + c.pitch + c.distance;
    c.x = lerp(c.x, d.x, k);
    c.y = lerp(c.y, d.y, k);
    c.yaw += wrapDegrees(d.yaw - c.yaw) * k;
    c.pitch = lerp(c.pitch, d.pitch, k);
    c.distance = Math.exp(lerp(Math.log(c.distance), Math.log(d.distance), k));
    return Math.abs(before - (c.x + c.y + c.yaw + c.pitch + c.distance)) > 1e-6;
  }

  getState(): CameraState & { lon: number; lat: number } {
    const s = this.desired;
    const [lon, lat] = worldToLonLat(this.domain, s.x, s.y);
    return { ...s, lon, lat };
  }

  pose(): CameraPose {
    if (this.lastPose) return this.lastPose;
    const s = this.current;
    const exag = this.getExaggeration();
    const targetZ = this.sampleHeightKm(s.x, s.y) * exag;
    const target: Vec3 = [s.x, s.y, targetZ];
    const yaw = s.yaw * DEG, pitch = s.pitch * DEG;
    const cp = Math.cos(pitch), sp = Math.sin(pitch), sy = Math.sin(yaw), cy = Math.cos(yaw);
    const position: Vec3 = [s.x - sy * cp * s.distance, s.y - cy * cp * s.distance, targetZ + sp * s.distance];
    const view = mat4LookAt(position, target, [0, 0, 1]);
    const near = clamp(s.distance * 0.0025, 0.002, 40);
    const far = s.distance * 7 + this.domain.heightKm * 3 + this.maxHeightKm * exag * 6 + 400;
    const aspect = this.viewportWidth / this.viewportHeight;
    const fovY = this.config.fov * DEG;
    const proj = mat4Perspective(fovY, aspect, near, far);
    const viewProj = mat4Multiply(proj, view);
    const invViewProj = mat4Invert(viewProj);
    let fx = target[0] - position[0], fy = target[1] - position[1], fz = target[2] - position[2];
    const fl = Math.hypot(fx, fy, fz) || 1; fx /= fl; fy /= fl; fz /= fl;
    // right = forward × up(0,0,1) ; up = right × forward
    let rx = fy * 1 - fz * 0, ry = fz * 0 - fx * 1, rz = 0;
    const rl = Math.hypot(rx, ry, rz) || 1; rx /= rl; ry /= rl; rz /= rl;
    const ux = ry * fz - rz * fy, uy = rz * fx - rx * fz, uz = rx * fy - ry * fx;
    const pose: CameraPose = {
      position, target, forward: [fx, fy, fz], right: [rx, ry, rz], up: [ux, uy, uz],
      targetX: s.x, targetY: s.y, yaw: s.yaw, pitch: s.pitch, distance: s.distance,
      fovY, near, far, aspect, viewportWidth: this.viewportWidth, viewportHeight: this.viewportHeight,
      focalPx: 0.5 * this.viewportHeight / Math.tan(fovY / 2),
      view, proj, viewProj, invViewProj, frustum: extractFrustum(viewProj),
    };
    this.lastPose = pose;
    return pose;
  }

  invalidate(): void { this.lastPose = null; }
}

/** Convertit un point monde (km) en pixels CSS de la vue. */
export function projectWorld(pose: CameraPose, viewProj: Mat4, x: number, y: number, z: number, cssWidth: number, cssHeight: number): { x: number; y: number; visible: boolean; w: number; ndcZ: number } {
  const cx = viewProj[0] * x + viewProj[4] * y + viewProj[8] * z + viewProj[12];
  const cy = viewProj[1] * x + viewProj[5] * y + viewProj[9] * z + viewProj[13];
  const cz = viewProj[2] * x + viewProj[6] * y + viewProj[10] * z + viewProj[14];
  const cw = viewProj[3] * x + viewProj[7] * y + viewProj[11] * z + viewProj[15];
  if (cw <= 1e-6) return { x: 0, y: 0, visible: false, w: cw, ndcZ: 2 };
  const ndcX = cx / cw, ndcY = cy / cw, ndcZ = cz / cw;
  return { x: (ndcX * 0.5 + 0.5) * cssWidth, y: (1 - (ndcY * 0.5 + 0.5)) * cssHeight, visible: ndcZ >= -1 && ndcZ <= 1, w: cw, ndcZ };
}
